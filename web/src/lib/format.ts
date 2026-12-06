import { TUSD8_DECIMALS } from "@aevum-kit/aevum";
import { formatUnits, parseUnits } from "viem";

export function short(value: string, head = 6, tail = 4): string {
  return value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
}

/** tUSD8 units -> "1.50", "0.000123": at least 2 decimals, at most 6. */
export function formatAmount(units: bigint): string {
  const [whole, frac = ""] = formatUnits(units, TUSD8_DECIMALS).split(".");
  return `${Number(whole).toLocaleString("en-US")}.${frac.padEnd(2, "0")}`;
}

/** "12.5" -> units. Undefined if it isn't a positive amount with at most 6 decimals. */
export function parseAmount(text: string): bigint | undefined {
  const t = text.trim().replace(/,/g, "");
  if (!/^\d{1,12}(\.\d{1,6})?$/.test(t)) return undefined;
  const v = parseUnits(t, TUSD8_DECIMALS);
  return v > 0n ? v : undefined;
}

/** "in 3 hours", "in 6 days", "2 minutes ago". */
export function relativeTime(unixSeconds: bigint, nowMs = Date.now()): string {
  const diff = Number(unixSeconds) - Math.floor(nowMs / 1000);
  const abs = Math.abs(diff);
  const [n, unit] =
    abs < 90 ? [abs, "second"] : abs < 5400 ? [Math.round(abs / 60), "minute"] : abs < 129600 ? [Math.round(abs / 3600), "hour"] : [Math.round(abs / 86400), "day"];
  const phrase = `${n} ${unit}${n === 1 ? "" : "s"}`;
  return diff >= 0 ? `in ${phrase}` : `${phrase} ago`;
}

export function dateTime(unixSeconds: bigint): string {
  return new Date(Number(unixSeconds) * 1000).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

export const EXPIRY_CHOICES = [
  { label: "1 hour", seconds: 3600 },
  { label: "1 day", seconds: 86400 },
  { label: "7 days", seconds: 7 * 86400 },
  { label: "30 days", seconds: 30 * 86400 },
] as const;
