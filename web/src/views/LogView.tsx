import { useEffect, useMemo, useState } from 'react';
import DOMPurify from 'dompurify';
import {
  ArrowDownUp, Check, CheckCheck, Clock, Inbox, LoaderCircle, Pin, Search, Sparkles, Trash2, Undo2, WandSparkles, X,
} from 'lucide-react';
import type { BulkAction, Capture, CaptureSort, CaptureStatus } from '../types/capture';
import { cn, dueLabel, isOverdue, normalizeTag, relativeTime } from '../lib/utils';
import { KindBadge, StatusBadge, TagList } from '../components/ui';
import type { Notify } from '../types/ui';

const STATUS_FILTERS: Array<{ key: CaptureStatus | 'all'; label: string }> = [
  { key: 'active', label: 'Active' },
  { key: 'done', label: 'Done' },
  { key: 'all', label: 'All' },
];

const SORTS: Array<{ key: CaptureSort; label: string }> = [
  { key: 'recent', label: 'Newest' },
  { key: 'updated', label: 'Updated' },
  { key: 'due', label: 'Due' },
  { key: 'relevance', label: 'Relevance' },
];

/** Small ghost button used in the bulk bar. */
function BulkButton({
  children, onClick, tone = 'default', icon,
}: {
  children: React.ReactNode;
  onClick: () => void;
  tone?: 'default' | 'emerald' | 'rose' | 'amber';
  icon?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex items-center gap-1 rounded-md border px-2 py-1 text-[12px] font-medium transition active:scale-[0.97]',
        tone === 'emerald' ? 'border-[var(--emerald)]/50 text-[var(--emerald)] hover:bg-[var(--emerald-soft)]'
          : tone === 'rose' ? 'border-[var(--rose)]/45 text-[var(--rose)] hover:bg-[var(--rose-soft)]'
            : tone === 'amber' ? 'border-[var(--amber)]/45 text-[var(--amber)] hover:bg-[var(--amber-soft)]'
              : 'border-[var(--border-strong)] text-[var(--hint)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]',
      )}
    >
      {icon}{children}
    </button>
  );
}

/** Icon-only card action; reveals its label on hover/focus. */
function CardAction({
  label, onClick, tone = 'default', icon, active,
}: {
  label: string;
  onClick: () => void;
  tone?: 'default' | 'emerald' | 'rose' | 'amber';
  icon: React.ReactNode;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={cn(
        'rounded-md border border-transparent p-1.5 transition hover:bg-[var(--surface-hover)] active:scale-90',
        tone === 'emerald' ? 'text-[var(--muted)] hover:border-[var(--emerald)]/30 hover:bg-[var(--emerald-soft)] hover:text-[var(--emerald)]'
          : tone === 'rose' ? 'text-[var(--muted)] hover:border-[var(--rose)]/30 hover:bg-[var(--rose-soft)] hover:text-[var(--rose)]'
            : tone === 'amber' ? 'text-[var(--muted)] hover:border-[var(--amber)]/30 hover:bg-[var(--amber-soft)] hover:text-[var(--amber)]'
              : 'text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]',
        active && 'text-[var(--amber)]',
      )}
    >
      {icon}
    </button>
  );
}

