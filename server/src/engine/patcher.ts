import type Database from 'better-sqlite3';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import {
  getCapture, getCaptureRow, setCaptureTags, syncCaptureFts, upsertReminder,
  type CaptureKind, type CaptureTier,
} from '../db/queries.js';
import { mergeCaptures } from './pipeline.js';
import { normalizeRecurrence } from './recurrence.js';
import { activeCommitmentCap, activeCommitmentCount, assertCommitmentCapSatisfied } from '../services/commitments.js';
import { emit } from '../services/events.service.js';

const updateSchema = z.object({
  id: z.string().min(1),
  content: z.string().min(1).optional(),
  kind: z.enum(['log', 'commitment']).optional(),
  tier: z.enum(['floor', 'bet']).nullable().optional(),
  status: z.enum(['active', 'done', 'dropped', 'archived']).optional(),
  isPinned: z.boolean().optional(),
  addTags: z.array(z.string()).optional(),
  removeTags: z.array(z.string()).optional(),
  reminderDueIso: z.string().nullable().optional(),
  recurrence: z.string().nullable().optional(),
}).strict();

const mergeSchema = z.object({
  survivorId: z.string().min(1),
  absorbIds: z.array(z.string().min(1)).min(1),
  mergedContent: z.string().optional(),
}).strict();

const newCaptureSchema = z.object({
  content: z.string().min(1),
  kind: z.enum(['log', 'commitment']).default('log'),
  tier: z.enum(['floor', 'bet']).nullable().optional(),
  tags: z.array(z.string()).default([]),
  reminderDueIso: z.string().optional(),
  recurrence: z.string().nullable().optional(),
}).strict();

export const patchSchema = z.object({
  updates: z.array(updateSchema).default([]),
  merges: z.array(mergeSchema).default([]),
  newCaptures: z.array(newCaptureSchema).default([]),
}).strict();

export type ValidatedPatch = z.infer<typeof patchSchema>;

/** Accept raw LLM output, including ```json fences, and return the strict parsed patch. */
export function parsePatch(raw: string): { patch: ValidatedPatch; errors: string[] } {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const candidate = (fenced?.[1] ?? raw).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  const json = start >= 0 && end > start ? candidate.slice(start, end + 1) : candidate;
  let parsed: unknown;
  try { parsed = JSON.parse(json) as unknown; }
  catch { return { patch: { updates: [], merges: [], newCaptures: [] }, errors: ['No valid JSON object found in input'] }; }
  const result = patchSchema.safeParse(parsed);
  if (!result.success) {
    return {
      patch: { updates: [], merges: [], newCaptures: [] },
      errors: result.error.issues.map((issue) => `${issue.path.join('.') || 'patch'}: ${issue.message}`),
    };
  }
  return { patch: result.data, errors: [] };
}

function sanitizePatch(db: Database.Database, patch: ValidatedPatch): { patch: ValidatedPatch; warnings: string[] } {
  const warnings: string[] = [];
  // Model-authored recurrence strings are untrusted: canonicalise or drop them rather than
  // storing something that would silently never fire (or fire daily forever).
  const recurrenceOf = (raw: string | null | undefined, label: string): string | null | undefined => {
    if (raw === undefined) return undefined;
    if (raw === null || !raw.trim()) return null;
    const canonical = normalizeRecurrence(raw);
    if (!canonical) {
      warnings.push(`Unrecognised recurrence on ${label}: ${raw}`);
      return undefined;
    }
    return canonical;
  };
  const updates = patch.updates.map((update) => {
    const recurrence = recurrenceOf(update.recurrence, update.id);
    return { ...update, ...(recurrence !== undefined ? { recurrence } : {}) };
  }).filter((update) => {
    if (!getCaptureRow(db, update.id)) { warnings.push(`Unknown capture id: ${update.id}`); return false; }
    return true;
  });
  const merges = patch.merges.filter((merge) => {
    if (!getCaptureRow(db, merge.survivorId)) { warnings.push(`Unknown survivor id: ${merge.survivorId}`); return false; }
    const valid = merge.absorbIds.filter((id) => {
      if (!getCaptureRow(db, id) || id === merge.survivorId) { warnings.push(`Unknown absorb id: ${id}`); return false; }
      return true;
    });
    return valid.length > 0;
  });
  const newCaptures = patch.newCaptures.map((item, index) => {
    const recurrence = recurrenceOf(item.recurrence, `newCaptures[${index}]`);
    return { ...item, ...(recurrence !== undefined ? { recurrence } : {}) };
  });
  return { patch: { ...patch, updates, merges, newCaptures }, warnings };
}

