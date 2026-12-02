import type Database from 'better-sqlite3';
import { config } from '../config.js';

export type CaptureKind = 'log' | 'commitment';
export type CaptureTier = 'floor' | 'bet';
export type CaptureStatus = 'active' | 'done' | 'dropped' | 'archived';
export type ReminderState = 'pending' | 'notified' | 'done' | 'killed';
export type TemplateOutputMode = 'clipboard' | 'download_md' | 'download_json' | 'obsidian_uri';

export const CAPTURE_KINDS: CaptureKind[] = ['log', 'commitment'];
export const CAPTURE_TIERS: CaptureTier[] = ['floor', 'bet'];
export const CAPTURE_STATUSES: CaptureStatus[] = ['active', 'done', 'dropped', 'archived'];

export interface Reminder {
  captureId: string;
  dueAt: number;
  snoozeCount: number;
  recurrence: string | null;
  state: ReminderState;
  lastNotifiedAt: number | null;
}

export interface Capture {
  id: string;
  content: string;
  kind: CaptureKind;
  tier: CaptureTier | null;
  status: CaptureStatus;
  isPinned: boolean;
  sourceUrl: string | null;
  urlTitle: string | null;
  urlExcerpt: string | null;
  deletedAt: number | null;
  tags: string[];
  reminder: Reminder | null;
  createdAt: number;
  updatedAt: number;
  snippet?: string;
}

export interface CaptureRow {
  id: string;
  content: string;
  kind: CaptureKind;
  tier: CaptureTier | null;
  status: CaptureStatus;
  is_pinned: number;
  source_url: string | null;
  url_title: string | null;
  url_excerpt: string | null;
  deleted_at: number | null;
  created_at: number;
  updated_at: number;
  snippet?: string;
}

