/** API contracts shared by the widget, the dashboard and the API. */
import type { Availability } from './plans';

export type DocKind = 'pdf' | 'docx' | 'txt' | 'md' | 'html' | 'csv' | 'xlsx' | 'url';
export type Confidence = 'sure' | 'partial' | 'none';
export type CardKind = 'answer' | 'steps' | 'table' | 'definition' | 'contact' | 'faq';
export type AskVia = 'text' | 'voice' | 'button' | 'suggestion';
export type VoiceLang = 'en-IN' | 'en-US' | 'en-GB';
/** 'auto': the widget picks the browser's speech or the server's; 'server': always the server's. */
export type VoiceEngineSetting = 'auto' | 'server';
export type WidgetPosition = 'right' | 'left';

export interface CategoryRef {
  id: string;
  name: string;
  swatch: string;
}

export interface SourceRef {
  documentId: string;
  title: string;
  heading: string | null;
  page: number | null;
  kind: DocKind | 'faq';
  url: string | null;
  /** Signed, short-lived token that opens the source viewer at this passage. */
  viewerToken: string | null;
  category: CategoryRef | null;
}

export interface TableData {
  columns: string[];
  rows: string[][];
}

export interface ContactData {
  phones: string[];
  emails: string[];
  addresses: string[];
}

export interface AnswerCard {
  /** Chunk id (as string) or FAQ id. */
  id: string;
  kind: CardKind;
  /** The 1 to 3 sentences shown on the card, as plain text. */
  text: string;
  /** [start, end) of the pinpointed answer inside `text`, or null. */
  highlight: [number, number] | null;
  /** 0..1, how strongly this passage matched. */
  score: number;
  source: SourceRef;
  steps?: string[];
  table?: TableData;
  definition?: { term: string; meaning: string };
  contact?: ContactData;
}

export type TraceStepName = 'cache' | 'faq' | 'keyword' | 'vector' | 'fusion' | 'rerank' | 'focus' | 'pinpoint';

export interface TraceStep {
  name: TraceStepName;
  fired: boolean;
  ms: number;
  detail: string;
}

export interface TracePassage {
  chunkId: string;
  title: string;
  heading: string | null;
  page: number | null;
  keywordRank: number | null;
  vectorRank: number | null;
  fused: number;
  rerank: number | null;
  preview: string;
}

export interface AskTrace {
  normalized: string;
  corrected: string | null;
  expanded: string[];
  followUpOf: string | null;
  steps: TraceStep[];
  passages: TracePassage[];
  span: { text: string; score: number } | null;
  thresholds: { sure: number; partial: number };
  topScore: number | null;
}

export interface AskRequest {
  question: string;
  categoryId?: string | null;
  via?: AskVia;
  conversationId?: string | null;
  /** Previous question in this conversation, for follow-ups like "What about silk?". */
  previous?: { question: string; categoryId?: string | null } | null;
  /** Ask for the "Why this answer?" trace (dashboard playground only). */
  trace?: boolean;
}

export interface AskResponse {
  id: string | null;
  confidence: Confidence;
  message: string;
  cards: AnswerCard[];
  suggestions: string[];
  followUpOf: string | null;
  didYouMean: string | null;
  handoff: boolean;
  cached: boolean;
  trace?: AskTrace;
  ms: number;
  /** Only when the server runs plans (BILLING_MODE manual or razorpay). */
  availability?: Availability;
}

export interface QuickButton {
  id: string;
  label: string;
  action: 'answer' | 'link' | 'handoff';
  /** Question text for 'answer', URL for 'link'. */
  value: string;
}

export type LauncherStyle = 'round' | 'pill' | 'avatar';
export type Corners = 'soft' | 'round' | 'square';
export type Pattern = 'weave' | 'bandhani' | 'block' | 'ikat' | 'none';
export type HeaderStyle = 'plain' | 'band';
export type FontChoice = 'brand' | 'site' | 'system';

/** Custom colours (from "Match my website"); every text colour is checked for contrast when drawn. */
export interface Palette {
  mode: 'dark' | 'light';
  bg: string;
  surface: string;
  text: string;
  muted: string;
  line: string;
}

