import { Hono, type Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import type Database from 'better-sqlite3';
import { config } from '../config.js';
import { getDatabase } from '../db/client.js';
import {
  CAPTURE_KINDS, CAPTURE_STATUSES, CAPTURE_TIERS,
  deleteTemplate, getCapture, getCommitments, getSettings, getTemplate, listTags, listTemplates,
  rebuildFts, setSetting, upsertTemplate,
  type CaptureFilters, type CaptureKind, type CaptureSort, type CaptureStatus, type CaptureTier,
} from '../db/queries.js';
import { getCapturesService, initCapturesService, ServiceError, type ReminderAction } from '../services/captures.service.js';
import { createCaptureManual, ingestBatch, ingestCaptureAuto, mergeCaptures } from '../engine/pipeline.js';
import { compileExtraction } from '../engine/extractor.js';
import { applyPatch, parsePatch, patchSchema, previewPatch } from '../engine/patcher.js';
import { emptyTrash } from '../engine/scheduler.js';
import { emit, subscribe } from '../services/events.service.js';
import { sessionAuth } from '../middleware/sessionAuth.js';
import { backupSchema, exportBackup, restoreBackup } from '../backup.js';

const db = (): Database.Database => getDatabase();
const captures = () => initCapturesService(db());

const kindSchema = z.enum(CAPTURE_KINDS as [CaptureKind, ...CaptureKind[]]);
const tierSchema = z.enum(CAPTURE_TIERS as [CaptureTier, ...CaptureTier[]]);
const statusSchema = z.enum(CAPTURE_STATUSES as [CaptureStatus, ...CaptureStatus[]]);

const createCaptureSchema = z.preprocess(
  (value) => (value && typeof value === 'object' && !('mode' in value) ? { ...value, mode: 'auto' } : value),
  z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('auto'), content: z.string().min(1), skipUrlFetch: z.boolean().optional() }).strict(),
    z.object({
      mode: z.literal('manual'), content: z.string().min(1),
      kind: kindSchema.default('log'), tier: tierSchema.nullable().optional(), status: statusSchema.default('active'),
      isPinned: z.boolean().default(false), tags: z.array(z.string()).default([]),
      sourceUrl: z.union([z.string().url(), z.null()]).optional(),
      urlTitle: z.string().nullable().optional(), urlExcerpt: z.string().nullable().optional(),
      createdAt: z.number().int().optional(),
      reminderDueAt: z.number().int().nullable().optional(),
      recurrence: z.string().nullable().optional(),
      fetchUrl: z.boolean().optional(),
    }).strict(),
  ]),
);

const updateCaptureSchema = z.object({
  content: z.string().min(1).optional(),
  kind: kindSchema.optional(),
  tier: tierSchema.nullable().optional(),
  status: statusSchema.optional(),
  isPinned: z.boolean().optional(),
  touch: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  sourceUrl: z.union([z.string().url(), z.null()]).optional(),
  urlTitle: z.string().nullable().optional(), urlExcerpt: z.string().nullable().optional(),
  createdAt: z.number().int().optional(),
  reminder: z.union([
    z.object({
      dueAt: z.number().int(), state: z.enum(['pending', 'notified', 'done', 'killed']).optional(),
      snoozeCount: z.number().int().min(0).optional(), recurrence: z.string().nullable().optional(),
    }).strict(),
    z.null(),
  ]).optional(),
}).strict();

const bulkSchema = z.object({
  ids: z.array(z.string()).min(1),
  action: z.discriminatedUnion('type', [
    z.object({ type: z.literal('kind'), value: kindSchema }),
    z.object({ type: z.literal('tier'), value: tierSchema }),
    z.object({ type: z.literal('status'), value: statusSchema }),
    z.object({ type: z.literal('isPinned'), value: z.boolean() }),
    z.object({ type: z.literal('addTags'), value: z.array(z.string()) }),
    z.object({ type: z.literal('removeTags'), value: z.array(z.string()) }),
    z.object({ type: z.literal('trash') }),
    z.object({ type: z.literal('restore') }),
  ]),
}).strict();

function fail(c: Context, message: string, status: 400 | 404 | 409 = 400): Response {
  return c.json({ error: message }, status);
}

async function readBody(c: Context): Promise<unknown> {
  const raw = await c.req.text();
  if (!raw.trim()) return {};
  try { return JSON.parse(raw) as unknown; } catch { throw new ServiceError('Request body must be valid JSON'); }
}

export const apiRoutes = new Hono();

apiRoutes.get('/health', (c) => c.json({
  ok: true,
  botMode: config.BOT_MODE,
  rssMb: Math.round(process.memoryUsage().rss / 1_048_576),
}));

apiRoutes.use('*', sessionAuth);

