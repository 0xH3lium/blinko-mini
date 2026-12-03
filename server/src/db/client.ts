import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { config } from '../config.js';
import { nextDueAt } from '../engine/deterministic.js';
import { normalizeRecurrence } from '../engine/recurrence.js';
import { getSetting, rebuildFts } from './queries.js';

const here = dirname(fileURLToPath(import.meta.url));
const schemaPath = resolve(here, 'schema.sql');

const CAPTURES_V3_DDL = `CREATE TABLE captures_v3 (
  id TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'log' CHECK (kind IN ('log', 'commitment')),
  tier TEXT CHECK (tier IS NULL OR tier IN ('floor', 'bet')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'done', 'dropped', 'archived')),
  is_pinned INTEGER NOT NULL DEFAULT 0 CHECK (is_pinned IN (0, 1)),
  source_url TEXT,
  url_title TEXT,
  url_excerpt TEXT,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
)`;

const TEMPLATES_V3_DDL = `CREATE TABLE extractor_templates_v3 (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  output_mode TEXT NOT NULL DEFAULT 'clipboard' CHECK (output_mode IN ('clipboard', 'download_md', 'download_json', 'obsidian_uri')),
  preamble TEXT NOT NULL,
  item_template TEXT NOT NULL,
  footer TEXT NOT NULL DEFAULT '',
  is_default INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
)`;

const DEAD_TABLES = [
  'custom_fields', 'capture_fields', 'rules', 'capture_edges', 'saved_views',
  'decision_heads', 'capture_decisions', 'jev_usage',
] as const;

const PATCH_FORMAT = `Return ONLY a JSON object (a \`\`\`json fence is fine) with this exact shape:
{"updates":[{"id":"<capture id>","content?":"markdown","kind?":"log|commitment","tier?":"floor|bet|null","status?":"active|done|dropped|archived","isPinned?":true,"addTags?":["tag"],"removeTags?":["tag"],"reminderDueIso?":"2026-01-01T09:00:00Z","recurrence?":"daily@08:00"}],
 "merges?":[{"survivorId":"<id>","absorbIds":["<id>"],"mergedContent?":"markdown"}],
 "newCaptures?":[{"content":"atomic note","kind?":"log|commitment","tier?":"floor|bet","tags":["tag"],"reminderDueIso?":"2026-01-01T09:00:00Z","recurrence?":"daily@08:00"}]}`;

const DEFAULT_TEMPLATES = [
  {
    id: 'tpl-patch', name: 'AI Structuring & Patch (Round-Trip JSON)', slug: 'patch', sortOrder: 1, isDefault: 1, outputMode: 'clipboard',
    description: 'Emit a strict v3 patch the Blinko Patch Importer can apply verbatim.',
    preamble: `You are a capture structuring engine for a two-kind system: "log" (a note, no obligation) and "commitment" (a promise with a due date). Commitments carry a tier: "floor" (high-downside obligation that must not be snoozed away) or "bet" (optional high-upside). Today: {{date}}. Items: {{count}}. Query: {{query}}.
Active commitments right now: {{active_commitments}}. The hard active-commitment cap is enforced by the app — never propose a patch that leaves more active commitments than the cap; close (status done/dropped) as many as you open.
Existing top tags: {{top_tags}}. Prefer those tags. Never invent capture ids.
${PATCH_FORMAT}`,
    item_template: `### {{id}}
kind: {{kind}} · tier: {{tier}} · status: {{status}} · due: {{dueAtIso}}
tags: {{tags}}
{{content}}
URL: {{sourceUrl}} — {{urlTitle}}
Excerpt: {{urlExcerpt}}`,
    footer: '\nApply only high-confidence changes. Leave uncertain fields unset. Omit ids you do not change.',
  },
  {
    id: 'tpl-pack', name: 'Problem / Study Pack', slug: 'pack', sortOrder: 2, isDefault: 0, outputMode: 'download_md',
    description: 'Clean structured dossier from selected logs and URL excerpts for external synthesis.',
    preamble: `# Problem / Study Pack\n\nGenerated {{date}} · {{count}} captures · query: {{query}}\n\nActive commitments: {{active_commitments}}`,
    item_template: `## {{createdAtIso}} · {{kind}}{{tier}} · {{tags}}\n\n{{content}}\n\n{{urlTitle}} {{sourceUrl}}\n{{urlExcerpt}}`,
    footer: '\n## Synthesis\nGroup the material into: the core problem, what is known, what is unknown, and the next concrete test.',
  },
  {
    id: 'tpl-draft', name: 'Concise Message / Action Draft', slug: 'draft', sortOrder: 3, isDefault: 0, outputMode: 'clipboard',
    description: 'Turn dumped notes into short, direct messages or concrete two-minute next steps.',
    preamble: `Turn the following {{count}} notes into either (a) a short, direct message I can send, or (b) a concrete two-minute next step. No preamble, no filler. Today: {{date}}.`,
    item_template: `[{{id}}|{{kind}}{{tier}}] {{content}}`,
    footer: '\nOutput: one message draft per thread, then a numbered list of next steps that each take under two minutes.',
  },
  {
    id: 'tpl-compact', name: 'Raw Ultra-Compact Context', slug: 'compact', sortOrder: 4, isDefault: 0, outputMode: 'clipboard',
    description: 'Minimum token density: [id|kind tier|tags] content.',
    preamble: '',
    item_template: '[{{id}}|{{kind}}{{tier}}|{{tags}}] {{content}}',
    footer: '',
  },
] as const;

