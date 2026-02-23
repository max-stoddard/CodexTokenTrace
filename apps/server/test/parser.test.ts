import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseSessionFile } from "../src/parser.js";

function writeLines(filePath: string, rows: unknown[]): void {
  fs.writeFileSync(filePath, rows.map((row) => JSON.stringify(row)).join("\n"));
}

describe("parseSessionFile", () => {
  it("parses token events, dedupes repeated totals, and attributes prompt deltas", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cts-parser-"));
    const filePath = path.join(dir, "rollout-2026-02-23T01-23-48-019c8818-6e2f-7580-9c4a-ebc573bb2857.jsonl");

    const rows = [
      {
        timestamp: "2026-02-23T01:00:00.000Z",
        type: "session_meta",
        payload: {
          id: "session-1",
          source: { subagent: "review" },
          originator: "codex_cli_rs",
          cwd: "/tmp/project",
          cli_version: "0.104.0"
        }
      },
      {
        timestamp: "2026-02-23T01:00:01.000Z",
        type: "turn_context",
        payload: { model: "gpt-5.3-codex" }
      },
      {
        timestamp: "2026-02-23T01:00:02.000Z",
        type: "event_msg",
        payload: { type: "user_message", message: "first prompt" }
      },
      {
        timestamp: "2026-02-23T01:00:03.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: { total_tokens: 100, input_tokens: 80, output_tokens: 20, cached_input_tokens: 10 },
            last_token_usage: { input_tokens: 80, output_tokens: 20, cached_input_tokens: 10 }
          },
          rate_limits: {
            primary: { used_percent: 10, window_minutes: 300, resets_at: 1771828313 },
            secondary: { used_percent: 5, window_minutes: 10080, resets_at: 1772110437 }
          }
        }
      },
      {
        timestamp: "2026-02-23T01:00:04.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: { total_tokens: 100, input_tokens: 80, output_tokens: 20, cached_input_tokens: 10 },
            last_token_usage: { input_tokens: 80, output_tokens: 20, cached_input_tokens: 10 }
          },
          rate_limits: {
            primary: { used_percent: 10, window_minutes: 300, resets_at: 1771828313 },
            secondary: { used_percent: 5, window_minutes: 10080, resets_at: 1772110437 }
          }
        }
      },
      {
        timestamp: "2026-02-23T01:00:05.000Z",
        type: "event_msg",
        payload: { type: "user_message", message: "second prompt" }
      },
      {
        timestamp: "2026-02-23T01:00:06.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: { total_tokens: 150, input_tokens: 110, output_tokens: 40, cached_input_tokens: 15 },
            last_token_usage: { input_tokens: 30, output_tokens: 20, cached_input_tokens: 5 }
          },
          rate_limits: {
            primary: { used_percent: 15, window_minutes: 300, resets_at: 1771828313 },
            secondary: { used_percent: 8, window_minutes: 10080, resets_at: 1772110437 }
          }
        }
      }
    ];

    writeLines(filePath, rows);

    const parsed = parseSessionFile(filePath, new Map());

    expect(parsed.session.sessionId).toBe("session-1");
    expect(parsed.session.isSubagent).toBe(true);
    expect(parsed.session.source).toBe("subagent");
    expect(parsed.session.totalTokens).toBe(150);
    expect(parsed.prompts).toHaveLength(2);
    expect(parsed.prompts[0].deltaTokens).toBe(0);
    expect(parsed.prompts[1].deltaTokens).toBe(50);
    expect(parsed.prompts[1].model).toBe("gpt-5.3-codex");
    expect(parsed.rateSnapshots).toHaveLength(2);
  });
});
