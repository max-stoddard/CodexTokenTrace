import type Database from "better-sqlite3";
import type {
  DashboardConfig,
  DailyPoint,
  HealthResponse,
  ModelSpend,
  OverviewResponse,
  PagedResult,
  ProjectSpend,
  PromptSpend,
  RemainingBudget,
  RootCauseInsight,
  SessionSummary,
  SourceFilter,
  TimeRange
} from "@codex-token-spend/shared";
import { getRangeStart } from "./range.js";

export interface QueryFilters {
  range: TimeRange;
  source: SourceFilter;
  model?: string;
  project?: string;
}

interface SqlWhere {
  sql: string;
  params: unknown[];
}

function buildPromptWhere(filters: QueryFilters): SqlWhere {
  const start = getRangeStart(filters.range);
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (start !== null) {
    clauses.push("p.ts >= ?");
    params.push(start);
  }

  if (filters.source && filters.source !== "all") {
    if (filters.source === "subagent") {
      clauses.push("s.is_subagent = 1");
    } else {
      clauses.push("s.source = ?");
      params.push(filters.source);
    }
  }

  if (filters.model && filters.model.trim()) {
    clauses.push("p.model = ?");
    params.push(filters.model.trim());
  }

  if (filters.project && filters.project.trim()) {
    clauses.push("s.cwd LIKE ?");
    params.push(`%${filters.project.trim()}%`);
  }

  return {
    sql: clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "",
    params
  };
}

function computeBudget(
  usedPercent: number | null,
  resetAt: number | null,
  windowMinutes: number | null,
  capTokens: number | null,
  window: "5h" | "7d"
): RemainingBudget {
  const remainingPercent = usedPercent === null ? null : Math.max(0, 100 - usedPercent);
  const remainingTokens =
    usedPercent === null || capTokens === null
      ? null
      : Math.max(0, Math.floor(capTokens * (1 - usedPercent / 100)));

  return {
    window,
    usedPercent,
    remainingPercent,
    remainingTokens,
    resetAt,
    windowMinutes,
    capTokens,
    hasCapConfigured: capTokens !== null
  };
}

export function getHealth(db: Database.Database, lastScanAt: number | null): HealthResponse {
  const files = db.prepare(`SELECT COUNT(*) as count FROM files`).get() as { count: number };
  const sessions = db.prepare(`SELECT COUNT(*) as count FROM sessions`).get() as { count: number };
  const prompts = db.prepare(`SELECT COUNT(*) as count FROM prompts`).get() as { count: number };
  const parseWarnings = db
    .prepare(`SELECT COALESCE(SUM(warning_count), 0) as count FROM files WHERE parse_status != 'ok'`)
    .get() as { count: number };

  return {
    ok: true,
    filesTracked: files.count,
    sessionsTracked: sessions.count,
    promptsTracked: prompts.count,
    parseWarnings: parseWarnings.count,
    lastScanAt
  };
}

export function getOverview(
  db: Database.Database,
  filters: QueryFilters,
  config: DashboardConfig,
  lastIndexedAt: number | null
): OverviewResponse {
  const where = buildPromptWhere(filters);
  const totalRow = db
    .prepare(
      `
      SELECT COALESCE(SUM(p.delta_tokens), 0) as total
      FROM prompts p
      JOIN sessions s ON s.session_id = p.session_id
      ${where.sql}
      `
    )
    .get(...where.params) as { total: number };

  const rateRow = db
    .prepare(
      `
      SELECT
        ts,
        primary_used_percent as primaryUsedPercent,
        primary_resets_at as primaryResetsAt,
        window_primary_min as primaryWindowMinutes,
        secondary_used_percent as secondaryUsedPercent,
        secondary_resets_at as secondaryResetsAt,
        window_secondary_min as secondaryWindowMinutes
      FROM rate_snapshots
      ORDER BY ts DESC
      LIMIT 1
      `
    )
    .get() as
    | {
        ts: number;
        primaryUsedPercent: number | null;
        primaryResetsAt: number | null;
        primaryWindowMinutes: number | null;
        secondaryUsedPercent: number | null;
        secondaryResetsAt: number | null;
        secondaryWindowMinutes: number | null;
      }
    | undefined;

  const budgets: RemainingBudget[] = [
    computeBudget(
      rateRow?.primaryUsedPercent ?? null,
      rateRow?.primaryResetsAt ?? null,
      rateRow?.primaryWindowMinutes ?? 300,
      config.primaryCapTokens,
      "5h"
    ),
    computeBudget(
      rateRow?.secondaryUsedPercent ?? null,
      rateRow?.secondaryResetsAt ?? null,
      rateRow?.secondaryWindowMinutes ?? 10080,
      config.secondaryCapTokens,
      "7d"
    )
  ];

  const insights = buildRootCauseInsights(db, where, totalRow.total);

  return {
    totalTokens: totalRow.total,
    budgets,
    rateSnapshot: rateRow
      ? {
          ts: rateRow.ts,
          primaryUsedPercent: rateRow.primaryUsedPercent,
          primaryResetsAt: rateRow.primaryResetsAt,
          primaryWindowMinutes: rateRow.primaryWindowMinutes,
          secondaryUsedPercent: rateRow.secondaryUsedPercent,
          secondaryResetsAt: rateRow.secondaryResetsAt,
          secondaryWindowMinutes: rateRow.secondaryWindowMinutes
        }
      : null,
    rootCauseInsights: insights,
    lastIndexedAt
  };
}

