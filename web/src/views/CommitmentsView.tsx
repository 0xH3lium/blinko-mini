import { AlertTriangle, CalendarDays, Check, Clock, Flame, Plus, Sunrise, Target, X } from 'lucide-react';
import type { Capture, Commitments, ReminderAction } from '../types/capture';
import { cn, dueLabel, isOverdue, relativeTime } from '../lib/utils';
import { TagList, Empty } from '../components/ui';

export function CommitmentsView({
  commitments, onSelect, onReminderAction, onAdd, notify,
}: {
  commitments: Commitments | null;
  onSelect: (capture: Capture) => void;
  onReminderAction: (id: string, action: ReminderAction) => void;
  onAdd: () => void;
  notify: (message: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  if (!commitments) {
    return <Empty>Loading commitments…</Empty>;
  }
  const { active, floor, bet, overdueCount, cap, floorMaxSnoozes } = commitments;
  const atCap = active.length >= cap;
  const locked = (capture: Capture) => capture.kind === 'commitment' && capture.tier !== 'bet'
    && (capture.reminder?.snoozeCount ?? 0) >= floorMaxSnoozes;

  return (
    <div className="h-full overflow-y-auto px-3 pt-3 pb-24 sm:pb-4">
      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1.5 text-[13.5px] font-semibold text-[var(--text)]"><Target size={14} className="text-[var(--emerald)]" /> Active commitments</span>
          <span className={cn('mono rounded px-1.5 py-0.5 text-[12.5px]', atCap ? 'bg-[var(--rose-soft)] text-[var(--rose)]' : 'bg-[var(--emerald-soft)] text-[var(--emerald)]')}>
            {active.length}/{cap}
          </span>
          {overdueCount > 0 ? (
            <span className="mono flex items-center gap-1 rounded bg-[var(--amber-soft)] px-1.5 py-0.5 text-[12px] text-[var(--amber)]"><Flame size={10} /> {overdueCount} overdue</span>
          ) : null}
          <button type="button" onClick={onAdd} disabled={atCap}
            title={atCap ? 'Cap reached — finish or drop one first' : 'Add commitment'}
            className="ml-auto flex items-center gap-1 rounded bg-[var(--emerald)] px-2.5 py-1.5 text-[12.5px] font-semibold text-[#05130d] disabled:cursor-not-allowed disabled:opacity-40">
            <Plus size={12} /> Add commitment
          </button>
        </div>
        <div className="mt-2 flex gap-1">
          {Array.from({ length: cap }, (_, index) => (
            <span key={index} className={cn('h-1.5 flex-1 rounded-full', index < active.length ? (atCap ? 'bg-[var(--rose)]' : 'bg-[var(--emerald)]') : 'bg-[var(--surface-hover)]')} />
          ))}
        </div>
        <p className="mono mt-1.5 text-[11.5px] text-[var(--muted)]">
          {atCap ? 'Cap reached. Finish or drop an active commitment to open a slot.' : `${cap - active.length} slot${cap - active.length === 1 ? '' : 's'} free · floor commitments lock after ${floorMaxSnoozes} snoozes.`}
        </p>
      </div>

      <SectionTitle icon={<AlertTriangle size={12} className="text-[var(--rose)]" />} title="Floor" hint="high-downside · must not be snoozed away" count={floor.length} />
      {floor.length === 0 ? <Empty>No floor commitments. Good.</Empty> : (
        <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {floor.map((capture) => (
            <CommitmentCard key={capture.id} capture={capture} locked={locked(capture)} floorMaxSnoozes={floorMaxSnoozes}
              onSelect={onSelect} onAction={onReminderAction} notify={notify} />
          ))}
        </div>
      )}

      <SectionTitle icon={<Target size={12} className="text-[var(--cyan)]" />} title="Bets" hint="optional · high-upside" count={bet.length} />
      {bet.length === 0 ? <Empty>No bets running.</Empty> : (
        <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {bet.map((capture) => (
            <CommitmentCard key={capture.id} capture={capture} locked={false} floorMaxSnoozes={floorMaxSnoozes}
              onSelect={onSelect} onAction={onReminderAction} notify={notify} />
          ))}
        </div>
      )}
    </div>
  );
}

function SectionTitle({ icon, title, hint, count }: { icon: React.ReactNode; title: string; hint: string; count: number }) {
  return (
    <div className="mt-4 mb-2 flex flex-wrap items-center gap-1.5">
      {icon}
      <span className="text-[12.5px] font-semibold uppercase tracking-[0.16em] text-[var(--hint)]">{title}</span>
      <span className="mono rounded bg-[var(--surface-2)] px-1.5 text-[12px] text-[var(--muted)]">{count}</span>
      <span className="mono text-[11.5px] text-[var(--muted)]">{hint}</span>
    </div>
  );
}

function CommitmentCard({
  capture, locked, floorMaxSnoozes, onSelect, onAction, notify,
}: {
  capture: Capture;
  locked: boolean;
  floorMaxSnoozes: number;
  onSelect: (capture: Capture) => void;
  onAction: (id: string, action: ReminderAction) => void;
  notify: (message: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const reminder = capture.reminder;
  const overdue = reminder ? isOverdue(reminder.dueAt) : false;
  const act = (action: ReminderAction) => {
    if (locked && ['snooze1', 'snooze4', 'tomorrow', 'week'].includes(action)) {
      notify('Snooze limit reached — execute or drop this floor commitment.', 'error');
      return;
    }
    onAction(capture.id, action);
  };

  return (
    <div className={cn('rounded-lg border bg-[var(--surface)] p-3', overdue ? 'border-[var(--rose)]/50' : 'border-[var(--border)]')}>
      <button type="button" onClick={() => onSelect(capture)} dir="auto" className="block w-full text-left">
        <p className="line-clamp-3 whitespace-pre-wrap text-[14.5px] leading-relaxed text-[var(--text)]">{capture.content}</p>
      </button>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {reminder ? (
          <span className={cn('mono flex items-center gap-1 text-[12px]', overdue ? 'text-[var(--rose)]' : 'text-[var(--hint)]')}>
            <Clock size={10} /> {dueLabel(reminder.dueAt)}{overdue ? ' · overdue' : ''}
          </span>
        ) : <span className="mono text-[12px] text-[var(--muted)]">no due date</span>}
        {reminder?.recurrence ? <span className="mono text-[11.5px] text-[var(--cyan)]">↻ {reminder.recurrence}</span> : null}
        {reminder && reminder.snoozeCount > 0 ? (
          <span className={cn('mono rounded px-1 text-[11.5px]', locked ? 'bg-[var(--rose-soft)] text-[var(--rose)]' : 'bg-[var(--amber-soft)] text-[var(--amber)]')}>
            snoozed {reminder.snoozeCount}×{locked ? ' · cap' : ''}
          </span>
        ) : null}
        <span className="mono ml-auto text-[11.5px] text-[var(--muted)]">{relativeTime(capture.createdAt)}</span>
      </div>
      <div className="mt-1"><TagList tags={capture.tags} max={4} /></div>

      {locked ? (
        <div className="mt-2 rounded border border-[var(--rose)]/40 bg-[var(--rose-soft)] px-2 py-1.5">
          <p className="mono text-[11.5px] text-[var(--rose)]">⚠️ Snooze limit reached — execute or drop:</p>
          <div className="mt-1.5 flex flex-wrap gap-1">
            <ActionButton label="Done ✓" tone="emerald" onClick={() => act('done')} icon={<Check size={11} />} />
            <ActionButton label="Drop (Accept Failure)" tone="rose" onClick={() => act('drop')} icon={<X size={11} />} />
          </div>
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap gap-1">
          <ActionButton label="Done ✓" tone="emerald" onClick={() => act('done')} icon={<Check size={11} />} />
          <ActionButton label="+1h" onClick={() => act('snooze1')} />
          <ActionButton label="+4h" onClick={() => act('snooze4')} />
          <ActionButton label="Tomorrow" onClick={() => act('tomorrow')} icon={<Sunrise size={10} />} />
          <ActionButton label="+1w" onClick={() => act('week')} icon={<CalendarDays size={10} />} />
          <ActionButton label="Drop" tone="rose" onClick={() => act('drop')} />
          <span className="mono ml-auto self-center text-[11px] text-[var(--muted)]">limit {floorMaxSnoozes}</span>
        </div>
      )}
    </div>
  );
}

function ActionButton({ label, onClick, tone = 'default', icon }: {
  label: string;
  onClick: () => void;
  tone?: 'default' | 'emerald' | 'rose';
  icon?: React.ReactNode;
}) {
  return (
    <button type="button" onClick={onClick}
      className={cn('flex items-center gap-1 rounded border px-2 py-1 text-[12px] transition',
        tone === 'emerald' ? 'border-[var(--emerald)]/60 text-[var(--emerald)] hover:bg-[var(--emerald-soft)]'
          : tone === 'rose' ? 'border-[var(--rose)]/50 text-[var(--rose)] hover:bg-[var(--rose-soft)]'
            : 'border-[var(--border)] text-[var(--hint)] hover:border-[var(--border-strong)] hover:text-[var(--text)]')}>
      {icon}{label}
    </button>
  );
}
