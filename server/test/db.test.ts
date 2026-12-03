import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.BOT_TOKEN = '123456:TEST';
process.env.OWNER_TELEGRAM_ID = '777777';
process.env.DB_PATH = ':memory:';
process.env.OWNER_TIMEZONE = 'Asia/Tehran';

const Database = (await import('better-sqlite3')).default;
const { createDatabase, runMigrations } = await import('../src/db/client.js');
const {
  getCommitments, getReminder, getSetting, getSettings, listCaptures, listTags, listTemplates,
  normalizeSearchText, parseSearchQuery, setCaptureTags, setSetting, syncCaptureFts, upsertReminder,
} = await import('../src/db/queries.js');

type Db = ReturnType<typeof createDatabase>;

function insertCapture(db: Db, id: string, content: string, createdAt = Date.now(), kind = 'log'): void {
  db.prepare('INSERT INTO captures (id, content, kind, tier, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, content, kind, kind === 'commitment' ? 'floor' : null, 'active', createdAt, createdAt);
  setCaptureTags(db, id, []);
  syncCaptureFts(db, id);
}

function tablesOf(db: Db): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name);
}

test('fresh v3 schema has two kinds, three tiers of state and no legacy tables', () => {
  const db = createDatabase(':memory:');
  const columns = (db.prepare('PRAGMA table_info(captures)').all() as Array<{ name: string }>).map((row) => row.name);
  for (const column of ['kind', 'tier', 'status', 'deleted_at']) assert.ok(columns.includes(column), column);
  for (const forbidden of ['bucket', 'triaged', 'expires_at', 'expire_action', 'capture_mode', 'meta']) {
    assert.equal(columns.includes(forbidden), false, forbidden);
  }

  const tables = tablesOf(db);
  for (const removed of ['custom_fields', 'capture_fields', 'rules', 'capture_edges', 'saved_views',
    'decision_heads', 'capture_decisions', 'jev_usage']) {
    assert.equal(tables.includes(removed), false, removed);
  }

  assert.deepEqual(listTemplates(db).map((template) => template.slug), ['patch', 'pack', 'draft', 'compact']);
  assert.equal(listTemplates(db).filter((template) => template.isDefault).length, 1);
  assert.equal(listTemplates(db).find((template) => template.isDefault)?.slug, 'patch');
  for (const template of listTemplates(db)) {
    assert.equal('includeNeighbors' in template, false);
    assert.equal('excludeNoise' in template, false);
  }

  assert.deepEqual(Object.keys(getSettings(db)).sort(), [
    'active_commitment_cap', 'digest_enabled', 'digest_time', 'floor_max_snoozes', 'last_digest_date',
    'obsidian_folder', 'obsidian_vault', 'owner_timezone', 'trash_retention_days',
  ]);
  assert.equal(getSetting(db, 'active_commitment_cap', ''), '5');
  assert.equal(getSetting(db, 'floor_max_snoozes', ''), '2');
  assert.equal(getSetting(db, 'owner_timezone', ''), 'Asia/Tehran');
  db.close();
});

