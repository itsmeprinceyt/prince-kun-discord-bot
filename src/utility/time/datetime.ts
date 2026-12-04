/**
 * @file datetime.ts
 * @brief Timestamp helpers built on Intl, so the project needs no date library.
 *
 * Two rules hold everywhere:
 *   - Every timestamp column stores UTC.
 *   - Every timestamp a member sees is converted to DISPLAY_TIME_ZONE first.
 */

/** Zone used when a timestamp is rendered for a member. */
export const DISPLAY_TIME_ZONE = "Asia/Kolkata";

/** Short label for DISPLAY_TIME_ZONE, for places that want to spell it out. */
export const DISPLAY_TIME_ZONE_LABEL = "IST";

/** Month names exactly as the embeds have always shown them. */
const MONTH_ABBREVIATIONS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * @brief Formats a Date the way MySQL wants it in a DATETIME column.
 * @param date The moment to store. Defaults to now.
 * @returns YYYY-MM-DD HH:mm:ss in UTC, second precision.
 */
export function toDatabaseTimestamp(date: Date = new Date()): string {
  return date.toISOString().slice(0, 19).replace("T", " ");
}

/**
 * @brief Renders a stored timestamp as the text used in embeds.
 *
 * The value is read as UTC, because that is how it was written, and only then moved
 * to DISPLAY_TIME_ZONE. Reading it as local time first would shift it by the offset
 * of whichever machine the bot happens to run on.
 *
 * @param value A DATETIME from the database, as a Date or as a raw string.
 * @returns DD MMM YYYY, hh:mm A, or "Unknown" when there is nothing to show.
 */
export function toDisplayTimestamp(
  value: Date | string | null | undefined,
): string {
  const date = parseDatabaseTimestamp(value);
  if (date === null) return "Unknown";

  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: DISPLAY_TIME_ZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(date);

  const pick = (type: string): string =>
    parts.find((part) => part.type === type)?.value ?? "";

  // The month is read as a number and spelled out here because ICU does not keep
  // every abbreviation to three letters; en-GB renders September as "Sept".
  const month = MONTH_ABBREVIATIONS[Number(pick("month")) - 1] ?? "";
  const datePart = `${pick("day")} ${month} ${pick("year")}`;
  const timePart = `${pick("hour")}:${pick("minute")} ${pick("dayPeriod").toUpperCase()}`;

  return `${datePart}, ${timePart}`;
}

/**
 * @brief Reads a database value as UTC.
 * @returns null when the value is missing or cannot be parsed.
 */
function parseDatabaseTimestamp(
  value: Date | string | null | undefined,
): Date | null {
  if (value === null || value === undefined || value === "") return null;

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }

  // A DATETIME has no zone marker, so the Z has to be added by hand. Without it
  // Date() would read the string as local time and shift the result.
  const normalised = value.includes("T") ? value : value.replace(" ", "T");
  const withZone = /(Z|[+-]\d{2}:?\d{2})$/.test(normalised)
    ? normalised
    : `${normalised}Z`;
  const parsed = new Date(withZone);

  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
