/** Billing emails (spec §6.7): pure wording, and sending each one once. */
import { PLANS, formatCount, formatRupees, planById, type PauseReason } from '@sutra/shared';
import type { Sql } from '@sutra/db';
import type { AppContext } from '../../context';
import { billingMail } from './mailer';

/** unexpected_charge goes to the admin, from stage 2's sync step; every other kind goes to the owner. */
export type NoticeKind =
  | 'answers_80'
  | 'answers_100'
  | 'answers_limited'
  | 'trial_ending'
  | 'paused'
  | 'payment_failed'
  | 'renewal'
  | 'renewal_reminder'
  | 'unexpected_charge';

export interface NoticeData {
  firstName: string;
  workspace: string;
  publicUrl: string;
  mode: 'manual' | 'razorpay';
  plan: string | null;
  periodWord: string | null;
  amount: string | null;
  date: string | null;
  date2: string | null;
  used: number | null;
  paid: number | null;
  grace: number | null;
  percent: number | null;
  carried: number | null;
  packAnswers: number | null;
  storage: string | null;
  pages: string | null;
  reason: PauseReason | null;
  manualNote: string | null;
  trial: boolean;
  /** true: a live Razorpay subscription pays for the plan (razorpay wording). false: manual wording. */
  subscription: boolean;
  /** Manual wording only: razorpay mode and autoDebitAllowed(plan, period), so the owner can pay online in Plan and
   *  billing (a plan set by hand). False in manual mode and for the plans paid by request. */
  payOnline: boolean;
  /** A change booked for this renewal (razorpay wording): the new plan's name, price and period word. */
  next: { plan: string; amount: string; periodWord: string } | null;
}

const n = (v: number | null): string => (v ?? 0).toLocaleString('en-IN');

/** "1,000 extra answers for ₹299, or 5,000 for ₹999", from the catalogue. */
function packsLine(): string {
  const [first, ...rest] = PLANS.answerPacks;
  if (!first) return '';
  const more = rest.map((p) => `${formatCount(p.answers)} for ${formatRupees(p.price)}`);
  return [`${formatCount(first.answers)} extra answers for ${formatRupees(first.price)}`, ...more].join(', or ');
}

const PAUSE_LINES: Record<PauseReason, string> = {
  trial_ended: 'Your free trial of Sutra has ended, so your assistant has paused.',
  payment: 'We could not collect the payment for your plan, so your assistant has paused.',
  cancelled: 'Your plan has ended, as you asked, so your assistant has paused.',
  admin: 'Your assistant has been paused.',
};

function noteLine(d: NoticeData): string {
  return d.manualNote || 'Reply to this email and we will send you the details.';
}

/** The manual payment paragraph, or the "pay online" line when the plan can be paid in Plan and billing. */
function payParagraph(d: NoticeData, paragraph: string): string {
  return d.payOnline ? `To keep it running, choose a plan and pay online: ${d.publicUrl}/app/billing` : `${paragraph}\n${noteLine(d)}`;
}

function usageBlock(d: NoticeData): string {
  const extras = [
    d.carried ? `${n(d.carried)} carried over from last month` : '',
    d.packAnswers ? `${n(d.packAnswers)} from packs` : '',
  ].filter(Boolean);
  return [
    'This month so far:',
    `- Answers: ${n(d.used)} of ${n(d.paid)}${extras.length ? ` (${extras.join(', ')})` : ''}`,
    `- File storage: ${d.storage ?? ''}`,
    `- Text pages: ${d.pages ?? ''}`,
  ].join('\n');
}