function buildRootCauseInsights(db: Database.Database, where: SqlWhere, totalTokens: number): RootCauseInsight[] {
  const insights: RootCauseInsight[] = [];

  const longPrompt = db
    .prepare(
      `
      SELECT p.id, p.char_count as charCount, p.delta_tokens as deltaTokens, p.text_masked as textMasked
      FROM prompts p
      JOIN sessions s ON s.session_id = p.session_id
      ${where.sql}
      ORDER BY p.char_count DESC, p.delta_tokens DESC
      LIMIT 1
      `
    )
    .get(...where.params) as
    | { id: string; charCount: number; deltaTokens: number; textMasked: string }
    | undefined;

  if (longPrompt) {
    const share = totalTokens > 0 ? ((longPrompt.deltaTokens / totalTokens) * 100).toFixed(1) : "0.0";
    insights.push({
      id: "long_prompt",
      title: "Longest prompt impact",
      value: `${longPrompt.charCount.toLocaleString()} chars`,
      detail: `Top long prompt consumed ${longPrompt.deltaTokens.toLocaleString()} tokens (${share}% of range total).`
    });
  }

  const hotspotSession = db
    .prepare(
      `
      SELECT s.session_id as sessionId, s.cwd as cwd, COALESCE(SUM(p.delta_tokens), 0) as tokens
      FROM sessions s
      JOIN prompts p ON p.session_id = s.session_id
      ${where.sql}
      GROUP BY s.session_id, s.cwd
      ORDER BY tokens DESC
      LIMIT 1
      `
    )
    .get(...where.params) as { sessionId: string; cwd: string; tokens: number } | undefined;

  if (hotspotSession) {
    const share = totalTokens > 0 ? ((hotspotSession.tokens / totalTokens) * 100).toFixed(1) : "0.0";
    insights.push({
      id: "session_hotspot",
      title: "Session hotspot",
      value: `${hotspotSession.tokens.toLocaleString()} tokens`,
      detail: `Session ${hotspotSession.sessionId.slice(0, 8)}... drives ${share}% of spend (cwd: ${hotspotSession.cwd}).`
    });
  }

  const dailyRows = db
    .prepare(
      `
      SELECT DATE(p.ts / 1000, 'unixepoch', 'localtime') as day,
             COALESCE(SUM(p.delta_tokens), 0) as tokens
      FROM prompts p
      JOIN sessions s ON s.session_id = p.session_id
      ${where.sql}
      GROUP BY day
      ORDER BY day ASC
      `
    )
    .all(...where.params) as Array<{ day: string; tokens: number }>;

  const spike = dailySpike(dailyRows);
  if (spike) {
    insights.push({
      id: "daily_spike",
      title: "Daily spike vs baseline",
      value: `${spike.ratio.toFixed(2)}x`,
      detail: `${spike.day} used ${spike.tokens.toLocaleString()} tokens vs ${spike.baseline.toLocaleString()} 7-day baseline.`
    });
  }

  return insights;
}

function dailySpike(rows: Array<{ day: string; tokens: number }>): {
  day: string;
  ratio: number;
  tokens: number;
  baseline: number;
} | null {
  if (rows.length < 2) {
    return null;
  }

  let best: { day: string; ratio: number; tokens: number; baseline: number } | null = null;

  for (let i = 0; i < rows.length; i += 1) {
    const start = Math.max(0, i - 7);
    const baselineRows = rows.slice(start, i);
    if (baselineRows.length === 0) {
      continue;
    }
    const baseline = baselineRows.reduce((sum, row) => sum + row.tokens, 0) / baselineRows.length;
    if (baseline <= 0) {
      continue;
    }
    const ratio = rows[i].tokens / baseline;
    if (!best || ratio > best.ratio) {
      best = {
        day: rows[i].day,
        ratio,
        tokens: rows[i].tokens,
        baseline: Math.round(baseline)
      };
    }
  }

  return best;
}

