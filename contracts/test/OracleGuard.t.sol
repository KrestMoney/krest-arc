// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {TestBase} from "./TestBase.sol";
import {OracleGuard} from "../src/OracleGuard.sol";
import {KrestPriceFeed} from "../src/KrestPriceFeed.sol";
import {IAggregatorV3, GuardedPrice} from "../src/interfaces/Interfaces.sol";

contract RevertingFeed is IAggregatorV3 {
    function decimals() external pure override returns (uint8) {
        revert("DOWN");
    }

    function description() external pure override returns (string memory) {
        return "BROKEN";
    }

    function latestRoundData()
        external
        pure
        override
        returns (uint80, int256, uint256, uint256, uint80)
    {
        revert("DOWN");
    }
}

contract NegativePriceFeed is IAggregatorV3 {
    int256 public answer;

    constructor(int256 ans) {
        answer = ans;
    }

    function decimals() external pure override returns (uint8) {
        return 8;
    }

    function description() external pure override returns (string memory) {
        return "BAD";
    }

    function latestRoundData()
        external
        view
        override
        returns (uint80, int256, uint256, uint256, uint80)
    {
        return (1, answer, block.timestamp, block.timestamp, 1);
    }
}

contract OracleGuardTest is TestBase {
    address internal admin = address(0xA11CE);
    address internal attacker = address(0xBAD);
    OracleGuard internal guard;

    function setUp() public {
        vm.warp(1_760_000_000);
        guard = new OracleGuard(admin, 3600, 250, 2);
    }

    function testMixedDecimalMedianThreeFeeds() public {
        KrestPriceFeed f6 = new KrestPriceFeed(admin, admin, 6, "USDC-P1", 1_000_000); // $1.0000
        KrestPriceFeed f8 = new KrestPriceFeed(admin, admin, 8, "USDC-P2", 100_200_000); // $1.0020
        KrestPriceFeed f18 =
            new KrestPriceFeed(admin, admin, 18, "USDC-P3", 999_000_000_000_000_000); // $0.9990

        address[] memory feeds = new address[](3);
        feeds[0] = address(f6);
        feeds[1] = address(f8);
        feeds[2] = address(f18);

        vm.prank(admin);
        guard.setAssetFeeds("USDC", feeds);

        GuardedPrice memory gp = guard.getGuardedPrice("USDC");
        assertEq(gp.price, 100_000_000); // median = $1.0000 in 8 dec
        assertEq(gp.decimals, 8);
        assertEq(gp.sourcesUsed, 3);
        assertEq(gp.spreadBps, 30); // (1.002 - 0.999) / 1.000 = 0.003 = 30 bps
    }

    function testIgnoresSingleStaleFeedWhenQuorumMet() public {
        KrestPriceFeed f1 = new KrestPriceFeed(admin, admin, 8, "BTC-P1", 9_500_000_000_000);
        KrestPriceFeed f2 = new KrestPriceFeed(admin, admin, 8, "BTC-P2", 9_520_000_000_000);
        KrestPriceFeed stale = new KrestPriceFeed(admin, admin, 8, "BTC-STALE", 5_000_000_000_000);

        vm.prank(admin);
        stale.updatePriceWithTimestamp(5_000_000_000_000, block.timestamp - 5000);

        address[] memory feeds = new address[](3);
        feeds[0] = address(f1);
        feeds[1] = address(f2);
        feeds[2] = address(stale);

        vm.prank(admin);
        guard.setAssetFeeds("BTC", feeds);

        GuardedPrice memory gp = guard.getGuardedPrice("BTC");
        assertEq(gp.sourcesUsed, 2);
        assertEq(gp.price, 9_510_000_000_000);
    }

    function testRejectsInsufficientFreshSources() public {
        KrestPriceFeed f1 = new KrestPriceFeed(admin, admin, 8, "EURC-P1", 108_000_000);
        KrestPriceFeed stale = new KrestPriceFeed(admin, admin, 8, "EURC-STALE", 108_000_000);

        vm.prank(admin);
        stale.updatePriceWithTimestamp(108_000_000, block.timestamp - 7200);

        address[] memory feeds = new address[](2);
        feeds[0] = address(f1);
        feeds[1] = address(stale);

        vm.prank(admin);
        guard.setAssetFeeds("EURC", feeds);

        vm.expectRevert(OracleGuard.InsufficientFreshSources.selector);
        guard.getGuardedPrice("EURC");
    }

    function testRejectsExcessivePriceDeviation() public {
        KrestPriceFeed f1 = new KrestPriceFeed(admin, admin, 8, "EURC-P1", 100_000_000);
        KrestPriceFeed f2 = new KrestPriceFeed(admin, admin, 8, "EURC-P2", 110_000_000); // > 250 bps

        address[] memory feeds = new address[](2);
        feeds[0] = address(f1);
        feeds[1] = address(f2);

        vm.prank(admin);
        guard.setAssetFeeds("EURC", feeds);

        vm.expectRevert(OracleGuard.PriceDeviationExceeded.selector);
        guard.getGuardedPrice("EURC");
    }

    function testRejectsZeroAndNegativePrices() public {
        NegativePriceFeed zeroFeed = new NegativePriceFeed(0);
        NegativePriceFeed negFeed = new NegativePriceFeed(-100);

        address[] memory feeds = new address[](2);
        feeds[0] = address(zeroFeed);
        feeds[1] = address(negFeed);

        vm.prank(admin);
        guard.setAssetFeeds("BAD", feeds);

        vm.expectRevert(OracleGuard.InsufficientFreshSources.selector);
        guard.getGuardedPrice("BAD");
    }

    function testNonAdminCannotSetFeeds() public {
        address[] memory feeds = new address[](0);
        vm.prank(attacker);
        vm.expectRevert(OracleGuard.NotAdmin.selector);
        guard.setAssetFeeds("USDC", feeds);
    }

    function testUsdValue6DecConversion() public {
        KrestPriceFeed f1 = new KrestPriceFeed(admin, admin, 8, "EURC-P1", 108_000_000); // $1.08
        KrestPriceFeed f2 = new KrestPriceFeed(admin, admin, 8, "EURC-P2", 108_000_000);

        address[] memory feeds = new address[](2);
        feeds[0] = address(f1);
        feeds[1] = address(f2);

        vm.prank(admin);
        guard.setAssetFeeds("EURC", feeds);

        // 2.5 EURC (6 dec = 2_500_000) * $1.08 = $2.70 (6 dec = 2_700_000)
        uint256 usdVal = guard.usdValue6Dec("EURC", 2_500_000, 6);
        assertEq(usdVal, 2_700_000);
    }

    function testIgnoresRevertingFeedWhenQuorumMet() public {
        KrestPriceFeed f1 = new KrestPriceFeed(admin, admin, 8, "USDC-P1", 100_000_000);
        KrestPriceFeed f2 = new KrestPriceFeed(admin, admin, 8, "USDC-P2", 100_000_000);
        RevertingFeed bad = new RevertingFeed();

        address[] memory feeds = new address[](3);
        feeds[0] = address(f1);
        feeds[1] = address(bad);
        feeds[2] = address(f2);

        vm.prank(admin);
        guard.setAssetFeeds("USDC", feeds);

        GuardedPrice memory gp = guard.getGuardedPrice("USDC");
        assertEq(gp.sourcesUsed, 2);
        assertEq(gp.price, 100_000_000);
    }
}
