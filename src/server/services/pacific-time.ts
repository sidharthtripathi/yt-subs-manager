const PACIFIC = "America/Los_Angeles";

interface ZonedParts {
  dateKey: string;
  hour: number;
  minute: number;
}

export function getPacificDateKey(date = new Date()): string {
  return zonedParts(date, PACIFIC).dateKey;
}

export function nextPacificQuotaResume(from = new Date()): Date {
  return nextZonedClock(PACIFIC, 0, 5, from);
}

function zonedParts(date: Date, timeZone: string): ZonedParts {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  return {
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

function addDays(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + days));
  const month = String(utc.getUTCMonth() + 1).padStart(2, "0");
  const day = String(utc.getUTCDate()).padStart(2, "0");
  return `${utc.getUTCFullYear()}-${month}-${day}`;
}

/** UTC instant whose wall clock in `timeZone` is `dateKey` at hour:minute. */
export function zonedTimeToUtc(
  dateKey: string,
  hour: number,
  minute: number,
  timeZone: string
): Date {
  const [y, m, d] = dateKey.split("-").map(Number);
  let utc = Date.UTC(y, m - 1, d, hour, minute, 0);
  for (let i = 0; i < 4; i++) {
    const shown = zonedParts(new Date(utc), timeZone);
    const wanted = hour * 60 + minute;
    const got = shown.hour * 60 + shown.minute;
    const dayDelta = dateKey === shown.dateKey ? 0 : dateKey > shown.dateKey ? 1 : -1;
    const deltaMin = dayDelta * 24 * 60 + (wanted - got);
    if (deltaMin === 0) break;
    utc += deltaMin * 60_000;
  }
  return new Date(utc);
}

export function nextZonedClock(
  timeZone: string,
  hour: number,
  minute: number,
  from = new Date()
): Date {
  const now = zonedParts(from, timeZone);
  const current = now.hour * 60 + now.minute;
  const target = hour * 60 + minute;
  const dateKey = current < target ? now.dateKey : addDays(now.dateKey, 1);
  const instant = zonedTimeToUtc(dateKey, hour, minute, timeZone);
  if (instant.getTime() <= from.getTime()) {
    return zonedTimeToUtc(addDays(dateKey, 1), hour, minute, timeZone);
  }
  return instant;
}