function body(kind: NoticeKind, d: NoticeData): { subject: string; text: string } {
  const url = `${d.publicUrl}/app/billing`;
  switch (kind) {
    case 'answers_80':
      if (d.trial) {
        return {
          subject: "You have used 80% of your trial's answers",
          text: `${d.workspace} has used ${n(d.used)} of the 500 answers in its free trial. At 500 your assistant takes messages until you choose a plan: ${url}`,
        };
      }
      return {
        subject: "You have used 80% of this month's answers",
        text: [
          `${d.workspace} has used ${n(d.used)} of its ${n(d.paid)} answers this month (${d.percent ?? 0}%). ${
            d.date ? `At this pace it will reach ${n(d.paid)} around ${d.date}.` : `At this pace it will not run out before your month ends on ${d.date2 ?? ''}.`
          }`,
          '',
          'You have three choices:',
          `- Add an answer pack: ${packsLine()}, each valid for 12 months.`,
          '- Move to a bigger plan.',
          `- Do nothing. After ${n(d.paid)} answers your assistant keeps answering free for another ${n(d.grace)} answers this month.`,
          '',
          `See your usage: ${url}`,
        ].join('\n'),
      };
    case 'answers_100':
      return {
        subject: "Your plan's answers for this month are used up",
        text: [
          `${d.workspace} has used all ${n(d.paid)} answers in its plan this month. Your assistant keeps answering free for another ${n(d.grace)} answers, until ${d.date2 ?? ''} or until those are used.`,
          '',
          'After that it will take messages instead: visitors can still pick from your FAQs and leave their question, and each one reaches your Inbox.',
          '',
          d.mode === 'razorpay'
            ? `To keep full answers this month, add an answer pack. A bigger plan starts at your next renewal: ${url}`
            : `To keep full answers, ask for an answer pack or a bigger plan: ${url}`,
        ].join('\n'),
      };
    case 'answers_limited': {
      if (d.trial) {
        const comeback =
          d.mode === 'razorpay'
            ? 'Choose a plan and pay online, and full answers come back within a minute'
            : 'Choose a plan, and full answers come back as soon as we confirm your payment';
        return {
          subject: "Your trial's 500 answers are used up",
          text: [
            `${d.workspace} has used the 500 answers in its free trial, so your assistant is now taking messages. Visitors can still pick from your FAQs and leave their question, and each one reaches your Inbox.`,
            '',
            `${comeback}: ${url}`,
          ].join('\n'),
        };
      }
      const comeback =
        d.mode === 'razorpay'
          ? `Add an answer pack and full answers come back within a minute of paying. A bigger plan starts at your next renewal. Otherwise full answers return on ${d.date2 ?? ''}.`
          : `Ask for an answer pack or a bigger plan, and full answers come back as soon as we confirm your payment. Otherwise they return on ${d.date2 ?? ''}.`;
      return {
        subject: 'Your assistant is taking messages',
        text: [
          `${d.workspace} has used this month's answers and its free extra answers, so your assistant is now taking messages. Visitors can still pick from your FAQs and leave their question, and each one reaches your Inbox.`,
          '',
          comeback,
          '',
          url,
        ].join('\n'),
      };
    }
    case 'trial_ending':
      return {
        subject: `Your Sutra trial ends on ${d.date ?? ''}`,
        text: [
          d.mode === 'razorpay'
            ? `Your free trial of Sutra ends on ${d.date ?? ''}. To keep your assistant answering, choose a plan before then: ${url}`
            : `Your free trial of Sutra ends on ${d.date ?? ''}. To keep your assistant answering, choose a plan and send your request a few days before then, so we can confirm your payment in time: ${url}`,
          '',
          `Plans start at ${formatRupees(planById('starter').price.monthly)} a month. ${PLANS.gstNote}`,
          '',
          `If you do nothing, your assistant pauses on ${d.date ?? ''}. We keep your documents and settings for 60 days, and everything comes back as soon as a plan is paid for.`,
        ].join('\n'),
      };
    case 'paused':
      return {
        subject: 'Your Sutra assistant is paused',
        text: [
          PAUSE_LINES[d.reason ?? 'admin'],
          '',
          'While it is paused, visitors see a short note and can leave their question, and each one still reaches your Inbox. You can still sign in to read your documents, questions and leads, and to download your data.',
          '',
          `We keep your documents, settings and history until ${d.date ?? ''}. Choose a plan before then, and everything comes back as soon as it is paid for: ${url}`,
        ].join('\n'),
      };
    case 'payment_failed':
      if (d.subscription) {
        return {
          subject: 'We could not take your payment',
          text: [
            `The payment for your ${d.plan ?? ''} plan did not go through. Your bank or UPI app may show why. Your assistant keeps answering as usual until ${d.date ?? ''}.`,
            '',
            `To pay again, or to use another payment method, go to ${url}`,
          ].join('\n'),
        };
      }
      return {
        subject: 'Your Sutra plan has ended: payment is due',
        text: [
          `Your ${d.plan ?? ''} plan ran until ${d.date2 ?? ''}. Your assistant keeps answering as usual until ${d.date ?? ''}.`,
          '',
          payParagraph(d, `To renew, pay ${d.amount ?? ''} for another ${d.periodWord ?? ''} by bank transfer or UPI:`),
        ].join('\n'),
      };
    case 'renewal':
      if (d.subscription) {
        return {
          subject: `Your Sutra plan renews on ${d.date ?? ''}`,
          text: [
            d.next
              ? `Your plan switches to ${d.next.plan} on ${d.date ?? ''}. The first charge is ${d.next.amount} for the next ${d.next.periodWord}.`
              : `Your ${d.plan ?? ''} plan renews on ${d.date ?? ''}. The next charge is ${d.amount ?? ''} for the next ${d.periodWord ?? ''}.`,
            '',
            usageBlock(d),
            '',
            'Your bank or UPI app sends its own notice before each debit. This email is our own summary of your usage.',
            '',
            `To change or cancel your plan: ${url}`,
          ].join('\n'),
        };
      }
      return {
        subject: `Your Sutra plan runs until ${d.date ?? ''}`,
        text: [
          payParagraph(d, `Your ${d.plan ?? ''} plan runs until ${d.date ?? ''}. To renew it for another ${d.periodWord ?? ''}, pay ${d.amount ?? ''} by bank transfer or UPI:`),
          '',
          usageBlock(d),
        ].join('\n'),
      };
    case 'renewal_reminder':
      return {
        subject: `Reminder: your Sutra plan runs until ${d.date ?? ''}`,
        text: [
          payParagraph(
            d,
            `Your ${d.plan ?? ''} plan runs until ${d.date ?? ''}, and we have not received the payment for the next ${d.periodWord ?? ''} yet. To renew it, pay ${d.amount ?? ''} by bank transfer or UPI:`,
          ),
          '',
          `If you have paid in the last day or two, thank you: we will confirm it shortly. If nothing arrives, your assistant keeps answering for 7 days after ${d.date ?? ''}, then pauses.`,
        ].join('\n'),
      };
    case 'unexpected_charge':
      return { subject: `Unexpected charge: ${d.workspace}`, text: 'Razorpay took a payment on a subscription that should have stopped.' };
  }
}

