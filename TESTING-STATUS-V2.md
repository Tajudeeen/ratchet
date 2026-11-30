# Ratchet v2 Testing Status

## 2026-11-30 — local verification

Commands:

```bash
npm ci
npm run compile
npm run abi:check
npm test
```

Result: **40 passing**.

| Suite | Tests | Coverage focus |
|---|---:|---|
| `test/ratchet-v2.cjs` | 13 | ownership, pause, immutable sessions, allowlists, replay, caps, signatures, ERC-1271, surplus, fee-on-transfer |
| `test/ratchet-v2-reentrancy.cjs` | 2 | reentrant token during settlement and withdrawal |
| `test/ratchet-v2-invariants.cjs` | 2 | seeded random operation sequences, accounting invariants, duplicate settlement |
| `test/sdk/v2-client.cjs` | 7 | exact amount parsing, chain/domain checks, preflight, signing, relaying, receipts, error decoding |
| `test/build-identity.cjs` | 1 | immutable-slot normalization and committed-build matching |
| legacy v1 suites | 15 | preserved historical contract and SDK behavior |

## Compiler and build identity

- Solidity `0.8.24`, `evmVersion: shanghai`, optimizer enabled, 200 runs.
- `sdk/v2/abi.json` is generated from compiler output and checked by `npm run abi:check`.
- Deployment verification normalizes immutable slots before comparing live runtime code to the committed build hash.

## Internal review\n\nSee [`docs/AUDIT-INTERNAL-V2.md`](docs/AUDIT-INTERNAL-V2.md). This is an internal review, not an external audit.\n\n## Dependency status

`npm audit --omit=dev` reports no runtime dependency findings. The remaining
advisories are in development tooling. Track and update them deliberately; do
not run `npm audit fix --force` without re-running transactions and bytecode
identity checks.

## Not verified

- No external security audit.
- No mainnet deployment.
- No formal verification.
- Randomized invariant testing is deterministic JavaScript property testing, not
  a symbolic or fuzz-engine proof.
- Relayer availability, RPC redundancy, and production monitoring are deployment
  responsibilities, not properties of the contract.
