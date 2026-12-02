export type CaptureKind = 'log' | 'commitment';
export type CaptureTier = 'floor' | 'bet';
export type CaptureStatus = 'active' | 'done' | 'dropped' | 'archived';
export type ReminderState = 'pending' | 'notified' | 'done' | 'killed';
export type ViewMode = 'log' | 'commitments' | 'settings';
export type CaptureSort = 'recent' | 'relevance' | 'updated' | 'due';

export interface Reminder {
  captureId: string;
  dueAt: number;
  snoozeCount: number;
  recurrence: string | null;
  state: ReminderState;
  lastNotifiedAt: number | null;
}

export interface Capture {
  id: string;
  content: string;
  kind: CaptureKind;
  tier: CaptureTier | null;
  status: CaptureStatus;
  isPinned: boolean;
  sourceUrl: string | null;
  urlTitle: string | null;
  urlExcerpt: string | null;
  deletedAt: number | null;
  tags: string[];
  reminder: Reminder | null;
  createdAt: number;
  updatedAt: number;
  snippet?: string;
}

export interface CapturePage {
  captures: Capture[];
  total: number;
}

export interface Commitments {
  active: Capture[];
  floor: Capture[];
  bet: Capture[];
  overdueCount: number;
  cap: number;
  floorMaxSnoozes: number;
}

export interface ExtractorTemplate {
  id: string;
  name: string;
  slug: string;
  description: string;
  outputMode: 'clipboard' | 'download_md' | 'download_json' | 'obsidian_uri';
  preamble: string;
  itemTemplate: string;
  footer: string;
  isDefault: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface Telemetry {
  rssMb: number;
  heapUsedMb: number;
  dbSizeMb: number;
  logCount: number;
  activeCommitments: number;
  commitmentCap: number;
  trashCount: number;
  tags: Array<{ name: string; count: number }>;
  settings: Record<string, string>;
}

export interface PipelineResult {
  capture?: Capture;
  kind: CaptureKind;
  tier: CaptureTier | null;
  reminderDueAt: number | null;
  capFallback: boolean;
  activeCount: number;
  cap: number;
}

export interface ManualCaptureInput {
  content: string;
  kind: CaptureKind;
  tier?: CaptureTier | null;
  status?: CaptureStatus;
  isPinned?: boolean;
  tags: string[];
  sourceUrl?: string | null;
  urlTitle?: string | null;
  urlExcerpt?: string | null;
  createdAt?: number;
  reminderDueAt?: number | null;
  recurrence?: string | null;
  fetchUrl?: boolean;
}

export interface CapturePatch {
  content?: string;
  kind?: CaptureKind;
  tier?: CaptureTier | null;
  status?: CaptureStatus;
  isPinned?: boolean;
  touch?: boolean;
  tags?: string[];
  sourceUrl?: string | null;
  urlTitle?: string | null;
  urlExcerpt?: string | null;
  createdAt?: number;
  reminder?: { dueAt: number; state?: ReminderState; snoozeCount?: number; recurrence?: string | null } | null;
}

export type BulkAction =
  | { type: 'kind'; value: CaptureKind }
  | { type: 'tier'; value: CaptureTier }
  | { type: 'status'; value: CaptureStatus }
  | { type: 'isPinned'; value: boolean }
  | { type: 'addTags'; value: string[] }
  | { type: 'removeTags'; value: string[] }
  | { type: 'trash' }
  | { type: 'restore' };

export type ReminderAction = 'done' | 'snooze1' | 'snooze4' | 'tomorrow' | 'week' | 'drop';

export interface CompiledExtraction {
  text: string;
  captureCount: number;
  charCount: number;
  estimatedTokens: number;
  obsidianUri?: string;
  template: ExtractorTemplate;
}

export interface PatchDiff {
  id: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

export interface PatchPreview {
  diffs: PatchDiff[];
  warnings: string[];
  errors: string[];
  updateCount: number;
  mergeCount: number;
  newCount: number;
  newItems: Array<{ key: string; content: string; kind: string; tier: string | null; tags: string[] }>;
  cap: number;
  activeCommitments: number;
  projectedActive: number;
}
