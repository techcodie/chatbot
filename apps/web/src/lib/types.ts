import type { Appearance, QuickButton, UploadProgressEvent, VoiceEngineSetting, VoiceLang } from '@sutra/shared';

/** Shapes returned by the dashboard API (apps/api/src/routes/dashboard.ts and leads.ts). */

export interface Me {
  user: { id: string; email: string; name: string };
  workspace: { id: string; name: string; isSample: boolean; retentionDays: number; quota: number } | null;
  bots: { id: string; name: string; slug: string }[];
}

export interface BotSettings {
  appearance: Appearance;
  /** engine 'server': "Keep voice on this server" (no browser speech service for visitors). */
  voice: { lang: VoiceLang; handsFree: boolean; enabled: boolean; engine?: VoiceEngineSetting };
  contact: { enabled: boolean; prompt: string; notifyEmail: string };
  quickButtons: QuickButton[];
  suggestions: string[];
  synonyms: string;
}

export interface Bot {
  id: string;
  name: string;
  slug: string;
  publishableKey: string;
  allowedDomains: string[];
  settings: BotSettings;
  createdAt: string;
}

export interface Doc {
  id: string;
  title: string;
  categoryId: string | null;
  originalName: string | null;
  sourceUrl: string | null;
  isLibrary: boolean;
  createdAt: string;
  fileId: string;
  kind: string;
  status: 'queued' | 'processing' | 'ready' | 'failed';
  stage: string | null;
  progress: { page?: number; totalPages?: number; message?: string } & Record<string, unknown>;
  error: string | null;
  sizeBytes: number;
  storedBytes: number;
  pageCount: number | null;
  chunks: number;
  textBytes: number;
  searchBytes: number;
  thumbBytes: number;
  hasThumb: boolean;
  hasOriginal: boolean;
  gzipped: boolean;
  changed: { changed: number; unchanged: number } | null;
  ocrPages: number;
  sharedWith: number;
}

export interface Category {
  id: string;
  name: string;
  description: string;
  swatch: string;
  position: number;
  docs: number;
}

export interface Faq {
  id: string;
  question: string;
  answer: string;
  category_id: string | null;
  origin: string;
  updated_at: string;
}

export interface QuestionRow {
  id: number;
  text: string;
  outcome: 'sure' | 'partial' | 'none' | 'faq';
  confidence: number | null;
  via: string;
  feedback: number | null;
  resolved_at: string | null;
  created_at: string;
  answer: unknown;
  times: number;
}

export interface StorageUsage {
  files: number;
  text: number;
  search: number;
  total: number;
  quota: number;
  documents: number;
  library: { files: number; text: number; search: number };
  /** Only when the server runs plans: the plan's file storage (originals only) and text pages. */
  plan?: { storageUsed: number; storageLimit: number; pagesUsed: number; pagesLimit: number };
}

export interface Overview {
  days: number;
  series: { day: string; total: number; answered: number }[];
  totals: { total: number; answered: number; sure: number; partial: number; none: number; faq: number; voice: number; liked: number; disliked: number };
  top: { text: string; n: number; outcome: string }[];
  documents: { n: number; processing: number };
  leads: { open: number };
  storage: StorageUsage;
}

export interface LeadRow {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  status: 'open' | 'closed';
  seen_at: string | null;
  created_at: string;
  updated_at: string;
  last: string | null;
  last_sender: 'visitor' | 'owner' | null;
  question: string | null;
}

export interface LeadMessage {
  id: number;
  sender: 'visitor' | 'owner';
  body: string;
  created_at: string;
}

export interface SecretKeyRow {
  id: string;
  name: string;
  prefix: string;
  created_at: string;
  last_used_at: string | null;
}

export interface SearchResults {
  documents: { id: string; title: string; bot_id: string; kind: string }[];
  faqs: { id: string; question: string; bot_id: string }[];
  questions: { id: number; text: string; bot_id: string; outcome: string }[];
}

export type ProgressEvent = UploadProgressEvent;

/** "Save space" for one document (apps/api/src/routes/uploads.ts): what deleting its original frees. */
export interface SaveSpacePreview {
  documentId: string;
  fileId: string;
  title: string;
  kind: string;
  /** Bytes the original takes in storage, freed once however many documents share the file. */
  freedBytes: number;
  sizeBytes: number;
  textBytes: number;
  chunks: number;
  hasOriginal: boolean;
  blocked: { code: 'library' | 'text_only' | 'not_ready'; message: string } | null;
  /** Other documents in this workspace that use the same stored file; they become text only too. */
  shared: { id: string; title: string; botName: string; inTrash: boolean }[];
  usage: { total: number; quota: number };
}

/** A knowledge gap: similar unanswered or not-helpful visitor questions (GET /api/bots/:id/gaps). */
export interface Gap {
  id: string;
  /** The most asked wording. */
  label: string;
  count: number;
  /** Every distinct wording, most asked first, with its question ids. */
  wordings: { text: string; count: number; ids: number[] }[];
  notFound: number;
  notHelpful: number;
  lastAsked: string;
  questionIds: number[];
  /** Close wordings outside the group, offered (unticked) when writing its FAQ. */
  related?: { text: string; count: number; ids: number[] }[];
}

export interface GapsOut {
  days: number;
  /** "wording" while the meaning model is still loading. */
  method: 'meaning' | 'wording';
  questions: number;
  groups: number;
  gaps: Gap[];
}
