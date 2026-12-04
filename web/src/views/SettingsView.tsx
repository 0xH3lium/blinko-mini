import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Database, Download, FileInput, HardDrive, LoaderCircle, Plus, Save, Sparkles, Trash2, Upload,
} from 'lucide-react';
import {
  createExtractor, deleteExtractor, extract, importBackup, maintenance, updateExtractor, updateSettings,
} from '../api/client';
import type { CompiledExtraction, ExtractorTemplate, Telemetry } from '../types/capture';
import { cn, plural } from '../lib/utils';
import type { Notify } from '../types/ui';

const SYSTEM_TOKENS = ['{{date}}', '{{count}}', '{{query}}', '{{top_tags}}', '{{active_commitments}}'];
const ITEM_TOKENS = [
  '{{id}}', '{{createdAtIso}}', '{{kind}}', '{{tier}}', '{{status}}', '{{tags}}', '{{content}}',
  '{{sourceUrl}}', '{{urlTitle}}', '{{urlExcerpt}}', '{{dueAtIso}}',
];
const OUTPUT_MODES: Array<ExtractorTemplate['outputMode']> = ['clipboard', 'download_md', 'download_json', 'obsidian_uri'];

type Tab = 'extractors' | 'system';
type Draft = Pick<ExtractorTemplate, 'id' | 'name' | 'slug' | 'description' | 'outputMode' | 'preamble' | 'itemTemplate' | 'footer' | 'isDefault' | 'sortOrder'>;

function draftFrom(template: ExtractorTemplate): Draft {
  return {
    id: template.id, name: template.name, slug: template.slug, description: template.description,
    outputMode: template.outputMode, preamble: template.preamble, itemTemplate: template.itemTemplate,
    footer: template.footer, isDefault: template.isDefault, sortOrder: template.sortOrder,
  };
}

