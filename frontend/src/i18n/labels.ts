/**
 * Display labels for known backend enum values.
 *
 * The backend keeps returning its raw codes (PENDING, COMPLETED, …); only the
 * on-screen label is translated. Unknown values are never guessed into a
 * translation — they fall back to the same humanized text used before.
 */
import i18n from "@/i18n";

export type StatusGroup =
  | "overall"
  | "production"
  | "target"
  | "invitation"
  | "period"
  | "department"
  | "scope"
  | "holidayType";

function humanizeFallback(value: string): string {
  const lower = value.toLowerCase().replace(/_/g, " ");
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/** Translate a known enum code, or return the safe humanized fallback. */
export function enumLabel(
  group: StatusGroup,
  value: string | null | undefined,
  fallback?: string,
): string {
  if (!value) return fallback ?? "—";
  const key = `statuses:${group}.${value}`;
  if (i18n.exists(key)) return i18n.t(key);
  return fallback ?? humanizeFallback(value);
}
