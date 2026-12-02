import { Bot, InputFile } from 'grammy';
import type { Context } from 'grammy';
import type { InlineQueryResult } from 'grammy/types';
import type Database from 'better-sqlite3';
import { config } from '../config.js';
import { getDatabase } from '../db/client.js';
import { getCommitments, getSetting, type Capture, type Commitments } from '../db/queries.js';
import { ingestCaptureAuto, ingestBatch, reextractEdited } from '../engine/pipeline.js';
import { compileExtraction } from '../engine/extractor.js';
import { initCapturesService } from '../services/captures.service.js';
import { floorMaxSnoozes } from '../services/commitments.js';
import { createLoginToken } from '../services/auth.service.js';
import {
  captureKeyboard, commitmentKeyboard, formatTime, reminderKeyboard, renderCaptureCard,
  renderCommitmentCard, renderCommitmentLine, searchKeyboard, splitCallback, truncate, undoTrashKeyboard,
} from './keyboards.js';

interface ChatState { batch?: string[]; searchQuery?: string }
const chats = new Map<number, ChatState>();

function state(chatId: number): ChatState {
  let current = chats.get(chatId);
  if (!current) { current = {}; chats.set(chatId, current); }
  return current;
}

function db(): Database.Database { return getDatabase(); }
function captures() { return initCapturesService(db()); }
function timeZone(): string { return getSetting(db(), 'owner_timezone', config.OWNER_TIMEZONE); }
function fmtTime(ts: number): string { return formatTime(ts, timeZone()); }
function chatIdOf(ctx: Context): number { return ctx.chat?.id ?? ctx.from?.id ?? config.OWNER_TELEGRAM_ID; }

function isLocked(capture: Capture): boolean {
  return capture.kind === 'commitment' && capture.tier === 'floor'
    && (capture.reminder?.snoozeCount ?? 0) >= floorMaxSnoozes(db());
}

async function answer(ctx: Context, text?: string): Promise<void> {
  await ctx.answerCallbackQuery(text ? { text } : undefined).catch(() => undefined);
}

// ---------------------------------------------------------------- reminders

export async function sendSchedulerReminder(bot: Bot, capture: Capture): Promise<void> {
  const reminder = capture.reminder;
  if (!reminder) return;
  const locked = isLocked(capture);
  const header = locked ? '⚠️ Snooze limit reached — execute or drop:\n' : '';
  const recurring = reminder.recurrence ? `↻ ${reminder.recurrence}\n` : '';
  await bot.api.sendMessage(
    config.OWNER_TELEGRAM_ID,
    `${header}${recurring}⏰ [${capture.tier ?? 'floor'}] ${truncate(capture.content, 500)}\nDue ${fmtTime(reminder.dueAt)}`,
    { reply_markup: reminderKeyboard(capture.id, { locked }) },
  );
}

/** Digest lists only floor commitments, bet commitments and the overdue count. */
export async function sendDigest(bot: Bot, commitments: Commitments): Promise<void> {
  const lines = [
    '📊 COMMITMENTS',
    `Active: ${commitments.active.length}/${commitments.cap} · Overdue: ${commitments.overdueCount}`,
    '',
    `FLOOR (${commitments.floor.length})`,
    ...commitments.floor.slice(0, 8).map((capture) => `• ${truncate(capture.content, 90)}${capture.reminder ? ` — ${fmtTime(capture.reminder.dueAt)}` : ''}`),
    '',
    `BETS (${commitments.bet.length})`,
    ...commitments.bet.slice(0, 8).map((capture) => `• ${truncate(capture.content, 90)}${capture.reminder ? ` — ${fmtTime(capture.reminder.dueAt)}` : ''}`),
  ];
  await bot.api.sendMessage(config.OWNER_TELEGRAM_ID, lines.join('\n'));
}

// ---------------------------------------------------------------- cards

async function renderCard(ctx: Context, id: string, edit = true): Promise<void> {
  const capture = captures().get(id);
  if (!capture) { await answer(ctx, 'Capture not found'); return; }
  const text = renderCaptureCard(capture, timeZone());
  const markup = { reply_markup: captureKeyboard(capture) };
  if (edit && ctx.callbackQuery?.message) await ctx.editMessageText(text, markup).catch(() => undefined);
  else await ctx.reply(text, markup).catch(() => undefined);
}

