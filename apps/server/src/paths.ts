import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function expandHomePath(input: string): string {
  if (input === "~") {
    return os.homedir();
  }
  if (input.startsWith("~/")) {
    return path.join(os.homedir(), input.slice(2));
  }
  return input;
}

export function getAppHomeDir(): string {
  const override = process.env.CODEX_TOKEN_SPEND_HOME;
  if (override && override.trim()) {
    return path.resolve(expandHomePath(override.trim()));
  }
  return path.join(os.homedir(), ".codex-token-spend");
}

export function getDefaultCodexHome(): string {
  const override = process.env.CODEX_HOME;
  if (override && override.trim()) {
    return path.resolve(expandHomePath(override.trim()));
  }
  return path.join(os.homedir(), ".codex");
}

export function ensureDirSync(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}
