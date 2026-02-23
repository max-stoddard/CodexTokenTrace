import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import chokidar, { type FSWatcher } from "chokidar";
import type Database from "better-sqlite3";
import { getMeta, setMeta } from "./db.js";
import { ConfigStore } from "./config-store.js";
import { parseSessionFile, parseTuiFallback } from "./parser.js";

export type ReindexMode = "incremental" | "full";

interface FileInfo {
  path: string;
  mtimeMs: number;
  size: number;
}

export class Indexer {
  private readonly db: Database.Database;
  private readonly configStore: ConfigStore;
  private watcher: FSWatcher | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private running = false;
  private queuedMode: ReindexMode | null = null;

  constructor(db: Database.Database, configStore: ConfigStore) {
    this.db = db;
    this.configStore = configStore;
  }

  public async initialize(): Promise<void> {
    await this.requestReindex("incremental");
    this.startWatcher();
  }

  public async requestReindex(mode: ReindexMode): Promise<void> {
    if (this.running) {
      if (mode === "full" || this.queuedMode === null) {
        this.queuedMode = mode;
      }
      return;
    }

    this.running = true;
    try {
      await this.reindex(mode);
    } finally {
      this.running = false;
    }

    if (this.queuedMode) {
      const next = this.queuedMode;
      this.queuedMode = null;
      await this.requestReindex(next);
    }
  }

  public async reloadConfigAndReindex(full = true): Promise<void> {
    this.restartWatcher();
    await this.requestReindex(full ? "full" : "incremental");
  }

  public getLastScanAt(): number | null {
    const raw = getMeta(this.db, "last_scan_at");
    return raw ? Number.parseInt(raw, 10) : null;
  }

  public getDb(): Database.Database {
    return this.db;
  }

