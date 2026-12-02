import type Database from 'better-sqlite3';
import {
  getCapture, getSetting, listCaptures, listTemplates, getCommitments,
  type Capture, type CaptureKind, type CaptureTier, type ExtractorTemplate,
} from '../db/queries.js';

export interface CompileExtractionInput {
  templateId?: string;
  captureIds?: string[];
  q?: string;
  kind?: CaptureKind;
  tier?: CaptureTier;
  status?: string;
  tag?: string;
  limit?: number;
}

export interface CompiledExtraction {
  text: string;
  captureCount: number;
  charCount: number;
  estimatedTokens: number;
  obsidianUri?: string;
  template: ExtractorTemplate;
}

function replaceTokens(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => values[key] ?? '');
}

function captureTokens(capture: Capture): Record<string, string> {
  return {
    id: capture.id,
    createdAtIso: new Date(capture.createdAt).toISOString(),
    kind: capture.kind,
    tier: capture.tier ?? '',
    status: capture.status,
    tags: capture.tags.map((tag) => `#${tag}`).join(' '),
    content: capture.content,
    sourceUrl: capture.sourceUrl ?? '',
    urlTitle: capture.urlTitle ?? '',
    urlExcerpt: capture.urlExcerpt ?? '',
    dueAtIso: capture.reminder ? new Date(capture.reminder.dueAt).toISOString() : '',
  };
}

export function resolveExtractionTargets(db: Database.Database, input: CompileExtractionInput): Capture[] {
  const explicit = (input.captureIds ?? []).map((id) => getCapture(db, id)).filter((capture): capture is Capture => Boolean(capture));
  if (explicit.length) return explicit;
  return listCaptures(db, {
    q: input.q,
    ...(input.kind ? { kind: input.kind } : {}),
    ...(input.tier ? { tier: input.tier } : {}),
    status: (input.status as Capture['status'] | 'all') ?? 'active',
    tag: input.tag,
    limit: Math.min(input.limit ?? 2000, 2000),
  }).captures;
}

/** Compact bullet list of current active commitments + cap status, so the external AI knows current load. */
function renderActiveCommitments(db: Database.Database): string {
  const commitments = getCommitments(db);
  if (commitments.active.length === 0) return `0/${commitments.cap} — none active.`;
  const lines = commitments.active.map((capture) => {
    const due = capture.reminder ? new Date(capture.reminder.dueAt).toISOString() : 'no due date';
    return `- [${capture.tier}] ${capture.content.replace(/\s+/g, ' ').slice(0, 140)} (due ${due})`;
  });
  return `${commitments.active.length}/${commitments.cap} active\n${lines.join('\n')}`;
}

function renderTopTags(db: Database.Database): string {
  const rows = db.prepare(
    `SELECT t.name, COUNT(*) AS count FROM tags t JOIN capture_tags ct ON ct.tag_id = t.id
     GROUP BY t.id ORDER BY count DESC LIMIT 20`,
  ).all() as Array<{ name: string }>;
  return rows.map((row) => `#${row.name}`).join(' ');
}

export function compileExtraction(db: Database.Database, input: CompileExtractionInput): CompiledExtraction {
  const templates = listTemplates(db);
  const template = (input.templateId ? templates.find((item) => item.id === input.templateId || item.slug === input.templateId) : undefined)
    ?? templates.find((item) => item.isDefault)
    ?? templates[0];
  if (!template) throw new Error('No extractor template found');

  const captures = resolveExtractionTargets(db, input);
  const items = captures.map((capture) => replaceTokens(template.itemTemplate, captureTokens(capture)));
  const systemValues: Record<string, string> = {
    date: new Date().toISOString().slice(0, 10),
    count: String(captures.length),
    query: input.q ?? '',
    top_tags: renderTopTags(db),
    active_commitments: renderActiveCommitments(db),
  };

  const text = [replaceTokens(template.preamble, systemValues), ...items, replaceTokens(template.footer, systemValues)]
    .filter((part) => part.trim()).join('\n\n');

  const result: CompiledExtraction = {
    text,
    captureCount: captures.length,
    charCount: text.length,
    estimatedTokens: Math.ceil(text.length / 4),
    template,
  };
  if (template.outputMode === 'obsidian_uri') {
    const vault = getSetting(db, 'obsidian_vault', '');
    const folder = getSetting(db, 'obsidian_folder', 'Inbox/Blinko');
    result.obsidianUri = `obsidian://new?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(`${folder}/${new Date().toISOString().slice(0, 10)} Blinko`)}&content=${encodeURIComponent(text)}`;
  }
  return result;
}
