/**
 * Month and date arithmetic in Asia/Kolkata. IST is UTC+05:30 with no daylight saving, so the maths shifts by a
 * fixed 330 minutes instead of adding a time-zone library.
 */
import { periodMonths, type BillingPeriod } from '@sutra/shared';

export const IST_OFFSET_MINUTES = 330;
const SHIFT = IST_OFFSET_MINUTES * 60_000;
const DAY = 86_400_000;

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

/** Whole months in Asia/Kolkata; the day clamps to the month's end (31 Jan + 1 → 28/29 Feb). */
export function addMonthsIST(from: Date, months: number): Date {
  const w = new Date(from.getTime() + SHIFT);
  const total = w.getUTCFullYear() * 12 + w.getUTCMonth() + months;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  const day = Math.min(w.getUTCDate(), daysInMonth(year, month));
  const wall = Date.UTC(year, month, day, w.getUTCHours(), w.getUTCMinutes(), w.getUTCSeconds(), w.getUTCMilliseconds());
  return new Date(wall - SHIFT);
}

/**
 * The usage month containing `now`, counted from `anchor` (never chained from the previous month, so months do
 * not drift). endsAt is capped at periodEnd when given.
 */
export function usageMonthAt(anchor: Date, now: Date, periodEnd: Date | null): { index: number; startsAt: Date; endsAt: Date } {
  const a = new Date(anchor.getTime() + SHIFT);
  const n = new Date(now.getTime() + SHIFT);
  let index = Math.max(0, (n.getUTCFullYear() - a.getUTCFullYear()) * 12 + n.getUTCMonth() - a.getUTCMonth());
  while (index > 0 && addMonthsIST(anchor, index).getTime() > now.getTime()) index--;
  while (addMonthsIST(anchor, index + 1).getTime() <= now.getTime()) index++;
  const startsAt = addMonthsIST(anchor, index);
  let endsAt = addMonthsIST(anchor, index + 1);
  if (periodEnd && periodEnd.getTime() < endsAt.getTime()) endsAt = new Date(Math.max(periodEnd.getTime(), startsAt.getTime()));
  return { index, startsAt, endsAt };
}

export function periodEndFor(start: Date, period: BillingPeriod): Date {
  return addMonthsIST(start, periodMonths(period));
}

/** 'YYYY-MM-DD' of the IST calendar date. */
export function istDateKey(d: Date): string {
  return new Date(d.getTime() + SHIFT).toISOString().slice(0, 10);
}

/** That IST date at hour:00. */
export function istAt(dateKey: string, hour: number): Date {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1, hour) - SHIFT);
}

export function addDaysToKey(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days)).toISOString().slice(0, 10);
}

const DATE_FMT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });

/** '5 December 2026' */
export function formatDateIST(d: Date): string {
  return DATE_FMT.format(d);
}

/** Whole days, rounded up, never below 0. */
export function daysLeft(until: Date, now: Date): number {
  return Math.max(0, Math.ceil((until.getTime() - now.getTime()) / DAY));
}

export function addDays(d: Date, days: number): Date {
  return new Date(d.getTime() + days * DAY);
}
