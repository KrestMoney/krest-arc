"use client";

import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  http,
  zeroHash,
  type Address,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  addressToBytes32,
  ARC_TESTNET_CCTP_DOMAIN,
  buildArcChain,
  ERC20_ABI,
  formatTokenUnits,
  injectedWalletSigner,
  KREST_CCTP_RECEIVER_ABI,
  KrestVaultClient,
  privateKeySigner,
  TOKEN_MESSENGER_V2_ABI,
  type CctpSourceChain,
  type EvmSigner,
  type KrestConfig,
} from "krest-agent-pay";

export type WalletProviderId = "injected" | "local";

export interface ConnectedWallet {
  provider: WalletProviderId;
  label: string;
  address: Address;
  signer: EvmSigner;
}

interface Eip1193Provider {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
}

const LOCAL_KEY_STORAGE_KEY = "krest_arc_local_testnet_key";

function getEthereumProvider(): Eip1193Provider | null {
  if (typeof window === "undefined") return null;
  const eth = (window as unknown as { ethereum?: Eip1193Provider }).ethereum;
  return eth ?? null;
}

/**
 * Connects MetaMask, Rabby, Coinbase Wallet, or any EIP-1193 injected wallet and
 * switches/adds Circle's Arc Testnet (Chain ID 5042002) automatically.
 */
export async function connectInjectedWallet(config: KrestConfig): Promise<ConnectedWallet> {
  const provider = getEthereumProvider();
  if (!provider) {
    throw new Error(
      "No EVM wallet extension detected. Install MetaMask or Rabby, or launch the Local Testnet Wallet."
    );
  }

  const accounts = (await provider.request({
    method: "eth_requestAccounts",
  })) as Address[];
  if (!accounts || accounts.length === 0) {
    throw new Error("Wallet connection was rejected.");
  }

  const targetChainHex = `0x${config.chainId.toString(16)}`;
  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: targetChainHex }],
    });
  } catch (switchErr: unknown) {
    const code =
      typeof switchErr === "object" && switchErr !== null && "code" in switchErr
        ? (switchErr as { code?: number }).code
        : undefined;
    if (code === 4902) {
      await provider.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: targetChainHex,
            chainName: config.network === "mainnet" ? "Arc Mainnet" : "Arc Testnet",
            nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
            rpcUrls: [config.rpcUrl],
            blockExplorerUrls: [config.explorerUrl],
          },
        ],
      });
    } else {
      throw switchErr;
    }
  }

  const address = accounts[0];
  return {
    provider: "injected",
    label: "EVM Wallet",
    address,
    signer: injectedWalletSigner(provider, address, config),
  };
}

/**
 * Browser-held Arc Testnet wallet for visitors without an extension. The private key
 * is generated locally, kept only in this tab's sessionStorage, and never sent to any server.
 */
export function createOrLoadLocalTestnetWallet(config: KrestConfig): ConnectedWallet {
  let key = window.sessionStorage.getItem(LOCAL_KEY_STORAGE_KEY);
  if (!key) {
    key = generatePrivateKey();
    window.sessionStorage.setItem(LOCAL_KEY_STORAGE_KEY, key);
  }
  const signer = privateKeySigner(key, config);
  return {
    provider: "local",
    label: "Local Testnet Wallet",
    address: signer.address,
    signer,
  };
}

export function clearLocalTestnetWallet(): void {
  if (typeof window !== "undefined") {
    window.sessionStorage.removeItem(LOCAL_KEY_STORAGE_KEY);
  }
}

export interface WalletBalances {
  usdc: string;
  eurc: string;
  funded: boolean;
}

export async function fetchWalletBalances(
  client: KrestVaultClient,
  address: Address
): Promise<WalletBalances> {
  try {
    const [usdcUnits, eurcUnits] = await Promise.all([
      client.getTokenBalance(client.config.usdcAddress, address).catch(() => 0n),
      client.getTokenBalance(client.config.eurcAddress, address).catch(() => 0n),
    ]);
    return {
      usdc: formatTokenUnits(usdcUnits, 6, 4),
      eurc: formatTokenUnits(eurcUnits, 6, 4),
      funded: usdcUnits > 0n || eurcUnits > 0n,
    };
  } catch {
    return { usdc: "—", eurc: "—", funded: false };
  }
}

/**
 * Step 1 of Cross-Chain CCTP V2 Deposit:
 * Switches the wallet to the chosen source EVM testnet (Base Sepolia, Ethereum Sepolia, etc.),
 * approves Circle TokenMessengerV2, and calls `depositForBurn` targeting `KrestCctpReceiver`
 * on Arc Testnet (Domain 26) using CCTP V2 Fast Transfer (`minFinalityThreshold = 1000`).
 */
