import { BaseError, ContractFunctionRevertedError, decodeErrorResult, type Hex } from "viem";
import { AGENT_VAULT_ABI, ORACLE_GUARD_ABI } from "./abis.js";

export const VAULT_ERRORS_BY_NAME: Record<
  string,
  { code: number; name: string; description: string }
> = {
  NotAdmin: { code: 1, name: "NotAdmin", description: "Caller is not the vault administrator." },
  VaultPaused: { code: 3, name: "VaultPaused", description: "Treasury circuit breaker is paused by the owner." },
  AgentNotFound: { code: 4, name: "AgentNotFound", description: "Agent key is not registered in this vault." },
  AgentFrozen: { code: 5, name: "AgentFrozen", description: "Agent session key is frozen by the owner kill-switch." },
  InvalidAmount: { code: 6, name: "InvalidAmount", description: "Amount must be strictly greater than zero." },
  InvalidPolicy: { code: 7, name: "InvalidPolicy", description: "Agent spending policy parameters are invalid." },
  TokenNotAllowed: { code: 8, name: "TokenNotAllowed", description: "Token is not in the agent's allowlist." },
  MerchantNotAllowed: { code: 9, name: "MerchantNotAllowed", description: "Merchant address is not in the agent's allowlist." },
  ExceedsPerTxLimit: { code: 10, name: "ExceedsPerTxLimit", description: "Requested amount exceeds the agent's maxPerTx guardrail." },
  ExceedsDailyLimit: { code: 11, name: "ExceedsDailyLimit", description: "Requested amount exceeds the rolling 24h dailyLimit." },
  ExceedsUsdCap: { code: 12, name: "ExceedsUsdCap", description: "Oracle-verified USD value exceeds maxUsdPerTx6Dec." },
  OracleCheckFailed: { code: 13, name: "OracleCheckFailed", description: "OracleGuard rejected the price feed (missing, stale, or high spread)." },
  InsufficientSpendableYield: { code: 14, name: "InsufficientSpendableYield", description: "Spendable yield balance is insufficient (locked principal remains protected)." },
  InsufficientPrincipal: { code: 15, name: "InsufficientPrincipal", description: "Locked principal balance is insufficient for owner withdrawal." },
  AgentOwnedByAnotherTreasury: { code: 17, name: "AgentOwnedByAnotherTreasury", description: "This agent key is already registered to another owner's treasury." },
  GuardianGuardActive: { code: 18, name: "GuardianGuardActive", description: "EIP-712 Guardian Principal Guard is active. Locked principal requires withdrawPrincipalGuarded." },
  GuardianGuardNotEnabled: { code: 19, name: "GuardianGuardNotEnabled", description: "Guardian Principal Guard is not enabled for this treasury." },
  GuardianGuardAlreadyEnabled: { code: 20, name: "GuardianGuardAlreadyEnabled", description: "Guardian Principal Guard is already enabled for this treasury." },
  InvalidGuardianSignature: { code: 21, name: "InvalidGuardianSignature", description: "EIP-712 Guardian co-signature is invalid or already used." },
  InvalidGuardianAddress: { code: 22, name: "InvalidGuardianAddress", description: "Guardian address must be a distinct non-zero address." },
  SignatureExpired: { code: 23, name: "SignatureExpired", description: "Guardian co-signature deadline has expired." },
  InvalidStrategy: { code: 24, name: "InvalidStrategy", description: "ERC-4626 yield strategy is invalid or does not match the token asset." },
  StrategyNotConfigured: { code: 25, name: "StrategyNotConfigured", description: "No ERC-4626 yield strategy is configured for this token." },
  NoAccruedYield: { code: 26, name: "NoAccruedYield", description: "No unharvested yield has accrued in the ERC-4626 strategy yet." },
  StrategyLockedWithFunds: { code: 27, name: "StrategyLockedWithFunds", description: "Yield strategy cannot be changed while user principal is deployed." },
  TransferFailed: { code: 28, name: "TransferFailed", description: "ERC-20 token transfer or approval failed." },
};

