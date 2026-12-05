import type { AnswerCard, AskResponse, AskVia, CategoryRef } from '@sutra/shared';

export interface Turn {
  id: string;
  q: string;
  via: AskVia;
  category: CategoryRef | null;
  status: 'loading' | 'done' | 'error';
  res: AskResponse | null;
  error: string | null;
  at: number;
  fb: 1 | -1 | 0;
}

export interface SavedAnswer {
  id: string;
  q: string;
  text: string;
  source: string;
  at: number;
  /** The answer's card, so the saved copy keeps its shape (rows, steps, table). Older saves have only the text. */
  card?: AnswerCard;
}

export interface Lead {
  token: string;
  leadId: string;
  name: string;
}

export type View =
  | { name: 'chat' }
  | { name: 'source'; token: string; card: AnswerCard }
  | { name: 'handoff'; questionId: string | null; message: string }
  | { name: 'person' }
  | { name: 'saved' };

export interface Speaking {
  turnId: string;
  card: number;
  range: [number, number] | null;
}

export interface TurnActions {
  ask(q: string, via: AskVia): void;
  retry(turn: Turn): void;
  copy(card: AnswerCard): void;
  speak(turn: Turn, index: number): void;
  save(turn: Turn, card: AnswerCard): void;
  open(card: AnswerCard): void;
  feedback(turn: Turn, value: 1 | -1): void;
  handoff(turn: Turn): void;
  /** Puts the question back in the box, selected, to be asked another way. */
  rephrase(turn: Turn): void;
}
