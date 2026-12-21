import { NextRequest, NextResponse } from "next/server";
import { isAddress, type Address } from "viem";
import {
  format8DecPriceToUsd,
  formatTokenUnits,
  getArcScanAddressUrl,
} from "krest-agent-pay";
import { getServerKrestContext } from "@/lib/server-krest";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { config, client } = getServerKrestContext();
    const ownerParam = req.nextUrl.searchParams.get("owner")?.trim() || null;
    if (ownerParam && !isAddress(ownerParam)) {
      return NextResponse.json(
        { error: "Invalid owner address. Expected a valid EVM 0x... address." },
        { status: 400 }
      );
    }
    const owner: Address = (ownerParam as Address | null) ?? config.deployerAddress;

    const [
      oracleConfig,
      vaultConfig,
      treasury,
      usdcBalances,
      eurcBalances,
      usdcStrategyId,
      eurcStrategyId,
      agentAddresses,
      receiptCount,
      receipts,
      usdcGuarded,
      eurcGuarded,
      btcGuarded,
      usdcFeeds,
      eurcFeeds,
      btcFeeds,
    ] = await Promise.all([
      client.getOracleConfig(),
      client.getVaultConfig(),
      client.getTreasury(owner),
      client.getVaultBalances(owner, config.usdcAddress),
      client.getVaultBalances(owner, config.eurcAddress),
      client.getYieldStrategy(config.usdcAddress).catch(() => null),
      client.getYieldStrategy(config.eurcAddress).catch(() => null),
      client.listAgents(owner),
      client.getReceiptCount(),
      client.listReceipts(ownerParam ? 200 : 30),
      client.getGuardedPrice("USDC").catch(() => null),
      client.getGuardedPrice("EURC").catch(() => null),
      client.getGuardedPrice("BTC").catch(() => null),
      client.getAssetFeeds("USDC").catch(() => []),
      client.getAssetFeeds("EURC").catch(() => []),
      client.getAssetFeeds("BTC").catch(() => []),
    ]);

    const [agents, usdcSecondaryFeed, eurcSecondaryFeed, btcSecondaryFeed] = await Promise.all([
      Promise.all(agentAddresses.map((addr) => client.getAgentPolicy(addr))),
      usdcFeeds[1] ? client.getFeedLatestPrice(usdcFeeds[1]) : Promise.resolve(null),
      eurcFeeds[1] ? client.getFeedLatestPrice(eurcFeeds[1]) : Promise.resolve(null),
      btcFeeds[1] ? client.getFeedLatestPrice(btcFeeds[1]) : Promise.resolve(null),
    ]);

    const enrichedReceipts = receipts
      .filter((r) => !ownerParam || r.owner.toLowerCase() === ownerParam.toLowerCase())
      .slice(0, 30)
      .map((r) => ({
        ...r,
        assetSymbol:
          r.token.toLowerCase() === config.usdcAddress.toLowerCase() ? "USDC" : "EURC",
      }));

    const usdcVolumeUnits = enrichedReceipts
      .filter((r) => r.assetSymbol === "USDC")
      .reduce((sum, r) => sum + BigInt(r.amount), 0n);
    const eurcVolumeUnits = enrichedReceipts
      .filter((r) => r.assetSymbol === "EURC")
      .reduce((sum, r) => sum + BigInt(r.amount), 0n);

    return NextResponse.json({
      network: config.network,
      chainId: config.chainId,
      rpcUrl: config.rpcUrl,
      explorerUrl: config.explorerUrl,
      contracts: {
        oracleGuardAddress: config.oracleGuardAddress,
        agentVaultAddress: config.agentVaultAddress,
        usdcYieldStrategyAddress: config.usdcYieldStrategyAddress,
        eurcYieldStrategyAddress: config.eurcYieldStrategyAddress ?? null,
        cctpReceiverAddress: config.cctpReceiverAddress ?? null,
        usdcAddress: config.usdcAddress,
        eurcAddress: config.eurcAddress,
        oracleGuardExplorerUrl: getArcScanAddressUrl(
          config.explorerUrl,
          config.oracleGuardAddress
        ),
        agentVaultExplorerUrl: getArcScanAddressUrl(
          config.explorerUrl,
          config.agentVaultAddress
        ),
        yieldStrategyExplorerUrl: getArcScanAddressUrl(
          config.explorerUrl,
          config.usdcYieldStrategyAddress
        ),
        cctpReceiverExplorerUrl: config.cctpReceiverAddress
          ? getArcScanAddressUrl(config.explorerUrl, config.cctpReceiverAddress)
          : null,
      },
      accounts: {
        deployerAddress: config.deployerAddress,
        demoAgentAddress: config.demoAgentAddress,
        demoMerchantAddress: config.demoMerchantAddress,
      },
      oracle: {
        config: oracleConfig,
        assets: [
          {
            symbol: "USDC",
            feedsCount: usdcFeeds.length,
            guarded: usdcGuarded
              ? {
                  ...usdcGuarded,
                  formattedUsd: format8DecPriceToUsd(usdcGuarded.price),
                }
              : null,
            secondaryFeed: usdcSecondaryFeed
              ? {
                  ...usdcSecondaryFeed,
                  formattedUsd: format8DecPriceToUsd(usdcSecondaryFeed.price),
                }
              : null,
          },
          {
            symbol: "EURC",
            feedsCount: eurcFeeds.length,
            guarded: eurcGuarded
              ? {
                  ...eurcGuarded,
                  formattedUsd: format8DecPriceToUsd(eurcGuarded.price),
                }
              : null,
            secondaryFeed: eurcSecondaryFeed
              ? {
                  ...eurcSecondaryFeed,
                  formattedUsd: format8DecPriceToUsd(eurcSecondaryFeed.price),
                }
              : null,
          },
          {
            symbol: "BTC",
            feedsCount: btcFeeds.length,
            guarded: btcGuarded
              ? {
                  ...btcGuarded,
                  formattedUsd: format8DecPriceToUsd(btcGuarded.price),
                }
              : null,
            secondaryFeed: btcSecondaryFeed
              ? {
                  ...btcSecondaryFeed,
                  formattedUsd: format8DecPriceToUsd(btcSecondaryFeed.price),
                }
              : null,
          },
        ],
      },
      owner,
      vault: {
        config: {
          admin: vaultConfig.admin,
          oracle_guard: vaultConfig.oracle_guard,
          paused: treasury.paused,
          guardianGuardEnabled: treasury.guardian_guard_enabled,
          guardianAddress: treasury.guardian,
          guardianNonce: treasury.guardian_nonce,
        },
        balancesByCurrency: {
          USDC: {
            tokenAddress: config.usdcAddress,
            strategyAddress: usdcStrategyId,
            strategyExplorerUrl: usdcStrategyId
              ? getArcScanAddressUrl(config.explorerUrl, usdcStrategyId)
              : null,
            ...usdcBalances,
            principalFormatted: formatTokenUnits(usdcBalances.principal_locked, 6),
            yieldFormatted: formatTokenUnits(usdcBalances.spendable_yield, 6),
            accruedFormatted: formatTokenUnits(usdcBalances.accrued_yield, 6),
            deployedFormatted: formatTokenUnits(usdcBalances.deployed_in_strategy, 6),
            totalFormatted: formatTokenUnits(usdcBalances.total_balance, 6),
          },
          EURC: {
            tokenAddress: config.eurcAddress,
            strategyAddress: eurcStrategyId,
            strategyExplorerUrl: eurcStrategyId
              ? getArcScanAddressUrl(config.explorerUrl, eurcStrategyId)
              : null,
            ...eurcBalances,
            principalFormatted: formatTokenUnits(eurcBalances.principal_locked, 6),
            yieldFormatted: formatTokenUnits(eurcBalances.spendable_yield, 6),
            accruedFormatted: formatTokenUnits(eurcBalances.accrued_yield, 6),
            deployedFormatted: formatTokenUnits(eurcBalances.deployed_in_strategy, 6),
            totalFormatted: formatTokenUnits(eurcBalances.total_balance, 6),
          },
        },
        agents,
      },
      explorer: {
        receiptCount,
        usdcVolumeUnits: usdcVolumeUnits.toString(),
        eurcVolumeUnits: eurcVolumeUnits.toString(),
        receipts: enrichedReceipts,
      },
      fetchedAtUnix: Math.floor(Date.now() / 1000),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