apiRoutes.get('/events', (c) => streamSSE(c, async (stream) => {
  let id = 0;
  const unsubscribe = subscribe((event) => {
    void stream.writeSSE({ event: event.type, data: JSON.stringify(event.data), id: String(++id) });
  });
  const heartbeat = setInterval(() => void stream.write(': heartbeat\n\n'), 25_000);
  stream.onAbort(() => { clearInterval(heartbeat); unsubscribe(); });
  await stream.writeSSE({ event: 'connected', data: JSON.stringify({ ok: true }) });
  await new Promise<void>(() => undefined);
}));

apiRoutes.get('/captures', (c) => {
  const query = z.object({
    q: z.string().optional(),
    kind: kindSchema.optional(), tier: tierSchema.optional(),
    status: z.union([statusSchema, z.literal('all')]).default('active'),
    tag: z.string().optional(),
    sort: z.enum(['recent', 'relevance', 'updated', 'due']).optional(),
    order: z.enum(['asc', 'desc']).optional(),
    limit: z.coerce.number().int().min(1).max(5000).default(100),
    offset: z.coerce.number().int().min(0).default(0),
  }).safeParse(c.req.query());
  if (!query.success) return fail(c, 'Invalid query parameters');
  const filters: CaptureFilters = {
    ...(query.data.q ? { q: query.data.q } : {}),
    ...(query.data.kind ? { kind: query.data.kind } : {}),
    ...(query.data.tier ? { tier: query.data.tier } : {}),
    status: query.data.status,
    ...(query.data.tag ? { tag: query.data.tag } : {}),
    ...(query.data.sort ? { sort: query.data.sort as CaptureSort } : {}),
    ...(query.data.order ? { order: query.data.order } : {}),
    limit: query.data.limit, offset: query.data.offset,
  };
  return c.json(captures().list(filters));
});

apiRoutes.post('/captures', async (c) => {
  const parsed = createCaptureSchema.safeParse(await readBody(c));
  if (!parsed.success) return fail(c, `Invalid capture: ${parsed.error.issues[0]?.message ?? 'bad request'}`);
  const body = parsed.data;
  const result = body.mode === 'manual'
    ? await createCaptureManual(db(), {
      content: body.content, kind: body.kind, tier: body.tier ?? null, status: body.status,
      isPinned: body.isPinned, tags: body.tags, sourceUrl: body.sourceUrl ?? null,
      urlTitle: body.urlTitle ?? null, urlExcerpt: body.urlExcerpt ?? null,
      createdAt: body.createdAt, reminderDueAt: body.reminderDueAt ?? null, recurrence: body.recurrence ?? null,
      fetchUrl: body.fetchUrl,
    })
    : await ingestCaptureAuto(db(), { content: body.content, skipUrlFetch: body.skipUrlFetch });
  return c.json(result, 201);
});

apiRoutes.post('/captures/batch', async (c) => {
  const parsed = z.object({
    text: z.string().min(1), delimiter: z.string().min(1).default('\n\n'), skipUrlFetch: z.boolean().default(true),
  }).strict().safeParse(await readBody(c));
  if (!parsed.success) return fail(c, 'text is required');
  const result = await ingestBatch(db(), parsed.data.text, parsed.data.delimiter);
  return c.json(result, 201);
});

apiRoutes.post('/captures/merge', async (c) => {
  const parsed = z.object({
    survivorId: z.string().min(1), absorbIds: z.array(z.string().min(1)).min(1), mergedContent: z.string().optional(),
  }).strict().safeParse(await readBody(c));
  if (!parsed.success) return fail(c, 'Invalid merge request');
  const merged = mergeCaptures(db(), parsed.data);
  if (!merged) return fail(c, 'Survivor capture not found', 404);
  return c.json(merged);
});

apiRoutes.post('/captures/bulk', async (c) => {
  const parsed = bulkSchema.safeParse(await readBody(c));
  if (!parsed.success) return fail(c, 'Invalid bulk action');
  return c.json(captures().bulkAction(parsed.data.ids, parsed.data.action));
});

apiRoutes.get('/captures/:id', (c) => {
  const capture = getCapture(db(), c.req.param('id'));
  if (!capture) return fail(c, 'Capture not found', 404);
  return c.json(capture);
});

apiRoutes.patch('/captures/:id', async (c) => {
  const parsed = updateCaptureSchema.safeParse(await readBody(c));
  if (!parsed.success) return fail(c, `Invalid patch: ${parsed.error.issues[0]?.message ?? 'bad request'}`);
  const updated = captures().update(c.req.param('id'), parsed.data);
  if (!updated) return fail(c, 'Capture not found', 404);
  return c.json(updated);
});

apiRoutes.delete('/captures/:id', (c) => {
  const id = c.req.param('id');
  const permanent = c.req.query('permanent') === 'true';
  const removed = permanent ? captures().hardDelete(id) : captures().remove(id);
  if (!removed) return fail(c, 'Capture not found', 404);
  return c.json({ deleted: true, id, permanent });
});

