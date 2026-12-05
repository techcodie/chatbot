import { describe, expect, it } from 'vitest';
import { composerShown, currentAvailability, leadForm, micAllowed, noticeHeading, noticeText } from '../src/availability';

describe('widget availability', () => {
  it('lets the latest reply win over the config, and treats nothing as open', () => {
    expect(currentAvailability(undefined, undefined)).toBe('open');
    expect(currentAvailability('limited', undefined)).toBe('limited');
    expect(currentAvailability('limited', 'open')).toBe('open');
    expect(currentAvailability('open', 'paused')).toBe('paused');
    expect(currentAvailability(undefined, 'limited')).toBe('limited');
  });

  it('offers the microphone only while open, and the composer unless paused', () => {
    expect([micAllowed('open'), micAllowed('limited'), micAllowed('paused')]).toEqual([true, false, false]);
    expect([composerShown('open'), composerShown('limited'), composerShown('paused')]).toEqual([true, true, false]);
  });

  it('always offers "Leave your question" when the assistant cannot answer, even with contact off', () => {
    expect(leadForm('open', true)).toEqual({ show: true, variant: 'person' });
    expect(leadForm('open', false)).toEqual({ show: false, variant: 'person' });
    for (const a of ['limited', 'paused'] as const) {
      expect(leadForm(a, false)).toEqual({ show: true, variant: 'question' });
      expect(leadForm(a, true)).toEqual({ show: true, variant: 'question' });
    }
  });

  it('has the exact notices', () => {
    expect(noticeText('open', true)).toBeNull();
    expect(noticeText('open', false)).toBeNull();
    expect(noticeText('limited', true)).toBe(
      "I can't answer new questions right now. Pick a common question below, or leave your question and the team will get back to you.",
    );
    expect(noticeText('limited', false)).toBe("I can't answer new questions right now. Leave your question and the team will get back to you.");
    const paused = 'This assistant is not answering questions at the moment. Leave your question and the team will get back to you.';
    expect(noticeText('paused', true)).toBe(paused);
    expect(noticeText('paused', false)).toBe(paused);
  });

  it('heads the notice with the state itself, never "new questions" while paused', () => {
    expect(noticeHeading('paused', true)).toBe('Paused for now');
    expect(noticeHeading('paused', false)).toBe('Paused for now');
    expect(noticeHeading('limited', true)).toBe('Answering common questions only');
    expect(noticeHeading('limited', false)).toBe('Taking messages for now');
  });
});