export interface ExtractorTemplate {
  id: string;
  name: string;
  slug: string;
  description: string;
  outputMode: TemplateOutputMode;
  preamble: string;
  itemTemplate: string;
  footer: string;
  isDefault: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export type CaptureSort = 'recent' | 'relevance' | 'updated' | 'due';

export interface CaptureFilters {
  kind?: CaptureKind;
  tier?: CaptureTier;
  status?: CaptureStatus | 'all';
  tag?: string;
  q?: string;
  sort?: CaptureSort;
  order?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
  includeTrash?: boolean;
}

export interface CapturePage {
  captures: Capture[];
  total: number;
}

export interface ParsedSearchQuery {
  kinds: { include: string[]; exclude: string[] };
  tiers: { include: string[]; exclude: string[] };
  statuses: { include: string[]; exclude: string[] };
  tags: { include: string[]; exclude: string[] };
  pinned?: boolean;
  trash?: boolean;
  has: { include: string[]; exclude: string[] };
  due: string[];
  age: Array<{ op: '<' | '>'; ms: number }>;
  text: string;
  ftsQuery: string | null;
  sort?: string;
}

export interface Commitments {
  active: Capture[];
  floor: Capture[];
  bet: Capture[];
  overdueCount: number;
  cap: number;
  floorMaxSnoozes: number;
}

/** Normalize Arabic/Persian spelling variants for FTS indexing and querying. Raw capture content is never changed. */
export function normalizeSearchText(value: string): string {
  return value
    .replace(/[\u200c\u200d]/g, '')
    .replace(/ي/g, 'ی').replace(/ى/g, 'ی')
    .replace(/ك/g, 'ک').replace(/ة/g, 'ه')
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .toLowerCase();
}

export function normalizeTags(tags: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of tags) {
    const tag = normalizeSearchText(raw.trim().replace(/^#+/, ''));
    if (/^[\p{L}\p{N}_-]{1,50}$/u.test(tag)) out.add(tag);
  }
  return [...out];
}

/** Build an FTS5 MATCH expression from plain words; user input can never inject FTS operators. */
export function ftsTermQuery(text: string): string | null {
  const words = normalizeSearchText(text).match(/[\p{L}\p{N}_]+/gu) ?? [];
  if (words.length === 0) return null;
  return words.map((word) => `"${word.replaceAll('"', '""')}"*`).join(' ');
}

export function captureFromRow(
  row: CaptureRow,
  extra: Partial<Pick<Capture, 'tags' | 'reminder' | 'snippet'>> = {},
): Capture {
  return {
    id: row.id,
    content: row.content,
    kind: row.kind,
    tier: row.kind === 'commitment' ? (row.tier ?? 'floor') : null,
    status: row.status,
    isPinned: row.is_pinned === 1,
    sourceUrl: row.source_url,
    urlTitle: row.url_title,
    urlExcerpt: row.url_excerpt,
    deletedAt: row.deleted_at,
    tags: extra.tags ?? [],
    reminder: extra.reminder ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(extra.snippet !== undefined ? { snippet: extra.snippet } : {}),
  };
}

export function templateFromRow(row: {
  id: string; name: string; slug: string; description: string; output_mode: TemplateOutputMode;
  preamble: string; item_template: string; footer: string;
  is_default: number; sort_order: number; created_at: number; updated_at: number;
}): ExtractorTemplate {
  return {
    id: row.id, name: row.name, slug: row.slug, description: row.description, outputMode: row.output_mode,
    preamble: row.preamble, itemTemplate: row.item_template, footer: row.footer,
    isDefault: row.is_default === 1, sortOrder: row.sort_order, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

export function getCaptureRow(db: Database.Database, id: string): CaptureRow | undefined {
  return db.prepare('SELECT * FROM captures WHERE id = ?').get(id) as CaptureRow | undefined;
}

export function listTemplates(db: Database.Database): ExtractorTemplate[] {
  const rows = db.prepare('SELECT * FROM extractor_templates ORDER BY sort_order ASC, created_at ASC').all() as Parameters<typeof templateFromRow>[0][];
  return rows.map(templateFromRow);
}

export function getTemplate(db: Database.Database, key: string): ExtractorTemplate | undefined {
  const row = db.prepare('SELECT * FROM extractor_templates WHERE id = ? OR slug = ?').get(key, key) as Parameters<typeof templateFromRow>[0] | undefined;
  return row ? templateFromRow(row) : undefined;
}

export function getDefaultTemplate(db: Database.Database): ExtractorTemplate | undefined {
  const row = db.prepare('SELECT * FROM extractor_templates WHERE is_default = 1 ORDER BY sort_order ASC LIMIT 1').get() as Parameters<typeof templateFromRow>[0] | undefined;
  return row ? templateFromRow(row) : listTemplates(db)[0];
}

export function upsertTemplate(db: Database.Database, input: {
  id: string; name: string; slug: string; description?: string; outputMode?: TemplateOutputMode;
  preamble?: string; itemTemplate?: string; footer?: string; isDefault?: boolean; sortOrder?: number;
}): ExtractorTemplate {
  const now = Date.now();
  db.prepare(
    `INSERT INTO extractor_templates
       (id, name, slug, description, output_mode, preamble, item_template, footer, is_default, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, slug = excluded.slug, description = excluded.description,
       output_mode = excluded.output_mode, preamble = excluded.preamble, item_template = excluded.item_template,
       footer = excluded.footer, is_default = excluded.is_default, sort_order = excluded.sort_order,
       updated_at = excluded.updated_at`,
  ).run(input.id, input.name, input.slug, input.description ?? '', input.outputMode ?? 'clipboard', input.preamble ?? '',
    input.itemTemplate ?? '{{content}}', input.footer ?? '', input.isDefault ? 1 : 0, input.sortOrder ?? 0, now, now);
  if (input.isDefault) db.prepare('UPDATE extractor_templates SET is_default = 0 WHERE id <> ?').run(input.id);
  return getTemplate(db, input.id)!;
}

export function deleteTemplate(db: Database.Database, id: string): boolean {
  return db.prepare('DELETE FROM extractor_templates WHERE id = ?').run(id).changes > 0;
}

function tagsForCaptures(db: Database.Database, ids: string[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  if (ids.length === 0) return map;
  const placeholders = ids.map(() => '?').join(', ');
  const rows = db.prepare(
    `SELECT ct.capture_id, t.name FROM capture_tags ct JOIN tags t ON t.id = ct.tag_id
     WHERE ct.capture_id IN (${placeholders}) ORDER BY t.name COLLATE NOCASE ASC`,
  ).all(...ids) as Array<{ capture_id: string; name: string }>;
  for (const row of rows) map.set(row.capture_id, [...(map.get(row.capture_id) ?? []), row.name]);
  return map;
}

function remindersForCaptures(db: Database.Database, ids: string[]): Map<string, Reminder> {
  const map = new Map<string, Reminder>();
  if (ids.length === 0) return map;
  const placeholders = ids.map(() => '?').join(', ');
  const rows = db.prepare(`SELECT * FROM reminders WHERE capture_id IN (${placeholders})`).all(...ids) as Array<{
    capture_id: string; due_at: number; snooze_count: number; recurrence: string | null;
    state: ReminderState; last_notified_at: number | null;
  }>;
  for (const row of rows) {
    map.set(row.capture_id, {
      captureId: row.capture_id, dueAt: row.due_at, snoozeCount: row.snooze_count, recurrence: row.recurrence,
      state: row.state, lastNotifiedAt: row.last_notified_at,
    });
  }
  return map;
}

export function hydrateCaptures(db: Database.Database, rows: CaptureRow[], snippets: Map<string, string> = new Map()): Capture[] {
  const ids = rows.map((row) => row.id);
  const tags = tagsForCaptures(db, ids);
  const reminders = remindersForCaptures(db, ids);
  return rows.map((row) => captureFromRow(row, {
    tags: tags.get(row.id) ?? [], reminder: reminders.get(row.id) ?? null, snippet: snippets.get(row.id),
  }));
}

export function getCapture(db: Database.Database, id: string): Capture | undefined {
  const row = getCaptureRow(db, id);
  return row ? hydrateCaptures(db, [row])[0] : undefined;
}

export function setCaptureTags(db: Database.Database, id: string, tags: readonly string[]): void {
  db.prepare('DELETE FROM capture_tags WHERE capture_id = ?').run(id);
  const insertTag = db.prepare('INSERT OR IGNORE INTO tags (name) VALUES (?)');
  const findTag = db.prepare('SELECT id FROM tags WHERE name = ?');
  const link = db.prepare('INSERT OR IGNORE INTO capture_tags (capture_id, tag_id) VALUES (?, ?)');
  for (const tag of normalizeTags(tags)) {
    insertTag.run(tag);
    const row = findTag.get(tag) as { id: number } | undefined;
    if (row) link.run(id, row.id);
  }
}

export function deleteOrphanTags(db: Database.Database): void {
  db.prepare('DELETE FROM tags WHERE NOT EXISTS (SELECT 1 FROM capture_tags ct WHERE ct.tag_id = tags.id)').run();
}

export function syncCaptureFts(db: Database.Database, captureId: string): void {
  deleteCaptureFts(db, captureId);
  const row = db.prepare(
    `SELECT c.content, c.url_title, c.url_excerpt,
            COALESCE(GROUP_CONCAT(t.name, ' '), '') AS tags_text
     FROM captures c
     LEFT JOIN capture_tags ct ON ct.capture_id = c.id
     LEFT JOIN tags t ON t.id = ct.tag_id
     WHERE c.id = ? GROUP BY c.id`,
  ).get(captureId) as { content: string; tags_text: string; url_title: string | null; url_excerpt: string | null } | undefined;
  if (!row) return;
  db.prepare('INSERT INTO captures_fts (capture_id, content, tags_text, url_title, url_excerpt) VALUES (?, ?, ?, ?, ?)')
    .run(captureId, normalizeSearchText(row.content), normalizeSearchText(row.tags_text),
      normalizeSearchText(row.url_title ?? ''), normalizeSearchText(row.url_excerpt ?? ''));
}

export function deleteCaptureFts(db: Database.Database, captureId: string): void {
  db.prepare('DELETE FROM captures_fts WHERE capture_id = ?').run(captureId);
}

export function rebuildFts(db: Database.Database): number {
  db.exec('DELETE FROM captures_fts');
  const ids = db.prepare('SELECT id FROM captures').all() as Array<{ id: string }>;
  for (const row of ids) syncCaptureFts(db, row.id);
  return ids.length;
}

export function listTags(db: Database.Database, includeDeleted = false): Array<{ name: string; count: number }> {
  return db.prepare(
    `SELECT t.name, COUNT(DISTINCT c.id) AS count FROM tags t
     JOIN capture_tags ct ON ct.tag_id = t.id JOIN captures c ON c.id = ct.capture_id
     WHERE ? = 1 OR c.deleted_at IS NULL
     GROUP BY t.id, t.name ORDER BY count DESC, t.name ASC`,
  ).all(includeDeleted ? 1 : 0) as Array<{ name: string; count: number }>;
}

const SPECIAL_TOKEN = /(-?)(kind|k|tier|t|status|is|has|due|sort):([^\s#]+)|(-?)#([^\s#]+)/giu;
const AGE_TOKEN = /(-?)(age)(>=|<=|>|<)(\d+)\s*([hdw])\b/giu;
const AGE_UNITS = { h: 3_600_000, d: 86_400_000, w: 604_800_000 } as const;

export function parseSearchQuery(rawQuery: string): ParsedSearchQuery {
  const parsed: ParsedSearchQuery = {
    kinds: { include: [], exclude: [] }, tiers: { include: [], exclude: [] },
    statuses: { include: [], exclude: [] }, tags: { include: [], exclude: [] },
    has: { include: [], exclude: [] }, due: [], age: [], text: '', ftsQuery: null,
  };

  let remaining = rawQuery.trim();

  remaining = remaining.replace(AGE_TOKEN, (_match, negA: string | undefined, _key: string, op: string, amount: string, unit: string) => {
    const sign = op.startsWith('<') ? '<' : '>';
    const ms = Number(amount) * AGE_UNITS[unit.toLowerCase() as 'h' | 'd' | 'w'];
    if (Number.isFinite(ms)) parsed.age.push({ op: negA === '-' ? (sign === '<' ? '>' : '<') : sign, ms });
    return ' ';
  });

  remaining = remaining.replace(SPECIAL_TOKEN, (_match, negA: string | undefined, keyA: string | undefined, valueA: string | undefined, negB: string | undefined, tag: string | undefined) => {
    const neg = negA === '-' || negB === '-';
    const key = keyA?.toLowerCase();
    const value = normalizeSearchText(valueA ?? tag ?? '');
    if (key) {
      if (key === 'k' || key === 'kind') parsed.kinds[neg ? 'exclude' : 'include'].push(value);
      else if (key === 't' || key === 'tier') parsed.tiers[neg ? 'exclude' : 'include'].push(value);
      else if (key === 'status') parsed.statuses[neg ? 'exclude' : 'include'].push(value);
      else if (key === 'is' && value === 'pinned') parsed.pinned = !neg;
      else if (key === 'is' && value === 'trash') parsed.trash = !neg;
      else if (key === 'has') parsed.has[neg ? 'exclude' : 'include'].push(value);
      else if (key === 'due') parsed.due.push(value);
      else if (key === 'sort') parsed.sort = value;
    } else if (tag) parsed.tags[neg ? 'exclude' : 'include'].push(value);
    return ' ';
  });

  const words: string[] = [];
  for (const token of remaining.match(/"[^"]+"|\S+/gu) ?? []) {
    const cleaned = token.replace(/^["']+|["']+$/g, '').replace(/[^\p{L}\p{N}_-]+/gu, ' ').trim();
    if (cleaned) words.push(cleaned);
  }
  parsed.text = words.join(' ');
  parsed.ftsQuery = ftsTermQuery(parsed.text);
  return parsed;
}

function ownerDayStart(now: number, timeZone = config.OWNER_TIMEZONE): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).formatToParts(new Date(now));
    const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
    const zonedUtc = Date.UTC(value('year'), value('month') - 1, value('day'), value('hour'), value('minute'), value('second'));
    const offset = zonedUtc - Math.floor(now / 1000) * 1000;
    return Date.UTC(value('year'), value('month') - 1, value('day')) - offset;
  } catch {
    const date = new Date(now);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  }
}

interface Filters {
  joins: string[];
  joinParams: unknown[];
  where: string[];
  whereParams: unknown[];
  ftsActive: boolean;
  includeTrash: boolean;
}

const inClause = (values: string[]) => values.map(() => '?').join(', ');

function buildFilters(filters: CaptureFilters, parsed: ParsedSearchQuery, now: number, timeZone: string): Filters {
  const result: Filters = { joins: [], joinParams: [], where: [], whereParams: [], ftsActive: false, includeTrash: filters.includeTrash === true };
  const { where, whereParams, joins } = result;

  if (parsed.trash || result.includeTrash) {
    result.includeTrash = true;
    if (parsed.trash) where.push('c.deleted_at IS NOT NULL');
  } else where.push('c.deleted_at IS NULL');

  if (filters.kind) { where.push('c.kind = ?'); whereParams.push(filters.kind); }
  if (filters.tier) { where.push('c.tier = ?'); whereParams.push(filters.tier); }
  if (filters.status && filters.status !== 'all') { where.push('c.status = ?'); whereParams.push(filters.status); }
  if (filters.tag) {
    where.push(`EXISTS (SELECT 1 FROM capture_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.capture_id = c.id AND t.name = ?)`);
    whereParams.push(normalizeTags([filters.tag])[0] ?? filters.tag);
  }

  if (parsed.kinds.include.length) { where.push(`c.kind IN (${inClause(parsed.kinds.include)})`); whereParams.push(...parsed.kinds.include); }
  if (parsed.kinds.exclude.length) { where.push(`c.kind NOT IN (${inClause(parsed.kinds.exclude)})`); whereParams.push(...parsed.kinds.exclude); }
  if (parsed.tiers.include.length) { where.push(`c.tier IN (${inClause(parsed.tiers.include)})`); whereParams.push(...parsed.tiers.include); }
  if (parsed.tiers.exclude.length) { where.push(`(c.tier IS NULL OR c.tier NOT IN (${inClause(parsed.tiers.exclude)}))`); whereParams.push(...parsed.tiers.exclude); }
  if (parsed.statuses.include.length && !parsed.statuses.include.includes('all')) {
    where.push(`c.status IN (${inClause(parsed.statuses.include)})`); whereParams.push(...parsed.statuses.include);
  }
  if (parsed.statuses.exclude.length && !parsed.statuses.exclude.includes('all')) {
    where.push(`c.status NOT IN (${inClause(parsed.statuses.exclude)})`); whereParams.push(...parsed.statuses.exclude);
  }

  for (const tag of parsed.tags.include) {
    where.push(`EXISTS (SELECT 1 FROM capture_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.capture_id = c.id AND t.name = ?)`);
    whereParams.push(tag);
  }
  for (const tag of parsed.tags.exclude) {
    where.push(`NOT EXISTS (SELECT 1 FROM capture_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.capture_id = c.id AND t.name = ?)`);
    whereParams.push(tag);
  }

  if (parsed.pinned !== undefined) { where.push('c.is_pinned = ?'); whereParams.push(parsed.pinned ? 1 : 0); }

  for (const has of parsed.has.include) {
    if (has === 'url') where.push("c.source_url IS NOT NULL AND c.source_url <> ''");
    else if (has === 'due') where.push('EXISTS (SELECT 1 FROM reminders r WHERE r.capture_id = c.id)');
  }
  for (const has of parsed.has.exclude) {
    if (has === 'url') where.push("(c.source_url IS NULL OR c.source_url = '')");
    else if (has === 'due') where.push('NOT EXISTS (SELECT 1 FROM reminders r WHERE r.capture_id = c.id)');
  }

  const dayStart = ownerDayStart(now, timeZone);
  for (const due of parsed.due) {
    if (due === 'overdue') {
      where.push("EXISTS (SELECT 1 FROM reminders r WHERE r.capture_id = c.id AND r.state IN ('pending','notified') AND r.due_at < ?)");
      whereParams.push(now);
    } else if (due === 'today') {
      where.push('EXISTS (SELECT 1 FROM reminders r WHERE r.capture_id = c.id AND r.due_at >= ? AND r.due_at < ?)');
      whereParams.push(dayStart, dayStart + 86_400_000);
    } else if (due === 'week') {
      where.push('EXISTS (SELECT 1 FROM reminders r WHERE r.capture_id = c.id AND r.due_at >= ? AND r.due_at < ?)');
      whereParams.push(now, now + 7 * 86_400_000);
    }
  }

  for (const { op, ms } of parsed.age) {
    where.push(`c.created_at ${op === '<' ? '>' : '<'} ?`);
    whereParams.push(now - ms);
  }

  if (parsed.ftsQuery) {
    joins.push('JOIN captures_fts fts ON fts.capture_id = c.id');
    where.push('captures_fts MATCH ?');
    whereParams.push(parsed.ftsQuery);
    result.ftsActive = true;
  }
  return result;
}

function orderByFor(filters: CaptureFilters, ftsActive: boolean): { sql: string; joins: string[]; params: unknown[] } {
  const direction = filters.order === 'asc' ? 'ASC' : 'DESC';
  const sort = filters.sort ?? (ftsActive ? 'relevance' : 'recent');
  const joins: string[] = [];
  if (sort === 'relevance' && ftsActive) return { sql: `bm25(captures_fts, 10.0, 6.0, 5.0, 2.0) ASC, c.created_at DESC`, joins, params: [] };
  if (sort === 'updated') return { sql: `c.updated_at ${direction}, c.rowid ${direction}`, joins, params: [] };
  if (sort === 'due') {
    // Soonest deadline first unless the caller explicitly asks for the reverse.
    const dueDirection = filters.order === 'desc' ? 'DESC' : 'ASC';
    joins.push('LEFT JOIN reminders sort_r ON sort_r.capture_id = c.id');
    return { sql: `sort_r.due_at IS NULL, sort_r.due_at ${dueDirection}, c.created_at ${dueDirection}`, joins, params: [] };
  }
  return { sql: `c.is_pinned DESC, c.created_at ${direction}, c.rowid ${direction}`, joins, params: [] };
}

export function listCaptures(db: Database.Database, filters: CaptureFilters = {}): CapturePage {
  const now = Date.now();
  const parsed = parseSearchQuery(filters.q ?? '');
  const filtered = buildFilters(filters, parsed, now, getSetting(db, 'owner_timezone', config.OWNER_TIMEZONE));
  const where = filtered.where.length > 0 ? filtered.where.join(' AND ') : '1 = 1';
  const countRow = db.prepare(`SELECT COUNT(*) AS count FROM captures c ${filtered.joins.join(' ')} WHERE ${where}`)
    .get(...filtered.joinParams, ...filtered.whereParams) as { count: number };

  const order = orderByFor({ ...filters, sort: filters.sort ?? (parsed.sort as CaptureSort | undefined) }, filtered.ftsActive);
  const limit = Math.min(Math.max(filters.limit ?? 100, 1), 5000);
  const offset = Math.max(filters.offset ?? 0, 0);
  const snippetSelect = filtered.ftsActive
    ? ", snippet(captures_fts, 1, '<mark>', '</mark>', '…', 24) AS snippet"
    : '';
  const rows = db.prepare(
    `SELECT c.*${snippetSelect} FROM captures c ${filtered.joins.join(' ')} ${order.joins.join(' ')}
     WHERE ${where} ORDER BY ${order.sql} LIMIT ? OFFSET ?`,
  ).all(...filtered.joinParams, ...order.params, ...filtered.whereParams, limit, offset) as CaptureRow[];
  const snippets = new Map<string, string>();
  if (filtered.ftsActive) {
    for (const row of rows) if (row.snippet) snippets.set(row.id, row.snippet);
  }
  return { captures: hydrateCaptures(db, rows, snippets), total: Number(countRow.count) };
}

export function getReminder(db: Database.Database, captureId: string): Reminder | undefined {
  return remindersForCaptures(db, [captureId]).get(captureId);
}

export interface UpsertReminderInput {
  dueAt: number;
  recurrence?: string | null;
  state?: ReminderState;
  snoozeCount?: number;
  lastNotifiedAt?: number | null;
  keepRecurrence?: boolean;
}

export function upsertReminder(db: Database.Database, captureId: string, input: UpsertReminderInput): void {
  const existing = getReminder(db, captureId);
  db.prepare(
    `INSERT INTO reminders (capture_id, due_at, recurrence, state, snooze_count, last_notified_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(capture_id) DO UPDATE SET due_at = excluded.due_at, recurrence = excluded.recurrence,
       state = excluded.state, snooze_count = excluded.snooze_count, last_notified_at = excluded.last_notified_at`,
  ).run(captureId, input.dueAt, input.recurrence === undefined ? (input.keepRecurrence ? existing?.recurrence ?? null : null) : input.recurrence,
    input.state ?? 'pending', input.snoozeCount ?? 0, input.lastNotifiedAt ?? null);
}

export function listDueReminders(db: Database.Database, now: number): Reminder[] {
  const rows = db.prepare(`SELECT * FROM reminders WHERE state = 'pending' AND due_at <= ? ORDER BY due_at ASC`).all(now) as Array<{
    capture_id: string; due_at: number; snooze_count: number; recurrence: string | null; state: ReminderState; last_notified_at: number | null;
  }>;
  return rows.map((row) => ({
    captureId: row.capture_id, dueAt: row.due_at, snoozeCount: row.snooze_count, recurrence: row.recurrence,
    state: row.state, lastNotifiedAt: row.last_notified_at,
  }));
}

export function getSettings(db: Database.Database): Record<string, string> {
  const rows = db.prepare('SELECT key, value FROM app_settings').all() as Array<{ key: string; value: string }>;
  return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}

export function getSetting(db: Database.Database, key: string, fallback: string): string {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? fallback;
}

export function setSetting(db: Database.Database, key: string, value: string): void {
  db.prepare('INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .run(key, value, Date.now());
}

export function countActiveCommitments(db: Database.Database): number {
  return (db.prepare(
    `SELECT COUNT(*) AS count FROM captures WHERE kind = 'commitment' AND status = 'active' AND deleted_at IS NULL`,
  ).get() as { count: number }).count;
}

export function getCommitments(db: Database.Database, now = Date.now()): Commitments {
  const rows = db.prepare(
    `SELECT c.* FROM captures c LEFT JOIN reminders r ON r.capture_id = c.id
     WHERE c.kind = 'commitment' AND c.status = 'active' AND c.deleted_at IS NULL
     ORDER BY (r.due_at IS NULL), r.due_at ASC, c.created_at DESC`,
  ).all() as CaptureRow[];
  const active = hydrateCaptures(db, rows);
  const overdueCount = (db.prepare(
    `SELECT COUNT(*) AS count FROM reminders r JOIN captures c ON c.id = r.capture_id
     WHERE c.kind = 'commitment' AND c.status = 'active' AND c.deleted_at IS NULL
       AND r.state IN ('pending','notified') AND r.due_at < ?`,
  ).get(now) as { count: number }).count;
  return {
    active,
    floor: active.filter((capture) => capture.tier === 'floor'),
    bet: active.filter((capture) => capture.tier === 'bet'),
    overdueCount,
    cap: Number(getSetting(db, 'active_commitment_cap', '5')) || 5,
    floorMaxSnoozes: Number(getSetting(db, 'floor_max_snoozes', '2')),
  };
}
