import { describe, expect, it } from "vitest";
import {
  addressToBytes32,
  ARC_TESTNET_CCTP_DOMAIN,
  buildWwwAuthenticateHeader,
  CCTP_SOURCE_CHAINS,
  decodeChallenge,
  decodeProof,
  encodeChallenge,
  encodeProof,
  format6DecUsd,
  format8DecPriceToUsd,
  formatTokenUnits,
  generateGuardianKeypair,
  parseArcContractError,
  signGuardianDisable,
  signGuardianWithdrawal,
  type X402Challenge,
  type X402Proof,
} from "../src/index.js";
import { verifyTypedData } from "viem";
import { GUARDIAN_EIP712_TYPES, guardianDomain } from "../src/guardian.js";

describe("krest-agent-pay x402, formatting, errors, and EIP-712 guardian", () => {
  const sampleChallenge: X402Challenge = {
    protocol: "x402/arc-evm",
    network: "testnet",
    chainId: 5042002,
    vaultAddress: "0x1111111111111111111111111111111111111111",
    merchant: "0x2222222222222222222222222222222222222222",
    token: "0x3600000000000000000000000000000000000000",
    assetSymbol: "USDC",
    assetDecimals: 6,
    amountUnits: "250000",
    oracleAssetSymbol: "USDC",
    paymentRef: "usdc_demo",
    resource: "/api/paid/market-brief?currency=USDC",
    expiresAtUnix: 1_900_000_000,
  };

  it("round-trips X402Challenge encoding and WWW-Authenticate header", () => {
    const encoded = encodeChallenge(sampleChallenge);
    const decoded = decodeChallenge(encoded);
    expect(decoded).toEqual(sampleChallenge);

    const header = buildWwwAuthenticateHeader(sampleChallenge);
    expect(header).toContain('MPP realm="krest-x402"');
    expect(header).toContain('chainId="5042002"');
    expect(header).toContain('asset="USDC"');
  });

  it("round-trips X402Proof encoding", () => {
    const proof: X402Proof = {
      txHash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      paymentId: 7,
      agent: "0x3333333333333333333333333333333333333333",
      vaultAddress: sampleChallenge.vaultAddress,
      network: "testnet",
      chainId: 5042002,
      protocol: "x402/arc-evm",
    };
    const encoded = encodeProof(proof);
    expect(decodeProof(encoded)).toEqual(proof);
  });

  it("formats 6-decimal token units and 8-decimal oracle prices accurately", () => {
    expect(formatTokenUnits("250000", 6, 4)).toBe("0.2500");
    expect(formatTokenUnits(10_500_000n, 6, 4)).toBe("10.5000");
    expect(format8DecPriceToUsd("100020000")).toBe("1.0002");
    expect(format8DecPriceToUsd("108450000")).toBe("1.0845");
    expect(format6DecUsd("5000000")).toBe("5.00");
  });

  it("parses Solidity custom errors into structured Krest error codes", () => {
    const overspend = parseArcContractError(new Error("Execution reverted: ExceedsPerTxLimit()"));
    expect(overspend.code).toBe(10);
    expect(overspend.errorName).toBe("ExceedsPerTxLimit");

    const oracle = parseArcContractError(new Error("reverted with custom error OracleCheckFailed()"));
    expect(oracle.code).toBe(13);
    expect(oracle.errorName).toBe("OracleCheckFailed");
  });

  it("generates and verifies EIP-712 Guardian Principal Guard signatures", async () => {
    const kp = generateGuardianKeypair();
    const owner = "0x4444444444444444444444444444444444444444";
    const vaultAddress = "0x1111111111111111111111111111111111111111";
    const token = "0x3600000000000000000000000000000000000000";
    const deadline = 1_900_000_000n;

    const withdrawSig = await signGuardianWithdrawal({
      guardianPrivateKey: kp.privateKey,
      chainId: 5042002,
      vaultAddress,
      owner,
      token,
      to: owner,
      amount: 10_000_000n,
      nonce: 0n,
      deadline,
    });

    const withdrawValid = await verifyTypedData({
      address: kp.address,
      domain: guardianDomain(5042002, vaultAddress),
      types: { WithdrawPrincipal: GUARDIAN_EIP712_TYPES.WithdrawPrincipal },
      primaryType: "WithdrawPrincipal",
      message: {
        owner,
        token,
        to: owner,
        amount: 10_000_000n,
        nonce: 0n,
        deadline,
      },
      signature: withdrawSig,
    });
    expect(withdrawValid).toBe(true);

    const disableSig = await signGuardianDisable({
      guardianPrivateKey: kp.privateKey,
      chainId: 5042002,
      vaultAddress,
      owner,
      nonce: 1n,
      deadline,
    });

    const disableValid = await verifyTypedData({
      address: kp.address,
      domain: guardianDomain(5042002, vaultAddress),
      types: { DisableGuardian: GUARDIAN_EIP712_TYPES.DisableGuardian },
      primaryType: "DisableGuardian",
      message: {
        owner,
        nonce: 1n,
        deadline,
      },
      signature: disableSig,
    });
    expect(disableValid).toBe(true);
  });

  it("formats CCTP V2 bytes32 mint recipients and targets Arc Domain 26", () => {
    expect(ARC_TESTNET_CCTP_DOMAIN).toBe(26);
    expect(CCTP_SOURCE_CHAINS.map((c) => c.id)).toContain("baseSepolia");
    const padded = addressToBytes32("0x3600000000000000000000000000000000000000");
    expect(padded).toBe("0x0000000000000000000000003600000000000000000000000000000000000000");
  });
});
