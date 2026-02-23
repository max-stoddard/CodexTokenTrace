import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigStore } from "../src/config-store.js";
import { createDatabase } from "../src/db.js";
import { getOverview } from "../src/queries.js";

describe("overview budgets", () => {
  it("computes exact remaining tokens from caps and used percent", () => {
    const appHome = fs.mkdtempSync(path.join(os.tmpdir(), "cts-overview-"));
    process.env.CODEX_TOKEN_SPEND_HOME = appHome;

    const store = new ConfigStore();
    const db = createDatabase(store);

    db.prepare(
      `
      INSERT INTO sessions (
        session_id, file_path, source, source_raw, originator, cwd, started_at, ended_at,
        total_tokens, input_tokens, output_tokens, cached_input_tokens, is_subagent,
        cli_version, model_summary
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `
    ).run(
      "session-1",
      "/tmp/session.jsonl",
      "cli",
      "cli",
      "codex_cli_rs",
      "/tmp/project",
      Date.now() - 1_000,
      Date.now(),
      300,
      200,
      100,
      50,
      0,
      "0.1.0",
      "gpt-5.3-codex"
    );

    db.prepare(
      `
      INSERT INTO prompts (
        id, session_id, ts, text_masked, text_full, text_full_hash, model,
        delta_tokens, input_tokens, output_tokens, cached_input_tokens, char_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `
    ).run(
      "p1",
      "session-1",
      Date.now(),
      "hello",
      "hello",
      "hash",
      "gpt-5.3-codex",
      300,
      200,
      100,
      50,
      5
    );

    db.prepare(
      `
      INSERT INTO rate_snapshots (
        session_id, ts, primary_used_percent, primary_resets_at,
        secondary_used_percent, secondary_resets_at, window_primary_min, window_secondary_min
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `
    ).run("session-1", Date.now(), 25, 1771828313, 40, 1772110437, 300, 10080);

    const overview = getOverview(
      db,
      { range: "all", source: "all" },
      {
        codexHome: "/tmp/.codex",
        primaryCapTokens: 1000,
        secondaryCapTokens: 10000,
        maskPromptsByDefault: true
      },
      Date.now()
    );

    expect(overview.totalTokens).toBe(300);
    expect(overview.budgets[0].remainingTokens).toBe(750);
    expect(overview.budgets[1].remainingTokens).toBe(6000);
    expect(overview.budgets[0].remainingPercent).toBe(75);

    db.close();
  });
});