apiRoutes.post('/captures/:id/restore', (c) => {
  if (!captures().restore(c.req.param('id'))) return fail(c, 'Capture is not in trash', 404);
  return c.json({ restored: true, id: c.req.param('id') });
});

apiRoutes.post('/captures/:id/reminder/action', async (c) => {
  const parsed = z.object({ action: z.enum(['done', 'snooze1', 'snooze4', 'tomorrow', 'week', 'drop']) }).strict().safeParse(await readBody(c));
  if (!parsed.success) return fail(c, 'Invalid reminder action');
  const updated = captures().reminderAction(c.req.param('id'), parsed.data.action as ReminderAction);
  if (!updated) return fail(c, 'Reminder not found', 404);
  return c.json(updated);
});

apiRoutes.post('/captures/:id/fetch-url', async (c) => {
  const parsed = z.object({ url: z.string().url().optional() }).safeParse(await readBody(c));
  if (!parsed.success) return fail(c, 'Invalid URL');
  const updated = await captures().fetchUrlMetadata(c.req.param('id'), parsed.data.url);
  if (!updated) return fail(c, 'Capture not found', 404);
  return c.json(updated);
});

apiRoutes.get('/commitments', (c) => c.json(getCommitments(db())));

apiRoutes.get('/extractors', (c) => c.json({ templates: listTemplates(db()) }));

apiRoutes.post('/extractors', async (c) => {
  const parsed = z.object({
    id: z.string().min(1).optional(), name: z.string().min(1), slug: z.string().min(1), description: z.string().optional(),
    outputMode: z.enum(['clipboard', 'download_md', 'download_json', 'obsidian_uri']).optional(),
    preamble: z.string().optional(), itemTemplate: z.string().optional(), footer: z.string().optional(),
    isDefault: z.boolean().optional(), sortOrder: z.number().int().optional(),
  }).strict().safeParse(await readBody(c));
  if (!parsed.success) return fail(c, `Invalid template: ${parsed.error.issues[0]?.message ?? 'bad request'}`);
  try { return c.json(upsertTemplate(db(), { ...parsed.data, id: parsed.data.id ?? nanoid() }), 201); }
  catch { return fail(c, 'A template with that slug already exists'); }
});

apiRoutes.patch('/extractors/:id', async (c) => {
  const existing = getTemplate(db(), c.req.param('id'));
  if (!existing) return fail(c, 'Template not found', 404);
  const parsed = z.object({
    name: z.string().min(1).optional(), slug: z.string().min(1).optional(), description: z.string().optional(),
    outputMode: z.enum(['clipboard', 'download_md', 'download_json', 'obsidian_uri']).optional(),
    preamble: z.string().optional(), itemTemplate: z.string().optional(), footer: z.string().optional(),
    isDefault: z.boolean().optional(), sortOrder: z.number().int().optional(),
  }).strict().safeParse(await readBody(c));
  if (!parsed.success) return fail(c, 'Invalid template patch');
  try {
    return c.json(upsertTemplate(db(), {
      id: existing.id, name: parsed.data.name ?? existing.name, slug: parsed.data.slug ?? existing.slug,
      description: parsed.data.description ?? existing.description, outputMode: parsed.data.outputMode ?? existing.outputMode,
      preamble: parsed.data.preamble ?? existing.preamble, itemTemplate: parsed.data.itemTemplate ?? existing.itemTemplate,
      footer: parsed.data.footer ?? existing.footer, isDefault: parsed.data.isDefault ?? existing.isDefault,
      sortOrder: parsed.data.sortOrder ?? existing.sortOrder,
    }));
  } catch { return fail(c, 'A template with that slug already exists'); }
});

apiRoutes.delete('/extractors/:id', (c) => {
  if (!deleteTemplate(db(), c.req.param('id'))) return fail(c, 'Template not found', 404);
  return c.json({ deleted: true });
});

apiRoutes.post('/extract', async (c) => {
  const parsed = z.object({
    templateId: z.string().optional(), captureIds: z.array(z.string()).optional(), q: z.string().optional(),
    kind: kindSchema.optional(), tier: tierSchema.optional(),
    status: statusSchema.or(z.literal('all')).optional(), tag: z.string().optional(),
  }).strict().safeParse(await readBody(c));
  if (!parsed.success) return fail(c, 'Invalid extraction request');
  try { return c.json(compileExtraction(db(), parsed.data)); }
  catch (error) { return fail(c, error instanceof Error ? error.message : 'Extraction failed'); }
});

