import type { BillingMode } from '@sutra/shared';
import { PLANS } from '@sutra/shared';
import type { ReactNode } from 'react';

type OnMode = Exclude<BillingMode, 'off'>;

/** The answers that depend on how this server takes payment: online renewals start a bigger plan at the next
 *  renewal, while manual payments start it as soon as they are confirmed. */
const WHEN: Record<OnMode, string> = {
  razorpay: 'An answer pack brings full answers back as soon as it is paid for, and a bigger plan starts at your next renewal',
  manual: 'An answer pack or a bigger plan brings full answers back as soon as we confirm your payment',
};
/** In manual mode only a payment we have confirmed keeps the assistant answering; a request alone does not. */
const TRIAL_END: Record<OnMode, string> = {
  razorpay: 'If you have not chosen a plan by the end, your assistant pauses.',
  manual: 'If your payment has not reached us by the end, your assistant pauses until it does.',
};
const HOW_TO_PAY: Record<OnMode, string> = {
  razorpay:
    'Choose a plan in Plan and billing and pay online by UPI, card or net banking. It renews by itself each period until you cancel. Plans billed at more than ₹15,000 at a time (Pro and Business quarterly; Growth, Pro and Business annual) are paid each period by payment link or bank transfer instead: send a request from Plan and billing and we will email you how to pay.',
  manual:
    'Send a request from Plan and billing. We will email you how to pay by bank transfer or UPI, and your plan starts as soon as we confirm your payment.',
};

function questions(mode: OnMode): { q: string; a: ReactNode }[] {
  return [
    {
      q: 'What counts as an answer?',
      a: 'A reply that shows a sourced answer from your documents, FAQs or web pages, on your website, share page or API. A reply with up to three passages counts as one answer, and all your assistants share your plan\'s answers. We do not count "I couldn\'t find that" replies, your own tests in the playground, or answers your visitors mark as not helpful (up to one in ten of a month\'s answers), and we credit back answers to traffic we identify as bots.',
    },
    {
      q: 'What is a text page?',
      a: '3,000 characters of text read from your documents, rounded up for each file. The same file in two assistants counts once. Web pages you add count as text pages, not as storage.',
    },
    {
      q: 'What happens when I reach my monthly answers?',
      a: `We email you at 80% and again at 100%. After that your assistant keeps answering free for another quarter of your monthly answers (at least 100), and this resets every month. Then it takes messages: visitors can still pick from your FAQs and leave their question, and each one reaches your Inbox. ${WHEN[mode]}; otherwise they return at the start of your next month. Answers you do not use carry over to the next month, for one month.`,
    },
    {
      q: 'How does the free trial work?',
      a: `You get 14 days, no card needed, with Starter's features: 500 answers in total, 500 text pages, 1 GB of file storage, 100 OCR pages and one assistant. ${TRIAL_END[mode]} Visitors can still leave their question, and we keep your data for 60 days.`,
    },
    {
      q: 'Can I cancel?',
      a: 'Yes, at any time, from Plan and billing in your dashboard. Your plan keeps working until the end of the period you have paid for, and then your assistant pauses. We keep your documents, settings and history for 60 days, and everything comes back as soon as a new plan is paid for.',
    },
    { q: 'How do I pay?', a: HOW_TO_PAY[mode] },
    {
      q: 'Can I take my data with me?',
      a: 'Yes. Settings → Export your data downloads your FAQs, leads, questions and the list of your documents as one file, and each original file can be downloaded from Documents. Both work at any time, including while your workspace is paused.',
    },
    { q: 'Do prices include GST?', a: PLANS.gstNote },
  ];
}

/** The pricing questions, each a native <details>, so they open with Enter and Space and need no script. */
export function PricingFaq({ mode }: { mode: OnMode }) {
  return (
    <div className="divide-y divide-line rounded-2xl border border-line">
      {questions(mode).map(({ q, a }) => (
        <details key={q} className="group/faq px-5 py-4">
          <summary className="cursor-pointer list-none font-semibold text-text marker:hidden">
            <span className="flex items-center justify-between gap-4">
              {q}
              <span aria-hidden="true" className="text-faint transition-transform group-open/faq:rotate-45">
                +
              </span>
            </span>
          </summary>
          <p className="mt-3 text-sm leading-6 text-muted">{a}</p>
        </details>
      ))}
    </div>
  );
}
