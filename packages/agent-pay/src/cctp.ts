import { pad, parseAbi, type Address, type Hex } from "viem";

export const ARC_TESTNET_CCTP_DOMAIN = 26;
export const CCTP_V2_TOKEN_MESSENGER_TESTNET: Address =
  "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA";
export const CCTP_V2_MESSAGE_TRANSMITTER_TESTNET: Address =
  "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275";
export const CCTP_IRIS_SANDBOX_API = "https://iris-api-sandbox.circle.com/v2/messages";

export interface CctpSourceChain {
  id: "baseSepolia" | "ethereumSepolia" | "arbitrumSepolia" | "optimismSepolia";
  name: string;
  chainId: number;
  domain: number;
  usdcAddress: Address;
  tokenMessengerV2: Address;
  rpcUrl: string;
  explorerUrl: string;
}

export const CCTP_SOURCE_CHAINS: CctpSourceChain[] = [
  {
    id: "baseSepolia",
    name: "Base Sepolia",
    chainId: 84532,
    domain: 6,
    usdcAddress: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    tokenMessengerV2: CCTP_V2_TOKEN_MESSENGER_TESTNET,
    rpcUrl: "https://sepolia.base.org",
    explorerUrl: "https://sepolia.basescan.org",
  },
  {
    id: "ethereumSepolia",
    name: "Ethereum Sepolia",
    chainId: 11155111,
    domain: 0,
    usdcAddress: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
    tokenMessengerV2: CCTP_V2_TOKEN_MESSENGER_TESTNET,
    rpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
    explorerUrl: "https://sepolia.etherscan.io",
  },
  {
    id: "arbitrumSepolia",
    name: "Arbitrum Sepolia",
    chainId: 421614,
    domain: 3,
    usdcAddress: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
    tokenMessengerV2: CCTP_V2_TOKEN_MESSENGER_TESTNET,
    rpcUrl: "https://sepolia-rollup.arbitrum.io/rpc",
    explorerUrl: "https://sepolia.arbiscan.io",
  },
  {
    id: "optimismSepolia",
    name: "OP Sepolia",
    chainId: 11155420,
    domain: 2,
    usdcAddress: "0x5fd84259d66Cd46123540766Be93DFE6D43130D7",
    tokenMessengerV2: CCTP_V2_TOKEN_MESSENGER_TESTNET,
    rpcUrl: "https://sepolia.optimism.io",
    explorerUrl: "https://sepolia-optimism.etherscan.io",
  },
];

export const TOKEN_MESSENGER_V2_ABI = parseAbi([
  "function depositForBurn(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold)",
]);

export const KREST_CCTP_RECEIVER_ABI = parseAbi([
  "function relayAndDeposit(bytes message, bytes attestation, address beneficiary, bool lockAsPrincipal) returns (uint256 received)",
]);

export function addressToBytes32(address: Address): Hex {
  return pad(address, { size: 32 });
}

export interface CctpAttestationResult {
  status: "pending" | "complete";
  message?: Hex;
  attestation?: Hex;
}

/**
 * Query Circle's official Iris V2 Sandbox API for a signed CCTP burn attestation.
 */
export async function fetchCctpV2Attestation(
  sourceDomain: number,
  burnTxHash: Hex
): Promise<CctpAttestationResult> {
  const url = `${CCTP_IRIS_SANDBOX_API}/${sourceDomain}?transactionHash=${burnTxHash}`;
  const res = await fetch(url, { cache: "no-store" });
  if (res.status === 404) {
    return { status: "pending" };
  }
  if (!res.ok) {
    throw new Error(`Circle Iris API returned HTTP ${res.status}.`);
  }
  const data = (await res.json()) as {
    messages?: Array<{
      status?: string;
      message?: string;
      attestation?: string;
    }>;
  };
  const msg = data.messages?.[0];
  if (
    msg &&
    msg.status === "complete" &&
    msg.message &&
    msg.attestation &&
    msg.attestation !== "PENDING"
  ) {
    return {
      status: "complete",
      message: msg.message as Hex,
      attestation: msg.attestation as Hex,
    };
  }
  return { status: "pending" };
}
