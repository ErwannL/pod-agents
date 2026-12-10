/**
 * Dates calendaires (AAAA-MM-JJ) et fuseaux IANA, sans dépendance.
 * Toutes les périodes d'Écho sont des jours entiers, bornes incluses, dans le fuseau de
 * l'utilisateur ; les instants sont en UTC (ISO 8601).
 */

export type IsoDate = string;

export interface Period {
  readonly from: IsoDate;
  readonly to: IsoDate;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

export function isIsoDate(value: unknown): value is IsoDate {
  if (typeof value !== "string") return false;
  const match = ISO_DATE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function assertIsoDate(value: IsoDate): void {
  if (!isIsoDate(value)) throw new RangeError(`Date invalide : ${value}`);
}

/** Nombre de jours depuis le 1970-01-01. */
export function dayNumber(date: IsoDate): number {
  assertIsoDate(date);
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d) / DAY_MS;
}

export function fromDayNumber(day: number): IsoDate {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

export function addDays(date: IsoDate, days: number): IsoDate {
  return fromDayNumber(dayNumber(date) + days);
}

export function daysInclusive(period: Period): number {
  return dayNumber(period.to) - dayNumber(period.from) + 1;
}

/** Jour de la semaine ISO : 1 = lundi … 7 = dimanche. */
export function isoWeekday(date: IsoDate): number {
  const js = new Date(dayNumber(date) * DAY_MS).getUTCDay();
  return js === 0 ? 7 : js;
}

export function isValidTimeZone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function zonedParts(instantMs: number, timezone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instantMs));
  const get = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

/** Décalage du fuseau à un instant donné, en millisecondes (heure locale − UTC). */
function offsetMs(instantMs: number, timezone: string): number {
  const whole = Math.floor(instantMs / 1000) * 1000;
  const p = zonedParts(whole, timezone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - whole;
}

/** Date du jour dans le fuseau. */
export function todayIn(timezone: string, now: Date): IsoDate {
  const p = zonedParts(now.getTime(), timezone);
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/**
 * Instant UTC d'une heure locale. En cas d'heure inexistante (passage à l'heure d'été),
 * l'instant retenu est celui que donne le décalage d'avant le changement.
 */
export function zonedTimeToUtc(date: IsoDate, hour: number, minute: number, timezone: string): Date {
  assertIsoDate(date);
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d, hour, minute);
  const first = offsetMs(guess, timezone);
  let instant = guess - first;
  const second = offsetMs(instant, timezone);
  if (second !== first) instant = guess - second;
  return new Date(instant);
}

/** Bornes UTC d'une période : [début du premier jour, début du lendemain du dernier jour[. */
export function periodBoundsUtc(period: Period, timezone: string): { startUtc: Date; endUtc: Date } {
  return {
    startUtc: zonedTimeToUtc(period.from, 0, 0, timezone),
    endUtc: zonedTimeToUtc(addDays(period.to, 1), 0, 0, timezone),
  };
}
