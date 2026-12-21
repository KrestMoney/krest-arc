import fs from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

function loadRootEnv(): Record<string, string> {
  const rootEnvPath = path.resolve(__dirname, "../../.env");
  const loaded: Record<string, string> = {};
  if (!fs.existsSync(rootEnvPath)) return loaded;
  const content = fs.readFileSync(rootEnvPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
    if (!process.env[key]) {
      process.env[key] = val;
    }
    if (key.startsWith("NEXT_PUBLIC_")) {
      loaded[key] = process.env[key] ?? val;
    }
  }
  return loaded;
}

const rootPublicEnv = loadRootEnv();

const nextConfig: NextConfig = {
  transpilePackages: ["krest-agent-pay"],
  env: rootPublicEnv,
};

export default nextConfig;