const DEFAULT_SETTINGS: Record<string, string> = {
  owner_timezone: config.OWNER_TIMEZONE,
  active_commitment_cap: '5',
  floor_max_snoozes: '2',
  trash_retention_days: '30',
  digest_enabled: 'false',
  digest_time: '07:55',
  last_digest_date: '',
  obsidian_vault: '',
  obsidian_folder: 'Inbox/Blinko',
};

function tableExists(db: Database.Database, table: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
}

function columnsOf(db: Database.Database, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name);
}

/** Rebuild the v2 `captures` table into the v3 two-kind shape without losing data. */
function migrateCaptures(db: Database.Database): void {
  const hasReminders = tableExists(db, 'reminders');
  const reminderIds = new Set<string>(
    hasReminders
      ? (db.prepare(`SELECT capture_id FROM reminders WHERE state IN ('pending','notified')`).all() as Array<{ capture_id: string }>).map((row) => row.capture_id)
      : [],
  );
  const canTag = tableExists(db, 'tags') && tableExists(db, 'capture_tags');

  const rows = db.prepare('SELECT * FROM captures').all() as Array<Record<string, unknown>>;
  db.exec(CAPTURES_V3_DDL);

  const insert = db.prepare(
    `INSERT INTO captures_v3 (id, content, kind, tier, status, is_pinned, source_url, url_title, url_excerpt, deleted_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const findTag = db.prepare('SELECT id FROM tags WHERE name = ?');
  const insertTag = db.prepare('INSERT OR IGNORE INTO tags (name) VALUES (?)');
  const linkTag = db.prepare('INSERT OR IGNORE INTO capture_tags (capture_id, tag_id) VALUES (?, ?)');

  for (const row of rows) {
    const id = String(row.id);
    const legacyBucket = typeof row.bucket === 'string' ? row.bucket : 'idea';
    const isCommitment = legacyBucket === 'reminder' || reminderIds.has(id);
    const rawStatus = typeof row.status === 'string' ? row.status : 'active';
    const status = rawStatus === 'resolved' ? 'done'
      : rawStatus === 'archived' ? 'archived'
        : rawStatus === 'done' || rawStatus === 'dropped' ? rawStatus
          : 'active';
    const createdAt = Number(row.created_at ?? Date.now());
    insert.run(
      id, String(row.content ?? ''), isCommitment ? 'commitment' : 'log', isCommitment ? 'floor' : null,
      status, Number(row.is_pinned ?? 0) === 1 ? 1 : 0,
      (row.source_url as string | null) ?? null, (row.url_title as string | null) ?? null, (row.url_excerpt as string | null) ?? null,
      row.deleted_at === null || row.deleted_at === undefined ? null : Number(row.deleted_at),
      createdAt, Number(row.updated_at ?? createdAt),
    );
    // Old non-generic buckets become tags so nothing is silently lost.
    if (canTag && (legacyBucket === 'memory' || legacyBucket === 'question' || legacyBucket === 'reference')) {
      insertTag.run(legacyBucket);
      const tag = findTag.get(legacyBucket) as { id: number } | undefined;
      if (tag) linkTag.run(id, tag.id);
    }
  }

  db.exec('DROP TABLE captures');
  db.exec('ALTER TABLE captures_v3 RENAME TO captures');
}

/** Rebuild extractor_templates without include_neighbors / exclude_noise, preserving user edits. */
function rebuildExtractorTemplates(db: Database.Database): void {
  const rows = db.prepare('SELECT * FROM extractor_templates').all() as Array<Record<string, unknown>>;
  db.exec(TEMPLATES_V3_DDL);
  const insert = db.prepare(
    `INSERT INTO extractor_templates_v3
       (id, name, slug, description, output_mode, preamble, item_template, footer, is_default, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const row of rows) {
    insert.run(
      String(row.id), String(row.name ?? row.slug ?? row.id), String(row.slug ?? row.id), String(row.description ?? ''),
      String(row.output_mode ?? 'clipboard'), String(row.preamble ?? ''), String(row.item_template ?? '{{content}}'),
      String(row.footer ?? ''), Number(row.is_default ?? 0) === 1 ? 1 : 0, Number(row.sort_order ?? 0),
      Number(row.created_at ?? Date.now()), Number(row.updated_at ?? Date.now()),
    );
  }
  db.exec('DROP TABLE extractor_templates');
  db.exec('ALTER TABLE extractor_templates_v3 RENAME TO extractor_templates');
}

/**
 * Idempotent in-place upgrade. v2 is detected by `captures.bucket` existing without `captures.kind`.
 * Safe to run on a fresh (empty) database and on an already-v3 database.
 */
export function runMigrations(db: Database.Database): boolean {
  const hasCaptures = tableExists(db, 'captures');
  const isV2 = hasCaptures && columnsOf(db, 'captures').includes('bucket') && !columnsOf(db, 'captures').includes('kind');
  const needsTemplateRebuild = tableExists(db, 'extractor_templates')
    && (columnsOf(db, 'extractor_templates').includes('include_neighbors') || columnsOf(db, 'extractor_templates').includes('exclude_noise'));
  const deadTables = DEAD_TABLES.filter((table) => tableExists(db, table));
  if (!isV2 && !needsTemplateRebuild && deadTables.length === 0) return false;

  // Must run outside the transaction: PRAGMA foreign_keys is a no-op inside one.
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      if (isV2) migrateCaptures(db);
      if (needsTemplateRebuild) rebuildExtractorTemplates(db);
      for (const table of deadTables) db.exec(`DROP TABLE IF EXISTS ${table}`);
      if (tableExists(db, 'captures') && tableExists(db, 'captures_fts')
        && tableExists(db, 'tags') && tableExists(db, 'capture_tags')) rebuildFts(db);
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }
  return true;
}

