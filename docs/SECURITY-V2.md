# Ratchet v2 Security Model

## Protected assets

- ERC-20 funds held by the treasury.
- Session authorization and remaining caps.
- Payment replay state.
- Owner and guardian authority.
- Deployment and evidence integrity.

## Security invariants

1. Only the owner can increase or change spending authority.
2. A session ID is granted at most once and cannot be revived after revocation.
3. `session.spent <= session.totalCap`.
4. A `(sessionId, paymentId)` pair settles at most once.
5. `remainingBudget <= token.balanceOf(address(this))` after every successful state-changing call.
6. A successful settlement decreases `remainingBudget` and increases session spend by exactly the amount received by the payee.
7. Paused settlement cannot move treasury funds through `spend`.
8. Guardian can pause but only owner can unpause or move funds.
9. Ownership changes require acceptance by the pending owner.
10. Signatures cannot replay across chains, contracts, sessions, or payment IDs.

## Threat model

### Compromised owner

Impact: full treasury loss and arbitrary session administration. Mitigation: multisig ownership, two-step transfer, monitoring, withdrawal events, and operational key separation. Residual risk is explicit: owner is trusted.

### Compromised guardian

Impact: denial of service by pausing. Guardian cannot unpause, create sessions, or move funds. Owner can replace the guardian and unpause.

### Compromised agent

Impact: spending up to the session's remaining cap while active and subject to payee restrictions and shared liquidity. Mitigations: small caps, short windows, allowlists, revocation, and monitoring.

### Malicious relayer

Impact: censorship, delayed submission, or public disclosure of signed payments. It cannot change signed data. Multiple relayers may submit the same authorization; replay protection permits one settlement.

### Malicious or incompatible token

Ratchet v2 is for exact-transfer ERC-20 tokens. Funding and spending verify balance deltas. Fee-on-transfer, rebasing, or otherwise non-exact behavior is rejected. Reentrancy is guarded.

### Signature attacks

EOA signatures require 65-byte canonical ECDSA signatures with valid `v` and low `s`. Contract agents use ERC-1271. EIP-712 binds chain ID and verifying contract. Payment IDs are scoped to sessions.

### Shared-liquidity race

Caps do not reserve funds. One valid session may consume liquidity before another. This is intended and must be visible in product documentation. Separate treasuries are the fallback for guaranteed allocations.

## Emergency behavior

- Guardian or owner pauses `spend`.
- Owner may revoke sessions while paused.
- Owner may withdraw funds while paused.
- Only owner unpauses after incident review.
- Existing legacy deployment must never receive new funds because its exposed immutable owner cannot be rotated.

## Out of scope

- Token solvency or issuer risk.
- Relayer availability guarantees.
- Guaranteed per-session liquidity.
- Private transaction delivery.
- Mainnet readiness without external audit and operational review.
