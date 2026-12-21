"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { isAddress, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  CCTP_SOURCE_CHAINS,
  KrestContractError,
  KrestVaultClient,
  fetchCctpV2Attestation,
  formatTokenUnits,
  generateGuardianKeypair,
  parseArcContractError,
  signGuardianDisable,
  signGuardianWithdrawal,
  type CctpSourceChain,
  type KrestConfig,
  type TxWriteResult,
} from "krest-agent-pay";
import { Navbar } from "@/components/Navbar";
import { MagneticButton } from "@/components/interactions/MagneticButton";
import { ScrollReveal } from "@/components/interactions/ScrollReveal";
import {
  burnUsdcViaCctpV2,
  clearLocalTestnetWallet,
  connectInjectedWallet,
  createOrLoadLocalTestnetWallet,
  fetchWalletBalances,
  relayCctpDepositOnArc,
  type ConnectedWallet,
  type WalletBalances,
} from "@/lib/wallet";

type Currency = "USDC" | "EURC";
type SidebarSection = "overview" | "agents" | "guardian" | "receipts" | "oracles";
type SnippetTab = "mcp" | "sdk" | "cli";

interface AgentView {
  agent: Address;
  owner: Address;
  label: string;
  max_per_tx: string;
  daily_limit: string;
  spent_in_window: string;
  allowed_merchants: Address[];
  allowed_tokens: Address[];
  max_usd_per_tx_6dec: string;
  frozen: boolean;
  total_spent: string;
  tx_count: number;
}

interface ReceiptView {
  payment_id: number;
  agent: Address;
  merchant: Address;
  assetSymbol: Currency;
  amount: string;
  payment_ref: string;
  oracle_price_8dec: string;
  timestamp?: number;
}

interface CurrencyBalances {
  tokenAddress: Address;
  strategyAddress?: Address | null;
  strategyExplorerUrl?: string | null;
  principal_locked: string;
  spendable_yield: string;
  accrued_yield?: string;
  deployed_in_strategy?: string;
  total_balance?: string;
}

interface StateView {
  network: string;
  chainId: number;
  owner: Address;
  contracts: {
    oracleGuardAddress: Address;
    agentVaultAddress: Address;
    usdcYieldStrategyAddress: Address;
    eurcYieldStrategyAddress?: Address | null;
    cctpReceiverAddress?: Address | null;
    oracleGuardExplorerUrl: string;
    agentVaultExplorerUrl: string;
    yieldStrategyExplorerUrl: string;
    cctpReceiverExplorerUrl?: string | null;
  };
  accounts: { demoMerchantAddress: Address };
  oracle: {
    config: {
      max_staleness_secs: number;
      max_deviation_bps: number;
      min_sources: number;
    };
    assets: Array<{
      symbol: string;
      feedsCount: number;
      guarded: {
        sources_used: number;
        spread_bps: number;
        formattedUsd: string;
        timestamp?: number;
      } | null;
      secondaryFeed?: {
        description: string;
        formattedUsd: string;
      } | null;
    }>;
  };
  vault: {
    config: {
      paused: boolean;
      guardianGuardEnabled: boolean;
      guardianAddress: Address;
      guardianNonce: number;
    };
    balancesByCurrency: { USDC: CurrencyBalances; EURC: CurrencyBalances };
    agents: AgentView[];
  };
  explorer: {
    receiptCount: number;
    usdcVolumeUnits?: string;
    eurcVolumeUnits?: string;
    receipts: ReceiptView[];
  };
  fetchedAtUnix?: number;
}

interface Notice {
  kind: "settled" | "blocked";
  text: string;
  url?: string;
}

function fmt6(units: string | bigint | undefined): string {
  return formatTokenUnits(units ?? "0", 6, 4);
}

function fmt8Usd(price8: string): string {
  const v = BigInt(price8 || "0");
  if (v === 0n) return "—";
  const whole = v / 100_000_000n;
  const frac = ((v % 100_000_000n) / 10_000n).toString().padStart(4, "0");
  return `$${whole}.${frac}`;
}

function to6DecUnits(input: string): bigint {
  const n = Number(input);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error("Enter an amount greater than zero.");
  }
  return BigInt(Math.round(n * 1e6));
}

function short(addr: string): string {
  return addr && addr.length > 14
    ? `${addr.slice(0, 6)}…${addr.slice(-4)}`
    : addr;
}

function errorText(err: unknown): string {
  if (err instanceof KrestContractError) return err.parsed.message;
  return parseArcContractError(err, "vault").message;
}

