// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "../test/TestBase.sol";
import {IERC20} from "../src/interfaces/Interfaces.sol";
import {OracleGuard} from "../src/OracleGuard.sol";
import {KrestPriceFeed} from "../src/KrestPriceFeed.sol";
import {ArcYieldStrategy} from "../src/ArcYieldStrategy.sol";
import {AgentVault} from "../src/AgentVault.sol";
import {KrestCctpReceiver} from "../src/KrestCctpReceiver.sol";

/// @notice Deploy the complete Krest protocol suite on Circle's Arc Testnet (Chain ID 5042002):
///         - OracleGuard + dual AggregatorV3 feeds for USDC, EURC, BTC + single-feed XAU
///         - AgentVault plugged directly into Circle's LIVE Morpho Vault V2 (0xAabb...E88) for USDC auto-yield
///         - ArcYieldStrategy (ERC-4626) for EURC auto-yield
///         - KrestCctpReceiver wired to Arc's LIVE Circle CCTP V2 MessageTransmitterV2 (0xE737...E275)
contract DeployArc {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    // Circle Arc Testnet Canonical Contracts (Chain ID 5042002, CCTP Domain 26)
    address internal constant ARC_TESTNET_USDC = 0x3600000000000000000000000000000000000000;
    address internal constant ARC_TESTNET_EURC = 0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a;
    address internal constant ARC_TESTNET_MORPHO_USDC_VAULT =
        0xAabbeF1D3971c710276ed41eC791BbE14CdB8E88;
    address internal constant ARC_TESTNET_CCTP_MESSAGE_TRANSMITTER_V2 =
        0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275;

    struct Deployment {
        address oracleGuard;
        address usdcFeedPrimary;
        address usdcFeedSecondary;
        address eurcFeedPrimary;
        address eurcFeedSecondary;
        address btcFeedPrimary;
        address btcFeedSecondary;
        address xauSingleFeed;
        address usdcYieldStrategy;
        address eurcYieldStrategy;
        address agentVault;
        address cctpReceiver;
    }

    function run() external returns (Deployment memory d) {
        uint256 deployerKey = vm.envUint("KREST_DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(deployerKey);

        address usdcAddr = vm.envOr("NEXT_PUBLIC_USDC_ADDRESS", ARC_TESTNET_USDC);
        address eurcAddr = vm.envOr("NEXT_PUBLIC_EURC_ADDRESS", ARC_TESTNET_EURC);
        address morphoUsdcVault =
            vm.envOr("NEXT_PUBLIC_YIELD_STRATEGY_ADDRESS", ARC_TESTNET_MORPHO_USDC_VAULT);
        address messageTransmitter = vm.envOr(
            "NEXT_PUBLIC_CCTP_MESSAGE_TRANSMITTER_ADDRESS",
            ARC_TESTNET_CCTP_MESSAGE_TRANSMITTER_V2
        );
        address demoAgent = vm.envOr("NEXT_PUBLIC_DEMO_AGENT_ADDRESS", address(0));
        address demoMerchant = vm.envOr("NEXT_PUBLIC_DEMO_MERCHANT_ADDRESS", deployer);

        vm.startBroadcast(deployerKey);

        // 1. Deploy OracleGuard (minSources = 2, maxStaleness = 24h, maxDeviation = 250 bps)
        OracleGuard guard = new OracleGuard(deployer, 86_400, 250, 2);
        d.oracleGuard = address(guard);

        // 2. Deploy dual AggregatorV3 price feeds for USDC, EURC, BTC + single-feed XAU (quorum failure demo)
        KrestPriceFeed usdcP1 = new KrestPriceFeed(deployer, deployer, 8, "Provider-A USDC/USD", 100_000_000);
        KrestPriceFeed usdcP2 = new KrestPriceFeed(deployer, deployer, 8, "Provider-B USDC/USD", 100_020_000);
        KrestPriceFeed eurcP1 = new KrestPriceFeed(deployer, deployer, 8, "Provider-A EURC/USD", 108_450_000);
        KrestPriceFeed eurcP2 = new KrestPriceFeed(deployer, deployer, 8, "Provider-B EURC/USD", 108_520_000);
        KrestPriceFeed btcP1 = new KrestPriceFeed(deployer, deployer, 8, "Provider-A BTC/USD", 9_425_000_000_000);
        KrestPriceFeed btcP2 = new KrestPriceFeed(deployer, deployer, 8, "Provider-B BTC/USD", 9_432_000_000_000);
        KrestPriceFeed xauP1 = new KrestPriceFeed(deployer, deployer, 8, "Single-Feed XAU/USD", 265_000_000_000);

        d.usdcFeedPrimary = address(usdcP1);
        d.usdcFeedSecondary = address(usdcP2);
        d.eurcFeedPrimary = address(eurcP1);
        d.eurcFeedSecondary = address(eurcP2);
        d.btcFeedPrimary = address(btcP1);
        d.btcFeedSecondary = address(btcP2);
        d.xauSingleFeed = address(xauP1);

        address[] memory usdcFeeds = new address[](2);
        usdcFeeds[0] = address(usdcP1);
        usdcFeeds[1] = address(usdcP2);
        guard.setAssetFeeds("USDC", usdcFeeds);

        address[] memory eurcFeeds = new address[](2);
        eurcFeeds[0] = address(eurcP1);
        eurcFeeds[1] = address(eurcP2);
        guard.setAssetFeeds("EURC", eurcFeeds);

        address[] memory btcFeeds = new address[](2);
        btcFeeds[0] = address(btcP1);
        btcFeeds[1] = address(btcP2);
        guard.setAssetFeeds("BTC", btcFeeds);

        address[] memory xauFeeds = new address[](1);
        xauFeeds[0] = address(xauP1);
        guard.setAssetFeeds("XAU", xauFeeds);

        // 3. Deploy EURC ERC-4626 Yield Strategy & AgentVault
        ArcYieldStrategy eurcStrategy =
            new ArcYieldStrategy(eurcAddr, "Krest Arc EURC Yield Strategy", "kArcEURC");
        d.usdcYieldStrategy = morphoUsdcVault;
        d.eurcYieldStrategy = address(eurcStrategy);

        AgentVault vault = new AgentVault(deployer, address(guard));
        d.agentVault = address(vault);

        // 4. Bind live Circle Earn / Morpho Vault V2 for USDC AND ERC-4626 strategy for EURC
        vault.setYieldStrategy(usdcAddr, morphoUsdcVault);
        vault.setYieldStrategy(eurcAddr, address(eurcStrategy));

        // 5. Deploy KrestCctpReceiver wired to live Arc CCTP V2 MessageTransmitterV2
        KrestCctpReceiver cctpReceiver =
            new KrestCctpReceiver(messageTransmitter, usdcAddr, address(vault));
        d.cctpReceiver = address(cctpReceiver);

        // 6. Seed Demo Treasury & Agent Policy if deployer holds USDC and demoAgent is set
        if (demoAgent != address(0)) {
            address[] memory merchants = new address[](1);
            merchants[0] = demoMerchant;
            address[] memory tokens = new address[](2);
            tokens[0] = usdcAddr;
            tokens[1] = eurcAddr;

            vault.registerAgent(
                demoAgent,
                "krest_demo_agent",
                1_000_000, // 1.00 max per tx
                5_000_000, // 5.00 daily limit
                merchants,
                tokens,
                true,
                5_000_000 // $5.00 USD cap
            );

            uint256 usdcBal = IERC20(usdcAddr).balanceOf(deployer);
            if (usdcBal >= 15_000_000) {
                IERC20(usdcAddr).approve(address(vault), 14_000_000);
                // 10 USDC locked principal -> auto-deployed into live Circle Morpho Vault V2!
                vault.deposit(usdcAddr, 10_000_000, true);
                // 4 USDC spendable yield -> ready for instant 1-Click Demo bench tests
                vault.deposit(usdcAddr, 4_000_000, false);
            }
        }

        vm.stopBroadcast();
    }
}
