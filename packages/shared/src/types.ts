/** API contracts shared by the widget, the dashboard and the API. */

export type DocKind = 'pdf' | 'docx' | 'txt' | 'md' | 'html' | 'csv' | 'xlsx' | 'url';
export type Confidence = 'sure' | 'partial' | 'none';
export type CardKind = 'answer' | 'steps' | 'table' | 'definition' | 'contact' | 'faq';
export type AskVia = 'text' | 'voice' | 'button' | 'suggestion';
export type VoiceLang = 'en-IN' | 'en-US' | 'en-GB';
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
}

export interface QuickButton {
  id: string;
  label: string;
  action: 'answer' | 'link' | 'handoff';
  /** Question text for 'answer', URL for 'link'. */
  value: string;
}

export interface Appearance {
  preset: ThemePresetId;
  accent: string;
  mode: 'dark' | 'light';
  botName: string;
  welcome: string;
  logoUrl: string | null;
  position: WidgetPosition;
}

export interface WidgetConfig {
  botId: string;
  name: string;
  appearance: Appearance;
  voice: { lang: VoiceLang; handsFree: boolean; enabled: boolean };
  categories: CategoryRef[];
  suggestions: string[];
  quickButtons: QuickButton[];
  contact: { enabled: boolean; prompt: string };
  /** FAQ questions with short keyword fingerprints, used to rank suggestions against the host page. */
  faqHints: { q: string; k: string[] }[];
  sttFallback: boolean;
}

export type ThemePresetId = 'atelier-noir' | 'ivory-silk' | 'marigold' | 'indigo-block';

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