async function renderNow(ctx: Context, edit = false): Promise<void> {
  const commitments = getCommitments(db());
  const header = `ACTIVE COMMITMENTS ${commitments.active.length}/${commitments.cap}${commitments.overdueCount ? ` · ${commitments.overdueCount} overdue` : ''}`;
  if (commitments.active.length === 0) {
    const text = `${header}\n\nNothing active. Send "!do <thing> tomorrow 9am" to open one.`;
    if (edit && ctx.callbackQuery?.message) await ctx.editMessageText(text, { reply_markup: undefined }).catch(() => undefined);
    else await ctx.reply(text);
    return;
  }
  if (edit && ctx.callbackQuery?.message) await ctx.editMessageText(header, { reply_markup: undefined }).catch(() => undefined);
  else await ctx.reply(header);
  for (const capture of commitments.active.slice(0, 10)) {
    await ctx.reply(renderCommitmentCard(capture, timeZone(), isLocked(capture)), {
      reply_markup: commitmentKeyboard(capture.id, { locked: isLocked(capture) }),
    });
  }
}

// ---------------------------------------------------------------- search

const SEARCH_PAGE = 5;

async function renderSearch(ctx: Context, query: string, page: number, edit = true): Promise<void> {
  state(chatIdOf(ctx)).searchQuery = query;
  const result = captures().list({ q: query, status: 'all', limit: SEARCH_PAGE, offset: page * SEARCH_PAGE, sort: 'recent' });
  const safePage = result.total === 0 ? 0 : Math.min(page, Math.max(0, Math.ceil(result.total / SEARCH_PAGE) - 1));
  const repaged = safePage !== page
    ? captures().list({ q: query, status: 'all', limit: SEARCH_PAGE, offset: safePage * SEARCH_PAGE, sort: 'recent' })
    : result;
  const header = `🔍 "${truncate(query, 40)}" · ${repaged.total} match${repaged.total === 1 ? '' : 'es'}`;
  const body = repaged.captures
    .map((capture, index) => `${safePage * SEARCH_PAGE + index + 1}. ${capture.kind === 'commitment' ? `[${capture.tier}] ` : ''}${truncate(capture.content, 80)}`)
    .join('\n') || 'No matches.';
  const text = `${header}\n${body}`;
  const markup = { reply_markup: searchKeyboard(repaged.captures, safePage, SEARCH_PAGE, repaged.total) };
  if (edit && ctx.callbackQuery?.message) await ctx.editMessageText(text, markup).catch(() => undefined);
  else await ctx.reply(text, markup);
}

// ---------------------------------------------------------------- callbacks

async function handleCap(ctx: Context, id: string, op: string): Promise<void> {
  const service = captures();
  const capture = service.get(id);
  if (!capture) { await answer(ctx, 'Capture not found'); return; }

  switch (op) {
    case 'open':
      await answer(ctx);
      await renderCard(ctx, id);
      return;
    case 'pin':
      service.update(id, { isPinned: !capture.isPinned });
      await answer(ctx, capture.isPinned ? 'Unpinned' : 'Pinned');
      break;
    case 'done': {
      if (capture.reminder) {
        service.reminderAction(id, 'done');
        await answer(ctx, 'Done');
      } else {
        service.update(id, { status: capture.status === 'done' ? 'active' : 'done' });
        await answer(ctx, capture.status === 'done' ? 'Reopened' : 'Done');
      }
      break;
    }
    case 'trash':
      service.remove(id);
      await answer(ctx, 'Trashed — tap Undo to restore');
      await ctx.editMessageText(`🗑 Trashed: ${truncate(capture.content, 200)}`, { reply_markup: undoTrashKeyboard(id) }).catch(() => undefined);
      return;
    case 'restore':
      service.restore(id);
      await answer(ctx, 'Restored');
      break;
    default:
      await answer(ctx);
      return;
  }
  await renderCard(ctx, id);
}

async function handleReminderOp(ctx: Context, id: string, op: string): Promise<void> {
  if (!['done', 'snooze1', 'snooze4', 'tomorrow', 'week', 'drop'].includes(op)) { await answer(ctx); return; }
  try {
    const updated = captures().reminderAction(id, op as 'done' | 'snooze1' | 'snooze4' | 'tomorrow' | 'week' | 'drop');
    const label = op === 'drop' ? 'Dropped' : op === 'done' ? 'Done' : `Snoozed → ${updated?.reminder ? fmtTime(updated.reminder.dueAt) : ''}`;
    await answer(ctx, label);
    if (updated) await renderCard(ctx, id);
  } catch (error) {
    await answer(ctx, error instanceof Error ? error.message : 'Action failed');
  }
}

// ---------------------------------------------------------------- bot

