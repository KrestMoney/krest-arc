"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { Address } from "viem";
import { formatTokenUnits } from "krest-agent-pay";
import { Navbar } from "@/components/Navbar";
import { MagneticButton } from "@/components/interactions/MagneticButton";
import { ScrollReveal } from "@/components/interactions/ScrollReveal";

type SettlementCurrency = "USDC" | "EURC";

interface GuardedAssetInfo {
  symbol: string;
  feedsCount: number;
  guarded: {
    price: string;
    decimals: number;
    timestamp: number;
    sources_used: number;
    spread_bps: number;
    formattedUsd: string;
  } | null;
  secondaryFeed: {
    feedAddress: Address;
    description: string;
    price: string;
    decimals: number;
    timestamp: number;
    formattedUsd: string;
  } | null;
}

interface CurrencyBalancesInfo {
  tokenAddress: Address;
  strategyAddress?: Address | null;
  strategyExplorerUrl?: string | null;
  principal_locked: string;
  spendable_yield: string;
  accrued_yield?: string;
  deployed_in_strategy?: string;
  total_balance: string;
}

interface AgentPolicyInfo {
  agent: Address;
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

interface ReceiptInfo {
  payment_id: number;
  agent: Address;
  merchant: Address;
  token: Address;
  assetSymbol: SettlementCurrency;
  amount: string;
  payment_ref: string;
  oracle_price_8dec: string;
  timestamp: number;
}

interface KrestStateResponse {
  network: string;
  chainId: number;
  rpcUrl: string;
  explorerUrl: string;
  contracts: {
    oracleGuardAddress: Address;
    agentVaultAddress: Address;
    usdcYieldStrategyAddress: Address;
    usdcAddress: Address;
    eurcAddress: Address;
    oracleGuardExplorerUrl: string;
    agentVaultExplorerUrl: string;
    yieldStrategyExplorerUrl: string;
  };
  accounts: {
    deployerAddress: Address;
    demoAgentAddress: Address;
    demoMerchantAddress: Address;
  };
  oracle: {
    config: {
      admin: Address;
      max_staleness_secs: number;
      max_deviation_bps: number;
      min_sources: number;
    };
    assets: GuardedAssetInfo[];
  };
  vault: {
    config: {
      admin: Address;
      oracle_guard: Address;
      paused: boolean;
      guardianGuardEnabled: boolean;
    };
    balancesByCurrency: {
      USDC: CurrencyBalancesInfo;
      EURC: CurrencyBalancesInfo;
    };
    agents: AgentPolicyInfo[];
  };
  explorer: {
    receiptCount: number;
    usdcVolumeUnits: string;
    eurcVolumeUnits: string;
    receipts: ReceiptInfo[];
  };
  fetchedAtUnix: number;
}

interface BenchTrace {
  scenario: string;
  currency?: SettlementCurrency;
  allowed: boolean;
  blockedOnChain: boolean;
  result?: {
    initialStatus: number;
    challenge: unknown;
    payment: {
      txHash: string;
      explorerUrl: string;
      receipt: ReceiptInfo;
    } | null;
    proofHeader: string | null;
    finalStatus: number;
    body: unknown;
  };
  parsed?: {
    code: number | null;
    errorName: string;
    message: string;
    raw?: string;
  };
  error?: string;
}

function fmt6(units: string | undefined): string {
  return formatTokenUnits(units ?? "0", 6, 4);
}

function fmt8Usd(price8: string): string {
  const v = BigInt(price8 || "0");
  if (v === 0n) return "—";
  const whole = v / 100_000_000n;
  const frac = ((v % 100_000_000n) / 10_000n).toString().padStart(4, "0");
  return `$${whole}.${frac}`;
}

function fmt6Usd(usd6: string): string {
  const v = BigInt(usd6 || "0");
  const whole = v / 1_000_000n;
  const frac = ((v % 1_000_000n) / 10_000n).toString().padStart(2, "0");
  return `$${whole}.${frac}`;
}

function shortAddr(addr: string): string {
  if (!addr || addr.length < 14) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

function relativeAge(ts: number, nowUnix: number): string {
  if (!ts) return "—";
  const diff = Math.max(0, nowUnix - ts);
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

export function KrestDashboard() {
  const [state, setState] = useState<KrestStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [oracleSyncing, setOracleSyncing] = useState(false);
  const [actionNotice, setActionNotice] = useState<{
    kind: "settled" | "blocked";
    text: string;
    explorerUrl?: string;
  } | null>(null);

  const [benchBusy, setBenchBusy] = useState<string | null>(null);
  const [benchTrace, setBenchTrace] = useState<BenchTrace | null>(null);

  const [activeCurrency, setActiveCurrency] = useState<SettlementCurrency>("USDC");
  const [searchQuery, setSearchQuery] = useState("");
  const [passkeyVerified, setPasskeyVerified] = useState(false);
  const [editingPolicy, setEditingPolicy] = useState(false);
  const [maxPerTxTokens, setMaxPerTxTokens] = useState("1.0");
  const [dailyLimitTokens, setDailyLimitTokens] = useState("5.0");
  const [maxUsdPerTx, setMaxUsdPerTx] = useState("5.00");

  const fetchState = useCallback(async () => {
    try {
      const res = await fetch("/api/state", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to fetch live Arc state.");
      }
      setState(data as KrestStateResponse);
      setLoadError(null);
      const firstAgent = (data as KrestStateResponse).vault.agents[0];
      if (firstAgent) {
        setMaxPerTxTokens((Number(firstAgent.max_per_tx) / 1e6).toString());
        setDailyLimitTokens((Number(firstAgent.daily_limit) / 1e6).toString());
        setMaxUsdPerTx((Number(firstAgent.max_usd_per_tx_6dec) / 1e6).toFixed(2));
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchState();
  }, [fetchState]);

  const handlePasskeyChallenge = async () => {
    try {
      if (!window.PublicKeyCredential || !navigator.credentials) {
        setActionNotice({
          kind: "blocked",
          text: "WebAuthn Passkeys require HTTPS or localhost.",
        });
        return;
      }
      await navigator.credentials.create({
        publicKey: {
          challenge: crypto.getRandomValues(new Uint8Array(32)),
          rp: { name: "Krest Arc Treasury" },
          user: {
            id: crypto.getRandomValues(new Uint8Array(16)),
            name: "owner@krest.arc",
            displayName: "Krest Vault Owner",
          },
          pubKeyCredParams: [{ alg: -7, type: "public-key" }],
          authenticatorSelection: { userVerification: "preferred" },
          timeout: 30000,
        },
      });
      setPasskeyVerified(true);
      setActionNotice({
        kind: "settled",
        text: "Owner biometric passkey verified locally.",
      });
    } catch (err) {
      setActionNotice({
        kind: "blocked",
        text:
          err instanceof Error
            ? `Passkey prompt cancelled: ${err.message}`
            : "Passkey verification cancelled.",
      });
    }
  };

  const runVaultAction = async (
    label: string,
    payload: Record<string, unknown>
  ) => {
    setActionBusy(label);
    setActionNotice(null);
    try {
      const res = await fetch("/api/vault/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Vault action failed on Arc.");
      }
      setActionNotice({
        kind: "settled",
        text: `${label} confirmed on Arc.`,
        explorerUrl: data.explorerUrl,
      });
      await fetchState();
    } catch (err) {
      setActionNotice({
        kind: "blocked",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setActionBusy(null);
    }
  };

  const syncOracles = async () => {
    setOracleSyncing(true);
    setActionNotice(null);
    try {
      const res = await fetch("/api/oracle/sync", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Oracle sync failed.");
      setActionNotice({
        kind: "settled",
        text: `Synced ${data.updates?.length ?? 6} on-chain AggregatorV3 feeds from Coinbase + Kraken/CoinGecko.`,
      });
      await fetchState();
    } catch (err) {
      setActionNotice({
        kind: "blocked",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setOracleSyncing(false);
    }
  };

  const runBenchScenario = async (
    scenario:
      | "allowed_x402"
      | "allowed_sbtc_to_usdc"
      | "attack_overspend"
      | "attack_rogue_merchant"
      | "attack_oracle_fail"
  ) => {
    setBenchBusy(scenario);
    try {
      const res = await fetch("/api/agent/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenario, currency: activeCurrency }),
      });
      const data = (await res.json()) as BenchTrace;
      setBenchTrace(data);
      if (data.allowed) {
        await fetchState();
      }
    } catch (err) {
      setBenchTrace({
        scenario,
        currency: activeCurrency,
        allowed: false,
        blockedOnChain: false,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBenchBusy(null);
    }
  };

  const primaryAgent = state?.vault.agents[0] ?? null;
  const secondaryCurrency: SettlementCurrency =
    activeCurrency === "USDC" ? "EURC" : "USDC";
  const activeBalances = state?.vault.balancesByCurrency[activeCurrency] ?? null;
  const secondaryBalances =
    state?.vault.balancesByCurrency[secondaryCurrency] ?? null;

  const principalNum = Number(activeBalances?.principal_locked ?? 0);
  const yieldNum = Number(activeBalances?.spendable_yield ?? 0);
  const totalNum = principalNum + yieldNum;
  const principalPct =
    totalNum > 0 ? Math.round((principalNum / totalNum) * 100) : 0;
  const yieldPct = totalNum > 0 ? 100 - principalPct : 0;

  const filteredReceipts = useMemo(() => {
    const list = state?.explorer.receipts ?? [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (r) =>
        String(r.payment_id).includes(q) ||
        r.payment_ref.toLowerCase().includes(q) ||
        r.assetSymbol.toLowerCase().includes(q) ||
        r.agent.toLowerCase().includes(q) ||
        r.merchant.toLowerCase().includes(q)
    );
  }, [state, searchQuery]);

  const activeOracleAsset = state?.oracle.assets.find(
    (a) => a.symbol === activeCurrency
  );
  const minSourcesRequired = state?.oracle.config.min_sources ?? 2;

  return (
    <div className="min-h-screen bg-canvas text-ink">
      <Navbar
        network={state?.network ?? "testnet"}
        chainId={state?.chainId ?? 5042002}
        activeRoute="demo"
        oracleGuardAddress={state?.contracts.oracleGuardAddress}
        agentVaultAddress={state?.contracts.agentVaultAddress}
        yieldStrategyAddress={state?.contracts.usdcYieldStrategyAddress}
        oracleGuardExplorerUrl={state?.contracts.oracleGuardExplorerUrl}
        agentVaultExplorerUrl={state?.contracts.agentVaultExplorerUrl}
        yieldStrategyExplorerUrl={state?.contracts.yieldStrategyExplorerUrl}
      />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-10 space-y-10">
        {/* Error / Action Notices */}
        {loadError && (
          <div className="rounded-3xl krest-surface border-blocked px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-blocked">
                Arc RPC Unavailable
              </div>
              <p className="text-xs text-muted">{loadError}</p>
            </div>
            <button
              type="button"
              onClick={fetchState}
              className="px-4 py-2 rounded-full bg-blocked text-white text-xs font-semibold shrink-0"
            >
              Retry Sync
            </button>
          </div>
        )}

        {actionNotice && (
          <div
            className={`rounded-3xl krest-surface px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${
              actionNotice.kind === "settled"
                ? "border-settled"
                : "border-blocked"
            }`}
          >
            <div className="flex items-center gap-3">
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                  actionNotice.kind === "settled" ? "bg-settled" : "bg-blocked"
                }`}
              />
              <span className="text-sm font-medium text-ink">
                {actionNotice.text}
              </span>
            </div>
            {actionNotice.explorerUrl && (
              <a
                href={actionNotice.explorerUrl}
                target="_blank"
                rel="noreferrer"
                className="text-xs font-semibold text-accent hover:underline shrink-0"
              >
                Inspect on ArcScan ↗
              </a>
            )}
          </div>
        )}

        {/* TOP HEADER & BENTO TELEMETRY */}
        <section className="space-y-6">
          <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4">
            <div className="space-y-2 max-w-2xl">
              <span className="text-xs font-semibold uppercase tracking-wider text-accent">
                1-Click Live Judge Sandbox · No Wallet Needed
              </span>
              <h1
                className="font-semibold krest-display leading-[1.06] text-ink"
                style={{ fontSize: "var(--krest-text-h1)" }}
              >
                Test the Krest x402 Firewall live on Arc.
              </h1>
              <p className="text-sm sm:text-base text-muted">
                Fire real HTTP 402 checkouts and adversarial attacks against a
                live pre-funded Arc treasury. Every settlement and rejection is
                enforced on-chain.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="inline-flex p-1 rounded-full bg-secondary">
                {(["USDC", "EURC"] as const).map((cur) => (
                  <button
                    key={cur}
                    type="button"
                    onClick={() => setActiveCurrency(cur)}
                    className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-all ${
                      activeCurrency === cur
                        ? "bg-card text-ink shadow-sm"
                        : "text-muted hover:text-ink"
                    }`}
                  >
                    {cur} Rail
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={handlePasskeyChallenge}
                className="px-4 py-2 rounded-full krest-surface text-xs font-semibold text-ink hover:border-accent transition-colors"
              >
                {passkeyVerified ? "✓ Passkey Verified" : "Verify Owner Passkey"}
              </button>
            </div>
          </div>

          {/* 4 Compact Apple Bento KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-[24px] krest-surface p-5 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-muted">
                <span>Locked Principal</span>
                <span className="px-2 py-0.5 rounded-full bg-secondary text-ink text-[10px] font-semibold">
                  {activeBalances?.strategyAddress
                    ? activeCurrency === "USDC"
                      ? "Circle Earn · Morpho V2"
                      : "ERC-4626 Pool"
                    : "Protected"}
                </span>
              </div>
              <div className="text-2xl font-semibold krest-numeric text-ink">
                {loading
                  ? "…"
                  : `${fmt6(activeBalances?.principal_locked)} ${activeCurrency}`}
              </div>
              <div className="text-[11px] text-muted krest-numeric">
                {activeBalances?.strategyAddress
                  ? `Accrued yield: +${fmt6(activeBalances.accrued_yield)} ${activeCurrency}`
                  : `Also ${fmt6(secondaryBalances?.principal_locked)} ${secondaryCurrency}`}
              </div>
            </div>

            <div className="rounded-[24px] krest-surface p-5 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-muted">
                <span>Spendable Yield</span>
                <span className="px-2 py-0.5 rounded-full bg-accent text-white text-[10px] font-semibold">
                  Agent Pool
                </span>
              </div>
              <div className="text-2xl font-semibold krest-numeric text-ink">
                {loading
                  ? "…"
                  : `${fmt6(activeBalances?.spendable_yield)} ${activeCurrency}`}
              </div>
              <div className="text-[11px] text-muted krest-numeric">
                Also {fmt6(secondaryBalances?.spendable_yield)} {secondaryCurrency}
              </div>
            </div>

            <div className="rounded-[24px] krest-surface p-5 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-muted">
                <span>{activeCurrency} / USD</span>
                <span className="px-2 py-0.5 rounded-full bg-settled text-white text-[10px] font-semibold">
                  {activeOracleAsset?.guarded
                    ? `${activeOracleAsset.guarded.sources_used}/${minSourcesRequired} OK`
                    : "GUARD"}
                </span>
              </div>
              <div className="text-2xl font-semibold krest-numeric text-ink">
                {loading
                  ? "…"
                  : activeOracleAsset?.guarded
                  ? `$${activeOracleAsset.guarded.formattedUsd}`
                  : "—"}
              </div>
              <div className="text-[11px] text-muted krest-numeric">
                {activeOracleAsset?.guarded
                  ? `${activeOracleAsset.guarded.spread_bps} bps spread`
                  : "Awaiting quorum"}
              </div>
            </div>

            <div className="rounded-[24px] krest-surface p-5 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-muted">
                <span>Settled Receipts</span>
                <span className="px-2 py-0.5 rounded-full bg-secondary text-ink text-[10px] font-semibold">
                  x402 · MPP
                </span>
              </div>
              <div className="text-2xl font-semibold krest-numeric text-ink">
                {loading ? "…" : String(state?.explorer.receiptCount ?? 0)}
              </div>
              <div className="text-[11px] text-muted krest-numeric">
                {fmt6(state?.explorer.usdcVolumeUnits)} USDC ·{" "}
                {fmt6(state?.explorer.eurcVolumeUnits)} EURC
              </div>
            </div>
          </div>
        </section>

        {/* SPLIT-PANE INTERACTIVE X402 PLAYGROUND */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          {/* Left: Scenario Triggers */}
          <div className="lg:col-span-5 rounded-[28px] krest-surface p-6 space-y-3.5">
            <div className="flex items-center justify-between pb-1">
              <h2 className="text-base font-semibold krest-display text-ink">
                Live Arc Scenarios ({activeCurrency})
              </h2>
              <span className="text-[11px] font-mono text-muted">5 Tests</span>
            </div>

            <button
              type="button"
              disabled={Boolean(benchBusy)}
              onClick={() => runBenchScenario("allowed_x402")}
              className="w-full text-left rounded-2xl p-4 bg-accent text-white hover:bg-accent-hover transition-colors disabled:opacity-50 space-y-1"
            >
              <div className="flex items-center justify-between text-sm font-semibold">
                <span>
                  01 · Allowed x402 Checkout (
                  {activeCurrency === "USDC" ? "0.25 USDC" : "0.20 EURC"})
                </span>
                <span className="text-xs">
                  {benchBusy === "allowed_x402" ? "Settling…" : "Run →"}
                </span>
              </div>
              <p className="text-xs text-white/85">
                HTTP 402 → 2-Oracle Check → Arc Settlement → HTTP 200 Market Brief
              </p>
            </button>

            <button
              type="button"
              disabled={Boolean(benchBusy)}
              onClick={() => runBenchScenario("allowed_sbtc_to_usdc")}
              className="w-full text-left rounded-2xl p-4 bg-ink text-canvas hover:opacity-95 transition-opacity disabled:opacity-50 space-y-1"
            >
              <div className="flex items-center justify-between text-sm font-semibold">
                <span>02 · API Priced in sBTC (0.00001) → Auto-Pay USDC</span>
                <span className="text-xs text-accent">
                  {benchBusy === "allowed_sbtc_to_usdc" ? "Settling…" : "Run →"}
                </span>
              </div>
              <p className="text-xs opacity-80">
                Quotes 0.00001 sBTC via 2/2 BTC/USD OracleGuard &amp; settles live
                from USDC spendable yield.
              </p>
            </button>

            <button
              type="button"
              disabled={Boolean(benchBusy)}
              onClick={() => runBenchScenario("attack_overspend")}
              className="w-full text-left rounded-2xl p-4 bg-canvas border border-border hover:border-blocked transition-colors disabled:opacity-50 space-y-1"
            >
              <div className="flex items-center justify-between text-sm font-semibold text-ink">
                <span>03 · Overspend Attack (2.50 {activeCurrency})</span>
                <span className="text-[11px] font-mono text-blocked">
                  {benchBusy === "attack_overspend" ? "Testing…" : "Expect #10"}
                </span>
              </div>
              <p className="text-xs text-muted">
                Exceeds agent&apos;s 1.00 {activeCurrency} per-tx cap on-chain.
              </p>
            </button>

            <button
              type="button"
              disabled={Boolean(benchBusy)}
              onClick={() => runBenchScenario("attack_rogue_merchant")}
              className="w-full text-left rounded-2xl p-4 bg-canvas border border-border hover:border-blocked transition-colors disabled:opacity-50 space-y-1"
            >
              <div className="flex items-center justify-between text-sm font-semibold text-ink">
                <span>04 · Rogue Merchant Hijack</span>
                <span className="text-[11px] font-mono text-blocked">
                  {benchBusy === "attack_rogue_merchant"
                    ? "Testing…"
                    : "Expect #9"}
                </span>
              </div>
              <p className="text-xs text-muted">
                Prompt-injected agent tries paying an unapproved 0x address.
              </p>
            </button>

            <button
              type="button"
              disabled={Boolean(benchBusy)}
              onClick={() => runBenchScenario("attack_oracle_fail")}
              className="w-full text-left rounded-2xl p-4 bg-canvas border border-border hover:border-blocked transition-colors disabled:opacity-50 space-y-1"
            >
              <div className="flex items-center justify-between text-sm font-semibold text-ink">
                <span>05 · Oracle Quorum Failure (XAU)</span>
                <span className="text-[11px] font-mono text-blocked">
                  {benchBusy === "attack_oracle_fail"
                    ? "Testing…"
                    : "Expect #13"}
                </span>
              </div>
              <p className="text-xs text-muted">
                XAU has only 1 configured feed; OracleGuard aborts below{" "}
                <code className="font-mono">minSources = {minSourcesRequired}</code>.
              </p>
            </button>
          </div>

          {/* Right: macOS-style Live Wire Inspector */}
          <div className="lg:col-span-7 rounded-[28px] krest-surface-elevated overflow-hidden flex flex-col">
            <div className="px-5 py-3.5 bg-secondary/70 border-b border-border flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-border" />
                <span className="w-2.5 h-2.5 rounded-full bg-border" />
                <span className="w-2.5 h-2.5 rounded-full bg-border" />
                <span className="ml-2 text-xs font-mono text-muted">
                  krest-wire-inspector · arc-{state?.network ?? "testnet"}
                </span>
              </div>
              {benchTrace && (
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold text-white ${
                    benchTrace.allowed ? "bg-settled" : "bg-blocked"
                  }`}
                >
                  {benchTrace.allowed
                    ? "HTTP 200 SETTLED"
                    : benchTrace.blockedOnChain
                    ? "BLOCKED ON-CHAIN"
                    : "ERROR"}
                </span>
              )}
            </div>

            <div className="p-6 flex-1 flex flex-col justify-center">
              {!benchTrace ? (
                <div className="py-12 text-center space-y-2">
                  <div className="text-sm font-semibold text-ink">
                    Ready to trace live Arc transactions
                  </div>
                  <p className="text-xs text-muted max-w-md mx-auto">
                    Click any scenario on the left to execute a real Solidity
                    simulation or settlement transaction on Arc.
                  </p>
                </div>
              ) : benchTrace.error ? (
                <pre className="p-4 rounded-2xl bg-canvas border border-blocked text-xs font-mono text-blocked overflow-x-auto">
                  {benchTrace.error}
                </pre>
              ) : benchTrace.blockedOnChain && benchTrace.parsed ? (
                <div className="space-y-3">
                  <div className="rounded-2xl bg-canvas border border-blocked p-5 space-y-1.5">
                    <div className="text-[11px] font-mono uppercase text-blocked">
                      AgentVault Solidity Revert · Code #
                      {benchTrace.parsed.code ?? "?"}
                    </div>
                    <div className="text-lg font-semibold krest-display text-ink">
                      {benchTrace.parsed.errorName}
                    </div>
                    <p className="text-sm text-muted">
                      {benchTrace.parsed.message}
                    </p>
                  </div>
                  {benchTrace.parsed.raw && (
                    <div className="rounded-2xl bg-canvas border border-border p-3.5 text-xs font-mono text-muted overflow-x-auto">
                      {benchTrace.parsed.raw}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="grid grid-cols-3 gap-3 text-xs">
                    <div className="rounded-2xl bg-canvas border border-border p-3.5">
                      <div className="text-muted">1 · Challenge</div>
                      <div className="font-semibold text-ink mt-0.5">
                        HTTP {benchTrace.result?.initialStatus}
                      </div>
                    </div>
                    <div className="rounded-2xl bg-canvas border border-border p-3.5">
                      <div className="text-muted">2 · Arc Tx</div>
                      <div className="font-semibold text-settled mt-0.5">
                        Receipt #{benchTrace.result?.payment?.receipt.payment_id}
                      </div>
                    </div>
                    <div className="rounded-2xl bg-canvas border border-border p-3.5">
                      <div className="text-muted">3 · Unlocked</div>
                      <div className="font-semibold text-ink mt-0.5">
                        HTTP {benchTrace.result?.finalStatus} OK
                      </div>
                    </div>
                  </div>

                  {benchTrace.result?.payment && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-canvas border border-border px-4 py-3 text-xs">
                      <span className="font-mono text-muted">
                        Tx: {shortAddr(benchTrace.result.payment.txHash)}
                      </span>
                      <a
                        href={benchTrace.result.payment.explorerUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="font-semibold text-accent hover:underline"
                      >
                        Verify on ArcScan ↗
                      </a>
                    </div>
                  )}

                  <pre className="p-4 rounded-2xl bg-canvas border border-border text-xs font-mono text-ink overflow-x-auto max-h-60">
                    {JSON.stringify(benchTrace.result?.body, null, 2)}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* DEMO VAULT GOVERNANCE & POLICY SHEET */}
        <ScrollReveal>
          <section className="rounded-[28px] krest-surface p-6 sm:p-8 space-y-6">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
              <div>
                <h2 className="text-xl font-semibold krest-display text-ink">
                  Demo Treasury Controls &amp; Policy Firewall
                </h2>
                <p className="text-xs text-muted mt-0.5">
                  Capital separation ({principalPct}% Locked Principal · {yieldPct}%
                  Spendable Yield) + instant agent kill-switch.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={Boolean(actionBusy)}
                  onClick={() =>
                    runVaultAction(`Add +1.0 ${activeCurrency} Yield`, {
                      action: "harvest_yield",
                      currency: activeCurrency,
                      amountUnits: "1000000",
                    })
                  }
                  className="px-4 py-2 rounded-full bg-secondary text-xs font-semibold text-ink hover:bg-border disabled:opacity-50"
                >
                  {actionBusy?.startsWith("Add")
                    ? "Signing…"
                    : `+1.0 ${activeCurrency} Yield`}
                </button>
                <button
                  type="button"
                  disabled={Boolean(actionBusy) || !state}
                  onClick={() =>
                    runVaultAction(
                      state?.vault.config.paused ? "Unpause Vault" : "Pause Vault",
                      {
                        action: state?.vault.config.paused
                          ? "unpause_vault"
                          : "pause_vault",
                      }
                    )
                  }
                  className={`px-4 py-2 rounded-full text-xs font-semibold text-white disabled:opacity-50 ${
                    state?.vault.config.paused ? "bg-settled" : "bg-blocked"
                  }`}
                >
                  {state?.vault.config.paused ? "Unpause Vault" : "Pause Vault"}
                </button>
              </div>
            </div>

            {/* Clean Allocation Bar */}
            <div className="w-full h-3 rounded-full bg-secondary overflow-hidden flex">
              <div
                className="h-full bg-ink transition-all duration-300"
                style={{ width: `${principalPct}%` }}
              />
              <div
                className="h-full bg-accent transition-all duration-300"
                style={{ width: `${yieldPct}%` }}
              />
            </div>

            {primaryAgent && (
              <div className="rounded-2xl bg-canvas border border-border p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-ink">
                        {primaryAgent.label}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold text-white ${
                          primaryAgent.frozen ? "bg-blocked" : "bg-settled"
                        }`}
                      >
                        {primaryAgent.frozen ? "FROZEN" : "ACTIVE"}
                      </span>
                    </div>
                    <div className="text-xs font-mono text-muted mt-0.5">
                      {primaryAgent.agent}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingPolicy((v) => !v)}
                      className="px-4 py-1.5 rounded-full bg-card border border-border text-xs font-semibold text-ink"
                    >
                      {editingPolicy ? "Close Editor" : "Edit Limits"}
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(actionBusy)}
                      onClick={() =>
                        runVaultAction(
                          primaryAgent.frozen ? "Unfreeze Agent" : "Freeze Agent",
                          {
                            action: primaryAgent.frozen
                              ? "unfreeze_agent"
                              : "freeze_agent",
                            agentAddress: primaryAgent.agent,
                          }
                        )
                      }
                      className={`px-4 py-1.5 rounded-full text-xs font-semibold text-white ${
                        primaryAgent.frozen ? "bg-settled" : "bg-blocked"
                      }`}
                    >
                      {primaryAgent.frozen ? "Unfreeze Key" : "1-Click Kill Switch"}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <div className="rounded-xl bg-card border border-border p-3">
                    <div className="text-muted">Per-Tx Limit</div>
                    <div className="text-base font-semibold krest-numeric text-ink mt-0.5">
                      {fmt6(primaryAgent.max_per_tx)} {activeCurrency}
                    </div>
                  </div>
                  <div className="rounded-xl bg-card border border-border p-3">
                    <div className="text-muted">24h Usage</div>
                    <div className="text-base font-semibold krest-numeric text-ink mt-0.5">
                      {fmt6(primaryAgent.spent_in_window)} /{" "}
                      {fmt6(primaryAgent.daily_limit)}
                    </div>
                  </div>
                  <div className="rounded-xl bg-card border border-border p-3">
                    <div className="text-muted">Oracle USD Cap</div>
                    <div className="text-base font-semibold krest-numeric text-ink mt-0.5">
                      {fmt6Usd(primaryAgent.max_usd_per_tx_6dec)}
                    </div>
                  </div>
                  <div className="rounded-xl bg-card border border-border p-3">
                    <div className="text-muted">Allowed Rails</div>
                    <div className="text-sm font-mono font-semibold text-ink mt-1">
                      {primaryAgent.allowed_tokens.length} (USDC + EURC)
                    </div>
                  </div>
                </div>

                {editingPolicy && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const to6 = (v: string) => String(Math.round(Number(v) * 1e6));
                      runVaultAction("Update Agent Policy", {
                        action: "update_policy",
                        agentAddress: primaryAgent.agent,
                        maxPerTxUnits: to6(maxPerTxTokens),
                        dailyLimitUnits: to6(dailyLimitTokens),
                        maxUsdPerTx6Dec: to6(maxUsdPerTx),
                      });
                    }}
                    className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-2 items-end"
                  >
                    <label className="space-y-1 text-xs text-muted">
                      <span>Max Per Tx</span>
                      <input
                        type="number"
                        step="0.1"
                        min="0.1"
                        value={maxPerTxTokens}
                        onChange={(e) => setMaxPerTxTokens(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl bg-card border border-border text-sm text-ink krest-numeric"
                      />
                    </label>
                    <label className="space-y-1 text-xs text-muted">
                      <span>24h Daily Limit</span>
                      <input
                        type="number"
                        step="0.1"
                        min="0.1"
                        value={dailyLimitTokens}
                        onChange={(e) => setDailyLimitTokens(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl bg-card border border-border text-sm text-ink krest-numeric"
                      />
                    </label>
                    <label className="space-y-1 text-xs text-muted">
                      <span>Oracle USD Cap</span>
                      <input
                        type="number"
                        step="0.5"
                        min="0.5"
                        value={maxUsdPerTx}
                        onChange={(e) => setMaxUsdPerTx(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl bg-card border border-border text-sm text-ink krest-numeric"
                      />
                    </label>
                    <MagneticButton
                      type="submit"
                      size="sm"
                      disabled={Boolean(actionBusy)}
                      className="!rounded-full"
                    >
                      Save On-Chain
                    </MagneticButton>
                  </form>
                )}
              </div>
            )}
          </section>
        </ScrollReveal>

        {/* ORACLE CONSENSUS & RECEIPTS LEDGER */}
        <ScrollReveal>
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Oracle Cards */}
            <div className="lg:col-span-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-lg font-semibold krest-display text-ink">
                    OracleGuard Consensus
                  </h2>
                  <p className="text-[11px] text-muted">
                    Coinbase + Kraken/CoinGecko (AggregatorV3)
                  </p>
                </div>
                <button
                  type="button"
                  disabled={oracleSyncing}
                  onClick={syncOracles}
                  className="px-3 py-1.5 rounded-full bg-secondary text-[11px] font-semibold text-ink hover:bg-border disabled:opacity-50"
                >
                  {oracleSyncing ? "Syncing…" : "Sync Live ↻"}
                </button>
              </div>
              {(state?.oracle.assets ?? []).map((asset) => (
                <div
                  key={asset.symbol}
                  className="rounded-[22px] krest-surface p-4 flex items-center justify-between gap-3"
                >
                  <div>
                    <div className="text-xs font-medium text-muted">
                      {asset.symbol} / USD
                    </div>
                    <div className="text-lg font-semibold krest-numeric text-ink">
                      {asset.guarded ? `$${asset.guarded.formattedUsd}` : "—"}
                    </div>
                    <div className="text-[11px] font-mono text-muted">
                      {asset.guarded && state
                        ? `${asset.guarded.spread_bps} bps · ${relativeAge(
                            asset.guarded.timestamp,
                            state.fetchedAtUnix
                          )}`
                        : "—"}
                    </div>
                  </div>
                  <span className="px-2.5 py-1 rounded-full bg-settled text-white text-[11px] font-semibold">
                    {asset.guarded
                      ? `${asset.guarded.sources_used}/${minSourcesRequired} OK`
                      : "—"}
                  </span>
                </div>
              ))}
            </div>

            {/* Public Arc x402 Receipts Table */}
            <div className="lg:col-span-8 rounded-[28px] krest-surface p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold krest-display text-ink">
                    Public Arc x402 Receipts
                  </h2>
                  <p className="text-xs text-muted">
                    Indexed directly from AgentVault storage.
                  </p>
                </div>
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter by ID, ref, or 0x…"
                  className="w-full sm:w-56 px-4 py-2 rounded-full bg-canvas border border-border text-xs text-ink placeholder:text-muted focus:outline-none focus:border-accent"
                />
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
                      <th className="py-2.5 px-3">ID</th>
                      <th className="py-2.5 px-3">Ref</th>
                      <th className="py-2.5 px-3">Amount</th>
                      <th className="py-2.5 px-3">Oracle</th>
                      <th className="py-2.5 px-3">Merchant</th>
                      <th className="py-2.5 px-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {filteredReceipts.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="py-8 text-center text-xs text-muted"
                        >
                          {loading
                            ? "Syncing live Arc receipts…"
                            : "No receipts recorded yet."}
                        </td>
                      </tr>
                    ) : (
                      filteredReceipts.map((r) => (
                        <tr
                          key={r.payment_id}
                          className="hover:bg-secondary/50 transition-colors"
                        >
                          <td className="py-3 px-3 font-mono font-semibold text-ink">
                            #{r.payment_id}
                          </td>
                          <td className="py-3 px-3 font-mono text-ink">
                            {r.payment_ref}
                          </td>
                          <td className="py-3 px-3 krest-numeric font-semibold text-ink">
                            {fmt6(r.amount)} {r.assetSymbol}
                          </td>
                          <td className="py-3 px-3 krest-numeric text-muted">
                            {fmt8Usd(r.oracle_price_8dec)}
                          </td>
                          <td className="py-3 px-3 font-mono text-xs text-muted">
                            {shortAddr(r.merchant)}
                          </td>
                          <td className="py-3 px-3">
                            <span className="px-2.5 py-0.5 rounded-full bg-settled text-white text-[10px] font-semibold">
                              SETTLED
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </ScrollReveal>
      </main>
    </div>
  );
}
