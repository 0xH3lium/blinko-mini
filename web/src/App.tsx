import { useCallback, useEffect, useRef, useState } from 'react';
import { LoaderCircle, Plus } from 'lucide-react';
import { TopBar } from './components/TopBar';
import { LoginGate } from './components/LoginGate';
import { Inspector } from './components/Inspector';
import { CaptureModal } from './components/CaptureModal';
import { ExtractModal } from './components/ExtractModal';
import { PatchImportModal } from './components/PatchImportModal';
import { CommandPalette } from './components/CommandPalette';
import { ConfirmDialog } from './components/ConfirmDialog';
import { Toast } from './components/Toast';
import { LogView } from './views/LogView';
import { CommitmentsView } from './views/CommitmentsView';
import { SettingsView } from './views/SettingsView';
import {
  bulkAction, deleteCapture, fetchUrl, getCapture, getCaptures, getCommitments, getExtractors,
  getMe, getSettings, getTelemetry, logout, maintenance, openEvents, reminderAction, restoreCapture,
  updateCapture,
} from './api/client';
import type {
  BulkAction, Capture, CapturePage, CapturePatch, CaptureSort, CaptureStatus, Commitments,
  ExtractorTemplate, PipelineResult, ReminderAction, Telemetry, ViewMode,
} from './types/capture';
import type { Notify, ToastAction, ToastTone } from './types/ui';

interface ToastState { id: number; message: string; tone: ToastTone; action?: ToastAction }
type CaptureModalMode = 'quick' | 'commitment' | 'batch';

