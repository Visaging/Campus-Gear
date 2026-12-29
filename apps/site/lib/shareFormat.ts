// apps/site/lib/shareFormat.ts — defensive readers for share payload JSON

import { ShareResponse } from "./share";

export type PayloadRecord = Record<string, unknown>;

export function payloadOf(share: ShareResponse): PayloadRecord | null {
  const value = share.payload;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as PayloadRecord;
}

export function asRecord(value: unknown): PayloadRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as PayloadRecord;
}

export function asString(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return fallback;
}

export function asNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function asBool(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "true";
}

export function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => asString(item).trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

export function asRecordArray(value: unknown): PayloadRecord[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => asRecord(item)).filter((item): item is PayloadRecord => item !== null);
}

/** Reads a list that may be an array, a JSON-encoded array string or a CSV string. */
export function asFlexibleList(value: unknown): string[] {
  if (Array.isArray(value)) return asStringArray(value);
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return asStringArray(parsed);
      } catch {
        // fall through to CSV splitting
      }
    }
  }
  return asStringArray(value);
}

/** Rounds to at most `digits` decimals and trims trailing zeros. */
export function fmtNum(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Number(value.toFixed(digits));
  return String(rounded);
}

const MONTHS = [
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

function parseDateParts(raw: string): { y: number; m: number; d: number; time: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (dateOnly) {
    const y = Number(dateOnly[1]);
    const m = Number(dateOnly[2]);
    const d = Number(dateOnly[3]);
    const timeMatch = /[T ](\d{2}):(\d{2})/.exec(trimmed);
    const time = timeMatch ? `${timeMatch[1]}:${timeMatch[2]}` : "";
    return { y, m, d, time };
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  const hours = String(parsed.getHours()).padStart(2, "0");
  const minutes = String(parsed.getMinutes()).padStart(2, "0");
  return {
    y: parsed.getFullYear(),
    m: parsed.getMonth() + 1,
    d: parsed.getDate(),
    time: `${hours}:${minutes}`,
  };
}

/** "2026-12-29" or ISO timestamp -> "29 Dec 2026". Returns "" when unknown. */
export function fmtDate(value: unknown): string {
  const parts = parseDateParts(asString(value));
  if (!parts) return "";
  return `${parts.d} ${MONTHS[parts.m - 1] ?? ""} ${parts.y}`.trim();
}

/** Timestamp -> "29 Dec 2026, 14:05". Returns "" when unknown. */
export function fmtDateTime(value: unknown): string {
  const parts = parseDateParts(asString(value));
  if (!parts) return "";
  const date = `${parts.d} ${MONTHS[parts.m - 1] ?? ""} ${parts.y}`.trim();
  return parts.time ? `${date}, ${parts.time}` : date;
}

/** Seconds -> "1m 45s" / "42s". */
export function fmtDuration(totalSeconds: number): string {
  const secs = Math.max(0, Math.round(totalSeconds));
  const mins = Math.floor(secs / 60);
  const rest = secs % 60;
  if (mins === 0) return `${rest}s`;
  return `${mins}m ${rest}s`;
}

/** Metres -> "850 m" or "1.2 km". */
export function fmtDistance(metres: number): string {
  if (!Number.isFinite(metres) || metres <= 0) return "0 m";
  if (metres >= 1000) return `${fmtNum(metres / 1000, 1)} km`;
  return `${Math.round(metres)} m`;
}

/** Only allow http(s) links from payloads; anything else returns null. */
export function safeHttpUrl(value: unknown): string | null {
  const raw = asString(value).trim();
  if (!/^https?:\/\//i.test(raw)) return null;
  return raw;
}
