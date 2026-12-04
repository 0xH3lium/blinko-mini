import { cn } from '../lib/utils';
import type { Capture } from '../types/capture';

export function KindBadge({ capture, className }: { capture: Pick<Capture, 'kind' | 'tier'>; className?: string }) {
  if (capture.kind === 'log') {
    return <span className={cn('mono rounded border border-[var(--border)] px-1 py-0.5 text-[11px] uppercase tracking-wider text-[var(--muted)]', className)}>log</span>;
  }
  const floor = capture.tier !== 'bet';
  return (
    <span className={cn('mono rounded border px-1 py-0.5 text-[11px] uppercase tracking-wider',
      floor ? 'border-[var(--rose)]/50 bg-[var(--rose-soft)] text-[var(--rose)]' : 'border-[var(--cyan)]/40 bg-[rgba(34,211,238,0.10)] text-[var(--cyan)]', className)}>
      {floor ? 'floor' : 'bet'}
    </span>
  );
}

export function StatusBadge({ status }: { status: Capture['status'] }) {
  if (status === 'active') return null;
  return (
    <span className={cn('mono rounded px-1 py-0.5 text-[11px] uppercase tracking-wider',
      status === 'done' ? 'bg-[var(--emerald-soft)] text-[var(--emerald)]'
        : status === 'dropped' ? 'bg-[var(--rose-soft)] text-[var(--rose)]'
          : 'bg-[var(--surface-2)] text-[var(--hint)]')}>
      {status}
    </span>
  );
}

export function TagList({ tags, max = 6 }: { tags: string[]; max?: number }) {
  if (tags.length === 0) return null;
  const shown = tags.slice(0, max);
  return (
    <span className="flex flex-wrap items-center gap-1">
      {shown.map((tag) => (
        <span key={tag} className="mono rounded bg-[var(--emerald-soft)] px-1 py-0.5 text-[11.5px] text-[var(--emerald)]">#{tag}</span>
      ))}
      {tags.length > shown.length ? <span className="mono text-[11.5px] text-[var(--muted)]">+{tags.length - shown.length}</span> : null}
    </span>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="px-4 py-16 text-center text-[13.5px] text-[var(--muted)]">{children}</div>;
}
