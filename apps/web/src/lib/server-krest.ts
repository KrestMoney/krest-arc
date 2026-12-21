import fs from "node:fs";
import path from "node:path";
import {
  KrestVaultClient,
  type KrestConfig,
  loadKrestConfig,
} from "krest-agent-pay";

let envLoaded = false;

export function ensureRootEnvLoaded(): void {
  if (envLoaded) return;
  const candidates = [
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), "../../.env"),
  ];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    const content = fs.readFileSync(candidate, "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      const val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
    envLoaded = true;
    return;
  }
}

export function getServerKrestContext(): {
  config: KrestConfig;
  client: KrestVaultClient;
} {
  ensureRootEnvLoaded();
  const config = loadKrestConfig(process.env);
  const client = new KrestVaultClient(config);
  return { config, client };
}

export function getOwnerPrivateKey(): string {
  ensureRootEnvLoaded();
  const secret =
    process.env.KREST_DEPLOYER_PRIVATE_KEY?.trim() ||
    process.env.KREST_SPONSOR_PRIVATE_KEY?.trim();
  if (!secret) {
    throw new Error(
      "Missing KREST_DEPLOYER_PRIVATE_KEY in root .env for demo owner vault actions."
    );
  }
  return secret;
}

export function getDemoAgentPrivateKey(): string {
  ensureRootEnvLoaded();
  const fromEnv = process.env.KREST_DEMO_AGENT_PRIVATE_KEY?.trim();
  if (fromEnv) return fromEnv;

  throw new Error(
    "Missing KREST_DEMO_AGENT_PRIVATE_KEY in root .env for delegated demo agent transactions."
  );
}

const globalForReplay = globalThis as typeof globalThis & {
  __krestRedeemedTx?: Set<string>;
};

export function getRedeemedTxSet(): Set<string> {
  if (!globalForReplay.__krestRedeemedTx) {
    globalForReplay.__krestRedeemedTx = new Set<string>();
  }
  return globalForReplay.__krestRedeemedTx;
}
