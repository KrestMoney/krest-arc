import { defineChain, isAddress, type Address, type Chain } from "viem";

export type ArcNetworkName = "testnet" | "mainnet" | "local";

export interface KrestConfig {
  network: ArcNetworkName;
  chainId: number;
  rpcUrl: string;
  explorerUrl: string;
  oracleGuardAddress: Address;
  agentVaultAddress: Address;
  usdcYieldStrategyAddress: Address;
  eurcYieldStrategyAddress?: Address;
  cctpReceiverAddress?: Address;
  usdcAddress: Address;
  eurcAddress: Address;
  deployerAddress: Address;
  demoAgentAddress: Address;
  demoMerchantAddress: Address;
}

function requireEnv(env: Record<string, string | undefined>, key: string): string {
  const val = env[key]?.trim();
  if (!val) {
    throw new Error(
      `Missing required environment variable "${key}". Check root .env or .env.example (no hardcodes or fallbacks allowed).`
    );
  }
  return val;
}

function requireAddress(env: Record<string, string | undefined>, key: string): Address {
  const val = requireEnv(env, key);
  if (!isAddress(val)) {
    throw new Error(`Invalid EVM address in "${key}": "${val}".`);
  }
  return val;
}

/**
 * Load strict Arc & Krest contract configuration from environment variables.
 * Throws immediately if any required variable is missing or malformed.
 */
export function loadKrestConfig(
  env: Record<string, string | undefined> = process.env
): KrestConfig {
  const rawNetwork = requireEnv(env, "NEXT_PUBLIC_ARC_NETWORK").toLowerCase();
  if (rawNetwork !== "testnet" && rawNetwork !== "mainnet" && rawNetwork !== "local") {
    throw new Error(
      `Invalid NEXT_PUBLIC_ARC_NETWORK="${rawNetwork}". Expected "testnet", "mainnet", or "local".`
    );
  }

  const chainIdRaw = requireEnv(env, "NEXT_PUBLIC_ARC_CHAIN_ID");
  const chainId = Number(chainIdRaw);
  if (!Number.isInteger(chainId) || chainId <= 0) {
    throw new Error(`Invalid NEXT_PUBLIC_ARC_CHAIN_ID="${chainIdRaw}".`);
  }

  const optEurcStrat = env["NEXT_PUBLIC_EURC_YIELD_STRATEGY_ADDRESS"]?.trim();
  const optCctpReceiver = env["NEXT_PUBLIC_CCTP_RECEIVER_ADDRESS"]?.trim();

  return {
    network: rawNetwork,
    chainId,
    rpcUrl: requireEnv(env, "NEXT_PUBLIC_ARC_RPC_URL"),
    explorerUrl: requireEnv(env, "NEXT_PUBLIC_ARC_EXPLORER_URL").replace(/\/+$/, ""),
    oracleGuardAddress: requireAddress(env, "NEXT_PUBLIC_ORACLE_GUARD_ADDRESS"),
    agentVaultAddress: requireAddress(env, "NEXT_PUBLIC_AGENT_VAULT_ADDRESS"),
    usdcYieldStrategyAddress: requireAddress(env, "NEXT_PUBLIC_YIELD_STRATEGY_ADDRESS"),
    eurcYieldStrategyAddress:
      optEurcStrat && isAddress(optEurcStrat) ? optEurcStrat : undefined,
    cctpReceiverAddress:
      optCctpReceiver && isAddress(optCctpReceiver) ? optCctpReceiver : undefined,
    usdcAddress: requireAddress(env, "NEXT_PUBLIC_USDC_ADDRESS"),
    eurcAddress: requireAddress(env, "NEXT_PUBLIC_EURC_ADDRESS"),
    deployerAddress: requireAddress(env, "NEXT_PUBLIC_DEPLOYER_ADDRESS"),
    demoAgentAddress: requireAddress(env, "NEXT_PUBLIC_DEMO_AGENT_ADDRESS"),
    demoMerchantAddress: requireAddress(env, "NEXT_PUBLIC_DEMO_MERCHANT_ADDRESS"),
  };
}

export function buildArcChain(config: KrestConfig): Chain {
  const name =
    config.network === "mainnet"
      ? "Arc Mainnet"
      : config.network === "local"
      ? "Arc Local Anvil"
      : "Arc Testnet";

  return defineChain({
    id: config.chainId,
    name,
    nativeCurrency: {
      name: "USDC",
      symbol: "USDC",
      decimals: 18,
    },
    rpcUrls: {
      default: { http: [config.rpcUrl] },
    },
    blockExplorers: {
      default: { name: "ArcScan", url: config.explorerUrl },
    },
    testnet: config.network !== "mainnet",
  });
}

export function getArcScanTxUrl(explorerUrl: string, txHash: string): string {
  return `${explorerUrl.replace(/\/+$/, "")}/tx/${txHash}`;
}

export function getArcScanAddressUrl(explorerUrl: string, address: string): string {
  return `${explorerUrl.replace(/\/+$/, "")}/address/${address}`;
}
