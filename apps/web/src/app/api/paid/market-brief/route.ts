import { NextRequest, NextResponse } from "next/server";
import {
  buildWwwAuthenticateHeader,
  decodeProof,
  encodeChallenge,
  format8DecPriceToUsd,
  formatTokenUnits,
  getArcScanTxUrl,
  type X402Challenge,
} from "krest-agent-pay";
import { getRedeemedTxSet, getServerKrestContext } from "@/lib/server-krest";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { config, client } = getServerKrestContext();
    const currencyParam = (req.nextUrl.searchParams.get("currency") ?? "USDC").toUpperCase();
    const isUsdc = currencyParam !== "EURC";

    const assetSymbol = isUsdc ? "USDC" : "EURC";
    const tokenAddress = isUsdc ? config.usdcAddress : config.eurcAddress;
    const priceUnits = isUsdc ? 250_000n : 200_000n; // 0.25 USDC or 0.20 EURC (6 decimals)
    const paymentRef = `${isUsdc ? "usdc" : "eurc"}_${Date.now().toString(36).slice(-4)}`;

    const challenge: X402Challenge = {
      protocol: "x402/arc-evm",
      network: config.network,
      chainId: config.chainId,
      vaultAddress: config.agentVaultAddress,
      merchant: config.demoMerchantAddress,
      token: tokenAddress,
      assetSymbol,
      assetDecimals: 6,
      amountUnits: priceUnits.toString(),
      oracleAssetSymbol: assetSymbol,
      paymentRef,
      resource: `/api/paid/market-brief?currency=${assetSymbol}`,
      expiresAtUnix: Math.floor(Date.now() / 1000) + 300,
    };

    const rawProofHeader =
      req.headers.get("x-payment") ??
      req.headers.get("authorization")?.replace(/^MPP\s+/i, "");

    if (!rawProofHeader) {
      const encodedChallenge = encodeChallenge(challenge);
      return NextResponse.json(
        {
          error: "Payment Required",
          protocol: challenge.protocol,
          message: `Settle ${formatTokenUnits(priceUnits, 6)} ${assetSymbol} via Krest AgentVault on Arc (2-provider OracleGuard consensus) and resubmit with X-Payment header.`,
          challenge,
        },
        {
          status: 402,
          headers: {
            "Cache-Control": "no-store",
            "X-Payment-Required": encodedChallenge,
            "WWW-Authenticate": buildWwwAuthenticateHeader(challenge),
          },
        }
      );
    }

    const proof = decodeProof(rawProofHeader);
    const redeemed = getRedeemedTxSet();
    if (redeemed.has(proof.txHash)) {
      return NextResponse.json(
        { error: `Payment proof ${proof.txHash} has already been redeemed.` },
        { status: 409 }
      );
    }

    const verifiedReceipt = await client.verifyAgentPaymentTx(proof.txHash, {
      merchant: config.demoMerchantAddress,
      token: tokenAddress,
      minAmount: priceUnits,
    });
    redeemed.add(proof.txHash);

    const [usdcGuarded, eurcGuarded, btcGuarded] = await Promise.all([
      client.getGuardedPrice("USDC"),
      client.getGuardedPrice("EURC"),
      client.getGuardedPrice("BTC"),
    ]);

    return NextResponse.json({
      unlocked: true,
      resource: challenge.resource,
      settledBy: {
        txHash: proof.txHash,
        explorerUrl: getArcScanTxUrl(config.explorerUrl, proof.txHash),
        paymentId: verifiedReceipt.payment_id,
        assetSymbol,
        paidAmount: `${formatTokenUnits(verifiedReceipt.amount, 6)} ${assetSymbol}`,
        oraclePriceUsdAtSettlement: format8DecPriceToUsd(verifiedReceipt.oracle_price_8dec),
        agent: verifiedReceipt.agent,
        merchant: verifiedReceipt.merchant,
      },
      intelligenceBrief: {
        generatedAt: new Date().toISOString(),
        network: config.network,
        chainId: config.chainId,
        oracleGuardAddress: config.oracleGuardAddress,
        consensusQuorum: "2/2 Live Providers (Arc OracleGuard)",
        feeds: {
          USDC_USD: {
            price: format8DecPriceToUsd(usdcGuarded.price),
            sources: usdcGuarded.sources_used,
            spreadBps: usdcGuarded.spread_bps,
          },
          EURC_USD: {
            price: format8DecPriceToUsd(eurcGuarded.price),
            sources: eurcGuarded.sources_used,
            spreadBps: eurcGuarded.spread_bps,
          },
          BTC_USD: {
            price: format8DecPriceToUsd(btcGuarded.price),
            sources: btcGuarded.sources_used,
            spreadBps: btcGuarded.spread_bps,
          },
        },
        summary: `Live 2-provider Arc oracle intelligence settled autonomously in ${assetSymbol} via Krest AgentVault receipt #${verifiedReceipt.payment_id}.`,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
