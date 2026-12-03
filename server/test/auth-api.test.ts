import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.NODE_ENV = 'test';
process.env.BOT_TOKEN = '123456:TEST';
process.env.OWNER_TELEGRAM_ID = '777777';
process.env.DB_PATH = ':memory:';
process.env.DEV_AUTH_BYPASS = 'false';
process.env.OWNER_TIMEZONE = 'Asia/Tehran';

const { createApp } = await import('../src/app.js');
const { getDatabase } = await import('../src/db/client.js');
const { createLoginToken } = await import('../src/services/auth.service.js');

const app = createApp();
const db = getDatabase();

function cookieFrom(response: Response): string {
  return (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

async function login(): Promise<string> {
  const token = createLoginToken(db);
  const response = await app.request('/auth/code', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: token.code }),
  });
  assert.equal(response.status, 200);
  return cookieFrom(response);
}

async function json(path: string, cookie: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: any }> {
  const response = await app.request(path, {
    method: init.method ?? 'GET', headers: { 'content-type': 'application/json', cookie },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  let body: unknown = null;
  try { body = await response.json(); } catch { /* empty */ }
  return { status: response.status, body };
}

function closeAllCommitments(): void {
  db.prepare("UPDATE captures SET status = 'done' WHERE kind = 'commitment' AND status = 'active'").run();
}

test('health is public; the 8-char code and magic link issue HttpOnly, single-use sessions', async () => {
  const health = await app.request('/api/health');
  assert.equal(health.status, 200);
  const payload = await health.json() as Record<string, unknown>;
  assert.equal(payload.ok, true);
  assert.equal(payload.jevMode, undefined);
  assert.equal(payload.jevModel, undefined);
  assert.equal((await app.request('/api/captures')).status, 401);

  const token = createLoginToken(db);
  assert.equal(token.code.replace(/[^A-Z0-9]/g, '').length, 8);
  const response = await app.request('/auth/code', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: token.code.toLowerCase() }),
  });
  assert.equal(response.status, 200);
  assert.match((response.headers.get('set-cookie') ?? '').toLowerCase(), /httponly/);
  const reused = await app.request('/auth/code', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: token.code }),
  });
  assert.equal(reused.status, 401);
  const magic = createLoginToken(db);
  const magicResponse = await app.request(`/auth/login?token=${magic.token}`);
  assert.equal(magicResponse.status, 302);
  assert.ok(magicResponse.headers.get('set-cookie'));
});

