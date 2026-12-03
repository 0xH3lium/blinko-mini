import { useEffect, useMemo, useState } from 'react';
import DOMPurify from 'dompurify';
import {
  ArrowDownUp, Check, CheckCheck, LoaderCircle, Pin, Search, Sparkles, Trash2, Undo2, WandSparkles, X,
} from 'lucide-react';
import type { BulkAction, Capture, CaptureSort, CaptureStatus } from '../types/capture';
import { cn, dueLabel, isOverdue, normalizeTag, relativeTime } from '../lib/utils';
import { KindBadge, StatusBadge, TagList, Empty } from '../components/ui';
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
      <div className="shrink-0 border-b border-[var(--border)] bg-[#0a0d10] px-3 py-2">
        <div className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2 rounded border border-[var(--border-strong)] bg-[var(--surface-2)] px-2 py-1.5">
            <Search size={13} className="shrink-0 text-[var(--muted)]" />
            <input
              value={query}
              onChange={(event) => onQuery(event.target.value)}
              dir="auto"
              placeholder="Search · k:commitment  #tag  due:today  has:url"
              className="min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-[var(--muted)]"
            />
            {query ? <button type="button" onClick={() => onQuery('')} className="text-[var(--muted)] hover:text-[var(--text)]"><X size={12} /></button> : null}
          </div>
          <button
            type="button"
            onClick={() => onTrashMode(!trashMode)}
            title="Trash"
            className={cn('flex items-center gap-1 rounded border px-2 py-1.5 text-[11px]',
              trashMode ? 'border-[var(--rose)] bg-[var(--rose-soft)] text-[var(--rose)]' : 'border-[var(--border-strong)] text-[var(--hint)] hover:text-[var(--text)]')}
          >
            <Trash2 size={12} /> <span className="hidden sm:inline">Trash</span>
          </button>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {trashMode ? (
            <span className="mono text-[10px] text-[var(--rose)]">soft-deleted · restore or empty</span>
          ) : (
            STATUS_FILTERS.map((item) => (
              <button key={item.key} type="button" onClick={() => onStatus(item.key)}
                className={cn('rounded border px-2 py-1 text-[10.5px]',
                  status === item.key ? 'border-[var(--emerald)] bg-[var(--emerald-soft)] text-[var(--emerald)]' : 'border-[var(--border)] text-[var(--hint)] hover:text-[var(--text)]')}>
                {item.label}
              </button>
            ))
          )}
          <span className="mono ml-auto flex items-center gap-1 text-[10px] text-[var(--muted)]">
            <ArrowDownUp size={10} />
            <select value={sort} onChange={(event) => onSort(event.target.value as CaptureSort)}
              className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-1 py-0.5 text-[10px] outline-none">
              {SORTS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
            </select>
          </span>
          <span className="mono text-[10px] text-[var(--muted)]">{total}</span>
          {trashMode && total > 0 ? (
            <button type="button" onClick={onEmptyTrash} className="rounded border border-[var(--rose)]/60 px-2 py-0.5 text-[10px] text-[var(--rose)] hover:bg-[var(--rose-soft)]">Empty trash</button>
          ) : null}
        </div>
      </div>

      {selected.size > 0 ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border)] bg-[var(--surface)] px-3 py-1.5">
          <button type="button" onClick={toggleAll} className="flex items-center gap-1 rounded border border-[var(--border-strong)] px-2 py-1 text-[10.5px] text-[var(--hint)]">
            {allSelected ? <X size={11} /> : <CheckCheck size={11} />} {allSelected ? 'Clear' : 'All'}
          </button>
          <span className="mono text-[10px] text-[var(--emerald)]">{selected.size} selected</span>
          {trashMode ? (
            <button type="button" onClick={() => onBulk(selectedIds, { type: 'restore' })} className="flex items-center gap-1 rounded border border-[var(--emerald)]/60 px-2 py-1 text-[10.5px] text-[var(--emerald)]"><Undo2 size={11} /> Restore</button>
          ) : (
            <>
              <button type="button" onClick={() => onBulk(selectedIds, { type: 'status', value: 'done' })} className="rounded border border-[var(--border)] px-2 py-1 text-[10.5px] text-[var(--emerald)]">Done</button>
              <button type="button" onClick={() => onBulk(selectedIds, { type: 'status', value: 'dropped' })} className="rounded border border-[var(--border)] px-2 py-1 text-[10.5px] text-[var(--hint)]">Drop</button>
              <button type="button" onClick={() => onBulk(selectedIds, { type: 'isPinned', value: true })} className="rounded border border-[var(--border)] px-2 py-1 text-[10.5px] text-[var(--hint)]">Pin</button>
              <button type="button" onClick={() => onBulk(selectedIds, { type: 'trash' })} className="rounded border border-[var(--border)] px-2 py-1 text-[10.5px] text-[var(--rose)]">Trash</button>
              <span className="flex items-center gap-1">
                <input value={tagDraft} onChange={(event) => setTagDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') addTagToSelection(); }}
                  placeholder="+tag" className="w-16 rounded border border-[var(--border)] bg-[var(--surface-2)] px-1 py-1 text-[10px] outline-none" />
                <button type="button" onClick={addTagToSelection} className="rounded border border-[var(--border)] px-1.5 py-1 text-[10.5px] text-[var(--hint)]">Tag</button>
              </span>
              <button type="button" onClick={() => onExtract(selectedIds)} className="flex items-center gap-1 rounded border border-[var(--emerald)]/50 px-2 py-1 text-[10.5px] text-[var(--emerald)]">
                <WandSparkles size={10} /> Extract
              </button>
            </>
          )}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto pb-20 sm:pb-0">
        {captures.length === 0 ? (
          <Empty>{trashMode ? 'Trash is empty.' : query ? 'No captures match that query.' : 'Nothing captured yet. Press ⌘M or the Capture button.'}</Empty>
        ) : null}
        <ul className="grid grid-cols-1 lg:grid-cols-2 lg:gap-2 lg:p-2 2xl:grid-cols-3">
          {captures.map((capture) => {
            const checked = selected.has(capture.id);
            const snippet = capture.snippet ? DOMPurify.sanitize(capture.snippet, { ALLOWED_TAGS: ['mark'], ALLOWED_ATTR: [] }) : null;
            return (
              <li key={capture.id} className={cn('group flex min-w-0 gap-2 border-b border-[var(--border)] px-3 py-2.5 transition lg:gap-2.5 lg:rounded-lg lg:border lg:px-4 lg:py-3',
                selectedId === capture.id ? 'bg-[var(--surface-hover)]' : 'bg-[#090b0d] hover:bg-[var(--surface)]')}>
                <button type="button" onClick={() => toggle(capture.id)} aria-label="Select"
                  className={cn('mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                    checked ? 'border-[var(--emerald)] bg-[var(--emerald)] text-[#05130d]' : 'border-[var(--border-strong)] text-transparent')}>
                  <Check size={11} />
                </button>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <KindBadge capture={capture} />
                    <StatusBadge status={capture.status} />
                    {capture.isPinned ? <Pin size={10} className="text-[var(--amber)]" /> : null}
                    {capture.reminder ? (
                      <span className={cn('mono text-[9.5px]', isOverdue(capture.reminder.dueAt) ? 'text-[var(--rose)]' : 'text-[var(--hint)]')}>
                        ⏰ {dueLabel(capture.reminder.dueAt)}
                        {capture.reminder.snoozeCount > 0 ? ` · ${capture.reminder.snoozeCount}×` : ''}
                      </span>
                    ) : null}
                    <span className="mono ml-auto shrink-0 text-[9.5px] text-[var(--muted)]">{relativeTime(capture.createdAt)}</span>
                  </div>
                  <button type="button" onClick={() => onSelect(capture)} dir="auto" className="mt-1 block w-full text-left">
                    {snippet ? (
                      <span className="line-clamp-3 whitespace-pre-wrap text-[12.5px] leading-relaxed text-[var(--text)] lg:line-clamp-4 lg:text-[13px]" dangerouslySetInnerHTML={{ __html: snippet }} />
                    ) : (
                      <span className="line-clamp-3 whitespace-pre-wrap text-[12.5px] leading-relaxed text-[var(--text)] lg:line-clamp-4 lg:text-[13px]">{capture.content}</span>
                    )}
                  </button>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <TagList tags={capture.tags} />
                    {capture.sourceUrl ? <span className="mono truncate text-[9.5px] text-[var(--cyan)]">{capture.urlTitle || capture.sourceUrl}</span> : null}
                    <span className="ml-auto flex items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
                      {trashMode ? (
                        <button type="button" onClick={() => onRestore(capture.id)} title="Restore" className="rounded p-1 text-[var(--muted)] hover:text-[var(--emerald)]"><Undo2 size={12} /></button>
                      ) : (
                        <>
                          <button type="button" onClick={() => onPin(capture)} title={capture.isPinned ? 'Unpin' : 'Pin'} className={cn('rounded p-1 hover:text-[var(--amber)]', capture.isPinned ? 'text-[var(--amber)]' : 'text-[var(--muted)]')}><Pin size={12} /></button>
                          {capture.status === 'active' ? <button type="button" onClick={() => onDone(capture)} title="Mark done" className="rounded p-1 text-[var(--muted)] hover:text-[var(--emerald)]"><CheckCheck size={12} /></button> : null}
                          <button type="button" onClick={() => onExtract([capture.id])} title="Extract" className="rounded p-1 text-[var(--muted)] hover:text-[var(--emerald)]"><Sparkles size={12} /></button>
                          <button type="button" onClick={() => onDelete(capture)} title="Trash" className="rounded p-1 text-[var(--muted)] hover:text-[var(--rose)]"><Trash2 size={12} /></button>
                        </>
                      )}
                    </span>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        {hasMore ? (
          <div className="flex justify-center py-3">
            <button type="button" onClick={onLoadMore} className="flex items-center gap-1.5 rounded border border-[var(--border-strong)] px-3 py-1.5 text-[11px] text-[var(--hint)] hover:text-[var(--text)]">
              <LoaderCircle size={11} /> Load more
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
