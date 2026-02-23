import type { TimeRange } from "@codex-token-spend/shared";

export function getRangeStart(range: TimeRange, nowMs = Date.now()): number | null {
  switch (range) {
    case "24h":
      return nowMs - 24 * 60 * 60 * 1000;
    case "7d":
      return nowMs - 7 * 24 * 60 * 60 * 1000;
    case "30d":
      return nowMs - 30 * 24 * 60 * 60 * 1000;
    case "all":
      return null;
    default:
      return null;
  }
}
