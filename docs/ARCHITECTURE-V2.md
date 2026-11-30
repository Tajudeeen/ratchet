# Ratchet v2 Architecture

## Product boundary

Ratchet v2 is an on-chain treasury authorization primitive for multiple AI agents that share one ERC-20 balance. An agent signs an EIP-712 payment authorization; any relayer may submit it; the contract enforces session scope before transferring funds.

Ratchet is not a wallet, relayer service, accounting database, or guaranteed reservation system.

## Chosen liquidity model

Ratchet v2 uses **unreserved shared liquidity**. A session's `totalCap` is an authorization ceiling, not a guaranteed allocation. Sessions compete for the current shared budget. Integrators that require guaranteed allocations should deploy separate treasuries or build a reservation layer.

## Components

- `RatchetV2.sol`: treasury accounting, immutable sessions, replay protection, signatures, pause, and token settlement.
- SDK: typed-data construction, exact amount parsing, chain/deployment verification, submission, receipt/error decoding.
- CLI: operator and agent workflows using environment-provided keys for testnet only.
- Evidence tooling: reproducible deployment and transaction manifests tied to a commit and runtime bytecode hash.
- Static site: product explanation and legacy demonstration; it is not an authority for contract state.

## Actors and permissions

| Actor | Capability |
|---|---|
| Owner (recommended: multisig) | Fund/withdraw, create and revoke sessions, manage payees, transfer ownership, set guardian, unpause |
| Guardian | Pause settlement during an incident; cannot move funds or unpause |
| Agent | Sign payments within one immutable session |
| Relayer | Submit signed payments and pay gas; cannot alter signed fields |
| Payee | Receive the configured ERC-20 token |

## Session lifecycle

`NONE -> ACTIVE -> REVOKED`

Expiry is time-derived. A session ID can be granted exactly once and can never be revived, overwritten, extended, or have its signer/caps increased. Changed authority requires a new session ID. Payee allowlist entries may be changed by the owner while the session exists; restriction mode is fixed when granted.

## Fund flow

1. Owner approves the Ratchet contract for an exact amount.
2. `fund` verifies the contract receives exactly that amount and increases `remainingBudget`.
3. Agent signs a payment containing session, agent, payee, amount, session-scoped payment ID, and deadline.
4. Relayer calls `spend`.
5. Contract validates lifecycle, caps, replay protection, signature, allowlist, and shared liquidity.
6. Contract marks the payment used and decrements accounting before the token call.
7. Contract verifies the token moved the exact amount to the payee.

Direct token transfers are unaccounted surplus. The owner may either incorporate all surplus with `syncSurplus` or recover surplus without touching the accounted budget.

## Trust boundaries

- The owner can authorize and withdraw all treasury funds. Production ownership must be a multisig.
- The guardian can temporarily deny settlement but cannot steal funds.
- The token contract is trusted not to rebase balances during a transaction. Ratchet rejects non-exact transfers.
- RPC responses are untrusted convenience data; contract execution is authoritative.
- Relayers can censor or delay but cannot forge or mutate payment authorizations.
- Agents can spend up to their caps while active. A compromised agent can race other sessions for unreserved liquidity.

## Deployment

Ratchet v2 is a new immutable deployment. The legacy Ratchet deployment is not upgradeable and must remain demo-only. Deployment output must record chain ID, token, owner, guardian, deployment transaction, commit, compiler settings, and runtime bytecode hash.