export function SettingsView({
  templates, settings, telemetry, onRefresh, notify,
}: {
  templates: ExtractorTemplate[];
  settings: Record<string, string>;
  telemetry: Telemetry | null;
  onRefresh: () => Promise<void>;
  notify: Notify;
}) {
  const [tab, setTab] = useState<Tab>('extractors');
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-[var(--border)] bg-[#0a0d10] px-3 py-2">
        {([['extractors', 'AI Extractors'], ['system', 'System & Backup']] as const).map(([key, label]) => (
          <button key={key} type="button" onClick={() => setTab(key)}
            className={cn('rounded px-2.5 py-1.5 text-[12.5px] font-medium',
              tab === key ? 'bg-[var(--surface-hover)] text-[var(--text)]' : 'text-[var(--hint)] hover:text-[var(--text)]')}>
            {label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-20 sm:pb-0">
        {tab === 'extractors'
          ? <ExtractorsTab templates={templates} onRefresh={onRefresh} notify={notify} />
          : <SystemTab settings={settings} telemetry={telemetry} onRefresh={onRefresh} notify={notify} />}
      </div>
    </div>
  );
}

function ExtractorsTab({ templates, onRefresh, notify }: {
  templates: ExtractorTemplate[];
  onRefresh: () => Promise<void>;
  notify: Notify;
}) {
  const [selectedId, setSelectedId] = useState<string>('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [preview, setPreview] = useState<CompiledExtraction | null>(null);
  const [busy, setBusy] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const focusField = useRef<'preamble' | 'itemTemplate' | 'footer'>('itemTemplate');
  const loadedKey = useRef('');
  const preambleRef = useRef<HTMLTextAreaElement>(null);
  const itemRef = useRef<HTMLTextAreaElement>(null);
  const footerRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const target = templates.find((template) => template.id === selectedId)
      ?? (!selectedId ? (templates.find((template) => template.isDefault) ?? templates[0]) : undefined);
    if (!target) return;
    if (!selectedId) { setSelectedId(target.id); return; }
    // Only reload the editor when the saved template actually changed; SSE refreshes must not eat unsaved edits.
    const key = `${target.id}:${target.updatedAt}`;
    if (loadedKey.current === key) return;
    loadedKey.current = key;
    setDraft(draftFrom(target));
  }, [templates, selectedId]);

  useEffect(() => {
    if (!selectedId) { setPreview(null); return; }
    let cancelled = false;
    setPreviewBusy(true);
    const timer = window.setTimeout(() => {
      extract({ templateId: selectedId, status: 'active' })
        .then((result) => { if (!cancelled) setPreview(result); })
        .catch(() => { if (!cancelled) setPreview(null); })
        .finally(() => { if (!cancelled) setPreviewBusy(false); });
    }, 260);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [selectedId, templates]);

  const insert = (token: string) => {
    if (!draft) return;
    const field = focusField.current;
    const ref = field === 'preamble' ? preambleRef : field === 'itemTemplate' ? itemRef : footerRef;
    const node = ref.current;
    const value = draft[field];
    if (!node) { setDraft({ ...draft, [field]: `${value}${token}` }); return; }
    const start = node.selectionStart ?? value.length;
    const end = node.selectionEnd ?? value.length;
    const next = `${value.slice(0, start)}${token}${value.slice(end)}`;
    setDraft({ ...draft, [field]: next });
    requestAnimationFrame(() => { node.focus(); node.setSelectionRange(start + token.length, start + token.length); });
  };

  const previewText = useMemo(() => {
    if (!preview) return '';
    return preview.text.length > 4000 ? `${preview.text.slice(0, 4000)}\n\n… (${preview.charCount} chars total)` : preview.text;
  }, [preview]);

  async function save(): Promise<void> {
    if (!draft) return;
    setBusy(true);
    try {
      await updateExtractor(draft.id, {
        name: draft.name, slug: draft.slug, description: draft.description, outputMode: draft.outputMode,
        preamble: draft.preamble, itemTemplate: draft.itemTemplate, footer: draft.footer,
        isDefault: draft.isDefault, sortOrder: draft.sortOrder,
      });
      notify('Extractor saved', 'success');
      await onRefresh();
    } catch (error) { notify(error instanceof Error ? error.message : 'Save failed', 'error'); }
    finally { setBusy(false); }
  }

  async function addNew(): Promise<void> {
    setBusy(true);
    try {
      const created = await createExtractor({
        name: 'New extractor', slug: `extractor-${Date.now().toString(36)}`,
        preamble: 'Today: {{date}} · {{count}} items\n\nActive commitments: {{active_commitments}}',
        itemTemplate: '[{{id}}|{{kind}}/{{tier}}] {{content}}', footer: '',
      });
      await onRefresh();
      loadedKey.current = '';
      setSelectedId(created.id);
      notify('Extractor created', 'success');
    } catch (error) { notify(error instanceof Error ? error.message : 'Create failed', 'error'); }
    finally { setBusy(false); }
  }

  async function remove(): Promise<void> {
    if (!draft) return;
    if (!window.confirm(`Delete extractor “${draft.name}”?`)) return;
    setBusy(true);
    try {
      await deleteExtractor(draft.id);
      setSelectedId('');
      await onRefresh();
      notify('Extractor deleted', 'success');
    } catch (error) { notify(error instanceof Error ? error.message : 'Delete failed', 'error'); }
    finally { setBusy(false); }
  }

  if (!draft) {
    return (
      <div className="p-4">
        <button type="button" onClick={() => void addNew()} className="flex items-center gap-1 rounded bg-[var(--emerald)] px-2.5 py-1.5 text-[12.5px] font-semibold text-[#05130d]"><Plus size={12} /> New extractor</button>
      </div>
    );
  }

  return (
    <div className="grid gap-3 p-3 lg:grid-cols-[240px_minmax(0,1fr)]">
      <div className="min-w-0">
        <div className="mb-2 flex items-center gap-1.5">
          <span className="text-[12px] font-semibold uppercase tracking-[0.16em] text-[var(--muted)]">Templates</span>
          <button type="button" onClick={() => void addNew()} title="New extractor" className="ml-auto rounded border border-[var(--border-strong)] p-1 text-[var(--hint)] hover:text-[var(--text)]"><Plus size={11} /></button>
        </div>
        <div className="space-y-1">
          {templates.map((template) => (
            <button key={template.id} type="button" onClick={() => setSelectedId(template.id)}
              className={cn('block w-full rounded border px-2 py-1.5 text-left',
                template.id === draft.id ? 'border-[var(--emerald)] bg-[var(--emerald-soft)]' : 'border-[var(--border)] hover:bg-[var(--surface-2)]')}>
              <span className="flex items-center gap-1.5 text-[13px] text-[var(--text)]">
                {template.isDefault ? <Sparkles size={10} className="text-[var(--emerald)]" /> : null}
                <span className="truncate">{template.name}</span>
              </span>
              <span className="mono block truncate text-[11px] text-[var(--muted)]">{template.slug} · {template.outputMode}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="min-w-0 space-y-2">
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="Name">
            <input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} className="w-full rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[12.5px] outline-none focus:border-[var(--emerald)]" />
          </Field>
          <Field label="Slug">
            <input value={draft.slug} onChange={(event) => setDraft({ ...draft, slug: event.target.value })} className="mono w-full rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[12.5px] outline-none focus:border-[var(--emerald)]" />
          </Field>
          <Field label="Output mode">
            <select value={draft.outputMode} onChange={(event) => setDraft({ ...draft, outputMode: event.target.value as Draft['outputMode'] })}
              className="w-full rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[12.5px] outline-none">
              {OUTPUT_MODES.map((mode) => <option key={mode} value={mode}>{mode}</option>)}
            </select>
          </Field>
          <Field label="Description">
            <input value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} className="w-full rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[12.5px] outline-none focus:border-[var(--emerald)]" />
          </Field>
        </div>

        <div className="rounded border border-[var(--border)] bg-[var(--surface)] p-2">
          <p className="mono mb-1 text-[11px] uppercase tracking-wider text-[var(--muted)]">Placeholders · click to insert at cursor</p>
          <div className="flex flex-wrap gap-1">
            {SYSTEM_TOKENS.map((token) => <Token key={token} token={token} onClick={() => insert(token)} />)}
          </div>
          <div className="mt-1 flex flex-wrap gap-1">
            {ITEM_TOKENS.map((token) => <Token key={token} token={token} onClick={() => insert(token)} />)}
          </div>
        </div>

        <Field label="Preamble (system prompt)">
          <textarea ref={preambleRef} value={draft.preamble} rows={5} dir="auto"
            onFocus={() => { focusField.current = 'preamble'; }}
            onChange={(event) => setDraft({ ...draft, preamble: event.target.value })}
            className="mono w-full resize-y rounded border border-[var(--border)] bg-[#0b0f12] p-2.5 text-[13px] leading-relaxed outline-none focus:border-[var(--emerald)]" />
        </Field>
        <Field label="Item template">
          <textarea ref={itemRef} value={draft.itemTemplate} rows={5} dir="auto"
            onFocus={() => { focusField.current = 'itemTemplate'; }}
            onChange={(event) => setDraft({ ...draft, itemTemplate: event.target.value })}
            className="mono w-full resize-y rounded border border-[var(--border)] bg-[#0b0f12] p-2.5 text-[13px] leading-relaxed outline-none focus:border-[var(--emerald)]" />
        </Field>
        <Field label="Footer">
          <textarea ref={footerRef} value={draft.footer} rows={3} dir="auto"
            onFocus={() => { focusField.current = 'footer'; }}
            onChange={(event) => setDraft({ ...draft, footer: event.target.value })}
            className="mono w-full resize-y rounded border border-[var(--border)] bg-[#0b0f12] p-2.5 text-[13px] leading-relaxed outline-none focus:border-[var(--emerald)]" />
        </Field>

        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-[12px] text-[var(--hint)]">
            <input type="checkbox" checked={draft.isDefault} onChange={(event) => setDraft({ ...draft, isDefault: event.target.checked })} className="accent-[var(--emerald)]" />
            Default template
          </label>
          <button type="button" onClick={() => void save()} disabled={busy}
            className="flex items-center gap-1 rounded bg-[var(--emerald)] px-2.5 py-1.5 text-[12px] font-semibold text-[#05130d] disabled:opacity-40">
            {busy ? <LoaderCircle size={11} className="animate-spin" /> : <Save size={11} />} Save
          </button>
          <button type="button" onClick={() => void remove()} disabled={busy || templates.length <= 1}
            className="flex items-center gap-1 rounded border border-[var(--rose)]/50 px-2 py-1.5 text-[12px] text-[var(--rose)] disabled:opacity-40">
            <Trash2 size={11} /> Delete
          </button>
          <span className="mono ml-auto text-[11.5px] text-[var(--muted)]">
            {previewBusy ? 'compiling…' : preview ? `${preview.captureCount} captures · ${preview.charCount} chars · ~${preview.estimatedTokens} tokens` : 'no preview'}
          </span>
        </div>

        <div>
          <p className="mono mb-1 text-[11px] uppercase tracking-wider text-[var(--muted)]">Live preview · active captures</p>
          <pre dir="auto" className="mono max-h-56 overflow-auto whitespace-pre-wrap rounded border border-[var(--border)] bg-[#0b0f12] p-2.5 text-[13px] leading-relaxed text-[var(--hint)]">
            {previewText || 'Preview appears once the template is saved.'}
          </pre>
        </div>
      </div>
    </div>
  );
}

function SystemTab({ settings, telemetry, onRefresh, notify }: {
  settings: Record<string, string>;
  telemetry: Telemetry | null;
  onRefresh: () => Promise<void>;
  notify: Notify;
}) {
  const [draft, setDraft] = useState<Record<string, string>>(settings);
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(settings), [settings]);

  const set = (key: string, value: string) => setDraft((current) => ({ ...current, [key]: value }));

  async function save(): Promise<void> {
    setBusy(true);
    try {
      await updateSettings({
        owner_timezone: draft.owner_timezone ?? 'UTC',
        active_commitment_cap: Number(draft.active_commitment_cap ?? 5),
        floor_max_snoozes: Number(draft.floor_max_snoozes ?? 2),
        trash_retention_days: Number(draft.trash_retention_days ?? 30),
        digest_enabled: draft.digest_enabled === 'true',
        digest_time: draft.digest_time ?? '07:55',
        obsidian_vault: draft.obsidian_vault ?? '',
        obsidian_folder: draft.obsidian_folder ?? 'Inbox/Blinko',
      });
      notify('Settings saved', 'success');
      await onRefresh();
    } catch (error) { notify(error instanceof Error ? error.message : 'Save failed', 'error'); }
    finally { setBusy(false); }
  }

  async function run(action: 'rebuild_fts' | 'vacuum' | 'empty_trash'): Promise<void> {
    if (action === 'empty_trash' && !window.confirm('Permanently delete every trashed capture?')) return;
    setBusy(true);
    try {
      const result = await maintenance(action);
      notify(`${action.replace('_', ' ')}: ${JSON.stringify(result)}`, 'success');
      await onRefresh();
    } catch (error) { notify(error instanceof Error ? error.message : 'Maintenance failed', 'error'); }
    finally { setBusy(false); }
  }

  async function importFile(file: File): Promise<void> {
    try {
      const payload = JSON.parse(await file.text()) as unknown;
      const result = await importBackup(payload);
      notify(`Imported ${result.imported} captures`, 'success');
      await onRefresh();
    } catch (error) { notify(error instanceof Error ? error.message : 'Import failed', 'error'); }
  }

  return (
    <div className="grid gap-3 p-3 lg:grid-cols-2">
      <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
        <h3 className="mb-2 text-[12.5px] font-semibold uppercase tracking-[0.16em] text-[var(--hint)]">Hard constraints & schedule</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="Owner timezone">
            <input value={draft.owner_timezone ?? ''} onChange={(event) => set('owner_timezone', event.target.value)} placeholder="Asia/Tehran" className="mono w-full rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[12.5px] outline-none focus:border-[var(--emerald)]" />
          </Field>
          <Field label="Active commitment cap">
            <input type="number" min={1} value={draft.active_commitment_cap ?? '5'} onChange={(event) => set('active_commitment_cap', event.target.value)} className="mono w-full rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[12.5px] outline-none focus:border-[var(--emerald)]" />
          </Field>
          <Field label="Floor max snoozes">
            <input type="number" min={0} value={draft.floor_max_snoozes ?? '2'} onChange={(event) => set('floor_max_snoozes', event.target.value)} className="mono w-full rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[12.5px] outline-none focus:border-[var(--emerald)]" />
          </Field>
          <Field label="Trash retention (days)">
            <input type="number" min={1} value={draft.trash_retention_days ?? '30'} onChange={(event) => set('trash_retention_days', event.target.value)} className="mono w-full rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[12.5px] outline-none focus:border-[var(--emerald)]" />
          </Field>
          <Field label="Digest time">
            <input type="time" value={draft.digest_time ?? '07:55'} onChange={(event) => set('digest_time', event.target.value)} className="mono w-full rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[12.5px] outline-none focus:border-[var(--emerald)]" />
          </Field>
          <label className="mt-4 flex items-center gap-1.5 text-[12px] text-[var(--hint)]">
            <input type="checkbox" checked={draft.digest_enabled === 'true'} onChange={(event) => set('digest_enabled', event.target.checked ? 'true' : 'false')} className="accent-[var(--emerald)]" />
            Daily digest
          </label>
          <Field label="Obsidian vault">
            <input value={draft.obsidian_vault ?? ''} onChange={(event) => set('obsidian_vault', event.target.value)} className="w-full rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[12.5px] outline-none focus:border-[var(--emerald)]" />
          </Field>
          <Field label="Obsidian folder">
            <input value={draft.obsidian_folder ?? ''} onChange={(event) => set('obsidian_folder', event.target.value)} className="w-full rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[12.5px] outline-none focus:border-[var(--emerald)]" />
          </Field>
        </div>
        <button type="button" onClick={() => void save()} disabled={busy}
          className="mt-3 flex items-center gap-1 rounded bg-[var(--emerald)] px-2.5 py-1.5 text-[12px] font-semibold text-[#05130d] disabled:opacity-40">
          {busy ? <LoaderCircle size={11} className="animate-spin" /> : <Save size={11} />} Save settings
        </button>
      </section>

      <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
        <h3 className="mb-2 text-[12.5px] font-semibold uppercase tracking-[0.16em] text-[var(--hint)]">Footprint</h3>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Stat icon={<HardDrive size={11} />} label="DB" value={`${telemetry?.dbSizeMb ?? 0} MB`} />
          <Stat icon={<Database size={11} />} label="RSS" value={`${telemetry?.rssMb ?? 0} MB`} />
          <Stat label="Heap" value={`${telemetry?.heapUsedMb ?? 0} MB`} />
          <Stat label="Logs" value={String(telemetry?.logCount ?? 0)} />
          <Stat label="Commitments" value={`${telemetry?.activeCommitments ?? 0}/${telemetry?.commitmentCap ?? 0}`} />
          <Stat label="Trash" value={String(telemetry?.trashCount ?? 0)} />
        </div>
        <p className="mono mt-2 text-[11.5px] text-[var(--muted)]">
          {telemetry ? plural(telemetry.tags.length, 'tag') : '0 tags'} · {(telemetry?.settings.digest_enabled === 'true') ? 'digest on' : 'digest off'}
        </p>
      </section>

      <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
        <h3 className="mb-2 text-[12.5px] font-semibold uppercase tracking-[0.16em] text-[var(--hint)]">Maintenance</h3>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" onClick={() => void run('rebuild_fts')} disabled={busy} className="rounded border border-[var(--border)] px-2 py-1.5 text-[12px] text-[var(--hint)] hover:text-[var(--text)] disabled:opacity-40">Rebuild FTS</button>
          <button type="button" onClick={() => void run('vacuum')} disabled={busy} className="rounded border border-[var(--border)] px-2 py-1.5 text-[12px] text-[var(--hint)] hover:text-[var(--text)] disabled:opacity-40">VACUUM</button>
          <button type="button" onClick={() => void run('empty_trash')} disabled={busy} className="rounded border border-[var(--rose)]/50 px-2 py-1.5 text-[12px] text-[var(--rose)] disabled:opacity-40">Empty trash</button>
        </div>
      </section>

      <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
        <h3 className="mb-2 text-[12.5px] font-semibold uppercase tracking-[0.16em] text-[var(--hint)]">Export & restore</h3>
        <div className="flex flex-wrap gap-1.5">
          <a href="/api/export?format=json" className="flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1.5 text-[12px] text-[var(--hint)] hover:text-[var(--text)]"><Download size={11} /> JSON</a>
          <a href="/api/export?format=md" className="flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1.5 text-[12px] text-[var(--hint)] hover:text-[var(--text)]"><Download size={11} /> Markdown</a>
          <label className="flex cursor-pointer items-center gap-1 rounded border border-[var(--border)] px-2 py-1.5 text-[12px] text-[var(--hint)] hover:text-[var(--text)]">
            <Upload size={11} /> Import JSON
            <input type="file" accept="application/json,.json" className="hidden" onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void importFile(file);
              event.target.value = '';
            }} />
          </label>
          <span className="mono ml-auto self-center text-[11px] text-[var(--muted)]"><FileInput size={10} className="inline" /> v3 backup</span>
        </div>
      </section>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-0.5 block text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--muted)]">{label}</span>
      {children}
    </label>
  );
}

function Token({ token, onClick }: { token: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="mono rounded border border-[var(--border)] px-1 py-0.5 text-[11px] text-[var(--hint)] hover:border-[var(--emerald)] hover:text-[var(--emerald)]">{token}</button>
  );
}

function Stat({ icon, label, value }: { icon?: React.ReactNode; label: string; value: string }) {
  return (
    <div className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5">
      <span className="mono flex items-center gap-1 text-[11px] uppercase tracking-wider text-[var(--muted)]">{icon}{label}</span>
      <span className="mono mt-0.5 block text-[13.5px] text-[var(--text)]">{value}</span>
    </div>
  );
}
