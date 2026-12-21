// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20, IERC4626, IOracleGuard, GuardedPrice} from "./interfaces/Interfaces.sol";

/// @title Krest AgentVault (Arc EVM Edition)
/// @notice Multi-user autonomous AI agent treasury with:
///         1. Isolated per-owner principal vs spendable yield accounting.
///         2. Pluggable ERC-4626 auto-yield strategies (USDC / EURC / USYC-compatible).
///         3. Per-agent spending firewall (per-tx cap, rolling 24h cap, USD cap via multi-oracle guard,
///            merchant & token allowlists, 1-click freeze, owner pause).
///         4. Optional Hybrid EIP-712 Guardian Principal Guard (secondary co-signer key required for
///            locked principal withdrawals and disabling the guard, with anti-replay nonces).
contract AgentVault {
    uint64 public constant SECONDS_PER_DAY = 86_400;

    // EIP-712 Typehashes
    bytes32 private constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant NAME_HASH = keccak256("KrestAgentVault");
    bytes32 private constant VERSION_HASH = keccak256("1");
    bytes32 public constant WITHDRAW_PRINCIPAL_TYPEHASH = keccak256(
        "WithdrawPrincipal(address owner,address token,address to,uint256 amount,uint64 nonce,uint256 deadline)"
    );
    bytes32 public constant DISABLE_GUARDIAN_TYPEHASH =
        keccak256("DisableGuardian(address owner,uint64 nonce,uint256 deadline)");

    // Half secp256k1 order for ECDSA malleability protection
    uint256 private constant HALF_SECP256K1_N =
        0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    // Custom errors (numbered 1..25 in SDK errors.ts to mirror Krest error catalog)
    error NotAdmin();
    error VaultPaused();
    error AgentNotFound();
    error AgentFrozen();
    error InvalidAmount();
    error InvalidPolicy();
    error TokenNotAllowed();
    error MerchantNotAllowed();
    error ExceedsPerTxLimit();
    error ExceedsDailyLimit();
    error ExceedsUsdCap();
    error OracleCheckFailed();
    error InsufficientSpendableYield();
    error InsufficientPrincipal();
    error AgentOwnedByAnotherTreasury();
    error GuardianGuardActive();
    error GuardianGuardNotEnabled();
    error GuardianGuardAlreadyEnabled();
    error InvalidGuardianSignature();
    error InvalidGuardianAddress();
    error SignatureExpired();
    error InvalidStrategy();
    error StrategyNotConfigured();
    error NoAccruedYield();
    error StrategyLockedWithFunds();
    error TransferFailed();
    error ReentrancyDetected();

    struct VaultConfig {
        address admin;
        address oracleGuard;
    }

    struct TreasuryState {
        bool paused;
        address guardian;
        uint64 guardianNonce;
    }

    struct TreasuryView {
        bool paused;
        bool guardianGuardEnabled;
        address guardian;
        uint64 guardianNonce;
    }

    struct VaultBalances {
        uint256 principalLocked;
        uint256 spendableYield;
        uint256 accruedYield;
        uint256 deployedInStrategy;
        uint256 totalBalance;
    }

    struct AgentPolicy {
        address owner;
        string label;
        uint256 maxPerTx;
        uint256 dailyLimit;
        uint64 windowStart;
        uint256 spentInWindow;
        address[] allowedMerchants;
        address[] allowedTokens;
        bool requireOracleGuard;
        uint256 maxUsdPerTx6Dec;
        bool frozen;
        uint256 totalSpent;
        uint64 txCount;
    }

    struct PaymentReceipt {
        uint64 paymentId;
        address owner;
        address agent;
        address merchant;
        address token;
        uint256 amount;
        string paymentRef;
        uint256 oraclePrice8Dec;
        uint64 timestamp;
    }

    event KrestPaid(
        uint64 indexed paymentId,
        address indexed owner,
        address indexed agent,
        address merchant,
        address token,
        uint256 amount,
        string paymentRef,
        uint256 oraclePrice8Dec
    );
    event Deposited(address indexed owner, address indexed token, uint256 amount, bool lockAsPrincipal);
    event YieldHarvested(address indexed owner, address indexed token, uint256 amount);
    event Withdrawn(address indexed owner, address indexed token, address to, uint256 amount, bool fromPrincipal);
    event GuardianGuardEnabled(address indexed owner, address indexed guardian);
    event GuardianGuardDisabled(address indexed owner, uint64 newNonce);
    event AgentRegistered(address indexed owner, address indexed agent, string label);
    event AgentFrozenChanged(address indexed owner, address indexed agent, bool frozen);
    event AgentRevoked(address indexed owner, address indexed agent);
    event YieldStrategySet(address indexed token, address indexed strategy);

    VaultConfig private _config;
    uint64 private _receiptCount;
    uint256 private _reentrancyLock = 1;

    mapping(uint64 => PaymentReceipt) private _receipts;
    mapping(address => TreasuryState) private _treasuries;
    mapping(address => mapping(address => uint256)) private _principal;
    mapping(address => mapping(address => uint256)) private _yield;
    mapping(address => AgentPolicy) private _agents;
    mapping(address => address[]) private _ownerAgents;

    // ERC-4626 auto-yield strategy tracking per token
    mapping(address => address) private _yieldStrategies;
    mapping(address => uint256) private _totalYieldShares;
    mapping(address => mapping(address => uint256)) private _ownerYieldShares;

    modifier nonReentrant() {
        if (_reentrancyLock != 1) revert ReentrancyDetected();
        _reentrancyLock = 2;
        _;
        _reentrancyLock = 1;
    }

    modifier onlyAdmin() {
        if (msg.sender != _config.admin) revert NotAdmin();
        _;
    }

    constructor(address admin_, address oracleGuard_) {
        if (admin_ == address(0) || oracleGuard_ == address(0)) revert InvalidPolicy();
        _config = VaultConfig({admin: admin_, oracleGuard: oracleGuard_});
    }

    function getConfig() external view returns (VaultConfig memory) {
        return _config;
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(
            abi.encode(EIP712_DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this))
        );
    }

    function setOracleGuard(address oracleGuard_) external onlyAdmin {
        if (oracleGuard_ == address(0)) revert InvalidPolicy();
        _config.oracleGuard = oracleGuard_;
    }

    /// @notice Bind an ERC-4626 yield strategy to a token. Once bound, locked principal deposits
    ///         automatically deploy into the strategy. Cannot be swapped while funds are deployed.
    function setYieldStrategy(address token, address strategy) external onlyAdmin {
        if (_totalYieldShares[token] > 0) revert StrategyLockedWithFunds();
        if (strategy == address(0)) revert InvalidStrategy();

        address stratAsset;
        try IERC4626(strategy).asset() returns (address a) {
            stratAsset = a;
        } catch {
            revert InvalidStrategy();
        }
        if (stratAsset != token) revert InvalidStrategy();

        _yieldStrategies[token] = strategy;
        emit YieldStrategySet(token, strategy);
    }

    function getYieldStrategy(address token) external view returns (address) {
        return _yieldStrategies[token];
    }

    // ------------------------------------------------------------------
    // Treasury controls (each wallet controls strictly its own treasury)
    // ------------------------------------------------------------------

    function setPaused(bool paused_) external {
        _treasuries[msg.sender].paused = paused_;
    }

    function getTreasury(address owner) external view returns (TreasuryView memory) {
        TreasuryState storage t = _treasuries[owner];
        return TreasuryView({
            paused: t.paused,
            guardianGuardEnabled: t.guardian != address(0),
            guardian: t.guardian,
            guardianNonce: t.guardianNonce
        });
    }

    /// @notice Deposit tokens as locked principal (auto-deployed into ERC-4626 yield strategy if set)
    ///         or directly into spendable yield budget for AI agents.
    function deposit(
        address token,
        uint256 amount,
        bool lockAsPrincipal
    ) public returns (VaultBalances memory) {
        return depositFor(msg.sender, token, amount, lockAsPrincipal);
    }

    /// @notice Deposit tokens on behalf of `beneficiary` (used by `deposit()` and atomic cross-chain
    ///         receivers such as `KrestCctpReceiver` so bridged USDC lands straight into the yield pool).
    function depositFor(
        address beneficiary,
        address token,
        uint256 amount,
        bool lockAsPrincipal
    ) public nonReentrant returns (VaultBalances memory) {
        if (amount == 0 || beneficiary == address(0)) revert InvalidAmount();
        address payer = msg.sender;
        IERC20 erc20 = IERC20(token);

        if (lockAsPrincipal) {
            address strategyAddr = _yieldStrategies[token];
            if (strategyAddr != address(0)) {
                _safeTransferFrom(erc20, payer, address(this), amount);

                IERC4626 strat = IERC4626(strategyAddr);
                uint256 prevVaultAssets = _vaultStrategyAssets(strat);

                _safeApprove(erc20, strategyAddr, amount);
                strat.deposit(amount, address(this));
                _safeApprove(erc20, strategyAddr, 0);

                uint256 newVaultAssets = _vaultStrategyAssets(strat);
                if (newVaultAssets <= prevVaultAssets) revert InvalidAmount();
                uint256 netDeployed = newVaultAssets - prevVaultAssets;

                uint256 totalShares = _totalYieldShares[token];
                uint256 sharesMinted = (totalShares == 0 || prevVaultAssets == 0)
                    ? netDeployed
                    : (netDeployed * totalShares) / prevVaultAssets;
                if (sharesMinted == 0) revert InvalidAmount();

                _totalYieldShares[token] = totalShares + sharesMinted;
                _ownerYieldShares[beneficiary][token] += sharesMinted;
                _principal[beneficiary][token] += netDeployed;
            } else {
                _safeTransferFrom(erc20, payer, address(this), amount);
                _principal[beneficiary][token] += amount;
            }
        } else {
            _safeTransferFrom(erc20, payer, address(this), amount);
            _yield[beneficiary][token] += amount;
        }

        emit Deposited(beneficiary, token, amount, lockAsPrincipal);
        return getBalances(beneficiary, token);
    }

    /// @notice Top up spendable yield directly from the owner's wallet.
    function harvestYield(address token, uint256 amount) external returns (VaultBalances memory) {
        return deposit(token, amount, false);
    }

    /// @notice Harvest real accrued yield earned inside the token's ERC-4626 strategy directly
    ///         into the owner's `spendableYield` pool while principal remains locked.
    function harvestStrategyYield(address token) external nonReentrant returns (VaultBalances memory) {
        address owner = msg.sender;
        address strategyAddr = _yieldStrategies[token];
        if (strategyAddr == address(0)) revert StrategyNotConfigured();

        uint256 totalShares = _totalYieldShares[token];
        uint256 ownerShares = _ownerYieldShares[owner][token];
        if (ownerShares == 0 || totalShares == 0) revert NoAccruedYield();

        IERC4626 strat = IERC4626(strategyAddr);
        uint256 vaultStratAssets = _vaultStrategyAssets(strat);
        if (vaultStratAssets == 0) revert NoAccruedYield();

        uint256 ownerValue = (ownerShares * vaultStratAssets) / totalShares;
        uint256 principalLocked = _principal[owner][token];
        if (ownerValue <= principalLocked) revert NoAccruedYield();

        uint256 accrued = ownerValue - principalLocked;

        // Ceiling division ensures harvesting never dilutes other depositors' share value.
        uint256 sharesToBurn = (accrued * totalShares + vaultStratAssets - 1) / vaultStratAssets;
        if (sharesToBurn >= ownerShares && principalLocked > 0) {
            sharesToBurn = ownerShares - 1;
        }
        if (sharesToBurn == 0) revert NoAccruedYield();

        IERC20 erc20 = IERC20(token);
        uint256 balBefore = erc20.balanceOf(address(this));
        strat.withdraw(accrued, address(this), address(this));
        uint256 balAfter = erc20.balanceOf(address(this));
        if (balAfter <= balBefore) revert NoAccruedYield();
        uint256 received = balAfter - balBefore;

        _ownerYieldShares[owner][token] = ownerShares - sharesToBurn;
        _totalYieldShares[token] = totalShares - sharesToBurn;
        _yield[owner][token] += received;

        emit YieldHarvested(owner, token, received);
        return getBalances(owner, token);
    }

    /// @notice Owner withdrawal. Spendable yield can always be withdrawn by the owner.
    ///         Locked principal is blocked here while the EIP-712 Guardian Guard is active
    ///         and must use `withdrawPrincipalGuarded`.
    function withdrawOwner(
        address token,
        address to,
        uint256 amount,
        bool fromPrincipal
    ) external nonReentrant returns (VaultBalances memory) {
        if (amount == 0 || to == address(0)) revert InvalidAmount();
        address owner = msg.sender;

        if (fromPrincipal && _treasuries[owner].guardian != address(0)) {
            revert GuardianGuardActive();
        }

        _debitAndSend(owner, token, to, amount, fromPrincipal);
        emit Withdrawn(owner, token, to, amount, fromPrincipal);
        return getBalances(owner, token);
    }

    function getBalances(address owner, address token) public view returns (VaultBalances memory) {
        uint256 principalLocked = _principal[owner][token];
        uint256 spendableYield = _yield[owner][token];
        (uint256 deployedInStrategy, uint256 accruedYield) =
            _ownerStrategyPosition(owner, token, principalLocked);
        return VaultBalances({
            principalLocked: principalLocked,
            spendableYield: spendableYield,
            accruedYield: accruedYield,
            deployedInStrategy: deployedInStrategy,
            totalBalance: principalLocked + spendableYield + accruedYield
        });
    }

    // ------------------------------------------------------------------
    // Hybrid EIP-712 Guardian Principal Guard
    // ------------------------------------------------------------------

    /// @notice Bind a secondary EIP-712 guardian co-signer key to this treasury.
    ///         Once enabled, locked principal can only leave via `withdrawPrincipalGuarded`,
    ///         requiring BOTH owner tx auth AND a valid EIP-712 signature from `guardian`.
    function enableGuardianGuard(address guardian) external {
        if (guardian == address(0) || guardian == msg.sender) revert InvalidGuardianAddress();
        TreasuryState storage t = _treasuries[msg.sender];
        if (t.guardian != address(0)) revert GuardianGuardAlreadyEnabled();
        t.guardian = guardian;
        emit GuardianGuardEnabled(msg.sender, guardian);
    }

    /// @notice Disabling the guard also demands a valid EIP-712 signature from the guardian key.
    function disableGuardianGuard(uint256 deadline, bytes calldata guardianSignature) external {
        if (block.timestamp > deadline) revert SignatureExpired();
        address owner = msg.sender;
        TreasuryState storage t = _treasuries[owner];
        address guardian = t.guardian;
        if (guardian == address(0)) revert GuardianGuardNotEnabled();

        bytes32 structHash = keccak256(
            abi.encode(DISABLE_GUARDIAN_TYPEHASH, owner, t.guardianNonce, deadline)
        );
        _verifyGuardianSignature(guardian, structHash, guardianSignature);

        t.guardian = address(0);
        t.guardianNonce += 1;
        emit GuardianGuardDisabled(owner, t.guardianNonce);
    }

    /// @notice Hybrid owner + EIP-712 guardian co-signed principal withdrawal.
    function withdrawPrincipalGuarded(
        address token,
        address to,
        uint256 amount,
        uint256 deadline,
        bytes calldata guardianSignature
    ) external nonReentrant returns (VaultBalances memory) {
        if (amount == 0 || to == address(0)) revert InvalidAmount();
        if (block.timestamp > deadline) revert SignatureExpired();
        address owner = msg.sender;
        TreasuryState storage t = _treasuries[owner];
        address guardian = t.guardian;
        if (guardian == address(0)) revert GuardianGuardNotEnabled();

        bytes32 structHash = keccak256(
            abi.encode(
                WITHDRAW_PRINCIPAL_TYPEHASH,
                owner,
                token,
                to,
                amount,
                t.guardianNonce,
                deadline
            )
        );
        _verifyGuardianSignature(guardian, structHash, guardianSignature);

        t.guardianNonce += 1;
        _debitAndSend(owner, token, to, amount, true);
        emit Withdrawn(owner, token, to, amount, true);
        return getBalances(owner, token);
    }

    // ------------------------------------------------------------------
    // Agents & Policy Firewall
    // ------------------------------------------------------------------

    function registerAgent(
        address agent,
        string calldata label,
        uint256 maxPerTx,
        uint256 dailyLimit,
        address[] calldata allowedMerchants,
        address[] calldata allowedTokens,
        bool requireOracleGuard,
        uint256 maxUsdPerTx6Dec
    ) external returns (AgentPolicy memory) {
        address owner = msg.sender;
        if (
            agent == address(0) ||
            maxPerTx == 0 ||
            dailyLimit < maxPerTx ||
            allowedMerchants.length == 0 ||
            allowedTokens.length == 0 ||
            (requireOracleGuard && maxUsdPerTx6Dec == 0)
        ) {
            revert InvalidPolicy();
        }

        AgentPolicy storage existing = _agents[agent];
        bool isNew = existing.owner == address(0);
        if (!isNew && existing.owner != owner) {
            revert AgentOwnedByAnotherTreasury();
        }

        existing.owner = owner;
        existing.label = label;
        existing.maxPerTx = maxPerTx;
        existing.dailyLimit = dailyLimit;
        if (isNew) {
            existing.windowStart = uint64(block.timestamp);
            existing.spentInWindow = 0;
            existing.totalSpent = 0;
            existing.txCount = 0;
            existing.frozen = false;
            _ownerAgents[owner].push(agent);
        }
        existing.allowedMerchants = allowedMerchants;
        existing.allowedTokens = allowedTokens;
        existing.requireOracleGuard = requireOracleGuard;
        existing.maxUsdPerTx6Dec = maxUsdPerTx6Dec;

        emit AgentRegistered(owner, agent, label);
        return existing;
    }

    function setAgentFrozen(address agent, bool frozen_) external returns (AgentPolicy memory) {
        AgentPolicy storage policy = _readOwnedAgent(msg.sender, agent);
        policy.frozen = frozen_;
        emit AgentFrozenChanged(msg.sender, agent, frozen_);
        return policy;
    }

    function revokeAgent(address agent) external {
        _readOwnedAgent(msg.sender, agent);
        delete _agents[agent];

        address[] storage list = _ownerAgents[msg.sender];
        for (uint256 i = 0; i < list.length; i++) {
            if (list[i] == agent) {
                list[i] = list[list.length - 1];
                list.pop();
                break;
            }
        }
        emit AgentRevoked(msg.sender, agent);
    }

    function getAgentPolicy(address agent) external view returns (AgentPolicy memory) {
        AgentPolicy memory p = _agents[agent];
        if (p.owner == address(0)) revert AgentNotFound();
        return p;
    }

    function listAgents(address owner) external view returns (address[] memory) {
        return _ownerAgents[owner];
    }

    function getReceiptCount() external view returns (uint64) {
        return _receiptCount;
    }

    function getReceipt(uint64 paymentId) external view returns (PaymentReceipt memory) {
        return _receipts[paymentId];
    }

    /// @notice Execute an x402 / MPP agent checkout strictly from the agent owner's spendable yield
    ///         under all on-chain guardrails and multi-provider OracleGuard consensus.
    function executeAgentPayment(
        address token,
        address merchant,
        uint256 amount,
        string calldata oracleSymbol,
        uint8 assetDecimals,
        string calldata paymentRef
    ) external nonReentrant returns (PaymentReceipt memory) {
        address agent = msg.sender;
        if (amount == 0) revert InvalidAmount();

        AgentPolicy storage policy = _agents[agent];
        address owner = policy.owner;
        if (owner == address(0)) revert AgentNotFound();
        if (_treasuries[owner].paused) revert VaultPaused();
        if (policy.frozen) revert AgentFrozen();
        if (!_contains(policy.allowedTokens, token)) revert TokenNotAllowed();
        if (!_contains(policy.allowedMerchants, merchant)) revert MerchantNotAllowed();
        if (amount > policy.maxPerTx) revert ExceedsPerTxLimit();

        uint64 nowTs = uint64(block.timestamp);
        if (policy.windowStart == 0 || nowTs - policy.windowStart >= SECONDS_PER_DAY) {
            policy.windowStart = nowTs;
            policy.spentInWindow = 0;
        }

        uint256 nextWindowSpend = policy.spentInWindow + amount;
        if (nextWindowSpend > policy.dailyLimit) revert ExceedsDailyLimit();

        uint256 oraclePrice8Dec = 0;
        if (policy.requireOracleGuard) {
            if (bytes(oracleSymbol).length == 0) revert OracleCheckFailed();
            IOracleGuard guard = IOracleGuard(_config.oracleGuard);
            GuardedPrice memory guarded;
            try guard.getGuardedPrice(oracleSymbol) returns (GuardedPrice memory gp) {
                guarded = gp;
            } catch {
                revert OracleCheckFailed();
            }

            uint256 usd6Dec;
            try guard.usdValue6Dec(oracleSymbol, amount, assetDecimals) returns (uint256 v) {
                usd6Dec = v;
            } catch {
                revert OracleCheckFailed();
            }

            if (usd6Dec > policy.maxUsdPerTx6Dec) revert ExceedsUsdCap();
            oraclePrice8Dec = guarded.price;
        }

        uint256 spendable = _yield[owner][token];
        if (spendable < amount) revert InsufficientSpendableYield();

        // State updates before external ERC-20 transfer
        _yield[owner][token] = spendable - amount;
        policy.spentInWindow = nextWindowSpend;
        policy.totalSpent += amount;
        policy.txCount += 1;

        uint64 paymentId = _receiptCount + 1;
        _receiptCount = paymentId;

        PaymentReceipt memory receipt = PaymentReceipt({
            paymentId: paymentId,
            owner: owner,
            agent: agent,
            merchant: merchant,
            token: token,
            amount: amount,
            paymentRef: paymentRef,
            oraclePrice8Dec: oraclePrice8Dec,
            timestamp: nowTs
        });
        _receipts[paymentId] = receipt;

        _safeTransfer(IERC20(token), merchant, amount);

        emit KrestPaid(
            paymentId,
            owner,
            agent,
            merchant,
            token,
            amount,
            paymentRef,
            oraclePrice8Dec
        );

        return receipt;
    }

    // ------------------------------------------------------------------
    // Internal helpers
    // ------------------------------------------------------------------

    function _readOwnedAgent(address owner, address agent)
        private
        view
        returns (AgentPolicy storage)
    {
        AgentPolicy storage p = _agents[agent];
        if (p.owner == address(0) || p.owner != owner) revert AgentNotFound();
        return p;
    }

    function _vaultStrategyAssets(IERC4626 strat) private view returns (uint256) {
        uint256 shares = strat.balanceOf(address(this));
        if (shares == 0) return 0;
        return strat.convertToAssets(shares);
    }

    function _ownerStrategyPosition(
        address owner,
        address token,
        uint256 principalLocked
    ) private view returns (uint256 deployedValue, uint256 accrued) {
        address strategyAddr = _yieldStrategies[token];
        if (strategyAddr == address(0)) return (0, 0);

        uint256 totalShares = _totalYieldShares[token];
        uint256 ownerShares = _ownerYieldShares[owner][token];
        if (ownerShares == 0 || totalShares == 0) return (0, 0);

        uint256 vaultStratAssets = _vaultStrategyAssets(IERC4626(strategyAddr));
        if (vaultStratAssets == 0) return (0, 0);

        deployedValue = (ownerShares * vaultStratAssets) / totalShares;
        accrued = deployedValue > principalLocked ? deployedValue - principalLocked : 0;
    }

    function _debitAndSend(
        address owner,
        address token,
        address to,
        uint256 amount,
        bool fromPrincipal
    ) private {
        if (fromPrincipal) {
            uint256 cur = _principal[owner][token];
            if (cur < amount) revert InsufficientPrincipal();

            address strategyAddr = _yieldStrategies[token];
            if (strategyAddr != address(0)) {
                uint256 totalShares = _totalYieldShares[token];
                uint256 ownerShares = _ownerYieldShares[owner][token];
                if (ownerShares == 0 || totalShares == 0) revert InsufficientPrincipal();

                IERC4626 strat = IERC4626(strategyAddr);
                uint256 vaultStratAssets = _vaultStrategyAssets(strat);
                uint256 ownerValue = (ownerShares * vaultStratAssets) / totalShares;

                uint256 withdrawAmt = amount > ownerValue ? ownerValue : amount;
                if (withdrawAmt == 0) revert InsufficientPrincipal();

                bool isFullExit = cur == amount;
                uint256 sharesToBurn;
                if (isFullExit && ownerValue <= cur) {
                    sharesToBurn = ownerShares;
                } else {
                    uint256 raw =
                        (withdrawAmt * totalShares + vaultStratAssets - 1) / vaultStratAssets;
                    sharesToBurn = raw > ownerShares ? ownerShares : raw;
                }

                _principal[owner][token] = cur - amount;
                _ownerYieldShares[owner][token] = ownerShares - sharesToBurn;
                _totalYieldShares[token] = totalShares - sharesToBurn;

                strat.withdraw(withdrawAmt, to, address(this));
                return;
            }

            _principal[owner][token] = cur - amount;
        } else {
            uint256 cur = _yield[owner][token];
            if (cur < amount) revert InsufficientSpendableYield();
            _yield[owner][token] = cur - amount;
        }

        _safeTransfer(IERC20(token), to, amount);
    }

    function _verifyGuardianSignature(
        address expectedGuardian,
        bytes32 structHash,
        bytes calldata sig
    ) private view {
        if (sig.length != 65) revert InvalidGuardianSignature();
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));

        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(sig.offset)
            s := calldataload(add(sig.offset, 32))
            v := byte(0, calldataload(add(sig.offset, 64)))
        }
        if (v < 27) v += 27;
        if ((v != 27 && v != 28) || uint256(s) > HALF_SECP256K1_N) {
            revert InvalidGuardianSignature();
        }
        address recovered = ecrecover(digest, v, r, s);
        if (recovered == address(0) || recovered != expectedGuardian) {
            revert InvalidGuardianSignature();
        }
    }

    function _contains(address[] storage list, address needle) private view returns (bool) {
        for (uint256 i = 0; i < list.length; i++) {
            if (list[i] == needle) return true;
        }
        return false;
    }

    function _safeTransfer(IERC20 token, address to, uint256 amount) private {
        (bool ok, bytes memory data) =
            address(token).call(abi.encodeWithSelector(IERC20.transfer.selector, to, amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }

    function _safeTransferFrom(IERC20 token, address from, address to, uint256 amount) private {
        (bool ok, bytes memory data) = address(token).call(
            abi.encodeWithSelector(IERC20.transferFrom.selector, from, to, amount)
        );
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }

    function _safeApprove(IERC20 token, address spender, uint256 amount) private {
        (bool ok, bytes memory data) =
            address(token).call(abi.encodeWithSelector(IERC20.approve.selector, spender, amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }
}
