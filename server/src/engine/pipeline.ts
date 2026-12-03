import type Database from 'better-sqlite3';
import { nanoid } from 'nanoid';
import {
  deleteCaptureFts, getCapture, setCaptureTags, syncCaptureFts,
  upsertReminder, type Capture, type CaptureKind, type CaptureStatus, type CaptureTier,
} from '../db/queries.js';
import { nextDueAt, ownerTimeZone, runDeterministic, smartDefaultDueAt } from './deterministic.js';
import { activeCommitmentCap, activeCommitmentCount, assertCanOpenCommitment, capMessage, validateRecurrence } from '../services/commitments.js';
import { ServiceError } from '../services/errors.js';
import { emit } from '../services/events.service.js';

export interface CreateCaptureManualInput {
  content: string;
  kind?: CaptureKind;
  tier?: CaptureTier | null;
  status?: CaptureStatus;
  isPinned?: boolean;
  tags?: string[];
  sourceUrl?: string | null;
  urlTitle?: string | null;
  urlExcerpt?: string | null;
  createdAt?: number;
  reminderDueAt?: number | null;
  recurrence?: string | null;
  fetchUrl?: boolean;
  skipUrlFetch?: boolean;
}

export interface IngestCaptureAutoInput {
  content: string;
  tgMessageId?: number;
  tgChatId?: number;
  replyToTgMessageId?: number;
  skipUrlFetch?: boolean;
  forwarded?: Record<string, unknown>;
  /** Telegram: never lose the user's text when the commitment cap is reached. */
  fallbackLogOnCap?: boolean;
}

export interface PipelineResult {
  capture: Capture | undefined;
  kind: CaptureKind;
  tier: CaptureTier | null;
  reminderDueAt: number | null;
  capFallback: boolean;
  activeCount: number;
  cap: number;
}

function normalizeTier(kind: CaptureKind, tier: CaptureTier | null | undefined): CaptureTier | null {
  if (kind === 'log') return null;
  return tier ?? 'floor';
}

function resolveCommitmentDueAt(
  db: Database.Database,
  kind: CaptureKind,
  parsedDueAt: number | null,
  recurrence: string | null,
  now: number,
): number | null {
  if (kind !== 'commitment' && !recurrence) return null;
  const timeZone = ownerTimeZone(db);
  if (parsedDueAt) return parsedDueAt;
  if (recurrence) return nextDueAt(recurrence, now, timeZone);
  return kind === 'commitment' ? smartDefaultDueAt(new Date(now), timeZone) : null;
}

