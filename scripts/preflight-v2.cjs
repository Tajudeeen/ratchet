'use strict';
/**
 * Read-only deployment preflight. Does not broadcast or reveal private keys.
 * Exit codes: 0 ready, 1 not ready, 2 missing/invalid configuration.
 */
require('../lib/env.cjs').loadEnv();
const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');
const sdk = require('../sdk/v2');
const { isDisclosedDeployer } = require('../lib/unsafe-addresses.cjs');

async function main() {
  const required = ['DEPLOYER_PRIVATE_KEY', 'GUARDIAN_ADDRESS', 'TOKEN_ADDRESS'];
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length) {
    console.error('MISSING_ENV: ' + missing.join(', '));
    process.exit(2);
  }

  const key = process.env.DEPLOYER_PRIVATE_KEY;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
    console.error('INVALID_ENV: DEPLOYER_PRIVATE_KEY must be 0x-prefixed 32-byte hex');
    process.exit(2);
  }
  const guardian = process.env.GUARDIAN_ADDRESS;
  const token = process.env.TOKEN_ADDRESS;
  if (!ethers.isAddress(guardian) || guardian === ethers.ZeroAddress) {
    console.error('INVALID_ENV: GUARDIAN_ADDRESS must be a non-zero address');
    process.exit(2);
  }
  if (!ethers.isAddress(token) || token === ethers.ZeroAddress) {
    console.error('INVALID_ENV: TOKEN_ADDRESS must be a non-zero address');
    process.exit(2);
  }

  const rpc = process.env.AEVUM_RPC_URL || 'https://rpc-test.qday.info';
  const expectedChain = Number(process.env.AEVUM_CHAIN_ID || 44005);
  const provider = new ethers.JsonRpcProvider(rpc, expectedChain, { staticNetwork: true });
  const rawChain = await provider.send('eth_chainId', []);
  const chainId = Number(BigInt(rawChain));
  const wallet = new ethers.Wallet(key, provider);
  const deployer = await wallet.getAddress();

  const [balance, tokenCode] = await Promise.all([
    provider.getBalance(deployer),
    provider.getCode(token),
  ]);

  const artifactPath = path.join(__dirname, '..', 'artifacts', 'contracts', 'RatchetV2.sol', 'RatchetV2.json');
  if (!fs.existsSync(artifactPath)) throw new Error('missing RatchetV2 artifact; run npm run compile');
  const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8'));
  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, wallet);
  const deployTx = await factory.getDeployTransaction(token, guardian);

  let gasEstimate = null;
  try {
    gasEstimate = await provider.estimateGas({ ...deployTx, from: deployer });
  } catch (err) {
    gasEstimate = null;
  }
  const fee = await provider.getFeeData();
  const gasPrice = fee.maxFeePerGas || fee.gasPrice || 0n;
  const gasLimit = BigInt(process.env.DEPLOY_GAS_LIMIT || 12_000_000);
  const estimatedCost = gasEstimate ? gasEstimate * gasPrice : null;

  const checks = {
    chain: chainId === expectedChain,
    tokenHasCode: tokenCode !== '0x',
    guardianNonZero: guardian !== ethers.ZeroAddress,
    gasLimitCoversEstimate: gasEstimate ? gasLimit >= gasEstimate : false,
    balanceCoversEstimate: estimatedCost ? balance >= estimatedCost : false,
    deployerIsFresh: !isDisclosedDeployer(deployer),
  };
  const ready = Object.values(checks).every(Boolean);

  console.log(JSON.stringify({
    ready,
    rpc,
    chainId,
    expectedChain,
    deployer,
    nativeBalance: ethers.formatEther(balance),
    token,
    tokenCodeBytes: (tokenCode.length - 2) / 2,
    guardian,
    gasEstimate: gasEstimate ? gasEstimate.toString() : null,
    gasLimit: gasLimit.toString(),
    gasPrice: gasPrice.toString(),
    estimatedCost: estimatedCost ? ethers.formatEther(estimatedCost) : null,
    buildHash: sdk.deployedBytecodeHash,
    checks,
  }, null, 2));

  if (!ready) process.exit(1);
}

main().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
