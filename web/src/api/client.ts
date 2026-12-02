import type {
  BulkAction, CompiledExtraction, Capture, CapturePage, CapturePatch, Commitments, ExtractorTemplate,
  ManualCaptureInput, PatchPreview, PipelineResult, ReminderAction, Telemetry,
} from '../types/capture';

export class ApiError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetch(path, { ...init, headers, cache: 'no-store' });
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const payload = (await response.json()) as { error?: string };
      if (payload.error) message = payload.error;
    } catch { /* keep fallback */ }
    throw new ApiError(message, response.status);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

function query(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const serialized = search.toString();
  return serialized ? `?${serialized}` : '';
}

export const getMe = (): Promise<{ authenticated: boolean }> => request('/auth/me');
export const loginWithCode = (code: string): Promise<{ authenticated: boolean }> =>
  request('/auth/code', { method: 'POST', body: JSON.stringify({ code }) });
export const logout = (): Promise<void> => request('/auth/logout', { method: 'POST' });

export function getCaptures(filters: {
  q?: string; kind?: string; tier?: string; status?: string; tag?: string; sort?: string; order?: string;
  limit?: number; offset?: number;
} = {}): Promise<CapturePage> {
  return request(`/api/captures${query({
    q: filters.q, kind: filters.kind, tier: filters.tier, status: filters.status ?? 'active', tag: filters.tag,
    sort: filters.sort, order: filters.order, limit: filters.limit ?? 100, offset: filters.offset,
  })}`);
}

export const getCapture = (id: string): Promise<Capture> => request(`/api/captures/${encodeURIComponent(id)}`);
export const createAutoCapture = (content: string, skipUrlFetch = false): Promise<PipelineResult> =>
  request('/api/captures', { method: 'POST', body: JSON.stringify({ mode: 'auto', content, skipUrlFetch }) });
export const createManualCapture = (input: ManualCaptureInput): Promise<PipelineResult> =>
  request('/api/captures', { method: 'POST', body: JSON.stringify({ mode: 'manual', ...input }) });
export const createBatch = (text: string, delimiter = '\n\n'): Promise<{ created: number; captures: Capture[] }> =>
  request('/api/captures/batch', { method: 'POST', body: JSON.stringify({ text, delimiter }) });
export const mergeCaptures = (survivorId: string, absorbIds: string[], mergedContent?: string): Promise<Capture> =>
  request('/api/captures/merge', { method: 'POST', body: JSON.stringify({ survivorId, absorbIds, mergedContent }) });
export const bulkAction = (ids: string[], action: BulkAction): Promise<{ affected: number }> =>
  request('/api/captures/bulk', { method: 'POST', body: JSON.stringify({ ids, action }) });
export const updateCapture = (id: string, patch: CapturePatch): Promise<Capture> =>
  request(`/api/captures/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) });
export const deleteCapture = (id: string, permanent = false): Promise<{ deleted: boolean }> =>
  request(`/api/captures/${encodeURIComponent(id)}${permanent ? '?permanent=true' : ''}`, { method: 'DELETE' });
export const restoreCapture = (id: string): Promise<{ restored: boolean }> =>
  request(`/api/captures/${encodeURIComponent(id)}/restore`, { method: 'POST' });
export const reminderAction = (id: string, action: ReminderAction): Promise<Capture> =>
  request(`/api/captures/${encodeURIComponent(id)}/reminder/action`, { method: 'POST', body: JSON.stringify({ action }) });
export const fetchUrl = (id: string, url?: string): Promise<Capture> =>
  request(`/api/captures/${encodeURIComponent(id)}/fetch-url`, { method: 'POST', body: JSON.stringify(url ? { url } : {}) });

export const getCommitments = (): Promise<Commitments> => request('/api/commitments');

export const getExtractors = (): Promise<{ templates: ExtractorTemplate[] }> => request('/api/extractors');
export const createExtractor = (input: Partial<ExtractorTemplate> & { name: string; slug: string }): Promise<ExtractorTemplate> =>
  request('/api/extractors', { method: 'POST', body: JSON.stringify(input) });
export const updateExtractor = (id: string, input: Partial<ExtractorTemplate>): Promise<ExtractorTemplate> =>
  request(`/api/extractors/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) });
export const deleteExtractor = (id: string): Promise<{ deleted: boolean }> =>
  request(`/api/extractors/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const extract = (input: {
  templateId?: string; captureIds?: string[]; q?: string; kind?: string; tier?: string; status?: string; tag?: string;
}): Promise<CompiledExtraction> => request('/api/extract', { method: 'POST', body: JSON.stringify(input) });

export const previewPatch = (raw: string): Promise<PatchPreview> =>
  request('/api/patch/preview', { method: 'POST', body: JSON.stringify({ raw }) });
export const applyPatch = (raw: string, selectedIds?: string[]): Promise<{
  affected: number; merges: number; created: number; warnings: string[]; activeCommitments: number; cap: number;
}> => request('/api/patch/apply', { method: 'POST', body: JSON.stringify({ raw, selectedIds }) });

export const getSettings = (): Promise<{ settings: Record<string, string> }> => request('/api/settings');
export const updateSettings = (settings: Record<string, string | number | boolean>): Promise<{ settings: Record<string, string> }> =>
  request('/api/settings', { method: 'PATCH', body: JSON.stringify(settings) });
export const maintenance = (action: 'rebuild_fts' | 'vacuum' | 'empty_trash'): Promise<Record<string, unknown>> =>
  request('/api/system/maintenance', { method: 'POST', body: JSON.stringify({ action }) });
export const importBackup = (payload: unknown): Promise<{ imported: number }> =>
  request('/api/import/json', { method: 'POST', body: JSON.stringify(payload) });

export const getTelemetry = (): Promise<Telemetry> => request('/api/telemetry');
export const exportUrl = (format: 'json' | 'md', includeTrash = false): string =>
  `/api/export?format=${format}${includeTrash ? '&includeTrash=true' : ''}`;

const EVENT_TYPES = [
  'capture.created', 'capture.updated', 'capture.deleted', 'capture.restored', 'capture.bulk',
  'reminder.updated', 'telemetry.updated',
];

export function openEvents(onEvent: (type: string, data: unknown) => void): () => void {
  const source = new EventSource('/api/events');
  for (const type of EVENT_TYPES) {
    source.addEventListener(type, (event) => {
      try { onEvent(type, JSON.parse((event as MessageEvent).data)); }
      catch { onEvent(type, null); }
    });
  }
  return () => source.close();
}