/** Subject and body for one email (§6.7): pure, tested for wording. */
export function noticeEmail(kind: NoticeKind, d: NoticeData): { subject: string; text: string } {
  const b = body(kind, d);
  const text = [
    `Hello ${d.firstName},`,
    '',
    b.text,
    '',
    'The Sutra team',
    d.publicUrl,
    '',
    `You are getting this email because you own the ${d.workspace} workspace on Sutra.`,
    '',
  ].join('\n');
  return { subject: b.subject, text };
}

/** Inserts the notice row first; sends; deletes the row if sending failed, so the next tick tries again. */
export async function sendNoticeOnce(
  ctx: AppContext,
  workspaceId: string,
  kind: NoticeKind,
  periodKey: string,
  mail: { to: string; subject: string; text: string },
): Promise<boolean> {
  const inserted = await ctx.sql`
    INSERT INTO billing_notices (workspace_id, kind, period_key) VALUES (${workspaceId}, ${kind}, ${periodKey})
    ON CONFLICT DO NOTHING RETURNING kind`;
  if (!inserted.length) return false;
  const ok = await billingMail(ctx)(mail.to, mail.subject, mail.text);
  if (!ok) {
    await ctx.sql`DELETE FROM billing_notices WHERE workspace_id = ${workspaceId} AND kind = ${kind} AND period_key = ${periodKey}`;
    return false;
  }
  return true;
}

/** A lower alert passed over because a higher one went out: recorded, never sent later. */
export async function markNoticeHandled(sql: Sql, workspaceId: string, kind: NoticeKind, periodKey: string): Promise<void> {
  await sql`
    INSERT INTO billing_notices (workspace_id, kind, period_key, emailed) VALUES (${workspaceId}, ${kind}, ${periodKey}, false)
    ON CONFLICT DO NOTHING`;
}
