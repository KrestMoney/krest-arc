# AGENTS.md — Krest on Arc Developer & MCP Guide

Krest on Arc is a multi-user autonomous AI agent treasury with **ERC-4626 auto-yield**, an **x402 / MPP** payment firewall, a **2-provider `AggregatorV3` OracleGuard**, and an **EIP-712 Guardian Principal Guard** on **Circle's Arc** (`Chain ID 5042002`, native USDC gas).

## Connect via MCP (`krest-mcp`)

Add to your `mcp.json` (Claude Desktop, Cursor, Windsurf, Antigravity):

```json
{
  "mcpServers": {
    "krest": {
      "command": "npm",
      "args": ["--prefix", "C:/Users/IMAOBONG/Hackathons/ARC-FEST", "run", "--silent", "mcp"]
    }
  }
}
```
*(Automatically loads `.env` from the repository root.)*

### Exposed MCP Tools
| Tool | Inputs | Description |
| :--- | :--- | :--- |
| `krest_treasury_status` | `{ ownerAddress?: string }` | Reads isolated USDC & EURC locked principal, ERC-4626 strategy position & accrued yield, spendable yield, pause state, EIP-712 Guardian Guard status, and registered agent policies. |
| `krest_oracle_prices` | `{ symbols?: string[] }` | Queries live 2-provider `OracleGuard` consensus returning USD price, `sourcesUsed`, and `spreadBps`. |
| `krest_x402_pay` | `{ url: string }` | Calls any HTTP `402` endpoint with `agentFetch`, settles strictly from spendable yield on Arc, and returns the unlocked response + ArcScan tx link. |
| `krest_recent_receipts` | `{ ownerAddress?: string, limit?: number }` | Lists recent on-chain `PaymentReceipt`s stored in `AgentVault`. |

## Developer Commands
- `forge test -vv --root contracts` — Run all 21 Solidity tests.
- `npm test` — Run Vitest SDK, EIP-712 Guardian, x402, and MCP server tests.
- `npm run dev` — Build `krest-agent-pay` and start Next.js on `http://localhost:3000`.
- `npm run build` — Production build of SDK + web app.
- `npm run cli -- status [ownerAddress]` / `npm run cli -- pay <url>` — Run `krest-pay` CLI.
- `npm run mcp` — Start `krest-mcp` stdio MCP server.

## Engineering Constraints
- Never hardcode contract addresses or private keys. Load strictly from `.env` via `loadKrestConfig()`.
- Follow the solid flat Titanium Orange token system in `apps/web/src/app/globals.css` (no gradients).
- Never commit `.env` or secret keys.
