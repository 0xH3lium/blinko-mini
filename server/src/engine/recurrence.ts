/**
 * Recurrence grammar — the single source of truth for `reminders.recurrence`.
 *
 * Canonical forms (what gets stored):
 *   daily@08:00
 *   weekly:tue@20:00
 *   weekly:mon,thu@09:00
 *   every:6h            (units: m, h, d)
 *
 * Accepted input is deliberately forgiving, because this string used to be free text:
 *   weekly:tue@08:00pm  → weekly:tue@20:00
 *   weekly tuesday 8pm  → weekly:tue@20:00
 *   daily 9             → daily@09:00
 *   every 30 m          → every:30m
 *
 * Pure module: no imports, so the DB layer can use it without creating a cycle.
 */

export type RecurrenceKind = 'daily' | 'weekly' | 'every';

export interface RecurrenceSpec {
  kind: RecurrenceKind;
  /** daily / weekly only */
  hour: number;
  minute: number;
  /** weekly only, 0 = Sunday */
  weekdays: number[];
  /** every only */
  everyMs: number;
}

const DAY_INDEX: Record<string, number> = {
  sun: 0, sunday: 0,
  mon: 1, monday: 1,
  tue: 2, tues: 2, tuesday: 2,
  wed: 3, weds: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
};

const DAY_TOKEN = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };

function to24Hour(hour: number, meridiem: string | undefined): number | null {
  if (!Number.isInteger(hour) || hour > 23) return null;
  if (!meridiem) return hour;
  if (hour === 0 || hour > 12) return null;
  const pm = meridiem.toLowerCase() === 'pm';
  if (pm) return hour === 12 ? 12 : hour + 12;
  return hour === 12 ? 0 : hour;
}

function parseTime(hourRaw: string, minuteRaw: string | undefined, meridiem: string | undefined): { hour: number; minute: number } | null {
  const hour = to24Hour(Number(hourRaw), meridiem);
  const minute = minuteRaw === undefined ? 0 : Number(minuteRaw);
  if (hour === null || !Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

const TIME = String.raw`(\d{1,2})(?::(\d{2}))?\s*(am|pm)?`;

const DAILY = new RegExp(String.raw`^(?:daily|day)(?:@|\s+)\s*${TIME}$`, 'i');
const WEEKLY = new RegExp(String.raw`^weekly:?\s*([a-z]{3,9}(?:\s*[,/]\s*[a-z]{3,9})*)@?\s*${TIME}$`, 'i');
const EVERY = /^every:?\s*(\d+)\s*([mhd])$/i;

export function parseRecurrence(raw: string | null | undefined): RecurrenceSpec | null {
  if (!raw) return null;
  const value = raw.trim().replace(/\s+/gu, ' ');
  if (!value) return null;

  const every = EVERY.exec(value);
  if (every) {
    const count = Number(every[1]);
    const unit = every[2]!.toLowerCase();
    if (!Number.isInteger(count) || count <= 0) return null;
    return { kind: 'every', hour: 0, minute: 0, weekdays: [], everyMs: count * UNIT_MS[unit]! };
  }

  const daily = DAILY.exec(value);
  if (daily) {
    const time = parseTime(daily[1]!, daily[2], daily[3]);
    if (!time) return null;
    return { kind: 'daily', hour: time.hour, minute: time.minute, weekdays: [], everyMs: 0 };
  }

  const weekly = WEEKLY.exec(value);
  if (weekly) {
    const days = weekly[1]!.toLowerCase().split(/[,/]/u).map((day) => DAY_INDEX[day.trim()]);
    if (days.some((day) => day === undefined)) return null;
    const time = parseTime(weekly[2]!, weekly[3], weekly[4]);
    if (!time) return null;
    return {
      kind: 'weekly',
      hour: time.hour,
      minute: time.minute,
      weekdays: [...new Set(days as number[])].sort((a, b) => a - b),
      everyMs: 0,
    };
  }

  return null;
}

const pad = (value: number) => String(value).padStart(2, '0');

export function formatRecurrence(spec: RecurrenceSpec): string {
  if (spec.kind === 'every') {
    const unit: 'd' | 'h' | 'm' = spec.everyMs % UNIT_MS.d! === 0 ? 'd' : spec.everyMs % UNIT_MS.h! === 0 ? 'h' : 'm';
    return `every:${spec.everyMs / UNIT_MS[unit]!}${unit}`;
  }
  const time = `${pad(spec.hour)}:${pad(spec.minute)}`;
  if (spec.kind === 'daily') return `daily@${time}`;
  return `weekly:${spec.weekdays.map((day) => DAY_TOKEN[day]!).join(',')}@${time}`;
}

/** Canonical stored form, or null when the string is not a recurrence we understand. */
export function normalizeRecurrence(raw: string | null | undefined): string | null {
  const spec = parseRecurrence(raw);
  return spec ? formatRecurrence(spec) : null;
}

/** Human label for UI/bot, e.g. "Every Tue at 20:00". Falls back to the raw string. */
export function describeRecurrence(raw: string | null | undefined): string | null {
  const spec = parseRecurrence(raw);
  if (!spec) return raw ?? null;
  if (spec.kind === 'every') {
    const hours = spec.everyMs / UNIT_MS.h!;
    const days = spec.everyMs / UNIT_MS.d!;
    const minutes = spec.everyMs / UNIT_MS.m!;
    if (Number.isInteger(days)) return `Every ${days} day${days === 1 ? '' : 's'}`;
    if (Number.isInteger(hours)) return `Every ${hours} hour${hours === 1 ? '' : 's'}`;
    return `Every ${minutes} minutes`;
  }
  const time = `${pad(spec.hour)}:${pad(spec.minute)}`;
  if (spec.kind === 'daily') return `Every day at ${time}`;
  const names = spec.weekdays.map((day) => DAY_TOKEN[day]!.replace(/^./u, (char) => char.toUpperCase()));
  return `Every ${names.join(', ')} at ${time}`;
}