export async function createCaptureManual(db: Database.Database, input: CreateCaptureManualInput): Promise<PipelineResult> {
  const kind: CaptureKind = input.kind ?? 'log';
  const tier = normalizeTier(kind, input.tier);
  const status: CaptureStatus = input.status ?? 'active';
  if (kind === 'commitment' && status === 'active') assertCanOpenCommitment(db);

  const id = nanoid();
  const now = Date.now();
  let sourceUrl = input.sourceUrl ?? null;
  let urlTitle = input.urlTitle ?? null;
  let urlExcerpt = input.urlExcerpt ?? null;
  if (input.fetchUrl === true && sourceUrl && (!urlTitle || !urlExcerpt)) {
    const { fetchReadable } = await import('./deterministic.js');
    const readable = await fetchReadable(sourceUrl);
    if (readable) {
      sourceUrl = readable.url;
      urlTitle = urlTitle || readable.title || null;
      urlExcerpt = urlExcerpt || readable.excerpt || null;
    }
  }

  const createdAt = input.createdAt ?? now;
  const recurrence = validateRecurrence(input.recurrence);
  const recurringDueAt = recurrence ? nextDueAt(recurrence, createdAt, ownerTimeZone(db)) : null;
  const reminderDueAt = kind === 'commitment'
    ? (input.reminderDueAt ?? recurringDueAt ?? smartDefaultDueAt(new Date(createdAt), ownerTimeZone(db)))
    : (input.reminderDueAt ?? recurringDueAt);

  db.transaction(() => {
    db.prepare(
      `INSERT INTO captures
         (id, content, kind, tier, status, is_pinned, source_url, url_title, url_excerpt, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, input.content, kind, tier, status, input.isPinned ? 1 : 0, sourceUrl, urlTitle, urlExcerpt, createdAt, now);
    setCaptureTags(db, id, input.tags ?? []);
    if (reminderDueAt !== null) {
      upsertReminder(db, id, { dueAt: reminderDueAt, state: 'pending', recurrence });
    }
    syncCaptureFts(db, id);
  })();

  const capture = getCapture(db, id);
  emit('capture.created', capture);
  return {
    capture, kind, tier, reminderDueAt, capFallback: false,
    activeCount: activeCommitmentCount(db), cap: activeCommitmentCap(db),
  };
}

/** Deterministic ingestion: micro-syntax -> kind/tier/tags/reminder -> FTS. No model calls. */
export async function ingestCaptureAuto(db: Database.Database, input: IngestCaptureAutoInput): Promise<PipelineResult> {
  const deterministic = await runDeterministic(input.content, new Date(), { db, skipUrlFetch: input.skipUrlFetch === true });
  return commitAutoIngest(db, input, deterministic);
}

function commitAutoIngest(
  db: Database.Database,
  input: IngestCaptureAutoInput,
  deterministic: Awaited<ReturnType<typeof runDeterministic>>,
): PipelineResult {
  let kind: CaptureKind = deterministic.kind;
  let tier: CaptureTier | null = normalizeTier(deterministic.kind, deterministic.tier);
  let capFallback = false;

  if (kind === 'commitment') {
    const count = activeCommitmentCount(db);
    const cap = activeCommitmentCap(db);
    if (count >= cap) {
      if (input.fallbackLogOnCap) {
        kind = 'log';
        tier = null;
        capFallback = true;
      } else {
        throw new ServiceError(capMessage(count, cap), 409);
      }
    }
  }

  const id = nanoid();
  const now = Date.now();
  const reminderDueAt = resolveCommitmentDueAt(db, kind, deterministic.parsedDueAt, deterministic.recurrence, now);

  db.transaction(() => {
    db.prepare(
      `INSERT INTO captures
         (id, content, kind, tier, status, is_pinned, source_url, url_title, url_excerpt, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`,
    ).run(id, deterministic.text, kind, tier, deterministic.isPinned ? 1 : 0,
      deterministic.sourceUrl, deterministic.urlTitle, deterministic.urlExcerpt, now, now);

    const tags = input.forwarded ? [...deterministic.tags, 'forwarded'] : deterministic.tags;
    setCaptureTags(db, id, tags);
    if (input.tgMessageId !== undefined && input.tgChatId !== undefined) {
      db.prepare('INSERT OR REPLACE INTO telegram_messages (tg_message_id, tg_chat_id, capture_id, role, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(input.tgMessageId, input.tgChatId, id, 'input', now);
    }
    if (reminderDueAt !== null) {
      upsertReminder(db, id, { dueAt: reminderDueAt, state: 'pending', recurrence: deterministic.recurrence });
    }
    syncCaptureFts(db, id);
  })();

  const final = getCapture(db, id)!;
  emit('capture.created', final);
  return {
    capture: final, kind, tier, reminderDueAt, capFallback,
    activeCount: activeCommitmentCount(db), cap: activeCommitmentCap(db),
  };
}

/** Split a multi-note dump: prep asynchronously, then insert all notes in one synchronous transaction. */
export async function ingestBatch(db: Database.Database, rawText: string, delimiter = '\n\n'): Promise<{ created: number; captures: Capture[] }> {
  const notes = rawText.split(delimiter).map((note) => note.trim()).filter((content) => content)
    .map((content) => ({ content, deterministic: undefined as Awaited<ReturnType<typeof runDeterministic>> | undefined }));
  for (const note of notes) {
    note.deterministic = await runDeterministic(note.content, new Date(), { db, skipUrlFetch: true });
  }
  const results = db.transaction(() => notes
    .map((note) => commitAutoIngest(db, { content: note.content, skipUrlFetch: true, fallbackLogOnCap: true }, note.deterministic!).capture)
    .filter((capture): capture is Capture => capture !== undefined))();
  emit('capture.bulk', { created: results.length });
  return { created: results.length, captures: results };
}

export interface MergeInput { survivorId: string; absorbIds: string[]; mergedContent?: string }

/** Stitch captures: union tags, keep the survivor's kind/tier, soft-delete absorbed rows. */
export function mergeCaptures(db: Database.Database, input: MergeInput): Capture | undefined {
  const survivor = getCapture(db, input.survivorId);
  if (!survivor) return undefined;
  const absorbed = input.absorbIds
    .map((id) => getCapture(db, id))
    .filter((capture): capture is Capture => capture !== undefined && capture.id !== input.survivorId);
  db.transaction(() => {
    const content = input.mergedContent ?? [survivor.content, ...absorbed.map((capture) => capture.content)].filter(Boolean).join('\n\n');
    const tags = [...new Set([survivor.tags, ...absorbed.map((capture) => capture.tags)].flat())];
    db.prepare('UPDATE captures SET content = ?, updated_at = ? WHERE id = ?').run(content, Date.now(), survivor.id);
    setCaptureTags(db, survivor.id, tags);
    for (const capture of absorbed) {
      db.prepare('UPDATE captures SET deleted_at = ?, updated_at = ? WHERE id = ?').run(Date.now(), Date.now(), capture.id);
      deleteCaptureFts(db, capture.id);
    }
    syncCaptureFts(db, survivor.id);
  })();
  const merged = getCapture(db, survivor.id);
  emit('capture.bulk', { merged: merged?.id, absorbed: absorbed.map((capture) => capture.id) });
  return merged;
}

/** Re-run deterministic extraction after a Telegram edit; kind only changes on an explicit prefix. */
export async function reextractEdited(db: Database.Database, captureId: string, text: string): Promise<Capture | undefined> {
  const existing = getCapture(db, captureId);
  if (!existing) return undefined;
  const parsed = await runDeterministic(text, new Date(), { db, skipUrlFetch: true });

  let kind = existing.kind;
  let tier = existing.tier;
  if (parsed.kindExplicit) {
    const nextKind = parsed.kind;
    const nextTier = normalizeTier(nextKind, parsed.tier);
    const opensSlot = nextKind === 'commitment' && existing.status === 'active' && existing.kind !== 'commitment';
    if (!opensSlot || activeCommitmentCount(db) < activeCommitmentCap(db)) {
      kind = nextKind;
      tier = nextTier;
    }
  }

  db.transaction(() => {
    db.prepare('UPDATE captures SET content = ?, kind = ?, tier = ?, updated_at = ? WHERE id = ?')
      .run(parsed.text, kind, tier, Date.now(), captureId);
    setCaptureTags(db, captureId, [...new Set([...existing.tags, ...parsed.tags])]);
    const dueAt = resolveCommitmentDueAt(db, kind, parsed.parsedDueAt, parsed.recurrence, Date.now());
    if (dueAt !== null) {
      upsertReminder(db, captureId, { dueAt, recurrence: parsed.recurrence, state: 'pending', keepRecurrence: true });
    }
    syncCaptureFts(db, captureId);
  })();
  const updated = getCapture(db, captureId);
  emit('capture.updated', updated);
  return updated;
}
