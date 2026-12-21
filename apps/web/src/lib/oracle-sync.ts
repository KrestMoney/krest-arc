import type { Address, Hex } from "viem";
import { AGGREGATOR_V3_ABI, privateKeySigner } from "krest-agent-pay";
import { getOwnerPrivateKey, getServerKrestContext } from "@/lib/server-krest";

interface DualMarketQuotes {
  USDC: { provider1: number; provider2: number };
  EURC: { provider1: number; provider2: number };
  BTC: { provider1: number; provider2: number };
}

function to8Dec(priceUsd: number): bigint {
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
    throw new Error(`Invalid market price: ${priceUsd}`);
  }
  return BigInt(Math.round(priceUsd * 1e8));
}

async function fetchCoinbaseSpot(pair: string): Promise<number> {
  const res = await fetch(`https://api.coinbase.com/v2/prices/${pair}/spot`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Coinbase ${pair} HTTP ${res.status}`);
  const data = (await res.json()) as { data?: { amount?: string } };
  const val = Number(data.data?.amount);
  if (!Number.isFinite(val) || val <= 0) {
    throw new Error(`Invalid Coinbase ${pair} amount`);
  }
  return val;
}

async function fetchSecondaryPrices(): Promise<{ USDC: number; EURC: number; BTC: number }> {
  try {
    const res = await fetch(
      "https://api.kraken.com/0/public/Ticker?pair=USDCUSD,ZEURZUSD,XXBTZUSD",
      { cache: "no-store" }
    );
    if (res.ok) {
      const data = (await res.json()) as {
        result?: Record<string, { c?: string[] }>;
      };
      const r = data.result ?? {};
      const usdc = Number(r.USDCUSD?.c?.[0]);
      const eur = Number((r.ZEURZUSD ?? r.EURUSD)?.c?.[0]);
      const btc = Number((r.XXBTZUSD ?? r.XBTUSD)?.c?.[0]);
      if (usdc > 0 && eur > 0 && btc > 0) {
        return { USDC: usdc, EURC: eur, BTC: btc };
      }
    }
  } catch {
    // fallback to CoinGecko below
  }

  const cg = await fetch(
    "https://api.coingecko.com/api/v3/simple/price?ids=usd-coin,euro-coin,bitcoin&vs_currencies=usd",
    { cache: "no-store" }
  );
  if (!cg.ok) throw new Error(`CoinGecko HTTP ${cg.status}`);
  const cgData = (await cg.json()) as {
    "usd-coin"?: { usd?: number };
    "euro-coin"?: { usd?: number };
    bitcoin?: { usd?: number };
  };
  const usdc = Number(cgData["usd-coin"]?.usd);
  const eurc = Number(cgData["euro-coin"]?.usd);
  const btc = Number(cgData.bitcoin?.usd);
  if (!(usdc > 0 && eurc > 0 && btc > 0)) {
    throw new Error("Secondary oracle providers returned invalid prices.");
  }
  return { USDC: usdc, EURC: eurc, BTC: btc };
}

async function fetchLiveQuotes(): Promise<DualMarketQuotes> {
  const [cbUsdc, cbEur, cbBtc, sec] = await Promise.all([
    fetchCoinbaseSpot("USDC-USD"),
    fetchCoinbaseSpot("EUR-USD"),
    fetchCoinbaseSpot("BTC-USD"),
    fetchSecondaryPrices(),
  ]);
  return {
    USDC: { provider1: cbUsdc, provider2: sec.USDC },
    EURC: { provider1: cbEur, provider2: sec.EURC },
    BTC: { provider1: cbBtc, provider2: sec.BTC },
  };
}

export async function syncLiveOraclesOnArc(): Promise<{
  syncedAt: string;
  providers: { primary: string; secondary: string };
  updates: Array<{
    symbol: string;
    feed: Address;
    provider: string;
    priceUsd: number;
    txHash: Hex;
  }>;
}> {
  const { config, client } = getServerKrestContext();
  const signer = privateKeySigner(getOwnerPrivateKey(), config);

  const [quotes, usdcFeeds, eurcFeeds, btcFeeds] = await Promise.all([
    fetchLiveQuotes(),
    client.getAssetFeeds("USDC"),
    client.getAssetFeeds("EURC"),
    client.getAssetFeeds("BTC"),
  ]);

  const tasks: Array<{
    symbol: "USDC" | "EURC" | "BTC";
    feed: Address;
    provider: string;
    priceUsd: number;
  }> = [];

  const feedMap: Record<"USDC" | "EURC" | "BTC", Address[]> = {
    USDC: usdcFeeds,
    EURC: eurcFeeds,
    BTC: btcFeeds,
  };

  for (const sym of ["USDC", "EURC", "BTC"] as const) {
    const feeds = feedMap[sym];
    if (feeds[0]) {
      tasks.push({
        symbol: sym,
        feed: feeds[0],
        provider: "Coinbase Spot",
        priceUsd: quotes[sym].provider1,
      });
    }
    if (feeds[1]) {
      tasks.push({
        symbol: sym,
        feed: feeds[1],
        provider: "Kraken / CoinGecko",
        priceUsd: quotes[sym].provider2,
      });
    }
  }

  const updates: Array<{
    symbol: string;
    feed: Address;
    provider: string;
    priceUsd: number;
    txHash: Hex;
  }> = [];

  for (const t of tasks) {
    const { request } = await client.publicClient.simulateContract({
      address: t.feed,
      abi: AGGREGATOR_V3_ABI,
      functionName: "updatePrice",
      args: [to8Dec(t.priceUsd)],
      account: signer.walletClient.account ?? signer.address,
    });
    const txHash = await signer.walletClient.writeContract(request);
    await client.publicClient.waitForTransactionReceipt({ hash: txHash });
    updates.push({ ...t, txHash });
  }

  return {
    syncedAt: new Date().toISOString(),
    providers: { primary: "Coinbase Spot", secondary: "Kraken / CoinGecko" },
    updates,
  };
}
