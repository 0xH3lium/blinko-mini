import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.BOT_TOKEN = '123456:TEST';
process.env.OWNER_TELEGRAM_ID = '777777';
process.env.DB_PATH = ':memory:';
process.env.OWNER_TIMEZONE = 'Asia/Tehran';

const { createDatabase } = await import('../src/db/client.js');
const {
  getCapture, getCommitments, getReminder, listCaptures, setSetting, upsertReminder, upsertTemplate,
} = await import('../src/db/queries.js');
const {
  runDeterministic, extractHashtags, assertSafeUrl, fetchReadable, nextDueAt, smartDefaultDueAt, todayAt, tomorrowAt,
} = await import('../src/engine/deterministic.js');
const { ingestCaptureAuto, ingestBatch, createCaptureManual, mergeCaptures, reextractEdited } = await import('../src/engine/pipeline.js');
const { compileExtraction } = await import('../src/engine/extractor.js');
const { parsePatch, previewPatch, applyPatch } = await import('../src/engine/patcher.js');
const { runTrashPurge, emptyTrash } = await import('../src/engine/scheduler.js');
const { initCapturesService } = await import('../src/services/captures.service.js');
const { ServiceError } = await import('../src/services/errors.js');

const isServiceError = (status: number) => (error: unknown) => error instanceof ServiceError && error.status === status;

function tehranHour(ts: number): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tehran', hour: '2-digit', hourCycle: 'h23' }).format(new Date(ts));
}

test('minimal micro-syntax: only !do/!floor, !bet, !pin/📌 and !every survive', async () => {
  const db = createDatabase(':memory:');
  const floor = await runDeterministic('!do pay rent #money', new Date(), { db, skipUrlFetch: true });
  assert.equal(floor.kind, 'commitment');
  assert.equal(floor.tier, 'floor');
  assert.equal(floor.kindExplicit, true);
  assert.deepEqual(floor.tags, ['money']);
  assert.equal(floor.text, 'pay rent #money');
  assert.doesNotMatch(floor.text, /!do/);

  const bet = await runDeterministic('!bet launch the side project', new Date(), { db, skipUrlFetch: true });
  assert.equal(bet.kind, 'commitment');
  assert.equal(bet.tier, 'bet');

  const pinned = await runDeterministic('!pin read this twice', new Date(), { db, skipUrlFetch: true });
  assert.equal(pinned.isPinned, true);
  assert.equal(pinned.kind, 'log');
  assert.equal(pinned.text, 'read this twice');

  const emojiPin = await runDeterministic('📌 keep this', new Date(), { db, skipUrlFetch: true });
  assert.equal(emojiPin.isPinned, true);
  assert.equal(emojiPin.text, 'keep this');

  // Every v2 prefix / operator is now inert text, never a hidden field or bucket.
  const legacy = await runDeterministic('i: idea with !L3 !ttl 15m ++ extra ^ link !m raw', new Date(), { db, skipUrlFetch: true });
  assert.equal(legacy.kind, 'log');
  assert.equal(legacy.tier, null);
  assert.ok(legacy.text.includes('i:'));
  assert.ok(legacy.text.includes('!ttl 15m'));
  assert.ok(legacy.text.includes('++'));

  const recurrence = await runDeterministic('!every 6h water the plants', new Date(), { db, skipUrlFetch: true });
  assert.equal(recurrence.recurrence, 'every:6h');
  assert.ok(recurrence.parsedDueAt && recurrence.parsedDueAt > Date.now());
  assert.equal(recurrence.text, 'water the plants');

  assert.deepEqual(extractHashtags('note #انرژی and #work_2'), ['انرژی', 'work_2']);
  const weekly = nextDueAt('weekly:mon,thu@09:00', Date.now());
  assert.ok(weekly && weekly > Date.now());
  assert.equal(tehranHour(tomorrowAt(9, 0, new Date('2026-01-01T12:00:00Z'), 'Asia/Tehran')), '09');
  db.close();
});

