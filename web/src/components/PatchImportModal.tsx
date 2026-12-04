import { useState } from 'react';
import { AlertTriangle, Check, FileInput, LoaderCircle, X } from 'lucide-react';
import { applyPatch, previewPatch } from '../api/client';
import type { PatchPreview } from '../types/capture';
import { cn } from '../lib/utils';
import type { Notify } from '../types/ui';

function summarize(state: Record<string, unknown>): string {
  const parts = [
    state.kind ? `${state.kind}${state.tier ? `/${state.tier}` : ''}` : null,
    state.status ? String(state.status) : null,
    state.isPinned ? '📌' : null,
    Array.isArray(state.tags) && state.tags.length ? (state.tags as string[]).map((tag) => `#${tag}`).join(' ') : null,
    state.dueAt ? `due ${new Date(Number(state.dueAt)).toLocaleString()}` : null,
    state.recurrence ? `↻ ${state.recurrence}` : null,
    typeof state.content === 'string' ? `“${state.content.slice(0, 80)}”` : null,
  ].filter(Boolean);
  return parts.join(' · ') || '—';
}

export function PatchImportModal({
  open, onClose, notify, onApplied,
}: {
  open: boolean; onClose: () => void; notify: Notify; onApplied: () => Promise<void>;
}) {
  const [raw, setRaw] = useState('');
  const [preview, setPreview] = useState<PatchPreview | null>(null);
  const [deselected, setDeselected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  if (!open) return null;
  const selected = preview
    ? [...preview.diffs.map((diff) => diff.id), ...preview.newItems.map((item) => item.key)].filter((key) => !deselected.has(key))
    : [];
  const overCap = preview ? preview.projectedActive > preview.cap : false;

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/60 sm:items-center sm:p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="flex max-h-[92dvh] w-full max-w-[920px] animate-rise flex-col rounded-t-xl border border-[var(--border-strong)] bg-[var(--surface)] sm:rounded-lg">
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border)] px-4 py-3">
          <FileInput size={14} className="text-[var(--emerald)]" />
          <h2 className="text-[13.5px] font-semibold text-[var(--text)]">Paste AI patch</h2>
          <span className="mono hidden text-[11.5px] text-[var(--muted)] sm:inline">```json fences · atomic apply · cap-checked</span>
          <button type="button" onClick={onClose} className="ml-auto text-[var(--muted)] hover:text-[var(--text)]"><X size={15} /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <textarea value={raw} onChange={(event) => setRaw(event.target.value)} dir="auto" rows={9} spellCheck={false}
            placeholder={'```json\n{"updates":[{"id":"...","kind":"commitment","tier":"bet","status":"active","addTags":["verified"]}],"newCaptures":[{"content":"atomic note","kind":"log","tags":[]}]}\n```'}
            className="mono w-full resize-y rounded border border-[var(--border-strong)] bg-[#0b0f12] p-3 text-[12px] outline-none focus:border-[var(--emerald)]" />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" disabled={!raw.trim() || busy} onClick={() => {
              setBusy(true);
              previewPatch(raw).then((result) => { setPreview(result); setDeselected(new Set()); })
                .catch((error: unknown) => notify(error instanceof Error ? error.message : 'Preview failed', 'error'))
                .finally(() => setBusy(false));
            }} className="flex items-center gap-1 rounded border border-[var(--emerald)] px-2.5 py-1.5 text-[12px] text-[var(--emerald)] disabled:opacity-40">
              {busy ? <LoaderCircle size={11} className="animate-spin" /> : <Check size={11} />} Preview diff
            </button>
            {preview ? (
              <span className={cn('mono text-[12px]', overCap ? 'text-[var(--rose)]' : 'text-[var(--muted)]')}>
                {preview.updateCount} updates · {preview.mergeCount} merges · {preview.newCount} new · active {preview.activeCommitments} → {preview.projectedActive}/{preview.cap}
              </span>
            ) : null}
          </div>
          {preview ? (
            <div className="mt-3 overflow-hidden rounded border border-[var(--border)]">
              {preview.errors.map((error, index) => <p key={`e${index}`} className="mono bg-[var(--rose-soft)] px-2 py-1 text-[12px] text-[var(--rose)]">{error}</p>)}
              {preview.warnings.map((warning, index) => <p key={`w${index}`} className="mono bg-[var(--amber-soft)] px-2 py-1 text-[12px] text-[var(--amber)]">{warning}</p>)}
              {overCap ? (
                <p className="mono flex items-center gap-1 bg-[var(--rose-soft)] px-2 py-1 text-[12px] text-[var(--rose)]">
                  <AlertTriangle size={10} /> Applying this patch would exceed the cap — the server will reject it with 409.
                </p>
              ) : null}
              <table className="w-full border-collapse text-left">
                <thead className="bg-[var(--surface-2)] text-[11px] uppercase tracking-wider text-[var(--muted)]">
                  <tr><th className="w-10 px-2 py-1.5">Apply</th><th className="w-20 py-1.5">ID</th><th className="py-1.5">Before</th><th className="py-1.5">After</th></tr>
                </thead>
                <tbody>
                  {preview.newItems.map((item) => (
                    <tr key={item.key} className="border-t border-[var(--border)] align-top">
                      <td className="px-2 py-1.5">
                        <input type="checkbox" checked={!deselected.has(item.key)} onChange={() => setDeselected((current) => {
                          const next = new Set(current);
                          if (next.has(item.key)) next.delete(item.key); else next.add(item.key);
                          return next;
                        })} className="accent-[var(--emerald)]" />
                      </td>
                      <td className="mono py-1.5 text-[11.5px] text-[var(--cyan)]">{item.key}</td>
                      <td className="mono py-1.5 text-[11px] text-[var(--muted)]">new</td>
                      <td className="mono py-1.5 text-[11px] text-[var(--hint)]" dir="auto">{item.kind}{item.tier ? `/${item.tier}` : ''} · {item.content.slice(0, 160)}</td>
                    </tr>
                  ))}
                  {preview.diffs.map((diff) => (
                    <tr key={diff.id} className="border-t border-[var(--border)] align-top">
                      <td className="px-2 py-1.5">
                        <input type="checkbox" checked={!deselected.has(diff.id)} onChange={() => setDeselected((current) => {
                          const next = new Set(current);
                          if (next.has(diff.id)) next.delete(diff.id); else next.add(diff.id);
                          return next;
                        })} className="accent-[var(--emerald)]" />
                      </td>
                      <td className="mono py-1.5 text-[11.5px] text-[var(--emerald)]">{diff.id.slice(0, 10)}</td>
                      <td className="mono py-1.5 text-[11px] text-[var(--muted)]" dir="auto">{summarize(diff.before)}</td>
                      <td className="mono py-1.5 text-[11px] text-[var(--hint)]" dir="auto">{summarize(diff.after)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border)] px-4 py-3">
          <button type="button" onClick={onClose} className="rounded border border-[var(--border)] px-2 py-1.5 text-[12px] text-[var(--hint)]">Cancel</button>
          <button type="button" disabled={!preview || selected.length === 0 || busy} onClick={() => {
            setBusy(true);
            applyPatch(raw, selected).then((result) => {
              notify(`Applied ${result.affected} updates · ${result.merges} merges · ${result.created} new · ${result.activeCommitments}/${result.cap} active`, 'success');
              setPreview(null); setRaw('');
              void onApplied();
            }).catch((error: unknown) => {
              notify(error instanceof Error ? error.message : 'Apply failed', 'error');
            }).finally(() => setBusy(false));
          }} className="rounded bg-[var(--emerald)] px-2.5 py-1.5 text-[12px] font-semibold text-[#05130d] disabled:opacity-40">
            Apply selected
          </button>
        </div>
      </div>
    </div>
  );
}
