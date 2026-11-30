'use strict';
// Exports the compiled RatchetV2 ABI + build identity into sdk/v2/abi.json.
// Usage: npm run abi        (write)
//        npm run abi:check  (fail if the committed file is stale)
const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');

const root = path.join(__dirname, '..');
const artifactDir = path.join(root, 'artifacts', 'contracts', 'RatchetV2.sol');
const artifactPath = path.join(artifactDir, 'RatchetV2.json');
const outPath = path.join(root, 'sdk', 'v2', 'abi.json');

if (!fs.existsSync(artifactPath)) {
  console.error('Missing artifact. Run `npm run compile` first.');
  process.exit(1);
}
const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8'));

// Hardhat keeps immutable slot ranges in build-info, not in the artifact file.
// The .dbg.json next to the artifact names the exact build-info file to use.
function buildInfoFile() {
  const dbg = path.join(artifactDir, 'RatchetV2.dbg.json');
  if (fs.existsSync(dbg)) {
    try {
      const meta = JSON.parse(fs.readFileSync(dbg, 'utf8'));
      if (meta.buildInfo) {
        const candidate = path.join(root, 'artifacts', 'build-info', meta.buildInfo);
        if (fs.existsSync(candidate)) return candidate;
      }
    } catch (_) { /* fall through to scanning */ }
  }
  const dir = path.join(root, 'artifacts', 'build-info');
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((n) => n.endsWith('.json'))
    .map((n) => path.join(dir, n))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return files[0] || null;
}

function immutableReferences() {
  const file = buildInfoFile();
  if (!file) return {};
  try {
    const info = JSON.parse(fs.readFileSync(file, 'utf8'));
    const contract = info.output && info.output.contracts
      && info.output.contracts['contracts/RatchetV2.sol']
      && info.output.contracts['contracts/RatchetV2.sol'].RatchetV2;
    const refs = contract && contract.evm && contract.evm.deployedBytecode
      && contract.evm.deployedBytecode.immutableReferences;
    return refs || {};
  } catch (_) {
    return {};
  }
}

// Solidity keys immutable references by AST node id, which is not stable across
// builds or machines. Emit sorted, deduplicated ranges under positional keys so
// `npm run abi:check` is reproducible anywhere.
function normalizeReferences(refs) {
  const groups = new Map();
  for (const arr of Object.values(refs || {})) {
    const ranges = arr
      .map((r) => ({ start: r.start, length: r.length }))
      .sort((a, b) => a.start - b.start || a.length - b.length);
    if (!ranges.length) continue;
    const key = JSON.stringify(ranges);
    if (!groups.has(key)) groups.set(key, ranges);
  }
  const ordered = Array.from(groups.values()).sort((a, b) => a[0].start - b[0].start);
  const out = {};
  ordered.forEach((ranges, i) => { out[String(i)] = ranges; });
  return out;
}

const out = {
  contractName: artifact.contractName,
  abi: artifact.abi,
  // Immutables (token, chain id, domain separator) are patched into deployed
  // runtime code. These ranges let verification normalize a live deployment
  // back to this exact build before hashing.
  immutableReferences: normalizeReferences(immutableReferences()),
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