test('a casual date inside a log never schedules a reminder; a commitment always does', async () => {
  const db = createDatabase(':memory:');
  const now = new Date('2026-01-01T12:00:00Z');

  const casual = await runDeterministic('lunch with Sara tomorrow at 3pm', now, { db, skipUrlFetch: true });
  assert.equal(casual.kind, 'log');
  assert.equal(casual.parsedDueAt, null);
  const casualCapture = await ingestCaptureAuto(db, { content: 'lunch with Sara tomorrow at 3pm', skipUrlFetch: true });
  assert.equal(getReminder(db, casualCapture.capture!.id), undefined);

  const commitment = await runDeterministic('!do call mom tomorrow 9am', now, { db, skipUrlFetch: true });
  assert.ok(commitment.parsedDueAt);
  assert.equal(tehranHour(commitment.parsedDueAt!), '09');
  const committed = await ingestCaptureAuto(db, { content: '!do call mom tomorrow 9am', skipUrlFetch: true });
  assert.equal(committed.kind, 'commitment');
  assert.equal(committed.tier, 'floor');
  assert.ok(getReminder(db, committed.capture!.id));

  // `!every` on a plain log is the one exception: recurrence is an explicit obligation.
  const recurring = await ingestCaptureAuto(db, { content: '!every 6h water the plants', skipUrlFetch: true });
  assert.equal(recurring.capture?.kind, 'log');
  assert.equal(getReminder(db, recurring.capture!.id)?.recurrence, 'every:6h');
  db.close();
});

test('smartDefaultDueAt clamps to waking hours in the owner timezone', () => {
  const tz = 'Asia/Tehran';
  // 23:00 local -> tomorrow 09:00 local
  assert.equal(smartDefaultDueAt(new Date('2026-01-01T19:30:00Z'), tz), Date.parse('2026-01-02T05:30:00Z'));
  // 05:00 local -> today 09:00 local
  assert.equal(smartDefaultDueAt(new Date('2026-01-01T01:30:00Z'), tz), Date.parse('2026-01-01T05:30:00Z'));
  // 15:00 local -> now + 4h (19:00), still before the 21:00 clamp
  assert.equal(smartDefaultDueAt(new Date('2026-01-01T11:30:00Z'), tz), Date.parse('2026-01-01T15:30:00Z'));
  // 18:00 local -> +4h would pass 21:00, so tomorrow 09:00
  assert.equal(smartDefaultDueAt(new Date('2026-01-01T14:30:00Z'), tz), Date.parse('2026-01-02T05:30:00Z'));
});

test('SSRF guard blocks private targets and rejects a redirect hop to localhost before following it', async () => {
  await assert.rejects(() => assertSafeUrl('http://127.0.0.1:3000/admin'));
  await assert.rejects(() => assertSafeUrl('http://192.168.1.10/'));
  await assert.rejects(() => assertSafeUrl('file:///etc/passwd'));

  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:3000/admin' } });
  }) as typeof fetch;
  try {
    // Literal public IP: no DNS needed, so this stays hermetic in CI.
    assert.equal(await fetchReadable('https://93.184.216.34/article'), null);
    assert.equal(calls, 1, 'redirect target must be rejected before a second request');
  } finally { globalThis.fetch = original; }
});

test('hard active commitment cap blocks manual create and Telegram auto-ingest falls back to a log', async () => {
  const db = createDatabase(':memory:');
  setSetting(db, 'active_commitment_cap', '2');
  await createCaptureManual(db, { content: 'promise one', kind: 'commitment', tier: 'floor' });
  await createCaptureManual(db, { content: 'promise two', kind: 'commitment', tier: 'bet' });
  assert.equal(getCommitments(db).active.length, 2);

  await assert.rejects(
    createCaptureManual(db, { content: 'promise three', kind: 'commitment' }),
    isServiceError(409),
  );
  await assert.rejects(
    ingestCaptureAuto(db, { content: '!do promise three', skipUrlFetch: true }),
    isServiceError(409),
  );

  const fallback = await ingestCaptureAuto(db, { content: '!do promise three #later', skipUrlFetch: true, fallbackLogOnCap: true });
  assert.equal(fallback.capFallback, true);
  assert.equal(fallback.kind, 'log');
  assert.equal(fallback.capture?.kind, 'log');
  assert.equal(fallback.capture?.tier, null);
  assert.equal(fallback.activeCount, 2);
  assert.equal(fallback.cap, 2);
  assert.deepEqual(fallback.capture?.tags, ['later']);

  // Logs are never capped.
  const plain = await createCaptureManual(db, { content: 'just a note' });
  assert.equal(plain.kind, 'log');
  assert.equal(getCommitments(db).active.length, 2);

  // A batch never loses notes either: overflow commitments land as logs.
  const batch = await ingestBatch(db, '!do batch one\n\n!do batch two');
  assert.equal(batch.created, 2);
  assert.equal(batch.captures.every((capture) => capture.kind === 'log'), true);
  db.close();
});

