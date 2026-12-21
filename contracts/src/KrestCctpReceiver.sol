// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "./interfaces/Interfaces.sol";

interface IMessageTransmitterV2 {
    function receiveMessage(bytes calldata message, bytes calldata attestation)
        external
        returns (bool success);
}

interface IAgentVaultDepositFor {
    function depositFor(
        address beneficiary,
        address token,
        uint256 amount,
        bool lockAsPrincipal
    ) external;
}

/// @title KrestCctpReceiver
/// @notice Atomic Circle CCTP V2 receiver on Arc:
///         1. Relays the signed Circle Iris attestation to Arc's `MessageTransmitterV2`, minting native 1:1 USDC.
///         2. Atomically routes the newly minted USDC straight into `AgentVault.depositFor(beneficiary, USDC, received, lockAsPrincipal)`
///            so cross-chain deposits land directly inside the user's locked Morpho V2 / ERC-4626 yield pool in one tx.
contract KrestCctpReceiver {
    error InvalidAddress();
    error CctpReceiveFailed();
    error ZeroReceived();
    error TransferFailed();

    address public immutable messageTransmitter;
    address public immutable usdc;
    address public immutable agentVault;

    event CrossChainDeposited(
        address indexed beneficiary,
        uint256 amount,
        bool lockAsPrincipal
    );

    constructor(address messageTransmitter_, address usdc_, address agentVault_) {
        if (
            messageTransmitter_ == address(0) ||
            usdc_ == address(0) ||
            agentVault_ == address(0)
        ) {
            revert InvalidAddress();
        }
        messageTransmitter = messageTransmitter_;
        usdc = usdc_;
        agentVault = agentVault_;
    }

    /// @notice Relay a CCTP V2 burn message + Circle Iris attestation and immediately deposit
    ///         the minted USDC into `beneficiary`'s isolated Krest AgentVault treasury.
    function relayAndDeposit(
        bytes calldata message,
        bytes calldata attestation,
        address beneficiary,
        bool lockAsPrincipal
    ) external returns (uint256 received) {
        if (beneficiary == address(0)) revert InvalidAddress();

        IERC20 token = IERC20(usdc);
        uint256 balBefore = token.balanceOf(address(this));

        bool ok = IMessageTransmitterV2(messageTransmitter).receiveMessage(
            message,
            attestation
        );
        if (!ok) revert CctpReceiveFailed();

        uint256 balAfter = token.balanceOf(address(this));
        if (balAfter <= balBefore) revert ZeroReceived();
        received = balAfter - balBefore;

        _safeApprove(token, agentVault, received);
        IAgentVaultDepositFor(agentVault).depositFor(
            beneficiary,
            usdc,
            received,
            lockAsPrincipal
        );
        _safeApprove(token, agentVault, 0);

        emit CrossChainDeposited(beneficiary, received, lockAsPrincipal);
    }

    function _safeApprove(IERC20 token, address spender, uint256 amount) private {
        (bool ok, bytes memory data) =
            address(token).call(abi.encodeWithSelector(IERC20.approve.selector, spender, amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }
}
