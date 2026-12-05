/** What visitors get while a workspace is paused or taking messages (lead-capture): no model runs for either. */
import { normalizeQuestion } from '@sutra/engine';
import type { AskResponse, AskVia } from '@sutra/shared';
import type { AppContext } from '../../context';
import { faqOnlyAnswer } from '../ask';

export const PAUSED_MESSAGE = 'This assistant is not answering questions at the moment. Leave your question and the team will get back to you.';
/** Used when the reply has no FAQ suggestions. */
export const LIMITED_MESSAGE = "I can't answer that right now. Leave your question and the team will get back to you.";
/** Used when it has at least one. */
export const LIMITED_MESSAGE_FAQS =
  "I can't answer that right now. Pick a common question below, or leave your question and the team will get back to you.";

function base(ms: number): Omit<AskResponse, 'message' | 'confidence' | 'cards' | 'suggestions' | 'handoff'> {
  return { id: null, followUpOf: null, didYouMean: null, cached: false, ms };
}

/** Not logged: the assistant stops answering, FAQ answers included (plans.md §7.6). */
export function pausedReply(ms: number): AskResponse & { availability: 'paused' } {
  return { ...base(ms), confidence: 'none', message: PAUSED_MESSAGE, cards: [], suggestions: [], handoff: true, availability: 'paused' };
}

/**
 * Lead-capture: an exact FAQ question is answered (logged, never counted); any other question gets the limited
 * message with up to three FAQ questions to pick from, and is not logged.
 */
export async function leadCaptureReply(
  ctx: AppContext,
  call: { botId: string; question: string; via: AskVia; channel: 'widget' | 'share' | 'api'; conversationId: string | null; log: boolean; started: number },
): Promise<AskResponse & { availability: 'limited' }> {
  const q = call.question.trim().slice(0, 500);
  const hit = await faqOnlyAnswer(ctx, call.botId, q);
  const ms = () => Math.round(performance.now() - call.started);
  if (hit) {
    let id: string | null = null;
    if (call.log) {
      const answer = { cards: [{ faq: hit.faqId }], top: 1 };
      const [row] = await ctx.sql<{ id: number }[]>`
        INSERT INTO questions (bot_id, conversation_id, category_id, text, norm, outcome, confidence, via, channel, cache_hit, answer, latency_ms, usage_month_id)
        VALUES (${call.botId}, ${call.conversationId}, ${hit.card.source.category?.id ?? null}, ${q}, ${normalizeQuestion(q)}, 'faq', 1,
                ${call.via}, ${call.channel}, false, ${ctx.sql.json(answer as never)}, ${ms()}, NULL)
        RETURNING id`;
      id = row ? String(row.id) : null;
    }
    return { ...base(ms()), id, confidence: 'sure', message: '', cards: [hit.card], suggestions: [], handoff: false, availability: 'limited' };
  }
  const rows = await ctx.sql<{ question: string }[]>`
    SELECT question FROM faqs WHERE bot_id = ${call.botId} AND deleted_at IS NULL AND origin <> 'learned'
    ORDER BY word_similarity(${normalizeQuestion(q)}, question_norm) DESC, created_at LIMIT 3`;
  const suggestions = rows.map((r) => r.question);
  return {
    ...base(ms()),
    confidence: 'none',
    message: suggestions.length ? LIMITED_MESSAGE_FAQS : LIMITED_MESSAGE,
    cards: [],
    suggestions,
    handoff: true,
    availability: 'limited',
  };
}
