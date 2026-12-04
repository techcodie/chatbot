import type { AskResponse } from '@sutra/shared';
import { describe, expect, it } from 'vitest';
import { dropChat, forgetAsked, keepChat, MAX_CHATS, MAX_TURNS, readChats, readTurns } from '../src/chats';
import type { Turn } from '../src/state';

const res = (extra: Partial<AskResponse> = {}): AskResponse => ({
  id: 'q1',
  confidence: 'sure',
  message: 'Here is what I found.',
  cards: [],
  suggestions: [],
  followUpOf: null,
  didYouMean: null,
  handoff: false,
  cached: false,
  ms: 12,
  ...extra,
});

const turn = (q: string, status: Turn['status'] = 'done'): Turn => ({
  id: `t-${q}`,
  q,
  via: 'text',
  category: null,
  status,
  res: status === 'done' ? res() : null,
  error: null,
  at: 1,
  fb: 0,
});

describe('keepChat', () => {
  it('adds a chat titled by its first question, and moves an updated chat to the top', () => {
    let list = keepChat([], 'a', [turn('How do I book a fitting?')], 10);
    list = keepChat(list, 'b', [turn('Do you deliver?')], 20);
    expect(list.map((c) => c.id)).toEqual(['b', 'a']);
    list = keepChat(list, 'a', [turn('How do I book a fitting?'), turn('And on Sundays?')], 30);
    expect(list.map((c) => c.id)).toEqual(['a', 'b']);
    expect(list[0]?.title).toBe('How do I book a fitting?');
    expect(list[0]?.at).toBe(30);
    expect(list[0]?.turns).toHaveLength(2);
  });

  it('keeps only answered turns, at most 20 a chat and 12 chats, without the trace', () => {
    const many = Array.from({ length: 25 }, (_, i) => turn(`Question ${i}`));
    const withTrace: Turn = { ...turn('Traced'), res: res({ trace: { steps: [] } as unknown as AskResponse['trace'] }) };
    const kept = keepChat([], 'a', [...many, withTrace, turn('Waiting', 'loading')]);
    expect(kept[0]?.turns).toHaveLength(MAX_TURNS);
    expect(kept[0]?.turns.some((t) => t.status !== 'done')).toBe(false);
    expect(kept[0]?.turns.at(-1)?.res?.trace).toBeUndefined();
    let list = kept;
    for (let i = 0; i < 15; i += 1) list = keepChat(list, `c${i}`, [turn(`Chat ${i}`)]);
    expect(list).toHaveLength(MAX_CHATS);
    expect(list[0]?.id).toBe('c14');
  });

  it('leaves the list as it was when an opened chat has not changed', () => {
    let list = keepChat([], 'a', [turn('One')], 1);
    list = keepChat(list, 'b', [turn('Two')], 2);
    const a = list[1]?.turns ?? [];
    expect(keepChat(list, 'a', a, 3)).toBe(list);
  });

  it('drops a chat with nothing answered yet', () => {
    expect(keepChat([], 'a', [turn('Still waiting', 'loading')])).toEqual([]);
  });
});

describe('readChats', () => {
  it('ignores storage that does not have the right shape', () => {
    expect(readChats(null)).toEqual([]);
    expect(readChats('chats')).toEqual([]);
    expect(readChats([{ id: 1 }, { id: 'x', title: 'Hi', at: 'later', turns: [] }])).toEqual([]);
    const good = keepChat([], 'a', [turn('Do you rent jewellery?')]);
    const mixed = readChats([...good, { id: 'bad', title: 'Broken', at: 2, turns: [{ q: 'no id' }] }]);
    expect(mixed.map((c) => c.id)).toEqual(['a']);
  });

  it('drops turns stored in an older shape, which would throw while the conversation draws them', () => {
    const card = { id: 'c1', kind: 'answer', text: 'We open at 10.', source: { title: 'Shop Guide', kind: 'pdf' } };
    const ok = { ...turn('Hours?'), res: res({ cards: [card] as unknown as AskResponse['cards'] }) };
    const noSource = { ...turn('Old card'), res: { ...res(), cards: [{ id: 'c2', kind: 'answer', text: 'Hi' }] } };
    const noSuggestions = { ...turn('Old reply'), res: { ...res(), suggestions: undefined } };
    const noConfidence = { ...turn('Older reply'), res: { ...res(), confidence: 3 } };
    const list = readChats([{ id: 'a', title: 'Hours?', at: 1, turns: [ok, noSource, noSuggestions, noConfidence] }]);
    expect(list[0]?.turns.map((t) => t.q)).toEqual(['Hours?']);
    expect(readChats([{ id: 'b', title: 'Old', at: 1, turns: [noSource] }])).toEqual([]);
    expect(readTurns([ok, noSource, 'x', null])).toHaveLength(1);
    expect(readTurns({ turns: [] })).toEqual([]);
  });
});

describe('dropChat', () => {
  it('removes the open chat and leaves the rest in order', () => {
    let list = keepChat([], 'a', [turn('One')], 1);
    list = keepChat(list, 'b', [turn('Two')], 2);
    list = keepChat(list, 'c', [turn('Three')], 3);
    expect(dropChat(list, 'b').map((c) => c.id)).toEqual(['c', 'a']);
    expect(dropChat(list, 'zz')).toHaveLength(3);
  });
});

describe('forgetAsked', () => {
  it("leaves none of a deleted chat's questions among the welcome's earlier questions", () => {
    const list = keepChat([], 'a', [turn('What are your store hours today?'), turn('And Sunday?')], 1);
    expect(forgetAsked(['and sunday?', 'Do you deliver?', 'What are your store hours today?'], list)).toEqual(['Do you deliver?']);
    expect(forgetAsked(['Do you deliver?'], [])).toEqual(['Do you deliver?']);
  });
});
