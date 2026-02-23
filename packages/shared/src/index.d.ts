export type TimeRange = "24h" | "7d" | "30d" | "all";
export type SourceFilter = "all" | "cli" | "vscode" | "exec" | "subagent";
export interface DashboardConfig {
    codexHome: string;
    primaryCapTokens: number | null;
    secondaryCapTokens: number | null;
    maskPromptsByDefault: boolean;
}
export interface RateLimitSnapshot {
    ts: number;
    primaryUsedPercent: number | null;
    primaryResetsAt: number | null;
    primaryWindowMinutes: number | null;
    secondaryUsedPercent: number | null;
    secondaryResetsAt: number | null;
    secondaryWindowMinutes: number | null;
}
export interface RemainingBudget {
    window: "5h" | "7d";
    usedPercent: number | null;
    remainingPercent: number | null;
    remainingTokens: number | null;
    resetAt: number | null;
    windowMinutes: number | null;
    capTokens: number | null;
    hasCapConfigured: boolean;
}
export interface RootCauseInsight {
    id: string;
    title: string;
    detail: string;
    value: string;
}
export interface OverviewResponse {
    totalTokens: number;
    budgets: RemainingBudget[];
    rateSnapshot: RateLimitSnapshot | null;
    rootCauseInsights: RootCauseInsight[];
    lastIndexedAt: number | null;
}
export interface DailyPoint {
    day: string;
    tokens: number;
}
export interface ModelSpend {
    model: string;
    tokens: number;
}
export interface PromptSpend {
    id: string;
    sessionId: string;
    ts: number;
    model: string;
    maskedText: string;
    fullTextHash: string;
    deltaTokens: number;
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
    charCount: number;
    source: string;
    cwd: string;
}
export interface SessionSummary {
    sessionId: string;
    source: string;
    originator: string;
    cwd: string;
    startedAt: number;
    endedAt: number;
    totalTokens: number;
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
    promptCount: number;
    modelSummary: string;
    isSubagent: boolean;
    cliVersion: string;
}
export interface ProjectSpend {
    cwd: string;
    sessions: number;
    prompts: number;
    tokens: number;
}
export interface HealthResponse {
    ok: boolean;
    filesTracked: number;
    sessionsTracked: number;
    promptsTracked: number;
    parseWarnings: number;
    lastScanAt: number | null;
}
export interface PagedResult<T> {
    items: T[];
    total: number;
}