export async function burnUsdcViaCctpV2(params: {
  wallet: ConnectedWallet;
  sourceChain: CctpSourceChain;
  amountUnits: bigint;
  cctpReceiverAddress: Address;
}): Promise<{ burnTxHash: Hex; explorerUrl: string }> {
  const { wallet, sourceChain, amountUnits, cctpReceiverAddress } = params;
  const chain = defineChain({
    id: sourceChain.chainId,
    name: sourceChain.name,
    nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [sourceChain.rpcUrl] } },
    blockExplorers: { default: { name: "Explorer", url: sourceChain.explorerUrl } },
    testnet: true,
  });

  const publicClient = createPublicClient({ chain, transport: http(sourceChain.rpcUrl) });
  let walletClient;

  if (wallet.provider === "injected") {
    const provider = getEthereumProvider();
    if (!provider) throw new Error("Injected EVM wallet provider not available.");
    const hexId = `0x${sourceChain.chainId.toString(16)}`;
    try {
      await provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: hexId }],
      });
    } catch (switchErr: unknown) {
      const code =
        typeof switchErr === "object" && switchErr !== null && "code" in switchErr
          ? (switchErr as { code?: number }).code
          : undefined;
      if (code === 4902) {
        await provider.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: hexId,
              chainName: sourceChain.name,
              nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
              rpcUrls: [sourceChain.rpcUrl],
              blockExplorerUrls: [sourceChain.explorerUrl],
            },
          ],
        });
      } else {
        throw switchErr;
      }
    }
    walletClient = createWalletClient({
      account: wallet.address,
      chain,
      transport: custom(provider as Parameters<typeof custom>[0]),
    });
  } else {
    const localKey = window.sessionStorage.getItem(LOCAL_KEY_STORAGE_KEY) as Hex | null;
    if (!localKey) throw new Error("Local wallet key not found in session.");
    walletClient = createWalletClient({
      account: privateKeyToAccount(localKey),
      chain,
      transport: http(sourceChain.rpcUrl),
    });
  }

  // 1. Approve Circle TokenMessengerV2 on source chain
  const allowance = await publicClient.readContract({
    address: sourceChain.usdcAddress,
    abi: ERC20_ABI,
    functionName: "allowance",
    args: [wallet.address, sourceChain.tokenMessengerV2],
  });
  if (allowance < amountUnits) {
    const { request: approveReq } = await publicClient.simulateContract({
      address: sourceChain.usdcAddress,
      abi: ERC20_ABI,
      functionName: "approve",
      args: [sourceChain.tokenMessengerV2, amountUnits],
      account: walletClient.account ?? wallet.address,
    });
    const approveHash = await walletClient.writeContract(approveReq);
    await publicClient.waitForTransactionReceipt({ hash: approveHash });
  }

  // 2. Burn USDC on source chain targeting KrestCctpReceiver on Arc Testnet (Domain 26)
  const maxFee = amountUnits > 1_000n ? 500n : 0n;
  const { request: burnReq } = await publicClient.simulateContract({
    address: sourceChain.tokenMessengerV2,
    abi: TOKEN_MESSENGER_V2_ABI,
    functionName: "depositForBurn",
    args: [
      amountUnits,
      ARC_TESTNET_CCTP_DOMAIN,
      addressToBytes32(cctpReceiverAddress),
      sourceChain.usdcAddress,
      zeroHash,
      maxFee,
      1000, // CCTP V2 Fast Transfer finality threshold
    ],
    account: walletClient.account ?? wallet.address,
  });
  const burnTxHash = await walletClient.writeContract(burnReq);
  await publicClient.waitForTransactionReceipt({ hash: burnTxHash });

  return {
    burnTxHash,
    explorerUrl: `${sourceChain.explorerUrl}/tx/${burnTxHash}`,
  };
}

/**
 * Step 3 of Cross-Chain CCTP V2 Deposit:
 * Switches wallet back to Arc Testnet (5042002) and calls `KrestCctpReceiver.relayAndDeposit`,
 * atomically minting 1:1 USDC and auto-deploying it into `AgentVault` -> Circle Morpho V2 yield pool.
 */
export async function relayCctpDepositOnArc(params: {
  config: KrestConfig;
  wallet: ConnectedWallet;
  cctpReceiverAddress: Address;
  message: Hex;
  attestation: Hex;
  lockAsPrincipal: boolean;
}): Promise<{ txHash: Hex; explorerUrl: string }> {
  const { config, wallet, cctpReceiverAddress, message, attestation, lockAsPrincipal } = params;
  if (wallet.provider === "injected") {
    const provider = getEthereumProvider();
    if (provider) {
      await provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: `0x${config.chainId.toString(16)}` }],
      });
    }
  }

  const chain = buildArcChain(config);
  const publicClient = createPublicClient({ chain, transport: http(config.rpcUrl) });
  const { request } = await publicClient.simulateContract({
    address: cctpReceiverAddress,
    abi: KREST_CCTP_RECEIVER_ABI,
    functionName: "relayAndDeposit",
    args: [message, attestation, wallet.address, lockAsPrincipal],
    account: wallet.signer.walletClient.account ?? wallet.address,
  });
  const txHash = await wallet.signer.walletClient.writeContract(request);
  await publicClient.waitForTransactionReceipt({ hash: txHash });

  return {
    txHash,
    explorerUrl: `${config.explorerUrl.replace(/\/+$/, "")}/tx/${txHash}`,
  };
}
