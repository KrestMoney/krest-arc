# Krest on Arc

**Give your AI agent a budget, not your keys.**

Krest is an autonomous AI agent smart treasury built natively for **Circle's Arc** (`Chain ID 5042002`, native **USDC** gas, sub-second deterministic finality): your main capital stays locked and automatically earns yield in **Circle Earn · Morpho Vault V2**, cross-chain USDC deposits arrive from any EVM chain via **Circle CCTP V2** and auto-deploy into yield in one transaction, your AI agents can only spend harvested yield under strict on-chain rules, every payment is double-checked by **2 independent on-chain price oracles**, and locked principal can be protected by an optional **EIP-712 Guardian Principal Guard**.

---

## Live Arc Testnet Verification (`Chain ID 5042002`)

Click any contract or transaction below to verify directly on **ArcScan (Testnet)**:

| Component | Live Arc Testnet Link |
| :--- | :--- |
| **`AgentVault`** (multi-user, ERC-4626 auto-yield, x402 firewall, EIP-712 Guardian Guard) | [`0xa193AE…e604`](https://testnet.arcscan.app/address/0xa193AE38F1fc115A6C8203eb10839BEEF1a1e604) |
| **Circle Earn · Morpho Vault V2** (live ERC-4626 USDC yield pool) | [`0xAabbeF…E88`](https://testnet.arcscan.app/address/0xAabbeF1D3971c710276ed41eC791BbE14CdB8E88) |
| **EURC ERC-4626 Yield Strategy** | [`0xA3c99a…e448`](https://testnet.arcscan.app/address/0xA3c99a02b251C4786ac7f4a23602831a0986e448) |
| **`KrestCctpReceiver`** (atomic Circle CCTP V2 Domain 26 → `AgentVault` auto-yield) | [`0x94DF59…10a9`](https://testnet.arcscan.app/address/0x94DF596b514954ea53Bf960690Fd15f3F85010a9) |
| **`OracleGuard`** (2-provider `AggregatorV3` medianizer, `minSources = 2`) | [`0xF5033E…1851`](https://testnet.arcscan.app/address/0xF5033E6154f22Bd5bb818c1EE165c718fc021851) |
| **Native Arc USDC / EURC** | [`0x3600…0000`](https://testnet.arcscan.app/address/0x3600000000000000000000000000000000000000) · [`0x89B5…D72a`](https://testnet.arcscan.app/address/0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a) |
| **Live 10 USDC Locked Principal Auto-Deployed into Morpho Vault V2** | [`0xa8864f…69ba`](https://testnet.arcscan.app/tx/0xa8864fd81e7e573a7b52bee4c0cd013e90abdab7853ad86e29246a9aba9769ba) |
| **Live 4 USDC Funded into Spendable Yield Agent Pool** | [`0xe33425…50ef`](https://testnet.arcscan.app/tx/0xe33425fbcbcd7f3d2eacc0b5edf4b0600ad1d7b0018075b320447304426650ef) |

---

## Architecture

```text
User Wallet (MetaMask / Rabby / Local Arc Testnet Wallet)
   │  ├── Direct on Arc (USDC / EURC)
   │  └── Cross-Chain EVM via Circle CCTP V2 (Base / Eth / Arb / OP Sepolia → Domain 26)
   │        └── KrestCctpReceiver.relayAndDeposit() ──▶ Atomic Mint + Auto-Yield Deposit
   │
   ├── Deposit Locked Principal ──▶ AgentVault (Solidity) ──▶ Circle Earn · Morpho Vault V2 (USDC)
   │                                    │  ▲                  & EURC ERC-4626 Strategy
   │   Withdraw Principal ◀─────────────┘  │ harvestStrategyYield()
   │   (optional EIP-712 Guardian Guard)   │ moves real accrued yield into spendableYield
   │                                       ▼
   └── Issue Scoped Agent Key ──▶ AI Agent (krest-agent-pay viem SDK / CLI / krest-mcp)
                                           │
                                           ├── 1. Hits paid API ──▶ HTTP 402 (x402 / MPP invoice)
                                           ├── 2. Calls AgentVault.executeAgentPayment()
                                           │        ├── Checks per-tx, 24h cap, merchant & token allowlist
                                           │        └── Queries OracleGuard (minSources = 2)
                                           └── 3. Sends tx proof ──▶ HTTP 200 unlocked API + KrestPaid receipt
```

### Workspace Layout
- `contracts/` — Foundry Solidity suite (`solc 0.8.24`, 22 tests):
  - `src/AgentVault.sol` — Multi-user isolated treasuries, ERC-4626 auto-yield strategy integration, `depositFor` atomic receiver hook, per-agent spending firewall, on-chain `PaymentReceipt`s + `KrestPaid` events, and hybrid EIP-712 Guardian Principal Guard.
  - `src/KrestCctpReceiver.sol` — Atomic Circle CCTP V2 receiver (`MessageTransmitterV2.receiveMessage` → `AgentVault.depositFor` → Morpho V2).
  - `src/OracleGuard.sol` — Reusable `AggregatorV3` multi-provider medianizer and deviation circuit breaker (`minSources = 2`, 8-decimal canonical USD normalization).
  - `src/ArcYieldStrategy.sol` — Standard ERC-4626 tokenized yield strategy vault.
  - `src/KrestPriceFeed.sol` — Standard `AggregatorV3Interface` price feed.
- `packages/agent-pay/` — `krest-agent-pay` TypeScript SDK (`viem`), Circle CCTP V2 helpers, EIP-712 Guardian helpers, `agentFetch()` HTTP 402 client, `krest-pay` CLI, and `krest-mcp` stdio MCP server (9 Vitest tests).
- `apps/web/` — Next.js 15 Apple/Google-inspired Titanium Orange web app (`/` My Treasury, `/demo` 1-Click Live Sandbox, `/api/paid/market-brief` HTTP 402 endpoint).

---

## Quick Start

### 1. Copy Environment Config (Pre-filled with Live Arc Testnet Contracts)
```powershell
Copy-Item .env.example .env
```

### 2. Install & Run
```powershell
npm install
npm run dev
```
Open **http://localhost:3000** (`My Treasury`) or **http://localhost:3000/demo** (`1-Click Sandbox`).

### 3. Run All Tests
```powershell
forge test -vv --root contracts   # 22 Foundry Solidity tests
npm test                          # 9 Vitest SDK, CCTP, EIP-712 & MCP tests
npm run build                     # Production build
```

---

## Connect Any AI Agent via MCP (`krest-mcp`)

See [`AGENTS.md`](./AGENTS.md) for the ready-to-paste `mcp.json` configuration and full list of exposed MCP tools (`krest_treasury_status`, `krest_oracle_prices`, `krest_x402_pay`, `krest_recent_receipts`).
