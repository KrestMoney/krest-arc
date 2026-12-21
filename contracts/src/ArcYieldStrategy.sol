// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20, IERC4626} from "./interfaces/Interfaces.sol";

/// @title ArcYieldStrategy
/// @notice Standard ERC-4626 tokenized yield vault for Arc (USDC / EURC / USYC-compatible).
///         All accrued yield is 100% backed by real ERC-20 tokens funded into the strategy's
///         yield stream (never phantom minting), streaming linearly over time to all share holders.
contract ArcYieldStrategy is IERC4626 {
    error InvalidAmount();
    error InsufficientShares();
    error InsufficientAllowance();
    error TransferFailed();
    error ZeroAddress();

    string public name;
    string public symbol;
    uint8 private immutable _decimals;
    IERC20 private immutable _asset;

    uint256 public totalSupply;
    mapping(address => uint256) public override balanceOf;
    mapping(address => mapping(address => uint256)) public override allowance;

    // Funded yield streaming state (100% backed by real `_asset` held by this contract)
    uint256 public streamReserve;
    uint256 public streamStart;
    uint256 public streamDuration;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    event Deposit(address indexed sender, address indexed owner, uint256 assets, uint256 shares);
    event Withdraw(
        address indexed sender,
        address indexed receiver,
        address indexed owner,
        uint256 assets,
        uint256 shares
    );
    event YieldFunded(address indexed funder, uint256 amount, uint256 durationSecs);

    constructor(address asset_, string memory name_, string memory symbol_) {
        if (asset_ == address(0)) revert ZeroAddress();
        _asset = IERC20(asset_);
        name = name_;
        symbol = symbol_;
        _decimals = _asset.decimals();
    }

    function decimals() external view override returns (uint8) {
        return _decimals;
    }

    function asset() external view override returns (address) {
        return address(_asset);
    }

    /// @notice Portion of funded yield reserve not yet vested into `totalAssets()`.
    function unvestedYield() public view returns (uint256) {
        if (streamReserve == 0 || streamDuration == 0) return 0;
        if (block.timestamp <= streamStart) return streamReserve;
        uint256 elapsed = block.timestamp - streamStart;
        if (elapsed >= streamDuration) return 0;
        return (streamReserve * (streamDuration - elapsed)) / streamDuration;
    }

    /// @notice Total real underlying assets currently vested for ERC-4626 share holders.
    function totalAssets() public view override returns (uint256) {
        uint256 bal = _asset.balanceOf(address(this));
        uint256 locked = unvestedYield();
        return bal > locked ? bal - locked : 0;
    }

    /// @notice Fund real ERC-20 yield into the strategy.
    ///         If `durationSecs == 0`, yield vests immediately; otherwise it streams linearly over `durationSecs`.
    function fundYield(uint256 amount, uint256 durationSecs) external {
        if (amount == 0) revert InvalidAmount();
        _safeTransferFrom(_asset, msg.sender, address(this), amount);
        uint256 remaining = unvestedYield();
        if (durationSecs == 0) {
            // Vest the newly funded amount immediately while preserving any existing unvested stream.
            streamReserve = remaining;
            if (remaining > 0 && streamDuration > 0 && block.timestamp > streamStart) {
                uint256 elapsed = block.timestamp - streamStart;
                streamDuration = elapsed < streamDuration ? streamDuration - elapsed : 0;
                streamStart = block.timestamp;
            }
        } else {
            streamReserve = remaining + amount;
            streamStart = block.timestamp;
            streamDuration = durationSecs;
        }
        emit YieldFunded(msg.sender, amount, durationSecs);
    }

    // ------------------------------------------------------------------
    // ERC-20 share methods
    // ------------------------------------------------------------------

    function approve(address spender, uint256 amount) external override returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external override returns (bool) {
        _transferShares(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external override returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            if (allowed < amount) revert InsufficientAllowance();
            allowance[from][msg.sender] = allowed - amount;
        }
        _transferShares(from, to, amount);
        return true;
    }

    // ------------------------------------------------------------------
    // ERC-4626 conversion & execution methods
    // ------------------------------------------------------------------

    function convertToShares(uint256 assets) public view override returns (uint256) {
        uint256 supply = totalSupply;
        uint256 total = totalAssets();
        if (supply == 0 || total == 0) return assets;
        return (assets * supply) / total;
    }

    function convertToAssets(uint256 shares) public view override returns (uint256) {
        uint256 supply = totalSupply;
        if (supply == 0) return shares;
        return (shares * totalAssets()) / supply;
    }

    function maxDeposit(address) external pure override returns (uint256) {
        return type(uint256).max;
    }

    function previewDeposit(uint256 assets) public view override returns (uint256) {
        return convertToShares(assets);
    }

    function deposit(uint256 assets, address receiver) external override returns (uint256 shares) {
        if (assets == 0) revert InvalidAmount();
        if (receiver == address(0)) revert ZeroAddress();
        shares = previewDeposit(assets);
        if (shares == 0) revert InvalidAmount();

        _safeTransferFrom(_asset, msg.sender, address(this), assets);
        _mint(receiver, shares);
        emit Deposit(msg.sender, receiver, assets, shares);
    }

    function maxWithdraw(address owner) external view override returns (uint256) {
        return convertToAssets(balanceOf[owner]);
    }

    function previewWithdraw(uint256 assets) public view override returns (uint256) {
        uint256 supply = totalSupply;
        uint256 total = totalAssets();
        if (supply == 0 || total == 0) return assets;
        return (assets * supply + total - 1) / total;
    }

    function withdraw(
        uint256 assets,
        address receiver,
        address owner
    ) external override returns (uint256 shares) {
        if (assets == 0) revert InvalidAmount();
        if (receiver == address(0)) revert ZeroAddress();
        shares = previewWithdraw(assets);
        if (msg.sender != owner) {
            uint256 allowed = allowance[owner][msg.sender];
            if (allowed != type(uint256).max) {
                if (allowed < shares) revert InsufficientAllowance();
                allowance[owner][msg.sender] = allowed - shares;
            }
        }
        _burn(owner, shares);
        _safeTransfer(_asset, receiver, assets);
        emit Withdraw(msg.sender, receiver, owner, assets, shares);
    }

    function maxRedeem(address owner) external view override returns (uint256) {
        return balanceOf[owner];
    }

    function previewRedeem(uint256 shares) public view override returns (uint256) {
        return convertToAssets(shares);
    }

    function redeem(
        uint256 shares,
        address receiver,
        address owner
    ) external override returns (uint256 assets) {
        if (shares == 0) revert InvalidAmount();
        if (receiver == address(0)) revert ZeroAddress();
        if (msg.sender != owner) {
            uint256 allowed = allowance[owner][msg.sender];
            if (allowed != type(uint256).max) {
                if (allowed < shares) revert InsufficientAllowance();
                allowance[owner][msg.sender] = allowed - shares;
            }
        }
        assets = previewRedeem(shares);
        if (assets == 0) revert InvalidAmount();
        _burn(owner, shares);
        _safeTransfer(_asset, receiver, assets);
        emit Withdraw(msg.sender, receiver, owner, assets, shares);
    }

    // ------------------------------------------------------------------
    // Internal helpers
    // ------------------------------------------------------------------

    function _mint(address to, uint256 shares) private {
        totalSupply += shares;
        balanceOf[to] += shares;
        emit Transfer(address(0), to, shares);
    }

    function _burn(address from, uint256 shares) private {
        uint256 bal = balanceOf[from];
        if (bal < shares) revert InsufficientShares();
        balanceOf[from] = bal - shares;
        totalSupply -= shares;
        emit Transfer(from, address(0), shares);
    }

    function _transferShares(address from, address to, uint256 amount) private {
        if (to == address(0)) revert ZeroAddress();
        uint256 bal = balanceOf[from];
        if (bal < amount) revert InsufficientShares();
        balanceOf[from] = bal - amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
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
}
