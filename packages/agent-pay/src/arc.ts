import {
  createPublicClient,
  createWalletClient,
  custom,
  decodeEventLog,
  http,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  AGENT_VAULT_ABI,
  AGGREGATOR_V3_ABI,
  ERC20_ABI,
  ORACLE_GUARD_ABI,
} from "./abis.js";
import { buildArcChain, getArcScanTxUrl, type KrestConfig } from "./config.js";
import { KrestContractError, parseArcContractError } from "./errors.js";

export interface EvmSigner {
  address: Address;
  walletClient: WalletClient;
}

export interface OracleConfig {
  admin: Address;
  max_staleness_secs: number;
  max_deviation_bps: number;
  min_sources: number;
}

export interface GuardedPrice {
  price: string;
  decimals: number;
  timestamp: number;
  sources_used: number;
  spread_bps: number;
}

export interface FeedPriceInfo {
  feedAddress: Address;
  description: string;
  price: string;
  decimals: number;
  timestamp: number;
}

export interface VaultConfig {
  admin: Address;
  oracle_guard: Address;
}

export interface TreasuryView {
  paused: boolean;
  guardian_guard_enabled: boolean;
  guardian: Address;
  guardian_nonce: number;
}

export interface VaultBalances {
  principal_locked: string;
  spendable_yield: string;
  accrued_yield: string;
  deployed_in_strategy: string;
  total_balance: string;
}

export interface AgentPolicy {
  agent: Address;
  owner: Address;
  label: string;
  max_per_tx: string;
  daily_limit: string;
  window_start: number;
  spent_in_window: string;
  allowed_merchants: Address[];
  allowed_tokens: Address[];
  require_oracle_guard: boolean;
  max_usd_per_tx_6dec: string;
  frozen: boolean;
  total_spent: string;
  tx_count: number;
}

export interface PaymentReceipt {
  payment_id: number;
  owner: Address;
  agent: Address;
  merchant: Address;
  token: Address;
  amount: string;
  payment_ref: string;
  oracle_price_8dec: string;
  timestamp: number;
}

export interface TxWriteResult {
  txHash: Hex;
  explorerUrl: string;
}

export interface AgentPaymentResult extends TxWriteResult {
  receipt: PaymentReceipt;
}

export function normalizePrivateKey(raw: string): Hex {
  const trimmed = raw.trim();
  const prefixed = trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(prefixed)) {
    throw new Error("Invalid EVM private key format. Expected a 32-byte hex key.");
  }
  return prefixed as Hex;
}

export function privateKeySigner(privateKey: string, config: KrestConfig): EvmSigner {
  const account = privateKeyToAccount(normalizePrivateKey(privateKey));
  const chain = buildArcChain(config);
  const walletClient = createWalletClient({
    account,
    chain,
    transport: http(config.rpcUrl),
  });
  return {
    address: account.address,
    walletClient,
  };
}

export function injectedWalletSigner(
  eip1193Provider: { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> },
  address: Address,
  config: KrestConfig
): EvmSigner {
  const chain = buildArcChain(config);
  const walletClient = createWalletClient({
    account: address,
    chain,
    transport: custom(eip1193Provider as Parameters<typeof custom>[0]),
  });
  return {
    address,
    walletClient,
  };
}

export class KrestVaultClient {
  public readonly config: KrestConfig;
  public readonly publicClient: PublicClient;

  constructor(config: KrestConfig) {
    this.config = config;
    const chain = buildArcChain(config);
    this.publicClient = createPublicClient({
      chain,
      transport: http(config.rpcUrl),
    });
  }

  // ------------------------------------------------------------------
  // Oracle Reads
  // ------------------------------------------------------------------

  async getOracleConfig(): Promise<OracleConfig> {
    const res = await this.publicClient.readContract({
      address: this.config.oracleGuardAddress,
      abi: ORACLE_GUARD_ABI,
      functionName: "getConfig",
    });
    return {
      admin: res.admin,
      max_staleness_secs: Number(res.maxStalenessSecs),
      max_deviation_bps: Number(res.maxDeviationBps),
      min_sources: Number(res.minSources),
    };
  }

