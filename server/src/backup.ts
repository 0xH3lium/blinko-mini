import type Database from 'better-sqlite3';
import { z } from 'zod';
import {
  getSettings, listCaptures, listTemplates, setCaptureTags, syncCaptureFts, upsertReminder,
  type Capture, type CaptureKind, type CaptureTier,
} from './db/queries.js';

const LEGACY_BUCKET_TAGS = new Set(['memory', 'question', 'reference']);

function camelize(row: unknown): Record<string, unknown> {
  if (!row || typeof row !== 'object') return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    out[key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())] = value;
  }
  for (const key of ['isPinned', 'isDefault', 'deletedAt']) if (typeof out[key] === 'number') out[key] = out[key] === 1;
  return out;
}

/** v2 (bucket/status/resolved) and v3 rows both land in the v3 shape. */
function normalizeCaptureRow(row: unknown): Record<string, unknown> {
  const out = camelize(row);
  const legacyBucket = typeof out.bucket === 'string' ? out.bucket : undefined;

  if (out.kind === undefined) {
    out.kind = legacyBucket === 'reminder' ? 'commitment' : 'log';
  }
  const kind = out.kind === 'commitment' ? 'commitment' : 'log';
  out.kind = kind;
  out.tier = kind === 'log' ? null : (out.tier === 'bet' ? 'bet' : 'floor');

  if (out.status === 'resolved') out.status = 'done';
  if (typeof out.status !== 'string') out.status = 'active';

  if (legacyBucket && LEGACY_BUCKET_TAGS.has(legacyBucket)) {
    const tags = Array.isArray(out.tags) ? (out.tags as string[]) : [];
    out.tags = [...new Set([...tags, legacyBucket])];
  }
  if (!Array.isArray(out.tags)) out.tags = [];

  for (const dead of ['bucket', 'fields', 'meta', 'triaged', 'expiresAt', 'expireAction', 'captureMode', 'edgeCount', 'snippet', 'edges', 'links']) {
    delete out[dead];
  }
  return out;
}

const reminderSchema = z.object({
  dueAt: z.number(), state: z.enum(['pending', 'notified', 'done', 'killed']).optional(),
  snoozeCount: z.number().optional(), recurrence: z.string().nullable().optional(),
  lastNotifiedAt: z.number().nullable().optional(),
}).passthrough();

const captureSchema = z.object({
  id: z.string(), content: z.string(),
  kind: z.enum(['log', 'commitment']).default('log'),
  tier: z.enum(['floor', 'bet']).nullable().optional(),
  status: z.enum(['active', 'done', 'dropped', 'archived']).default('active'),
  isPinned: z.boolean().optional(),
  sourceUrl: z.string().nullable().optional(), urlTitle: z.string().nullable().optional(), urlExcerpt: z.string().nullable().optional(),
  deletedAt: z.number().nullable().optional(), createdAt: z.number(), updatedAt: z.number().optional(),
  tags: z.array(z.string()).default([]),
  reminder: reminderSchema.nullable().optional(),
}).passthrough();

const templateSchema = z.object({
  id: z.string(), name: z.string(), slug: z.string(), description: z.string().optional(),
  outputMode: z.enum(['clipboard', 'download_md', 'download_json', 'obsidian_uri']).optional(),
  preamble: z.string().optional(), itemTemplate: z.string().optional(), footer: z.string().optional(),
  isDefault: z.boolean().optional(), sortOrder: z.number().optional(),
  createdAt: z.number().optional(), updatedAt: z.number().optional(),
}).passthrough();

/** One versioned shape for both download and restore; old v2 backups are upgraded on the way in. */
export const backupSchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== 'object') return value;
    const raw = value as Record<string, unknown>;
    return {
      ...raw,
      version: 3,
      captures: Array.isArray(raw.captures) ? raw.captures.map(normalizeCaptureRow) : [],
      extractors: Array.isArray(raw.extractors) ? raw.extractors.map(camelize) : [],
      settings: raw.settings && typeof raw.settings === 'object' ? raw.settings : {},
    };
  },
  z.object({
    version: z.literal(3).default(3),
    exportedAt: z.string().optional(),
    captures: z.array(captureSchema).default([]),
    extractors: z.array(templateSchema).default([]),
    settings: z.record(z.string()).default({}),
  }),
);

export type Backup = z.infer<typeof backupSchema>;

export function exportBackup(db: Database.Database, includeTrash = false): Backup {
  const captures: Capture[] = [];
  for (let offset = 0; ; offset += 5000) {
    const page = listCaptures(db, { status: 'all', includeTrash, limit: 5000, offset });
    captures.push(...page.captures);
    if (page.captures.length < 5000) break;
  }
  return backupSchema.parse({
    version: 3, exportedAt: new Date().toISOString(), captures,
    extractors: listTemplates(db), settings: getSettings(db),
  } as unknown) as Backup;
}

export function restoreBackup(db: Database.Database, backup: Backup): number {
  const now = Date.now();
  db.transaction(() => {
    const upsertTemplate = db.prepare(
      `INSERT INTO extractor_templates
         (id, name, slug, description, output_mode, preamble, item_template, footer, is_default, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, slug = excluded.slug, description = excluded.description,
         output_mode = excluded.output_mode, preamble = excluded.preamble, item_template = excluded.item_template,
         footer = excluded.footer, is_default = excluded.is_default, sort_order = excluded.sort_order`,
    );
    for (const template of backup.extractors) {
      upsertTemplate.run(template.id, template.name, template.slug, template.description ?? '', template.outputMode ?? 'clipboard',
        template.preamble ?? '', template.itemTemplate ?? '{{content}}', template.footer ?? '',
        template.isDefault ? 1 : 0, template.sortOrder ?? 0, template.createdAt ?? now, template.updatedAt ?? now);
    }

    const upsertCapture = db.prepare(
      `INSERT INTO captures (id, content, kind, tier, status, is_pinned, source_url, url_title, url_excerpt, deleted_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET content = excluded.content, kind = excluded.kind, tier = excluded.tier,
         status = excluded.status, is_pinned = excluded.is_pinned, source_url = excluded.source_url,
         url_title = excluded.url_title, url_excerpt = excluded.url_excerpt, deleted_at = excluded.deleted_at,
         created_at = excluded.created_at, updated_at = excluded.updated_at`,
    );
    for (const item of backup.captures) {
      const kind = item.kind as CaptureKind;
      const tier: CaptureTier | null = kind === 'log' ? null : (item.tier === 'bet' ? 'bet' : 'floor');
      upsertCapture.run(item.id, item.content, kind, tier, item.status, item.isPinned ? 1 : 0,
        item.sourceUrl ?? null, item.urlTitle ?? null, item.urlExcerpt ?? null, item.deletedAt ?? null,
        item.createdAt, item.updatedAt ?? item.createdAt);
      setCaptureTags(db, item.id, item.tags);
      if (item.reminder === null) db.prepare('DELETE FROM reminders WHERE capture_id = ?').run(item.id);
      else if (item.reminder) upsertReminder(db, item.id, {
        dueAt: item.reminder.dueAt, state: item.reminder.state ?? 'pending', snoozeCount: item.reminder.snoozeCount ?? 0,
        recurrence: item.reminder.recurrence ?? null, lastNotifiedAt: item.reminder.lastNotifiedAt ?? null,
      });
      syncCaptureFts(db, item.id);
    }

    for (const [key, value] of Object.entries(backup.settings)) {
      db.prepare('INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(key, value, now);
    }
  })();
  return backup.captures.length;
}
