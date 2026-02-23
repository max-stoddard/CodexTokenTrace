import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigStore } from "../src/config-store.js";
import { createDatabase } from "../src/db.js";
import { Indexer } from "../src/indexer.js";
import { createApp } from "../src/app.js";

let cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanup.reverse()) {
    await fn();
  }
  cleanup = [];
});

function writeJsonl(filePath: string, rows: unknown[]): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, rows.map((row) => JSON.stringify(row)).join("\n"));
}

describe("api integration", () => {
  it("serves overview and prompts from indexed codex session files", async () => {
    const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), "cts-codex-"));
    const appHome = fs.mkdtempSync(path.join(os.tmpdir(), "cts-app-"));
    process.env.CODEX_HOME = codexHome;
    process.env.CODEX_TOKEN_SPEND_HOME = appHome;

    const sessionFile = path.join(codexHome, "sessions", "2026", "02", "23", "rollout-demo-019c8818-6e2f-7580-9c4a-ebc573bb2857.jsonl");

    writeJsonl(sessionFile, [
      {
        timestamp: "2026-02-23T01:00:00.000Z",
        type: "session_meta",
        payload: {
          id: "demo-session",
          source: "cli",
          originator: "codex_cli_rs",
          cwd: "/tmp/demo",
          cli_version: "0.104.0"
        }
      },
      {
        timestamp: "2026-02-23T01:00:01.000Z",
        type: "turn_context",
        payload: {
          model: "gpt-5.3-codex",
          cwd: "/tmp/demo"
        }
      },
      {
        timestamp: "2026-02-23T01:00:02.000Z",
        type: "event_msg",
        payload: {
          type: "user_message",
          message: "explain token usage"
        }
      },
      {
        timestamp: "2026-02-23T01:00:03.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 120,
              output_tokens: 40,
              cached_input_tokens: 20,
              total_tokens: 160
            },
            last_token_usage: {
              input_tokens: 120,
              output_tokens: 40,
              cached_input_tokens: 20,
              total_tokens: 160
            }
          },
          rate_limits: {
            primary: { used_percent: 20, window_minutes: 300, resets_at: 1771828313 },
            secondary: { used_percent: 10, window_minutes: 10080, resets_at: 1772110437 }
          }
        }
      },
      {
        timestamp: "2026-02-23T01:00:04.000Z",
        type: "event_msg",
        payload: {
          type: "user_message",
          message: "second prompt"
        }
      },
      {
        timestamp: "2026-02-23T01:00:05.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 180,
              output_tokens: 60,
              cached_input_tokens: 30,
              total_tokens: 240
            },
            last_token_usage: {
              input_tokens: 60,
              output_tokens: 20,
              cached_input_tokens: 10,
              total_tokens: 80
            }
          },
          rate_limits: {
            primary: { used_percent: 24, window_minutes: 300, resets_at: 1771828313 },
            secondary: { used_percent: 12, window_minutes: 10080, resets_at: 1772110437 }
          }
        }
      }
    ]);

    const configStore = new ConfigStore();
    configStore.save({
      codexHome,
      primaryCapTokens: 1000,
      secondaryCapTokens: 10000
    });

    const db = createDatabase(configStore);
    const indexer = new Indexer(db, configStore);
    await indexer.requestReindex("full");

    const app = createApp(indexer, configStore);

    cleanup.push(async () => {
      await app.close();
      await indexer.close();
      db.close();
    });

    const overviewRes = await app.inject({ method: "GET", url: "/api/overview?range=all" });
    expect(overviewRes.statusCode).toBe(200);
    const overview = overviewRes.json();
    expect(overview.totalTokens).toBeGreaterThan(0);
    expect(overview.budgets[0].remainingTokens).toBe(760);

    const promptsRes = await app.inject({ method: "GET", url: "/api/prompts?range=all&limit=10" });
    expect(promptsRes.statusCode).toBe(200);
    const prompts = promptsRes.json();
    expect(prompts.items.length).toBeGreaterThan(0);
    expect(typeof prompts.items[0].maskedText).toBe("string");
  });
});
