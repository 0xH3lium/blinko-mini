import type Database from 'better-sqlite3';
import {
  CAPTURE_KINDS, CAPTURE_STATUSES, CAPTURE_TIERS, deleteCaptureFts, deleteOrphanTags,
  getCapture, getCaptureRow, getReminder, getSetting, listCaptures, listTags, setCaptureTags, syncCaptureFts,
  upsertReminder,
  type Capture, type CaptureFilters, type CaptureKind, type CapturePage, type CaptureStatus, type CaptureTier,
} from '../db/queries.js';
import { fetchReadable, nextDueAt, tomorrowAt } from '../engine/deterministic.js';
import {
  activeCommitmentCap, activeCommitmentCount, assertCanOpenCommitment, capMessage, floorMaxSnoozes, validateRecurrence,
} from './commitments.js';
import { ServiceError } from './errors.js';
import { emit } from './events.service.js';

export { ServiceError };

export interface UpdateCaptureInput {
  content?: string;
  kind?: CaptureKind;
  tier?: CaptureTier | null;
  status?: CaptureStatus;
  isPinned?: boolean;
  touch?: boolean;
  deletedAt?: number | null;
  tags?: string[];
  sourceUrl?: string | null;
  urlTitle?: string | null;
  urlExcerpt?: string | null;
  createdAt?: number;
  reminder?: {
    dueAt: number;
    state?: 'pending' | 'notified' | 'done' | 'killed';
    snoozeCount?: number;
    recurrence?: string | null;
  } | null;
}

export type BulkAction =
  | { type: 'kind'; value: CaptureKind }
  | { type: 'tier'; value: CaptureTier }
  | { type: 'status'; value: CaptureStatus }
  | { type: 'isPinned'; value: boolean }
  | { type: 'addTags'; value: string[] }
  | { type: 'removeTags'; value: string[] }
  | { type: 'trash' }
  | { type: 'restore' };

export type ReminderAction = 'done' | 'snooze1' | 'snooze4' | 'tomorrow' | 'week' | 'drop';

const SNOOZE_ACTIONS: ReminderAction[] = ['snooze1', 'snooze4', 'tomorrow', 'week'];

function isActiveCommitment(row: { kind: string; status: string; deleted_at: number | null }): boolean {
  return row.kind === 'commitment' && row.status === 'active' && row.deleted_at === null;
}

export class CapturesService {
  constructor(readonly db: Database.Database) {}

  list(filters: CaptureFilters = {}): CapturePage { return listCaptures(this.db, filters); }

  get(id: string): Capture | undefined { return getCapture(this.db, id); }

  tags(includeDeleted = false): Array<{ name: string; count: number }> { return listTags(this.db, includeDeleted); }

