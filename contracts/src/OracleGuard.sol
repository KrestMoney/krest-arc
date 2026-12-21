// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAggregatorV3, GuardedPrice, IOracleGuard} from "./interfaces/Interfaces.sol";

/// @title Krest OracleGuard
/// @notice Multi-provider EVM price medianizer and deviation circuit breaker.
///         Normalizes mixed-decimal AggregatorV3 feeds (Chainlink, Chronicle, RedStone, Pyth adapters, USYC)
///         to 8 canonical decimals, drops stale/invalid/reverting feeds, enforces quorum (`minSources`),
///         and reverts if cross-provider spread exceeds `maxDeviationBps`.
contract OracleGuard is IOracleGuard {
    uint8 public constant CANONICAL_DECIMALS = 8;
    uint32 public constant MAX_FEEDS = 5;
    uint64 public constant FUTURE_SKEW_TOLERANCE_SECS = 60;

    error NotAdmin();
    error InvalidConfig();
    error InsufficientFeeds();
    error TooManyFeeds();
    error InsufficientFreshSources();
    error PriceDeviationExceeded();
    error Overflow();
    error InvalidAmount();

    struct GuardConfig {
        address admin;
        uint64 maxStalenessSecs;
        uint32 maxDeviationBps;
        uint32 minSources;
    }

    event ConfigUpdated(uint64 maxStalenessSecs, uint32 maxDeviationBps, uint32 minSources);
    event AssetFeedsUpdated(bytes32 indexed assetKey, string symbol, address[] feeds);

    GuardConfig private _config;
    mapping(bytes32 => address[]) private _assetFeeds;

    modifier onlyAdmin() {
        if (msg.sender != _config.admin) revert NotAdmin();
        _;
    }

    constructor(
        address admin_,
        uint64 maxStalenessSecs_,
        uint32 maxDeviationBps_,
        uint32 minSources_
    ) {
        if (admin_ == address(0)) revert InvalidConfig();
        _validateConfig(maxStalenessSecs_, maxDeviationBps_, minSources_);
        _config = GuardConfig({
            admin: admin_,
            maxStalenessSecs: maxStalenessSecs_,
            maxDeviationBps: maxDeviationBps_,
            minSources: minSources_
        });
    }

    function getConfig() external view returns (GuardConfig memory) {
        return _config;
    }

    function assetKeyFor(string memory symbol) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(symbol));
    }

    /// @notice Configure AggregatorV3 feeds for a given asset symbol (e.g. "USDC", "EURC", "BTC").
    ///         Allows registering fewer than `minSources` (e.g. 1 feed for an asset to demonstrate quorum failure),
    ///         or up to `MAX_FEEDS` independent providers.
    function setAssetFeeds(string calldata symbol, address[] calldata feeds) external onlyAdmin {
        if (feeds.length > MAX_FEEDS) revert TooManyFeeds();
        for (uint256 i = 0; i < feeds.length; i++) {
            if (feeds[i] == address(0)) revert InvalidConfig();
        }
        bytes32 key = assetKeyFor(symbol);
        _assetFeeds[key] = feeds;
        emit AssetFeedsUpdated(key, symbol, feeds);
    }

    function updateConfig(
        uint64 maxStalenessSecs_,
        uint32 maxDeviationBps_,
        uint32 minSources_
    ) external onlyAdmin {
        _validateConfig(maxStalenessSecs_, maxDeviationBps_, minSources_);
        _config.maxStalenessSecs = maxStalenessSecs_;
        _config.maxDeviationBps = maxDeviationBps_;
        _config.minSources = minSources_;
        emit ConfigUpdated(maxStalenessSecs_, maxDeviationBps_, minSources_);
    }

    function getAssetFeeds(string calldata symbol) external view returns (address[] memory) {
        return _assetFeeds[assetKeyFor(symbol)];
    }

    /// @notice Read all configured AggregatorV3 feeds for `symbol`, discard stale/reverting/non-positive feeds,
    ///         enforce quorum and deviation bounds, and return the 8-decimal canonical median.
    function getGuardedPrice(string calldata symbol) public view override returns (GuardedPrice memory) {
        return getGuardedPriceByKey(assetKeyFor(symbol));
    }

    function getGuardedPriceByKey(bytes32 assetKey) public view returns (GuardedPrice memory) {
        GuardConfig memory cfg = _config;
        address[] storage feeds = _assetFeeds[assetKey];
        if (feeds.length < cfg.minSources) revert InsufficientFeeds();

        uint256[] memory normalized = new uint256[](feeds.length);
        uint256 count = 0;
        uint64 newestTs = 0;
        uint256 nowTs = block.timestamp;

        for (uint256 i = 0; i < feeds.length; i++) {
            IAggregatorV3 feed = IAggregatorV3(feeds[i]);
            uint8 dec;
            try feed.decimals() returns (uint8 d) {
                dec = d;
            } catch {
                continue;
            }

            try feed.latestRoundData() returns (
                uint80,
                int256 answer,
                uint256,
                uint256 updatedAt,
                uint80
            ) {
                if (answer <= 0) continue;
                if (updatedAt == 0) continue;
                if (updatedAt > nowTs + FUTURE_SKEW_TOLERANCE_SECS) continue;
                if (nowTs > updatedAt && nowTs - updatedAt > cfg.maxStalenessSecs) continue;

                (bool ok, uint256 scaled) = _normalizeToCanonical(uint256(answer), dec);
                if (!ok || scaled == 0) continue;

                normalized[count] = scaled;
                count++;
                if (updatedAt > newestTs) {
                    newestTs = uint64(updatedAt);
                }
            } catch {
                continue;
            }
        }

        if (count < cfg.minSources) revert InsufficientFreshSources();

        _sort(normalized, count);

        uint256 median;
        if (count % 2 == 1) {
            median = normalized[count / 2];
        } else {
            median = (normalized[count / 2 - 1] + normalized[count / 2]) / 2;
        }
        if (median == 0) revert Overflow();

        uint256 minP = normalized[0];
        uint256 maxP = normalized[count - 1];
        uint256 spreadBps = ((maxP - minP) * 10_000) / median;
        if (spreadBps > cfg.maxDeviationBps) revert PriceDeviationExceeded();

        return GuardedPrice({
            price: median,
            decimals: CANONICAL_DECIMALS,
            timestamp: newestTs,
            sourcesUsed: uint32(count),
            spreadBps: uint32(spreadBps)
        });
    }

    /// @notice Convert an asset amount (with `assetDecimals`) into 6-decimal USD using the guarded median price.
    function usdValue6Dec(
        string calldata symbol,
        uint256 assetAmount,
        uint8 assetDecimals
    ) external view override returns (uint256) {
        if (assetAmount == 0) revert InvalidAmount();
        if (assetDecimals > 18) revert InvalidConfig();

        GuardedPrice memory guarded = getGuardedPrice(symbol);
        uint256 product = assetAmount * guarded.price;
        uint256 totalDownExp = uint256(assetDecimals) + uint256(CANONICAL_DECIMALS);

        if (6 >= totalDownExp) {
            return product * (10 ** (6 - totalDownExp));
        } else {
            return product / (10 ** (totalDownExp - 6));
        }
    }

    function _validateConfig(
        uint64 maxStalenessSecs_,
        uint32 maxDeviationBps_,
        uint32 minSources_
    ) private pure {
        if (
            maxStalenessSecs_ == 0 ||
            minSources_ == 0 ||
            minSources_ > MAX_FEEDS ||
            maxDeviationBps_ > 10_000
        ) {
            revert InvalidConfig();
        }
    }

    function _normalizeToCanonical(uint256 price, uint8 decimals_)
        private
        pure
        returns (bool, uint256)
    {
        if (decimals_ > 36) return (false, 0);
        if (decimals_ == CANONICAL_DECIMALS) {
            return (true, price);
        } else if (decimals_ < CANONICAL_DECIMALS) {
            uint256 factor = 10 ** uint256(CANONICAL_DECIMALS - decimals_);
            if (price > type(uint256).max / factor) return (false, 0);
            return (true, price * factor);
        } else {
            uint256 divisor = 10 ** uint256(decimals_ - CANONICAL_DECIMALS);
            return (true, price / divisor);
        }
    }

    function _sort(uint256[] memory arr, uint256 len) private pure {
        for (uint256 i = 1; i < len; i++) {
            uint256 key = arr[i];
            uint256 j = i;
            while (j > 0 && arr[j - 1] > key) {
                arr[j] = arr[j - 1];
                j--;
            }
            arr[j] = key;
        }
    }
}
