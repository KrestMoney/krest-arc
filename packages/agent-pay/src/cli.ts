#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { isAddress, type Address } from "viem";
import { loadKrestConfig } from "./config.js";
import { KrestVaultClient } from "./arc.js";
import { agentFetch, format8DecPriceToUsd, formatTokenUnits } from "./x402.js";

function loadDotEnvIfPresent(): void {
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
    break;
  }
}

function resolveAgentPrivateKey(): string {
  const own = process.env.KREST_AGENT_PRIVATE_KEY?.trim();
  if (own) return own;
  const demo = process.env.KREST_DEMO_AGENT_PRIVATE_KEY?.trim();
  if (demo) return demo;
  throw new Error(
    "No agent private key found. Set KREST_AGENT_PRIVATE_KEY or KREST_DEMO_AGENT_PRIVATE_KEY in your environment."
  );
}

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const [, , command, arg] = process.argv;

  if (!command || command === "--help" || command === "-h") {
    console.log("Krest Arc x402 / MPP CLI");
    console.log("Usage:");
    console.log("  krest-pay status [ownerAddress]");
    console.log("  krest-pay pay <url>");
    process.exit(0);
  }

  const config = loadKrestConfig(process.env);
  const client = new KrestVaultClient(config);

  if (command === "status") {
    const owner: Address =
      arg?.trim() && isAddress(arg.trim()) ? (arg.trim() as Address) : config.deployerAddress;

    const [
      treasury,
      usdcBalances,
      eurcBalances,
      usdcPrice,
      eurcPrice,
      agentAddresses,
      receiptCount,
    ] = await Promise.all([
      client.getTreasury(owner),
      client.getVaultBalances(owner, config.usdcAddress),
      client.getVaultBalances(owner, config.eurcAddress),
      client.getGuardedPrice("USDC"),
      client.getGuardedPrice("EURC"),
      client.listAgents(owner),
      client.getReceiptCount(),
    ]);

    const agents = await Promise.all(agentAddresses.map((a) => client.getAgentPolicy(a)));

    console.log(
      JSON.stringify(
        {
          network: config.network,
          chainId: config.chainId,
          oracleGuardAddress: config.oracleGuardAddress,
          agentVaultAddress: config.agentVaultAddress,
          usdcYieldStrategyAddress: config.usdcYieldStrategyAddress,
          owner,
          paused: treasury.paused,
          guardianGuardEnabled: treasury.guardian_guard_enabled,
          vaultBalances: {
            USDC: {
              tokenAddress: config.usdcAddress,
              principalLocked: formatTokenUnits(usdcBalances.principal_locked, 6),
              spendableYield: formatTokenUnits(usdcBalances.spendable_yield, 6),
              accruedYield: formatTokenUnits(usdcBalances.accrued_yield, 6),
              deployedInStrategy: formatTokenUnits(usdcBalances.deployed_in_strategy, 6),
            },
            EURC: {
              tokenAddress: config.eurcAddress,
              principalLocked: formatTokenUnits(eurcBalances.principal_locked, 6),
              spendableYield: formatTokenUnits(eurcBalances.spendable_yield, 6),
            },
          },
          oracleConsensus: {
            USDC: {
              usd: format8DecPriceToUsd(usdcPrice.price),
              sourcesUsed: usdcPrice.sources_used,
              spreadBps: usdcPrice.spread_bps,
            },
            EURC: {
              usd: format8DecPriceToUsd(eurcPrice.price),
              sourcesUsed: eurcPrice.sources_used,
              spreadBps: eurcPrice.spread_bps,
            },
          },
          agents: agents.map((p) => ({
            address: p.agent,
            label: p.label,
            frozen: p.frozen,
            maxPerTx: formatTokenUnits(p.max_per_tx, 6),
            dailyLimit: formatTokenUnits(p.daily_limit, 6),
            spentInWindow: formatTokenUnits(p.spent_in_window, 6),
            txCount: p.tx_count,
          })),
          receiptCount,
        },
        null,
        2
      )
    );
    return;
  }

  if (command === "pay") {
    if (!arg) {
      throw new Error("Missing target URL. Usage: krest-pay pay <url>");
    }
    const agentPrivateKey = resolveAgentPrivateKey();
    const result = await agentFetch(arg, { client, agentPrivateKey });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  throw new Error(`Unknown command "${command}". Expected "status" or "pay".`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