function normalizeHexKey(raw: string): Hex {
  const clean = raw.trim();
  const prefixed = clean.startsWith("0x") ? clean : `0x${clean}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(prefixed)) {
    throw new Error("Guardian private key must be a valid 64-character hex string.");
  }
  return prefixed as Hex;
}

function downloadFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const FIELD_CLASS =
  "w-full px-4 py-2.5 rounded-2xl bg-canvas border border-border text-sm text-ink krest-numeric placeholder:text-muted focus:outline-none focus:border-accent transition-colors";

export function TreasuryApp() {
  const [config, setConfig] = useState<KrestConfig | null>(null);
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [state, setState] = useState<StateView | null>(null);
  const [walletBal, setWalletBal] = useState<WalletBalances | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [currency, setCurrency] = useState<Currency>("USDC");
  const [section, setSection] = useState<SidebarSection>("overview");
  const [snippetTab, setSnippetTab] = useState<SnippetTab>("mcp");

  // Deposit / Withdraw sheet state
  const [transferTab, setTransferTab] = useState<"deposit" | "withdraw">("deposit");
  const [depositRail, setDepositRail] = useState<"arc" | "cctp">("arc");
  const [depositAmount, setDepositAmount] = useState("10");
  const [depositMode, setDepositMode] = useState<"principal" | "yield">("principal");
  const [withdrawAmount, setWithdrawAmount] = useState("1");
  const [withdrawFrom, setWithdrawFrom] = useState<"yield" | "principal">("yield");

  // Cross-chain CCTP V2 state
  const [cctpSourceId, setCctpSourceId] = useState<CctpSourceChain["id"]>("baseSepolia");
  const [cctpAmount, setCctpAmount] = useState("5");
  const [cctpBurnTx, setCctpBurnTx] = useState<{
    txHash: Hex;
    explorerUrl: string;
    sourceDomain: number;
    lockAsPrincipal: boolean;
  } | null>(null);
  const [cctpAttestation, setCctpAttestation] = useState<{
    message: Hex;
    attestation: Hex;
  } | null>(null);
  const [cctpStatusText, setCctpStatusText] = useState<string | null>(null);

  // Agent form state
  const [agentLabel, setAgentLabel] = useState("arc_research_agent");
  const [agentAddress, setAgentAddress] = useState("");
  const [generatedAgentKey, setGeneratedAgentKey] = useState<string | null>(null);
  const [maxPerTx, setMaxPerTx] = useState("1");
  const [dailyLimit, setDailyLimit] = useState("5");
  const [usdCap, setUsdCap] = useState("5");
  const [merchants, setMerchants] = useState("");
  const [allowUsdc, setAllowUsdc] = useState(true);
  const [allowEurc, setAllowEurc] = useState(true);

  // EIP-712 Guardian Principal Guard state
  const [guardianKeyInput, setGuardianKeyInput] = useState("");
  const [generatedGuardian, setGeneratedGuardian] = useState<{
    privateKey: Hex;
    address: Address;
  } | null>(null);

  // Receipts search
  const [receiptSearch, setReceiptSearch] = useState("");

  const client = useMemo(
    () => (config ? new KrestVaultClient(config) : null),
    [config]
  );

  useEffect(() => {
    fetch("/api/config", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (d.error) throw new Error(d.error);
        setConfig(d.config as KrestConfig);
      })
      .catch((e) => setLoadError(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(() => {
    if (
      config &&
      window.sessionStorage.getItem("krest_arc_wallet_provider") === "local"
    ) {
      setWallet(createOrLoadLocalTestnetWallet(config));
    }
  }, [config]);

  const refresh = useCallback(async () => {
    if (!config || !client) return;
    try {
      const url = wallet ? `/api/state?owner=${wallet.address}` : "/api/state";
      const res = await fetch(url, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to read Arc RPC state.");
      setState(data as StateView);
      setLoadError(null);
      if (wallet) {
        setWalletBal(await fetchWalletBalances(client, wallet.address));
      } else {
        setWalletBal(null);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  }, [config, client, wallet]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (state && !merchants) setMerchants(state.accounts.demoMerchantAddress);
  }, [state, merchants]);

  const copyText = (id: string, value: string) => {
    navigator.clipboard.writeText(value);
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((cur) => (cur === id ? null : cur));
    }, 1800);
  };

  const handleConnectInjected = async () => {
    if (!config) return;
    setBusy("connect");
    setNotice(null);
    try {
      const w = await connectInjectedWallet(config);
      window.sessionStorage.setItem("krest_arc_wallet_provider", "injected");
      setWallet(w);
    } catch (err) {
      setNotice({
        kind: "blocked",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(null);
    }
  };

  const handleConnectLocal = () => {
    if (!config) return;
    window.sessionStorage.setItem("krest_arc_wallet_provider", "local");
    setWallet(createOrLoadLocalTestnetWallet(config));
    setNotice(null);
  };

  const handleDisconnect = () => {
    window.sessionStorage.removeItem("krest_arc_wallet_provider");
    if (wallet?.provider === "local") clearLocalTestnetWallet();
    setWallet(null);
    setGeneratedAgentKey(null);
    setGeneratedGuardian(null);
    setGuardianKeyInput("");
  };

  const run = async (label: string, fn: () => Promise<TxWriteResult>) => {
    if (!client || !wallet) return;
    setBusy(label);
    setNotice(null);
    try {
      const res = await fn();
      setNotice({
        kind: "settled",
        text: `${label} confirmed on Arc.`,
        url: res.explorerUrl,
      });
      await refresh();
    } catch (err) {
      setNotice({ kind: "blocked", text: errorText(err) });
    } finally {
      setBusy(null);
    }
  };

  const tokenAddress: Address | null = config
    ? currency === "USDC"
      ? config.usdcAddress
      : config.eurcAddress
    : null;
  const balances = state?.vault.balancesByCurrency[currency] ?? null;
  const secondaryCurrency: Currency = currency === "USDC" ? "EURC" : "USDC";
  const secondaryBalances =
    state?.vault.balancesByCurrency[secondaryCurrency] ?? null;
  const guardianEnabled = state?.vault.config.guardianGuardEnabled ?? false;
  const guardianAddress = state?.vault.config.guardianAddress ?? "";
  const guardianNonce = state?.vault.config.guardianNonce ?? 0;
  const isPaused = state?.vault.config.paused ?? false;

  const principalNum = Number(balances?.principal_locked ?? 0);
  const yieldNum = Number(balances?.spendable_yield ?? 0);
  const accruedNum = Number(balances?.accrued_yield ?? 0);
  const totalSplit = principalNum + yieldNum;
  const principalPct =
    totalSplit > 0 ? Math.round((principalNum / totalSplit) * 100) : 0;
  const yieldPct = totalSplit > 0 ? 100 - principalPct : 0;
  const accruedUnits = BigInt(balances?.accrued_yield ?? "0");

  const doDeposit = () =>
    run(`Deposit ${depositAmount} ${currency}`, () =>
      client!.deposit({
        signer: wallet!.signer,
        tokenAddress: tokenAddress!,
        amount: to6DecUnits(depositAmount),
        lockAsPrincipal: depositMode === "principal",
      })
    );

  const doHarvestLiveYield = () =>
    run(`Harvest ${currency === "USDC" ? "Morpho V2" : "ERC-4626"} ${currency} yield`, () =>
      client!.harvestStrategyYield({
        signer: wallet!.signer,
        tokenAddress: tokenAddress!,
      })
    );

  const selectedCctpChain =
    CCTP_SOURCE_CHAINS.find((c) => c.id === cctpSourceId) ?? CCTP_SOURCE_CHAINS[0];

  const doCctpBurn = async () => {
    if (!wallet || !config) return;
    const receiver =
      state?.contracts.cctpReceiverAddress ?? config.cctpReceiverAddress;
    if (!receiver) {
      setNotice({
        kind: "blocked",
        text: "KrestCctpReceiver is not configured in .env yet. Deploy contracts to Arc Testnet first.",
      });
      return;
    }
    setBusy("cctp-burn");
    setNotice(null);
    setCctpAttestation(null);
    setCctpStatusText(`Burning ${cctpAmount} USDC on ${selectedCctpChain.name} via Circle CCTP V2…`);
    try {
      const res = await burnUsdcViaCctpV2({
        wallet,
        sourceChain: selectedCctpChain,
        amountUnits: to6DecUnits(cctpAmount),
        cctpReceiverAddress: receiver,
      });
      setCctpBurnTx({
        txHash: res.burnTxHash,
        explorerUrl: res.explorerUrl,
        sourceDomain: selectedCctpChain.domain,
        lockAsPrincipal: depositMode === "principal",
      });
      setCctpStatusText(
        "Burn confirmed! Polling Circle Iris V2 Sandbox for attestation…"
      );
      setNotice({
        kind: "settled",
        text: `Burned ${cctpAmount} USDC on ${selectedCctpChain.name} (CCTP V2 → Arc Domain 26).`,
        url: res.explorerUrl,
      });
    } catch (err) {
      setCctpStatusText(null);
      setNotice({ kind: "blocked", text: errorText(err) });
    } finally {
      setBusy(null);
    }
  };

  const doCheckCctpAttestation = async () => {
    if (!cctpBurnTx) return;
    setBusy("cctp-attest");
    setNotice(null);
    try {
      const res = await fetchCctpV2Attestation(
        cctpBurnTx.sourceDomain,
        cctpBurnTx.txHash
      );
      if (res.status === "complete" && res.message && res.attestation) {
        setCctpAttestation({
          message: res.message,
          attestation: res.attestation,
        });
        setCctpStatusText(
          "Circle Iris attestation ready! Click Step 3 to mint & auto-deposit into Morpho V2 on Arc."
        );
      } else {
        setCctpStatusText(
          "Attestation still pending in Circle Iris Sandbox — check again in a few seconds."
        );
      }
    } catch (err) {
      setNotice({ kind: "blocked", text: errorText(err) });
    } finally {
      setBusy(null);
    }
  };

  const doRelayCctpOnArc = async () => {
    if (!wallet || !config || !cctpAttestation || !cctpBurnTx) return;
    const receiver =
      state?.contracts.cctpReceiverAddress ?? config.cctpReceiverAddress;
    if (!receiver) return;
    setBusy("cctp-relay");
    setNotice(null);
    try {
      const res = await relayCctpDepositOnArc({
        config,
        wallet,
        cctpReceiverAddress: receiver,
        message: cctpAttestation.message,
        attestation: cctpAttestation.attestation,
        lockAsPrincipal: cctpBurnTx.lockAsPrincipal,
      });
      setNotice({
        kind: "settled",
        text: cctpBurnTx.lockAsPrincipal
          ? "CCTP V2 minted USDC on Arc & auto-deployed directly into Circle Earn · Morpho V2!"
          : "CCTP V2 minted USDC on Arc into your Spendable Yield pool!",
        url: res.explorerUrl,
      });
      setCctpBurnTx(null);
      setCctpAttestation(null);
      setCctpStatusText(null);
      await refresh();
    } catch (err) {
      setNotice({ kind: "blocked", text: errorText(err) });
    } finally {
      setBusy(null);
    }
  };

  const doWithdraw = () => {
    const amount = to6DecUnits(withdrawAmount);
    if (withdrawFrom === "yield" || !guardianEnabled) {
      return run(`Withdraw ${withdrawAmount} ${currency}`, () =>
        client!.withdrawOwner({
          signer: wallet!.signer,
          tokenAddress: tokenAddress!,
          to: wallet!.address,
          amount,
          fromPrincipal: withdrawFrom === "principal",
        })
      );
    }
    return run(`Guardian-signed withdraw ${withdrawAmount} ${currency}`, async () => {
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
      const sig = await signGuardianWithdrawal({
        guardianPrivateKey: normalizeHexKey(guardianKeyInput),
        chainId: config!.chainId,
        vaultAddress: config!.agentVaultAddress,
        owner: wallet!.address,
        token: tokenAddress!,
        to: wallet!.address,
        amount,
        nonce: guardianNonce,
        deadline,
      });
      return client!.withdrawPrincipalGuarded({
        signer: wallet!.signer,
        tokenAddress: tokenAddress!,
        to: wallet!.address,
        amount,
        deadline,
        guardianSignature: sig,
      });
    });
  };

  const handleGenerateAgent = () => {
    const key = generatePrivateKey();
    const account = privateKeyToAccount(key);
    setAgentAddress(account.address);
    setGeneratedAgentKey(key);
  };

  const doRegisterAgent = () =>
    run(`Register agent ${agentLabel}`, async () => {
      if (!isAddress(agentAddress.trim())) {
        throw new Error("Agent address must be a valid EVM 0x... address.");
      }
      const merchantList = merchants
        .split(/[\s,]+/)
        .map((m) => m.trim())
        .filter(Boolean);
      if (merchantList.length === 0 || !merchantList.every((m) => isAddress(m))) {
        throw new Error("Enter at least one valid EVM merchant address (0x...).");
      }
      const tokens: Address[] = [];
      if (allowUsdc) tokens.push(config!.usdcAddress);
      if (allowEurc) tokens.push(config!.eurcAddress);
      if (tokens.length === 0) throw new Error("Allow at least one token rail.");
      const label =
        agentLabel.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 32) || "agent";
      return client!.registerAgent({
        signer: wallet!.signer,
        agentAddress: agentAddress.trim() as Address,
        label,
        maxPerTx: to6DecUnits(maxPerTx),
        dailyLimit: to6DecUnits(dailyLimit),
        allowedMerchants: merchantList as Address[],
        allowedTokens: tokens,
        requireOracleGuard: true,
        maxUsdPerTx6Dec: to6DecUnits(usdCap),
      });
    });

  const doEnableGuardian = () =>
    run("Enable EIP-712 Guardian Guard", async () => {
      const kp = generateGuardianKeypair();
      setGeneratedGuardian(kp);
      setGuardianKeyInput(kp.privateKey);
      return client!.enableGuardianGuard({
        signer: wallet!.signer,
        guardianAddress: kp.address,
      });
    });

  const doDisableGuardian = () =>
    run("Disable EIP-712 Guardian Guard", async () => {
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
      const sig = await signGuardianDisable({
        guardianPrivateKey: normalizeHexKey(guardianKeyInput),
        chainId: config!.chainId,
        vaultAddress: config!.agentVaultAddress,
        owner: wallet!.address,
        nonce: guardianNonce,
        deadline,
      });
      return client!.disableGuardianGuard({
        signer: wallet!.signer,
        deadline,
        guardianSignature: sig,
      });
    });

  const filteredReceipts = useMemo(() => {
    const list = state?.explorer.receipts ?? [];
    const q = receiptSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (r) =>
        String(r.payment_id).includes(q) ||
        r.payment_ref.toLowerCase().includes(q) ||
        r.assetSymbol.toLowerCase().includes(q) ||
        r.agent.toLowerCase().includes(q) ||
        r.merchant.toLowerCase().includes(q)
    );
  }, [state, receiptSearch]);

  const integrationMcp = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            krest: {
              command: "npm",
              args: ["--prefix", "/path/to/ARC-FEST", "run", "--silent", "mcp"],
              env: {
                NEXT_PUBLIC_ARC_NETWORK: config?.network ?? "testnet",
                NEXT_PUBLIC_ARC_CHAIN_ID: String(config?.chainId ?? 5042002),
                NEXT_PUBLIC_ARC_RPC_URL: config?.rpcUrl ?? "",
                NEXT_PUBLIC_ARC_EXPLORER_URL: config?.explorerUrl ?? "",
                NEXT_PUBLIC_ORACLE_GUARD_ADDRESS: config?.oracleGuardAddress ?? "",
                NEXT_PUBLIC_AGENT_VAULT_ADDRESS: config?.agentVaultAddress ?? "",
                NEXT_PUBLIC_YIELD_STRATEGY_ADDRESS: config?.usdcYieldStrategyAddress ?? "",
                NEXT_PUBLIC_USDC_ADDRESS: config?.usdcAddress ?? "",
                NEXT_PUBLIC_EURC_ADDRESS: config?.eurcAddress ?? "",
                NEXT_PUBLIC_DEPLOYER_ADDRESS: wallet?.address ?? "",
                NEXT_PUBLIC_DEMO_AGENT_ADDRESS:
                  agentAddress.trim() || config?.demoAgentAddress || "",
                NEXT_PUBLIC_DEMO_MERCHANT_ADDRESS: config?.demoMerchantAddress ?? "",
                KREST_AGENT_PRIVATE_KEY:
                  generatedAgentKey ?? "<paste-scoped-agent-private-key>",
              },
            },
          },
        },
        null,
        2
      ),
    [config, wallet, agentAddress, generatedAgentKey]
  );

  const integrationSdk = [
    `import { KrestVaultClient, loadKrestConfig, agentFetch } from "krest-agent-pay";`,
    ``,
    `const client = new KrestVaultClient(loadKrestConfig(process.env));`,
    `const res = await agentFetch(`,
    `  "http://localhost:3000/api/paid/market-brief?currency=USDC",`,
    `  {`,
    `    client,`,
    `    agentPrivateKey: process.env.KREST_AGENT_PRIVATE_KEY!,`,
    `  }`,
    `);`,
  ].join("\n");

  const integrationCli = [
    `# Inspect your isolated Arc treasury`,
    `npm run cli -- status ${wallet?.address ?? "<your-0x-address>"}`,
    ``,
    `# Execute a policy-guarded HTTP 402 checkout on Arc`,
    `KREST_AGENT_PRIVATE_KEY="${generatedAgentKey ?? "<your-agent-key>"}" \\`,
    `  npm run cli -- pay "http://localhost:3000/api/paid/market-brief?currency=USDC"`,
  ].join("\n");

  const activeSnippet =
    snippetTab === "mcp"
      ? integrationMcp
      : snippetTab === "sdk"
      ? integrationSdk
      : integrationCli;

  const walletSlot = wallet ? (
    <button
      type="button"
      onClick={handleDisconnect}
      data-interactive="true"
      title="Connected wallet — click to disconnect"
      className="h-8 inline-flex items-center gap-2 px-3 rounded-full text-xs font-mono font-medium bg-secondary text-ink hover:bg-border transition-colors"
    >
      <span className="w-2 h-2 rounded-full bg-settled" />
      <span>{short(wallet.address)}</span>
    </button>
  ) : (
    <button
      type="button"
      onClick={handleConnectInjected}
      disabled={busy === "connect" || !config}
      data-interactive="true"
      className="h-8 inline-flex items-center px-4 rounded-full text-xs font-semibold bg-accent text-white hover:bg-accent-hover transition-colors disabled:opacity-50"
    >
      {busy === "connect" ? "Connecting…" : "Connect"}
    </button>
  );

  const usdcOracle = state?.oracle.assets.find((a) => a.symbol === "USDC");
  const eurcOracle = state?.oracle.assets.find((a) => a.symbol === "EURC");
  const btcOracle = state?.oracle.assets.find((a) => a.symbol === "BTC");

  const sidebarItems: Array<{ id: SidebarSection; label: string; meta?: string }> = [
    { id: "overview", label: "Treasury & Yield", meta: currency },
    {
      id: "agents",
      label: "AI Agents & MCP",
      meta: String(state?.vault.agents.length ?? 0),
    },
    {
      id: "guardian",
      label: "Guardian Lock",
      meta: guardianEnabled ? "ON" : "OFF",
    },
    {
      id: "receipts",
      label: "Payment Receipts",
      meta: String(state?.explorer.receipts.length ?? 0),
    },
    {
      id: "oracles",
      label: "Oracle Consensus",
      meta: `${state?.oracle.config.min_sources ?? 2}/2`,
    },
  ];

  return (
    <div className="min-h-screen bg-canvas text-ink">
      <Navbar
        network={state?.network ?? "testnet"}
        chainId={state?.chainId ?? 5042002}
        activeRoute="home"
        oracleGuardAddress={state?.contracts.oracleGuardAddress}
        agentVaultAddress={state?.contracts.agentVaultAddress}
        yieldStrategyAddress={state?.contracts.usdcYieldStrategyAddress}
        cctpReceiverAddress={state?.contracts.cctpReceiverAddress}
        oracleGuardExplorerUrl={state?.contracts.oracleGuardExplorerUrl}
        agentVaultExplorerUrl={state?.contracts.agentVaultExplorerUrl}
        yieldStrategyExplorerUrl={state?.contracts.yieldStrategyExplorerUrl}
        cctpReceiverExplorerUrl={state?.contracts.cctpReceiverExplorerUrl}
        walletSlot={walletSlot}
      />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-10 space-y-8">
        {/* Compact Status / Error Banners */}
        {loadError && (
          <div className="rounded-3xl krest-surface border-blocked px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-blocked">
                Arc RPC Unavailable
              </div>
              <p className="text-xs text-muted mt-0.5">{loadError}</p>
            </div>
            <button
              type="button"
              onClick={refresh}
              className="px-4 py-2 rounded-full bg-blocked text-white text-xs font-semibold shrink-0"
            >
              Retry
            </button>
          </div>
        )}

        {notice && (
          <div
            className={`rounded-3xl krest-surface px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${
              notice.kind === "settled" ? "border-settled" : "border-blocked"
            }`}
          >
            <div className="flex items-center gap-3 min-w-0">
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                  notice.kind === "settled" ? "bg-settled" : "bg-blocked"
                }`}
              />
              <span className="text-sm font-medium text-ink break-words">
                {notice.text}
              </span>
            </div>
            <div className="flex items-center gap-4 shrink-0">
              {notice.url && (
                <a
                  href={notice.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs font-semibold text-accent hover:underline"
                >
                  Inspect on ArcScan ↗
                </a>
              )}
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="text-xs text-muted hover:text-ink"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* ============================================================== */}
        {/* STATE A: APPLE-KEYNOTE HERO + BENTO ARCHITECTURE OVERVIEW      */}
        {/* ============================================================== */}
        {!wallet ? (
          <div className="space-y-12">
            {/* Editorial Centered Hero */}
            <section className="pt-6 sm:pt-12 pb-2 text-center max-w-4xl mx-auto space-y-6">
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full krest-surface text-xs font-medium text-muted">
                <span className="w-2 h-2 rounded-full bg-accent" />
                <span>Circle Arc L1</span>
                <span className="text-border">·</span>
                <span>Native USDC Gas</span>
                <span className="text-border">·</span>
                <span>Sub-Second Finality</span>
              </div>

              <h1
                className="font-semibold krest-display leading-[1.03] text-ink"
                style={{ fontSize: "var(--krest-text-display)" }}
              >
                Give your AI agent a budget,
                <br />
                not your keys.
              </h1>

              <p className="text-base sm:text-lg text-muted max-w-2xl mx-auto leading-relaxed">
                Deposit USDC or EURC directly on Arc — or bridge from any EVM
                chain via <strong>Circle CCTP V2</strong>. Locked principal
                auto-deploys into <strong>Circle Earn · Morpho V2</strong> to
                earn live yield, while your AI agents spend strictly from yield
                under 2-oracle guardrails.
              </p>

              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                <MagneticButton
                  onClick={handleConnectInjected}
                  disabled={busy === "connect" || !config}
                  className="!rounded-full !px-7 !py-3"
                >
                  {busy === "connect" ? "Connecting…" : "Connect EVM Wallet"}
                </MagneticButton>
                <MagneticButton
                  variant="secondary"
                  onClick={handleConnectLocal}
                  disabled={!config}
                  className="!rounded-full !px-6 !py-3"
                >
                  Launch Local Testnet Wallet
                </MagneticButton>
                <Link
                  href="/demo"
                  className="px-5 py-3 rounded-full text-sm font-semibold text-accent hover:bg-secondary transition-colors"
                >
                  Open 1-Click Sandbox →
                </Link>
              </div>
            </section>

            {/* Apple-Style Bento Grid */}
            <ScrollReveal>
              <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* Bento Card 1 (Wide 7-col): Live Arc Oracle & Treasury Telemetry */}
                <div className="lg:col-span-7 rounded-[28px] krest-surface-elevated p-6 sm:p-8 flex flex-col justify-between gap-6">
                  <div className="flex items-start justify-between gap-4">
                    <div className="space-y-1">
                      <span className="text-xs font-semibold uppercase tracking-wider text-muted">
                        Live On-Chain Consensus
                      </span>
                      <h2 className="text-2xl font-semibold krest-display text-ink">
                        Every agent payment double-checked by 2 oracles.
                      </h2>
                    </div>
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-settled text-white text-xs font-semibold shrink-0">
                      <span className="w-1.5 h-1.5 rounded-full bg-white" />
                      {state?.oracle.config.min_sources ?? 2}/2 LIVE
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                    {[
                      { label: "USDC / USD", asset: usdcOracle },
                      { label: "EURC / USD", asset: eurcOracle },
                      { label: "BTC / USD", asset: btcOracle },
                    ].map(({ label, asset }) => (
                      <div
                        key={label}
                        className="rounded-2xl bg-canvas border border-border p-4 space-y-1.5"
                      >
                        <div className="text-xs font-medium text-muted">{label}</div>
                        <div className="text-xl font-semibold krest-numeric text-ink">
                          {asset?.guarded ? `$${asset.guarded.formattedUsd}` : "—"}
                        </div>
                        <div className="text-[11px] font-mono text-settled">
                          {asset?.guarded
                            ? `${asset.guarded.sources_used} feeds · ${asset.guarded.spread_bps} bps`
                            : "Awaiting RPC"}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-border text-xs text-muted">
                    <span>
                      Max spread:{" "}
                      <strong className="text-ink font-mono">
                        {state?.oracle.config.max_deviation_bps ?? 250} bps
                      </strong>{" "}
                      · Max age:{" "}
                      <strong className="text-ink font-mono">
                        {state?.oracle.config.max_staleness_secs ?? 86400}s
                      </strong>
                    </span>
                    <span className="font-mono">
                      Receipts settled:{" "}
                      <strong className="text-ink">
                        {state?.explorer.receiptCount ?? 0}
                      </strong>
                    </span>
                  </div>
                </div>

                {/* Bento Card 2 (5-col): 3-Layer Security Stack */}
                <div className="lg:col-span-5 rounded-[28px] krest-surface p-6 sm:p-8 flex flex-col justify-between gap-5">
                  <div className="space-y-1">
                    <span className="text-xs font-semibold uppercase tracking-wider text-muted">
                      Defense in Depth
                    </span>
                    <h2 className="text-2xl font-semibold krest-display text-ink">
                      Three hard on-chain boundaries.
                    </h2>
                  </div>

                  <div className="space-y-3">
                    <div className="rounded-2xl bg-canvas border border-border p-4 flex items-start gap-3.5">
                      <span className="w-7 h-7 rounded-full bg-ink text-canvas text-xs font-mono font-semibold flex items-center justify-center shrink-0">
                        1
                      </span>
                      <div className="space-y-0.5">
                        <div className="text-sm font-semibold text-ink">
                          Circle Earn · Morpho V2 Auto-Yield
                        </div>
                        <p className="text-xs text-muted leading-relaxed">
                          Direct or CCTP V2 bridged USDC principal auto-deploys
                          into Morpho Vault V2. Agents can only spend yield.
                        </p>
                      </div>
                    </div>

                    <div className="rounded-2xl bg-canvas border border-border p-4 flex items-start gap-3.5">
                      <span className="w-7 h-7 rounded-full bg-accent text-white text-xs font-mono font-semibold flex items-center justify-center shrink-0">
                        2
                      </span>
                      <div className="space-y-0.5">
                        <div className="text-sm font-semibold text-ink">
                          Scoped x402 / MPP Agent Firewall
                        </div>
                        <p className="text-xs text-muted leading-relaxed">
                          Per-tx limits, rolling 24h caps, USD ceilings, merchant
                          allowlists, and 1-click kill switch.
                        </p>
                      </div>
                    </div>

                    <div className="rounded-2xl bg-canvas border border-border p-4 flex items-start gap-3.5">
                      <span className="w-7 h-7 rounded-full bg-settled text-white text-xs font-mono font-semibold flex items-center justify-center shrink-0">
                        3
                      </span>
                      <div className="space-y-0.5">
                        <div className="text-sm font-semibold text-ink">
                          EIP-712 Guardian Principal Guard
                        </div>
                        <p className="text-xs text-muted leading-relaxed">
                          Optional 2nd co-signer key required for principal exits
                          and guard disabling, with replay nonces.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            </ScrollReveal>

            {/* Bottom Developer Strip */}
            <section className="rounded-[28px] krest-surface p-6 sm:p-7 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
              <div className="space-y-1">
                <div className="text-sm font-semibold krest-display text-ink">
                  Native MCP, viem SDK &amp; CLI for Autonomous Agents
                </div>
                <p className="text-xs text-muted">
                  Connect Claude Desktop, Cursor, Windsurf, or Antigravity via{" "}
                  <code className="font-mono text-ink">krest-mcp</code> or settle
                  HTTP 402 endpoints in 3 lines with{" "}
                  <code className="font-mono text-ink">agentFetch(url)</code>.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <a
                  href="https://faucet.circle.com"
                  target="_blank"
                  rel="noreferrer"
                  className="px-4 py-2 rounded-full bg-secondary text-xs font-semibold text-ink hover:bg-border transition-colors"
                >
                  Circle Arc Faucet ↗
                </a>
                <Link
                  href="/demo"
                  className="px-4 py-2 rounded-full bg-ink text-canvas text-xs font-semibold hover:opacity-90 transition-opacity"
                >
                  Try 1-Click Sandbox →
                </Link>
              </div>
            </section>
          </div>
        ) : (
          /* ============================================================== */
          /* STATE B: MACOS SETTINGS / GOOGLE WORKSPACE SIDEBAR COCKPIT     */
          /* ============================================================== */
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Sticky Left Sidebar */}
            <aside className="lg:col-span-3 lg:sticky lg:top-24 space-y-4">
              {/* Owner Identity Card */}
              <div className="rounded-[24px] krest-surface p-5 space-y-4">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-full bg-accent text-white font-mono text-xs font-semibold flex items-center justify-center shrink-0">
                    {wallet.address.slice(2, 4).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold krest-display text-ink truncate">
                        My Treasury
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold text-white ${
                          isPaused ? "bg-blocked" : "bg-settled"
                        }`}
                      >
                        {isPaused ? "PAUSED" : "ACTIVE"}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 mt-0.5">
                      <span className="text-xs font-mono text-muted truncate">
                        {short(wallet.address)}
                      </span>
                      <button
                        type="button"
                        onClick={() => copyText("wallet", wallet.address)}
                        className="text-[11px] font-semibold text-accent hover:underline"
                      >
                        {copiedId === "wallet" ? "Copied" : "Copy"}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Wallet Balances */}
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-2xl bg-canvas border border-border p-3">
                    <div className="text-[11px] text-muted">Wallet USDC</div>
                    <div className="font-semibold krest-numeric text-ink mt-0.5">
                      {walletBal?.usdc ?? "…"}
                    </div>
                  </div>
                  <div className="rounded-2xl bg-canvas border border-border p-3">
                    <div className="text-[11px] text-muted">Wallet EURC</div>
                    <div className="font-semibold krest-numeric text-ink mt-0.5">
                      {walletBal?.eurc ?? "…"}
                    </div>
                  </div>
                </div>

                {walletBal && !walletBal.funded && (
                  <a
                    href="https://faucet.circle.com"
                    target="_blank"
                    rel="noreferrer"
                    className="block w-full text-center py-2 px-3 rounded-full bg-accent text-white text-xs font-semibold hover:bg-accent-hover transition-colors"
                  >
                    Get Testnet USDC (Circle Faucet) ↗
                  </a>
                )}

                <button
                  type="button"
                  disabled={Boolean(busy) || !state}
                  onClick={() =>
                    run(isPaused ? "Unpause treasury" : "Pause treasury", () =>
                      client!.setVaultPaused({
                        signer: wallet.signer,
                        paused: !isPaused,
                      })
                    )
                  }
                  className={`w-full py-2 px-3 rounded-full text-xs font-semibold transition-colors disabled:opacity-50 ${
                    isPaused
                      ? "bg-settled text-white"
                      : "bg-secondary text-blocked hover:bg-blocked hover:text-white"
                  }`}
                >
                  {isPaused ? "Resume Treasury" : "Emergency Pause Treasury"}
                </button>
              </div>

              {/* Navigation List */}
              <nav className="rounded-[24px] krest-surface p-2 space-y-1">
                {sidebarItems.map((item) => {
                  const active = section === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSection(item.id)}
                      className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-2xl text-sm transition-colors ${
                        active
                          ? "bg-ink text-canvas font-semibold"
                          : "text-muted hover:text-ink hover:bg-secondary"
                      }`}
                    >
                      <span>{item.label}</span>
                      {item.meta && (
                        <span
                          className={`text-[11px] font-mono px-2 py-0.5 rounded-full ${
                            active
                              ? "bg-card/20 text-canvas"
                              : "bg-secondary text-muted"
                          }`}
                        >
                          {item.meta}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
            </aside>

            {/* Right Main Stage */}
            <div className="lg:col-span-9 space-y-6">
              {/* SECTION 1: OVERVIEW & YIELD */}
              {section === "overview" && (
                <div className="space-y-6">
                  {/* Apple-style Hero Balance Card */}
                  <div className="rounded-[28px] krest-surface-elevated p-6 sm:p-8 space-y-6">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="inline-flex items-center p-1 rounded-full bg-secondary">
                        {(["USDC", "EURC"] as const).map((c) => (
                          <button
                            key={c}
                            type="button"
                            onClick={() => setCurrency(c)}
                            className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-all ${
                              currency === c
                                ? "bg-card text-ink shadow-sm"
                                : "text-muted hover:text-ink"
                            }`}
                          >
                            {c === "USDC" ? "USDC · Auto-Yield" : "EURC · Euro Rail"}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={refresh}
                        className="text-xs font-medium text-muted hover:text-ink"
                      >
                        Sync Arc State ↻
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-end">
                      <div className="md:col-span-2 space-y-1">
                        <div className="text-xs font-medium text-muted">
                          Total Isolated {currency} Treasury
                        </div>
                        <div className="text-4xl sm:text-5xl font-semibold krest-numeric tracking-tight text-ink">
                          {fmt6(balances?.total_balance ?? "0")}{" "}
                          <span className="text-xl font-medium text-muted">
                            {currency}
                          </span>
                        </div>
                        <p className="text-xs text-muted krest-numeric">
                          Also {fmt6(secondaryBalances?.total_balance ?? "0")}{" "}
                          {secondaryCurrency} in secondary rail
                        </p>
                      </div>

                      {balances?.strategyAddress && (
                        <div className="rounded-2xl bg-canvas border border-border p-4 space-y-2">
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-muted">Live Accrued Yield</span>
                            <span className="font-mono text-settled font-semibold">
                              {currency === "USDC" ? "Morpho V2" : "ERC-4626"}
                            </span>
                          </div>
                          <div className="text-lg font-semibold krest-numeric text-settled">
                            +{fmt6(accruedUnits)} {currency}
                          </div>
                          <button
                            type="button"
                            onClick={doHarvestLiveYield}
                            disabled={Boolean(busy) || accruedUnits === 0n}
                            className="w-full py-1.5 px-3 rounded-full bg-settled text-white text-xs font-semibold disabled:opacity-40"
                          >
                            {busy?.startsWith("Harvest")
                              ? "Harvesting…"
                              : accruedUnits > 0n
                              ? "Harvest to Agent Pool"
                              : "Accruing Live…"}
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Allocation Bar */}
                    <div className="space-y-2.5 pt-2">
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
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                        <div className="flex items-center justify-between sm:justify-start gap-2">
                          <span className="inline-flex items-center gap-2 text-muted">
                            <span className="w-2.5 h-2.5 rounded-full bg-ink" />
                            Locked Principal
                          </span>
                          <strong className="krest-numeric text-ink">
                            {fmt6(balances?.principal_locked)} {currency}
                          </strong>
                        </div>
                        <div className="flex items-center justify-between sm:justify-start gap-2">
                          <span className="inline-flex items-center gap-2 text-muted">
                            <span className="w-2.5 h-2.5 rounded-full bg-accent" />
                            Spendable Yield
                          </span>
                          <strong className="krest-numeric text-ink">
                            {fmt6(balances?.spendable_yield)} {currency}
                          </strong>
                        </div>
                        <div className="flex items-center justify-between sm:justify-end gap-2 text-muted">
                          <span>ERC-4626 Deployed:</span>
                          <strong className="krest-numeric text-ink">
                            {fmt6(balances?.deployed_in_strategy)} {currency}
                          </strong>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Unified Deposit / Withdraw Sheet */}
                  <div className="rounded-[28px] krest-surface p-6 sm:p-8 space-y-6">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="inline-flex p-1 rounded-full bg-secondary">
                        <button
                          type="button"
                          onClick={() => setTransferTab("deposit")}
                          className={`px-5 py-1.5 rounded-full text-xs font-semibold transition-all ${
                            transferTab === "deposit"
                              ? "bg-card text-ink shadow-sm"
                              : "text-muted hover:text-ink"
                          }`}
                        >
                          Deposit
                        </button>
                        <button
                          type="button"
                          onClick={() => setTransferTab("withdraw")}
                          className={`px-5 py-1.5 rounded-full text-xs font-semibold transition-all ${
                            transferTab === "withdraw"
                              ? "bg-card text-ink shadow-sm"
                              : "text-muted hover:text-ink"
                          }`}
                        >
                          Withdraw
                        </button>
                      </div>
                      <span className="text-xs text-muted">
                        Non-custodial · Signed in your wallet
                      </span>
                    </div>

                    {transferTab === "deposit" ? (
                      <div className="space-y-5">
                        {/* Funding Source Pill: Direct on Arc vs Cross-Chain CCTP V2 */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-border">
                          <div className="inline-flex p-1 rounded-full bg-canvas border border-border">
                            <button
                              type="button"
                              onClick={() => setDepositRail("arc")}
                              className={`px-3.5 py-1 rounded-full text-xs font-semibold transition-all ${
                                depositRail === "arc"
                                  ? "bg-ink text-canvas"
                                  : "text-muted hover:text-ink"
                              }`}
                            >
                              Direct on Arc ({currency})
                            </button>
                            <button
                              type="button"
                              onClick={() => setDepositRail("cctp")}
                              className={`px-3.5 py-1 rounded-full text-xs font-semibold transition-all ${
                                depositRail === "cctp"
                                  ? "bg-accent text-white"
                                  : "text-muted hover:text-ink"
                              }`}
                            >
                              Cross-Chain · Circle CCTP V2
                            </button>
                          </div>
                          <span className="text-[11px] font-mono text-muted">
                            {depositRail === "arc"
                              ? currency === "USDC"
                                ? "Auto-routes to Morpho Vault V2"
                                : "Auto-routes to EURC ERC-4626 Pool"
                              : "Any EVM Testnet → Arc Domain 26 → Morpho V2"}
                          </span>
                        </div>

                        {depositRail === "arc" ? (
                          <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-end">
                            <div className="md:col-span-7 space-y-4">
                              <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-canvas border border-border">
                                <button
                                  type="button"
                                  onClick={() => setDepositMode("principal")}
                                  className={`py-2.5 px-3 rounded-xl text-xs font-semibold transition-colors ${
                                    depositMode === "principal"
                                      ? "bg-ink text-canvas"
                                      : "text-muted hover:text-ink"
                                  }`}
                                >
                                  Locked Principal (Auto-Yield)
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setDepositMode("yield")}
                                  className={`py-2.5 px-3 rounded-xl text-xs font-semibold transition-colors ${
                                    depositMode === "yield"
                                      ? "bg-accent text-white"
                                      : "text-muted hover:text-ink"
                                  }`}
                                >
                                  Optional Spendable Top-Up
                                </button>
                              </div>

                              <div className="space-y-2">
                                <div className="flex items-center justify-between text-xs text-muted">
                                  <span>Amount ({currency})</span>
                                  <div className="flex gap-1.5">
                                    {["5", "10", "25", "50"].map((p) => (
                                      <button
                                        key={p}
                                        type="button"
                                        onClick={() => setDepositAmount(p)}
                                        className="px-2.5 py-0.5 rounded-full bg-secondary text-ink font-mono text-[11px] hover:bg-border"
                                      >
                                        {p}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                                <input
                                  className={FIELD_CLASS}
                                  type="number"
                                  min="0"
                                  step="0.1"
                                  value={depositAmount}
                                  onChange={(e) => setDepositAmount(e.target.value)}
                                />
                              </div>
                            </div>

                            <div className="md:col-span-5 space-y-3">
                              <div className="rounded-2xl bg-canvas border border-border p-4 text-xs text-muted leading-relaxed">
                                {depositMode === "principal" && balances?.strategyAddress
                                  ? currency === "USDC"
                                    ? "Locked USDC automatically supplies into Circle Earn · Morpho Vault V2 in the same tx. Harvest accrued yield to fund your AI agents — principal stays untouchable."
                                    : "Locked EURC automatically supplies into the ERC-4626 EURC yield pool in the same tx while blocking all agent access."
                                  : depositMode === "principal"
                                  ? `Locks ${currency} inside AgentVault under owner-only custody.`
                                  : "Optional direct funding into the agent's spendable yield pool so agents can settle HTTP 402 calls immediately."}
                              </div>
                              <MagneticButton
                                onClick={doDeposit}
                                disabled={Boolean(busy)}
                                className="w-full !rounded-full"
                              >
                                {busy?.startsWith("Deposit")
                                  ? "Confirming on Arc…"
                                  : `Deposit ${depositAmount} ${currency}`}
                              </MagneticButton>
                            </div>
                          </div>
                        ) : (
                          /* Cross-Chain Circle CCTP V2 -> Arc Morpho V2 Auto-Yield */
                          <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
                            <div className="md:col-span-7 space-y-4">
                              <div className="grid grid-cols-2 gap-3">
                                <label className="space-y-1 text-xs text-muted">
                                  <span>Source EVM Testnet</span>
                                  <select
                                    value={cctpSourceId}
                                    onChange={(e) =>
                                      setCctpSourceId(
                                        e.target.value as CctpSourceChain["id"]
                                      )
                                    }
                                    className={FIELD_CLASS}
                                  >
                                    {CCTP_SOURCE_CHAINS.map((c) => (
                                      <option key={c.id} value={c.id}>
                                        {c.name} (Dom {c.domain})
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <label className="space-y-1 text-xs text-muted">
                                  <span>USDC Amount</span>
                                  <input
                                    className={FIELD_CLASS}
                                    type="number"
                                    min="0.1"
                                    step="0.5"
                                    value={cctpAmount}
                                    onChange={(e) => setCctpAmount(e.target.value)}
                                  />
                                </label>
                              </div>

                              <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-canvas border border-border">
                                <button
                                  type="button"
                                  onClick={() => setDepositMode("principal")}
                                  className={`py-2 px-3 rounded-xl text-xs font-semibold transition-colors ${
                                    depositMode === "principal"
                                      ? "bg-ink text-canvas"
                                      : "text-muted hover:text-ink"
                                  }`}
                                >
                                  Auto-Deploy Principal (Morpho V2)
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setDepositMode("yield")}
                                  className={`py-2 px-3 rounded-xl text-xs font-semibold transition-colors ${
                                    depositMode === "yield"
                                      ? "bg-accent text-white"
                                      : "text-muted hover:text-ink"
                                  }`}
                                >
                                  Fund Spendable Pool
                                </button>
                              </div>

                              {cctpStatusText && (
                                <div className="rounded-2xl bg-canvas border border-border p-3.5 text-xs text-ink">
                                  {cctpStatusText}
                                </div>
                              )}
                            </div>

                            <div className="md:col-span-5 space-y-2.5">
                              <div className="rounded-2xl bg-canvas border border-border p-4 text-xs text-muted leading-relaxed">
                                Burns native USDC on{" "}
                                <strong className="text-ink">
                                  {selectedCctpChain.name}
                                </strong>{" "}
                                via Circle CCTP V2, fetches the Iris attestation,
                                and atomically mints + deposits into{" "}
                                <strong className="text-ink">
                                  AgentVault → Morpho V2
                                </strong>{" "}
                                on Arc (Domain 26).
                              </div>

                              {!cctpBurnTx ? (
                                <MagneticButton
                                  onClick={doCctpBurn}
                                  disabled={Boolean(busy)}
                                  className="w-full !rounded-full"
                                >
                                  {busy === "cctp-burn"
                                    ? "Burning on Source Chain…"
                                    : `1. Bridge ${cctpAmount} USDC via CCTP V2`}
                                </MagneticButton>
                              ) : !cctpAttestation ? (
                                <MagneticButton
                                  variant="secondary"
                                  onClick={doCheckCctpAttestation}
                                  disabled={Boolean(busy)}
                                  className="w-full !rounded-full"
                                >
                                  {busy === "cctp-attest"
                                    ? "Checking Circle Iris…"
                                    : "2. Fetch Circle Iris Attestation"}
                                </MagneticButton>
                              ) : (
                                <MagneticButton
                                  onClick={doRelayCctpOnArc}
                                  disabled={Boolean(busy)}
                                  className="w-full !rounded-full"
                                >
                                  {busy === "cctp-relay"
                                    ? "Minting & Deploying on Arc…"
                                    : "3. Mint & Auto-Deposit on Arc"}
                                </MagneticButton>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-end">
                        <div className="md:col-span-7 space-y-4">
                          <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-canvas border border-border">
                            <button
                              type="button"
                              onClick={() => setWithdrawFrom("yield")}
                              className={`py-2.5 px-3 rounded-xl text-xs font-semibold transition-colors ${
                                withdrawFrom === "yield"
                                  ? "bg-accent text-white"
                                  : "text-muted hover:text-ink"
                              }`}
                            >
                              From Spendable Yield
                            </button>
                            <button
                              type="button"
                              onClick={() => setWithdrawFrom("principal")}
                              className={`py-2.5 px-3 rounded-xl text-xs font-semibold transition-colors ${
                                withdrawFrom === "principal"
                                  ? "bg-ink text-canvas"
                                  : "text-muted hover:text-ink"
                              }`}
                            >
                              From Locked Principal
                            </button>
                          </div>

                          <label className="block space-y-1.5 text-xs text-muted">
                            <span>Amount ({currency})</span>
                            <input
                              className={FIELD_CLASS}
                              type="number"
                              min="0"
                              step="0.1"
                              value={withdrawAmount}
                              onChange={(e) => setWithdrawAmount(e.target.value)}
                            />
                          </label>

                          {withdrawFrom === "principal" && guardianEnabled && (
                            <label className="block space-y-1.5 text-xs text-muted">
                              <span className="text-ink font-semibold">
                                Guardian Private Key (Required by EIP-712 Guard)
                              </span>
                              <input
                                type="password"
                                className={FIELD_CLASS}
                                placeholder="0x… paste your saved guardian co-signer key"
                                value={guardianKeyInput}
                                onChange={(e) => setGuardianKeyInput(e.target.value)}
                              />
                            </label>
                          )}
                        </div>

                        <div className="md:col-span-5 space-y-3">
                          <div className="rounded-2xl bg-canvas border border-border p-4 text-xs text-muted leading-relaxed">
                            {withdrawFrom === "principal" && guardianEnabled
                              ? `Guardian Guard is active (Nonce #${guardianNonce}). Withdrawal requires both your wallet tx and a fresh EIP-712 co-signature.`
                              : "Principal withdrawals automatically unwind from the ERC-4626 yield strategy back to your wallet."}
                          </div>
                          <MagneticButton
                            variant="secondary"
                            onClick={doWithdraw}
                            disabled={Boolean(busy)}
                            className="w-full !rounded-full"
                          >
                            {busy?.toLowerCase().includes("withdraw")
                              ? "Confirming…"
                              : withdrawFrom === "principal" && guardianEnabled
                              ? `Co-Sign & Withdraw ${withdrawAmount} ${currency}`
                              : `Withdraw ${withdrawAmount} ${currency}`}
                          </MagneticButton>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* SECTION 2: AI AGENTS & MCP */}
              {section === "agents" && (
                <div className="space-y-6">
                  {/* Registered Agents */}
                  <div className="space-y-3">
                    <h2 className="text-xl font-semibold krest-display text-ink">
                      Active AI Agent Sessions
                    </h2>
                    {state && state.vault.agents.length > 0 ? (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {state.vault.agents.map((a) => {
                          const spent = Number(a.spent_in_window);
                          const cap = Number(a.daily_limit);
                          const pct =
                            cap > 0
                              ? Math.min(100, Math.round((spent / cap) * 100))
                              : 0;
                          return (
                            <div
                              key={a.agent}
                              className="rounded-[24px] krest-surface p-5 space-y-4"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2">
                                    <span className="text-base font-semibold krest-display text-ink truncate">
                                      {a.label}
                                    </span>
                                    <span
                                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold text-white ${
                                        a.frozen ? "bg-blocked" : "bg-settled"
                                      }`}
                                    >
                                      {a.frozen ? "FROZEN" : "ACTIVE"}
                                    </span>
                                  </div>
                                  <div className="text-xs font-mono text-muted truncate mt-0.5">
                                    {short(a.agent)}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => copyText(a.agent, a.agent)}
                                  className="text-xs font-semibold text-accent hover:underline"
                                >
                                  {copiedId === a.agent ? "Copied" : "Copy"}
                                </button>
                              </div>

                              <div className="grid grid-cols-3 gap-2 text-xs">
                                <div className="rounded-xl bg-canvas border border-border p-2.5">
                                  <div className="text-[11px] text-muted">Per Tx</div>
                                  <div className="krest-numeric font-semibold text-ink">
                                    {fmt6(a.max_per_tx)}
                                  </div>
                                </div>
                                <div className="rounded-xl bg-canvas border border-border p-2.5">
                                  <div className="text-[11px] text-muted">24h Cap</div>
                                  <div className="krest-numeric font-semibold text-ink">
                                    {fmt6(a.daily_limit)}
                                  </div>
                                </div>
                                <div className="rounded-xl bg-canvas border border-border p-2.5">
                                  <div className="text-[11px] text-muted">USD Cap</div>
                                  <div className="krest-numeric font-semibold text-ink">
                                    ${fmt6(a.max_usd_per_tx_6dec)}
                                  </div>
                                </div>
                              </div>

                              <div className="space-y-1">
                                <div className="flex justify-between text-[11px] text-muted krest-numeric">
                                  <span>
                                    24h Used: {fmt6(a.spent_in_window)} /{" "}
                                    {fmt6(a.daily_limit)}
                                  </span>
                                  <span>{a.tx_count} tx</span>
                                </div>
                                <div className="w-full h-1.5 rounded-full bg-secondary overflow-hidden">
                                  <div
                                    className="h-full bg-accent"
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              </div>

                              <div className="flex items-center gap-2 pt-1">
                                <button
                                  type="button"
                                  disabled={Boolean(busy)}
                                  onClick={() =>
                                    run(
                                      a.frozen ? "Unfreeze agent" : "Freeze agent",
                                      () =>
                                        client!.setAgentFrozen({
                                          signer: wallet.signer,
                                          agentAddress: a.agent,
                                          frozen: !a.frozen,
                                        })
                                    )
                                  }
                                  className={`flex-1 py-2 px-3 rounded-full text-xs font-semibold transition-colors ${
                                    a.frozen
                                      ? "bg-settled text-white"
                                      : "bg-blocked text-white"
                                  }`}
                                >
                                  {a.frozen ? "Unfreeze" : "Freeze Key"}
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(busy)}
                                  onClick={() =>
                                    run("Revoke agent", () =>
                                      client!.revokeAgent({
                                        signer: wallet.signer,
                                        agentAddress: a.agent,
                                      })
                                    )
                                  }
                                  className="py-2 px-4 rounded-full bg-secondary text-xs font-semibold text-ink hover:bg-border"
                                >
                                  Revoke
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="rounded-[24px] krest-surface p-8 text-center text-sm text-muted">
                        No AI agents registered yet. Issue your first scoped key
                        below.
                      </div>
                    )}
                  </div>

                  {/* Issue Agent + Integration Snippets */}
                  <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
                    <div className="xl:col-span-6 rounded-[28px] krest-surface p-6 space-y-4">
                      <div>
                        <h3 className="text-lg font-semibold krest-display text-ink">
                          Issue Scoped Agent Key
                        </h3>
                        <p className="text-xs text-muted">
                          Generated locally in your browser. Never sent to any server.
                        </p>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <label className="space-y-1 text-xs text-muted">
                          <span>Label</span>
                          <input
                            className={FIELD_CLASS}
                            value={agentLabel}
                            onChange={(e) => setAgentLabel(e.target.value)}
                          />
                        </label>
                        <label className="space-y-1 text-xs text-muted">
                          <span>USD Cap / Tx</span>
                          <input
                            className={FIELD_CLASS}
                            type="number"
                            min="0"
                            step="0.5"
                            value={usdCap}
                            onChange={(e) => setUsdCap(e.target.value)}
                          />
                        </label>
                      </div>

                      <label className="block space-y-1 text-xs text-muted">
                        <span>Agent EVM Address (0x…)</span>
                        <div className="flex gap-2">
                          <input
                            className={FIELD_CLASS}
                            value={agentAddress}
                            onChange={(e) => setAgentAddress(e.target.value)}
                            placeholder="0x… or click Generate"
                          />
                          <button
                            type="button"
                            onClick={handleGenerateAgent}
                            className="px-4 rounded-2xl bg-secondary text-xs font-semibold text-ink hover:bg-border shrink-0"
                          >
                            Generate
                          </button>
                        </div>
                      </label>

                      <div className="grid grid-cols-2 gap-3">
                        <label className="space-y-1 text-xs text-muted">
                          <span>Max Per Tx</span>
                          <input
                            className={FIELD_CLASS}
                            type="number"
                            min="0"
                            step="0.1"
                            value={maxPerTx}
                            onChange={(e) => setMaxPerTx(e.target.value)}
                          />
                        </label>
                        <label className="space-y-1 text-xs text-muted">
                          <span>24h Daily Limit</span>
                          <input
                            className={FIELD_CLASS}
                            type="number"
                            min="0"
                            step="0.1"
                            value={dailyLimit}
                            onChange={(e) => setDailyLimit(e.target.value)}
                          />
                        </label>
                      </div>

                      <label className="block space-y-1 text-xs text-muted">
                        <span>Approved Merchants (comma separated 0x…)</span>
                        <input
                          className={FIELD_CLASS}
                          value={merchants}
                          onChange={(e) => setMerchants(e.target.value)}
                        />
                      </label>

                      <div className="flex items-center gap-2">
                        <span className="text-xs text-muted">Rails:</span>
                        <button
                          type="button"
                          onClick={() => setAllowUsdc((v) => !v)}
                          className={`px-3.5 py-1 rounded-full text-xs font-semibold ${
                            allowUsdc
                              ? "bg-ink text-canvas"
                              : "bg-secondary text-muted"
                          }`}
                        >
                          {allowUsdc ? "✓ USDC" : "USDC"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setAllowEurc((v) => !v)}
                          className={`px-3.5 py-1 rounded-full text-xs font-semibold ${
                            allowEurc
                              ? "bg-ink text-canvas"
                              : "bg-secondary text-muted"
                          }`}
                        >
                          {allowEurc ? "✓ EURC" : "EURC"}
                        </button>
                      </div>

                      {generatedAgentKey && (
                        <div className="rounded-2xl bg-canvas border border-caution p-3.5 space-y-1.5">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-semibold text-caution">
                              Agent Private Key (Save Once)
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                copyText("agentPriv", generatedAgentKey)
                              }
                              className="font-semibold text-accent hover:underline"
                            >
                              {copiedId === "agentPriv" ? "Copied" : "Copy"}
                            </button>
                          </div>
                          <div className="text-[11px] font-mono break-all text-ink">
                            {generatedAgentKey}
                          </div>
                        </div>
                      )}

                      <MagneticButton
                        onClick={doRegisterAgent}
                        disabled={Boolean(busy)}
                        className="w-full !rounded-full"
                      >
                        {busy?.startsWith("Register")
                          ? "Signing On Arc…"
                          : "Register Agent On-Chain"}
                      </MagneticButton>
                    </div>

                    <div className="xl:col-span-6 rounded-[28px] krest-surface p-6 flex flex-col justify-between gap-4">
                      <div className="space-y-4">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <h3 className="text-lg font-semibold krest-display text-ink">
                              Connect Agent Runtime
                            </h3>
                            <p className="text-xs text-muted">
                              Plug directly into Claude, Cursor, or Node.js.
                            </p>
                          </div>
                          <div className="inline-flex p-1 rounded-full bg-secondary">
                            {(["mcp", "sdk", "cli"] as const).map((t) => (
                              <button
                                key={t}
                                type="button"
                                onClick={() => setSnippetTab(t)}
                                className={`px-3 py-1 rounded-full text-xs font-semibold uppercase ${
                                  snippetTab === t
                                    ? "bg-card text-ink shadow-sm"
                                    : "text-muted"
                                }`}
                              >
                                {t}
                              </button>
                            ))}
                          </div>
                        </div>

                        <pre className="p-4 rounded-2xl bg-canvas border border-border text-xs font-mono text-ink overflow-x-auto max-h-80">
                          {activeSnippet}
                        </pre>
                      </div>

                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => copyText("snippet", activeSnippet)}
                          className="px-4 py-2 rounded-full bg-secondary text-xs font-semibold text-ink hover:bg-border"
                        >
                          {copiedId === "snippet"
                            ? "Copied!"
                            : `Copy ${snippetTab.toUpperCase()} Config`}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* SECTION 3: EIP-712 GUARDIAN PRINCIPAL LOCK */}
              {section === "guardian" && (
                <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
                  <div className="xl:col-span-7 rounded-[28px] krest-surface-elevated p-6 sm:p-8 space-y-5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-1">
                        <span className="text-xs font-semibold uppercase tracking-wider text-muted">
                          Dual-Key Principal Protection
                        </span>
                        <h2 className="text-2xl font-semibold krest-display text-ink">
                          EIP-712 Guardian Principal Guard
                        </h2>
                      </div>
                      <span
                        className={`px-3 py-1 rounded-full text-xs font-semibold text-white ${
                          guardianEnabled ? "bg-settled" : "bg-muted"
                        }`}
                      >
                        {guardianEnabled ? "ACTIVE" : "OFF"}
                      </span>
                    </div>

                    <p className="text-sm text-muted leading-relaxed">
                      Bind a dedicated secondary Guardian co-signer key to your
                      Arc treasury. While active, standard principal withdrawals
                      revert on-chain (<code className="font-mono text-ink">#18 GuardianGuardActive</code>).
                      Exiting locked principal—or disabling the guard—requires{" "}
                      <strong className="text-ink">both</strong> your owner
                      wallet transaction and a fresh, domain-bound EIP-712
                      signature from the Guardian key.
                    </p>

                    {!guardianEnabled ? (
                      <div className="space-y-4">
                        <div className="rounded-2xl bg-canvas border border-border p-4 text-xs text-muted leading-relaxed">
                          Enabling generates a fresh secp256k1 Guardian keypair
                          locally in your browser and stores only its public
                          address on-chain. Download the private key backup
                          immediately.
                        </div>
                        <MagneticButton
                          onClick={doEnableGuardian}
                          disabled={Boolean(busy)}
                          className="!rounded-full"
                        >
                          {busy?.includes("Enable")
                            ? "Binding Guardian On-Chain…"
                            : "Enable EIP-712 Guardian Guard"}
                        </MagneticButton>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                          <div className="rounded-2xl bg-canvas border border-border p-3.5">
                            <div className="text-muted">Bound Guardian Key</div>
                            <div className="font-mono font-semibold text-ink mt-0.5">
                              {short(guardianAddress)}
                            </div>
                          </div>
                          <div className="rounded-2xl bg-canvas border border-border p-3.5">
                            <div className="text-muted">Anti-Replay Nonce</div>
                            <div className="font-mono font-semibold text-ink mt-0.5">
                              #{guardianNonce}
                            </div>
                          </div>
                        </div>

                        <label className="block space-y-1.5 text-xs text-muted">
                          <span>Guardian Private Key (Required to Disable)</span>
                          <input
                            type="password"
                            className={FIELD_CLASS}
                            placeholder="0x… paste saved guardian private key"
                            value={guardianKeyInput}
                            onChange={(e) => setGuardianKeyInput(e.target.value)}
                          />
                        </label>

                        <MagneticButton
                          variant="danger"
                          onClick={doDisableGuardian}
                          disabled={Boolean(busy)}
                          className="!rounded-full"
                        >
                          {busy?.includes("Disable")
                            ? "Verifying EIP-712 Signature…"
                            : "Disable Guardian Guard (Co-Signed)"}
                        </MagneticButton>
                      </div>
                    )}

                    {generatedGuardian && (
                      <div className="rounded-2xl bg-canvas border border-caution p-4 space-y-3">
                        <div className="text-xs font-semibold text-caution">
                          Save Your Guardian Co-Signer Key Now (Local Only)
                        </div>
                        <div className="text-[11px] font-mono text-muted break-all">
                          Address: {generatedGuardian.address}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              downloadFile(
                                "krest-arc-guardian-key.txt",
                                `GUARDIAN_ADDRESS=${generatedGuardian.address}\nGUARDIAN_PRIVATE_KEY=${generatedGuardian.privateKey}\n`
                              )
                            }
                            className="px-4 py-1.5 rounded-full bg-ink text-canvas text-xs font-semibold"
                          >
                            Download Backup (.txt)
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              copyText("guardianKey", generatedGuardian.privateKey)
                            }
                            className="px-4 py-1.5 rounded-full bg-secondary text-ink text-xs font-semibold"
                          >
                            {copiedId === "guardianKey" ? "Copied!" : "Copy Key"}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="xl:col-span-5 rounded-[28px] krest-surface p-6 space-y-4">
                    <h3 className="text-base font-semibold krest-display text-ink">
                      Security Guarantees
                    </h3>
                    <div className="space-y-3 text-xs text-muted">
                      <div className="rounded-2xl bg-canvas border border-border p-4 space-y-1">
                        <div className="font-semibold text-ink">
                          Zero Principal Drain
                        </div>
                        <p>
                          Even if your primary browser wallet is compromised,
                          locked principal cannot exit without the Guardian
                          co-signature.
                        </p>
                      </div>
                      <div className="rounded-2xl bg-canvas border border-border p-4 space-y-1">
                        <div className="font-semibold text-ink">
                          Domain &amp; Nonce Bound
                        </div>
                        <p>
                          Every signature binds to Arc Chain ID{" "}
                          <code className="font-mono text-ink">
                            {state?.chainId ?? 5042002}
                          </code>
                          , the vault address, a 10-minute deadline, and a
                          single-use nonce.
                        </p>
                      </div>
                      <div className="rounded-2xl bg-canvas border border-border p-4 space-y-1">
                        <div className="font-semibold text-ink">
                          Zero Friction for Agents
                        </div>
                        <p>
                          Spendable yield remains instant for autonomous x402
                          micro-payments.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* SECTION 4: RECEIPTS */}
              {section === "receipts" && (
                <div className="rounded-[28px] krest-surface p-6 space-y-5">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div>
                      <h2 className="text-xl font-semibold krest-display text-ink">
                        On-Chain Payment Receipts
                      </h2>
                      <p className="text-xs text-muted">
                        Immutable x402 / MPP settlements stored in AgentVault.
                      </p>
                    </div>
                    <input
                      type="search"
                      value={receiptSearch}
                      onChange={(e) => setReceiptSearch(e.target.value)}
                      placeholder="Search ref, ID, or 0x…"
                      className="w-full sm:w-64 px-4 py-2 rounded-full bg-canvas border border-border text-xs text-ink placeholder:text-muted focus:outline-none focus:border-accent"
                    />
                  </div>

                  {filteredReceipts.length === 0 ? (
                    <div className="py-10 text-center text-sm text-muted">
                      No settled payments for this treasury yet.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-sm">
                        <thead>
                          <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
                            <th className="py-3 px-3">ID</th>
                            <th className="py-3 px-3">Ref</th>
                            <th className="py-3 px-3">Amount</th>
                            <th className="py-3 px-3">Oracle USD</th>
                            <th className="py-3 px-3">Agent</th>
                            <th className="py-3 px-3">Merchant</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {filteredReceipts.map((r) => (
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
                                {short(r.agent)}
                              </td>
                              <td className="py-3 px-3 font-mono text-xs text-muted">
                                {short(r.merchant)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* SECTION 5: ORACLES */}
              {section === "oracles" && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-end justify-between gap-2">
                    <div>
                      <h2 className="text-xl font-semibold krest-display text-ink">
                        2-Provider On-Chain Oracle Consensus
                      </h2>
                      <p className="text-xs text-muted">
                        AggregatorV3 feeds medianized on-chain to 8 canonical
                        decimals (min {state?.oracle.config.min_sources ?? 2}{" "}
                        sources, max spread{" "}
                        {state?.oracle.config.max_deviation_bps ?? 250} bps).
                      </p>
                    </div>
                    <span className="text-xs font-mono text-muted">
                      Guard: {short(state?.contracts.oracleGuardAddress ?? "")}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    {(state?.oracle.assets ?? []).map((asset) => (
                      <div
                        key={asset.symbol}
                        className="rounded-[24px] krest-surface p-5 space-y-3"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-semibold krest-display text-ink">
                            {asset.symbol} / USD
                          </span>
                          <span className="px-2.5 py-0.5 rounded-full bg-settled text-white text-[11px] font-semibold">
                            {asset.guarded
                              ? `${asset.guarded.sources_used}/${
                                  state?.oracle.config.min_sources ?? 2
                                } OK`
                              : "—"}
                          </span>
                        </div>
                        <div className="text-2xl font-semibold krest-numeric text-ink">
                          {asset.guarded ? `$${asset.guarded.formattedUsd}` : "—"}
                        </div>
                        <div className="pt-2 border-t border-border space-y-1 text-xs text-muted">
                          <div className="flex justify-between">
                            <span>Spread</span>
                            <span className="font-mono text-ink">
                              {asset.guarded
                                ? `${asset.guarded.spread_bps} bps`
                                : "—"}
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span>Secondary Feed</span>
                            <span className="font-mono text-ink">
                              {asset.secondaryFeed
                                ? `$${asset.secondaryFeed.formattedUsd}`
                                : "—"}
                            </span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