test('v2 database upgrades in place: reminder bucket and pending reminders become commitments, buckets become tags', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blinko-v2-'));
  const path = join(dir, 'app.db');
  const legacy = new Database(path);
  legacy.exec(`
    CREATE TABLE captures (id TEXT PRIMARY KEY, content TEXT NOT NULL, bucket TEXT NOT NULL DEFAULT 'idea',
      status TEXT NOT NULL DEFAULT 'active', is_pinned INTEGER DEFAULT 0, capture_mode TEXT DEFAULT 'auto',
      triaged INTEGER DEFAULT 0, source_url TEXT, url_title TEXT, url_excerpt TEXT, meta TEXT DEFAULT '{}',
      expires_at INTEGER, expire_action TEXT DEFAULT 'archive', deleted_at INTEGER, created_at INTEGER, updated_at INTEGER);
    CREATE TABLE tags (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL);
    CREATE TABLE capture_tags (capture_id TEXT, tag_id INTEGER, PRIMARY KEY (capture_id, tag_id));
    CREATE TABLE capture_edges (source_id TEXT, target_id TEXT, relation TEXT, note TEXT, created_at INTEGER, PRIMARY KEY (source_id, target_id, relation));
    CREATE TABLE reminders (capture_id TEXT PRIMARY KEY, due_at INTEGER, snooze_count INTEGER DEFAULT 0,
      recurrence TEXT, state TEXT DEFAULT 'pending', last_notified_at INTEGER);
    CREATE TABLE custom_fields (id TEXT PRIMARY KEY, name TEXT UNIQUE, alias TEXT, field_type TEXT, config_json TEXT,
      show_in_stream INTEGER DEFAULT 1, sort_order INTEGER DEFAULT 0, created_at INTEGER);
    CREATE TABLE capture_fields (capture_id TEXT, field_id TEXT, value_text TEXT, value_num REAL, source TEXT,
      locked INTEGER DEFAULT 0, updated_at INTEGER, PRIMARY KEY (capture_id, field_id));
    CREATE TABLE rules (id TEXT PRIMARY KEY, name TEXT, conditions_json TEXT, actions_json TEXT, priority INTEGER,
      enabled INTEGER DEFAULT 1, stop_on_match INTEGER DEFAULT 0, hit_count INTEGER DEFAULT 0, created_at INTEGER, updated_at INTEGER);
    CREATE TABLE saved_views (id TEXT PRIMARY KEY, name TEXT, query TEXT, sort TEXT DEFAULT 'recent', sort_order INTEGER DEFAULT 0, created_at INTEGER);
    CREATE TABLE decision_heads (id TEXT PRIMARY KEY, name TEXT UNIQUE, primitive TEXT, instructions TEXT, config_json TEXT,
      entropy_threshold REAL DEFAULT 0.55, active INTEGER DEFAULT 1, is_system INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0, created_at INTEGER);
    CREATE TABLE capture_decisions (capture_id TEXT, head_id TEXT, value_text TEXT, value_num REAL, probs_json TEXT,
      confidence REAL, entropy REAL, source TEXT, model_version TEXT, latency_ms INTEGER, updated_at INTEGER, PRIMARY KEY (capture_id, head_id));
    CREATE TABLE jev_usage (id INTEGER PRIMARY KEY AUTOINCREMENT, trigger_reason TEXT, model_version TEXT, heads_json TEXT,
      input_tokens INTEGER, output_tokens INTEGER, cost_usd REAL, latency_ms INTEGER, created_at INTEGER);
    CREATE TABLE extractor_templates (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL,
      description TEXT DEFAULT '', output_mode TEXT DEFAULT 'clipboard', preamble TEXT DEFAULT '',
      item_template TEXT DEFAULT '{{content}}', footer TEXT DEFAULT '', include_neighbors INTEGER DEFAULT 0,
      exclude_noise INTEGER DEFAULT 0, is_default INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0,
      created_at INTEGER, updated_at INTEGER);
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER);
    CREATE TABLE auth_tokens (token_hash TEXT PRIMARY KEY, short_code_hash TEXT, kind TEXT, expires_at INTEGER, used INTEGER DEFAULT 0, created_at INTEGER);
  `);
  const insert = legacy.prepare(`INSERT INTO captures
    (id, content, bucket, status, is_pinned, triaged, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  insert.run('legacy-reminder', 'pay the rent', 'reminder', 'active', 0, 0, 1000, 2000);
  insert.run('legacy-pending', 'silent promise', 'idea', 'active', 0, 0, 1000, 2000);
  insert.run('legacy-memory', 'remember this fact', 'memory', 'active', 0, 1, 1000, 2000);
  insert.run('legacy-resolved', 'old task', 'idea', 'resolved', 0, 1, 1000, 2000);
  insert.run('legacy-plain', 'a plain note', 'idea', 'active', 0, 0, 1000, 2000);
  legacy.prepare('INSERT INTO tags (id, name) VALUES (?, ?)').run(1, 'legacy');
  legacy.prepare('INSERT INTO capture_tags VALUES (?, ?)').run('legacy-plain', 1);
  legacy.prepare('INSERT INTO reminders VALUES (?, ?, ?, ?, ?, ?)').run('legacy-pending', 9999999999999, 0, null, 'pending', null);
  legacy.prepare('INSERT INTO extractor_templates (id, name, slug, item_template, include_neighbors, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run('tpl-custom', 'My pack', 'my-pack', '[{{id}}] {{content}}', 1, 1000, 1000);
  legacy.prepare('INSERT INTO saved_views (id, name, query, created_at) VALUES (?,?,?,?)').run('v1', 'Old view', 'b:idea', 1000);
  legacy.prepare('INSERT INTO auth_tokens (token_hash, kind, expires_at, created_at) VALUES (?,?,?,?)').run('hash', 'session', 9999999999999, 1000);
  legacy.close();

  const db = createDatabase(path);
  const row = (id: string) => db.prepare('SELECT kind, tier, status FROM captures WHERE id = ?').get(id) as
    { kind: string; tier: string | null; status: string };
  assert.deepEqual(row('legacy-reminder'), { kind: 'commitment', tier: 'floor', status: 'active' });
  assert.deepEqual(row('legacy-pending'), { kind: 'commitment', tier: 'floor', status: 'active' });
  assert.deepEqual(row('legacy-memory'), { kind: 'log', tier: null, status: 'active' });
  assert.deepEqual(row('legacy-resolved'), { kind: 'log', tier: null, status: 'done' });
  assert.deepEqual(row('legacy-plain'), { kind: 'log', tier: null, status: 'active' });

  assert.deepEqual((db.prepare('SELECT name FROM tags ORDER BY name').all() as Array<{ name: string }>).map((tag) => tag.name), ['legacy', 'memory']);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM capture_tags').get() as { n: number }).n, 2);
  assert.equal(getReminder(db, 'legacy-pending')?.dueAt, 9999999999999);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM auth_tokens').get() as { n: number }).n, 1);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM extractor_templates WHERE id = ?').get('tpl-custom') as { n: number }).n, 1);
  assert.equal(listTemplates(db).find((template) => template.slug === 'my-pack')?.itemTemplate, '[{{id}}] {{content}}');
  assert.equal((db.prepare('PRAGMA table_info(extractor_templates)').all() as Array<{ name: string }>)
    .some((column) => column.name === 'include_neighbors'), false);

  const tables = tablesOf(db);
  for (const removed of ['custom_fields', 'capture_fields', 'rules', 'capture_edges', 'saved_views',
    'decision_heads', 'capture_decisions', 'jev_usage']) {
    assert.equal(tables.includes(removed), false, removed);
  }

  // Migrated rows are searchable right away and the commitment count is correct.
  assert.deepEqual(listCaptures(db, { q: 'remember' }).captures.map((capture) => capture.id), ['legacy-memory']);
  assert.equal(getCommitments(db).active.length, 2);
  db.close();

  // Running the same upgrade twice must be a no-op.
  const again = createDatabase(path);
  assert.equal(runMigrations(again), false);
  assert.equal((again.prepare('SELECT COUNT(*) AS n FROM captures').get() as { n: number }).n, 5);
  assert.equal(listTemplates(again).length, 5);
  again.close();
  rmSync(dir, { recursive: true, force: true });
});

test('Persian/Arabic normalization and bm25 relevance with snippet highlighting', () => {
  const db = createDatabase(':memory:');
  assert.equal(normalizeSearchText('مدرسة'), normalizeSearchText('مدرسه'));
  assert.equal(normalizeSearchText('مدی\u200cتیشن'), normalizeSearchText('مدیتیشن'));
  assert.equal(normalizeSearchText('کد ۴۲'), normalizeSearchText('کد 42'));

  const now = Date.now();
  insertCapture(db, 'persian', 'مدیتیشن و تفکر #انرژی', now);
  insertCapture(db, 'arabic-variant', 'مدیتیشن و تفکر #انرژی', now - 1000);
  setCaptureTags(db, 'persian', ['انرژی']);
  setCaptureTags(db, 'arabic-variant', ['انرژی']);
  syncCaptureFts(db, 'persian');
  syncCaptureFts(db, 'arabic-variant');
  insertCapture(db, 'spam', 'needle', now - 2000);
  insertCapture(db, 'relevant', 'needle needle needle needle', now - 3000);

  const persianHits = db.prepare('SELECT capture_id FROM captures_fts WHERE captures_fts MATCH ?').all('"مدیتیشن"*') as Array<{ capture_id: string }>;
  assert.deepEqual(persianHits.map((hit) => hit.capture_id).sort(), ['arabic-variant', 'persian']);

  const ranked = listCaptures(db, { q: 'needle', status: 'all' });
  assert.equal(ranked.captures[0]?.id, 'relevant');
  assert.ok(ranked.captures[0]?.snippet?.includes('<mark>needle</mark>'));
  assert.deepEqual(listTags(db).map((tag) => tag.name).sort(), ['انرژی']);
  db.close();
});

test('v3 query DSL: kind, tier, status, tags, flags, url/due and age filters', () => {
  const parsed = parseSearchQuery('k:commitment -kind:log t:floor -tier:bet status:active -status:dropped #work -#noise is:pinned has:url has:due due:overdue age>14d sort:recent');
  assert.deepEqual(parsed.kinds.include, ['commitment']);
  assert.deepEqual(parsed.kinds.exclude, ['log']);
  assert.deepEqual(parsed.tiers.include, ['floor']);
  assert.deepEqual(parsed.tiers.exclude, ['bet']);
  assert.deepEqual(parsed.statuses.include, ['active']);
  assert.deepEqual(parsed.statuses.exclude, ['dropped']);
  assert.deepEqual(parsed.tags.include, ['work']);
  assert.deepEqual(parsed.tags.exclude, ['noise']);
  assert.equal(parsed.pinned, true);
  assert.deepEqual(parsed.has.include, ['url', 'due']);
  assert.deepEqual(parsed.due, ['overdue']);
  assert.deepEqual(parsed.age, [{ op: '>', ms: 14 * 86_400_000 }]);
  assert.equal(parsed.sort, 'recent');
  assert.equal(parsed.ftsQuery, null, 'only special tokens must not produce an FTS query');

  const db = createDatabase(':memory:');
  const now = Date.now();
  insertCapture(db, 'log-url', 'article https://example.com/post', now, 'log');
  db.prepare("UPDATE captures SET source_url = 'https://example.com/post' WHERE id = 'log-url'").run();
  syncCaptureFts(db, 'log-url');
  insertCapture(db, 'floor-due', 'ship the report', now - 20 * 86_400_000, 'commitment');
  setCaptureTags(db, 'floor-due', ['work']);
  upsertReminder(db, 'floor-due', { dueAt: now - 3_600_000, state: 'pending' });
  insertCapture(db, 'bet-future', 'optional side project', now - 1000, 'commitment');
  db.prepare("UPDATE captures SET tier = 'bet' WHERE id = 'bet-future'").run();
  upsertReminder(db, 'bet-future', { dueAt: now + 86_400_000, state: 'pending' });
  db.prepare('UPDATE captures SET is_pinned = 1 WHERE id = ?').run('bet-future');
  insertCapture(db, 'done-log', 'finished thing', now - 2000, 'log');
  db.prepare("UPDATE captures SET status = 'done' WHERE id = 'done-log'").run();

  assert.deepEqual(listCaptures(db, { q: 'k:commitment' }).captures.map((capture) => capture.id).sort(), ['bet-future', 'floor-due']);
  assert.deepEqual(listCaptures(db, { q: 't:bet' }).captures.map((capture) => capture.id), ['bet-future']);
  assert.deepEqual(listCaptures(db, { q: '-#work' }).captures.map((capture) => capture.id).sort(), ['bet-future', 'done-log', 'log-url']);
  assert.deepEqual(listCaptures(db, { q: '#work' }).captures.map((capture) => capture.id), ['floor-due']);
  assert.deepEqual(listCaptures(db, { q: 'is:pinned' }).captures.map((capture) => capture.id), ['bet-future']);
  assert.deepEqual(listCaptures(db, { q: 'has:url' }).captures.map((capture) => capture.id), ['log-url']);
  assert.deepEqual(listCaptures(db, { q: 'has:due' }).captures.map((capture) => capture.id).sort(), ['bet-future', 'floor-due']);
  assert.deepEqual(listCaptures(db, { q: 'due:overdue' }).captures.map((capture) => capture.id), ['floor-due']);
  assert.deepEqual(listCaptures(db, { q: 'status:done' }).captures.map((capture) => capture.id), ['done-log']);
  assert.deepEqual(listCaptures(db, { q: 'age>14d' }).captures.map((capture) => capture.id), ['floor-due']);
  assert.deepEqual(listCaptures(db, { q: 'age<1d' }).captures.map((capture) => capture.id).sort(), ['bet-future', 'done-log', 'log-url']);
  assert.deepEqual(listCaptures(db, { q: 'sort:due' }).captures.map((capture) => capture.id)[0], 'floor-due');
  assert.deepEqual(listCaptures(db, { kind: 'commitment', tier: 'bet' }).captures.map((capture) => capture.id), ['bet-future']);
  db.close();
});

test('reminders keep recurrence, settings are writable and commitments report cap + overdue', () => {
  const db = createDatabase(':memory:');
  insertCapture(db, 'r', 'recurring reminder');
  upsertReminder(db, 'r', { dueAt: Date.now() + 60_000, recurrence: 'daily@08:00' });
  assert.equal(getReminder(db, 'r')?.recurrence, 'daily@08:00');
  upsertReminder(db, 'r', { dueAt: Date.now() + 120_000, state: 'pending', keepRecurrence: true });
  assert.equal(getReminder(db, 'r')?.recurrence, 'daily@08:00');

  setSetting(db, 'active_commitment_cap', '3');
  setSetting(db, 'floor_max_snoozes', '1');
  assert.equal(getSetting(db, 'active_commitment_cap', ''), '3');

  insertCapture(db, 'c1', 'overdue promise', Date.now() - 10_000, 'commitment');
  upsertReminder(db, 'c1', { dueAt: Date.now() - 5000, state: 'pending' });
  insertCapture(db, 'c2', 'bet promise', Date.now(), 'commitment');
  db.prepare("UPDATE captures SET tier = 'bet' WHERE id = 'c2'").run();
  const commitments = getCommitments(db);
  assert.equal(commitments.active.length, 2);
  assert.equal(commitments.floor.length, 1);
  assert.equal(commitments.bet.length, 1);
  assert.equal(commitments.overdueCount, 1);
  assert.equal(commitments.cap, 3);
  assert.equal(commitments.floorMaxSnoozes, 1);
  db.close();
});

test('legacy recurrence strings are canonicalised on the next startup', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blinko-rec-'));
  const path = join(dir, 'app.db');
  try {
    const first = createDatabase(path);
    insertCapture(first, 'rec1', 'reserve food', Date.now(), 'commitment');
    upsertReminder(first, 'rec1', { dueAt: Date.now() + 60_000, recurrence: 'weekly:tue@08:00pm' });
    insertCapture(first, 'rec2', 'unparseable', Date.now(), 'commitment');
    upsertReminder(first, 'rec2', { dueAt: Date.now() + 60_000, recurrence: 'whenever I feel like it' });
    insertCapture(first, 'rec3', 'already canonical', Date.now(), 'commitment');
    upsertReminder(first, 'rec3', { dueAt: Date.now() + 60_000, recurrence: 'every:6h' });
    first.close();

    const second = createDatabase(path);
    assert.equal(getReminder(second, 'rec1')?.recurrence, 'weekly:tue@20:00');
    assert.equal(getReminder(second, 'rec2')?.recurrence, null, 'garbage becomes a one-shot, not a daily nag');
    assert.equal(getReminder(second, 'rec3')?.recurrence, 'every:6h');
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
