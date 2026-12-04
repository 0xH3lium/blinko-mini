import { Command, FileInput, Flame, LogOut, Plus, Radio, ScrollText, Settings, Target, WandSparkles } from 'lucide-react';
import type { ViewMode } from '../types/capture';
import { cn } from '../lib/utils';

const VIEWS: Array<{ key: ViewMode; label: string; short: string; hotkey: string; icon: React.ReactNode }> = [
  { key: 'log', label: 'Log', short: 'Log', hotkey: '1', icon: <ScrollText size={14} /> },
  { key: 'commitments', label: 'Commitments', short: 'Do', hotkey: '2', icon: <Target size={14} /> },
  { key: 'settings', label: 'Settings', short: 'Set', hotkey: '3', icon: <Settings size={14} /> },
];

export function TopBar({
  view, onView, onSearch, onCapture, onExtract, onPatchImport, onLogout, connected, activeCommitments, cap, overdueCount,
}: {
  view: ViewMode;
  onView: (view: ViewMode) => void;
  onSearch: () => void;
  onCapture: (mode: 'quick' | 'commitment') => void;
  onExtract: () => void;
  onPatchImport: () => void;
  onLogout: () => void;
  connected: boolean;
  activeCommitments: number;
  cap: number;
  overdueCount: number;
}) {
  const atCap = activeCommitments >= cap;
  return (
    <header className="safe-top flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[#0b0e11] px-3 py-2.5 sm:h-14 sm:flex-nowrap sm:gap-3 sm:px-4 sm:py-0">
      <span className="text-[14.5px] font-bold tracking-[0.16em] text-[var(--emerald)] sm:text-[15.5px]">BLINKO//OS</span>
      <span className="mono hidden rounded border border-[var(--border-strong)] px-1.5 py-0.5 text-[11px] uppercase tracking-wider text-[var(--muted)] sm:inline">v3</span>

      <nav className="order-3 flex w-full items-center gap-1 sm:order-none sm:ml-2 sm:w-auto">
        {VIEWS.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => onView(item.key)}
            className={cn(
              'flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[13.5px] font-medium transition sm:flex-none sm:justify-start sm:px-3',
              view === item.key ? 'bg-[var(--surface-hover)] text-[var(--text)]' : 'text-[var(--hint)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]',
            )}
          >
            {item.icon}
            <span className="hidden sm:inline">{item.label}</span>
            <span className="sm:hidden">{item.short}</span>
            {item.key === 'commitments' ? (
              <span className={cn(
                'mono flex items-center gap-1 rounded px-1.5 text-[12px]',
                atCap ? 'bg-[var(--rose-soft)] text-[var(--rose)]' : overdueCount > 0 ? 'bg-[var(--amber-soft)] text-[var(--amber)]' : 'bg-[var(--surface-2)] text-[var(--hint)]',
              )}>
                {overdueCount > 0 ? <Flame size={10} /> : null}
                {activeCommitments}/{cap}
              </span>
            ) : null}
          </button>
        ))}
      </nav>

      <div className="ml-auto flex items-center gap-1.5">
        <span className={cn('hidden items-center gap-1.5 text-[11.5px] uppercase tracking-wider sm:flex', connected ? 'text-[var(--emerald)]' : 'text-[var(--rose)]')}>
          <Radio size={13} className={connected ? 'animate-pulse' : ''} /> {connected ? 'live' : 'offline'}
        </span>
        <button type="button" onClick={onSearch} title="⌘K Search" className="rounded-md border border-[var(--border-strong)] bg-[var(--surface-2)] p-2 text-[var(--hint)] transition hover:border-[var(--emerald)]/40 hover:text-[var(--text)] sm:flex sm:items-center sm:gap-1.5 sm:px-2.5 sm:py-1.5 sm:text-[12.5px]">
          <Command size={14} /> <span className="mono hidden sm:inline">⌘K</span>
        </button>
        <button type="button" onClick={onExtract} title="Extract" className="flex items-center gap-1 rounded-md border border-[var(--border-strong)] px-2.5 py-1.5 text-[12.5px] text-[var(--emerald)] transition hover:bg-[var(--emerald-soft)]">
          <WandSparkles size={13} /> <span className="hidden sm:inline">Extract</span>
        </button>
        <button type="button" onClick={() => onCapture('quick')} title="New capture (⌘M)" className="flex items-center gap-1 rounded-md bg-[var(--emerald)] px-2.5 py-1.5 text-[12.5px] font-semibold text-[#05130d] transition hover:brightness-110 active:scale-[0.98]">
          <Plus size={13} /> <span className="hidden sm:inline">Capture</span>
        </button>
        <button type="button" onClick={onPatchImport} title="Paste AI patch" className="rounded-md border border-[var(--border-strong)] p-2 text-[var(--hint)] transition hover:border-[var(--emerald)]/40 hover:text-[var(--text)]"><FileInput size={14} /></button>
        <button type="button" onClick={onLogout} title="Log out" className="rounded-md border border-transparent p-2 text-[var(--muted)] transition hover:border-[var(--border-strong)] hover:text-[var(--text)]"><LogOut size={15} /></button>
      </div>
    </header>
  );
}