test('capture CRUD in two kinds, v3 DSL search, commitments view and cap enforcement', async () => {
  const cookie = await login();
  closeAllCommitments();

  const auto = await json('/api/captures', cookie, { method: 'POST', body: { content: '!do ship v3 #work' } });
  assert.equal(auto.status, 201);
  assert.equal(auto.body.kind, 'commitment');
  assert.equal(auto.body.tier, 'floor');
  assert.equal(auto.body.capture.kind, 'commitment');
  assert.ok(auto.body.capture.reminder.dueAt > Date.now());
  assert.equal(auto.body.jevUsed, undefined);
  const commitmentId = auto.body.capture.id as string;

  const manual = await json('/api/captures', cookie, {
    method: 'POST', body: {
      mode: 'manual', content: 'a manual **markdown** note #Work', kind: 'log', status: 'active',
      isPinned: true, tags: ['manual', 'Work'],
    },
  });
  assert.equal(manual.status, 201);
  assert.equal(manual.body.capture.kind, 'log');
  assert.equal(manual.body.capture.tier, null);
  assert.equal(manual.body.capture.isPinned, true);
  const logId = manual.body.capture.id as string;

  const search = await json(`/api/captures?q=${encodeURIComponent('k:commitment')}`, cookie);
  assert.deepEqual(search.body.captures.map((capture: any) => capture.id), [commitmentId]);
  const tagSearch = await json(`/api/captures?q=${encodeURIComponent('#Work')}`, cookie);
  assert.ok(tagSearch.body.captures.some((capture: any) => capture.id === logId));
  const pinned = await json(`/api/captures?q=${encodeURIComponent('is:pinned')}`, cookie);
  assert.deepEqual(pinned.body.captures.map((capture: any) => capture.id), [logId]);

  const commitments = await json('/api/commitments', cookie);
  assert.equal(commitments.body.cap, 5);
  assert.equal(commitments.body.floorMaxSnoozes, 2);
  assert.equal(commitments.body.active.length, 1);
  assert.equal(commitments.body.floor[0].id, commitmentId);
  assert.equal(commitments.body.overdueCount, 0);

  const promoted = await json(`/api/captures/${logId}`, cookie, {
    method: 'PATCH', body: { kind: 'commitment', tier: 'bet', tags: ['manual', 'verified'] },
  });
  assert.equal(promoted.body.kind, 'commitment');
  assert.equal(promoted.body.tier, 'bet');
  assert.deepEqual(promoted.body.tags.sort(), ['manual', 'verified']);
  assert.equal((await json('/api/commitments', cookie)).body.active.length, 2);
  await json(`/api/captures/${logId}`, cookie, { method: 'PATCH', body: { kind: 'log' } });

  // Hard cap: manual create, PATCH promotion and Telegram auto-ingest all refuse.
  await json('/api/settings', cookie, { method: 'PATCH', body: { active_commitment_cap: 1 } });
  const overflowCreate = await json('/api/captures', cookie, {
    method: 'POST', body: { mode: 'manual', content: 'another promise', kind: 'commitment' },
  });
  assert.equal(overflowCreate.status, 409);
  assert.match(overflowCreate.body.error, /Active commitment cap reached \(1\/1\)/);
  const overflowPatch = await json(`/api/captures/${logId}`, cookie, {
    method: 'PATCH', body: { kind: 'commitment', status: 'active' },
  });
  assert.equal(overflowPatch.status, 409);
  const overflowAuto = await json('/api/captures', cookie, { method: 'POST', body: { content: '!do nope' } });
  assert.equal(overflowAuto.status, 409);
  await json('/api/settings', cookie, { method: 'PATCH', body: { active_commitment_cap: 5 } });

  const bulk = await json('/api/captures/bulk', cookie, {
    method: 'POST', body: { ids: [logId, commitmentId], action: { type: 'addTags', value: ['bulk'] } },
  });
  assert.equal(bulk.body.affected, 2);
  const bulkDone = await json('/api/captures/bulk', cookie, {
    method: 'POST', body: { ids: [commitmentId], action: { type: 'status', value: 'done' } },
  });
  assert.equal(bulkDone.body.affected, 1);
  assert.equal((await json(`/api/captures/${commitmentId}`, cookie)).body.status, 'done');

  const trashed = await json(`/api/captures/${logId}`, cookie, { method: 'DELETE' });
  assert.equal(trashed.body.deleted, true);
  assert.equal(trashed.body.permanent, false);
  assert.ok((await json('/api/captures?q=is%3Atrash&status=all', cookie)).body.captures.some((capture: any) => capture.id === logId));
  assert.equal((await json(`/api/captures/${logId}/restore`, cookie, { method: 'POST' })).status, 200);
  assert.equal((await app.request(`/api/captures/${logId}?permanent=true`, { method: 'DELETE', headers: { cookie } })).status, 200);
  assert.equal((await json(`/api/captures/${logId}`, cookie)).status, 404);
});

