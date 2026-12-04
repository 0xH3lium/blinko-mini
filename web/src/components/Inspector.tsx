import { useEffect, useMemo, useState } from 'react';
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import {
  CalendarDays, Check, Clock, ExternalLink, Pencil, Pin, RefreshCw, Sparkles, Sunrise, Trash2, Undo2, X,
} from 'lucide-react';
import type { Capture, CaptureKind, CapturePatch, CaptureStatus, CaptureTier, ReminderAction } from '../types/capture';
import { cn, dueLabel, extractHashtags, isOverdue, normalizeTag, relativeTime, toLocalInput } from '../lib/utils';
import { KindBadge } from './ui';
import { RecurrenceField } from './RecurrenceField';
import type { Notify } from '../types/ui';

const STATUSES: CaptureStatus[] = ['active', 'done', 'dropped', 'archived'];

export function Inspector({
  open, detail, allTags, floorMaxSnoozes, onPatch, onClose, onDelete, onRestore, onFetchUrl, onExtract, onReminderAction, notify,
}: {
  open: boolean;
  detail: Capture | null;
  allTags: string[];
  floorMaxSnoozes: number;
  onPatch: (id: string, patch: CapturePatch) => Promise<void>;
  onClose: () => void;
  onDelete: (id: string) => void;
  onRestore: (id: string) => void;
  onFetchUrl: (id: string) => Promise<void>;
  onExtract: (ids: string[]) => void;
  onReminderAction: (id: string, action: ReminderAction) => void;
  notify: Notify;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [tagDraft, setTagDraft] = useState('');
  const [dueDraft, setDueDraft] = useState('');
  const [fetching, setFetching] = useState(false);

  useEffect(() => {
    setEditing(false);
    setDraft(detail?.content ?? '');
    setTagDraft('');
  }, [detail?.id]);

  // Follow server-side reminder changes (action buttons, scheduler) without clobbering content edits.
  useEffect(() => {
    setDueDraft(detail?.reminder ? toLocalInput(detail.reminder.dueAt) : '');
  }, [detail?.id, detail?.reminder?.dueAt]);

  const html = useMemo(() => (detail ? DOMPurify.sanitize(String(marked.parse(detail.content))) : ''), [detail?.content]);

  if (!open) return null;

  if (!detail) {
    return (
      <div className="drawer" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
        <div className="drawer-panel items-center justify-center">
          <p className="text-[12.5px] text-[var(--muted)]">Loading…</p>
          <button type="button" onClick={onClose} className="mt-2 rounded border border-[var(--border)] px-2 py-1 text-[12px] text-[var(--hint)]">Close</button>
        </div>
      </div>
    );
  }

  const deleted = detail.deletedAt !== null;
  const locked = detail.kind === 'commitment' && detail.tier !== 'bet'
    && (detail.reminder?.snoozeCount ?? 0) >= floorMaxSnoozes;

  const patch = (value: CapturePatch) => void onPatch(detail.id, value);
  const addTag = (raw: string) => {
    const tag = normalizeTag(raw);
    if (!tag || detail.tags.includes(tag)) return;
    patch({ tags: [...detail.tags, tag] });
    setTagDraft('');
  };
  const setKind = (kind: CaptureKind) => {
    patch({ kind, tier: kind === 'log' ? null : (detail.tier ?? 'floor') });
  };
  const setTier = (tier: CaptureTier) => patch({ kind: 'commitment', tier });
  const saveReminder = () => {
    const parsed = new Date(dueDraft).getTime();
    if (!Number.isFinite(parsed)) { notify('Choose a valid due date', 'error'); return; }
    patch({ reminder: { dueAt: parsed, recurrence: detail.reminder?.recurrence ?? null, state: 'pending', snoozeCount: detail.reminder?.snoozeCount ?? 0 } });
  };
  /** Recurrence changes apply immediately — the control is discrete, so there is nothing to "save". */
  const saveRecurrence = (next: string | null) => {
    if (!detail.reminder) return;
    patch({ reminder: { dueAt: detail.reminder.dueAt, recurrence: next, state: 'pending', snoozeCount: detail.reminder.snoozeCount } });
  };
  const act = (action: ReminderAction) => {
    if (locked && action !== 'done' && action !== 'drop') {
      notify('Snooze limit reached — execute or drop this floor commitment.', 'error');
      return;
    }
    onReminderAction(detail.id, action);
  };

  return (
    <div className="drawer" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <aside className="drawer-panel animate-rise">
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border)] px-3 py-2">
          <KindBadge capture={detail} />
          <select value={detail.kind} onChange={(event) => setKind(event.target.value as CaptureKind)}
            className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-1 py-1 text-[12px]">
            <option value="log">log</option>
            <option value="commitment">commitment</option>
          </select>
          {detail.kind === 'commitment' ? (
            <select value={detail.tier ?? 'floor'} onChange={(event) => setTier(event.target.value as CaptureTier)}
              className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-1 py-1 text-[12px]">
              <option value="floor">floor</option>
              <option value="bet">bet</option>
            </select>
          ) : null}
          <select value={detail.status} onChange={(event) => patch({ status: event.target.value as CaptureStatus })}
            className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-1 py-1 text-[12px]">
            {STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
          </select>
          <button type="button" onClick={() => patch({ isPinned: !detail.isPinned })} title="Pin"
            className={cn('rounded p-1', detail.isPinned ? 'text-[var(--amber)]' : 'text-[var(--muted)] hover:text-[var(--text)]')}><Pin size={13} /></button>
          <button type="button" onClick={() => onExtract([detail.id])} title="Extract this capture"
            className="rounded p-1 text-[var(--muted)] hover:text-[var(--emerald)]"><Sparkles size={13} /></button>
          {deleted ? (
            <button type="button" onClick={() => onRestore(detail.id)} title="Restore" className="rounded p-1 text-[var(--muted)] hover:text-[var(--emerald)]"><Undo2 size={13} /></button>
          ) : (
            <button type="button" onClick={() => onDelete(detail.id)} title="Trash" className="rounded p-1 text-[var(--muted)] hover:text-[var(--rose)]"><Trash2 size={13} /></button>
          )}
          <button type="button" onClick={onClose} title="Close" className="ml-auto rounded p-1 text-[var(--muted)] hover:text-[var(--text)]"><X size={14} /></button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <Section title="Content">
            {editing ? (
              <div>
                <textarea value={draft} onChange={(event) => setDraft(event.target.value)} dir="auto" rows={8} autoFocus
                  onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { patch({ content: draft }); setEditing(false); } }}
                  className="w-full resize-y rounded border border-[var(--border-strong)] bg-[#0b0f12] p-2.5 text-[14px] leading-relaxed outline-none focus:border-[var(--emerald)]" />
                <div className="mt-2 flex gap-1.5">
                  <button type="button" onClick={() => { patch({ content: draft }); setEditing(false); }} className="rounded bg-[var(--emerald)] px-2 py-1 text-[12px] font-semibold text-[#05130d]">Save ⌘Enter</button>
                  <button type="button" onClick={() => { setDraft(detail.content); setEditing(false); }} className="rounded border border-[var(--border-strong)] px-2 py-1 text-[12px] text-[var(--hint)]">Cancel</button>
                </div>
              </div>
            ) : (
              <div className="group relative">
                <div className="markdown text-[14px]" dir="auto" dangerouslySetInnerHTML={{ __html: html }} />
                <button type="button" onClick={() => setEditing(true)} className="absolute right-0 top-0 rounded border border-[var(--border)] bg-[var(--surface-2)] p-1 text-[var(--muted)] hover:text-[var(--text)]"><Pencil size={11} /></button>
              </div>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <button type="button" onClick={() => patch({ tags: [...new Set([...detail.tags, ...extractHashtags(detail.content)])] })}
                className="rounded border border-[var(--border)] px-2 py-1 text-[12px] text-[var(--hint)] hover:text-[var(--text)]">Extract #tags</button>
              <span className="mono text-[11.5px] text-[var(--muted)]">{relativeTime(detail.createdAt)} · {detail.id.slice(0, 8)}</span>
            </div>
          </Section>

          <Section title={`Tags · ${detail.tags.length}`}>
            <div className="flex flex-wrap items-center gap-1" dir="auto">
              {detail.tags.map((tag) => (
                <button key={tag} type="button" onClick={() => patch({ tags: detail.tags.filter((item) => item !== tag) })}
                  className="mono rounded bg-[var(--emerald-soft)] px-1.5 py-0.5 text-[12px] text-[var(--emerald)]">#{tag} ×</button>
              ))}
              <input value={tagDraft} onChange={(event) => setTagDraft(event.target.value)} dir="auto"
                onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ',') { event.preventDefault(); addTag(tagDraft); } }}
                list="inspector-tags" placeholder="+ tag" className="w-[90px] bg-transparent px-1 py-0.5 text-[12px] outline-none" />
              <datalist id="inspector-tags">{allTags.map((tag) => <option key={tag} value={tag} />)}</datalist>
            </div>
          </Section>

          <Section title="Reminder">
            {detail.reminder ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className={cn('mono flex items-center gap-1 text-[12px]', isOverdue(detail.reminder.dueAt) ? 'text-[var(--rose)]' : 'text-[var(--hint)]')}>
                    <Clock size={11} /> {dueLabel(detail.reminder.dueAt)} · {detail.reminder.state}
                    {detail.reminder.snoozeCount ? ` · snoozed ${detail.reminder.snoozeCount}×` : ''}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <input type="datetime-local" value={dueDraft} onChange={(event) => setDueDraft(event.target.value)}
                    className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-1 text-[12px] outline-none focus:border-[var(--emerald)]" />
                  <button type="button" onClick={saveReminder} className="rounded bg-[var(--emerald)] px-2 py-1 text-[11.5px] font-semibold text-[#05130d]">Save</button>
                  <button type="button" onClick={() => patch({ reminder: null })} className="rounded border border-[var(--border)] px-1.5 py-1 text-[11.5px] text-[var(--rose)]">Remove</button>
                </div>
                <div className="min-w-[150px] flex-1">
                  <RecurrenceField compact value={detail.reminder.recurrence} onChange={saveRecurrence} />
                </div>
                {locked ? (
                  <div className="rounded border border-[var(--rose)]/40 bg-[var(--rose-soft)] p-2">
                    <p className="mono text-[11.5px] text-[var(--rose)]">⚠️ Snooze limit reached — execute or drop:</p>
                    <div className="mt-1.5 flex gap-1">
                      <button type="button" onClick={() => act('done')} className="flex items-center gap-1 rounded border border-[var(--emerald)]/60 px-2 py-1 text-[12px] text-[var(--emerald)]"><Check size={11} /> Done ✓</button>
                      <button type="button" onClick={() => act('drop')} className="flex items-center gap-1 rounded border border-[var(--rose)]/50 px-2 py-1 text-[12px] text-[var(--rose)]"><X size={11} /> Drop (Accept Failure)</button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1">
                    <button type="button" onClick={() => act('done')} className="flex items-center gap-1 rounded border border-[var(--emerald)]/60 px-2 py-1 text-[12px] text-[var(--emerald)]"><Check size={11} /> Done ✓</button>
                    <button type="button" onClick={() => act('snooze1')} className="rounded border border-[var(--border)] px-2 py-1 text-[12px] text-[var(--hint)]">+1h</button>
                    <button type="button" onClick={() => act('snooze4')} className="rounded border border-[var(--border)] px-2 py-1 text-[12px] text-[var(--hint)]">+4h</button>
                    <button type="button" onClick={() => act('tomorrow')} className="flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1 text-[12px] text-[var(--hint)]"><Sunrise size={10} /> Tomorrow</button>
                    <button type="button" onClick={() => act('week')} className="flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1 text-[12px] text-[var(--hint)]"><CalendarDays size={10} /> +1w</button>
                    <button type="button" onClick={() => act('drop')} className="rounded border border-[var(--rose)]/50 px-2 py-1 text-[12px] text-[var(--rose)]">Drop</button>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <input type="datetime-local" value={dueDraft} onChange={(event) => setDueDraft(event.target.value)}
                    className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-1 text-[12px] outline-none" />
                  <button type="button" onClick={saveReminder} className="rounded border border-[var(--border)] px-2 py-1 text-[12px] text-[var(--hint)]">+ Add reminder</button>
                </div>
                {/* No due date, but the commitment can still be closed out. */}
                {detail.kind === 'commitment' && detail.status === 'active' ? (
                  <div className="flex flex-wrap gap-1">
                    <button type="button" onClick={() => act('done')} className="flex items-center gap-1 rounded border border-[var(--emerald)]/60 px-2 py-1 text-[12px] text-[var(--emerald)]"><Check size={11} /> Done ✓</button>
                    <button type="button" onClick={() => act('drop')} className="rounded border border-[var(--rose)]/50 px-2 py-1 text-[12px] text-[var(--rose)]">Drop</button>
                  </div>
                ) : (
                  <span className="mono text-[11px] text-[var(--muted)]">commitments get a smart default automatically</span>
                )}
              </div>
            )}
          </Section>

          <Section title="Source URL">
            {detail.sourceUrl ? (
              <div className="space-y-1.5">
                <a href={detail.sourceUrl} target="_blank" rel="noreferrer" className="mono flex items-center gap-1 break-all text-[12px] text-[var(--cyan)]"><ExternalLink size={10} /> {detail.sourceUrl}</a>
                {detail.urlTitle ? <p className="text-[12.5px] text-[var(--text)]">{detail.urlTitle}</p> : null}
                {detail.urlExcerpt ? <p className="text-[12px] leading-relaxed text-[var(--hint)]">{detail.urlExcerpt}</p> : null}
              </div>
            ) : <p className="text-[12px] text-[var(--muted)]">No URL attached.</p>}
            <div className="mt-2 flex items-center gap-1.5">
              <button type="button" disabled={fetching || !detail.sourceUrl} onClick={() => {
                setFetching(true);
                void onFetchUrl(detail.id).catch((error: unknown) => notify(error instanceof Error ? error.message : 'Fetch failed', 'error')).finally(() => setFetching(false));
              }} className="flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1 text-[12px] text-[var(--hint)] disabled:opacity-40">
                <RefreshCw size={10} className={fetching ? 'animate-spin' : ''} /> Re-fetch Readability
              </button>
            </div>
          </Section>

          <Section title="Timestamps">
            <div className="mono space-y-0.5 text-[11.5px] text-[var(--muted)]">
              <p>created {new Date(detail.createdAt).toLocaleString()}</p>
              <p>updated {new Date(detail.updatedAt).toLocaleString()}</p>
              {deleted ? <p className="text-[var(--rose)]">deleted {new Date(detail.deletedAt!).toLocaleString()}</p> : null}
            </div>
          </Section>
        </div>
      </aside>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-b border-[var(--border)] p-3">
      <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--muted)]">{title}</div>
      <div className="mt-2">{children}</div>
    </section>
  );
}
