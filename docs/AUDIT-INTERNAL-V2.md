# Ratchet v2 Internal Security Review

**Date:** 2026-11-30
**Scope:** `contracts/RatchetV2.sol`, `sdk/v2`, `cli/ratchet-v2.cjs`, deployment and verification scripts.
**Status:** Internal review only. This is **not** an external audit, formal verification, or mainnet approval.

## Method

- Manual review against the threat model in `docs/SECURITY-V2.md`.
- Executable unit, integration, adversarial, reentrancy, and randomized invariant tests.
- Build-identity verification against compiler output and normalized runtime bytecode.
- Dependency audit for runtime and development tooling.
- Static analyzer installation was unavailable in the build environment; no Slither/Mythril result is claimed.

## Findings and disposition

| ID | Finding | Severity | Disposition |
|---|---|---:|---|
| R-01 | Legacy owner is immutable and its deployer key was disclosed | High (legacy) | Legacy frozen; v2 uses two-step ownership and recommends multisig |
| R-02 | Session IDs could be overwritten and revoked sessions revived | High | Fixed: session IDs grant once and cannot be changed or revived |
| R-03 | Payment IDs were global rather than session-scoped | Medium | Fixed: `usedPaymentIds[sessionId][paymentId]` |
| R-04 | Low-level `ecrecover` accepted malformed/noncanonical signatures | Medium | Fixed: 65-byte length, valid `v`, low-`s`, zero-result checks |
| R-05 | EOA-only signature support | Medium | Fixed: ERC-1271 contract-agent support |
| R-06 | Token accounting assumed exact transfers | Medium | Fixed: funding, settlement, withdrawal, and surplus paths verify exact balance deltas |
| R-07 | No treasury withdrawal or recovery path | Medium | Fixed: `withdraw`, `syncSurplus`, `recoverSurplus` |
| R-08 | SDK amount conversion used floating point | Medium | Fixed: exact decimal parsing with `parseUnits` |
| R-09 | SDK ABI could drift from the contract | Medium | Fixed: generated `sdk/v2/abi.json` plus `abi:check` |
| R-10 | No CI or adversarial regression layer | Medium | Fixed: CI, reentrancy, malformed-signature, fee-on-transfer, randomized invariants |
| R-11 | Evidence language could overstate unmined reverts | Low (legacy) | Legacy lesson retained; v2 deployment tooling records hashes/receipts |
| R-12 | Development toolchain advisories remain | Low/Medium | Runtime dependencies audit clean; dev-only high findings require a deliberate Hardhat 3 migration |

## Residual risks

1. **Owner trust.** The owner can authorize and withdraw all treasury funds. Production must use a multisig and operational controls.
2. **Unreserved liquidity.** Session caps are authorization ceilings, not guaranteed allocations. Competing agents can consume shared liquidity.
3. **Token assumptions.** The contract supports exact-transfer ERC-20 tokens and rejects non-exact behavior. Token issuer, pause, blacklist, and solvency risks remain external.
4. **Relayer censorship.** A relayer can delay or refuse a signed payment. Multiple relayers or direct submission are required for liveness.
5. **Guardian denial of service.** The guardian can pause settlement. It cannot move funds or unpause.
6. **No external audit.** A mainnet launch requires independent review, fuzzing/invariant tooling, operational rehearsal, and monitoring.
7. **No formal verification.** Randomized tests are deterministic property tests, not a proof.
8. **Dev-only dependency findings.** Full-tree `npm audit` reports 19 findings, including 2 high; runtime dependencies report zero. The high dev findings require a breaking Hardhat 3 upgrade.

## Verification evidence

- `npm test` → **40 passing**
- `npm run abi:check` → in sync
- `npm audit --omit=dev --audit-level=high` → **0 vulnerabilities**
- `test/build-identity.cjs` → live runtime code matches the committed build after immutable-slot normalization
- Reentrancy tests → state rollback on malicious token callbacks
- Randomized invariants → accounting, caps, and replay safety across 60 operations\n- Deployment dry run on a disposable local chain → deploy manifest generated and independently verified

## Release gate

Do not call this production-ready until:

- an independent audit is complete;
- owner authority is a multisig;
- a canary deployment is funded and settled;
- monitoring and incident response are live;
- the deployment manifest is published and independently verified.