export const ORACLE_ERRORS_BY_NAME: Record<
  string,
  { code: number; name: string; description: string }
> = {
  NotAdmin: { code: 1, name: "NotAdmin", description: "Caller is not the OracleGuard admin." },
  InvalidConfig: { code: 3, name: "InvalidConfig", description: "OracleGuard configuration bounds are invalid." },
  InsufficientFeeds: { code: 4, name: "InsufficientFeeds", description: "Configured feed count is below minSources." },
  TooManyFeeds: { code: 5, name: "TooManyFeeds", description: "Configured feed count exceeds MAX_FEEDS (5)." },
  InsufficientFreshSources: { code: 6, name: "InsufficientFreshSources", description: "Too few fresh non-stale AggregatorV3 feeds responded." },
  PriceDeviationExceeded: { code: 7, name: "PriceDeviationExceeded", description: "Oracle feed spread exceeded maxDeviationBps circuit breaker." },
  Overflow: { code: 8, name: "Overflow", description: "Fixed-point conversion overflow." },
  InvalidAmount: { code: 9, name: "InvalidAmount", description: "Asset amount must be positive." },
};

export interface ParsedContractError {
  code: number | null;
  errorName: string;
  message: string;
  raw: string;
}

function lookupError(name: string, kind: "vault" | "oracle", raw: string): ParsedContractError {
  const primary = kind === "oracle" ? ORACLE_ERRORS_BY_NAME : VAULT_ERRORS_BY_NAME;
  const secondary = kind === "oracle" ? VAULT_ERRORS_BY_NAME : ORACLE_ERRORS_BY_NAME;
  const entry = primary[name] ?? secondary[name];
  if (entry) {
    return {
      code: entry.code,
      errorName: entry.name,
      message: `${entry.name} (#${entry.code}): ${entry.description}`,
      raw,
    };
  }
  return {
    code: null,
    errorName: name,
    message: `Contract reverted with ${name}.`,
    raw,
  };
}

export function parseArcContractError(
  err: unknown,
  contractKind: "vault" | "oracle" = "vault"
): ParsedContractError {
  const raw = err instanceof Error ? err.message : String(err);

  // 1. Walk viem BaseError chain for decoded ContractFunctionRevertedError
  if (err instanceof BaseError) {
    const revertErr = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revertErr instanceof ContractFunctionRevertedError && revertErr.data?.errorName) {
      return lookupError(revertErr.data.errorName, contractKind, err.shortMessage || raw);
    }
  }

  // 2. Try matching any 4-byte hex revert data embedded in error strings
  const hexMatch = raw.match(/0x[0-9a-fA-F]{8,}/);
  if (hexMatch) {
    const data = hexMatch[0] as Hex;
    for (const abi of [AGENT_VAULT_ABI, ORACLE_GUARD_ABI]) {
      try {
        const decoded = decodeErrorResult({ abi, data });
        if (decoded.errorName) {
          return lookupError(decoded.errorName, contractKind, raw);
        }
      } catch {
        // try next ABI
      }
    }
  }

  // 3. Fallback: match known custom error names in message text
  for (const name of Object.keys(VAULT_ERRORS_BY_NAME)) {
    if (raw.includes(name)) {
      return lookupError(name, contractKind, raw);
    }
  }
  for (const name of Object.keys(ORACLE_ERRORS_BY_NAME)) {
    if (raw.includes(name)) {
      return lookupError(name, contractKind, raw);
    }
  }

  return {
    code: null,
    errorName: "ArcExecutionError",
    message: err instanceof BaseError ? err.shortMessage : raw,
    raw,
  };
}

export class KrestContractError extends Error {
  public readonly parsed: ParsedContractError;

  constructor(parsed: ParsedContractError) {
    super(parsed.message);
    this.name = "KrestContractError";
    this.parsed = parsed;
  }
}
