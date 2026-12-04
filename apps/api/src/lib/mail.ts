import nodemailer from 'nodemailer';
import { config } from '../config';
import type { Logger } from '../log';

let transport: nodemailer.Transporter | null = null;

function getTransport(): nodemailer.Transporter {
  transport ??= nodemailer.createTransport({ host: config.smtpHost, port: config.smtpPort, secure: false, ignoreTLS: config.smtpHost === '127.0.0.1' });
  return transport;
}

/** Sends a plain-text email. Failures are logged (without the body) and never break the request. */
export async function sendMail(log: Logger, to: string, subject: string, text: string): Promise<boolean> {
  try {
    await getTransport().sendMail({ from: config.mailFrom, to, subject, text });
    return true;
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'email not sent');
    return false;
  }
}
