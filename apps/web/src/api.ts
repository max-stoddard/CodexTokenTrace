import type {
  DashboardConfig,
  DailyPoint,
  HealthResponse,
  ModelSpend,
  OverviewResponse,
  PagedResult,
  ProjectSpend,
  PromptSpend,
  SessionSummary,
  SourceFilter,
  TimeRange
} from "@codex-token-spend/shared";

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "http://127.0.0.1:4100";

export interface FetchFilters {
  range: TimeRange;
  source: SourceFilter;
  model?: string;
  project?: string;
  limit?: number;
}

function toQuery(filters: FetchFilters): string {
  const params = new URLSearchParams();
  params.set("range", filters.range);
  params.set("source", filters.source);
  if (filters.model) {
    params.set("model", filters.model);
  }
  if (filters.project) {
    params.set("project", filters.project);
  }
  if (typeof filters.limit === "number") {
    params.set("limit", String(filters.limit));
  }
  return params.toString();
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: {
      "Content-Type": "application/json"
    },
    ...init
  });

  if (!res.ok) {
    throw new Error(`Request failed (${res.status})`);
  }

  return (await res.json()) as T;
}

export function fetchHealth(): Promise<HealthResponse> {
  return request<HealthResponse>("/api/health");
}

export function fetchConfig(): Promise<DashboardConfig> {
  return request<DashboardConfig>("/api/config");
}

export function updateConfig(payload: Partial<DashboardConfig>): Promise<DashboardConfig> {
  return request<DashboardConfig>("/api/config", {
    method: "PUT",
    body: JSON.stringify(payload)
  });
}

export function reindex(mode: "incremental" | "full" = "incremental"): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>("/api/reindex", {
    method: "POST",
    body: JSON.stringify({ mode })
  });
}

export function fetchOverview(filters: FetchFilters): Promise<OverviewResponse> {
  return request<OverviewResponse>(`/api/overview?${toQuery(filters)}`);
}

export function fetchDaily(filters: FetchFilters): Promise<DailyPoint[]> {
  return request<DailyPoint[]>(`/api/timeseries/daily?${toQuery(filters)}`);
}

export function fetchModels(filters: FetchFilters): Promise<ModelSpend[]> {
  return request<ModelSpend[]>(`/api/models?${toQuery(filters)}`);
}

export function fetchPrompts(filters: FetchFilters): Promise<PagedResult<PromptSpend>> {
  return request<PagedResult<PromptSpend>>(`/api/prompts?${toQuery(filters)}`);
}

export function fetchSessions(filters: FetchFilters): Promise<PagedResult<SessionSummary>> {
  return request<PagedResult<SessionSummary>>(`/api/sessions?${toQuery(filters)}`);
}

export function fetchProjects(filters: FetchFilters): Promise<ProjectSpend[]> {
  return request<ProjectSpend[]>(`/api/projects?${toQuery(filters)}`);
}

export function revealPrompt(id: string): Promise<{ id: string; fullText: string }> {
  return request<{ id: string; fullText: string }>(`/api/prompts/${encodeURIComponent(id)}/reveal`);
}