export function getDailyTimeseries(db: Database.Database, filters: QueryFilters): DailyPoint[] {
  const where = buildPromptWhere(filters);
  const rows = db
    .prepare(
      `
      SELECT DATE(p.ts / 1000, 'unixepoch', 'localtime') as day,
             COALESCE(SUM(p.delta_tokens), 0) as tokens
      FROM prompts p
      JOIN sessions s ON s.session_id = p.session_id
      ${where.sql}
      GROUP BY day
      ORDER BY day ASC
      `
    )
    .all(...where.params) as Array<{ day: string; tokens: number }>;

  return rows.map((row) => ({ day: row.day, tokens: row.tokens }));
}

export function getModelUsage(db: Database.Database, filters: QueryFilters): ModelSpend[] {
  const where = buildPromptWhere(filters);
  const rows = db
    .prepare(
      `
      SELECT p.model as model, COALESCE(SUM(p.delta_tokens), 0) as tokens
      FROM prompts p
      JOIN sessions s ON s.session_id = p.session_id
      ${where.sql}
      GROUP BY p.model
      ORDER BY tokens DESC
      `
    )
    .all(...where.params) as Array<{ model: string; tokens: number }>;

  return rows.map((row) => ({ model: row.model, tokens: row.tokens }));
}

export function getPromptSpend(
  db: Database.Database,
  filters: QueryFilters,
  limit: number
): PagedResult<PromptSpend> {
  const where = buildPromptWhere(filters);
  const total = db
    .prepare(
      `
      SELECT COUNT(*) as count
      FROM prompts p
      JOIN sessions s ON s.session_id = p.session_id
      ${where.sql}
      `
    )
    .get(...where.params) as { count: number };

  const rows = db
    .prepare(
      `
      SELECT
        p.id as id,
        p.session_id as sessionId,
        p.ts as ts,
        p.model as model,
        p.text_masked as maskedText,
        p.text_full_hash as fullTextHash,
        p.delta_tokens as deltaTokens,
        p.input_tokens as inputTokens,
        p.output_tokens as outputTokens,
        p.cached_input_tokens as cachedInputTokens,
        p.char_count as charCount,
        s.source as source,
        s.cwd as cwd
      FROM prompts p
      JOIN sessions s ON s.session_id = p.session_id
      ${where.sql}
      ORDER BY p.delta_tokens DESC, p.ts DESC
      LIMIT ?
      `
    )
    .all(...where.params, limit) as PromptSpend[];

  return { items: rows, total: total.count };
}

export function getPromptFullText(db: Database.Database, id: string): string | null {
  const row = db.prepare(`SELECT text_full as textFull FROM prompts WHERE id = ?`).get(id) as
    | { textFull: string }
    | undefined;
  return row?.textFull ?? null;
}

export function getSessionSpend(
  db: Database.Database,
  filters: QueryFilters,
  limit: number
): PagedResult<SessionSummary> {
  const where = buildPromptWhere(filters);

  const grouped = `
    SELECT
      p.session_id as sessionId,
      s.source as source,
      s.originator as originator,
      s.cwd as cwd,
      MIN(p.ts) as startedAt,
      MAX(p.ts) as endedAt,
      COALESCE(SUM(p.delta_tokens), 0) as totalTokens,
      COALESCE(SUM(p.input_tokens), 0) as inputTokens,
      COALESCE(SUM(p.output_tokens), 0) as outputTokens,
      COALESCE(SUM(p.cached_input_tokens), 0) as cachedInputTokens,
      COUNT(*) as promptCount,
      GROUP_CONCAT(DISTINCT p.model) as modelSummary,
      MAX(s.is_subagent) as isSubagent,
      s.cli_version as cliVersion
    FROM prompts p
    JOIN sessions s ON s.session_id = p.session_id
    ${where.sql}
    GROUP BY p.session_id, s.source, s.originator, s.cwd, s.cli_version
  `;

  const total = db.prepare(`SELECT COUNT(*) as count FROM (${grouped})`).get(...where.params) as {
    count: number;
  };

  const rows = db
    .prepare(`${grouped} ORDER BY totalTokens DESC LIMIT ?`)
    .all(...where.params, limit) as Array<
    Omit<SessionSummary, "isSubagent"> & { isSubagent: number }
  >;

  return {
    items: rows.map((row) => ({
      ...row,
      modelSummary: row.modelSummary || "unknown",
      isSubagent: Boolean(row.isSubagent)
    })),
    total: total.count
  };
}

export function getProjectSpend(db: Database.Database, filters: QueryFilters): ProjectSpend[] {
  const where = buildPromptWhere(filters);
  const rows = db
    .prepare(
      `
      SELECT
        s.cwd as cwd,
        COUNT(DISTINCT p.session_id) as sessions,
        COUNT(*) as prompts,
        COALESCE(SUM(p.delta_tokens), 0) as tokens
      FROM prompts p
      JOIN sessions s ON s.session_id = p.session_id
      ${where.sql}
      GROUP BY s.cwd
      ORDER BY tokens DESC
      `
    )
    .all(...where.params) as ProjectSpend[];

  return rows;
}
