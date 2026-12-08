/**
 * ISO 8601 in the computer's local time zone with its offset, for example
 * `2026-06-03T14:20:00+08:00`. `toISOString()` is always UTC, so it cannot be used where the
 * model has to read the local time. The format matches the `at` input of the reminder tools.
 */
export function formatLocalIso(value: Date | number): string {
  const date = new Date(value);
  const pad = (number: number) => String(number).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const hours = pad(Math.floor(Math.abs(offset) / 60));
  const minutes = pad(Math.abs(offset) % 60);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${hours}:${minutes}`;
}

/** Local ISO time plus the weekday, which models often get wrong when they work it out. */
export function formatLocalIsoWithWeekday(value: Date | number): string {
  const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long" }).format(new Date(value));
  return `${formatLocalIso(value)} (${weekday})`;
}
