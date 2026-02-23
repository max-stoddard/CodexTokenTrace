import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface ParsedPrompt {
  id: string;
  sessionId: string;
  ts: number;
  textMasked: string;
  textFull: string;
  textFullHash: string;
  model: string;
  deltaTokens: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  charCount: number;
}

export interface ParsedRateSnapshot {
  sessionId: string;
  ts: number;
  primaryUsedPercent: number | null;
  primaryResetsAt: number | null;
  secondaryUsedPercent: number | null;
  secondaryResetsAt: number | null;
  windowPrimaryMin: number | null;
  windowSecondaryMin: number | null;
}

export interface ParsedSession {
  sessionId: string;
  source: string;
  sourceRaw: string;
  originator: string;
  cwd: string;
  startedAt: number;
  endedAt: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  isSubagent: boolean;
  cliVersion: string;
  modelSummary: string;
}

export interface ParsedFile {
  session: ParsedSession;
  prompts: ParsedPrompt[];
  rateSnapshots: ParsedRateSnapshot[];
  warnings: string[];
}

interface ModelEvent {
  ts: number;
  model: string;
}

interface PromptEvent {
  ts: number;
  text: string;
  assigned: boolean;
}

interface TokenEvent {
  ts: number;
  total: number | null;
  totalInput: number;
  totalOutput: number;
  totalCached: number;
  lastInput: number;
  lastOutput: number;
  lastCached: number;
  primaryUsedPercent: number | null;
  primaryResetsAt: number | null;
  secondaryUsedPercent: number | null;
  secondaryResetsAt: number | null;
  windowPrimaryMin: number | null;
  windowSecondaryMin: number | null;
}

export type TuiFallbackMap = Map<string, Array<{ ts: number; total: number }>>;

