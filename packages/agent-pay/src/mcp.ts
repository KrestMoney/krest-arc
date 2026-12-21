#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { isAddress, type Address } from "viem";
import { loadKrestConfig } from "./config.js";
import { KrestVaultClient } from "./arc.js";
import { agentFetch, format8DecPriceToUsd, formatTokenUnits } from "./x402.js";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const SERVER_INFO = {
  name: "krest-mcp",
  version: "0.1.0",
};

const TOOLS: McpToolDefinition[] = [
  {
    name: "krest_treasury_status",
    description:
      "Inspect an Arc owner's isolated Krest AgentVault treasury: locked principal, live ERC-4626 strategy position & accrued yield, spendable yield (USDC & EURC), pause state, EIP-712 Guardian Principal Guard status, and registered agent spending limits.",
    inputSchema: {
      type: "object",
      properties: {
        ownerAddress: {
          type: "string",
          description:
            "EVM 0x... address of the treasury owner. Defaults to NEXT_PUBLIC_DEPLOYER_ADDRESS from environment.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "krest_oracle_prices",
    description:
      "Read live 2-provider on-chain consensus USD prices via Arc OracleGuard including source count and cross-provider spread in basis points.",
    inputSchema: {
      type: "object",
      properties: {
        symbols: {
          type: "array",
          items: { type: "string" },
          description:
            'Asset symbols to query (e.g. ["USDC", "EURC", "BTC"]). Defaults to ["USDC", "EURC", "BTC"].',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "krest_x402_pay",
    description:
      "Autonomously fetch a paid HTTP 402 (x402 / MPP) endpoint using KREST_AGENT_PRIVATE_KEY. Settles on Arc strictly from the owner's spendable yield under on-chain AgentVault caps and 2-provider OracleGuard verification, then returns the unlocked payload and ArcScan tx link.",
    inputSchema: {
      type: "object",
      required: ["url"],
      properties: {
        url: {
          type: "string",
          description:
            "Full URL of the HTTP 402 paid API endpoint (for example, http://localhost:3000/api/paid/market-brief?currency=USDC).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "krest_recent_receipts",
    description:
      "List recent on-chain x402 / MPP PaymentReceipts recorded in Krest AgentVault on Arc, optionally filtered by treasury owner address.",
    inputSchema: {
      type: "object",
      properties: {
        ownerAddress: {
          type: "string",
          description: "Optional EVM 0x... owner address to filter receipts.",
        },
        limit: {
          type: "number",
          description: "Maximum number of recent receipts to return (1-50, default 10).",
        },
      },
      additionalProperties: false,
    },
  },
];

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

function sendResponse(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function resolveAgentPrivateKey(): string {
  const own = process.env.KREST_AGENT_PRIVATE_KEY?.trim();
  if (own) return own;
  const demo = process.env.KREST_DEMO_AGENT_PRIVATE_KEY?.trim();
  if (demo) return demo;
  throw new Error(
    "Missing KREST_AGENT_PRIVATE_KEY in MCP environment. Create a scoped agent key in Krest My Treasury and add it to your MCP server env."
  );
}

async function handleToolCall(
  name: string,
  args: Record<string, unknown> = {}
): Promise<unknown> {
  const config = loadKrestConfig(process.env);
  const client = new KrestVaultClient(config);

  if (name === "krest_treasury_status") {
    const rawOwner = typeof args.ownerAddress === "string" ? args.ownerAddress.trim() : "";
    const owner: Address =
      rawOwner && isAddress(rawOwner) ? (rawOwner as Address) : config.deployerAddress;

    const [treasury, usdcBalances, eurcBalances, agentAddresses] = await Promise.all([
      client.getTreasury(owner),
      client.getVaultBalances(owner, config.usdcAddress),
      client.getVaultBalances(owner, config.eurcAddress),
      client.listAgents(owner),
    ]);

    const agents = await Promise.all(agentAddresses.map((addr) => client.getAgentPolicy(addr)));

    return {
      network: config.network,
      chainId: config.chainId,
      agentVaultAddress: config.agentVaultAddress,
      owner,
      paused: treasury.paused,
      guardianGuardEnabled: treasury.guardian_guard_enabled,
      guardianAddress: treasury.guardian,
      guardianNonce: treasury.guardian_nonce,
      balances: {
        USDC: {
          principalLocked: formatTokenUnits(usdcBalances.principal_locked, 6),
          spendableYield: formatTokenUnits(usdcBalances.spendable_yield, 6),
          accruedYield: formatTokenUnits(usdcBalances.accrued_yield, 6),
          deployedInStrategy: formatTokenUnits(usdcBalances.deployed_in_strategy, 6),
        },
        EURC: {
          principalLocked: formatTokenUnits(eurcBalances.principal_locked, 6),
          spendableYield: formatTokenUnits(eurcBalances.spendable_yield, 6),
          accruedYield: formatTokenUnits(eurcBalances.accrued_yield, 6),
          deployedInStrategy: formatTokenUnits(eurcBalances.deployed_in_strategy, 6),
        },
      },
      agents: agents.map((a) => ({
        address: a.agent,
        label: a.label,
        frozen: a.frozen,
        maxPerTx: formatTokenUnits(a.max_per_tx, 6),
        dailyLimit: formatTokenUnits(a.daily_limit, 6),
        spentInWindow: formatTokenUnits(a.spent_in_window, 6),
        maxUsdPerTx: formatTokenUnits(a.max_usd_per_tx_6dec, 6, 2),
        txCount: a.tx_count,
        allowedMerchants: a.allowed_merchants,
      })),
    };
  }

  if (name === "krest_oracle_prices") {
    const symbols =
      Array.isArray(args.symbols) && args.symbols.length > 0
        ? args.symbols.map((s) => String(s).toUpperCase())
        : ["USDC", "EURC", "BTC"];

    const [oracleConfig, prices] = await Promise.all([
      client.getOracleConfig(),
      Promise.all(
        symbols.map(async (symbol) => {
          try {
            const p = await client.getGuardedPrice(symbol);
            return {
              symbol,
              usd: format8DecPriceToUsd(p.price),
              sourcesUsed: p.sources_used,
              spreadBps: p.spread_bps,
              timestamp: p.timestamp,
            };
          } catch (err) {
            return {
              symbol,
              error: err instanceof Error ? err.message : String(err),
            };
          }
        })
      ),
    ]);

    return {
      network: config.network,
      chainId: config.chainId,
      oracleGuardAddress: config.oracleGuardAddress,
      minSources: oracleConfig.min_sources,
      maxDeviationBps: oracleConfig.max_deviation_bps,
      maxStalenessSecs: oracleConfig.max_staleness_secs,
      prices,
    };
  }

  if (name === "krest_x402_pay") {
    const url = typeof args.url === "string" ? args.url.trim() : "";
    if (!url) {
      throw new Error("Missing required parameter: url");
    }
    const agentPrivateKey = resolveAgentPrivateKey();
    return agentFetch(url, { client, agentPrivateKey });
  }

  if (name === "krest_recent_receipts") {
    const ownerFilter =
      typeof args.ownerAddress === "string" && args.ownerAddress.trim()
        ? args.ownerAddress.trim().toLowerCase()
        : null;
    const rawLimit = typeof args.limit === "number" ? args.limit : 10;
    const limit = Math.max(1, Math.min(50, Math.trunc(rawLimit)));

    const receipts = await client.listReceipts(ownerFilter ? 100 : limit);
    const filtered = receipts
      .filter((r) => !ownerFilter || r.owner.toLowerCase() === ownerFilter)
      .slice(0, limit)
      .map((r) => ({
        paymentId: r.payment_id,
        owner: r.owner,
        agent: r.agent,
        merchant: r.merchant,
        asset:
          r.token.toLowerCase() === config.usdcAddress.toLowerCase() ? "USDC" : "EURC",
        amount: formatTokenUnits(r.amount, 6),
        paymentRef: r.payment_ref,
        oracleUsdPrice: format8DecPriceToUsd(r.oracle_price_8dec),
        timestamp: r.timestamp,
      }));

    return {
      network: config.network,
      chainId: config.chainId,
      agentVaultAddress: config.agentVaultAddress,
      count: filtered.length,
      receipts: filtered,
    };
  }

  throw new Error(`Unknown tool "${name}".`);
}

export async function handleRpcMessage(
  msg: JsonRpcRequest
): Promise<Record<string, unknown> | null> {
  const { id, method, params } = msg;

  if (id === undefined && method.startsWith("notifications/")) {
    return null;
  }

  try {
    if (method === "initialize") {
      const requestedVersion =
        typeof params?.protocolVersion === "string"
          ? params.protocolVersion
          : "2024-11-05";
      return {
        jsonrpc: "2.0",
        id: id ?? null,
        result: {
          protocolVersion: requestedVersion,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };
    }

    if (method === "ping") {
      return { jsonrpc: "2.0", id: id ?? null, result: {} };
    }

    if (method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id: id ?? null,
        result: { tools: TOOLS },
      };
    }

    if (method === "tools/call") {
      const toolName = typeof params?.name === "string" ? params.name : "";
      const toolArgs =
        params?.arguments && typeof params.arguments === "object"
          ? (params.arguments as Record<string, unknown>)
          : {};
      try {
        const result = await handleToolCall(toolName, toolArgs);
        return {
          jsonrpc: "2.0",
          id: id ?? null,
          result: {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            isError: false,
          },
        };
      } catch (toolErr) {
        const message = toolErr instanceof Error ? toolErr.message : String(toolErr);
        return {
          jsonrpc: "2.0",
          id: id ?? null,
          result: {
            content: [{ type: "text", text: message }],
            isError: true,
          },
        };
      }
    }

    return {
      jsonrpc: "2.0",
      id: id ?? null,
      error: {
        code: -32601,
        message: `Method not found: ${method}`,
      },
    };
  } catch (err) {
    return {
      jsonrpc: "2.0",
      id: id ?? null,
      error: {
        code: -32603,
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
}

function startStdioServer(): void {
  loadDotEnvIfPresent();
  const rl = readline.createInterface({
    input: process.stdin,
    terminal: false,
  });

  rl.on("line", (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(line) as JsonRpcRequest;
    } catch {
      sendResponse({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
      return;
    }

    void handleRpcMessage(parsed).then((response) => {
      if (response) {
        sendResponse(response);
      }
    });
  });
}

const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith("mcp.js") || process.argv[1].endsWith("mcp.ts"));
if (isDirectRun) {
  startStdioServer();
}