export default function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [view, setView] = useState<ViewMode>('log');
  const [page, setPage] = useState<CapturePage | null>(null);
  const [trashPage, setTrashPage] = useState<CapturePage | null>(null);
  const [commitments, setCommitments] = useState<Commitments | null>(null);
  const [templates, setTemplates] = useState<ExtractorTemplate[]>([]);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Capture | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [captureMode, setCaptureMode] = useState<CaptureModalMode>('quick');
  const [extractOpen, setExtractOpen] = useState(false);
  const [extractScope, setExtractScope] = useState<{ captureIds?: string[]; q?: string; templateId?: string }>({});
  const [patchOpen, setPatchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<CaptureStatus | 'all'>('active');
  const [sort, setSort] = useState<CaptureSort>('recent');
  const [trashMode, setTrashMode] = useState(false);
  const [limit, setLimit] = useState(100);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [connected, setConnected] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false);
  const refreshTimer = useRef<number | null>(null);

  const notify = useCallback<Notify>((message, tone = 'info', action) => {
    setToast({ id: Date.now(), message, tone, action });
  }, []);

  const refreshLog = useCallback(async () => {
    if (!authed) return;
    const result = await getCaptures({
      q: trashMode ? 'is:trash' : (query || undefined),
      status: trashMode ? 'all' : status,
      sort: trashMode ? 'recent' : sort,
      limit,
    });
    if (trashMode) setTrashPage(result); else setPage(result);
  }, [authed, trashMode, query, status, sort, limit]);

  const refreshCommitments = useCallback(async () => {
    if (!authed) return;
    setCommitments(await getCommitments());
  }, [authed]);

  const refreshMeta = useCallback(async () => {
    if (!authed) return;
    const [templatesResult, settingsResult, telemetryResult] = await Promise.all([getExtractors(), getSettings(), getTelemetry()]);
    setTemplates(templatesResult.templates);
    setSettings(settingsResult.settings);
    setTelemetry(telemetryResult);
  }, [authed]);

  const refreshDetail = useCallback(async () => {
    if (!selectedId) return;
    try { setDetail(await getCapture(selectedId)); }
    catch { setDetail(null); setSelectedId(null); setInspectorOpen(false); }
  }, [selectedId]);

  const refreshAll = useCallback(async () => {
    try {
      await Promise.all([refreshLog(), refreshCommitments(), refreshMeta(), refreshDetail()]);
    } catch (error) {
      if (error instanceof Error && 'status' in error && (error as { status: number }).status === 401) { setAuthed(false); return; }
      notify(error instanceof Error ? error.message : 'Refresh failed', 'error');
    }
  }, [refreshLog, refreshCommitments, refreshMeta, refreshDetail, notify]);

  const refreshRef = useRef(refreshAll);
  refreshRef.current = refreshAll;

  useEffect(() => { getMe().then((result) => setAuthed(result.authenticated)).catch(() => setAuthed(false)); }, []);
  useEffect(() => { if (authed) void refreshAll(); }, [authed, refreshAll]);

  // SSE: refresh the small dataset instead of patching five local caches.
  useEffect(() => {
    if (!authed) return;
    const schedule = () => {
      if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
      refreshTimer.current = window.setTimeout(() => { void refreshRef.current(); }, 200);
    };
    const close = openEvents((type) => {
      setConnected(true);
      if (type === 'capture.created' || type === 'capture.updated' || type === 'capture.deleted'
        || type === 'capture.restored' || type === 'capture.bulk' || type === 'reminder.updated'
        || type === 'telemetry.updated') schedule();
    });
    setConnected(true);
    return () => { close(); if (refreshTimer.current) window.clearTimeout(refreshTimer.current); setConnected(false); };
  }, [authed]);

  useEffect(() => {
    if (!authed) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      const typing = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setPaletteOpen(true); return; }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'm') { event.preventDefault(); setCaptureMode('quick'); setCaptureOpen(true); return; }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'e') {
        event.preventDefault();
        setExtractScope({ captureIds: selectedId ? [selectedId] : undefined, q: query || undefined });
        setExtractOpen(true);
        return;
      }
      if (event.altKey && /^[1-3]$/.test(event.key)) {
        event.preventDefault();
        setView((['log', 'commitments', 'settings'] as const)[Number(event.key) - 1]!);
        return;
      }
      if (typing) return;
      if (event.key === '/') { event.preventDefault(); setPaletteOpen(true); }
      else if (event.key === 'Escape') { setInspectorOpen(false); setPaletteOpen(false); setCaptureOpen(false); setExtractOpen(false); setPatchOpen(false); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [authed, selectedId, query]);

  const openCapture = useCallback((mode: CaptureModalMode) => { setCaptureMode(mode); setCaptureOpen(true); }, []);

  const selectCapture = useCallback(async (capture: Capture) => {
    setSelectedId(capture.id);
    setInspectorOpen(true);
    try { setDetail(await getCapture(capture.id)); }
    catch (error) { notify(error instanceof Error ? error.message : 'Could not load capture', 'error'); }
  }, [notify]);

  const handlePatch = useCallback(async (id: string, patch: CapturePatch) => {
    try { await updateCapture(id, patch); await refreshAll(); }
    catch (error) { notify(error instanceof Error ? error.message : 'Save failed', 'error'); }
  }, [refreshAll, notify]);

  const handleBulk = useCallback(async (ids: string[], action: BulkAction) => {
    try {
      const result = await bulkAction(ids, action);
      if (action.type !== 'trash' && action.type !== 'restore') notify(`${result.affected} captures updated`, 'success');
      await refreshAll();
    } catch (error) { notify(error instanceof Error ? error.message : 'Bulk action failed', 'error'); }
  }, [refreshAll, notify]);

  const handleReminder = useCallback(async (id: string, action: ReminderAction) => {
    try { await reminderAction(id, action); await refreshAll(); }
    catch (error) { notify(error instanceof Error ? error.message : 'Reminder update failed', 'error'); }
  }, [refreshAll, notify]);

  const handleDelete = useCallback(async (id: string) => {
    try {
      await deleteCapture(id);
      setConfirmDelete(null);
      if (selectedId === id) { setSelectedId(null); setDetail(null); setInspectorOpen(false); }
      notify('Moved to trash', 'success', { label: 'Undo', run: () => { void restoreCapture(id).then(refreshAll).catch(() => undefined); } });
      await refreshAll();
    } catch (error) { notify(error instanceof Error ? error.message : 'Delete failed', 'error'); }
  }, [selectedId, refreshAll, notify]);

  const handleRestore = useCallback(async (id: string) => {
    try { await restoreCapture(id); notify('Restored', 'success'); await refreshAll(); }
    catch (error) { notify(error instanceof Error ? error.message : 'Restore failed', 'error'); }
  }, [refreshAll, notify]);

  const handleCreated = useCallback(async (result: PipelineResult) => {
    await refreshAll();
    if (result.capture) { setSelectedId(result.capture.id); setDetail(result.capture); }
  }, [refreshAll]);

  const handleFetchUrl = useCallback(async (id: string) => {
    await fetchUrl(id);
    notify('Article re-fetched', 'success');
    await refreshAll();
  }, [refreshAll, notify]);

  if (authed === null) {
    return <div className="flex h-full items-center justify-center text-[var(--muted)]"><LoaderCircle className="animate-spin" size={18} /></div>;
  }
  if (!authed) return <LoginGate onAuthed={() => setAuthed(true)} />;

  const captures = (trashMode ? trashPage : page)?.captures ?? [];
  const total = (trashMode ? trashPage : page)?.total ?? 0;
  const activeCommitments = commitments?.active.length ?? 0;
  const cap = commitments?.cap ?? Number(settings.active_commitment_cap ?? 5) ?? 5;
  const floorMaxSnoozes = commitments?.floorMaxSnoozes ?? Number(settings.floor_max_snoozes ?? 2) ?? 2;
  const allTags = (telemetry?.tags ?? []).map((item) => item.name);

  return (
    <div className="app-shell">
      <TopBar
        view={view} onView={setView} onSearch={() => setPaletteOpen(true)}
        onCapture={openCapture}
        onExtract={() => { setExtractScope({ captureIds: selectedId ? [selectedId] : undefined, q: query || undefined }); setExtractOpen(true); }}
        onPatchImport={() => setPatchOpen(true)}
        onLogout={() => void logout().catch(() => undefined).finally(() => { setAuthed(false); setPage(null); setTrashPage(null); setDetail(null); })}
        connected={connected} activeCommitments={activeCommitments} cap={cap} overdueCount={commitments?.overdueCount ?? 0}
      />

      <main className="relative min-h-0 flex-1 bg-[#090b0d]">
        {view === 'log' ? (
          <LogView
            captures={captures} total={total} query={query} onQuery={(next) => { setQuery(next); setTrashMode(false); }}
            status={status} onStatus={setStatus} sort={sort} onSort={setSort}
            trashMode={trashMode} onTrashMode={(value) => { setTrashMode(value); if (value) { setQuery(''); setStatus('all'); } else setStatus('active'); }}
            selectedId={selectedId} onSelect={(capture) => void selectCapture(capture)}
            onBulk={(ids, action) => void handleBulk(ids, action)}
            onDelete={(capture) => setConfirmDelete(capture.id)}
            onRestore={(id) => void handleRestore(id)}
            onEmptyTrash={() => setConfirmEmptyTrash(true)}
            onPin={(capture) => void handlePatch(capture.id, { isPinned: !capture.isPinned })}
            onDone={(capture) => void handlePatch(capture.id, { status: 'done' })}
            onExtract={(ids) => { setExtractScope({ captureIds: ids, q: ids?.length ? undefined : query || undefined }); setExtractOpen(true); }}
            onLoadMore={() => setLimit((current) => current + 100)}
            hasMore={total > captures.length}
            notify={notify}
          />
        ) : null}

        {view === 'commitments' ? (
          <CommitmentsView
            commitments={commitments} onSelect={(capture) => void selectCapture(capture)}
            onReminderAction={(id, action) => void handleReminder(id, action)}
            onAdd={() => openCapture('commitment')} notify={notify}
          />
        ) : null}

        {view === 'settings' ? (
          <SettingsView templates={templates} settings={settings} telemetry={telemetry} onRefresh={refreshAll} notify={notify} />
        ) : null}
      </main>

      <button type="button" onClick={() => openCapture('quick')} aria-label="New capture"
        className="fixed bottom-5 right-4 z-30 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--emerald)] text-[#05130d] shadow-lg shadow-black/40 sm:hidden">
        <Plus size={20} />
      </button>

      <Inspector
        open={inspectorOpen} detail={detail} allTags={allTags} floorMaxSnoozes={floorMaxSnoozes}
        onPatch={handlePatch} onClose={() => setInspectorOpen(false)}
        onDelete={(id) => setConfirmDelete(id)} onRestore={(id) => void handleRestore(id)}
        onFetchUrl={handleFetchUrl} onExtract={(ids) => { setExtractScope({ captureIds: ids }); setExtractOpen(true); }}
        onReminderAction={(id, action) => void handleReminder(id, action)} notify={notify}
      />

      <CommandPalette
        open={paletteOpen} onClose={() => setPaletteOpen(false)} onSelect={(capture) => void selectCapture(capture)}
        onCapture={(mode) => openCapture(mode)} onView={setView}
        onExtract={() => { setExtractScope({ captureIds: selectedId ? [selectedId] : undefined, q: query || undefined }); setExtractOpen(true); }}
        onPatchImport={() => setPatchOpen(true)} selectedId={selectedId}
      />

      <CaptureModal
        open={captureOpen} initialMode={captureMode} tags={allTags}
        activeCommitments={activeCommitments} cap={cap} notify={notify}
        onClose={() => setCaptureOpen(false)} onCreated={(result) => void handleCreated(result)}
      />

      <ExtractModal
        open={extractOpen} onClose={() => setExtractOpen(false)} templates={templates}
        captureIds={extractScope.captureIds} query={extractScope.q} initialTemplateId={extractScope.templateId} notify={notify}
      />

      <PatchImportModal open={patchOpen} onClose={() => setPatchOpen(false)} notify={notify} onApplied={refreshAll} />

      <ConfirmDialog open={confirmDelete !== null} title="Move to trash?"
        description="Soft-delete keeps the capture restorable until the trash retention period expires."
        confirmLabel="Move to trash" danger onCancel={() => setConfirmDelete(null)}
        onConfirm={() => { if (confirmDelete) void handleDelete(confirmDelete); }} />

      <ConfirmDialog open={confirmEmptyTrash} title="Empty trash permanently?"
        description="Every soft-deleted capture will be erased. This cannot be undone."
        confirmLabel="Empty Trash" danger onCancel={() => setConfirmEmptyTrash(false)}
        onConfirm={() => {
          setConfirmEmptyTrash(false);
          void maintenance('empty_trash').then(() => { notify('Trash emptied', 'success'); void refreshAll(); })
            .catch((error: unknown) => notify(error instanceof Error ? error.message : 'Could not empty trash', 'error'));
        }} />

      {toast ? <Toast key={toast.id} message={toast.message} tone={toast.tone} action={toast.action} onDismiss={() => setToast(null)} /> : null}
    </div>
  );
}