export interface Appearance {
  preset: ThemePresetId;
  accent: string;
  mode: 'dark' | 'light';
  botName: string;
  welcome: string;
  logoUrl: string | null;
  position: WidgetPosition;
  /** null: the colours come from `preset`. */
  palette: Palette | null;
  /** Take the colours of the page the widget is on as it opens (falls back to the saved look). */
  follow: boolean;
  /** 'brand': the widget's own Fraunces and Manrope stacks; 'site': the host page's font; 'system': the device's font. */
  font: FontChoice;
  /** 'round' is the original chat button. */
  launcher: LauncherStyle;
  /** Words on the 'pill' launcher, at most 24 characters. */
  launcherLabel: string;
  /** Greeting bubble beside the closed launcher, at most 90 characters; '' = off. */
  nudge: string;
  /** 'soft' is the original roundness. */
  corners: Corners;
  /** 'weave' is the original panel background. */
  pattern: Pattern;
  /** 'band': an accent-coloured header carrying the pattern. */
  header: HeaderStyle;
}

export interface WidgetConfig {
  botId: string;
  name: string;
  appearance: Appearance;
  voice: { lang: VoiceLang; handsFree: boolean; enabled: boolean; engine?: VoiceEngineSetting };
  categories: CategoryRef[];
  suggestions: string[];
  quickButtons: QuickButton[];
  contact: { enabled: boolean; prompt: string };
  /** FAQ questions with short keyword fingerprints, used to rank suggestions against the host page. */
  faqHints: { q: string; k: string[] }[];
  sttFallback: boolean;
  /** Only when the server runs plans. */
  availability?: Availability;
}

export type ThemePresetId = 'atelier-noir' | 'ivory-silk' | 'marigold' | 'indigo-block' | 'mehendi' | 'peacock' | 'rani';

export interface ThemePreset {
  id: ThemePresetId;
  name: string;
  description: string;
  mode: 'dark' | 'light';
  accent: string;
  /** Panel background, raised surface, text, muted text, hairline. */
  bg: string;
  surface: string;
  text: string;
  muted: string;
  line: string;
  accentText: string;
}

export interface UploadProgressEvent {
  fileId: string;
  documentIds: string[];
  status: 'queued' | 'processing' | 'ready' | 'failed';
  stage: string | null;
  page: number | null;
  totalPages: number | null;
  message: string;
  chunks?: number;
  changed?: { changed: number; unchanged: number } | null;
}

/** What "Match my website" found on the owner's page (POST /api/bots/:id/brand-scan). */
export interface BrandScan {
  /** The page that was read, after any redirects. */
  url: string;
  siteName: string | null;
  /** The brand colour, #rrggbb. */
  brand: string;
  /** Up to three other colours the website uses, #rrggbb, most used first. */
  alternatives: string[];
  mode: 'light' | 'dark';
  /** The widget's colours built from the brand colour and the page's own background. */
  palette: Palette;
  /** The page's own font, e.g. Poppins from a Google Fonts link or from the body's font-family. */
  font: { family: string; source: string } | null;
  /** An https image the widget can show as the logo, or null. */
  logoUrl: string | null;
  /** Where each colour was found, in the owner's words: "theme-color tag", "--primary in your CSS", "buttons", "logo". */
  evidence: { hex: string; source: string }[];
}

/** The owner's export (GET /api/export). */
export interface WorkspaceExport {
  format: 'sutra-export-1';
  exportedAt: string;
  workspace: { id: string; name: string; createdAt: string };
  assistants: { id: string; name: string; slug: string; createdAt: string }[];
  documents: {
    id: string;
    assistantId: string;
    title: string;
    originalName: string | null;
    kind: string;
    sizeBytes: number;
    sourceUrl: string | null;
    category: string | null;
    library: boolean;
    hasOriginal: boolean;
    createdAt: string;
  }[];
  faqs: { id: string; assistantId: string; question: string; answer: string; category: string | null; createdAt: string; updatedAt: string }[];
  leads: {
    id: string;
    assistantId: string;
    name: string;
    email: string | null;
    phone: string | null;
    status: string;
    createdAt: string;
    messages: { sender: string; body: string; createdAt: string }[];
  }[];
  questions: { id: string; assistantId: string; text: string; outcome: string; channel: string; via: string; feedback: number | null; createdAt: string }[];
}