  async getAssetFeeds(symbol: string): Promise<Address[]> {
    const res = await this.publicClient.readContract({
      address: this.config.oracleGuardAddress,
      abi: ORACLE_GUARD_ABI,
      functionName: "getAssetFeeds",
      args: [symbol],
    });
    return [...res];
  }

  async getFeedLatestPrice(feedAddress: Address): Promise<FeedPriceInfo | null> {
    try {
      const [decimals, description, round] = await Promise.all([
        this.publicClient.readContract({
          address: feedAddress,
          abi: AGGREGATOR_V3_ABI,
          functionName: "decimals",
        }),
        this.publicClient.readContract({
          address: feedAddress,
          abi: AGGREGATOR_V3_ABI,
          functionName: "description",
        }),
        this.publicClient.readContract({
          address: feedAddress,
          abi: AGGREGATOR_V3_ABI,
          functionName: "latestRoundData",
        }),
      ]);
      return {
        feedAddress,
        description,
        price: round[1].toString(),
        decimals: Number(decimals),
        timestamp: Number(round[3]),
      };
    } catch {
      return null;
    }
  }

  async getGuardedPrice(symbol: string): Promise<GuardedPrice> {
    try {
      const res = await this.publicClient.readContract({
        address: this.config.oracleGuardAddress,
        abi: ORACLE_GUARD_ABI,
        functionName: "getGuardedPrice",
        args: [symbol],
      });
      return {
        price: res.price.toString(),
        decimals: Number(res.decimals),
        timestamp: Number(res.timestamp),
        sources_used: Number(res.sourcesUsed),
        spread_bps: Number(res.spreadBps),
      };
    } catch (err) {
      throw new KrestContractError(parseArcContractError(err, "oracle"));
    }
  }

  // ------------------------------------------------------------------
  // Vault & Token Reads
  // ------------------------------------------------------------------

  async getTokenBalance(tokenAddress: Address, account: Address): Promise<bigint> {
    return this.publicClient.readContract({
      address: tokenAddress,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [account],
    });
  }

  async getNativeBalance(account: Address): Promise<bigint> {
    return this.publicClient.getBalance({ address: account });
  }

  async getVaultConfig(): Promise<VaultConfig> {
    const res = await this.publicClient.readContract({
      address: this.config.agentVaultAddress,
      abi: AGENT_VAULT_ABI,
      functionName: "getConfig",
    });
    return {
      admin: res.admin,
      oracle_guard: res.oracleGuard,
    };
  }

  async getYieldStrategy(tokenAddress: Address): Promise<Address | null> {
    const res = await this.publicClient.readContract({
      address: this.config.agentVaultAddress,
      abi: AGENT_VAULT_ABI,
      functionName: "getYieldStrategy",
      args: [tokenAddress],
    });
    return res === zeroAddress ? null : res;
  }

  async getTreasury(owner: Address): Promise<TreasuryView> {
    const res = await this.publicClient.readContract({
      address: this.config.agentVaultAddress,
      abi: AGENT_VAULT_ABI,
      functionName: "getTreasury",
      args: [owner],
    });
    return {
      paused: res.paused,
      guardian_guard_enabled: res.guardianGuardEnabled,
      guardian: res.guardian,
      guardian_nonce: Number(res.guardianNonce),
    };
  }

  async getVaultBalances(owner: Address, tokenAddress: Address): Promise<VaultBalances> {
    const res = await this.publicClient.readContract({
      address: this.config.agentVaultAddress,
      abi: AGENT_VAULT_ABI,
      functionName: "getBalances",
      args: [owner, tokenAddress],
    });
    return {
      principal_locked: res.principalLocked.toString(),
      spendable_yield: res.spendableYield.toString(),
      accrued_yield: res.accruedYield.toString(),
      deployed_in_strategy: res.deployedInStrategy.toString(),
      total_balance: res.totalBalance.toString(),
    };
  }

