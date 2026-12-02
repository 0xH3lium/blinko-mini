import { InlineKeyboard } from 'grammy';
import type { Capture, CaptureTier } from '../db/queries.js';

export const TIER_LABEL: Record<CaptureTier, string> = { floor: 'floor', bet: 'bet' };

const formatters = new Map<string, Intl.DateTimeFormat>();
const dueFormatters = new Map<string, { day: Intl.DateTimeFormat; time: Intl.DateTimeFormat }>();

/** Cached per timezone; owner timezone rarely changes. */
export function formatTime(ts: number, timeZone: string): string {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', { timeZone, dateStyle: 'medium', timeStyle: 'short' });
    formatters.set(timeZone, formatter);
  }
  return formatter.format(new Date(ts));
}

/** Compact "Tue 09:00" for one-line commitment confirmations. */
export function formatDue(ts: number, timeZone: string): string {
  let pair = dueFormatters.get(timeZone);
  if (!pair) {
    pair = {
      day: new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short' }),
      time: new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
    };
    dueFormatters.set(timeZone, pair);
  }
  return `${pair.day.format(new Date(ts))} ${pair.time.format(new Date(ts))}`;
}

export function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

/** Callback payloads are capped at 64 bytes by Telegram; ids are nanoid(21), ops are short. */
export function splitCallback(data: string): { action: string; rest: string[] } {
  const [action = '', ...rest] = data.split(':');
  return { action, rest };
}

/**
 * Reminder keyboard. A floor commitment at its snooze cap only gets execute-or-drop:
 * no snooze button may exist once the anti-snooze limit is reached.
 */
export function reminderKeyboard(captureId: string, options: { locked?: boolean } = {}): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (options.locked) {
    return kb.text('Done ✓', `rem:${captureId}:done`).text('Drop (Accept Failure)', `rem:${captureId}:drop`);
  }
  return kb
    .text('Done ✓', `rem:${captureId}:done`)
    .text('+1h', `rem:${captureId}:snooze1`)
    .text('+4h', `rem:${captureId}:snooze4`)
    .row()
    .text('Tomorrow 9am', `rem:${captureId}:tomorrow`)
    .text('+1w', `rem:${captureId}:week`)
    .text('Drop', `rem:${captureId}:drop`);
}

/** /now card actions: done, optional snoozes, drop. */
export function commitmentKeyboard(captureId: string, options: { locked?: boolean } = {}): InlineKeyboard {
  return reminderKeyboard(captureId, options);
}

/** Single-item card actions: done, pin, trash (+undo). */
export function captureKeyboard(capture: Capture): InlineKeyboard {
  return new InlineKeyboard()
    .text(capture.status === 'done' ? '↩️ Reopen' : 'Done ✓', `cap:${capture.id}:done`)
    .text(capture.isPinned ? '📌 Unpin' : '📌 Pin', `cap:${capture.id}:pin`)
    .text('🗑 Trash', `cap:${capture.id}:trash`);
}

export function undoTrashKeyboard(captureId: string): InlineKeyboard {
  return new InlineKeyboard().text('↩️ Undo', `cap:${captureId}:restore`);
}

/** Search results page with per-item open + paging. */
export function searchKeyboard(items: Capture[], page: number, pageSize: number, total: number): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const capture of items) kb.text(truncate(capture.content, 48), `srch:open:${capture.id}`).row();
  const pages = Math.max(1, Math.ceil(total / pageSize));
  kb.text('⬅️', `srch:page:${Math.max(0, page - 1)}`)
    .text(`${page + 1}/${pages}`, 'noop')
    .text('➡️', `srch:page:${Math.min(pages - 1, page + 1)}`);
  return kb;
}

function kindLabel(capture: Capture): string {
  if (capture.kind === 'log') return 'log';
  return `commitment/${capture.tier ?? 'floor'}`;
}

/** One-line confirmation for a commitment capture: `⏰ [floor] Due Tue 09:00 · 3/5 active`. */
export function renderCommitmentLine(capture: Capture, timeZone: string, activeCount: number, cap: number): string {
  const due = capture.reminder ? formatDue(capture.reminder.dueAt, timeZone) : 'no due date';
  const tier = capture.tier ?? 'floor';
  return `⏰ [${tier}] Due ${due} · ${activeCount}/${cap} active`;
}

/** /now card text. */
export function renderCommitmentCard(capture: Capture, timeZone: string, locked: boolean): string {
  const lines = [`[${capture.tier ?? 'floor'}] ${truncate(capture.content, 300)}`];
  if (capture.reminder) {
    const reminder = capture.reminder;
    const overdue = reminder.dueAt < Date.now() ? ' · OVERDUE' : '';
    lines.push(`Due ${formatTime(reminder.dueAt, timeZone)}${reminder.recurrence ? ` · ↻ ${reminder.recurrence}` : ''}${overdue}`);
    if (reminder.snoozeCount > 0) lines.push(`snoozed ${reminder.snoozeCount}×${locked ? ' · cap reached' : ''}`);
  }
  if (capture.tags.length) lines.push(capture.tags.map((tag) => `#${tag}`).join(' '));
  return lines.join('\n');
}

/** Capture card text for search results / edits. */
export function renderCaptureCard(capture: Capture, timeZone: string): string {
  const lines: string[] = [];
  const flags = [
    kindLabel(capture),
    capture.status !== 'active' ? capture.status : null,
    capture.isPinned ? '📌' : null,
  ].filter(Boolean);
  lines.push(flags.join(' · '));
  lines.push(truncate(capture.content, 600));
  if (capture.tags.length) lines.push(capture.tags.map((tag) => `#${tag}`).join(' '));
  if (capture.reminder) {
    const reminder = capture.reminder;
    lines.push(`⏰ due ${formatTime(reminder.dueAt, timeZone)}${reminder.recurrence ? ` · ↻ ${reminder.recurrence}` : ''}${reminder.snoozeCount ? ` · snoozed ${reminder.snoozeCount}×` : ''}`);
  }
  if (capture.sourceUrl) lines.push(`🔗 ${truncate(capture.sourceUrl, 120)}`);
  lines.push(`id ${capture.id} · ${formatTime(capture.createdAt, timeZone)}`);
  return lines.join('\n');
}
