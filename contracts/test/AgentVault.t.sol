// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {TestBase, MockERC20} from "./TestBase.sol";
import {OracleGuard} from "../src/OracleGuard.sol";
import {KrestPriceFeed} from "../src/KrestPriceFeed.sol";
import {ArcYieldStrategy} from "../src/ArcYieldStrategy.sol";
import {AgentVault} from "../src/AgentVault.sol";
import {KrestCctpReceiver} from "../src/KrestCctpReceiver.sol";

contract MockMessageTransmitterV2 {
    MockERC20 public immutable usdc;
    uint256 public mintAmount;

    constructor(MockERC20 usdc_, uint256 mintAmount_) {
        usdc = usdc_;
        mintAmount = mintAmount_;
    }

    function receiveMessage(bytes calldata, bytes calldata) external returns (bool) {
        usdc.mint(msg.sender, mintAmount);
        return true;
    }
}

contract AgentVaultTest is TestBase {
    address internal admin = address(0xA11CE);
    address internal ownerA = address(0x1111);
    address internal ownerB = address(0x2222);
    address internal agentA = address(0x3333);
    address internal agentB = address(0x4444);
    address internal merchant = address(0x5555);
    address internal rogueMerchant = address(0x6666);

    uint256 internal guardianPrivKey = 0xBEEF1234567890ABCDEF1234567890ABCDEF1234567890ABCDEF1234567890AB;
    address internal guardianAddr;

    MockERC20 internal usdc;
    MockERC20 internal eurc;
    OracleGuard internal guard;
    KrestPriceFeed internal usdcFeed1;
    KrestPriceFeed internal usdcFeed2;
    KrestPriceFeed internal eurcFeed1;
    KrestPriceFeed internal eurcFeed2;
    KrestPriceFeed internal xauSingleFeed;
    ArcYieldStrategy internal usdcStrategy;
    AgentVault internal vault;

    function setUp() public {
        vm.warp(1_760_000_000);
        guardianAddr = vm.addr(guardianPrivKey);

        usdc = new MockERC20("USD Coin", "USDC", 6);
        eurc = new MockERC20("Euro Coin", "EURC", 6);

        guard = new OracleGuard(admin, 3600, 250, 2);
        usdcFeed1 = new KrestPriceFeed(admin, admin, 8, "USDC-P1", 100_000_000);
        usdcFeed2 = new KrestPriceFeed(admin, admin, 8, "USDC-P2", 100_050_000);
        eurcFeed1 = new KrestPriceFeed(admin, admin, 8, "EURC-P1", 108_000_000);
        eurcFeed2 = new KrestPriceFeed(admin, admin, 8, "EURC-P2", 108_100_000);
        xauSingleFeed = new KrestPriceFeed(admin, admin, 8, "XAU-ONLY-1", 265_000_000_000);

        address[] memory usdcFeeds = new address[](2);
        usdcFeeds[0] = address(usdcFeed1);
        usdcFeeds[1] = address(usdcFeed2);

        address[] memory eurcFeeds = new address[](2);
        eurcFeeds[0] = address(eurcFeed1);
        eurcFeeds[1] = address(eurcFeed2);

        address[] memory xauFeeds = new address[](1);
        xauFeeds[0] = address(xauSingleFeed);

        vm.startPrank(admin);
        guard.setAssetFeeds("USDC", usdcFeeds);
        guard.setAssetFeeds("EURC", eurcFeeds);
        guard.setAssetFeeds("XAU", xauFeeds);
        vm.stopPrank();

        usdcStrategy = new ArcYieldStrategy(address(usdc), "Arc USDC Yield", "ayUSDC");
        vault = new AgentVault(admin, address(guard));

        usdc.mint(ownerA, 1_000_000_000); // 1,000 USDC
        usdc.mint(ownerB, 1_000_000_000);
        usdc.mint(admin, 1_000_000_000);
        eurc.mint(ownerA, 1_000_000_000);
    }

    function _setupStandardOwnerA() internal {
        address[] memory merchants = new address[](1);
        merchants[0] = merchant;
        address[] memory tokens = new address[](1);
        tokens[0] = address(usdc);

        vm.startPrank(ownerA);
        usdc.approve(address(vault), type(uint256).max);
        vault.deposit(address(usdc), 100_000_000, true); // 100 USDC locked principal
        vault.deposit(address(usdc), 10_000_000, false); // 10 USDC spendable yield
        vault.registerAgent(
            agentA,
            "research_bot",
            1_000_000, // 1.0 USDC max per tx
            3_000_000, // 3.0 USDC daily limit
            merchants,
            tokens,
            true,
            5_000_000 // $5.00 USD cap
        );
        vm.stopPrank();
    }

    function _signWithdraw(
        uint256 privKey,
        address owner,
        address token,
        address to,
        uint256 amount,
        uint64 nonce,
        uint256 deadline
    ) internal view returns (bytes memory) {
        bytes32 structHash = keccak256(
            abi.encode(
                vault.WITHDRAW_PRINCIPAL_TYPEHASH(),
                owner,
                token,
                to,
                amount,
                nonce,
                deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", vault.domainSeparator(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(privKey, digest);
        return abi.encodePacked(r, s, v);
    }

    function _signDisable(
        uint256 privKey,
        address owner,
        uint64 nonce,
        uint256 deadline
    ) internal view returns (bytes memory) {
        bytes32 structHash =
            keccak256(abi.encode(vault.DISABLE_GUARDIAN_TYPEHASH(), owner, nonce, deadline));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", vault.domainSeparator(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(privKey, digest);
        return abi.encodePacked(r, s, v);
    }

    function testAllowedX402PaymentSpendsYieldAndPreservesPrincipal() public {
        _setupStandardOwnerA();

        vm.prank(agentA);
        AgentVault.PaymentReceipt memory receipt =
            vault.executeAgentPayment(address(usdc), merchant, 250_000, "USDC", 6, "x402_01");

        assertEq(receipt.paymentId, 1);
        assertEq(receipt.owner, ownerA);
        assertEq(receipt.agent, agentA);
        assertEq(receipt.amount, 250_000);
        assertEq(usdc.balanceOf(merchant), 250_000);

        AgentVault.VaultBalances memory bal = vault.getBalances(ownerA, address(usdc));
        assertEq(bal.principalLocked, 100_000_000);
        assertEq(bal.spendableYield, 9_750_000);
    }

    function testPrincipalCannotBeSpentByAgent() public {
        address[] memory merchants = new address[](1);
        merchants[0] = merchant;
        address[] memory tokens = new address[](1);
        tokens[0] = address(usdc);

        vm.startPrank(ownerA);
        usdc.approve(address(vault), type(uint256).max);
        vault.deposit(address(usdc), 50_000_000, true); // principal only, 0 yield
        vault.registerAgent(agentA, "bot", 1_000_000, 5_000_000, merchants, tokens, true, 5_000_000);
        vm.stopPrank();

        vm.prank(agentA);
        vm.expectRevert(AgentVault.InsufficientSpendableYield.selector);
        vault.executeAgentPayment(address(usdc), merchant, 250_000, "USDC", 6, "try_p");
    }

    function testBlocksPerTxLimitExceeded() public {
        _setupStandardOwnerA();

        vm.prank(agentA);
        vm.expectRevert(AgentVault.ExceedsPerTxLimit.selector);
        vault.executeAgentPayment(address(usdc), merchant, 2_500_000, "USDC", 6, "overspend");
    }

    function testBlocksDailyLimitAndResetsAfter24h() public {
        _setupStandardOwnerA();

        vm.startPrank(agentA);
        vault.executeAgentPayment(address(usdc), merchant, 1_000_000, "USDC", 6, "tx1");
        vault.executeAgentPayment(address(usdc), merchant, 1_000_000, "USDC", 6, "tx2");
        vault.executeAgentPayment(address(usdc), merchant, 1_000_000, "USDC", 6, "tx3");

        vm.expectRevert(AgentVault.ExceedsDailyLimit.selector);
        vault.executeAgentPayment(address(usdc), merchant, 500_000, "USDC", 6, "tx4");
        vm.stopPrank();

        // Advance 24h + refresh oracle timestamps
        vm.warp(block.timestamp + 86_400);
        vm.startPrank(admin);
        usdcFeed1.updatePrice(100_000_000);
        usdcFeed2.updatePrice(100_050_000);
        vm.stopPrank();

        vm.prank(agentA);
        AgentVault.PaymentReceipt memory r =
            vault.executeAgentPayment(address(usdc), merchant, 500_000, "USDC", 6, "tx4_nextday");
        assertEq(r.paymentId, 4);
    }

    function testBlocksUnapprovedMerchantAndToken() public {
        _setupStandardOwnerA();

        vm.prank(agentA);
        vm.expectRevert(AgentVault.MerchantNotAllowed.selector);
        vault.executeAgentPayment(address(usdc), rogueMerchant, 250_000, "USDC", 6, "rogue");

        vm.prank(agentA);
        vm.expectRevert(AgentVault.TokenNotAllowed.selector);
        vault.executeAgentPayment(address(eurc), merchant, 250_000, "EURC", 6, "bad_tok");
    }

    function testBlocksWhenOracleQuorumFailsOrUsdCapExceeded() public {
        _setupStandardOwnerA();

        // XAU has only 1 feed (< minSources=2) -> OracleCheckFailed
        vm.prank(agentA);
        vm.expectRevert(AgentVault.OracleCheckFailed.selector);
        vault.executeAgentPayment(address(usdc), merchant, 250_000, "XAU", 6, "bad_orc");

        // Tight USD cap ($0.10) vs $0.25 payment -> ExceedsUsdCap
        address[] memory merchants = new address[](1);
        merchants[0] = merchant;
        address[] memory tokens = new address[](1);
        tokens[0] = address(usdc);

        vm.prank(ownerA);
        vault.registerAgent(agentA, "tight", 1_000_000, 3_000_000, merchants, tokens, true, 100_000);

        vm.prank(agentA);
        vm.expectRevert(AgentVault.ExceedsUsdCap.selector);
        vault.executeAgentPayment(address(usdc), merchant, 250_000, "USDC", 6, "usd_cap");
    }

    function testKillSwitchFreezeAndVaultPause() public {
        _setupStandardOwnerA();

        vm.prank(ownerA);
        vault.setAgentFrozen(agentA, true);

        vm.prank(agentA);
        vm.expectRevert(AgentVault.AgentFrozen.selector);
        vault.executeAgentPayment(address(usdc), merchant, 250_000, "USDC", 6, "frozen");

        vm.startPrank(ownerA);
        vault.setAgentFrozen(agentA, false);
        vault.setPaused(true);
        vm.stopPrank();

        vm.prank(agentA);
        vm.expectRevert(AgentVault.VaultPaused.selector);
        vault.executeAgentPayment(address(usdc), merchant, 250_000, "USDC", 6, "paused");
    }

    function testTwoOwnersHaveIsolatedTreasuriesAndAgents() public {
        _setupStandardOwnerA();

        address[] memory merchants = new address[](1);
        merchants[0] = merchant;
        address[] memory tokens = new address[](1);
        tokens[0] = address(usdc);

        vm.startPrank(ownerB);
        usdc.approve(address(vault), type(uint256).max);
        vault.deposit(address(usdc), 5_000_000, false); // 5 USDC yield for ownerB
        vault.registerAgent(agentB, "botB", 2_000_000, 5_000_000, merchants, tokens, true, 5_000_000);
        vm.stopPrank();

        vm.prank(agentB);
        vault.executeAgentPayment(address(usdc), merchant, 1_000_000, "USDC", 6, "b_pay");

        assertEq(vault.getBalances(ownerA, address(usdc)).spendableYield, 10_000_000);
        assertEq(vault.getBalances(ownerB, address(usdc)).spendableYield, 4_000_000);
    }

    function testAgentKeyCannotBeHijackedByAnotherOwner() public {
        _setupStandardOwnerA();

        address[] memory merchants = new address[](1);
        merchants[0] = merchant;
        address[] memory tokens = new address[](1);
        tokens[0] = address(usdc);

        vm.prank(ownerB);
        vm.expectRevert(AgentVault.AgentOwnedByAnotherTreasury.selector);
        vault.registerAgent(agentA, "hijack", 1_000_000, 3_000_000, merchants, tokens, true, 5_000_000);
    }

    function testPrincipalAutoDeploysToErc4626AndHarvestsRealYieldForAgent() public {
        vm.prank(admin);
        vault.setYieldStrategy(address(usdc), address(usdcStrategy));

        vm.startPrank(ownerA);
        usdc.approve(address(vault), type(uint256).max);
        vault.deposit(address(usdc), 100_000_000, true); // 100 USDC -> auto-deployed to ERC-4626
        vm.stopPrank();

        AgentVault.VaultBalances memory beforeBal = vault.getBalances(ownerA, address(usdc));
        assertEq(beforeBal.principalLocked, 100_000_000);
        assertEq(beforeBal.deployedInStrategy, 100_000_000);
        assertEq(beforeBal.accruedYield, 0);

        // Admin funds real USDC yield into the ERC-4626 strategy (streaming over 10 days)
        vm.startPrank(admin);
        usdc.approve(address(usdcStrategy), 10_000_000);
        usdcStrategy.fundYield(10_000_000, 10 days);
        vm.stopPrank();

        // Advance 5 days -> 5 USDC yield vested!
        vm.warp(block.timestamp + 5 days);

        AgentVault.VaultBalances memory midBal = vault.getBalances(ownerA, address(usdc));
        assertEq(midBal.accruedYield, 5_000_000);

        // Harvest accrued yield straight into ownerA's spendableYield
        vm.prank(ownerA);
        AgentVault.VaultBalances memory afterHarvest = vault.harvestStrategyYield(address(usdc));
        assertEq(afterHarvest.principalLocked, 100_000_000);
        assertEq(afterHarvest.spendableYield, 5_000_000);
        assertEq(afterHarvest.accruedYield, 0);

        // OwnerA withdraws principal cleanly back to wallet
        uint256 walletBefore = usdc.balanceOf(ownerA);
        vm.prank(ownerA);
        vault.withdrawOwner(address(usdc), ownerA, 100_000_000, true);
        assertEq(usdc.balanceOf(ownerA) - walletBefore, 100_000_000);
    }

    function testMultiUserErc4626YieldIsolation() public {
        vm.prank(admin);
        vault.setYieldStrategy(address(usdc), address(usdcStrategy));

        vm.startPrank(ownerA);
        usdc.approve(address(vault), type(uint256).max);
        vault.deposit(address(usdc), 100_000_000, true);
        vm.stopPrank();

        vm.startPrank(ownerB);
        usdc.approve(address(vault), type(uint256).max);
        vault.deposit(address(usdc), 100_000_000, true);
        vm.stopPrank();

        // Instant yield of 10 USDC split 50/50 between ownerA and ownerB
        vm.startPrank(admin);
        usdc.approve(address(usdcStrategy), 10_000_000);
        usdcStrategy.fundYield(10_000_000, 0);
        vm.stopPrank();

        assertEq(vault.getBalances(ownerA, address(usdc)).accruedYield, 5_000_000);
        assertEq(vault.getBalances(ownerB, address(usdc)).accruedYield, 5_000_000);

        vm.prank(ownerA);
        vault.harvestStrategyYield(address(usdc));

        // Harvesting ownerA must NOT dilute ownerB's principal or accrued yield
        assertEq(vault.getBalances(ownerB, address(usdc)).principalLocked, 100_000_000);
        assertGt(vault.getBalances(ownerB, address(usdc)).accruedYield, 4_999_990);
    }

    function testGuardianGuardProtectsPrincipalWithEip712Signature() public {
        _setupStandardOwnerA();

        vm.prank(ownerA);
        vault.enableGuardianGuard(guardianAddr);

        // Standard withdrawOwner for principal MUST revert while Guardian Guard is active
        vm.prank(ownerA);
        vm.expectRevert(AgentVault.GuardianGuardActive.selector);
        vault.withdrawOwner(address(usdc), ownerA, 10_000_000, true);

        // Spendable yield withdrawal still works without guardian co-sig
        vm.prank(ownerA);
        vault.withdrawOwner(address(usdc), ownerA, 1_000_000, false);

        // Hybrid co-signed withdrawal succeeds
        uint256 deadline = block.timestamp + 600;
        bytes memory sig =
            _signWithdraw(guardianPrivKey, ownerA, address(usdc), ownerA, 25_000_000, 0, deadline);

        uint256 beforeBal = usdc.balanceOf(ownerA);
        vm.prank(ownerA);
        vault.withdrawPrincipalGuarded(address(usdc), ownerA, 25_000_000, deadline, sig);
        assertEq(usdc.balanceOf(ownerA) - beforeBal, 25_000_000);
        assertEq(vault.getTreasury(ownerA).guardianNonce, 1);

        // Replay of the exact same signature MUST fail (nonce incremented)
        vm.prank(ownerA);
        vm.expectRevert(AgentVault.InvalidGuardianSignature.selector);
        vault.withdrawPrincipalGuarded(address(usdc), ownerA, 25_000_000, deadline, sig);
    }

    function testGuardianGuardCannotBeDisabledWithoutGuardianSignature() public {
        _setupStandardOwnerA();

        vm.prank(ownerA);
        vault.enableGuardianGuard(guardianAddr);

        uint256 wrongPrivKey = 0x123456;
        uint256 deadline = block.timestamp + 600;
        bytes memory badSig = _signDisable(wrongPrivKey, ownerA, 0, deadline);

        vm.prank(ownerA);
        vm.expectRevert(AgentVault.InvalidGuardianSignature.selector);
        vault.disableGuardianGuard(deadline, badSig);

        // Valid guardian signature disables guard cleanly
        bytes memory goodSig = _signDisable(guardianPrivKey, ownerA, 0, deadline);
        vm.prank(ownerA);
        vault.disableGuardianGuard(deadline, goodSig);
        assertEq(vault.getTreasury(ownerA).guardianGuardEnabled, false);
        assertEq(vault.getTreasury(ownerA).guardianNonce, 1);

        // Now standard principal withdrawal works again
        vm.prank(ownerA);
        vault.withdrawOwner(address(usdc), ownerA, 10_000_000, true);
    }

    function testCctpReceiverAtomicallyMintsAndAutoDeploysIntoYieldPool() public {
        vm.prank(admin);
        vault.setYieldStrategy(address(usdc), address(usdcStrategy));

        MockMessageTransmitterV2 transmitter = new MockMessageTransmitterV2(usdc, 25_000_000);
        KrestCctpReceiver receiver =
            new KrestCctpReceiver(address(transmitter), address(usdc), address(vault));

        // Anyone relays the signed Circle Iris CCTP V2 attestation on Arc -> 25 USDC lands directly
        // in ownerB's locked principal AND auto-deploys into the ERC-4626 yield pool in 1 tx!
        uint256 received = receiver.relayAndDeposit(hex"1234", hex"5678", ownerB, true);
        assertEq(received, 25_000_000);

        AgentVault.VaultBalances memory bal = vault.getBalances(ownerB, address(usdc));
        assertEq(bal.principalLocked, 25_000_000);
        assertEq(bal.deployedInStrategy, 25_000_000);
        assertEq(bal.spendableYield, 0);
    }
}