function parseTimestamp(value: unknown): number | null {
  if (typeof value === "number") {
    // treat as unix seconds if plausible
    if (value > 1_000_000_000 && value < 10_000_000_000) {
      return value * 1000;
    }
    return value;
  }
  if (typeof value !== "string") {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function filenameSessionId(filePath: string): string {
  const base = path.basename(filePath, ".jsonl");
  const parts = base.split("-");
  return parts.length >= 7 ? parts.slice(-5).join("-") : base;
}

function normalizeSource(source: unknown): { normalized: string; raw: string; isSubagent: boolean } {
  if (typeof source === "string") {
    const lower = source.toLowerCase();
    if (lower === "cli") {
      return { normalized: "cli", raw: source, isSubagent: false };
    }
    if (lower === "vscode") {
      return { normalized: "vscode", raw: source, isSubagent: false };
    }
    if (lower === "exec") {
      return { normalized: "exec", raw: source, isSubagent: false };
    }
    if (lower.includes("subagent")) {
      return { normalized: "subagent", raw: source, isSubagent: true };
    }
    return { normalized: lower || "unknown", raw: source, isSubagent: false };
  }

  if (source && typeof source === "object") {
    const maybeSubagent = (source as { subagent?: unknown }).subagent;
    if (typeof maybeSubagent === "string" && maybeSubagent.trim()) {
      return {
        normalized: "subagent",
        raw: `subagent:${maybeSubagent}`,
        isSubagent: true
      };
    }
    return {
      normalized: "subagent",
      raw: JSON.stringify(source),
      isSubagent: true
    };
  }

  return { normalized: "unknown", raw: "unknown", isSubagent: false };
}

function maskPrompt(text: string): string {
  const condensed = text.replace(/\s+/g, " ").trim();
  if (!condensed) {
    return "(empty prompt)";
  }
  const preview = condensed.slice(0, 80);
  const maskedTail = condensed.length > 80 ? "..." : "";
  return `${preview}${maskedTail}`;
}

function hashText(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function nearestModel(models: ModelEvent[], ts: number): string {
  let selected = "unknown";
  for (const item of models) {
    if (item.ts <= ts) {
      selected = item.model;
    } else {
      break;
    }
  }
  return selected;
}

function dedupeTokenEvents(events: TokenEvent[]): TokenEvent[] {
  const output: TokenEvent[] = [];
  let previousTotal: number | null = null;
  for (const event of events) {
    if (event.total !== null && event.total === previousTotal) {
      continue;
    }
    output.push(event);
    previousTotal = event.total;
  }
  return output;
}

function toNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function parseTuiFallback(logPath: string): TuiFallbackMap {
  const map: TuiFallbackMap = new Map();
  if (!fs.existsSync(logPath)) {
    return map;
  }

  const content = fs.readFileSync(logPath, "utf8");
  const regex = /^(\S+)\s+.*thread_id=([0-9a-f-]+).*total_usage_tokens=(\d+)/;

  for (const line of content.split(/\r?\n/)) {
    const match = line.match(regex);
    if (!match) {
      continue;
    }
    const ts = parseTimestamp(match[1]);
    const sessionId = match[2];
    const total = Number.parseInt(match[3], 10);
    if (ts === null || !Number.isFinite(total)) {
      continue;
    }
    const list = map.get(sessionId) ?? [];
    list.push({ ts, total });
    map.set(sessionId, list);
  }

  for (const [key, value] of map.entries()) {
    value.sort((a, b) => a.ts - b.ts);
    map.set(key, value);
  }

  return map;
}

export function parseSessionFile(filePath: string, tuiFallback: TuiFallbackMap): ParsedFile {
  const warnings: string[] = [];
  const models: ModelEvent[] = [];
  const prompts: PromptEvent[] = [];
  const tokenEvents: TokenEvent[] = [];

  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
  let metaSessionId = "";
  let sourceNorm = "unknown";
  let sourceRaw = "unknown";
  let isSubagent = false;
  let originator = "unknown";
  let cwd = "(unknown)";
  let cliVersion = "unknown";
  let startedAt = Number.MAX_SAFE_INTEGER;
  let endedAt = 0;

  for (const line of lines) {
    let row: any;
    try {
      row = JSON.parse(line);
    } catch {
      warnings.push("Malformed JSON line skipped.");
      continue;
    }

    const rowTs = parseTimestamp(row.timestamp) ?? Date.now();
    if (rowTs < startedAt) {
      startedAt = rowTs;
    }
    if (rowTs > endedAt) {
      endedAt = rowTs;
    }

    if (row.type === "session_meta" && row.payload) {
      if (typeof row.payload.id === "string" && row.payload.id) {
        metaSessionId = row.payload.id;
      }
      const normalizedSource = normalizeSource(row.payload.source);
      sourceNorm = normalizedSource.normalized;
      sourceRaw = normalizedSource.raw;
      isSubagent = normalizedSource.isSubagent;
      originator = typeof row.payload.originator === "string" ? row.payload.originator : "unknown";
      cwd = typeof row.payload.cwd === "string" ? row.payload.cwd : "(unknown)";
      cliVersion = typeof row.payload.cli_version === "string" ? row.payload.cli_version : "unknown";
      continue;
    }

    if (row.type === "turn_context" && row.payload) {
      const model = typeof row.payload.model === "string" ? row.payload.model : "unknown";
      models.push({ ts: rowTs, model });
      if (typeof row.payload.cwd === "string") {
        cwd = row.payload.cwd;
      }
      continue;
    }

    if (row.type === "event_msg" && row.payload?.type === "user_message") {
      const rawPrompt =
        typeof row.payload.message === "string"
          ? row.payload.message
          : typeof row.payload.text === "string"
            ? row.payload.text
            : "";
      prompts.push({ ts: rowTs, text: rawPrompt, assigned: false });
      continue;
    }

    if (row.type === "event_msg" && row.payload?.type === "token_count") {
      const info = row.payload.info;
      const totalUsage = info?.total_token_usage;
      const lastUsage = info?.last_token_usage;
      const rateLimits = row.payload.rate_limits;
      tokenEvents.push({
        ts: rowTs,
        total: typeof totalUsage?.total_tokens === "number" ? totalUsage.total_tokens : null,
        totalInput: toNumber(totalUsage?.input_tokens),
        totalOutput: toNumber(totalUsage?.output_tokens),
        totalCached: toNumber(totalUsage?.cached_input_tokens),
        lastInput: toNumber(lastUsage?.input_tokens),
        lastOutput: toNumber(lastUsage?.output_tokens),
        lastCached: toNumber(lastUsage?.cached_input_tokens),
        primaryUsedPercent:
          typeof rateLimits?.primary?.used_percent === "number" ? rateLimits.primary.used_percent : null,
        primaryResetsAt:
          typeof rateLimits?.primary?.resets_at === "number" ? rateLimits.primary.resets_at : null,
        secondaryUsedPercent:
          typeof rateLimits?.secondary?.used_percent === "number" ? rateLimits.secondary.used_percent : null,
        secondaryResetsAt:
          typeof rateLimits?.secondary?.resets_at === "number" ? rateLimits.secondary.resets_at : null,
        windowPrimaryMin:
          typeof rateLimits?.primary?.window_minutes === "number" ? rateLimits.primary.window_minutes : null,
        windowSecondaryMin:
          typeof rateLimits?.secondary?.window_minutes === "number" ? rateLimits.secondary.window_minutes : null
      });
      continue;
    }
  }

  const sessionId = metaSessionId || filenameSessionId(filePath);

  if (startedAt === Number.MAX_SAFE_INTEGER) {
    startedAt = Date.now();
  }
  if (endedAt === 0) {
    endedAt = startedAt;
  }

  let effectiveTokenEvents = tokenEvents
    .filter((item) => item.total !== null)
    .sort((a, b) => a.ts - b.ts);

  if (effectiveTokenEvents.length === 0) {
    const fallback = tuiFallback.get(sessionId) ?? [];
    if (fallback.length > 0) {
      warnings.push("Used TUI fallback token totals for this session.");
      effectiveTokenEvents = fallback.map((item) => ({
        ts: item.ts,
        total: item.total,
        totalInput: 0,
        totalOutput: 0,
        totalCached: 0,
        lastInput: 0,
        lastOutput: 0,
        lastCached: 0,
        primaryUsedPercent: null,
        primaryResetsAt: null,
        secondaryUsedPercent: null,
        secondaryResetsAt: null,
        windowPrimaryMin: null,
        windowSecondaryMin: null
      }));
    }
  }

  const dedupedEvents = dedupeTokenEvents(effectiveTokenEvents);
  prompts.sort((a, b) => a.ts - b.ts);
  models.sort((a, b) => a.ts - b.ts);

  const parsedPrompts: ParsedPrompt[] = prompts.map((prompt, index) => ({
    id: `${sessionId}:${index}`,
    sessionId,
    ts: prompt.ts,
    textMasked: maskPrompt(prompt.text),
    textFull: prompt.text,
    textFullHash: hashText(prompt.text),
    model: nearestModel(models, prompt.ts),
    deltaTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    charCount: prompt.text.length
  }));

  let previousTotal: number | null = null;
  for (const event of dedupedEvents) {
    const current = event.total;
    if (current === null) {
      continue;
    }
    const delta = previousTotal === null ? 0 : current - previousTotal;
    previousTotal = current;
    if (delta <= 0) {
      continue;
    }

    let assignedIndex = -1;
    for (let i = parsedPrompts.length - 1; i >= 0; i -= 1) {
      if (parsedPrompts[i].ts <= event.ts && !prompts[i].assigned) {
        assignedIndex = i;
        break;
      }
    }

    if (assignedIndex >= 0) {
      parsedPrompts[assignedIndex].deltaTokens = delta;
      parsedPrompts[assignedIndex].inputTokens = event.lastInput;
      parsedPrompts[assignedIndex].outputTokens = event.lastOutput;
      parsedPrompts[assignedIndex].cachedInputTokens = event.lastCached;
      prompts[assignedIndex].assigned = true;
    }
  }

  const lastToken = dedupedEvents.length > 0 ? dedupedEvents[dedupedEvents.length - 1] : null;
  const modelSummary = Array.from(new Set(parsedPrompts.map((item) => item.model))).slice(0, 5).join(", ");

  const session: ParsedSession = {
    sessionId,
    source: sourceNorm,
    sourceRaw,
    originator,
    cwd,
    startedAt,
    endedAt,
    totalTokens: lastToken?.total ?? parsedPrompts.reduce((sum, item) => sum + item.deltaTokens, 0),
    inputTokens: lastToken?.totalInput ?? parsedPrompts.reduce((sum, item) => sum + item.inputTokens, 0),
    outputTokens: lastToken?.totalOutput ?? parsedPrompts.reduce((sum, item) => sum + item.outputTokens, 0),
    cachedInputTokens:
      lastToken?.totalCached ?? parsedPrompts.reduce((sum, item) => sum + item.cachedInputTokens, 0),
    isSubagent,
    cliVersion,
    modelSummary: modelSummary || "unknown"
  };

  const rateSnapshots: ParsedRateSnapshot[] = dedupedEvents.map((event) => ({
    sessionId,
    ts: event.ts,
    primaryUsedPercent: event.primaryUsedPercent,
    primaryResetsAt: event.primaryResetsAt,
    secondaryUsedPercent: event.secondaryUsedPercent,
    secondaryResetsAt: event.secondaryResetsAt,
    windowPrimaryMin: event.windowPrimaryMin,
    windowSecondaryMin: event.windowSecondaryMin
  }));

  return {
    session,
    prompts: parsedPrompts,
    rateSnapshots,
    warnings
  };
}
