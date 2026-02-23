import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { DashboardConfig } from "@codex-token-spend/shared";
import { ensureDirSync, getAppHomeDir, getDefaultCodexHome } from "./paths.js";

const configSchema = z.object({
  codexHome: z.string().min(1),
  primaryCapTokens: z.number().int().positive().nullable(),
  secondaryCapTokens: z.number().int().positive().nullable(),
  maskPromptsByDefault: z.boolean()
});

export class ConfigStore {
  private readonly appHome: string;
  private readonly configPath: string;

  constructor() {
    this.appHome = getAppHomeDir();
    this.configPath = path.join(this.appHome, "config.json");
  }

  public getAppHome(): string {
    return this.appHome;
  }

  public getCacheDir(): string {
    return path.join(this.appHome, "cache");
  }

  public getConfigPath(): string {
    return this.configPath;
  }

  public load(): DashboardConfig {
    ensureDirSync(this.appHome);
    const defaults = this.defaultConfig();

    if (!fs.existsSync(this.configPath)) {
      this.write(defaults);
      return defaults;
    }

    try {
      const raw = JSON.parse(fs.readFileSync(this.configPath, "utf8"));
      return configSchema.parse({ ...defaults, ...raw });
    } catch {
      this.write(defaults);
      return defaults;
    }
  }

  public save(input: Partial<DashboardConfig>): DashboardConfig {
    const merged = {
      ...this.load(),
      ...input
    };
    const parsed = configSchema.parse(merged);
    this.write(parsed);
    return parsed;
  }

  private defaultConfig(): DashboardConfig {
    return {
      codexHome: getDefaultCodexHome(),
      primaryCapTokens: null,
      secondaryCapTokens: null,
      maskPromptsByDefault: true
    };
  }

  private write(config: DashboardConfig): void {
    ensureDirSync(this.appHome);
    fs.writeFileSync(this.configPath, JSON.stringify(config, null, 2));
  }
}