test('anti-snooze: a floor commitment at the snooze cap can only be done or dropped', async () => {
  const db = createDatabase(':memory:');
  const service = initCapturesService(db);
  setSetting(db, 'floor_max_snoozes', '2');

  const floor = await createCaptureManual(db, {
    content: 'file the tax form', kind: 'commitment', tier: 'floor', reminderDueAt: Date.now() - 60_000,
  });
  const id = floor.capture!.id;
  upsertReminder(db, id, { dueAt: Date.now() - 60_000, state: 'notified', snoozeCount: 2 });
  assert.throws(() => service.reminderAction(id, 'snooze1'), isServiceError(400));
  assert.throws(() => service.reminderAction(id, 'tomorrow'), isServiceError(400));
  assert.equal(getReminder(db, id)?.snoozeCount, 2, 'a rejected snooze must not mutate state');

  const done = service.reminderAction(id, 'done');
  assert.equal(done?.status, 'done');
  assert.equal(getReminder(db, id)?.state, 'done');

  const second = await createCaptureManual(db, {
    content: 'renew the passport', kind: 'commitment', tier: 'floor', reminderDueAt: Date.now() - 60_000,
  });
  upsertReminder(db, second.capture!.id, { dueAt: Date.now() - 60_000, state: 'notified', snoozeCount: 2 });
  const dropped = service.reminderAction(second.capture!.id, 'drop');
  assert.equal(dropped?.status, 'dropped');
  assert.equal(getReminder(db, second.capture!.id)?.state, 'killed');

  // Bets are not anti-snooze constrained.
  const bet = await createCaptureManual(db, {
    content: 'optional course', kind: 'commitment', tier: 'bet', reminderDueAt: Date.now() - 60_000,
  });
  upsertReminder(db, bet.capture!.id, { dueAt: Date.now() - 60_000, state: 'notified', snoozeCount: 5 });
  const snoozed = service.reminderAction(bet.capture!.id, 'snooze4');
  assert.equal(snoozed?.reminder?.snoozeCount, 6);
  assert.equal(snoozed?.status, 'active');
  db.close();
});

test('recurrence: forgiving input, weekly cycles anchored on the due occurrence', async () => {
  const db = createDatabase(':memory:');
  const tz = 'Asia/Tehran';
  const { normalizeRecurrence, describeRecurrence } = await import('../src/engine/recurrence.js');

  // The exact string that used to degrade into a daily reminder.
  assert.equal(normalizeRecurrence('weekly:tue@08:00pm'), 'weekly:tue@20:00');
  assert.equal(normalizeRecurrence('weekly tuesday 8pm'), 'weekly:tue@20:00');
  assert.equal(normalizeRecurrence('daily@8:00'), 'daily@08:00');
  assert.equal(normalizeRecurrence('every 30 m'), 'every:30m');
  assert.equal(normalizeRecurrence('nonsense'), null);
  assert.equal(normalizeRecurrence('weekly:tue@25:00'), null);
  assert.equal(describeRecurrence('weekly:tue@20:00'), 'Every Tue at 20:00');

  // Thursday 19:19 Tehran -> the next Tuesday, not tomorrow morning.
  const from = Date.parse('2026-12-03T15:49:00Z');
  assert.equal(nextDueAt('weekly:tue@20:00', from, tz), Date.parse('2026-12-08T16:30:00Z'));
  assert.equal(nextDueAt('daily@08:00', from, tz), Date.parse('2026-12-04T04:30:00Z'));
  assert.equal(nextDueAt('every:6h', from, tz), from + 6 * 3_600_000);
  assert.equal(nextDueAt('nonsense', from, tz), null);

  const service = initCapturesService(db);
  // Recurrence is normalised on write, so the stored row can never be ambiguous again.
  // Anchor the weekly cycle on today's weekday so the assertion is clock-independent.
  const today = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short' }).format(new Date()).toLowerCase().slice(0, 3);
  const weekly = await createCaptureManual(db, {
    content: 'reserve food', kind: 'commitment', tier: 'floor',
    reminderDueAt: todayAt(20, 0, new Date(), tz), recurrence: `weekly:${today}@08:00pm`,
  });
  const id = weekly.capture!.id;
  assert.equal(getReminder(db, id)?.recurrence, `weekly:${today}@20:00`);
  await assert.rejects(
    () => createCaptureManual(db, { content: 'bad', kind: 'commitment', recurrence: 'weekly:tue@25:00' }),
    isServiceError(400),
  );

  // Completing a recurring commitment advances a full cycle and keeps it open.
  const dueAt = getReminder(db, id)!.dueAt;
  const done = service.reminderAction(id, 'done');
  assert.equal(done?.status, 'active', 'a recurring commitment stays open after Done');
  assert.equal(done?.reminder?.snoozeCount, 0);
  const advanced = done!.reminder!.dueAt - dueAt;
  assert.ok(advanced > 6 * 86_400_000 && advanced < 8 * 86_400_000, `advanced about a week, got ${advanced / 86_400_000}d`);

  // A legacy unparseable recurrence completes instead of silently nagging every day.
  const legacy = await createCaptureManual(db, { content: 'legacy reminder', kind: 'commitment', tier: 'bet' });
  upsertReminder(db, legacy.capture!.id, { dueAt: Date.now() - 1000, state: 'notified', recurrence: 'every so often' });
  const closed = service.reminderAction(legacy.capture!.id, 'done');
  assert.equal(closed?.status, 'done');
  assert.equal(getReminder(db, legacy.capture!.id)?.state, 'done');
  db.close();
});