function seed(db: Database.Database): void {
  const now = Date.now();
  const insertTemplate = db.prepare(
    `INSERT OR IGNORE INTO extractor_templates
       (id, name, slug, description, output_mode, preamble, item_template, footer, is_default, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const template of DEFAULT_TEMPLATES) {
    insertTemplate.run(template.id, template.name, template.slug, template.description, template.outputMode,
      template.preamble, template.item_template, template.footer, template.isDefault, template.sortOrder, now, now);
  }

  const insertSetting = db.prepare('INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)');
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) insertSetting.run(key, value, now);
}

/**
 * Recurrence strings used to be free text. Rewrite whatever we can understand into the
 * canonical grammar so old rows (`weekly:tue@08:00pm`) stop mis-firing, and clear the ones
 * we cannot parse so they behave as one-shot reminders instead of nagging daily.
 */
function normalizeStoredRecurrences(db: Database.Database): number {
  const rows = db.prepare('SELECT capture_id, due_at, recurrence FROM reminders WHERE recurrence IS NOT NULL').all() as Array<{ capture_id: string; due_at: number; recurrence: string }>;
  if (rows.length === 0) return 0;
  const timeZone = getSetting(db, 'owner_timezone', config.OWNER_TIMEZONE);
  const update = db.prepare('UPDATE reminders SET recurrence = ?, due_at = ? WHERE capture_id = ?');
  const now = Date.now();
  let changed = 0;
  for (const row of rows) {
    const canonical = normalizeRecurrence(row.recurrence);
    if (canonical === row.recurrence) continue;
    // Realign the due date too: the old string produced wrong due dates (daily instead of weekly),
    // so keeping them would mean one more misplaced nag before the fix takes effect.
    const dueAt = canonical ? nextDueAt(canonical, Math.max(now, row.due_at), timeZone) ?? row.due_at : row.due_at;
    update.run(canonical, dueAt, row.capture_id);
    changed += 1;
  }
  return changed;
}

export function createDatabase(dbPath: string): Database.Database {
  if (dbPath !== ':memory:') mkdirSync(dirname(resolve(dbPath)), { recursive: true });

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('cache_size = -6000');
  db.pragma('mmap_size = 0');
  // Migrate first: the v3 index on `kind` cannot be created while a v2 `captures` table exists.
  const migrated = runMigrations(db);
  db.exec(readFileSync(schemaPath, 'utf8'));
  seed(db);
  normalizeStoredRecurrences(db);
  // A v2 database has no FTS table yet, so the upgrade could not index the migrated rows above.
  if (migrated) rebuildFts(db);
  return db;
}

let instance: Database.Database | undefined;

export function getDatabase(): Database.Database {
  if (!instance) instance = createDatabase(config.DB_PATH);
  return instance;
}

export function closeDatabase(): void {
  if (!instance) return;
  instance.close();
  instance = undefined;
}
