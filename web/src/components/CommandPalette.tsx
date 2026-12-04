import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Download, FileInput, Layers, Search, Sparkles, Target, WandSparkles } from 'lucide-react';
import { exportUrl, getCaptures } from '../api/client';
import type { Capture, ViewMode } from '../types/capture';
import { cn } from '../lib/utils';
import { KindBadge } from './ui';

export function CommandPalette({
  open, onClose, onSelect, onCapture, onView, onExtract, onPatchImport, selectedId,
}: {
  open: boolean;
  onClose: () => void;
  onSelect: (capture: Capture) => void;
  onCapture: (mode: 'quick' | 'commitment' | 'batch') => void;
  onView: (view: ViewMode) => void;
  onExtract: () => void;
  onPatchImport: () => void;
  selectedId: string | null;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Capture[]>([]);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery(''); setResults([]);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !query.trim()) { setResults([]); return; }
    let cancelled = false;
    setBusy(true);
    const timer = window.setTimeout(() => {
      getCaptures({ q: query, limit: 8, status: 'all' })
        .then((page) => { if (!cancelled) setResults(page.captures); })
        .catch(() => { if (!cancelled) setResults([]); })
        .finally(() => { if (!cancelled) setBusy(false); });
    }, 160);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [open, query]);

  if (!open) return null;
  const actions: Array<{ label: string; hint: string; icon: React.ReactNode; run: () => void; disabled?: boolean }> = [
    { label: 'New capture (quick)', hint: '⌘M', icon: <Sparkles size={12} />, run: () => onCapture('quick') },
    { label: 'New commitment', hint: 'tier', icon: <Target size={12} />, run: () => onCapture('commitment') },
    { label: 'Batch paste', hint: 'atomic', icon: <Layers size={12} />, run: () => onCapture('batch') },
    { label: 'Extract for AI', hint: '⌘E', icon: <WandSparkles size={12} />, run: onExtract },
    { label: 'Paste AI patch', hint: 'round-trip', icon: <FileInput size={12} />, run: onPatchImport },
    { label: 'Go to Log', hint: '1', icon: <ArrowRight size={12} />, run: () => onView('log') },
    { label: 'Go to Commitments', hint: '2', icon: <Target size={12} />, run: () => onView('commitments') },
    { label: 'Go to Settings', hint: '3', icon: <ArrowRight size={12} />, run: () => onView('settings') },
    { label: 'Export JSON', hint: 'backup', icon: <Download size={12} />, run: () => window.open(exportUrl('json'), '_blank') },
    { label: 'Extract selected', hint: selectedId ? 'selected' : 'no selection', icon: <WandSparkles size={12} />, disabled: !selectedId, run: onExtract },
  ];

  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center bg-black/60 pt-[10vh] backdrop-blur-[2px]" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="w-full max-w-[620px] animate-rise overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] shadow-2xl">
        <div className="flex items-center gap-2 border-b border-[var(--border)] px-3.5 py-3">
          <Search size={15} className="text-[var(--muted)]" />
          <input ref={inputRef} value={query} onChange={(event) => setQuery(event.target.value)} dir="auto"
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                if (results[0]) { onSelect(results[0]); onClose(); }
                else if (query.trim()) { onCapture('quick'); onClose(); }
              }
            }}
            placeholder="Search captures (FTS + k: t: #tag), or jump…" className="min-w-0 flex-1 bg-transparent text-[14.5px] outline-none placeholder:text-[var(--muted)]" />
          <span className="mono rounded border border-[var(--border)] px-1.5 py-0.5 text-[12px] text-[var(--muted)]">esc</span>
        </div>
        <div className="max-h-[55vh] overflow-y-auto p-1.5">
          {query.trim() ? (
            <div>
              <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--muted)]">{busy ? 'Searching…' : `Captures · ${results.length}`}</div>
              {results.map((capture) => (
                <button key={capture.id} type="button" onClick={() => { onSelect(capture); onClose(); }} className="flex w-full items-center gap-2 rounded px-2 py-2 text-left hover:bg-[var(--surface-hover)]">
                  <KindBadge capture={capture} />
                  <span className="min-w-0 flex-1 truncate text-[13.5px] text-[var(--text)]" dir="auto">{capture.content}</span>
                  <ArrowRight size={12} className="text-[var(--muted)]" />
                </button>
              ))}
              {!busy && results.length === 0 ? <p className="px-2 py-3 text-[12.5px] text-[var(--muted)]">No matches. Press Enter to capture this text.</p> : null}
            </div>
          ) : null}
          <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--muted)]">Actions</div>
          {actions.map((action) => (
            <button key={action.label} type="button" disabled={action.disabled} onClick={() => { action.run(); onClose(); }}
              className={cn('flex w-full items-center gap-2 rounded px-2 py-2 text-left hover:bg-[var(--surface-hover)] disabled:opacity-40')}>
              <span className="text-[var(--muted)]">{action.icon}</span>
              <span className="flex-1 text-[13.5px] text-[var(--text)]">{action.label}</span>
              <span className="mono text-[12px] text-[var(--muted)]">{action.hint}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
