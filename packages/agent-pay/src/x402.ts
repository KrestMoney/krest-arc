import type { Address, Hex } from "viem";
import type { AgentPaymentResult, KrestVaultClient } from "./arc.js";
import type { ArcNetworkName } from "./config.js";

export interface X402Challenge {
  protocol: "x402/arc-evm" | "mpp/arc-evm";
  network: ArcNetworkName;
  chainId: number;
  vaultAddress: Address;
  merchant: Address;
  token: Address;
  assetSymbol: string;
  assetDecimals: number;
  amountUnits: string;
  oracleAssetSymbol: string;
  paymentRef: string;
  resource: string;
  expiresAtUnix: number;
}

export interface X402Proof {
  txHash: Hex;
  paymentId: number;
  agent: Address;
  vaultAddress: Address;
  network: ArcNetworkName;
  chainId: number;
  protocol: "x402/arc-evm" | "mpp/arc-evm";
}

export function encodeChallenge(challenge: X402Challenge): string {
  return Buffer.from(JSON.stringify(challenge), "utf8").toString("base64url");
}

export function decodeChallenge(encoded: string): X402Challenge {
  const raw = Buffer.from(encoded, "base64url").toString("utf8");
  const parsed = JSON.parse(raw) as X402Challenge;
  if (!parsed.vaultAddress || !parsed.merchant || !parsed.token || !parsed.amountUnits) {
    throw new Error("Invalid x402 payment challenge payload.");
  }
  return parsed;
}

export function encodeProof(proof: X402Proof): string {
  return Buffer.from(JSON.stringify(proof), "utf8").toString("base64url");
}

export function decodeProof(encoded: string): X402Proof {
  const raw = Buffer.from(encoded, "base64url").toString("utf8");
  const parsed = JSON.parse(raw) as X402Proof;
  if (!parsed.txHash || !parsed.vaultAddress) {
    throw new Error("Invalid x402 payment proof payload.");
  }
  return parsed;
}

export function buildWwwAuthenticateHeader(challenge: X402Challenge): string {
  return `MPP realm="krest-x402", network="${challenge.network}", chainId="${challenge.chainId}", vault="${challenge.vaultAddress}", token="${challenge.token}", amount="${challenge.amountUnits}", asset="${challenge.assetSymbol}"`;
}

export function formatTokenUnits(
  units: string | bigint | number,
  decimals = 6,
  displayDecimals = 4
): string {
  const val = typeof units === "bigint" ? units : BigInt(units || "0");
  const divisor = 10n ** BigInt(decimals);
  const whole = val / divisor;
  const frac = (val % divisor).toString().padStart(decimals, "0").slice(0, displayDecimals);
  return `${whole}.${frac}`;
}

export function format8DecPriceToUsd(price8Dec: string | bigint): string {
  const val = typeof price8Dec === "bigint" ? price8Dec : BigInt(price8Dec || "0");
  const whole = val / 100_000_000n;
  const frac = ((val % 100_000_000n) / 10_000n).toString().padStart(4, "0");
  return `${whole}.${frac}`;
}

export function format6DecUsd(usd6Dec: string | bigint): string {
  const val = typeof usd6Dec === "bigint" ? usd6Dec : BigInt(usd6Dec || "0");
  const whole = val / 1_000_000n;
  const frac = ((val % 1_000_000n) / 10_000n).toString().padStart(2, "0");
  return `${whole}.${frac}`;
}

export interface AgentFetchResult {
  initialStatus: number;
  challenge: X402Challenge | null;
  payment: AgentPaymentResult | null;
  proofHeader: string | null;
  finalStatus: number;
  body: unknown;
}

/**
 * Drop-in HTTP client wrapper for autonomous agents on Arc:
 * 1) Calls target endpoint.
 * 2) If HTTP 402 Payment Required is returned, parses the X-Payment-Required challenge.
 * 3) Settles on-chain through the policy-enforced AgentVault (checked by OracleGuard).
 * 4) Re-requests the endpoint with X-Payment + Authorization MPP proof headers.
 */
export async function agentFetch(
  url: string,
  options: {
    client: KrestVaultClient;
    agentPrivateKey: string;
    init?: RequestInit;
  }
): Promise<AgentFetchResult> {
  const firstRes = await fetch(url, options.init);
  if (firstRes.status !== 402) {
    const body = await safeReadJson(firstRes);
    return {
      initialStatus: firstRes.status,
      challenge: null,
      payment: null,
      proofHeader: null,
      finalStatus: firstRes.status,
      body,
    };
  }

  const headerVal = firstRes.headers.get("x-payment-required");
  if (!headerVal) {
    throw new Error("HTTP 402 response missing required X-Payment-Required header.");
  }

  const challenge = decodeChallenge(headerVal);
  const payment = await options.client.executeAgentPayment({
    agentPrivateKey: options.agentPrivateKey,
    tokenAddress: challenge.token,
    merchant: challenge.merchant,
    amount: BigInt(challenge.amountUnits),
    oracleSymbol: challenge.oracleAssetSymbol,
    assetDecimals: challenge.assetDecimals,
    paymentRef: challenge.paymentRef,
  });

  const proof: X402Proof = {
    txHash: payment.txHash,
    paymentId: payment.receipt.payment_id,
    agent: payment.receipt.agent,
    vaultAddress: challenge.vaultAddress,
    network: challenge.network,
    chainId: challenge.chainId,
    protocol: challenge.protocol,
  };
  const proofHeader = encodeProof(proof);

  const retryHeaders = new Headers(options.init?.headers);
  retryHeaders.set("X-Payment", proofHeader);
  retryHeaders.set("Authorization", `MPP ${proofHeader}`);

  const secondRes = await fetch(url, {
    ...options.init,
    headers: retryHeaders,
  });
  const body = await safeReadJson(secondRes);

  return {
    initialStatus: 402,
    challenge,
    payment,
    proofHeader,
    finalStatus: secondRes.status,
    body,
  };
}

async function safeReadJson(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
