/** Whether the assistant answers, takes messages (its plan's answers are used up) or is paused. Pure, so the rules
 *  are tested without a browser. Only servers that run plans send it; without it the widget behaves as always. */
export type WidgetAvailability = 'open' | 'limited' | 'paused';

/** The widget keeps its own copy of the API's wording, because it never imports API code. */
export const PAUSED_NOTICE =
  'This assistant is not answering questions at the moment. Leave your question and the team will get back to you.';
const LIMITED_NOTICE_FAQS =
  "I can't answer new questions right now. Pick a common question below, or leave your question and the team will get back to you.";
const LIMITED_NOTICE = "I can't answer new questions right now. Leave your question and the team will get back to you.";

/** The latest reply wins over the config the page loaded with: a plan can run out, or be renewed, mid-chat. */
export function currentAvailability(config: WidgetAvailability | undefined, lastReply: WidgetAvailability | undefined): WidgetAvailability {
  return lastReply ?? config ?? 'open';
}

/** Speech costs a transcription, and a paused or limited assistant would not answer it anyway. */
export function micAllowed(a: WidgetAvailability): boolean {
  return a === 'open';
}

/** Limited assistants still answer exact FAQ questions, so visitors keep the composer; paused ones answer nothing. */
export function composerShown(a: WidgetAvailability): boolean {
  return a !== 'paused';
}

/** When the assistant cannot answer, visitors can always leave their question, even with "Talk to a person" off. */
export function leadForm(a: WidgetAvailability, contactEnabled: boolean): { show: boolean; variant: 'person' | 'question' } {
  if (a === 'open') return { show: contactEnabled, variant: 'person' };
  return { show: true, variant: 'question' };
}

/** hasFaqs: config.suggestions is not empty (in limited mode those are FAQ questions). */
export function noticeText(a: WidgetAvailability, hasFaqs: boolean): string | null {
  if (a === 'paused') return PAUSED_NOTICE;
  if (a === 'limited') return hasFaqs ? LIMITED_NOTICE_FAQS : LIMITED_NOTICE;
  return null;
}

/** The notice's heading: short, and true to the state (a paused assistant answers nothing, not only new questions). */
export function noticeHeading(a: WidgetAvailability, hasFaqs: boolean): string {
  if (a === 'paused') return 'Paused for now';
  return hasFaqs ? 'Answering common questions only' : 'Taking messages for now';
}

/** A reply that said it is not answering: taking messages or paused, with no answer card. It carries the notice and
 *  its own way to leave the question, so the thread does not repeat them. */
export function saysNotAnswering(res: { availability?: WidgetAvailability | undefined; cards: readonly unknown[] } | null | undefined): boolean {
  return !!res && (res.availability === 'limited' || res.availability === 'paused') && res.cards.length === 0;
}

/** The owner's quick links beside the chat. With a way to a person in sight, a link to the same form would only repeat
 *  it; paused, only links to the shop's own pages stay, because a button that asks would ask out of sight. */
export function quickLinksFor<T extends { action: string }>(a: WidgetAvailability, buttons: readonly T[], contact: boolean): T[] {
  return buttons.filter((b) => !(contact && b.action === 'handoff') && (a !== 'paused' || b.action === 'link'));
}

/**
 * The question id a "Leave your question" form sends. Only the turn it was asked from: from the notice, the menu or the
 * rail (no turn) the prefilled text is the visitor's to replace, and the server files a left question under Unanswered
 * only when it carries no question id.
 */
export function leftQuestionId(turn: { res?: { id?: string | null } | null } | null | undefined): string | null {
  return turn?.res?.id ?? null;
}