export interface PatchDiff {
  id: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

export interface PatchPreview {
  diffs: PatchDiff[];
  warnings: string[];
  errors: string[];
  updateCount: number;
  mergeCount: number;
  newCount: number;
  newItems: Array<{ key: string; content: string; kind: string; tier: string | null; tags: string[] }>;
  cap: number;
  activeCommitments: number;
  projectedActive: number;
}

function beforeState(db: Database.Database, id: string): Record<string, unknown> {
  const capture = getCapture(db, id);
  if (!capture) return {};
  return {
    content: capture.content, kind: capture.kind, tier: capture.tier, status: capture.status,
    isPinned: capture.isPinned, tags: capture.tags,
    dueAt: capture.reminder?.dueAt ?? null,
    recurrence: capture.reminder?.recurrence ?? null,
  };
}

function isActiveCommitment(state: { kind?: unknown; status?: unknown }): boolean {
  return state.kind === 'commitment' && state.status === 'active';
}

function resolveTier(kind: CaptureKind, requested: CaptureTier | null | undefined, current: CaptureTier | null): CaptureTier | null {
  if (kind === 'log') return null;
  if (requested !== undefined) return requested ?? 'floor';
  return current ?? 'floor';
}

export function previewPatch(db: Database.Database, raw: string): PatchPreview {
  const parsed = parsePatch(raw);
  const { patch, warnings } = sanitizePatch(db, parsed.patch);
  const cap = activeCommitmentCap(db);
  const currentActive = activeCommitmentCount(db);
  let opens = 0;
  let closes = 0;

  const diffs: PatchDiff[] = [];
  for (const update of patch.updates) {
    const before = beforeState(db, update.id);
    const removed = new Set(update.removeTags ?? []);
    const kind = (update.kind ?? before.kind) as CaptureKind;
    const tier = resolveTier(kind, update.tier, (before.tier as CaptureTier | null) ?? null);
    const after: Record<string, unknown> = {
      ...before,
      ...(update.content !== undefined ? { content: update.content } : {}),
      kind,
      tier,
      ...(update.status ? { status: update.status } : {}),
      ...(update.isPinned !== undefined ? { isPinned: update.isPinned } : {}),
      tags: [...new Set([...(before.tags as string[]).filter((tag) => !removed.has(tag)), ...(update.addTags ?? [])])],
      ...(update.reminderDueIso !== undefined
        ? { dueAt: update.reminderDueIso ? Date.parse(update.reminderDueIso) : null }
        : {}),
      ...(update.recurrence !== undefined ? { recurrence: update.recurrence } : {}),
    };
    if (!isActiveCommitment(before) && isActiveCommitment(after)) opens += 1;
    if (isActiveCommitment(before) && !isActiveCommitment(after)) closes += 1;
    diffs.push({ id: update.id, before, after });
  }

  for (const merge of patch.merges) {
    const before = beforeState(db, merge.survivorId);
    for (const absorbedId of merge.absorbIds) {
      const absorbed = beforeState(db, absorbedId);
      if (isActiveCommitment(absorbed)) closes += 1;
    }
    diffs.push({
      id: merge.survivorId,
      before,
      after: { ...before, mergedFrom: merge.absorbIds, content: merge.mergedContent ?? '(union of source contents)' },
    });
  }

  const newItems = patch.newCaptures.map((item, index) => {
    if (item.kind === 'commitment') opens += 1;
    return {
      key: `new:${index}`, content: item.content, kind: item.kind,
      tier: item.kind === 'log' ? null : (item.tier ?? 'floor'), tags: item.tags,
    };
  });

  const projectedActive = currentActive + opens - closes;
  if (projectedActive > cap) {
    warnings.push(`Applying all selected items would leave ${projectedActive} active commitments (cap ${cap}). Drop or finish one first.`);
  }

  return {
    diffs, warnings, errors: parsed.errors,
    updateCount: patch.updates.length, mergeCount: patch.merges.length, newCount: patch.newCaptures.length,
    newItems, cap, activeCommitments: currentActive, projectedActive,
  };
}

export function applyPatch(db: Database.Database, patch: ValidatedPatch, selectedIds?: string[]): {
  affected: number; merges: number; created: number; warnings: string[]; activeCommitments: number; cap: number;
} {
  const clean = sanitizePatch(db, patch);
  const updates = selectedIds ? clean.patch.updates.filter((update) => selectedIds.includes(update.id)) : clean.patch.updates;
  const merges = selectedIds ? clean.patch.merges.filter((merge) => selectedIds.includes(merge.survivorId)) : clean.patch.merges;
  const newCaptures = selectedIds
    ? clean.patch.newCaptures.filter((_item, index) => selectedIds.includes(`new:${index}`))
    : clean.patch.newCaptures;
  const created = newCaptures.length;
  let mergeCount = 0;

  db.transaction(() => {
    for (const update of updates) {
      const current = getCapture(db, update.id);
      if (!current) continue;
      const kind: CaptureKind = update.kind ?? current.kind;
      const tier = resolveTier(kind, update.tier, current.tier);
      const sets: string[] = ['kind = ?', 'tier = ?'];
      const params: unknown[] = [kind, tier];
      if (update.content !== undefined) { sets.push('content = ?'); params.push(update.content); }
      if (update.status) { sets.push('status = ?'); params.push(update.status); }
      if (update.isPinned !== undefined) { sets.push('is_pinned = ?'); params.push(update.isPinned ? 1 : 0); }
      sets.push('updated_at = ?'); params.push(Date.now());
      db.prepare(`UPDATE captures SET ${sets.join(', ')} WHERE id = ?`).run(...params, update.id);

      if (update.addTags?.length || update.removeTags?.length) {
        const removed = new Set(update.removeTags ?? []);
        setCaptureTags(db, update.id, [...new Set([...current.tags.filter((tag) => !removed.has(tag)), ...(update.addTags ?? [])])]);
      }
      if (update.reminderDueIso !== undefined) {
        if (update.reminderDueIso === null) db.prepare('DELETE FROM reminders WHERE capture_id = ?').run(update.id);
        else {
          const dueAt = Date.parse(update.reminderDueIso);
          if (Number.isFinite(dueAt)) {
            upsertReminder(db, update.id, {
              dueAt, state: 'pending', keepRecurrence: true,
              ...(update.recurrence !== undefined ? { recurrence: update.recurrence } : {}),
            });
          }
        }
      } else if (update.recurrence !== undefined) {
        const existing = getCapture(db, update.id)?.reminder;
        if (existing) upsertReminder(db, update.id, { dueAt: existing.dueAt, recurrence: update.recurrence, state: existing.state, snoozeCount: existing.snoozeCount });
      }
      if (update.status === 'done' || update.status === 'dropped') {
        const reminder = getCapture(db, update.id)?.reminder;
        if (reminder) {
          upsertReminder(db, update.id, {
            dueAt: reminder.dueAt, recurrence: reminder.recurrence, snoozeCount: reminder.snoozeCount,
            state: update.status === 'done' ? 'done' : 'killed', lastNotifiedAt: reminder.lastNotifiedAt,
          });
        }
      }
      syncCaptureFts(db, update.id);
    }

    for (const merge of merges) {
      mergeCaptures(db, { survivorId: merge.survivorId, absorbIds: merge.absorbIds, mergedContent: merge.mergedContent });
      mergeCount += 1;
    }

    for (const item of newCaptures) {
      const id = nanoid();
      const now = Date.now();
      const kind: CaptureKind = item.kind;
      const tier: CaptureTier | null = kind === 'log' ? null : (item.tier ?? 'floor');
      db.prepare(
        `INSERT INTO captures (id, content, kind, tier, status, is_pinned, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', 0, ?, ?)`,
      ).run(id, item.content, kind, tier, now, now);
      setCaptureTags(db, id, item.tags);
      const dueAt = item.reminderDueIso ? Date.parse(item.reminderDueIso) : null;
      if (dueAt !== null && Number.isFinite(dueAt)) {
        upsertReminder(db, id, { dueAt, state: 'pending', recurrence: item.recurrence ?? null });
      }
      syncCaptureFts(db, id);
    }

    // A single patch may close some commitments and open others; validate the net result, then roll back if over.
    assertCommitmentCapSatisfied(db);
  })();

  const result = {
    affected: updates.length, merges: mergeCount, created, warnings: clean.warnings,
    activeCommitments: activeCommitmentCount(db), cap: activeCommitmentCap(db),
  };
  emit('capture.bulk', result);
  return result;
}
