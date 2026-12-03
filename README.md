# BLINKO//OS v3

Single-user, text-only **capture + commitment** system. Telegram is the native input surface; `web/` is a mobile-first panel that also works on a desktop.

Two kinds of record, nothing else:

- **log** — a note. No obligation, no inbox, no triage, no maintenance.
- **commitment** — a promise with a due date and a tier: **floor** (high-downside; cannot be snoozed away) or **bet** (optional upside).

Hard constraints are enforced in code: a configurable **active commitment cap** (default 5) and **anti-snooze** on floor commitments (default 2 snoozes, then only Done or Drop).

Zero LLMs, embeddings or AI APIs inside the app. AI is used deliberately, outside the app: **Extract** compiles a deterministic Markdown pack for an external model, and **Patch** imports the model's strict JSON back in a single transaction.

## Quick start

```sh
cp .env.example .env
# fill BOT_TOKEN and OWNER_TELEGRAM_ID
pnpm install
pnpm dev            # server :3000 + Vite :5173
```

Production: `pnpm build && pnpm start`. Send `/web` to the bot, then open the link or paste the 8-character code into the login gate.

Existing v2 databases upgrade in place on startup: `bucket='reminder'` rows and captures with a pending reminder become `commitment/floor`, `resolved` becomes `done`, old `memory` / `question` / `reference` buckets become `#tags`, tags/reminders/templates/auth tokens are preserved, and the dead tables (`custom_fields`, `capture_fields`, `rules`, `capture_edges`, `saved_views`, `decision_heads`, `capture_decisions`, `jev_usage`) are dropped. Re-running is a no-op.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `NODE_ENV` | `development` | runtime mode |
| `DB_PATH` | `./data/app.db` | SQLite file (`:memory:` for tests) |
| `PUBLIC_URL` | `http://localhost:3000` | magic-link base and cookie `Secure` decision |
| `OWNER_TIMEZONE` | `Asia/Tehran` | due dates, recurrence, digest time |
| `BOT_TOKEN` / `OWNER_TELEGRAM_ID` | required | single-owner Telegram transport |
| `BOT_MODE` | `polling` | `polling` or `webhook` (+ `WEBHOOK_*`) |
| `SESSION_SECRET` | random in dev | required in production |
| `DEV_AUTH_BYPASS` | off | rejected in production |

In-app settings (all editable from Settings): `owner_timezone`, `active_commitment_cap`, `floor_max_snoozes`, `trash_retention_days`, `digest_enabled`, `digest_time`, `last_digest_date`, `obsidian_vault`, `obsidian_folder`.

## Capture syntax

Only four things are special:

| Input | Effect |
| --- | --- |
| `!do` / `!floor <text>` | commitment, `floor` tier |
| `!bet <text>` | commitment, `bet` tier |
| `!pin` or `📌` | pinned |
| `!every 6h` / `!every daily 08:00` / `!every mon,thu 09:00` | recurrence |

`#tags` (Unicode, Persian/Arabic included) and URLs are extracted. A natural-language date **only** schedules a reminder when the capture is a commitment or carries `!every`; a casual date inside a plain log never creates a reminder.

A commitment without an explicit date gets a smart default in the owner timezone: before 07:00 → today 09:00; after 19:00 → tomorrow 09:00; otherwise now + 4h, clamped to 21:00.

### Recurrence

Stored as one canonical string: `daily@08:00`, `weekly:tue@20:00`, `weekly:mon,thu@09:00`, `every:6h`. The panel exposes a structured control (Never / Daily / Weekly / Every) instead of a free-text field, and input is forgiving on the way in — `weekly:tue@08:00pm`, `weekly tuesday 8pm`, `daily 9` and `every 30 m` all normalize to canonical form. Anything unparseable is rejected with a `400` rather than stored, and legacy rows are canonicalised on startup.

Completing a recurring reminder advances one full cycle **anchored on the scheduled occurrence**, so checking off tonight's weekly task at 19:00 moves it a week out instead of re-firing at 20:00 (or tomorrow morning).

## Query DSL

