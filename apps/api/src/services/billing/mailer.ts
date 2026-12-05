/** Billing emails go through lib/mail.ts; tests replace the sender to record them. */
import type { AppContext } from '../../context';
import { sendMail } from '../../lib/mail';

export type MailSender = (to: string, subject: string, text: string) => Promise<boolean>;

let override: MailSender | null = null;

/** sendMail from lib/mail.ts unless a test replaced it. */
export function billingMail(ctx: Pick<AppContext, 'log'>): MailSender {
  return override ?? ((to, subject, text) => sendMail(ctx.log, to, subject, text));
}

/** Tests only. */
export function setBillingMailer(fn: MailSender | null): void {
  override = fn;
}
