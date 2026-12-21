// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAggregatorV3} from "./interfaces/Interfaces.sol";

/// @title KrestPriceFeed
/// @notice Lightweight AggregatorV3-compatible price feed used for dual-provider oracle feeds on Arc Testnet
///         (e.g., syncing live reference rates from Pyth Hermes / RedStone / Circle FX alongside native feeds).
contract KrestPriceFeed is IAggregatorV3 {
    error NotAuthorized();
    error InvalidPrice();

    address public admin;
    address public updater;
    uint8 private immutable _decimals;
    string private _description;

    uint80 private _roundId;
    int256 private _answer;
    uint256 private _updatedAt;

    event PriceUpdated(uint80 indexed roundId, int256 answer, uint256 updatedAt);
    event UpdaterChanged(address indexed newUpdater);

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAuthorized();
        _;
    }

    modifier onlyUpdater() {
        if (msg.sender != admin && msg.sender != updater) revert NotAuthorized();
        _;
    }

    constructor(
        address admin_,
        address updater_,
        uint8 decimals_,
        string memory description_,
        int256 initialAnswer_
    ) {
        if (admin_ == address(0) || initialAnswer_ <= 0) revert InvalidPrice();
        admin = admin_;
        updater = updater_ == address(0) ? admin_ : updater_;
        _decimals = decimals_;
        _description = description_;
        _roundId = 1;
        _answer = initialAnswer_;
        _updatedAt = block.timestamp;
        emit PriceUpdated(1, initialAnswer_, block.timestamp);
    }

    function decimals() external view override returns (uint8) {
        return _decimals;
    }

    function description() external view override returns (string memory) {
        return _description;
    }

    function latestRoundData()
        external
        view
        override
        returns (
            uint80 roundId,
            int256 answer,
            uint256 startedAt,
            uint256 updatedAt,
            uint80 answeredInRound
        )
    {
        return (_roundId, _answer, _updatedAt, _updatedAt, _roundId);
    }

    function setUpdater(address newUpdater) external onlyAdmin {
        if (newUpdater == address(0)) revert NotAuthorized();
        updater = newUpdater;
        emit UpdaterChanged(newUpdater);
    }

    function updatePrice(int256 newAnswer) external onlyUpdater {
        if (newAnswer <= 0) revert InvalidPrice();
        _roundId += 1;
        _answer = newAnswer;
        _updatedAt = block.timestamp;
        emit PriceUpdated(_roundId, newAnswer, _updatedAt);
    }

    function updatePriceWithTimestamp(int256 newAnswer, uint256 customTimestamp) external onlyUpdater {
        if (newAnswer <= 0) revert InvalidPrice();
        _roundId += 1;
        _answer = newAnswer;
        _updatedAt = customTimestamp;
        emit PriceUpdated(_roundId, newAnswer, _updatedAt);
    }
}