  public async close(): Promise<void> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
    }
  }

  private startWatcher(): void {
    const config = this.configStore.load();
    const codexHome = config.codexHome;
    const watchPaths = [
      path.join(codexHome, "sessions"),
      path.join(codexHome, "archived_sessions"),
      path.join(codexHome, "log", "codex-tui.log")
    ];

    this.watcher = chokidar.watch(watchPaths, {
      ignoreInitial: true,
      awaitWriteFinish: {
        stabilityThreshold: 800,
        pollInterval: 100
      }
    });

    const schedule = () => {
      if (this.debounceTimer) {
        clearTimeout(this.debounceTimer);
      }
      this.debounceTimer = setTimeout(() => {
        void this.requestReindex("incremental");
      }, 1500);
    };

    this.watcher.on("add", schedule);
    this.watcher.on("change", schedule);
    this.watcher.on("unlink", schedule);
  }

  private restartWatcher(): void {
    if (this.watcher) {
      void this.watcher.close();
      this.watcher = null;
    }
    this.startWatcher();
  }

  private async reindex(mode: ReindexMode): Promise<void> {
    const config = this.configStore.load();
    const codexHome = config.codexHome;
    const now = Date.now();

    const files = this.listSessionFiles(codexHome);
    const trackedRows = this.db
      .prepare(`SELECT path, mtime_ms as mtimeMs, size_bytes as sizeBytes FROM files`)
      .all() as Array<{ path: string; mtimeMs: number; sizeBytes: number }>;

    const trackedMap = new Map(trackedRows.map((row) => [row.path, row]));
    const discoveredPaths = new Set(files.map((item) => item.path));

    const stalePaths = trackedRows
      .map((row) => row.path)
      .filter((existingPath) => !discoveredPaths.has(existingPath));

    for (const stalePath of stalePaths) {
      this.deleteByFilePath(stalePath);
      this.db.prepare(`DELETE FROM files WHERE path = ?`).run(stalePath);
    }

    const tuiFallback = parseTuiFallback(path.join(codexHome, "log", "codex-tui.log"));

    for (const fileInfo of files) {
      const existing = trackedMap.get(fileInfo.path);
      const shouldParse =
        mode === "full" ||
        !existing ||
        existing.mtimeMs !== fileInfo.mtimeMs ||
        existing.sizeBytes !== fileInfo.size;

      if (!shouldParse) {
        continue;
      }

      const checksum = this.fileChecksum(fileInfo.path);
      try {
        const parsed = parseSessionFile(fileInfo.path, tuiFallback);

        const tx = this.db.transaction(() => {
          this.deleteByFilePath(fileInfo.path);

          this.db
            .prepare(
              `
                INSERT INTO sessions (
                  session_id, file_path, source, source_raw, originator, cwd, started_at, ended_at,
                  total_tokens, input_tokens, output_tokens, cached_input_tokens, is_subagent,
                  cli_version, model_summary
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              `
            )
            .run(
              parsed.session.sessionId,
              fileInfo.path,
              parsed.session.source,
              parsed.session.sourceRaw,
              parsed.session.originator,
              parsed.session.cwd,
              parsed.session.startedAt,
              parsed.session.endedAt,
              parsed.session.totalTokens,
              parsed.session.inputTokens,
              parsed.session.outputTokens,
              parsed.session.cachedInputTokens,
              parsed.session.isSubagent ? 1 : 0,
              parsed.session.cliVersion,
              parsed.session.modelSummary
            );

          const insertPrompt = this.db.prepare(
            `
              INSERT INTO prompts (
                id, session_id, ts, text_masked, text_full, text_full_hash, model,
                delta_tokens, input_tokens, output_tokens, cached_input_tokens, char_count
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `
          );

          for (const prompt of parsed.prompts) {
            insertPrompt.run(
              prompt.id,
              prompt.sessionId,
              prompt.ts,
              prompt.textMasked,
              prompt.textFull,
              prompt.textFullHash,
              prompt.model,
              prompt.deltaTokens,
              prompt.inputTokens,
              prompt.outputTokens,
              prompt.cachedInputTokens,
              prompt.charCount
            );
          }

          const insertRate = this.db.prepare(
            `
              INSERT INTO rate_snapshots (
                session_id, ts, primary_used_percent, primary_resets_at,
                secondary_used_percent, secondary_resets_at, window_primary_min, window_secondary_min
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `
          );

          for (const snapshot of parsed.rateSnapshots) {
            insertRate.run(
              snapshot.sessionId,
              snapshot.ts,
              snapshot.primaryUsedPercent,
              snapshot.primaryResetsAt,
              snapshot.secondaryUsedPercent,
              snapshot.secondaryResetsAt,
              snapshot.windowPrimaryMin,
              snapshot.windowSecondaryMin
            );
          }

          this.db
            .prepare(
              `
                INSERT INTO files (
                  path, mtime_ms, size_bytes, checksum, last_indexed_at, parse_status,
                  warning_count, last_error
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(path) DO UPDATE SET
                  mtime_ms = excluded.mtime_ms,
                  size_bytes = excluded.size_bytes,
                  checksum = excluded.checksum,
                  last_indexed_at = excluded.last_indexed_at,
                  parse_status = excluded.parse_status,
                  warning_count = excluded.warning_count,
                  last_error = excluded.last_error
              `
            )
            .run(
              fileInfo.path,
              fileInfo.mtimeMs,
              fileInfo.size,
              checksum,
              now,
              parsed.warnings.length > 0 ? "warn" : "ok",
              parsed.warnings.length,
              parsed.warnings.join(" | ") || null
            );
        });

        tx();
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown parse error";
        this.db
          .prepare(
            `
              INSERT INTO files (
                path, mtime_ms, size_bytes, checksum, last_indexed_at, parse_status,
                warning_count, last_error
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(path) DO UPDATE SET
                mtime_ms = excluded.mtime_ms,
                size_bytes = excluded.size_bytes,
                checksum = excluded.checksum,
                last_indexed_at = excluded.last_indexed_at,
                parse_status = excluded.parse_status,
                warning_count = excluded.warning_count,
                last_error = excluded.last_error
            `
          )
          .run(fileInfo.path, fileInfo.mtimeMs, fileInfo.size, checksum, now, "error", 1, message);
      }
    }

    setMeta(this.db, "last_scan_at", String(now));
  }

  private deleteByFilePath(filePath: string): void {
    const ids = this.db
      .prepare(`SELECT session_id as sessionId FROM sessions WHERE file_path = ?`)
      .all(filePath) as Array<{ sessionId: string }>;

    for (const id of ids) {
      this.db.prepare(`DELETE FROM prompts WHERE session_id = ?`).run(id.sessionId);
      this.db.prepare(`DELETE FROM rate_snapshots WHERE session_id = ?`).run(id.sessionId);
      this.db.prepare(`DELETE FROM sessions WHERE session_id = ?`).run(id.sessionId);
    }
  }

  private listSessionFiles(codexHome: string): FileInfo[] {
    const results: FileInfo[] = [];
    const sessionRoot = path.join(codexHome, "sessions");
    const archiveRoot = path.join(codexHome, "archived_sessions");

    const walk = (dirPath: string) => {
      if (!fs.existsSync(dirPath)) {
        return;
      }

      for (const dirent of fs.readdirSync(dirPath, { withFileTypes: true })) {
        const fullPath = path.join(dirPath, dirent.name);
        if (dirent.isDirectory()) {
          walk(fullPath);
        } else if (dirent.isFile() && fullPath.endsWith(".jsonl")) {
          const stat = fs.statSync(fullPath);
          results.push({
            path: fullPath,
            mtimeMs: Math.floor(stat.mtimeMs),
            size: stat.size
          });
        }
      }
    };

    walk(sessionRoot);
    walk(archiveRoot);

    results.sort((a, b) => a.path.localeCompare(b.path));
    return results;
  }

  private fileChecksum(filePath: string): string {
    const data = fs.readFileSync(filePath);
    return crypto.createHash("sha1").update(data).digest("hex").slice(0, 16);
  }
}