test('extractor templates render system and item placeholders, including live active commitments', async () => {
  const db = createDatabase(':memory:');
  const promise = await createCaptureManual(db, {
    content: 'finish the migration', kind: 'commitment', tier: 'floor', tags: ['infra'], reminderDueAt: Date.now() + 3_600_000,
  });
  const note = await createCaptureManual(db, { content: 'a plain research note', tags: ['infra'] });

  upsertTemplate(db, {
    id: 'tpl-test', name: 'Test', slug: 'test', isDefault: false,
    preamble: 'date={{date}} count={{count}} query={{query}} active={{active_commitments}} tags={{top_tags}}',
    itemTemplate: '[{{id}}|{{kind}}/{{tier}}|{{status}}|{{tags}}] {{content}} due={{dueAtIso}}',
    footer: 'end {{count}}',
  });

  const compiled = compileExtraction(db, { templateId: 'tpl-test', captureIds: [promise.capture!.id, note.capture!.id], q: 'infra' });
  assert.equal(compiled.captureCount, 2);
  assert.match(compiled.text, /^date=\d{4}-\d{2}-\d{2} count=2 query=infra/);
  assert.match(compiled.text, /1\/5 active/);
  assert.match(compiled.text, /#infra/);
  assert.ok(compiled.text.includes(`[${promise.capture!.id}|commitment/floor|active|#infra]`));
  assert.equal(compiled.estimatedTokens, Math.ceil(compiled.text.length / 4));

  const defaultPack = compileExtraction(db, { captureIds: [promise.capture!.id] });
  assert.equal(defaultPack.template.slug, 'patch');
  assert.match(defaultPack.text, /active-commitment cap is enforced/);
  db.close();
});

test('patch round trip: simultaneous close + open passes, net overflow rolls back with 409', async () => {
  const db = createDatabase(':memory:');
  setSetting(db, 'active_commitment_cap', '3');
  const a = await createCaptureManual(db, { content: 'promise A', kind: 'commitment', tier: 'floor' });
  const b = await createCaptureManual(db, { content: 'promise B', kind: 'commitment', tier: 'floor' });
  const c = await createCaptureManual(db, { content: 'promise C', kind: 'commitment', tier: 'bet' });
  assert.equal(getCommitments(db).active.length, 3);

  const balanced = JSON.stringify({
    updates: [{ id: a.capture!.id, status: 'done' }],
    newCaptures: [{ content: 'promise D', kind: 'commitment', tier: 'bet', tags: ['new'] }],
  });
  const preview = previewPatch(db, balanced);
  assert.deepEqual(preview.errors, []);
  assert.equal(preview.activeCommitments, 3);
  assert.equal(preview.projectedActive, 3);
  assert.equal(preview.warnings.length, 0);
  assert.equal(preview.diffs[0]?.after.status, 'done');

  const applied = applyPatch(db, parsePatch(balanced).patch);
  assert.equal(applied.created, 1);
  assert.equal(applied.affected, 1);
  assert.equal(applied.activeCommitments, 3);
  assert.equal(getCapture(db, a.capture!.id)?.status, 'done');
  assert.equal(getCommitments(db).active.length, 3);

  const overflow = JSON.stringify({ newCaptures: [{ content: 'promise E', kind: 'commitment' }] });
  const overflowPreview = previewPatch(db, overflow);
  assert.equal(overflowPreview.projectedActive, 4);
  assert.ok(overflowPreview.warnings.some((warning) => warning.includes('cap 3')));
  assert.throws(() => applyPatch(db, parsePatch(overflow).patch), isServiceError(409));
  assert.equal(getCommitments(db).active.length, 3, 'a failed patch must roll back completely');
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM captures WHERE content = 'promise E'").get() as { n: number }).n, 0);

  // Strict schema: v2 fields are rejected, not silently ignored.
  const legacy = parsePatch(JSON.stringify({ updates: [{ id: b.capture!.id, bucket: 'idea' }] }));
  assert.ok(legacy.errors.length > 0);
  assert.equal(legacy.patch.updates.length, 0);

  const unknown = previewPatch(db, JSON.stringify({ updates: [{ id: 'missing-id', status: 'done' }] }));
  assert.equal(unknown.diffs.length, 0);
  assert.ok(unknown.warnings.some((warning) => warning.includes('missing-id')));
  db.close();
});

test('merge, re-extract, trash retention and restore keep FTS in sync', async () => {
  const db = createDatabase(':memory:');
  const service = initCapturesService(db);
  const first = await ingestCaptureAuto(db, { content: 'reservoir computing #reservoir', skipUrlFetch: true });
  const second = await ingestCaptureAuto(db, { content: 'reservoir implementation detail #reservoir', skipUrlFetch: true });
  const merged = mergeCaptures(db, {
    survivorId: first.capture!.id, absorbIds: [second.capture!.id], mergedContent: 'Reservoir computing, unified',
  });
  assert.equal(merged?.content, 'Reservoir computing, unified');
  assert.deepEqual(merged?.tags, ['reservoir']);
  assert.equal(getCapture(db, second.capture!.id)?.deletedAt !== null, true);
  assert.deepEqual(listCaptures(db, { q: 'implementation' }).captures, [], 'absorbed rows leave the index');

  assert.ok(service.remove(first.capture!.id));
  assert.deepEqual(listCaptures(db, { q: 'unified' }).captures, []);
  assert.ok(service.restore(first.capture!.id));
  assert.deepEqual(listCaptures(db, { q: 'unified' }).captures.map((capture) => capture.id), [first.capture!.id]);

  db.prepare('UPDATE captures SET deleted_at = ? WHERE id = ?').run(Date.now() - 40 * 86_400_000, first.capture!.id);
  assert.equal(runTrashPurge(db), 1);
  assert.equal(getCapture(db, first.capture!.id), undefined);

  const editable = await ingestCaptureAuto(db, { content: 'reservoir notes #reservoir', skipUrlFetch: true });
  const edited = await reextractEdited(db, editable.capture!.id, '!do updated reservoir #updated tomorrow 9am');
  assert.equal(edited?.kind, 'commitment');
  assert.equal(edited?.tier, 'floor');
  assert.ok(edited?.tags.includes('updated'));
  assert.ok(edited?.reminder?.dueAt);

  // Editing without a prefix keeps the existing kind.
  const plainEdit = await reextractEdited(db, editable.capture!.id, 'just a note now');
  assert.equal(plainEdit?.kind, 'commitment');

  const trashed = listCaptures(db, { q: 'is:trash', status: 'all' });
  assert.ok(trashed.total >= 1);
  assert.ok(emptyTrash(db) >= 1);
  db.close();
});

test('a commitment without a reminder can still be completed or dropped', async () => {
  const db = createDatabase(':memory:');
  const service = initCapturesService(db);

  // Commitments get a smart default due date; strip it so the row has no reminder at all.
  const bare = await createCaptureManual(db, { content: 'ship the draft', kind: 'commitment', tier: 'bet' });
  const id = bare.capture!.id;
  service.update(id, { reminder: null });
  assert.equal(getReminder(db, id), undefined, 'no reminder should exist');

  // Snoozing needs a due date; it must still be rejected rather than silently succeed.
  assert.equal(service.reminderAction(id, 'snooze1'), undefined);

  const done = service.reminderAction(id, 'done');
  assert.equal(done?.status, 'done', 'completing a reminder-less commitment must work');

  const second = await createCaptureManual(db, { content: 'abandon this bet', kind: 'commitment', tier: 'bet' });
  service.update(second.capture!.id, { reminder: null });
  const dropped = service.reminderAction(second.capture!.id, 'drop');
  assert.equal(dropped?.status, 'dropped');
  db.close();
});
