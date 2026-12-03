import { Repeat } from 'lucide-react';
import { cn } from '../lib/utils';
import {
  DAY_LABELS, DAY_NAMES, EMPTY_RECURRENCE, buildRecurrence, describeRecurrence, parseRecurrence,
  type EveryUnit, type RecurrenceMode, type RecurrenceState,
} from '../lib/recurrence';

const MODES: Array<{ key: RecurrenceMode; label: string }> = [
  { key: 'none', label: 'Never' },
  { key: 'daily', label: 'Daily' },
  { key: 'weekly', label: 'Weekly' },
  { key: 'every', label: 'Every' },
];

const UNITS: Array<{ key: EveryUnit; label: string }> = [
  { key: 'h', label: 'hours' },
  { key: 'd', label: 'days' },
  { key: 'm', label: 'min' },
];

/**
 * Structured recurrence editor. Free text was the source of a real bug (`weekly:tue@08:00pm`
 * silently became a daily reminder), so the control only emits strings the server can parse.
 */
export function RecurrenceField({ value, onChange, compact }: {
  value: string | null;
  onChange: (next: string | null) => void;
  compact?: boolean;
}) {
  const parsed = parseRecurrence(value);
  const state: RecurrenceState = parsed ?? EMPTY_RECURRENCE;
  const unrecognised = Boolean(value) && parsed === null;

  const update = (patch: Partial<RecurrenceState>) => {
    const next: RecurrenceState = { ...state, ...patch };
    if (next.mode === 'weekly' && next.days.length === 0) next.days = [new Date().getDay()];
    if (next.mode === 'every' && !next.count.trim()) next.count = '1';
    onChange(buildRecurrence(next));
  };

  const setMode = (mode: RecurrenceMode) => {
    if (mode === 'none') { onChange(null); return; }
    if (mode === 'weekly') { update({ mode, days: state.mode === 'weekly' ? state.days : [new Date().getDay()] }); return; }
    update({ mode });
  };

  const toggleDay = (day: number) => {
    const days = state.days.includes(day) ? state.days.filter((item) => item !== day) : [...state.days, day];
    if (days.length === 0) return;
    update({ mode: 'weekly', days });
  };

  return (
    <div className={cn('rounded border border-[var(--border)] bg-[var(--surface-2)]', compact ? 'p-1.5' : 'p-2')}>
      <div className="flex flex-wrap items-center gap-1">
        <Repeat size={11} className={cn('shrink-0', value ? 'text-[var(--emerald)]' : 'text-[var(--muted)]')} />
        {MODES.map((mode) => (
          <button key={mode.key} type="button" onClick={() => setMode(mode.key)}
            className={cn('rounded border px-1.5 py-0.5 text-[10px]',
              (parsed ? state.mode : 'none') === mode.key
                ? 'border-[var(--emerald)] bg-[var(--emerald-soft)] text-[var(--emerald)]'
                : 'border-[var(--border)] text-[var(--hint)] hover:text-[var(--text)]')}>
            {mode.label}
          </button>
        ))}
      </div>

      {state.mode === 'daily' || state.mode === 'weekly' ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <input type="time" value={state.time} onChange={(event) => update({ time: event.target.value })}
            className="mono rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 text-[10.5px] outline-none focus:border-[var(--emerald)]" />
          {state.mode === 'weekly' ? (
            <div className="flex items-center gap-0.5">
              {DAY_LABELS.map((label, day) => (
                <button key={day} type="button" onClick={() => toggleDay(day)} title={DAY_NAMES[day]}
                  aria-pressed={state.days.includes(day)}
                  className={cn('mono h-5 w-5 rounded border text-[9.5px]',
                    state.days.includes(day)
                      ? 'border-[var(--emerald)] bg-[var(--emerald)] text-[#05130d]'
                      : 'border-[var(--border)] text-[var(--muted)] hover:text-[var(--text)]')}>
                  {label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {state.mode === 'every' ? (
        <div className="mt-1.5 flex items-center gap-1.5">
          <span className="mono text-[10px] text-[var(--muted)]">every</span>
          <input inputMode="numeric" value={state.count}
            onChange={(event) => update({ count: event.target.value.replace(/[^\d]/gu, '') })}
            className="mono w-10 rounded border border-[var(--border)] bg-[var(--surface)] px-1 py-0.5 text-center text-[10.5px] outline-none focus:border-[var(--emerald)]" />
          <select value={state.unit} onChange={(event) => update({ unit: event.target.value as EveryUnit })}
            className="mono rounded border border-[var(--border)] bg-[var(--surface)] px-1 py-0.5 text-[10.5px] outline-none">
            {UNITS.map((unit) => <option key={unit.key} value={unit.key}>{unit.label}</option>)}
          </select>
        </div>
      ) : null}

      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {unrecognised ? (
          <span className="mono text-[9.5px] text-[var(--rose)]">Unrecognised “{value}” — pick a pattern</span>
        ) : value ? (
          <>
            <span className="mono rounded bg-[var(--emerald-soft)] px-1 py-0.5 text-[9.5px] text-[var(--emerald)]">{describeRecurrence(value)}</span>
            <span className="mono text-[9px] text-[var(--muted)]">{value}</span>
          </>
        ) : (
          <span className="mono text-[9.5px] text-[var(--muted)]">no repeat — fires once</span>
        )}
      </div>
    </div>
  );
}
