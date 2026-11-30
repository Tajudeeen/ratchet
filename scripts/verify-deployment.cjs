'use strict';
/**
 * Verify a published RatchetV2 deployment against the committed build.
 * Reads RATCHET_MANIFEST (default deployments/aevum-testnet.json).
 */
const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');
const sdk = require('../sdk/v2');
const { isCompromisedDeployment } = require('../lib/unsafe-addresses.cjs');
require('../lib/env.cjs').loadEnv();

async function main() {
  const file = path.resolve(process.cwd(), process.env.RATCHET_MANIFEST || 'deployments/aevum-testnet.json');
  if (!fs.existsSync(file)) throw new Error('manifest not found: ' + file);
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));

  if (isCompromisedDeployment(m.address)) {
    console.error('REFUSED: ' + m.address + ' is a known-compromised deployment. See docs/DEPLOYMENT-STATUS.md.');
    process.exit(1);
  }

  const client = sdk.createClient({
    rpc: m.rpc,
    chainId: m.chainId,
    address: m.address,
    decimals: m.decimals == null ? 6 : m.decimals,
    explorer: m.explorer,
  });

  const deployment = await client.assertDeployment();
  const code = await client.provider.getCode(m.address);
  const runtimeHash = ethers.keccak256(code);
  const normalized = normalizeRuntime(code, sdk.immutableReferences);

  const checks = {
    chainId: deployment.chainId === Number(m.chainId),
    runtimeHash: runtimeHash === m.runtimeHash,
    buildHash: normalized === m.buildHash,
    committedBuild: m.buildHash === sdk.deployedBytecodeHash,
  };
  const result = { manifest: path.relative(process.cwd(), file), address: m.address, ...checks, runtimeHash, normalizedBuildHash: normalized };
  console.log(JSON.stringify(result, null, 2));
  if (Object.values(checks).some((ok) => !ok)) process.exit(1);
}

function normalizeRuntime(code, immutableReferences) {
  const bytes = ethers.getBytes(code);
  for (const refs of Object.values(immutableReferences || {})) {
    for (const ref of refs) bytes.fill(0, ref.start, ref.start + ref.length);
  }
  return ethers.keccak256(bytes);
}

main().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
