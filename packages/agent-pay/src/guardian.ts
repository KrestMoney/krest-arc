import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Address, Hex } from "viem";

export const GUARDIAN_EIP712_TYPES = {
  WithdrawPrincipal: [
    { name: "owner", type: "address" },
    { name: "token", type: "address" },
    { name: "to", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "nonce", type: "uint64" },
    { name: "deadline", type: "uint256" },
  ],
  DisableGuardian: [
    { name: "owner", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

export interface GuardianKeypair {
  privateKey: Hex;
  address: Address;
}

export function generateGuardianKeypair(): GuardianKeypair {
  const privateKey = generatePrivateKey();
  const account = privateKeyToAccount(privateKey);
  return {
    privateKey,
    address: account.address,
  };
}

export function guardianDomain(chainId: number, vaultAddress: Address) {
  return {
    name: "KrestAgentVault",
    version: "1",
    chainId,
    verifyingContract: vaultAddress,
  } as const;
}

export async function signGuardianWithdrawal(params: {
  guardianPrivateKey: Hex;
  chainId: number;
  vaultAddress: Address;
  owner: Address;
  token: Address;
  to: Address;
  amount: bigint;
  nonce: bigint | number;
  deadline: bigint | number;
}): Promise<Hex> {
  const account = privateKeyToAccount(params.guardianPrivateKey);
  return account.signTypedData({
    domain: guardianDomain(params.chainId, params.vaultAddress),
    types: { WithdrawPrincipal: GUARDIAN_EIP712_TYPES.WithdrawPrincipal },
    primaryType: "WithdrawPrincipal",
    message: {
      owner: params.owner,
      token: params.token,
      to: params.to,
      amount: params.amount,
      nonce: BigInt(params.nonce),
      deadline: BigInt(params.deadline),
    },
  });
}

export async function signGuardianDisable(params: {
  guardianPrivateKey: Hex;
  chainId: number;
  vaultAddress: Address;
  owner: Address;
  nonce: bigint | number;
  deadline: bigint | number;
}): Promise<Hex> {
  const account = privateKeyToAccount(params.guardianPrivateKey);
  return account.signTypedData({
    domain: guardianDomain(params.chainId, params.vaultAddress),
    types: { DisableGuardian: GUARDIAN_EIP712_TYPES.DisableGuardian },
    primaryType: "DisableGuardian",
    message: {
      owner: params.owner,
      nonce: BigInt(params.nonce),
      deadline: BigInt(params.deadline),
    },
  });
}