test('reminder actions enforce anti-snooze on floor commitments; settings and SSE stay live', async () => {
  const cookie = await login();
  closeAllCommitments();
  await json('/api/settings', cookie, { method: 'PATCH', body: { floor_max_snoozes: 1 } });

  const created = await json('/api/captures', cookie, {
    method: 'POST', body: {
      mode: 'manual', content: 'file the tax form', kind: 'commitment', tier: 'floor',
      reminderDueAt: Date.now() - 1000, recurrence: 'daily@08:00',
    },
  });
  const id = created.body.capture.id as string;
  assert.equal(created.body.capture.reminder.recurrence, 'daily@08:00');

  const snoozed = await json(`/api/captures/${id}/reminder/action`, cookie, { method: 'POST', body: { action: 'snooze1' } });
  assert.equal(snoozed.body.reminder.state, 'pending');
  assert.equal(snoozed.body.reminder.snoozeCount, 1);
  const blocked = await json(`/api/captures/${id}/reminder/action`, cookie, { method: 'POST', body: { action: 'snooze4' } });
  assert.equal(blocked.status, 400);
  assert.match(blocked.body.error, /Snooze limit reached/);
  const dropped = await json(`/api/captures/${id}/reminder/action`, cookie, { method: 'POST', body: { action: 'drop' } });
  assert.equal(dropped.body.status, 'dropped');
  assert.equal(dropped.body.reminder.state, 'killed');

  // A recurring reminder advances instead of closing the commitment.
  const recurring = await json('/api/captures', cookie, {
    method: 'POST', body: {
      mode: 'manual', content: 'daily standup', kind: 'commitment', tier: 'bet',
      reminderDueAt: Date.now() - 1000, recurrence: 'daily@08:00',
    },
  });
  const recurringId = recurring.body.capture.id as string;
  const advanced = await json(`/api/captures/${recurringId}/reminder/action`, cookie, { method: 'POST', body: { action: 'done' } });
  assert.equal(advanced.body.reminder.state, 'pending');
  assert.equal(advanced.body.reminder.snoozeCount, 0);
  assert.ok(advanced.body.reminder.dueAt > Date.now());
  assert.equal(advanced.body.status, 'active');

  const badSetting = await json('/api/settings', cookie, { method: 'PATCH', body: { digest_time: { bad: true } } });
  assert.equal(badSetting.status, 400);

  // `weekly:tue@08:00pm` used to be stored verbatim and then nag daily. It must be normalised,
  // and genuinely broken strings must be rejected instead of silently never firing.
  const forgiving = await json('/api/captures', cookie, {
    method: 'POST', body: {
      mode: 'manual', content: 'reserve food', kind: 'commitment', tier: 'bet',
      reminderDueAt: Date.now() + 60_000, recurrence: 'weekly:tue@08:00pm',
    },
  });
  assert.equal(forgiving.body.capture.reminder.recurrence, 'weekly:tue@20:00');
  const rejected = await json('/api/captures', cookie, {
    method: 'POST', body: {
      mode: 'manual', content: 'broken', kind: 'commitment', recurrence: 'weekly:tue@25:00',
    },
  });
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.error, /Unrecognised recurrence/);
  const patchedRecurrence = await json(`/api/captures/${forgiving.body.capture.id}`, cookie, {
    method: 'PATCH', body: { reminder: { dueAt: Date.now() + 60_000, recurrence: 'daily 9' } },
  });
  assert.equal(patchedRecurrence.body.reminder.recurrence, 'daily@09:00');
  const badPatch = await json(`/api/captures/${forgiving.body.capture.id}`, cookie, {
    method: 'PATCH', body: { reminder: { dueAt: Date.now() + 60_000, recurrence: 'sometimes' } },
  });
  assert.equal(badPatch.status, 400);

  const settings = await json('/api/settings', cookie, { method: 'PATCH', body: { digest_time: '08:30', active_commitment_cap: 5 } });
  assert.equal(settings.body.settings.digest_time, '08:30');

  const telemetry = await json('/api/telemetry', cookie);
  assert.equal(telemetry.body.jevMode, undefined);
  assert.equal(typeof telemetry.body.logCount, 'number');
  assert.equal(typeof telemetry.body.activeCommitments, 'number');
  assert.equal(telemetry.body.commitmentCap, 5);
  assert.equal(typeof telemetry.body.trashCount, 'number');
  assert.ok(Array.isArray(telemetry.body.tags));
  assert.equal(telemetry.body.settings.digest_time, '08:30');

  const controller = new AbortController();
  const response = await app.request('/api/events', { headers: { cookie }, signal: controller.signal });
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  let buffer = '';
  const timeout = setTimeout(() => controller.abort(), 2000);
  try {
    while (!buffer.includes('event: connected')) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += new TextDecoder().decode(value, { stream: true });
    }
  } finally { clearTimeout(timeout); controller.abort(); await reader.cancel().catch(() => undefined); }
  assert.ok(buffer.includes('event: connected'));
});

