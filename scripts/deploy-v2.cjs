'use strict';
/**
 * Deploy RatchetV2 and write a reproducible deployment manifest.
 *
 * Required env:
 *   DEPLOYER_PRIVATE_KEY   0x-prefixed key (managed by hardhat.config.cjs)
 *   GUARDIAN_ADDRESS       pause-only guardian; may be the same multisig later
 *   TOKEN_ADDRESS          exact-transfer ERC-20 used as treasury asset
 *
 * Optional:
 *   AEVUM_RPC_URL          defaults to https://rpc-test.qday.info
 *   RATCHET_MANIFEST       output path (default deployments/<network>.json)
 *   FORCE_MANIFEST=1       overwrite an existing manifest
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { ethers, network } = require('hardhat');
const sdk = require('../sdk/v2');
const { isDisclosedDeployer } = require('../lib/unsafe-addresses.cjs');

async function main() {
  const guardian = process.env.GUARDIAN_ADDRESS;
  const tokenAddress = process.env.TOKEN_ADDRESS;
  if (!guardian || !ethers.isAddress(guardian) || guardian === ethers.ZeroAddress) {
    throw new Error('GUARDIAN_ADDRESS must be a valid non-zero address');
  }
  if (!tokenAddress || !ethers.isAddress(tokenAddress) || tokenAddress === ethers.ZeroAddress) {
    throw new Error('TOKEN_ADDRESS must be a valid non-zero address');
  }
  if (!process.env.DEPLOYER_PRIVATE_KEY) throw new Error('DEPLOYER_PRIVATE_KEY is required');

  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const [deployer] = await ethers.getSigners();
  const deployerAddress = await deployer.getAddress();
  if (isDisclosedDeployer(deployerAddress)) {
    throw new Error(
      'Refusing to deploy from the disclosed legacy deployer ' + deployerAddress +
      '. Use a fresh key; see docs/DEPLOYMENT-STATUS.md.'
    );
  }

  const tokenCode = await ethers.provider.getCode(tokenAddress);
  if (tokenCode === '0x') throw new Error('TOKEN_ADDRESS has no code on this chain');

  const Ratchet = await ethers.getContractFactory('RatchetV2');
  const deployGasLimit = BigInt(process.env.DEPLOY_GAS_LIMIT || 12_000_000);
  const ratchet = await Ratchet.deploy(tokenAddress, guardian, { gasLimit: deployGasLimit });
  await ratchet.waitForDeployment();
  const address = await ratchet.getAddress();
  const deployTx = ratchet.deploymentTransaction();
  const receipt = await deployTx.wait(1);
  if (!receipt || receipt.status !== 1) throw new Error('deployment transaction failed');

  const runtimeCode = await ethers.provider.getCode(address);
  const runtimeHash = ethers.keccak256(runtimeCode);
  const normalized = normalizeRuntime(runtimeCode, sdk.immutableReferences);
  if (normalized !== sdk.deployedBytecodeHash) {
    throw new Error('deployed code does not match the committed build: ' + normalized + ' != ' + sdk.deployedBytecodeHash);
  }

  const onchainToken = await ratchet.token();
  const onchainOwner = await ratchet.owner();
  const onchainGuardian = await ratchet.guardian();
  if (onchainToken.toLowerCase() !== tokenAddress.toLowerCase()) throw new Error('token getter mismatch');
  if (onchainOwner.toLowerCase() !== deployerAddress.toLowerCase()) throw new Error('owner getter mismatch');
  if (onchainGuardian.toLowerCase() !== guardian.toLowerCase()) throw new Error('guardian getter mismatch');

  const manifestPath = path.resolve(
    process.cwd(),
    process.env.RATCHET_MANIFEST || path.join('deployments', network.name === 'aevum' ? 'aevum-testnet.json' : network.name + '.json')
  );
  if (fs.existsSync(manifestPath) && process.env.FORCE_MANIFEST !== '1') {
    throw new Error('manifest already exists (set FORCE_MANIFEST=1 to overwrite): ' + manifestPath);
  }
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });

  let commit = 'unknown';
  try { commit = execSync('git rev-parse HEAD', { cwd: process.cwd(), encoding: 'utf8' }).trim(); } catch (_) {}

  const manifest = {
    schema: 1,
    name: 'RatchetV2',
    network: network.name,
    chainId,
    rpc: process.env.AEVUM_RPC_URL || 'https://rpc-test.qday.info',
    explorer: process.env.EXPLORER_URL || (chainId === 44005 ? 'https://explorer-test.qday.info' : null),
    address,
    token: ethers.getAddress(tokenAddress),
    decimals: Number(process.env.TOKEN_DECIMALS || 6),
    owner: ethers.getAddress(onchainOwner),
    guardian: ethers.getAddress(onchainGuardian),
    deployTx: deployTx.hash,
    deployBlock: Number(receipt.blockNumber),
    commit,
    compiler: '0.8.24',
    evmVersion: 'shanghai',
    buildHash: sdk.deployedBytecodeHash,
    runtimeHash,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

  console.log('RatchetV2:', address);
  console.log('owner:', onchainOwner, '(transfer to a multisig before production use)');
  console.log('guardian:', onchainGuardian);
  console.log('buildHash:', sdk.deployedBytecodeHash);
  console.log('runtimeHash:', runtimeHash);
  console.log('manifest:', path.relative(process.cwd(), manifestPath));
}

function normalizeRuntime(code, immutableReferences) {
  const bytes = ethers.getBytes(code);
  for (const refs of Object.values(immutableReferences || {})) {
    for (const ref of refs) {
      bytes.fill(0, ref.start, ref.start + ref.length);
    }
  }
  return ethers.keccak256(bytes);
}

main().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