  async listAgents(owner: Address): Promise<Address[]> {
    const res = await this.publicClient.readContract({
      address: this.config.agentVaultAddress,
      abi: AGENT_VAULT_ABI,
      functionName: "listAgents",
      args: [owner],
    });
    return [...res];
  }

  async getAgentPolicy(agent: Address): Promise<AgentPolicy> {
    try {
      const res = await this.publicClient.readContract({
        address: this.config.agentVaultAddress,
        abi: AGENT_VAULT_ABI,
        functionName: "getAgentPolicy",
        args: [agent],
      });
      return {
        agent,
        owner: res.owner,
        label: res.label,
        max_per_tx: res.maxPerTx.toString(),
        daily_limit: res.dailyLimit.toString(),
        window_start: Number(res.windowStart),
        spent_in_window: res.spentInWindow.toString(),
        allowed_merchants: [...res.allowedMerchants],
        allowed_tokens: [...res.allowedTokens],
        require_oracle_guard: res.requireOracleGuard,
        max_usd_per_tx_6dec: res.maxUsdPerTx6Dec.toString(),
        frozen: res.frozen,
        total_spent: res.totalSpent.toString(),
        tx_count: Number(res.txCount),
      };
    } catch (err) {
      throw new KrestContractError(parseArcContractError(err, "vault"));
    }
  }

  async getReceiptCount(): Promise<number> {
    const count = await this.publicClient.readContract({
      address: this.config.agentVaultAddress,
      abi: AGENT_VAULT_ABI,
      functionName: "getReceiptCount",
    });
    return Number(count);
  }

  async getReceipt(paymentId: number): Promise<PaymentReceipt | null> {
    const res = await this.publicClient.readContract({
      address: this.config.agentVaultAddress,
      abi: AGENT_VAULT_ABI,
      functionName: "getReceipt",
      args: [BigInt(paymentId)],
    });
    if (res.paymentId === 0n) return null;
    return {
      payment_id: Number(res.paymentId),
      owner: res.owner,
      agent: res.agent,
      merchant: res.merchant,
      token: res.token,
      amount: res.amount.toString(),
      payment_ref: res.paymentRef,
      oracle_price_8dec: res.oraclePrice8Dec.toString(),
      timestamp: Number(res.timestamp),
    };
  }

  async listReceipts(limit = 30): Promise<PaymentReceipt[]> {
    const count = await this.getReceiptCount();
    if (count === 0) return [];
    const start = Math.max(1, count - limit + 1);
    const ids: number[] = [];
    for (let id = count; id >= start; id -= 1) {
      ids.push(id);
    }
    const items = await Promise.all(ids.map((id) => this.getReceipt(id)));
    return items.filter((r): r is PaymentReceipt => r !== null);
  }

  /**
   * Server-side x402 / MPP verification: fetches the Arc transaction receipt directly from RPC,
   * decodes the KrestPaid event emitted by AgentVault, and validates merchant, token, and amount.
   */
  async verifyAgentPaymentTx(
    txHash: Hex,
    expectations: {
      merchant: Address;
      token: Address;
      minAmount: bigint;
    }
  ): Promise<PaymentReceipt> {
    const txReceipt = await this.publicClient.getTransactionReceipt({ hash: txHash });
    if (txReceipt.status !== "success") {
      throw new Error(`Transaction ${txHash} failed on-chain.`);
    }

    let matchedPaymentId: number | null = null;
    for (const log of txReceipt.logs) {
      if (log.address.toLowerCase() !== this.config.agentVaultAddress.toLowerCase()) {
        continue;
      }
      try {
        const decoded = decodeEventLog({
          abi: AGENT_VAULT_ABI,
          data: log.data,
          topics: log.topics,
        });
        if (decoded.eventName === "KrestPaid") {
          matchedPaymentId = Number(decoded.args.paymentId);
          break;
        }
      } catch {
        // ignore non-matching logs
      }
    }

    if (matchedPaymentId === null) {
      throw new Error(`Transaction ${txHash} did not emit a KrestPaid event from AgentVault.`);
    }

    const receipt = await this.getReceipt(matchedPaymentId);
    if (!receipt) {
      throw new Error(`On-chain PaymentReceipt #${matchedPaymentId} not found.`);
    }
    if (receipt.merchant.toLowerCase() !== expectations.merchant.toLowerCase()) {
      throw new Error(
        `Receipt merchant mismatch: expected ${expectations.merchant}, got ${receipt.merchant}.`
      );
    }
    if (receipt.token.toLowerCase() !== expectations.token.toLowerCase()) {
      throw new Error(
        `Receipt token mismatch: expected ${expectations.token}, got ${receipt.token}.`
      );
    }
    if (BigInt(receipt.amount) < expectations.minAmount) {
      throw new Error(
        `Receipt amount too low: expected at least ${expectations.minAmount}, got ${receipt.amount}.`
      );
    }
    return receipt;
  }