export function LogView({
  captures, total, query, onQuery, status, onStatus, sort, onSort, trashMode, onTrashMode,
  selectedId, onSelect, onBulk, onDelete, onRestore, onEmptyTrash, onPin, onDone, onExtract,
  onLoadMore, hasMore, notify,
}: {
  captures: Capture[];
  total: number;
  query: string;
  onQuery: (query: string) => void;
  status: CaptureStatus | 'all';
  onStatus: (status: CaptureStatus | 'all') => void;
  sort: CaptureSort;
  onSort: (sort: CaptureSort) => void;
  trashMode: boolean;
  onTrashMode: (value: boolean) => void;
  selectedId: string | null;
  onSelect: (capture: Capture) => void;
  onBulk: (ids: string[], action: BulkAction) => void;
  onDelete: (capture: Capture) => void;
  onRestore: (id: string) => void;
  onEmptyTrash: () => void;
  onPin: (capture: Capture) => void;
  onDone: (capture: Capture) => void;
  onExtract: (ids?: string[]) => void;
  onLoadMore: () => void;
  hasMore: boolean;
  notify: Notify;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [tagDraft, setTagDraft] = useState('');

  useEffect(() => { setSelected(new Set()); }, [trashMode, status, query]);

  const allSelected = captures.length > 0 && captures.every((capture) => selected.has(capture.id));
  const toggle = (id: string) => setSelected((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(captures.map((capture) => capture.id)));

  const selectedIds = useMemo(() => [...selected], [selected]);

  function addTagToSelection(): void {
    const tag = normalizeTag(tagDraft);
    if (!tag) { notify('Enter a valid tag', 'error'); return; }
    onBulk(selectedIds, { type: 'addTags', value: [tag] });
    setTagDraft('');
    setSelected(new Set());
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* ---------------------------------------------------------------- toolbar */}
      <div className="shrink-0 border-b border-[var(--border)] bg-gradient-to-b from-[#0c1014] to-[#0a0d10] px-3 pb-2.5 pt-2.5">
        <div className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-2 transition focus-within:border-[var(--emerald)]/50 focus-within:bg-[var(--surface)]">
            <Search size={13} className="shrink-0 text-[var(--muted)]" />
            <input
              value={query}
              onChange={(event) => onQuery(event.target.value)}
              dir="auto"
              placeholder="Search · b:commitment  #tag  due:today  has:url"
              className="min-w-0 flex-1 bg-transparent text-[13.5px] outline-none placeholder:text-[var(--muted)]"
            />
            {query ? (
              <button type="button" onClick={() => onQuery('')} title="Clear search"
                className="shrink-0 rounded p-0.5 text-[var(--muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
                <X size={12} />
              </button>
            ) : (
              <span className="mono hidden shrink-0 rounded border border-[var(--border)] px-1 py-px text-[11px] text-[var(--muted)] sm:block">/</span>
            )}
          </div>
          <button
            type="button"
            onClick={() => onTrashMode(!trashMode)}
            title="Trash"
            className={cn(
              'flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-[12.5px] font-medium transition active:scale-[0.97]',
              trashMode
                ? 'border-[var(--rose)]/60 bg-[var(--rose-soft)] text-[var(--rose)]'
                : 'border-[var(--border-strong)] text-[var(--hint)] hover:border-[var(--rose)]/40 hover:text-[var(--text)]',
            )}
          >
            <Trash2 size={13} /> <span className="hidden sm:inline">Trash</span>
          </button>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {trashMode ? (
            <>
              <span className="mono flex items-center gap-1.5 rounded-md border border-[var(--rose)]/30 bg-[var(--rose-soft)] px-2 py-1 text-[12px] uppercase tracking-wider text-[var(--rose)]">
                <Trash2 size={10} /> soft-deleted
              </span>
              {total > 0 ? (
                <button type="button" onClick={onEmptyTrash}
                  className="rounded-md border border-[var(--rose)]/50 px-2 py-1 text-[12px] text-[var(--rose)] transition hover:bg-[var(--rose-soft)]">
                  Empty trash
                </button>
              ) : null}
            </>
          ) : (
            <div className="flex items-center gap-0.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)]/70 p-0.5">
              {STATUS_FILTERS.map((item) => (
                <button key={item.key} type="button" onClick={() => onStatus(item.key)}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-[12px] font-medium tracking-wide transition',
                    status === item.key
                      ? 'bg-[var(--emerald-soft)] text-[var(--emerald)] shadow-[inset_0_0_0_1px_rgba(52,211,153,0.28)]'
                      : 'text-[var(--hint)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]',
                  )}>
                  {item.label}
                </button>
              ))}
            </div>
          )}

          <span className="mono text-[12px] tabular text-[var(--muted)]">
            {total} {total === 1 ? 'item' : 'items'}
          </span>

          <div className="ml-auto flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-2)]/70 px-1.5 py-1">
            <ArrowDownUp size={10} className="text-[var(--muted)]" />
            <select
              value={sort}
              onChange={(event) => onSort(event.target.value as CaptureSort)}
              aria-label="Sort captures"
              className="cursor-pointer bg-transparent text-[12px] text-[var(--hint)] outline-none"
            >
              {SORTS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
            </select>
          </div>
        </div>
      </div>

      {/* ---------------------------------------------------------------- bulk bar */}
      {selected.size > 0 ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--emerald)]/25 bg-[var(--emerald-soft)] px-3 py-2">
          <button type="button" onClick={toggleAll}
            className="flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-1 text-[12px] text-[var(--hint)] transition hover:text-[var(--text)]">
            {allSelected ? <X size={11} /> : <CheckCheck size={11} />} {allSelected ? 'Clear' : 'All'}
          </button>
          <span className="mono rounded-md bg-[var(--emerald)]/15 px-1.5 py-0.5 text-[12px] font-semibold text-[var(--emerald)] tabular">
            {selected.size} selected
          </span>
          {trashMode ? (
            <BulkButton tone="emerald" icon={<Undo2 size={11} />} onClick={() => onBulk(selectedIds, { type: 'restore' })}>Restore</BulkButton>
          ) : (
            <>
              <BulkButton tone="emerald" onClick={() => onBulk(selectedIds, { type: 'status', value: 'done' })}>Done</BulkButton>
              <BulkButton onClick={() => onBulk(selectedIds, { type: 'status', value: 'dropped' })}>Drop</BulkButton>
              <BulkButton tone="amber" onClick={() => onBulk(selectedIds, { type: 'isPinned', value: true })}>Pin</BulkButton>
              <BulkButton tone="rose" icon={<Trash2 size={11} />} onClick={() => onBulk(selectedIds, { type: 'trash' })}>Trash</BulkButton>
              <span className="flex items-center gap-1">
                <input
                  value={tagDraft}
                  onChange={(event) => setTagDraft(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter') addTagToSelection(); }}
                  placeholder="+tag"
                  className="w-16 rounded-md border border-[var(--border-strong)] bg-[var(--surface-2)] px-1.5 py-1 text-[12px] outline-none placeholder:text-[var(--muted)] focus:border-[var(--emerald)]/50"
                />
                <BulkButton onClick={addTagToSelection}>Tag</BulkButton>
              </span>
              <BulkButton tone="emerald" icon={<WandSparkles size={10} />} onClick={() => onExtract(selectedIds)}>Extract</BulkButton>
            </>
          )}
        </div>
      ) : null}

      {/* ---------------------------------------------------------------- list */}
      <div className="min-h-0 flex-1 overflow-y-auto pb-20 sm:pb-0">
        {captures.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-24 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]">
              {trashMode ? <Trash2 size={18} /> : <Inbox size={18} />}
            </span>
            <p className="mt-3 text-[14px] text-[var(--hint)]">
              {trashMode ? 'Trash is empty.' : query ? 'No captures match that query.' : 'Nothing captured yet.'}
            </p>
            {!trashMode && !query ? (
              <p className="mono mt-1 text-[12px] text-[var(--muted)]">Press ⌘M or hit Capture to add the first one.</p>
            ) : null}
          </div>
        ) : null}

        <ul className="grid grid-cols-1 content-start items-start gap-px md:grid-cols-2 md:gap-2.5 md:p-2.5 xl:grid-cols-3 2xl:grid-cols-4">
          {captures.map((capture) => {
            const checked = selected.has(capture.id);
            const isSelected = selectedId === capture.id;
            const overdue = capture.reminder ? isOverdue(capture.reminder.dueAt) : false;
            const snippet = capture.snippet
              ? DOMPurify.sanitize(capture.snippet, { ALLOWED_TAGS: ['mark'], ALLOWED_ATTR: [] })
              : null;
            return (
              <li
                key={capture.id}
                className={cn(
                  'group relative flex min-w-0 gap-3 overflow-hidden border-b border-[var(--border)] px-3.5 py-3 transition-colors',
                  'md:self-start md:rounded-xl md:border md:px-3.5',
                  isSelected
                    ? 'bg-[var(--surface-hover)] md:border-[var(--emerald)]/45 md:shadow-card'
                    : 'bg-[#090b0d] hover:bg-[var(--surface)] md:border-[var(--border)] md:bg-[var(--surface)]/50 md:hover:border-[var(--border-strong)] md:hover:bg-[var(--surface)]',
                  checked && 'bg-[var(--emerald-soft)]/40',
                )}
              >
                {/* status rail */}
                <span
                  aria-hidden
                  className={cn('absolute inset-y-0 left-0 hidden w-[2px] md:block',
                    overdue ? 'bg-[var(--rose)]'
                      : capture.isPinned ? 'bg-[var(--amber)]'
                        : capture.status === 'done' ? 'bg-[var(--emerald)]/60'
                          : capture.kind === 'commitment' ? 'bg-[var(--cyan)]/50'
                            : 'bg-transparent')}
                />

                <button
                  type="button"
                  onClick={() => toggle(capture.id)}
                  aria-label={checked ? 'Deselect' : 'Select'}
                  className={cn(
                    'mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[6px] border transition active:scale-90',
                    checked
                      ? 'border-[var(--emerald)] bg-[var(--emerald)] text-[#05130d]'
                      : 'border-[var(--border-strong)] text-transparent hover:border-[var(--emerald)]/60 hover:bg-[var(--emerald-soft)]',
                  )}
                >
                  <Check size={12} strokeWidth={3} />
                </button>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <KindBadge capture={capture} />
                    <StatusBadge status={capture.status} />
                    {capture.isPinned ? <Pin size={11} className="shrink-0 text-[var(--amber)]" /> : null}
                    {capture.reminder ? (
                      <span className={cn('mono flex items-center gap-1 text-[11.5px] tabular',
                        overdue ? 'text-[var(--rose)]' : 'text-[var(--hint)]')}>
                        <Clock size={10} /> {dueLabel(capture.reminder.dueAt)}
                        {capture.reminder.snoozeCount > 0 ? ` · ${capture.reminder.snoozeCount}×` : ''}
                      </span>
                    ) : null}
                    <span className="mono ml-auto shrink-0 text-[11.5px] text-[var(--muted)]">{relativeTime(capture.createdAt)}</span>
                  </div>

                  <button
                    type="button"
                    onClick={() => onSelect(capture)}
                    dir="auto"
                    className="snippet mt-1.5 block w-full text-left"
                  >
                    {snippet ? (
                      <span className="line-clamp-4 whitespace-pre-wrap text-[14.5px] leading-[1.55] text-[var(--text)] lg:text-[15px]" dangerouslySetInnerHTML={{ __html: snippet }} />
                    ) : (
                      <span className="line-clamp-4 whitespace-pre-wrap text-[14.5px] leading-[1.55] text-[var(--text)] lg:text-[15px]">{capture.content}</span>
                    )}
                  </button>

                  {capture.tags.length > 0 || capture.sourceUrl ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 pb-1 pr-24">
                      <TagList tags={capture.tags} />
                      {capture.sourceUrl ? (
                        <span className="mono truncate text-[11.5px] text-[var(--cyan)]">{capture.urlTitle || capture.sourceUrl}</span>
                      ) : null}
                    </div>
                  ) : null}

                  {/* Actions float over the card so they never reserve dead space. */}
                  <span
                    className={cn(
                      'absolute bottom-1.5 right-2 flex items-center gap-0.5 rounded-lg border px-1 py-0.5 transition',
                      'border-[var(--border)] bg-[var(--surface-2)]/95 shadow-float backdrop-blur',
                      'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100',
                      isSelected && 'opacity-100',
                    )}
                  >
                    {trashMode ? (
                      <CardAction label="Restore" tone="emerald" icon={<Undo2 size={15} />} onClick={() => onRestore(capture.id)} />
                    ) : (
                      <>
                        <CardAction label={capture.isPinned ? 'Unpin' : 'Pin'} tone="amber" active={capture.isPinned}
                          icon={<Pin size={15} />} onClick={() => onPin(capture)} />
                        {capture.status === 'active' ? (
                          <CardAction label="Mark done" tone="emerald" icon={<CheckCheck size={15} />} onClick={() => onDone(capture)} />
                        ) : null}
                        <CardAction label="Extract" tone="emerald" icon={<Sparkles size={15} />} onClick={() => onExtract([capture.id])} />
                        <CardAction label="Move to trash" tone="rose" icon={<Trash2 size={15} />} onClick={() => onDelete(capture)} />
                      </>
                    )}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>

        {hasMore ? (
          <div className="flex justify-center py-4">
            <button type="button" onClick={onLoadMore}
              className="flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3.5 py-1.5 text-[12.5px] text-[var(--hint)] transition hover:border-[var(--emerald)]/40 hover:text-[var(--text)] active:scale-[0.98]">
              <LoaderCircle size={11} /> Load more
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
