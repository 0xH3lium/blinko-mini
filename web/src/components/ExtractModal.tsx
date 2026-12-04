import { useEffect, useState } from 'react';
import { Check, Copy, Download, ExternalLink, LoaderCircle, WandSparkles, X } from 'lucide-react';
import { extract } from '../api/client';
import type { ExtractorTemplate } from '../types/capture';
import { copyText, downloadText } from '../lib/utils';
import type { Notify } from '../types/ui';

export function ExtractModal({
  open, onClose, templates, captureIds, query, initialTemplateId, notify,
}: {
  open: boolean;
  onClose: () => void;
  templates: ExtractorTemplate[];
  captureIds?: string[];
  query?: string;
  initialTemplateId?: string;
  notify: Notify;
}) {
  const [templateId, setTemplateId] = useState('');
  const [result, setResult] = useState<Awaited<ReturnType<typeof extract>> | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTemplateId(initialTemplateId ?? templates.find((template) => template.isDefault)?.id ?? templates[0]?.id ?? '');
    setResult(null);
  }, [open, templates, initialTemplateId]);

  useEffect(() => {
    if (!open || !templateId) return;
    let cancelled = false;
    setBusy(true);
    const timer = window.setTimeout(() => {
      extract({ templateId, captureIds, q: captureIds?.length ? undefined : query, status: 'active' })
        .then((compiled) => { if (!cancelled) setResult(compiled); })
        .catch((error: unknown) => { if (!cancelled) notify(error instanceof Error ? error.message : 'Compile failed', 'error'); })
        .finally(() => { if (!cancelled) setBusy(false); });
    }, 180);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [open, templateId, captureIds, query, notify]);

  if (!open) return null;
  const template = templates.find((item) => item.id === templateId);
  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/60 sm:items-center sm:p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="flex max-h-[92dvh] w-full max-w-[880px] animate-rise flex-col rounded-t-xl border border-[var(--border-strong)] bg-[var(--surface)] sm:rounded-lg">
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border)] px-4 py-3">
          <WandSparkles size={14} className="text-[var(--emerald)]" />
          <h2 className="text-[13.5px] font-semibold text-[var(--text)]">Extract for an external AI</h2>
          <select value={templateId} onChange={(event) => setTemplateId(event.target.value)}
            className="ml-auto rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[12px] outline-none sm:ml-2">
            {templates.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <button type="button" onClick={onClose} className="text-[var(--muted)] hover:text-[var(--text)]"><X size={15} /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {busy ? <div className="flex items-center justify-center py-16 text-[var(--muted)]"><LoaderCircle size={18} className="animate-spin" /></div> : null}
          {result ? (
            <>
              <div className="mono mb-2 flex flex-wrap gap-3 text-[12px] text-[var(--muted)]">
                <span>{result.captureCount} captures</span>
                <span>{result.charCount} chars</span>
                <span className="text-[var(--emerald)]">~{result.estimatedTokens} tokens</span>
                <span className="truncate">{template?.slug}</span>
              </div>
              <pre dir="auto" className="mono max-h-[52vh] overflow-auto whitespace-pre-wrap rounded border border-[var(--border)] bg-[#0b0f12] p-3 text-[12px] leading-relaxed text-[var(--hint)]">{result.text}</pre>
            </>
          ) : !busy ? <p className="py-16 text-center text-[12.5px] text-[var(--muted)]">No compiled output yet.</p> : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-[var(--border)] px-4 py-3">
          <button type="button" disabled={!result} onClick={() => { if (!result) return; void copyText(result.text).then(() => notify(`Copied ${result.captureCount} captures · ~${result.estimatedTokens} tokens`, 'success')); }}
            className="flex items-center gap-1 rounded bg-[var(--emerald)] px-2.5 py-1.5 text-[12px] font-semibold text-[#05130d] disabled:opacity-40"><Copy size={11} /> Copy</button>
          <button type="button" disabled={!result} onClick={() => result && downloadText(result.text, `blinko-${template?.slug ?? 'extract'}.md`)}
            className="flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1.5 text-[12px] text-[var(--hint)] disabled:opacity-40"><Download size={11} /> .md</button>
          {result?.obsidianUri ? (
            <a href={result.obsidianUri} className="flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1.5 text-[12px] text-[var(--cyan)]"><ExternalLink size={11} /> Obsidian</a>
          ) : null}
          <span className="mono ml-auto hidden text-[11.5px] text-[var(--muted)] sm:inline">{template?.description}</span>
          <button type="button" onClick={onClose} className="flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1.5 text-[12px] text-[var(--hint)]"><Check size={11} /> Done</button>
        </div>
      </div>
    </div>
  );
}