export function createBot(): Bot {
  const bot = new Bot(config.BOT_TOKEN);

  // Single-owner lock.
  bot.use(async (ctx, next) => {
    const userId = ctx.from?.id ?? ctx.messageReaction?.user?.id;
    if (userId !== config.OWNER_TELEGRAM_ID) return;
    await next();
  });

  bot.command(['start', 'help'], async (ctx) => {
    await ctx.reply([
      'BLINKO//OS v3 · capture + commitments',
      '',
      'Send any text → saved as a log. No reply, no inbox, no triage.',
      '!do / !floor <text> → commitment (high-downside, cannot be snoozed away)',
      '!bet <text> → commitment (optional upside)',
      '!pin or 📌 → pinned · !every 6h / !every daily 08:00 → recurrence · #tags',
      'A date only schedules something on commitments.',
      '',
      '/now — active commitments + cap',
      '/search <q> — FTS5 + DSL, paginated',
      '/extract [slug] [query] — compiled Markdown for an external AI',
      '/batch — collect notes, /done to save, /cancel to abort',
      '/web — magic link + 8-char code',
      '',
      'Reactions: 📌 pin · ✅ done · 👎/💩 trash',
    ].join('\n'));
  });

  bot.command('web', async (ctx) => {
    const login = createLoginToken(db());
    await ctx.reply(`🖥️ Blinko panel (valid 60s):\n${login.url}\n\nOr code:\n${login.code}`, {
      link_preview_options: { is_disabled: true },
    });
  });

  bot.command('now', async (ctx) => { await renderNow(ctx); });

  bot.command('search', async (ctx) => {
    const q = (ctx.match ?? '').trim();
    if (!q) {
      await ctx.reply('🔍 Send your query (k:commitment t:floor due:overdue #tag …). /cancel to abort.');
      state(chatIdOf(ctx)).searchQuery = '';
      return;
    }
    await renderSearch(ctx, q, 0, false);
  });

  bot.command('extract', async (ctx) => {
    const [slug, ...rest] = (ctx.match ?? '').trim().split(/\s+/);
    try {
      const compiled = compileExtraction(db(), { templateId: slug || undefined, q: rest.join(' ') || undefined, limit: 100 });
      await ctx.replyWithDocument(new InputFile(Buffer.from(compiled.text, 'utf8'), 'blinko-extract.md'), {
        caption: `${compiled.captureCount} captures · ~${compiled.estimatedTokens} tokens`,
      });
    } catch (error) {
      await ctx.reply(error instanceof Error ? error.message : 'Extraction failed');
    }
  });

  bot.command('batch', async (ctx) => {
    const raw = (ctx.match ?? '').trim();
    if (raw) { await ingestBatchInline(ctx, raw); return; }
    state(chatIdOf(ctx)).batch = [];
    await ctx.reply('📦 Batch mode ON. Send notes. /done to save all, /cancel to abort.');
  });

  bot.command('done', async (ctx) => {
    const current = state(chatIdOf(ctx));
    if (current.batch === undefined) { await ctx.reply('Not in batch mode. /batch to start.'); return; }
    const notes = current.batch.join('\n\n');
    current.batch = undefined;
    if (!notes.trim()) { await ctx.reply('Nothing to save.'); return; }
    await ingestBatchInline(ctx, notes);
  });

  bot.command('cancel', async (ctx) => {
    const current = state(chatIdOf(ctx));
    current.batch = undefined;
    current.searchQuery = undefined;
    await ctx.reply('Cleared.');
  });

  // ---- capture ingestion: silent for logs, one short line for commitments ----
  bot.on('message:text', async (ctx) => {
    const text = ctx.message.text;
    if (text.startsWith('/')) return;
    const current = state(chatIdOf(ctx));

    // /search with no argument consumes the next message as the query.
    if (current.searchQuery === '') {
      current.searchQuery = undefined;
      await renderSearch(ctx, text.trim(), 0, false);
      return;
    }

    if (current.batch !== undefined) {
      current.batch = [...current.batch, text.trim()];
      await ctx.reply(`📦 +1 (${current.batch.length} queued). /done to save, /cancel to abort.`).catch(() => undefined);
      return;
    }

    const forwarded = (ctx.message as { forward_origin?: unknown }).forward_origin;
    let result;
    try {
      result = await ingestCaptureAuto(db(), {
        content: text,
        tgMessageId: ctx.message.message_id,
        tgChatId: ctx.chat.id,
        fallbackLogOnCap: true,
        ...(forwarded ? { forwarded: forwarded as Record<string, unknown> } : {}),
      });
    } catch (error) {
      await ctx.reply(`⚠️ ${error instanceof Error ? error.message : 'Could not save that.'}`).catch(() => undefined);
      return;
    }

    const capture = result.capture;
    if (!capture) return;

    if (result.capFallback) {
      await ctx.react('⚠️' as never).catch(() => undefined);
      await ctx.reply(`⚠️ Cap reached (${result.activeCount}/${result.cap}) — saved as log instead. Send /now to finish or drop one.`);
      return;
    }

    if (capture.kind === 'commitment') {
      await ctx.react('⏰' as never).catch(() => undefined);
      await ctx.reply(renderCommitmentLine(capture, timeZone(), result.activeCount, result.cap));
      return;
    }

    // Silent capture: acknowledge with a reaction only.
    await ctx.react((capture.isPinned ? '📌' : '👍') as never).catch(() => undefined);
  });

  bot.on('edited_message:text', async (ctx) => {
    const edit = ctx.update.edited_message;
    if (!edit?.text) return;
    const row = db().prepare('SELECT capture_id FROM telegram_messages WHERE tg_message_id = ?').get(edit.message_id) as { capture_id: string } | undefined;
    if (!row) return;
    await reextractEdited(db(), row.capture_id, edit.text);
    await ctx.react('✏️' as never).catch(() => undefined);
  });

  // ---- emoji reactions ----
  bot.on('message_reaction', async (ctx) => {
    const reaction = ctx.messageReaction;
    if (!reaction) return;
    const oldKeys = new Set(reaction.old_reaction.map((item) => JSON.stringify(item)));
    const added = reaction.new_reaction.filter((item) => !oldKeys.has(JSON.stringify(item)));
    const emojis: string[] = added.map((item) => ('emoji' in item ? item.emoji : ''));
    const row = db().prepare('SELECT capture_id FROM telegram_messages WHERE tg_message_id = ?').get(reaction.message_id) as { capture_id: string } | undefined;
    if (!row) return;
    const service = captures();
    const capture = service.get(row.capture_id);
    if (!capture) return;
    if (emojis.includes('📌')) service.update(capture.id, { isPinned: !capture.isPinned });
    else if (emojis.includes('✅')) {
      if (capture.reminder) service.reminderAction(capture.id, 'done');
      else service.update(capture.id, { status: 'done' });
    } else if (emojis.includes('👎') || emojis.includes('💩')) service.remove(capture.id);
  });

  // ---- callback router ----
  bot.on('callback_query:data', async (ctx) => {
    const { action, rest } = splitCallback(ctx.callbackQuery.data);
    try {
      if (action === 'noop') { await answer(ctx); return; }
      if (action === 'cap') {
        const [id, op] = rest;
        if (id && op) await handleCap(ctx, id, op);
        else await answer(ctx);
      } else if (action === 'rem') {
        const [id, op] = rest;
        if (id && op) await handleReminderOp(ctx, id, op);
        else await answer(ctx);
      } else if (action === 'srch') {
        const [op, arg] = rest;
        if (op === 'open' && arg) {
          await answer(ctx);
          await renderCard(ctx, arg, false);
        } else if (op === 'page') {
          const page = Math.max(0, Number.parseInt(arg ?? '0', 10) || 0);
          await answer(ctx);
          await renderSearch(ctx, state(chatIdOf(ctx)).searchQuery ?? '', page, true);
        } else await answer(ctx);
      } else await answer(ctx);
    } catch (error) {
      console.error('[Bot] callback failed:', error);
      await answer(ctx, error instanceof Error ? error.message : 'Action failed');
    }
  });

  // ---- inline mode ----
  bot.on('inline_query', async (ctx) => {
    const query = ctx.inlineQuery.query.trim();
    if (!query) { await ctx.answerInlineQuery([]); return; }
    const page = captures().list({ q: query, status: 'all', limit: 10 });
    const results: InlineQueryResult[] = page.captures.map((capture) => ({
      type: 'article', id: capture.id,
      title: `${capture.kind === 'commitment' ? `[${capture.tier}]` : '·'} ${capture.content.slice(0, 64)}`,
      description: capture.content.slice(0, 120),
      input_message_content: { message_text: capture.content },
    }));
    await ctx.answerInlineQuery(results, { cache_time: 0 });
  });

  bot.catch((error) => console.error('[Bot] Unhandled update error:', error.error));
  return bot;
}

async function ingestBatchInline(ctx: Context, raw: string): Promise<void> {
  const result = await ingestBatch(db(), raw);
  if (result.created === 0) { await ctx.reply('Nothing to save.'); return; }
  await ctx.reply(`📦 Saved ${result.created} capture${result.created === 1 ? '' : 's'}.`);
}
