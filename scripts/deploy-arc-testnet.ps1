$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$ContractsDir = Join-Path $Root "contracts"
$Forge = Join-Path $env:USERPROFILE ".foundry\bin\forge.exe"
$Cast = Join-Path $env:USERPROFILE ".foundry\bin\cast.exe"

if (-not (Test-Path $Forge)) {
    throw "Foundry forge.exe not found at $Forge"
}

# Load environment variables from root .env and contracts/.env
$EnvFiles = @((Join-Path $Root ".env"), (Join-Path $ContractsDir ".env"))
foreach ($f in $EnvFiles) {
    if (Test-Path $f) {
        Get-Content $f | ForEach-Object {
            $line = $_.Trim()
            if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
                $parts = $line.Split("=", 2)
                $k = $parts[0].Trim()
                $v = $parts[1].Trim().Trim('"').Trim("'")
                if ($v -and -not [Environment]::GetEnvironmentVariable($k)) {
                    [Environment]::SetEnvironmentVariable($k, $v)
                }
            }
        }
    }
}

$DeployerKey = [Environment]::GetEnvironmentVariable("KREST_DEPLOYER_PRIVATE_KEY")
if (-not $DeployerKey) { $DeployerKey = [Environment]::GetEnvironmentVariable("DEPLOYER_PRIVATE_KEY") }
if (-not $DeployerKey) { $DeployerKey = [Environment]::GetEnvironmentVariable("PRIVATE_KEY") }
if (-not $DeployerKey) {
    throw "Missing KREST_DEPLOYER_PRIVATE_KEY or DEPLOYER_PRIVATE_KEY in .env or contracts/.env"
}
if (-not $DeployerKey.StartsWith("0x")) {
    $DeployerKey = "0x$DeployerKey"
}
[Environment]::SetEnvironmentVariable("KREST_DEPLOYER_PRIVATE_KEY", $DeployerKey)

$RpcUrl = [Environment]::GetEnvironmentVariable("NEXT_PUBLIC_ARC_RPC_URL")
if (-not $RpcUrl) { $RpcUrl = "https://rpc.testnet.arc.io" }
[Environment]::SetEnvironmentVariable("NEXT_PUBLIC_ARC_RPC_URL", $RpcUrl)

$ExplorerUrl = "https://testnet.arcscan.app"
$UsdcAddr = "0x3600000000000000000000000000000000000000"
$EurcAddr = "0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a"
$MorphoUsdcVault = "0xAabbeF1D3971c710276ed41eC791BbE14CdB8E88"

$DeployerAddr = (& $Cast wallet address --private-key $DeployerKey).Trim()
Write-Host "Deployer address: $DeployerAddr"

$NativeBal = (& $Cast balance $DeployerAddr --rpc-url $RpcUrl).Trim()
$UsdcBal = (& $Cast call $UsdcAddr "balanceOf(address)(uint256)" $DeployerAddr --rpc-url $RpcUrl).Trim()
Write-Host "Arc Testnet native gas balance (wei): $NativeBal"
Write-Host "Arc Testnet USDC ERC-20 balance (6-dec units): $UsdcBal"

# Generate or load demo agent keypair if missing
$DemoAgentKey = [Environment]::GetEnvironmentVariable("KREST_DEMO_AGENT_PRIVATE_KEY")
if (-not $DemoAgentKey) {
    $walletOut = (& $Cast wallet new) | Out-String
    $m = [regex]::Match($walletOut, "Private key:\s*(0x[0-9a-fA-F]{64})")
    if (-not $m.Success) { throw "Failed to generate demo agent keypair." }
    $DemoAgentKey = $m.Groups[1].Value
    Write-Host "Generated fresh Demo Agent keypair."
}
$DemoAgentAddr = (& $Cast wallet address --private-key $DemoAgentKey).Trim()
[Environment]::SetEnvironmentVariable("NEXT_PUBLIC_DEMO_AGENT_ADDRESS", $DemoAgentAddr)
[Environment]::SetEnvironmentVariable("NEXT_PUBLIC_DEMO_MERCHANT_ADDRESS", $DeployerAddr)
[Environment]::SetEnvironmentVariable("NEXT_PUBLIC_YIELD_STRATEGY_ADDRESS", $MorphoUsdcVault)

Write-Host "Demo Agent address: $DemoAgentAddr"
Write-Host "Deploying Krest protocol contracts (with live Morpho V2 + CCTP V2 Receiver) to Arc Testnet ($RpcUrl)..."

