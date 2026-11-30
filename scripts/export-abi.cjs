'use strict';
// Exports the compiled RatchetV2 ABI + build identity into sdk/v2/abi.json.
// Usage: npm run abi        (write)
//        npm run abi:check  (fail if the committed file is stale)
const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');

const root = path.join(__dirname, '..');
const artifactPath = path.join(root, 'artifacts', 'contracts', 'RatchetV2.sol', 'RatchetV2.json');
const outPath = path.join(root, 'sdk', 'v2', 'abi.json');

if (!fs.existsSync(artifactPath)) {
  console.error('Missing artifact. Run `npm run compile` first.');
  process.exit(1);
}
const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8'));

// Hardhat keeps immutable slot ranges in build-info, not in the artifact file.
function immutableReferences() {
  const dir = path.join(root, 'artifacts', 'build-info');
  if (!fs.existsSync(dir)) return {};
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const info = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      const contract = info.output && info.output.contracts
        && info.output.contracts['contracts/RatchetV2.sol']
        && info.output.contracts['contracts/RatchetV2.sol'].RatchetV2;
      const refs = contract && contract.evm && contract.evm.deployedBytecode
        && contract.evm.deployedBytecode.immutableReferences;
      if (refs) return refs;
    } catch (_) { /* try the next build-info file */ }
  }
  return {};
}

const out = {
  contractName: artifact.contractName,
  abi: artifact.abi,
  // Immutables (token, chain id, domain separator) are patched into deployed
  // runtime code. These ranges let verification normalize a live deployment
  // back to this exact build before hashing.
  immutableReferences: immutableReferences(),
  deployedBytecodeHash: ethers.keccak256(artifact.deployedBytecode),
};
const next = JSON.stringify(out, null, 2) + '\n';

if (process.argv.includes('--check')) {
  const current = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : '';
  if (current !== next) {
    console.error('sdk/v2/abi.json is stale. Run `npm run abi` and commit the result.');
    process.exit(1);
  }
  console.log('sdk/v2/abi.json is in sync with the compiled contract.');
} else {
  fs.writeFileSync(outPath, next);
  console.log('Wrote', path.relative(root, outPath));
}
