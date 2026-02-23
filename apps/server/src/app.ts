import Fastify from "fastify";
import cors from "@fastify/cors";
import { z } from "zod";
import type { DashboardConfig, SourceFilter, TimeRange } from "@codex-token-spend/shared";
import { ConfigStore } from "./config-store.js";
import { Indexer } from "./indexer.js";
import {
  getDailyTimeseries,
  getHealth,
  getModelUsage,
  getOverview,
  getProjectSpend,
  getPromptFullText,
  getPromptSpend,
  getSessionSpend
} from "./queries.js";

const rangeSchema = z.enum(["24h", "7d", "30d", "all"]).default("7d");
const sourceSchema = z.enum(["all", "cli", "vscode", "exec", "subagent"]).default("all");

const querySchema = z.object({
  range: rangeSchema.optional(),
  source: sourceSchema.optional(),
  model: z.string().optional(),
  project: z.string().optional(),
  limit: z.coerce.number().int().positive().max(500).optional()
});

const configUpdateSchema = z.object({
  codexHome: z.string().min(1).optional(),
  primaryCapTokens: z.number().int().positive().nullable().optional(),
  secondaryCapTokens: z.number().int().positive().nullable().optional(),
  maskPromptsByDefault: z.boolean().optional()
});

const reindexSchema = z.object({
  mode: z.enum(["incremental", "full"]).default("incremental")
});

function parseFilters(query: unknown): {
  range: TimeRange;
  source: SourceFilter;
  model?: string;
  project?: string;
} {
  const parsed = querySchema.parse(query);
  return {
    range: parsed.range ?? "7d",
    source: parsed.source ?? "all",
    model: parsed.model?.trim() || undefined,
    project: parsed.project?.trim() || undefined
  };
}

function sanitizeConfig(config: DashboardConfig): DashboardConfig {
  return {
    codexHome: config.codexHome,
    primaryCapTokens: config.primaryCapTokens,
    secondaryCapTokens: config.secondaryCapTokens,
    maskPromptsByDefault: config.maskPromptsByDefault
  };
}

export function createApp(indexer: Indexer, configStore: ConfigStore) {
  const app = Fastify({ logger: true });

  app.register(cors, {
    origin: true
  });

  app.get("/api/health", async () => {
    return getHealth(indexer.getDb(), indexer.getLastScanAt());
  });

  app.get("/api/config", async () => {
    return sanitizeConfig(configStore.load());
  });

  app.put("/api/config", async (request, reply) => {
    const parsed = configUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }

    const before = configStore.load();
    const after = configStore.save(parsed.data);

    if (before.codexHome !== after.codexHome) {
      await indexer.reloadConfigAndReindex(true);
    }

    return sanitizeConfig(after);
  });

  app.post("/api/reindex", async (request, reply) => {
    const parsed = reindexSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }

    await indexer.requestReindex(parsed.data.mode);
    return { ok: true, mode: parsed.data.mode, lastScanAt: indexer.getLastScanAt() };
  });

  app.get("/api/overview", async (request, reply) => {
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    const filters = parseFilters(request.query);
    return getOverview(indexer.getDb(), filters, configStore.load(), indexer.getLastScanAt());
  });

  app.get("/api/timeseries/daily", async (request, reply) => {
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    return getDailyTimeseries(indexer.getDb(), parseFilters(request.query));
  });

  app.get("/api/models", async (request, reply) => {
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    return getModelUsage(indexer.getDb(), parseFilters(request.query));
  });

  app.get("/api/prompts", async (request, reply) => {
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    const filters = parseFilters(request.query);
    const limit = parsed.data.limit ?? 50;
    return getPromptSpend(indexer.getDb(), filters, limit);
  });

  app.get("/api/prompts/:id/reveal", async (request, reply) => {
    const schema = z.object({ id: z.string().min(1) });
    const parsed = schema.safeParse(request.params);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }

    const fullText = getPromptFullText(indexer.getDb(), parsed.data.id);
    if (!fullText) {
      return reply.status(404).send({ error: "Prompt not found" });
    }
    return { id: parsed.data.id, fullText };
  });

  app.get("/api/sessions", async (request, reply) => {
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    const limit = parsed.data.limit ?? 50;
    return getSessionSpend(indexer.getDb(), parseFilters(request.query), limit);
  });

  app.get("/api/projects", async (request, reply) => {
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    return getProjectSpend(indexer.getDb(), parseFilters(request.query));
  });

  return app;
}