`k:`/`kind:`, `t:`/`tier:`, `status:` (all negatable with `-`), `#tag`, `-#tag`, `is:pinned`, `is:trash`, `has:url`, `has:due`, `due:overdue|today|week`, `age>14d` / `age<7d`, plus bare words (FTS5 `bm25` with `<mark>` snippets). Sorts: `recent` (default), `relevance`, `updated`, `due`.

Persian/Arabic spelling variants and digits are normalized for search only; stored content is untouched.

## API

All `/api/*` routes except `/api/health` require the session cookie.

```text
GET/POST /api/captures                 list (q, kind, tier, status, tag, sort, limit, offset) / create
POST     /api/captures/batch           split a multi-note dump (overflow commitments fall back to logs)
POST     /api/captures/merge           stitch captures, union tags
POST     /api/captures/bulk            kind|tier|status|isPinned|addTags|removeTags|trash|restore
POST     /api/captures/:id/reminder/action   done|snooze1|snooze4|tomorrow|week|drop
POST     /api/captures/:id/restore     restore from soft trash
DELETE   /api/captures/:id?permanent=true
POST     /api/captures/:id/fetch-url   Readability re-fetch (SSRF-guarded)
GET      /api/commitments              active + floor + bet + overdueCount + cap + floorMaxSnoozes
GET/POST/PATCH/DELETE /api/extractors
POST     /api/extract                  compile an extractor template (+ token estimate)
POST     /api/patch/preview|/api/patch/apply   external-AI JSON round trip, cap-checked
GET/PATCH /api/settings
POST     /api/system/maintenance       rebuild_fts|vacuum|empty_trash
POST     /api/import/json              versioned backup restore (v2 backups upgrade)
GET      /api/export?format=json|md&includeTrash=true
GET      /api/telemetry                rss/heap/db size, logs, commitments, trash, tags, settings
GET      /api/events                   SSE: capture.*, reminder.updated, telemetry.updated
```

Violating the cap returns `409 { "error": "Active commitment cap reached (X/Y). Finish or drop an active commitment first." }`. Violating anti-snooze returns `400`.

## Telegram bot

Send text → saved as a **log** silently (👍 or 📌 reaction, no reply). `!do` / `!bet` → ⏰ reaction plus one short line, e.g. `⏰ [floor] Due Tue 09:00 · 3/5 active`. At the cap the text is still saved as a log: `⚠️ Cap reached (5/5) — saved as log instead. Send /now to finish or drop one.`

- `/now` — one card per active commitment with Done / snoozes / Drop.
- `/search <q>` — DSL search, paginated; `/search` then type.
- `/extract [slug] [query]` — compiled Markdown file for an external AI.
- `/batch` — collect notes, `/done` saves all in one transaction, `/cancel` aborts.
- `/web`, `/help`, `/cancel`.
- Reminder keyboards: compact `Done ✓ | +1h | +4h | Tomorrow 9am | +1w | Drop`. A floor commitment at its snooze cap only gets `Done ✓` and `Drop (Accept Failure)` under `⚠️ Snooze limit reached — execute or drop:`.
- Reactions: 📌 pin · ✅ done · 👎/💩 trash.

## Panel

- **Log** — search/DSL, status filters, sort, bulk actions, soft trash + restore, one-tap extract. One column on phones, two from `lg`, three from `2xl`.
- **Commitments** — cap meter, floor/bet grids, anti-snooze-aware actions, Add disabled at cap.
- **Settings** — AI Extractors (placeholder chips + live preview) and System & Backup (constraints, telemetry, maintenance, export/import).
- `⌘K` search · `⌘M` capture · `⌘E` extract · `Alt+1/2/3` views. Slide-over inspector edits kind/tier/status/tags/reminder/URL.

## Schema highlights

`captures` (`kind`, `tier`, `status`, `deleted_at`), `captures_fts`, `tags`/`capture_tags`, `telegram_messages`, `reminders` (with `recurrence`), `extractor_templates`, `app_settings`, `auth_tokens`. SQLite WAL, explicit FTS sync, bounded cache/mmap and no model runtime keep RSS low for Raspberry Pi deployments.

## Verification

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm build
```