Push-Location $ContractsDir
try {
    & $Forge script script/DeployArc.s.sol:DeployArc `
        --rpc-url $RpcUrl `
        --broadcast `
        -vv
} finally {
    Pop-Location
}

if ($LASTEXITCODE -ne 0) {
    throw "Forge deployment script failed with exit code $LASTEXITCODE"
}

$BroadcastJsonPath = Join-Path $ContractsDir "broadcast\DeployArc.s.sol\5042002\run-latest.json"
if (-not (Test-Path $BroadcastJsonPath)) {
    throw "Broadcast receipt not found at $BroadcastJsonPath"
}

$Broadcast = Get-Content $BroadcastJsonPath -Raw | ConvertFrom-Json
$OracleGuardAddr = ($Broadcast.transactions | Where-Object { $_.contractName -eq "OracleGuard" } | Select-Object -First 1).contractAddress
$EurcStrategyAddr = ($Broadcast.transactions | Where-Object { $_.contractName -eq "ArcYieldStrategy" } | Select-Object -First 1).contractAddress
$AgentVaultAddr = ($Broadcast.transactions | Where-Object { $_.contractName -eq "AgentVault" } | Select-Object -First 1).contractAddress
$CctpReceiverAddr = ($Broadcast.transactions | Where-Object { $_.contractName -eq "KrestCctpReceiver" } | Select-Object -First 1).contractAddress

if (-not $OracleGuardAddr -or -not $AgentVaultAddr -or -not $CctpReceiverAddr) {
    throw "Could not extract deployed contract addresses from $BroadcastJsonPath"
}

# Fund Demo Agent with 0.5 USDC native gas so it can execute live x402 transactions on /demo
Write-Host "Funding Demo Agent ($DemoAgentAddr) with 0.5 USDC gas on Arc Testnet..."
& $Cast send $DemoAgentAddr --value 500000000000000000 --private-key $DeployerKey --rpc-url $RpcUrl | Out-Null

# Seed Demo Treasury directly on the live Arc node (executes real native-USDC precompile + Morpho V2 deposit)
Write-Host "Approving AgentVault for 14 USDC on Arc Testnet..."
& $Cast send $UsdcAddr "approve(address,uint256)" $AgentVaultAddr 14000000 --private-key $DeployerKey --rpc-url $RpcUrl | Out-Null

Write-Host "Depositing 10 USDC as Locked Principal (auto-deploying into Circle Earn · Morpho Vault V2)..."
& $Cast send $AgentVaultAddr "deposit(address,uint256,bool)" $UsdcAddr 10000000 true --private-key $DeployerKey --rpc-url $RpcUrl

Write-Host "Depositing 4 USDC into Spendable Yield Pool (ready for 1-Click Demo x402 bench)..."
& $Cast send $AgentVaultAddr "deposit(address,uint256,bool)" $UsdcAddr 4000000 false --private-key $DeployerKey --rpc-url $RpcUrl

$EnvContent = @"
# Circle Arc Network Configuration (testnet | mainnet | local)
NEXT_PUBLIC_ARC_NETWORK=testnet
NEXT_PUBLIC_ARC_CHAIN_ID=5042002
NEXT_PUBLIC_ARC_RPC_URL=$RpcUrl
NEXT_PUBLIC_ARC_EXPLORER_URL=$ExplorerUrl

# Krest Live Arc Testnet Smart Contracts
NEXT_PUBLIC_ORACLE_GUARD_ADDRESS=$OracleGuardAddr
NEXT_PUBLIC_AGENT_VAULT_ADDRESS=$AgentVaultAddr
NEXT_PUBLIC_YIELD_STRATEGY_ADDRESS=$MorphoUsdcVault
NEXT_PUBLIC_EURC_YIELD_STRATEGY_ADDRESS=$EurcStrategyAddr
NEXT_PUBLIC_CCTP_RECEIVER_ADDRESS=$CctpReceiverAddr

# Circle Arc Testnet Canonical Stablecoin ERC-20 Addresses
NEXT_PUBLIC_USDC_ADDRESS=$UsdcAddr
NEXT_PUBLIC_EURC_ADDRESS=$EurcAddr

# Public Demo Accounts
NEXT_PUBLIC_DEPLOYER_ADDRESS=$DeployerAddr
NEXT_PUBLIC_DEMO_AGENT_ADDRESS=$DemoAgentAddr
NEXT_PUBLIC_DEMO_MERCHANT_ADDRESS=$DeployerAddr

# Secret Keys (gitignored - NEVER commit)
KREST_DEPLOYER_PRIVATE_KEY=$DeployerKey
KREST_DEMO_AGENT_PRIVATE_KEY=$DemoAgentKey
"@

Set-Content -Path (Join-Path $Root ".env") -Value $EnvContent -Encoding UTF8

Write-Host ""
Write-Host "=== KREST DEPLOYED LIVE ON ARC TESTNET (CHAIN ID 5042002) ==="
Write-Host "OracleGuard:               $OracleGuardAddr ($ExplorerUrl/address/$OracleGuardAddr)"
Write-Host "Morpho V2 USDC Strategy:   $MorphoUsdcVault ($ExplorerUrl/address/$MorphoUsdcVault)"
Write-Host "EURC Yield Strategy:       $EurcStrategyAddr ($ExplorerUrl/address/$EurcStrategyAddr)"
Write-Host "AgentVault:                $AgentVaultAddr ($ExplorerUrl/address/$AgentVaultAddr)"
Write-Host "KrestCctpReceiver (Dom 26):$CctpReceiverAddr ($ExplorerUrl/address/$CctpReceiverAddr)"
Write-Host "Deployer/Merchant:         $DeployerAddr"
Write-Host "Demo Agent:                $DemoAgentAddr"
Write-Host "Root .env written successfully."
