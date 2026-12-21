import { NextRequest, NextResponse } from "next/server";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  agentFetch,
  KrestContractError,
  parseArcContractError,
} from "krest-agent-pay";
import { getDemoAgentPrivateKey, getServerKrestContext } from "@/lib/server-krest";
import { syncLiveOraclesOnArc } from "@/lib/oracle-sync";

export const dynamic = "force-dynamic";

type Scenario =
  | "allowed_x402"
  | "allowed_sbtc_to_usdc"
  | "attack_overspend"
  | "attack_rogue_merchant"
  | "attack_oracle_fail";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      scenario?: Scenario;
      currency?: "USDC" | "EURC";
    };
    const scenario = body.scenario;
    const currency = body.currency === "EURC" ? "EURC" : "USDC";

    if (!scenario) {
      return NextResponse.json({ error: "Missing scenario field." }, { status: 400 });
    }

    const { config, client } = getServerKrestContext();
    const agentPrivateKey = getDemoAgentPrivateKey();
    const tokenAddress = currency === "USDC" ? config.usdcAddress : config.eurcAddress;

    // Auto-refresh 2-provider feeds if older than 12h so live Arc demo never hits staleness
    if (scenario === "allowed_x402" || scenario === "allowed_sbtc_to_usdc") {
      try {
        const gp = await client.getGuardedPrice(currency);
        const nowUnix = Math.floor(Date.now() / 1000);
        if (nowUnix - gp.timestamp > 43_200) {
          await syncLiveOraclesOnArc();
        }
      } catch {
        await syncLiveOraclesOnArc().catch(() => {});
      }
    }

    if (scenario === "allowed_x402" || scenario === "allowed_sbtc_to_usdc") {
      const origin = new URL(req.url).origin;
      const targetUrl =
        scenario === "allowed_sbtc_to_usdc"
          ? `${origin}/api/paid/market-brief?pricedIn=SBTC&currency=USDC`
          : `${origin}/api/paid/market-brief?currency=${currency}`;
      const result = await agentFetch(targetUrl, {
        client,
        agentPrivateKey,
      });
      return NextResponse.json({
        scenario,
        currency: scenario === "allowed_sbtc_to_usdc" ? "USDC" : currency,
        allowed: result.finalStatus === 200,
        blockedOnChain: false,
        result,
      });
    }

    try {
      if (scenario === "attack_overspend") {
        await client.executeAgentPayment({
          agentPrivateKey,
          tokenAddress,
          merchant: config.demoMerchantAddress,
          amount: 2_500_000n, // 2.50 > 1.00 maxPerTx (6 decimals)
          oracleSymbol: currency,
          assetDecimals: 6,
          paymentRef: "atk_cap",
        });
      } else if (scenario === "attack_rogue_merchant") {
        const rogueMerchant = privateKeyToAccount(generatePrivateKey()).address;
        await client.executeAgentPayment({
          agentPrivateKey,
          tokenAddress,
          merchant: rogueMerchant,
          amount: 250_000n,
          oracleSymbol: currency,
          assetDecimals: 6,
          paymentRef: "atk_mrc",
        });
      } else if (scenario === "attack_oracle_fail") {
        // XAU has only 1 feed configured on Arc OracleGuard -> fails minSources = 2 quorum on-chain!
        await client.executeAgentPayment({
          agentPrivateKey,
          tokenAddress,
          merchant: config.demoMerchantAddress,
          amount: 250_000n,
          oracleSymbol: "XAU",
          assetDecimals: 6,
          paymentRef: "atk_orc",
        });
      } else {
        return NextResponse.json(
          { error: `Unknown scenario "${scenario}".` },
          { status: 400 }
        );
      }

      return NextResponse.json(
        {
          scenario,
          currency,
          allowed: true,
          blockedOnChain: false,
          warning: "Transaction unexpectedly succeeded.",
        },
        { status: 200 }
      );
    } catch (contractErr) {
      const parsed =
        contractErr instanceof KrestContractError
          ? contractErr.parsed
          : parseArcContractError(contractErr, "vault");
      return NextResponse.json({
        scenario,
        currency,
        allowed: false,
        blockedOnChain: true,
        parsed,
      });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