  // ------------------------------------------------------------------
  // Vault Write Helpers
  // ------------------------------------------------------------------

  private async ensureAllowance(
    signer: EvmSigner,
    tokenAddress: Address,
    spender: Address,
    needed: bigint
  ): Promise<void> {
    const current = await this.publicClient.readContract({
      address: tokenAddress,
      abi: ERC20_ABI,
      functionName: "allowance",
      args: [signer.address, spender],
    });
    if (current >= needed) return;

    const { request } = await this.publicClient.simulateContract({
      address: tokenAddress,
      abi: ERC20_ABI,
      functionName: "approve",
      args: [spender, needed],
      account: signer.walletClient.account ?? signer.address,
    });
    const txHash = await signer.walletClient.writeContract(request);
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash });
    if (receipt.status !== "success") {
      throw new Error(`ERC-20 approval transaction ${txHash} reverted.`);
    }
  }

  private async writeVault(
    signer: EvmSigner,
    functionName: string,
    args: readonly unknown[]
  ): Promise<TxWriteResult> {
    try {
      const { request } = await this.publicClient.simulateContract({
        address: this.config.agentVaultAddress,
        abi: AGENT_VAULT_ABI,
        functionName: functionName as never,
        args: args as never,
        account: signer.walletClient.account ?? signer.address,
      });
      const txHash = await signer.walletClient.writeContract(request as never);
      const txReceipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash });
      if (txReceipt.status !== "success") {
        throw new Error(`Transaction ${txHash} reverted on Arc.`);
      }
      return {
        txHash,
        explorerUrl: getArcScanTxUrl(this.config.explorerUrl, txHash),
      };
    } catch (err) {
      if (err instanceof KrestContractError) throw err;
      throw new KrestContractError(parseArcContractError(err, "vault"));
    }
  }

  async deposit(params: {
    signer: EvmSigner;
    tokenAddress: Address;
    amount: bigint;
    lockAsPrincipal: boolean;
  }): Promise<TxWriteResult> {
    await this.ensureAllowance(
      params.signer,
      params.tokenAddress,
      this.config.agentVaultAddress,
      params.amount
    );
    return this.writeVault(params.signer, "deposit", [
      params.tokenAddress,
      params.amount,
      params.lockAsPrincipal,
    ]);
  }

  async harvestYield(params: {
    signer: EvmSigner;
    tokenAddress: Address;
    amount: bigint;
  }): Promise<TxWriteResult> {
    return this.deposit({
      signer: params.signer,
      tokenAddress: params.tokenAddress,
      amount: params.amount,
      lockAsPrincipal: false,
    });
  }

  async harvestStrategyYield(params: {
    signer: EvmSigner;
    tokenAddress: Address;
  }): Promise<TxWriteResult> {
    return this.writeVault(params.signer, "harvestStrategyYield", [params.tokenAddress]);
  }

  async withdrawOwner(params: {
    signer: EvmSigner;
    tokenAddress: Address;
    to: Address;
    amount: bigint;
    fromPrincipal: boolean;
  }): Promise<TxWriteResult> {
    return this.writeVault(params.signer, "withdrawOwner", [
      params.tokenAddress,
      params.to,
      params.amount,
      params.fromPrincipal,
    ]);
  }

  async enableGuardianGuard(params: {
    signer: EvmSigner;
    guardianAddress: Address;
  }): Promise<TxWriteResult> {
    return this.writeVault(params.signer, "enableGuardianGuard", [params.guardianAddress]);
  }

  async disableGuardianGuard(params: {
    signer: EvmSigner;
    deadline: bigint | number;
    guardianSignature: Hex;
  }): Promise<TxWriteResult> {
    return this.writeVault(params.signer, "disableGuardianGuard", [
      BigInt(params.deadline),
      params.guardianSignature,
    ]);
  }

  async withdrawPrincipalGuarded(params: {
    signer: EvmSigner;
    tokenAddress: Address;
    to: Address;
    amount: bigint;
    deadline: bigint | number;
    guardianSignature: Hex;
  }): Promise<TxWriteResult> {
    return this.writeVault(params.signer, "withdrawPrincipalGuarded", [
      params.tokenAddress,
      params.to,
      params.amount,
      BigInt(params.deadline),
      params.guardianSignature,
    ]);
  }

  async setVaultPaused(params: { signer: EvmSigner; paused: boolean }): Promise<TxWriteResult> {
    return this.writeVault(params.signer, "setPaused", [params.paused]);
  }

  async registerAgent(params: {
    signer: EvmSigner;
    agentAddress: Address;
    label: string;
    maxPerTx: bigint;
    dailyLimit: bigint;
    allowedMerchants: Address[];
    allowedTokens: Address[];
    requireOracleGuard: boolean;
    maxUsdPerTx6Dec: bigint;
  }): Promise<TxWriteResult> {
    return this.writeVault(params.signer, "registerAgent", [
      params.agentAddress,
      params.label,
      params.maxPerTx,
      params.dailyLimit,
      params.allowedMerchants,
      params.allowedTokens,
      params.requireOracleGuard,
      params.maxUsdPerTx6Dec,
    ]);
  }

  async setAgentFrozen(params: {
    signer: EvmSigner;
    agentAddress: Address;
    frozen: boolean;
  }): Promise<TxWriteResult> {
    return this.writeVault(params.signer, "setAgentFrozen", [
      params.agentAddress,
      params.frozen,
    ]);
  }

  async revokeAgent(params: {
    signer: EvmSigner;
    agentAddress: Address;
  }): Promise<TxWriteResult> {
    return this.writeVault(params.signer, "revokeAgent", [params.agentAddress]);
  }

  async executeAgentPayment(params: {
    agentPrivateKey: string;
    tokenAddress: Address;
    merchant: Address;
    amount: bigint;
    oracleSymbol: string;
    assetDecimals: number;
    paymentRef: string;
  }): Promise<AgentPaymentResult> {
    const signer = privateKeySigner(params.agentPrivateKey, this.config);
    try {
      const { request } = await this.publicClient.simulateContract({
        address: this.config.agentVaultAddress,
        abi: AGENT_VAULT_ABI,
        functionName: "executeAgentPayment",
        args: [
          params.tokenAddress,
          params.merchant,
          params.amount,
          params.oracleSymbol,
          params.assetDecimals,
          params.paymentRef,
        ],
        account: signer.walletClient.account ?? signer.address,
      });

      const txHash = await signer.walletClient.writeContract(request);
      const txReceipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash });
      if (txReceipt.status !== "success") {
        throw new Error(`Agent payment tx ${txHash} reverted.`);
      }

      const verified = await this.verifyAgentPaymentTx(txHash, {
        merchant: params.merchant,
        token: params.tokenAddress,
        minAmount: params.amount,
      });

      return {
        txHash,
        explorerUrl: getArcScanTxUrl(this.config.explorerUrl, txHash),
        receipt: verified,
      };
    } catch (err) {
      if (err instanceof KrestContractError) throw err;
      throw new KrestContractError(parseArcContractError(err, "vault"));
    }
  }
}