test('extractor CRUD, extraction with live commitments, patch preview/apply and maintenance', async () => {
  const cookie = await login();
  closeAllCommitments();
  await json('/api/settings', cookie, { method: 'PATCH', body: { active_commitment_cap: 5 } });

  const template = await json('/api/extractors', cookie, {
    method: 'POST', body: {
      name: 'Test pack', slug: 'test-pack',
      preamble: 'count={{count}} active={{active_commitments}}',
      itemTemplate: '[{{id}}|{{kind}}/{{tier}}] {{content}}', outputMode: 'download_md',
    },
  });
  assert.equal(template.status, 201);
  assert.equal(template.body.slug, 'test-pack');
  const patchedTemplate = await json(`/api/extractors/${template.body.id}`, cookie, {
    method: 'PATCH', body: { description: 'edited' },
  });
  assert.equal(patchedTemplate.body.description, 'edited');

  const source = await json('/api/captures', cookie, {
    method: 'POST', body: { mode: 'manual', content: 'extract me #tagged', kind: 'commitment', tier: 'bet', tags: ['tagged'] },
  });
  const compiled = await json('/api/extract', cookie, { method: 'POST', body: {
    templateId: template.body.id, captureIds: [source.body.capture.id],
  } });
  assert.equal(compiled.body.captureCount, 1);
  assert.match(compiled.body.text, /active=1\/5 active/);
  assert.ok(compiled.body.text.includes(`[${source.body.capture.id}|commitment/bet]`));
  assert.ok(compiled.body.estimatedTokens > 0);

  const raw = JSON.stringify({
    updates: [{ id: source.body.capture.id, kind: 'log', addTags: ['patched'] }],
    newCaptures: [{ content: 'note from the model', kind: 'log', tags: ['ai'] }],
  });
  const patchPreview = await json('/api/patch/preview', cookie, { method: 'POST', body: { raw: `\`\`\`json\n${raw}\n\`\`\`` } });
  assert.deepEqual(patchPreview.body.errors, []);
  assert.equal(patchPreview.body.diffs[0].after.kind, 'log');
  assert.equal(patchPreview.body.projectedActive, 0);
  const applied = await json('/api/patch/apply', cookie, { method: 'POST', body: { raw } });
  assert.equal(applied.body.affected, 1);
  assert.equal(applied.body.created, 1);
  const final = await json(`/api/captures/${source.body.capture.id}`, cookie);
  assert.equal(final.body.kind, 'log');
  assert.ok(final.body.tags.includes('patched'));

  const maintenance = await json('/api/system/maintenance', cookie, { method: 'POST', body: { action: 'rebuild_fts' } });
  assert.ok(maintenance.body.rebuilt > 0);
  assert.equal((await json('/api/system/maintenance', cookie, { method: 'POST', body: { action: 'ttl_sweep' } })).status, 400);

  assert.equal((await json(`/api/extractors/${template.body.id}`, cookie, { method: 'DELETE' })).status, 200);
  assert.equal((await json(`/api/extractors/${template.body.id}`, cookie, { method: 'DELETE' })).status, 404);
});

