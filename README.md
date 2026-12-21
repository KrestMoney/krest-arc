# Krest on Arc

**Give your AI agent a budget, not your keys.**

Krest is an autonomous AI agent smart treasury built natively for **Circle's Arc** (EVM Layer-1 with native **USDC** gas and sub-second deterministic finality): your main capital stays locked in an **ERC-4626** yield strategy, your AI agents can only spend harvested yield under strict on-chain rules, every checkout is verified by **2 independent on-chain price oracles**, and locked principal can be protected by an optional **EIP-712 Guardian Principal Guard**.

---

## Architecture

```text
User Wallet (MetaMask / Rabby / Local Arc Testnet Wallet)
   │
   ├── Deposit Locked Principal ──▶ AgentVault (Solidity) ──▶ ArcYieldStrategy (ERC-4626)
   │                                    │  ▲
   │   Withdraw Principal ◀─────────────┘  │ harvestStrategyYield()
   │   (optional EIP-712 Guardian Guard)   │ moves real accrued yield into spendableYield
   │                                       ▼
   └── Issue Scoped Agent Key ──▶ AI Agent (krest-agent-pay viem SDK / CLI / krest-mcp)
                                           │
                                           ├── 1. Hits paid API ──▶ HTTP 402 (x402 / MPP invoice)
                                           ├── 2. Calls AgentVault.executeAgentPayment()
                                           │        ├── Checks per-tx, 24h cap, merchant & token allowlist
                                           │        └── Queries OracleGuard (minSources = 2)
                                           │              ├── AggregatorV3 Provider A
                                           │              └── AggregatorV3 Provider B
                                           └── 3. Sends tx proof ──▶ HTTP 200 unlocked API + KrestPaid receipt
```

### Workspace Layout
- `contracts/` — Foundry Solidity suite (`solc 0.8.24`):
  - `src/AgentVault.sol` — Multi-user isolated treasuries, ERC-4626 auto-yield strategy integration, per-agent spending firewall, on-chain `PaymentReceipt`s + `KrestPaid` events, and hybrid EIP-712 Guardian Principal Guard.
  - `src/OracleGuard.sol` — Reusable `AggregatorV3` multi-provider medianizer and deviation circuit breaker (`minSources = 2`, 8-decimal canonical USD normalization).
  - `src/ArcYieldStrategy.sol` — Standard ERC-4626 tokenized yield strategy vault backed 100% by real ERC-20 yield reserves.
  - `src/KrestPriceFeed.sol` — Standard `AggregatorV3Interface` push feed for Arc Testnet dual-provider feeds.
  - `test/` — 21 Foundry unit & integration tests.
- `packages/agent-pay/` — `krest-agent-pay` TypeScript SDK (`viem`), EIP-712 Guardian helpers, `agentFetch()` HTTP 402 client, `krest-pay` CLI, and `krest-mcp` stdio MCP server.
- `apps/web/` — Next.js 15 Apple/Google-inspired Titanium Orange web app (`/` My Treasury, `/demo` 1-Click Live Sandbox, `/api/paid/market-brief` HTTP 402 endpoint).

---

## Quick Start

### 1. Run Smart Contract Tests (Foundry)
```powershell
forge test -vv --root contracts
```

### 2. Install Dependencies & Run SDK/MCP Tests
```powershell
npm install
npm test
```

### 3. Deploy to Arc Testnet (Chain ID `5042002`)
Get free Arc Testnet USDC gas from [https://faucet.circle.com](https://faucet.circle.com), add your `KREST_DEPLOYER_PRIVATE_KEY` to `.env`, and run:
```powershell
powershell -File scripts/deploy-arc-testnet.ps1
```

### 4. Start the Web App & Live x402 API
```powershell
npm run dev
```
Open **http://localhost:3000** (`My Treasury`) or **http://localhost:3000/demo** (`1-Click Sandbox`).

---

## Connect Any AI Agent via MCP (`krest-mcp`)

See [`AGENTS.md`](./AGENTS.md) for the ready-to-paste `mcp.json` configuration and full list of exposed MCP tools (`krest_treasury_status`, `krest_oracle_prices`, `krest_x402_pay`, `krest_recent_receipts`).