  update(id: string, patch: UpdateCaptureInput): Capture | undefined {
    const current = getCaptureRow(this.db, id);
    if (!current) return undefined;
    if (patch.content !== undefined && !patch.content.trim()) throw new ServiceError('content must be non-empty');
    if (patch.kind !== undefined && !CAPTURE_KINDS.includes(patch.kind)) throw new ServiceError('invalid kind');
    if (patch.tier !== undefined && patch.tier !== null && !CAPTURE_TIERS.includes(patch.tier)) throw new ServiceError('invalid tier');
    if (patch.status !== undefined && !CAPTURE_STATUSES.includes(patch.status)) throw new ServiceError('invalid status');

    const nextKind: CaptureKind = patch.kind ?? current.kind;
    const nextTier: CaptureTier | null = nextKind === 'log' ? null : (patch.tier ?? current.tier ?? 'floor');
    const nextStatus: CaptureStatus = patch.status ?? current.status;
    const nextDeleted = patch.deletedAt === undefined ? current.deleted_at : patch.deletedAt;

    const opensSlot = nextKind === 'commitment' && nextStatus === 'active' && nextDeleted === null && !isActiveCommitment(current);
    if (opensSlot) assertCanOpenCommitment(this.db);

    const nextRecurrence = patch.reminder && patch.reminder.recurrence !== undefined
      ? validateRecurrence(patch.reminder.recurrence)
      : undefined;

    this.db.transaction(() => {
      const sets: string[] = [];
      const params: unknown[] = [];
      const set = (column: string, value: unknown) => { sets.push(`${column} = ?`); params.push(value); };
      if (patch.content !== undefined) set('content', patch.content);
      if (patch.kind !== undefined) set('kind', nextKind);
      set('tier', nextTier);
      if (patch.status !== undefined) set('status', patch.status);
      if (patch.isPinned !== undefined) set('is_pinned', patch.isPinned ? 1 : 0);
      if (patch.deletedAt !== undefined) set('deleted_at', patch.deletedAt);
      if (patch.sourceUrl !== undefined) set('source_url', patch.sourceUrl);
      if (patch.urlTitle !== undefined) set('url_title', patch.urlTitle);
      if (patch.urlExcerpt !== undefined) set('url_excerpt', patch.urlExcerpt);
      if (patch.createdAt !== undefined) set('created_at', patch.createdAt);
      set('updated_at', Date.now());
      this.db.prepare(`UPDATE captures SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);

      if (patch.tags !== undefined) {
        setCaptureTags(this.db, id, patch.tags);
        deleteOrphanTags(this.db);
      }
      if (patch.reminder !== undefined) {
        if (patch.reminder === null) this.db.prepare('DELETE FROM reminders WHERE capture_id = ?').run(id);
        else {
          const existing = getReminder(this.db, id);
          const future = patch.reminder.dueAt > Date.now();
          const terminal = patch.reminder.state === 'done' || patch.reminder.state === 'killed';
          upsertReminder(this.db, id, {
            dueAt: patch.reminder.dueAt,
            state: patch.reminder.state ?? (future && !terminal ? 'pending' : existing?.state ?? 'pending'),
            snoozeCount: patch.reminder.snoozeCount ?? existing?.snoozeCount ?? 0,
            recurrence: nextRecurrence !== undefined ? nextRecurrence : existing?.recurrence ?? null,
            lastNotifiedAt: existing?.lastNotifiedAt ?? null,
          });
        }
      }
      if (patch.status === 'done' || patch.status === 'dropped') {
        const reminder = getReminder(this.db, id);
        if (reminder) {
          upsertReminder(this.db, id, {
            dueAt: reminder.dueAt, recurrence: reminder.recurrence, snoozeCount: reminder.snoozeCount,
            state: patch.status === 'done' ? 'done' : 'killed', lastNotifiedAt: reminder.lastNotifiedAt,
          });
        }
      }
      syncCaptureFts(this.db, id);
    })();

    const updated = getCapture(this.db, id);
    emit('capture.updated', updated);
    return updated;
  }

  /** Shared by bot callbacks, Commitments view and Inspector. All timezone math is server-side. */
  reminderAction(id: string, action: ReminderAction): Capture | undefined {
    const capture = getCapture(this.db, id);
    if (!capture) return undefined;
    const reminder = capture.reminder;

    // A commitment without a due date still has "complete" and "drop" semantics; only the
    // timed actions (snooze/reschedule) require a reminder row to exist.
    if (!reminder) {
      if (action === 'done' || action === 'drop') {
        return this.update(id, { status: action === 'done' ? 'done' : 'dropped' });
      }
      return undefined;
    }

    const isSnooze = SNOOZE_ACTIONS.includes(action);
    if (isSnooze && capture.kind === 'commitment' && capture.tier === 'floor') {
      const limit = floorMaxSnoozes(this.db);
      if (reminder.snoozeCount >= limit) {
        throw new ServiceError('Snooze limit reached for floor commitment. Complete it or drop it.', 400);
      }
    }

    const timeZone = getSetting(this.db, 'owner_timezone', 'Asia/Tehran');
    const now = Date.now();
    let dueAt = reminder.dueAt;
    let state: 'pending' | 'notified' | 'done' | 'killed' = 'pending';
    let status: CaptureStatus | undefined;
    let snoozeCount = reminder.snoozeCount;

    if (action === 'done') {
      if (reminder.recurrence) {
        // Anchor on the scheduled occurrence, not on "now": completing a weekly task early
        // must advance a full cycle instead of re-firing in a few hours. An unparseable
        // recurrence completes the capture rather than silently nagging every day.
        const anchor = Math.max(now, reminder.dueAt);
        const next = nextDueAt(reminder.recurrence, anchor, timeZone);
        if (next) {
          dueAt = next;
          snoozeCount = 0;
        } else {
          state = 'done';
          status = 'done';
        }
      } else {
        state = 'done';
        status = 'done';
      }
    } else if (action === 'drop') {
      state = 'killed';
      status = 'dropped';
    } else {
      if (action === 'snooze1') dueAt = now + 3_600_000;
      else if (action === 'snooze4') dueAt = now + 4 * 3_600_000;
      else if (action === 'tomorrow') dueAt = tomorrowAt(9, 0, new Date(now), timeZone);
      else dueAt = now + 7 * 86_400_000;
      snoozeCount += 1;
    }

    this.db.transaction(() => {
      upsertReminder(this.db, id, { dueAt, state, snoozeCount, recurrence: reminder.recurrence, lastNotifiedAt: null });
      if (status) this.db.prepare('UPDATE captures SET status = ?, updated_at = ? WHERE id = ?').run(status, now, id);
    })();

    const updated = getCapture(this.db, id);
    emit('reminder.updated', { captureId: id, state, dueAt });
    emit('capture.updated', updated);
    return updated;
  }

  /** Soft-delete by default; permanent=true is handled by the route calling hardDelete. */
  remove(id: string): boolean {
    const now = Date.now();
    const result = this.db.prepare('UPDATE captures SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL').run(now, now, id);
    if (result.changes > 0) emit('capture.deleted', { id });
    return result.changes > 0;
  }

  hardDelete(id: string): boolean {
    const run = this.db.transaction(() => {
      deleteCaptureFts(this.db, id);
      const result = this.db.prepare('DELETE FROM captures WHERE id = ?').run(id);
      if (result.changes > 0) deleteOrphanTags(this.db);
      return result.changes > 0;
    });
    const removed = run();
    if (removed) emit('capture.deleted', { id });
    return removed;
  }

  restore(id: string): boolean {
    const row = getCaptureRow(this.db, id);
    if (!row || row.deleted_at === null) return false;
    if (isActiveCommitment({ ...row, deleted_at: null })) assertCanOpenCommitment(this.db);
    const restored = this.db.transaction(() => {
      const result = this.db.prepare('UPDATE captures SET deleted_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL').run(Date.now(), id);
      if (result.changes > 0) syncCaptureFts(this.db, id);
      return result.changes > 0;
    })();
    if (restored) emit('capture.restored', { id });
    return restored;
  }

  async fetchUrlMetadata(id: string, url?: string): Promise<Capture | undefined> {
    const capture = getCapture(this.db, id);
    if (!capture) return undefined;
    const target = url ?? capture.sourceUrl;
    if (!target) throw new ServiceError('No source URL to fetch');
    const readable = await fetchReadable(target);
    if (!readable) throw new ServiceError('Could not fetch a readable article from that URL');
    this.db.prepare('UPDATE captures SET source_url = ?, url_title = ?, url_excerpt = ?, updated_at = ? WHERE id = ?')
      .run(readable.url, readable.title, readable.excerpt, Date.now(), id);
    syncCaptureFts(this.db, id);
    const updated = getCapture(this.db, id);
    emit('capture.updated', updated);
    return updated;
  }

  bulkAction(ids: string[], action: BulkAction): { affected: number } {
    const rows = ids.map((id) => getCaptureRow(this.db, id)).filter((row): row is NonNullable<typeof row> => row !== undefined);
    this.assertBulkCap(rows, action);

    const existing = rows.map((row) => row.id);
    this.db.transaction(() => {
      for (const id of existing) {
        const capture = getCapture(this.db, id);
        if (!capture) continue;
        if (action.type === 'trash') {
          this.db.prepare('UPDATE captures SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL').run(Date.now(), Date.now(), id);
        } else if (action.type === 'restore') {
          this.db.prepare('UPDATE captures SET deleted_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL').run(Date.now(), id);
        } else if (action.type === 'kind') {
          const tier = action.value === 'log' ? null : (capture.tier ?? 'floor');
          this.db.prepare('UPDATE captures SET kind = ?, tier = ?, updated_at = ? WHERE id = ?').run(action.value, tier, Date.now(), id);
        } else if (action.type === 'tier') {
          this.db.prepare("UPDATE captures SET kind = 'commitment', tier = ?, updated_at = ? WHERE id = ?").run(action.value, Date.now(), id);
        } else if (action.type === 'status') {
          this.db.prepare('UPDATE captures SET status = ?, updated_at = ? WHERE id = ?').run(action.value, Date.now(), id);
          if (action.value === 'done' || action.value === 'dropped') {
            const reminder = getReminder(this.db, id);
            if (reminder) {
              upsertReminder(this.db, id, {
                dueAt: reminder.dueAt, recurrence: reminder.recurrence, snoozeCount: reminder.snoozeCount,
                state: action.value === 'done' ? 'done' : 'killed', lastNotifiedAt: reminder.lastNotifiedAt,
              });
            }
          }
        } else if (action.type === 'isPinned') {
          this.db.prepare('UPDATE captures SET is_pinned = ?, updated_at = ? WHERE id = ?').run(action.value ? 1 : 0, Date.now(), id);
        } else if (action.type === 'addTags') {
          setCaptureTags(this.db, id, [...new Set([...capture.tags, ...action.value])]);
        } else if (action.type === 'removeTags') {
          const removed = new Set(action.value);
          setCaptureTags(this.db, id, capture.tags.filter((tag) => !removed.has(tag)));
        }
        syncCaptureFts(this.db, id);
      }
      deleteOrphanTags(this.db);
    })();

    emit('capture.bulk', { affected: existing.length, ids: existing, action: action.type });
    return { affected: existing.length };
  }

  private assertBulkCap(
    rows: Array<{ kind: string; status: string; deleted_at: number | null }>,
    action: BulkAction,
  ): void {
    const openable = rows.filter((row) => row.status === 'active' && row.deleted_at === null);
    let opens = 0;
    if (action.type === 'kind' && action.value === 'commitment') {
      opens = openable.filter((row) => row.kind !== 'commitment').length;
    } else if (action.type === 'tier') {
      opens = openable.filter((row) => row.kind !== 'commitment').length;
    } else if (action.type === 'status' && action.value === 'active') {
      opens = rows.filter((row) => row.kind === 'commitment' && row.deleted_at === null && row.status !== 'active').length;
    } else if (action.type === 'restore') {
      opens = rows.filter((row) => row.kind === 'commitment' && row.status === 'active' && row.deleted_at !== null).length;
    }
    if (opens === 0) return;
    const projected = activeCommitmentCount(this.db) + opens;
    const cap = activeCommitmentCap(this.db);
    if (projected > cap) throw new ServiceError(capMessage(projected, cap), 409);
  }
}

let service: CapturesService | undefined;

export function getCapturesService(): CapturesService {
  if (!service) throw new Error('CapturesService not initialized');
  return service;
}

export function initCapturesService(db: Database.Database): CapturesService {
  if (!service || service.db !== db) service = new CapturesService(db);
  return service;
}