apiRoutes.post('/patch/preview', async (c) => {
  const parsed = z.object({ raw: z.string().min(1) }).strict().safeParse(await readBody(c));
  if (!parsed.success) return fail(c, 'raw patch text is required');
  return c.json(previewPatch(db(), parsed.data.raw));
});

apiRoutes.post('/patch/apply', async (c) => {
  const parsed = z.object({ raw: z.string().optional(), patch: patchSchema.optional(), selectedIds: z.array(z.string()).optional() }).strict().safeParse(await readBody(c));
  if (!parsed.success || (!parsed.data.raw && !parsed.data.patch)) return fail(c, 'raw patch text or patch object is required');
  const patch = parsed.data.patch ?? parsePatch(parsed.data.raw!).patch;
  return c.json(applyPatch(db(), patch, parsed.data.selectedIds));
});

apiRoutes.get('/settings', (c) => c.json({ settings: getSettings(db()) }));

apiRoutes.patch('/settings', async (c) => {
  const parsed = z.record(z.union([z.string(), z.number(), z.boolean()])).safeParse(await readBody(c));
  if (!parsed.success) return fail(c, 'Settings must be a map of string, number or boolean values');
  for (const [key, value] of Object.entries(parsed.data)) setSetting(db(), key, String(value));
  const settings = getSettings(db());
  emit('telemetry.updated', settings);
  return c.json({ settings });
});

apiRoutes.post('/system/maintenance', async (c) => {
  const parsed = z.object({ action: z.enum(['rebuild_fts', 'vacuum', 'empty_trash']) }).strict().safeParse(await readBody(c));
  if (!parsed.success) return fail(c, 'Invalid maintenance action');
  const action = parsed.data.action;
  if (action === 'rebuild_fts') return c.json({ rebuilt: rebuildFts(db()) });
  if (action === 'vacuum') { db().exec('VACUUM'); return c.json({ vacuumed: true }); }
  return c.json({ purged: emptyTrash(db()) });
});

apiRoutes.get('/telemetry', (c) => {
  const settings = getSettings(db());
  return c.json({
    rssMb: Math.round(process.memoryUsage().rss / 1_048_576),
    heapUsedMb: Math.round(process.memoryUsage().heapUsed / 1_048_576),
    dbSizeMb: Number((db().prepare('SELECT page_count * page_size / 1048576.0 AS size FROM pragma_page_count(), pragma_page_size()').get() as { size: number }).size.toFixed(2)),
    logCount: (db().prepare("SELECT COUNT(*) AS count FROM captures WHERE kind = 'log' AND deleted_at IS NULL").get() as { count: number }).count,
    activeCommitments: (db().prepare("SELECT COUNT(*) AS count FROM captures WHERE kind = 'commitment' AND status = 'active' AND deleted_at IS NULL").get() as { count: number }).count,
    commitmentCap: Number(settings.active_commitment_cap ?? '5'),
    trashCount: (db().prepare('SELECT COUNT(*) AS count FROM captures WHERE deleted_at IS NOT NULL').get() as { count: number }).count,
    tags: listTags(db()),
    settings,
  });
});

apiRoutes.get('/export', (c) => {
  const format = z.enum(['json', 'md']).safeParse(c.req.query('format') ?? 'json');
  if (!format.success) return fail(c, 'format must be json or md');
  const backup = exportBackup(db(), c.req.query('includeTrash') === 'true');
  if (format.data === 'json') {
    return c.body(JSON.stringify(backup), 200, {
      'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="blinko-backup.json"',
    });
  }
  const lines = backup.captures.map((capture) => {
    const label = capture.kind === 'commitment' ? `commitment/${capture.tier ?? 'floor'}` : 'log';
    const due = capture.reminder ? ` · due ${new Date(capture.reminder.dueAt).toISOString()}` : '';
    const tags = capture.tags.length ? ` · ${capture.tags.map((tag) => `#${tag}`).join(' ')}` : '';
    return `## [${label}] ${new Date(capture.createdAt).toISOString()}${due}${tags}\n\n${capture.content}`;
  });
  return c.body(`# BLINKO//OS export\n\n${lines.join('\n\n')}\n`, 200, {
    'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': 'attachment; filename="blinko-backup.md"',
  });
});

apiRoutes.post('/import/json', async (c) => {
  const parsed = backupSchema.safeParse(await readBody(c));
  if (!parsed.success) return fail(c, `Invalid backup: ${parsed.error.issues[0]?.message ?? 'bad request'}`);
  const imported = restoreBackup(db(), parsed.data);
  emit('capture.bulk', { imported });
  return c.json({ imported });
});

apiRoutes.onError((error, c) => {
  if (error instanceof ServiceError) return c.json({ error: error.message }, error.status);
  console.error('[API] Unhandled error:', error);
  return c.json({ error: 'Internal server error' }, 500);
});

apiRoutes.notFound((c) => c.json({ error: 'API route not found' }, 404));
