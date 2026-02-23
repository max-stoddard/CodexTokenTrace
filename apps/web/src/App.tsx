import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { DashboardConfig, SourceFilter, TimeRange } from "@codex-token-spend/shared";
import {
  fetchConfig,
  fetchDaily,
  fetchHealth,
  fetchModels,
  fetchOverview,
  fetchProjects,
  fetchPrompts,
  fetchSessions,
  reindex,
  revealPrompt,
  updateConfig
} from "./api";

const POLL_MS = 5000;

function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return "-";
  }
  return value.toLocaleString();
}

function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return "-";
  }
  return `${value.toFixed(1)}%`;
}

function formatDateTime(epochSeconds: number | null | undefined): string {
  if (!epochSeconds) {
    return "-";
  }
  return new Date(epochSeconds * 1000).toLocaleString();
}

function formatRelative(msEpoch: number | null | undefined): string {
  if (!msEpoch) {
    return "-";
  }
  return new Date(msEpoch).toLocaleString();
}

function countdown(resetAt: number | null | undefined): string {
  if (!resetAt) {
    return "-";
  }
  const diffMs = resetAt * 1000 - Date.now();
  if (diffMs <= 0) {
    return "resetting";
  }
  const totalSec = Math.floor(diffMs / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  return `${hours}h ${minutes}m`;
}

interface KpiCardProps {
  title: string;
  value: string;
  subtitle: string;
}

function KpiCard({ title, value, subtitle }: KpiCardProps) {
  return (
    <div className="kpi-card">
      <p className="kpi-title">{title}</p>
      <p className="kpi-value">{value}</p>
      <p className="kpi-subtitle">{subtitle}</p>
    </div>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const [range, setRange] = useState<TimeRange>("7d");
  const [source, setSource] = useState<SourceFilter>("all");
  const [model, setModel] = useState<string>("");
  const [project, setProject] = useState<string>("");
  const [revealedPrompts, setRevealedPrompts] = useState<Record<string, string>>({});
  const [configDraft, setConfigDraft] = useState<Partial<DashboardConfig> | null>(null);

  const filters = useMemo(
    () => ({ range, source, model: model || undefined, project: project || undefined }),
    [range, source, model, project]
  );

  const healthQuery = useQuery({ queryKey: ["health"], queryFn: fetchHealth, refetchInterval: POLL_MS });
  const configQuery = useQuery({ queryKey: ["config"], queryFn: fetchConfig, refetchInterval: POLL_MS });
  const overviewQuery = useQuery({
    queryKey: ["overview", filters],
    queryFn: () => fetchOverview(filters),
    refetchInterval: POLL_MS
  });
  const dailyQuery = useQuery({
    queryKey: ["daily", filters],
    queryFn: () => fetchDaily(filters),
    refetchInterval: POLL_MS
  });
  const modelsQuery = useQuery({
    queryKey: ["models", filters],
    queryFn: () => fetchModels(filters),
    refetchInterval: POLL_MS
  });
  const promptsQuery = useQuery({
    queryKey: ["prompts", filters],
    queryFn: () => fetchPrompts({ ...filters, limit: 20 }),
    refetchInterval: POLL_MS
  });
  const sessionsQuery = useQuery({
    queryKey: ["sessions", filters],
    queryFn: () => fetchSessions({ ...filters, limit: 20 }),
    refetchInterval: POLL_MS
  });
  const projectsQuery = useQuery({
    queryKey: ["projects", filters],
    queryFn: () => fetchProjects(filters),
    refetchInterval: POLL_MS
  });

  const reindexMutation = useMutation({
    mutationFn: () => reindex("incremental"),
    onSuccess: () => {
      void queryClient.invalidateQueries();
    }
  });

  const configMutation = useMutation({
    mutationFn: (payload: Partial<DashboardConfig>) => updateConfig(payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["config"] });
      void queryClient.invalidateQueries();
      setConfigDraft(null);
    }
  });

  const config = configQuery.data;
  const draft = configDraft ?? config;
  const overview = overviewQuery.data;
  const models = modelsQuery.data ?? [];
  const projects = projectsQuery.data ?? [];
  const prompts = promptsQuery.data?.items ?? [];
  const sessions = sessionsQuery.data?.items ?? [];

  const reveal = async (id: string) => {
    if (revealedPrompts[id]) {
      return;
    }
    const payload = await revealPrompt(id);
    setRevealedPrompts((prev) => ({ ...prev, [id]: payload.fullText }));
  };

  const loading =
    healthQuery.isLoading ||
    configQuery.isLoading ||
    overviewQuery.isLoading ||
    dailyQuery.isLoading ||
    modelsQuery.isLoading ||
    promptsQuery.isLoading ||
    sessionsQuery.isLoading;

  return (
    <main className="page">
      <header className="hero">
        <div>
          <p className="eyebrow">Local Codex Analytics</p>
          <h1>Token Spend Dashboard</h1>
          <p className="hero-subtitle">
            Diagnose why users hit limits by session hotspots, prompt-level costs, model mix, and daily spikes.
          </p>
        </div>
        <div className="hero-actions">
          <button
            className="btn btn-outline"
            onClick={() => reindexMutation.mutate()}
            disabled={reindexMutation.isPending}
          >
            {reindexMutation.isPending ? "Refreshing..." : "Refresh now"}
          </button>
          <p className="subtle">Last indexed: {formatRelative(healthQuery.data?.lastScanAt ?? null)}</p>
        </div>
      </header>

      <section className="controls card">
        <div className="control-row">
          <div>
            <label>Time range</label>
            <div className="chip-row">
              {(["24h", "7d", "30d", "all"] as TimeRange[]).map((option) => (
                <button
                  key={option}
                  className={`chip ${range === option ? "active" : ""}`}
                  onClick={() => setRange(option)}
                >
                  {option}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label>Source</label>
            <select value={source} onChange={(event) => setSource(event.target.value as SourceFilter)}>
              <option value="all">all</option>
              <option value="cli">cli</option>
              <option value="vscode">vscode</option>
              <option value="exec">exec</option>
              <option value="subagent">subagent</option>
            </select>
          </div>
          <div>
            <label>Model</label>
            <select value={model} onChange={(event) => setModel(event.target.value)}>
              <option value="">all models</option>
              {models.map((item) => (
                <option key={item.model} value={item.model}>
                  {item.model}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label>Project contains</label>
            <input
              value={project}
              onChange={(event) => setProject(event.target.value)}
              placeholder="/home/max/dev/..."
              list="project-options"
            />
            <datalist id="project-options">
              {projects.map((item) => (
                <option key={item.cwd} value={item.cwd} />
              ))}
            </datalist>
          </div>
        </div>
      </section>

      {loading ? <div className="card">Loading dashboard...</div> : null}

      <section className="kpi-grid">
        <KpiCard
          title="5-hour remaining"
          value={formatNumber(overview?.budgets[0]?.remainingTokens)}
          subtitle={`${formatPercent(overview?.budgets[0]?.remainingPercent)} left · reset in ${countdown(
            overview?.budgets[0]?.resetAt
          )}`}
        />
        <KpiCard
          title="7-day remaining"
          value={formatNumber(overview?.budgets[1]?.remainingTokens)}
          subtitle={`${formatPercent(overview?.budgets[1]?.remainingPercent)} left · reset in ${countdown(
            overview?.budgets[1]?.resetAt
          )}`}
        />
        <KpiCard
          title="Total tokens"
          value={formatNumber(overview?.totalTokens)}
          subtitle={`Primary reset: ${formatDateTime(overview?.budgets[0]?.resetAt)}`}
        />
      </section>

      {overview && (!overview.budgets[0].hasCapConfigured || !overview.budgets[1].hasCapConfigured) ? (
        <section className="card warning">
          Exact remaining tokens require both 5h and 7d caps in config. Percent and reset times still update from logs.
        </section>
      ) : null}

      <section className="card config-card">
        <h2>Config</h2>
        <div className="control-row">
          <div>
            <label>Codex home</label>
            <input
              value={draft?.codexHome ?? ""}
              onChange={(event) =>
                setConfigDraft((prev) => ({ ...(prev ?? config ?? {}), codexHome: event.target.value }))
              }
            />
          </div>
          <div>
            <label>5h cap tokens</label>
            <input
              type="number"
              value={draft?.primaryCapTokens ?? ""}
              onChange={(event) =>
                setConfigDraft((prev) => ({
                  ...(prev ?? config ?? {}),
                  primaryCapTokens: event.target.value ? Number(event.target.value) : null
                }))
              }
            />
          </div>
          <div>
            <label>7d cap tokens</label>
            <input
              type="number"
              value={draft?.secondaryCapTokens ?? ""}
              onChange={(event) =>
                setConfigDraft((prev) => ({
                  ...(prev ?? config ?? {}),
                  secondaryCapTokens: event.target.value ? Number(event.target.value) : null
                }))
              }
            />
          </div>
          <div className="checkbox-wrap">
            <label>
              <input
                type="checkbox"
                checked={draft?.maskPromptsByDefault ?? true}
                onChange={(event) =>
                  setConfigDraft((prev) => ({
                    ...(prev ?? config ?? {}),
                    maskPromptsByDefault: event.target.checked
                  }))
                }
              />
              Mask prompts by default
            </label>
          </div>
          <div>
            <button
              className="btn"
              onClick={() => configMutation.mutate(configDraft ?? {})}
              disabled={configMutation.isPending || !configDraft}
            >
              {configMutation.isPending ? "Saving..." : "Save config"}
            </button>
          </div>
        </div>
      </section>

      <section className="two-col">
        <div className="card chart-card">
          <h2>Tokens per day</h2>
          <div className="chart-wrap">
            <ResponsiveContainer width="100%" height={260}>
              <LineChart data={dailyQuery.data ?? []}>
                <CartesianGrid strokeDasharray="4 4" stroke="#1f2f3b" />
                <XAxis dataKey="day" stroke="#9ec1cd" />
                <YAxis stroke="#9ec1cd" />
                <Tooltip />
                <Line type="monotone" dataKey="tokens" stroke="#17c3b2" strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="card chart-card">
          <h2>Token usage by model</h2>
          <div className="chart-wrap">
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={models}>
                <CartesianGrid strokeDasharray="4 4" stroke="#1f2f3b" />
                <XAxis dataKey="model" stroke="#9ec1cd" />
                <YAxis stroke="#9ec1cd" />
                <Tooltip />
                <Bar dataKey="tokens" fill="#ff6b6b" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>

      <section className="card">
        <h2>Why users hit limits</h2>
        <div className="insight-grid">
          {(overview?.rootCauseInsights ?? []).map((insight) => (
            <article key={insight.id} className="insight-card">
              <p className="insight-title">{insight.title}</p>
              <p className="insight-value">{insight.value}</p>
              <p className="insight-detail">{insight.detail}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="card table-card">
        <h2>Most expensive prompts</h2>
        <table>
          <thead>
            <tr>
              <th>tokens</th>
              <th>model</th>
              <th>prompt</th>
              <th>session</th>
            </tr>
          </thead>
          <tbody>
            {prompts.map((item) => {
              const visibleText =
                config?.maskPromptsByDefault !== false && !revealedPrompts[item.id]
                  ? item.maskedText
                  : (revealedPrompts[item.id] ?? item.maskedText);
              return (
                <tr key={item.id}>
                  <td>{formatNumber(item.deltaTokens)}</td>
                  <td>{item.model}</td>
                  <td>
                    <div className="prompt-cell">
                      <span>{visibleText}</span>
                      {config?.maskPromptsByDefault !== false && !revealedPrompts[item.id] ? (
                        <button className="link" onClick={() => void reveal(item.id)}>
                          reveal
                        </button>
                      ) : null}
                    </div>
                  </td>
                  <td>{item.sessionId.slice(0, 8)}...</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section className="card table-card">
        <h2>Ranked sessions</h2>
        <table>
          <thead>
            <tr>
              <th>tokens</th>
              <th>prompts</th>
              <th>source</th>
              <th>models</th>
              <th>cwd</th>
            </tr>
          </thead>
          <tbody>
            {sessions.map((item) => (
              <tr key={item.sessionId}>
                <td>{formatNumber(item.totalTokens)}</td>
                <td>{item.promptCount}</td>
                <td>{item.isSubagent ? `${item.source} (subagent)` : item.source}</td>
                <td>{item.modelSummary}</td>
                <td className="mono">{item.cwd}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card table-card">
        <h2>Project concentration</h2>
        <table>
          <thead>
            <tr>
              <th>tokens</th>
              <th>sessions</th>
              <th>prompts</th>
              <th>cwd</th>
            </tr>
          </thead>
          <tbody>
            {projects.map((item) => (
              <tr key={item.cwd}>
                <td>{formatNumber(item.tokens)}</td>
                <td>{item.sessions}</td>
                <td>{item.prompts}</td>
                <td className="mono">{item.cwd}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}
