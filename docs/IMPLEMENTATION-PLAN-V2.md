# Ratchet v2 Implementation Plan

## Milestone 1: contract core

- Two-step ownership and guardian pause.
- Immutable sessions with fixed restriction mode.
- Session-scoped payment IDs.
- Canonical EOA and ERC-1271 validation.
- Exact-transfer token accounting.
- Withdrawal, surplus synchronization, and surplus recovery.
- Observable events and structured custom errors.

Acceptance: compile on Solidity 0.8.24 / Shanghai and pass lifecycle, accounting, signature, pause, and access-control tests.

## Milestone 2: SDK and CLI

- Exact decimal parsing with `parseUnits`.
- Generated ABI artifact consumption.
- Explicit v2 deployment configuration.
- Raw `eth_chainId` and runtime bytecode checks.
- Structured custom-error decoding.
- Operator commands for pause, unpause, withdraw, ownership, and guardian changes.

Acceptance: SDK executes a complete local grant/sign/relay/verify flow.

## Milestone 3: assurance

- Malformed/high-s/wrong-domain signature tests.
- Regrant/revival regression tests.
- Session-scoped replay tests.
- False-return, fee-on-transfer, and reentrant token tests.
- Property/invariant tests for accounting and authorization.
- CI for clean install, compile, tests, coverage, and dependency reporting.

Acceptance: all tests pass from a clean checkout and security invariants are represented by executable tests.

## Milestone 4: migration and evidence

- Mark legacy deployment demo-only.
- Deploy v2 from a fresh key and transfer ownership to a multisig.
- Publish a machine-readable deployment manifest.
- Produce mined success and status-0 failure receipts for public claims.
- Update the site from the manifest rather than duplicated hand-written state.

Acceptance: a third party can reproduce build identity and verify each published on-chain claim.
