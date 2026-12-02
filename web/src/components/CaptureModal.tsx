import { useEffect, useMemo, useState } from 'react';
import { Check, Layers, LoaderCircle, Plus, Target, X } from 'lucide-react';
import { createAutoCapture, createBatch, createManualCapture } from '../api/client';
import type { CaptureTier, PipelineResult } from '../types/capture';
import { cn, normalizeTag } from '../lib/utils';
import type { Notify } from '../types/ui';

type Mode = 'quick' | 'commitment' | 'batch';

export function CaptureModal({
  open, initialMode, tags, activeCommitments, cap, notify, onClose, onCreated,
}: {
  open: boolean;
  initialMode: Mode;
  tags: string[];
  activeCommitments: number;
  cap: number;
  notify: Notify;
  onClose: () => void;
  onCreated: (result: PipelineResult) => void;
}) {
  const [mode, setMode] = useState<Mode>(initialMode);
  const [quickText, setQuickText] = useState('');
  const [skipUrlFetch, setSkipUrlFetch] = useState(false);
  const [content, setContent] = useState('');
  const [tier, setTier] = useState<CaptureTier>('floor');
  const [dueAt, setDueAt] = useState('');
  const [recurrence, setRecurrence] = useState('');
  const [manualTags, setManualTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState('');
  const [batchText, setBatchText] = useState('');
  const [batchDelimiter, setBatchDelimiter] = useState<'blank' | 'line'>('blank');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, initialMode, onClose]);

  const suggestions = useMemo(
    () => tags.filter((tag) => !manualTags.includes(tag) && tag.includes(tagDraft.toLowerCase())).slice(0, 6),
    [tags, manualTags, tagDraft],
  );
  const batchCount = batchText.split(batchDelimiter === 'blank' ? /\n\s*\n/ : '\n').map((part) => part.trim()).filter(Boolean).length;
  const atCap = activeCommitments >= cap;

  function addTag(raw: string): void {
    const tag = normalizeTag(raw);
    if (tag && !manualTags.includes(tag)) setManualTags((current) => [...current, tag]);
    setTagDraft('');
  }

  async function submit(): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      if (mode === 'quick') {
        const result = await createAutoCapture(quickText, skipUrlFetch);
        if (result.capFallback) notify(`Cap reached (${result.activeCount}/${result.cap}) — saved as log instead.`, 'info');
        else if (result.kind === 'commitment') notify(`⏰ ${result.tier} commitment · ${result.activeCount}/${result.cap} active`, 'success');
        else notify('Saved as log', 'success');
        onCreated(result);
      } else if (mode === 'batch') {
        const result = await createBatch(batchText, batchDelimiter === 'blank' ? '\n\n' : '\n');
        notify(`${result.created} captures ingested`, 'success');
        if (result.captures[0]) onCreated({ capture: result.captures[0], kind: 'log', tier: null, reminderDueAt: null, capFallback: false, activeCount: 0, cap });
      } else {
        const result = await createManualCapture({
          content, kind: 'commitment', tier, tags: manualTags,
          reminderDueAt: dueAt ? new Date(dueAt).getTime() : null,
          recurrence: recurrence || null,
        });
        notify(`⏰ ${tier} commitment · ${result.activeCount}/${result.cap} active`, 'success');
        onCreated(result);
      }
      reset();
      onClose();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Capture failed', 'error');
    } finally { setBusy(false); }
  }

  function reset(): void {
    setQuickText(''); setContent(''); setManualTags([]); setDueAt(''); setRecurrence(''); setBatchText('');
  }

  if (!open) return null;
  const canSubmit = mode === 'quick' ? Boolean(quickText.trim()) : mode === 'batch' ? Boolean(batchText.trim()) : Boolean(content.trim()) && !atCap;

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/60 backdrop-blur-[2px] sm:items-center sm:p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="flex max-h-[92dvh] w-full max-w-[720px] animate-rise flex-col rounded-t-xl border border-[var(--border-strong)] bg-[var(--surface)] sm:rounded-lg">
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border)] px-4 py-3">
          <Plus size={14} className="text-[var(--emerald)]" />
          <h2 className="text-[13px] font-semibold text-[var(--text)]">New capture</h2>
          <div className="ml-auto flex rounded border border-[var(--border-strong)] p-0.5">
            {([['quick', 'Quick'], ['commitment', 'Commitment'], ['batch', 'Batch']] as const).map(([value, label]) => (
              <button key={value} type="button" onClick={() => setMode(value)}
                className={cn('rounded px-2.5 py-1 text-[10.5px] font-semibold', mode === value ? 'bg-[var(--emerald)] text-[#05130d]' : 'text-[var(--muted)] hover:text-[var(--text)]')}>
                {label}
              </button>
            ))}
          </div>
          <button type="button" onClick={onClose} className="text-[var(--muted)] hover:text-[var(--text)]"><X size={15} /></button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {mode === 'quick' ? (
            <div>
              <textarea value={quickText} onChange={(event) => setQuickText(event.target.value)} dir="auto" rows={8} autoFocus
                onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void submit(); }}
                placeholder="Type anything. Prefix with !do for a commitment, !bet for an optional bet. #tags, dates and URLs are parsed locally."
                className="w-full resize-y rounded border border-[var(--border-strong)] bg-[#0b0f12] p-3 text-[13px] leading-relaxed outline-none focus:border-[var(--emerald)]" />
              <label className="mt-3 flex items-center gap-2 text-[11px] text-[var(--hint)]">
                <input type="checkbox" checked={skipUrlFetch} onChange={(event) => setSkipUrlFetch(event.target.checked)} className="accent-[var(--emerald)]" /> Skip URL fetch
              </label>
              <p className="mono mt-3 text-[10px] leading-relaxed text-[var(--muted)]">
                !do / !floor · !bet · !pin / 📌 · !every 6h · !every daily 08:00 · #tag · natural dates only create reminders for commitments
              </p>
            </div>
          ) : mode === 'batch' ? (
            <div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--hint)]">
                <span className="flex items-center gap-1"><Layers size={13} className="text-[var(--emerald)]" /> Split delimiter</span>
                <label className="mono flex items-center gap-1"><input type="radio" checked={batchDelimiter === 'blank'} onChange={() => setBatchDelimiter('blank')} /> Blank line</label>
                <label className="mono flex items-center gap-1"><input type="radio" checked={batchDelimiter === 'line'} onChange={() => setBatchDelimiter('line')} /> Every line</label>
              </div>
              <textarea value={batchText} onChange={(event) => setBatchText(event.target.value)} dir="auto" rows={12} autoFocus
                placeholder={'First atomic note\n\nSecond atomic note\n\n!do a commitment that will not fit the cap becomes a log'}
                className="mono mt-3 w-full resize-y rounded border border-[var(--border-strong)] bg-[#0b0f12] p-3 text-[12px] leading-relaxed outline-none focus:border-[var(--emerald)]" />
              <p className="mono mt-2 text-[10px] text-[var(--emerald)]">{batchCount} captures detected · one transaction · overflow commitments fall back to logs</p>
            </div>
          ) : (
            <div className="space-y-4">
              <textarea value={content} onChange={(event) => setContent(event.target.value)} dir="auto" rows={4} autoFocus
                placeholder="What did you promise? A due time is picked automatically if you leave it empty."
                className="w-full resize-y rounded border border-[var(--border-strong)] bg-[#0b0f12] p-3 text-[13px] leading-relaxed outline-none focus:border-[var(--emerald)]" />
              <div className="flex flex-wrap items-center gap-3">
                <div>
                  <Label>Tier</Label>
                  <div className="mt-1 flex gap-1">
                    {(['floor', 'bet'] as const).map((value) => (
                      <button key={value} type="button" onClick={() => setTier(value)}
                        className={cn('mono rounded border px-2 py-1 text-[10px]', tier === value
                          ? value === 'floor' ? 'border-[var(--rose)] bg-[var(--rose-soft)] text-[var(--rose)]' : 'border-[var(--cyan)] bg-[rgba(34,211,238,0.1)] text-[var(--cyan)]'
                          : 'border-[var(--border)] text-[var(--hint)]')}>
                        {value}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="min-w-[160px] flex-1">
                  <Label>Due (optional · smart default)</Label>
                  <input type="datetime-local" value={dueAt} onChange={(event) => setDueAt(event.target.value)}
                    className="mt-1 w-full rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[11px] outline-none focus:border-[var(--emerald)]" />
                </div>
              </div>
              <div>
                <Label>Recurrence</Label>
                <input value={recurrence} onChange={(event) => setRecurrence(event.target.value)} dir="auto"
                  placeholder="daily@08:00 · weekly:mon,thu@09:00 · every:6h"
                  className="mono mt-1 w-full rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[10.5px] outline-none" />
              </div>
              <div>
                <Label>Tags</Label>
                <div className="mt-1 flex flex-wrap items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface-2)] p-1.5">
                  {manualTags.map((tag) => (
                    <button key={tag} type="button" onClick={() => setManualTags((current) => current.filter((item) => item !== tag))}
                      className="mono rounded bg-[var(--emerald-soft)] px-1.5 py-0.5 text-[10px] text-[var(--emerald)]">#{tag} ×</button>
                  ))}
                  <input value={tagDraft} onChange={(event) => setTagDraft(event.target.value)} dir="auto"
                    onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ',') { event.preventDefault(); addTag(tagDraft); } }}
                    placeholder="type + Enter" className="min-w-[110px] flex-1 bg-transparent px-1 text-[11px] outline-none" />
                </div>
                {suggestions.length ? (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {suggestions.map((tag) => (
                      <button key={tag} type="button" onClick={() => addTag(tag)} className="mono rounded border border-[var(--border)] px-1.5 py-0.5 text-[9.5px] text-[var(--hint)] hover:text-[var(--text)]">#{tag}</button>
                    ))}
                  </div>
                ) : null}
              </div>
              {atCap ? (
                <p className="rounded border border-[var(--rose)]/40 bg-[var(--rose-soft)] px-2 py-1.5 text-[10.5px] text-[var(--rose)]">
                  Cap reached ({activeCommitments}/{cap}). Finish or drop an active commitment first — logs are never blocked.
                </p>
              ) : null}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between border-t border-[var(--border)] px-4 py-3">
          <span className="mono flex items-center gap-1 text-[10px] text-[var(--muted)]">
            {mode === 'commitment' ? <><Target size={10} /> {activeCommitments}/{cap} active</> : mode === 'batch' ? `${batchCount} notes · one transaction` : 'zero model calls'}
          </span>
          <button type="button" onClick={() => void submit()} disabled={busy || !canSubmit}
            className="flex items-center gap-1.5 rounded bg-[var(--emerald)] px-3 py-1.5 text-[11px] font-semibold text-[#05130d] disabled:opacity-40">
            {busy ? <LoaderCircle size={12} className="animate-spin" /> : <Check size={12} />}
            {mode === 'batch' ? 'Ingest batch' : mode === 'commitment' ? 'Open commitment' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}

function Label({ children }: { children: React.ReactNode }) {
  return <div className="text-[9px] font-semibold uppercase tracking-[0.16em] text-[var(--muted)]">{children}</div>;
}
