/**
 * Client mirror of `server/src/engine/recurrence.ts`.
 * The stored grammar is fixed by the server normaliser; this module only builds the
 * same canonical strings and explains them back to the user.
 */

export type RecurrenceMode = 'none' | 'daily' | 'weekly' | 'every';
export type EveryUnit = 'm' | 'h' | 'd';

export interface RecurrenceState {
  mode: RecurrenceMode;
  /** HH:MM, 24h */
  time: string;
  /** 0 = Sunday */
  days: number[];
  count: string;
  unit: EveryUnit;
}

export const DAY_LABELS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const DAY_INDEX: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2,
  wed: 3, weds: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5, sat: 6, saturday: 6,
};
const DAY_TOKEN = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const UNIT_MS: Record<EveryUnit, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };
const TIME = String.raw`(\d{1,2})(?::(\d{2}))?\s*(am|pm)?`;
const DAILY = new RegExp(String.raw`^(?:daily|day)(?:@|\s+)\s*${TIME}$`, 'i');
const WEEKLY = new RegExp(String.raw`^weekly:?\s*([a-z]{3,9}(?:\s*[,/]\s*[a-z]{3,9})*)@?\s*${TIME}$`, 'i');
const EVERY = /^every:?\s*(\d+)\s*([mhd])$/i;

export const EMPTY_RECURRENCE: RecurrenceState = { mode: 'none', time: '09:00', days: [], count: '1', unit: 'd' };

function to24(hour: number, meridiem: string | undefined): number | null {
  if (!Number.isInteger(hour) || hour > 23) return null;
  if (!meridiem) return hour;
  if (hour === 0 || hour > 12) return null;
  if (meridiem.toLowerCase() === 'pm') return hour === 12 ? 12 : hour + 12;
  return hour === 12 ? 0 : hour;
}

const pad = (value: number) => String(value).padStart(2, '0');

export function parseRecurrence(raw: string | null | undefined): RecurrenceState | null {
  if (!raw) return null;
  const value = raw.trim().replace(/\s+/gu, ' ');
  if (!value) return null;

  const every = EVERY.exec(value);
  if (every) {
    const count = Number(every[1]);
    if (!Number.isInteger(count) || count <= 0) return null;
    return { ...EMPTY_RECURRENCE, mode: 'every', count: String(count), unit: every[2]!.toLowerCase() as EveryUnit };
  }

  const daily = DAILY.exec(value);
  if (daily) {
    const hour = to24(Number(daily[1]), daily[3]);
    const minute = daily[2] === undefined ? 0 : Number(daily[2]);
    if (hour === null || minute < 0 || minute > 59) return null;
    return { ...EMPTY_RECURRENCE, mode: 'daily', time: `${pad(hour)}:${pad(minute)}` };
  }

  const weekly = WEEKLY.exec(value);
  if (weekly) {
    const days = weekly[1]!.toLowerCase().split(/[,/]/u).map((day) => DAY_INDEX[day.trim()]);
    if (days.some((day) => day === undefined)) return null;
    const hour = to24(Number(weekly[2]), weekly[4]);
    const minute = weekly[3] === undefined ? 0 : Number(weekly[3]);
    if (hour === null || minute < 0 || minute > 59) return null;
    return {
      ...EMPTY_RECURRENCE,
      mode: 'weekly',
      time: `${pad(hour)}:${pad(minute)}`,
      days: [...new Set(days as number[])].sort((a, b) => a - b),
    };
  }

  return null;
}

export function buildRecurrence(state: RecurrenceState): string | null {
  if (state.mode === 'none') return null;
  if (state.mode === 'every') {
    const count = Math.max(1, Math.floor(Number(state.count) || 1));
    return `every:${count}${state.unit}`;
  }
  const time = /^\d{2}:\d{2}$/u.test(state.time) ? state.time : '09:00';
  if (state.mode === 'daily') return `daily@${time}`;
  if (state.days.length === 0) return null;
  return `weekly:${[...state.days].sort((a, b) => a - b).map((day) => DAY_TOKEN[day]!).join(',')}@${time}`;
}

/** Short human label for badges and summaries. */
export function describeRecurrence(raw: string | null | undefined): string | null {
  const state = parseRecurrence(raw);
  if (!state) return raw ?? null;
  if (state.mode === 'every') {
    const ms = Number(state.count) * UNIT_MS[state.unit];
    if (state.unit === 'd') return `Every ${state.count}d`;
    if (state.unit === 'h') return `Every ${state.count}h`;
    return `Every ${Math.round(ms / 60_000)}m`;
  }
  if (state.mode === 'daily') return `Daily ${state.time}`;
  return `Weekly ${state.days.map((day) => DAY_NAMES[day]).join(',')} ${state.time}`;
}
