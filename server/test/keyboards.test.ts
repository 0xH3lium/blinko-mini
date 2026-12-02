import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.BOT_TOKEN = '123456:TEST';
process.env.OWNER_TELEGRAM_ID = '777777';
process.env.DB_PATH = ':memory:';

const {
  captureKeyboard, formatDue, formatTime, reminderKeyboard, renderCaptureCard, renderCommitmentCard,
  renderCommitmentLine, searchKeyboard, splitCallback, truncate,
} = await import('../src/bot/keyboards.js');
type Capture = import('../src/db/queries.js').Capture;

function makeCapture(overrides: Partial<Capture> = {}): Capture {
  return {
    id: 'cap123', content: 'hello world', kind: 'log', tier: null, status: 'active', isPinned: false,
    sourceUrl: null, urlTitle: null, urlExcerpt: null, deletedAt: null, tags: ['x'], reminder: null,
    createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

test('splitCallback keeps ids intact and reports the action', () => {
  assert.deepEqual(splitCallback('rem:abc123:done'), { action: 'rem', rest: ['abc123', 'done'] });
  assert.deepEqual(splitCallback('srch:page:2'), { action: 'srch', rest: ['page', '2'] });
  assert.deepEqual(splitCallback('noop'), { action: 'noop', rest: [] });
});

test('truncate collapses whitespace and ellipsizes', () => {
  assert.equal(truncate('a   b\n\nc', 10), 'a b c');
  assert.equal(truncate('abcdefghij', 5), 'abcd…');
  assert.equal(truncate('short', 10), 'short');
});

test('compact reminder keyboard offers snoozes; a locked floor reminder offers only execute or drop', () => {
  const compact = reminderKeyboard('cap123').inline_keyboard.flat();
  for (const op of ['done', 'snooze1', 'snooze4', 'tomorrow', 'week', 'drop']) {
    assert.ok(compact.some((button) => button.callback_data === `rem:cap123:${op}`), `op ${op}`);
  }
  assert.equal(compact.some((button) => button.callback_data === 'rem:cap123:kill'), false);

  const locked = reminderKeyboard('cap123', { locked: true }).inline_keyboard.flat();
  assert.deepEqual(locked.map((button) => button.callback_data), ['rem:cap123:done', 'rem:cap123:drop']);
  assert.ok(locked[1]!.text.includes('Accept Failure'));
  assert.equal(locked.some((button) => (button.callback_data ?? '').includes('snooze')), false);

  for (const button of [...compact, ...locked]) {
    assert.ok(Buffer.byteLength(button.callback_data ?? '') <= 64);
  }
});

test('capture keyboard exposes done, pin and trash with stable callbacks', () => {
  const flat = captureKeyboard(makeCapture()).inline_keyboard.flat();
  assert.ok(flat.some((button) => button.callback_data === 'cap:cap123:done'));
  assert.ok(flat.some((button) => button.callback_data === 'cap:cap123:pin' && button.text.includes('Pin')));
  assert.ok(flat.some((button) => button.callback_data === 'cap:cap123:trash'));

  const done = captureKeyboard(makeCapture({ status: 'done', isPinned: true })).inline_keyboard.flat();
  assert.ok(done.some((button) => button.text.includes('Reopen')));
  assert.ok(done.some((button) => button.text.includes('Unpin')));
});

test('search keyboard pages results and keeps callbacks short', () => {
  const items = [makeCapture({ id: 'a'.repeat(21), content: 'first' }), makeCapture({ id: 'b'.repeat(21), content: 'second' })];
  const flat = searchKeyboard(items, 1, 10, 25).inline_keyboard.flat();
  assert.ok(flat.some((button) => button.callback_data === `srch:open:${'a'.repeat(21)}`));
  assert.ok(flat.some((button) => button.callback_data === 'srch:page:0'));
  assert.ok(flat.some((button) => button.callback_data === 'srch:page:2'));
  assert.ok(flat.some((button) => button.text === '2/3'));
  for (const button of flat) assert.ok(Buffer.byteLength(button.callback_data ?? '') <= 64);
});

test('commitment line and card show tier, due time and cap pressure', () => {
  const reminder = { captureId: 'cap123', dueAt: 1_700_000_100_000, snoozeCount: 2, recurrence: 'daily@08:00', state: 'pending' as const, lastNotifiedAt: null };
  const line = renderCommitmentLine(makeCapture({ kind: 'commitment', tier: 'floor', reminder }), 'UTC', 3, 5);
  assert.match(line, /^⏰ \[floor\] Due .+ · 3\/5 active$/);

  const card = renderCommitmentCard(makeCapture({ kind: 'commitment', tier: 'bet', content: 'x'.repeat(600), tags: ['work'], reminder }), 'UTC', true);
  assert.ok(card.startsWith('[bet] '));
  assert.ok(card.includes('…'));
  assert.ok(card.includes('#work'));
  assert.ok(card.includes('↻ daily@08:00'));
  assert.ok(card.includes('snoozed 2×'));
  assert.ok(card.includes('cap reached'));
  assert.ok(card.includes('OVERDUE'));

  const plain = renderCommitmentCard(makeCapture({ kind: 'commitment', tier: 'floor' }), 'UTC', false);
  assert.ok(plain.includes('[floor] hello world'));
  assert.equal(plain.includes('Due'), false);
});

test('capture card labels kind, status, tags, reminder and source', () => {
  const card = renderCaptureCard(makeCapture({
    kind: 'commitment', tier: 'floor', status: 'active', isPinned: true, tags: ['work'],
    sourceUrl: 'https://example.com/article',
    reminder: { captureId: 'cap123', dueAt: 1_700_000_100_000, snoozeCount: 1, recurrence: null, state: 'pending', lastNotifiedAt: null },
  }), 'UTC');
  assert.ok(card.startsWith('commitment/floor · 📌'));
  assert.ok(card.includes('#work'));
  assert.ok(card.includes('🔗 https://example.com/article'));
  assert.ok(card.includes('snoozed 1×'));
  assert.ok(card.includes('id cap123'));
  assert.equal(renderCaptureCard(makeCapture(), 'UTC').startsWith('log'), true);
});

test('formatTime and formatDue are timezone-aware and stable', () => {
  assert.ok(formatTime(1_700_000_000_000, 'UTC').length > 0);
  assert.equal(formatTime(1_700_000_000_000, 'UTC'), formatTime(1_700_000_000_000, 'UTC'));
  assert.match(formatDue(1_700_000_000_000, 'UTC'), /^\w{3} \d{2}:\d{2}$/);
});
