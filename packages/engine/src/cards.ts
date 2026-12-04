import type { CardKind, ContactData, TableData } from '@sutra/shared';
import { cleanDisplay, sentenceSpans } from './text';

export interface CardShape {
  kind: CardKind;
  steps?: string[];
  table?: TableData;
  definition?: { term: string; meaning: string };
  contact?: ContactData;
}

const PHONE_RE = /(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{2,5}\)?[\s-]?)\d{3,5}[\s-]?\d{3,5}/g;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const ADDRESS_RE = /\b\d{1,5}[A-Za-z]?,?\s+(?:[A-Z][\w.'-]*\s){1,5}(?:Road|Rd|Street|St|Lane|Ln|Marg|Nagar|Avenue|Ave|Bazaar|Market|Colony|Block|Sector|Floor)\b[^.\n]{0,80}/g;
const STEP_LINE_RE = /^\s*(?:(\d{1,2})[.)]|step\s+(\d{1,2})[:.)]?|[-*•])\s+(.+)$/i;

/** "Key: value" lines (spreadsheet rows, Word tables) as a one-row table. */
export function detectTable(text: string): TableData | null {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return null;
  const pairs = lines.map((l) => /^([^:]{1,60}):\s+(.+)$/.exec(l));
  if (pairs.some((p) => !p)) return null;
  return { columns: pairs.map((p) => p![1]!.trim()), rows: [pairs.map((p) => p![2]!.trim())] };
}

/** Numbered or bulleted lines, or "First … Then … Finally …" prose, as steps. */
export function detectSteps(text: string): string[] | null {
  const lines = text.split('\n');
  const items: string[] = [];
  for (const l of lines) {
    const m = STEP_LINE_RE.exec(l);
    if (m && m[3]) items.push(cleanDisplay(m[3]).replace(/\s+/g, ' ').trim());
  }
  if (items.length >= 2) return items.slice(0, 10);
  // Inline numbering: "(1) Soak the cloth. (2) Rinse."
  const inline = text.split(/\s*\((\d{1,2})\)\s+/).filter((_, i) => i % 2 === 0).map((s) => s.trim()).filter(Boolean);
  if (inline.length >= 3 && /\(1\)/.test(text) && /\(2\)/.test(text)) return inline.slice(1, 11).map((s) => cleanDisplay(s));
  // Sequence words across sentences.
  const sentences = sentenceSpans(text).map(([a, b]) => text.slice(a, b).trim());
  const seq = sentences.filter((s) => /^(first|firstly|second|secondly|then|next|after that|afterwards|finally|lastly)\b/i.test(s));
  if (seq.length >= 3) return sentences.slice(sentences.indexOf(seq[0]!), sentences.indexOf(seq[seq.length - 1]!) + 1).map(cleanDisplay).slice(0, 10);
  return null;
}

/** "X is/means …" in the sentence that holds the answer. */
export function detectDefinition(sentence: string): { term: string; meaning: string } | null {
  const s = cleanDisplay(sentence).trim();
  const m = /^(?:the\s+|an?\s+)?([A-Za-z][\w'’-]*(?:\s+[A-Za-z][\w'’-]*){0,4}),?\s+(?:is|are|was|were|means|meant|refers to|is called|is known as)\s+(?:a|an|the)?\s*(.{12,280})$/i.exec(s);
  if (!m) return null;
  const term = m[1]!.trim();
  if (/^(it|this|that|there|they|he|she|which|what|who|one|these|those)$/i.test(term)) return null;
  if (term.split(/\s+/).length > 5) return null;
  return { term: term.charAt(0).toUpperCase() + term.slice(1), meaning: m[2]!.replace(/\s+/g, ' ').trim() };
}

export function detectContact(text: string): ContactData | null {
  const emails = [...new Set(text.match(EMAIL_RE) ?? [])];
  const phones = [...new Set((text.match(PHONE_RE) ?? []).map((p) => p.trim()).filter((p) => p.replace(/\D/g, '').length >= 8 && p.replace(/\D/g, '').length <= 13))];
  const addresses = [...new Set((text.match(ADDRESS_RE) ?? []).map((a) => a.trim()))];
  if (!emails.length && !phones.length && !addresses.length) return null;
  return { emails: emails.slice(0, 3), phones: phones.slice(0, 3), addresses: addresses.slice(0, 2) };
}

/**
 * Chooses the card for an answer without any AI: table rows, steps, contact details, a definition,
 * or a plain answer card. `full` is the whole passage, `excerpt` the shown sentences.
 */
export function detectCard(full: string, excerpt: string, chunkKind: string): CardShape {
  if (chunkKind === 'row') {
    const table = detectTable(full);
    if (table) {
      const contact = detectContact(full);
      return contact && table.columns.some((c) => /phone|email|address|contact/i.test(c)) ? { kind: 'contact', contact, table } : { kind: 'table', table };
    }
  }
  const contact = detectContact(excerpt);
  if (contact && (contact.emails.length || contact.phones.length)) return { kind: 'contact', contact };
  const steps = detectSteps(excerpt.includes('\n') ? excerpt : full.length < 2500 ? excerpt : excerpt);
  if (steps) return { kind: 'steps', steps };
  const def = detectDefinition(excerpt.split(/(?<=[.!?])\s+/)[0] ?? excerpt);
  if (def) return { kind: 'definition', definition: def };
  const table = detectTable(excerpt);
  if (table) return { kind: 'table', table };
  return { kind: 'answer' };
}