test('export → wipe → import restores v3 captures, extractors and settings; v2 backups upgrade', async () => {
  const cookie = await login();
  closeAllCommitments();
  await json('/api/settings', cookie, { method: 'PATCH', body: { active_commitment_cap: 5, digest_time: '07:55' } });

  const a = await json('/api/captures', cookie, { method: 'POST', body: {
    mode: 'manual', content: 'backup promise #work', kind: 'commitment', tier: 'floor',
    tags: ['work'], reminderDueAt: Date.now() + 60_000, recurrence: 'daily@08:00',
  } });
  const b = await json('/api/captures', cookie, { method: 'POST', body: {
    mode: 'manual', content: 'backup note', kind: 'log', tags: ['child'],
  } });
  await json('/api/extractors', cookie, { method: 'POST', body: { name: 'Backup pack', slug: 'backup-pack', itemTemplate: '{{content}}' } });
  await json('/api/settings', cookie, { method: 'PATCH', body: { digest_time: '06:15' } });

  const snapshot = (item: any) => ({
    id: item.id, content: item.content, kind: item.kind, tier: item.tier, status: item.status,
    isPinned: item.isPinned, tags: [...item.tags].sort(),
    reminder: item.reminder
      ? { dueAt: item.reminder.dueAt, state: item.reminder.state, recurrence: item.reminder.recurrence }
      : null,
  });
  const ids = [a.body.capture.id, b.body.capture.id];
  const before = await Promise.all(ids.map((id) => json(`/api/captures/${id}`, cookie).then((result) => snapshot(result.body))));

  const exported = await app.request('/api/export?format=json', { headers: { cookie } });
  assert.equal(exported.status, 200);
  const backup = await exported.json() as any;
  assert.equal(backup.version, 3);
  assert.ok(backup.captures.length >= 2);
  assert.ok(Array.isArray(backup.extractors));
  assert.equal(backup.fields, undefined);
  assert.equal(backup.rules, undefined);
  assert.equal(backup.views, undefined);
  assert.equal(backup.edges, undefined);
  assert.equal(backup.settings.digest_time, '06:15');
  assert.match(await (await app.request('/api/export?format=md', { headers: { cookie } })).text(), /BLINKO\/\/OS export/);

  db.exec(`DELETE FROM capture_tags; DELETE FROM reminders; DELETE FROM telegram_messages; DELETE FROM captures_fts;
    DELETE FROM captures; DELETE FROM extractor_templates; DELETE FROM app_settings;`);
  assert.equal((await json('/api/captures?status=all', cookie)).body.captures.length, 0);

  const restored = await json('/api/import/json', cookie, { method: 'POST', body: backup });
  assert.equal(restored.status, 200);
  assert.equal(restored.body.imported, backup.captures.length);
  const after = await Promise.all(ids.map((id) => json(`/api/captures/${id}`, cookie).then((result) => snapshot(result.body))));
  assert.deepEqual(after, before);
  assert.equal((await json('/api/settings', cookie)).body.settings.digest_time, '06:15');
  assert.ok((await json('/api/extractors', cookie)).body.templates.some((item: any) => item.slug === 'backup-pack'));
  assert.ok((await json('/api/captures?q=backup', cookie)).body.captures.length >= 2, 'restored captures must be searchable');

  const legacy = await json('/api/import/json', cookie, { method: 'POST', body: {
    version: 2,
    captures: [
      { id: 'v2-reminder', content: 'old reminder bucket', bucket: 'reminder', status: 'active', createdAt: 1000, tags: [] },
      { id: 'v2-resolved', content: 'old resolved note', bucket: 'memory', status: 'resolved', createdAt: 2000, tags: ['legacy'] },
    ],
    fields: [{ id: 'leverage' }],
    rules: [{ id: 'rule-otp' }],
  } });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.body.imported, 2);
  const upgraded = await json('/api/captures/v2-reminder', cookie);
  assert.equal(upgraded.body.kind, 'commitment');
  assert.equal(upgraded.body.tier, 'floor');
  const resolved = await json('/api/captures/v2-resolved', cookie);
  assert.equal(resolved.body.kind, 'log');
  assert.equal(resolved.body.status, 'done');
  assert.ok(resolved.body.tags.includes('memory'));
});

test('removed v2 endpoints are gone', async () => {
  const cookie = await login();
  for (const path of ['/api/triage', '/api/agenda', '/api/fields', '/api/rules', '/api/views', '/api/related/abc', '/api/override']) {
    assert.equal((await json(path, cookie)).status, 404, path);
  }
  assert.equal((await json('/api/captures/abc/edges', cookie)).status, 404);
  assert.equal((await json('/api/fields/leverage', cookie, { method: 'PATCH', body: { alias: 'x' } })).status, 404);
});
