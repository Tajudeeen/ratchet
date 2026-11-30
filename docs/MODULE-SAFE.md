# Installing Ratchet on an existing Safe

This is the adoption path. `RatchetV2` is a standalone treasury; `RatchetModule`
is the same idea installed **inside a Safe you already use**. It never holds
funds, so there is nothing to migrate, bridge, or trust with custody.

## Why a module instead of a new treasury

| | Standalone `RatchetV2` | `RatchetModule` on a Safe |
|---|---|---|
| Where the money lives | A new contract you must fund | Your existing Safe |
| Adoption cost | New address, new funding, new ops | Enable one module |
| What can be spent | Whatever you funded | Whatever the Safe already holds |
| Failure mode if abandoned | Funds stranded in the contract | Disable the module, funds untouched |
| Accounting safety | Internal `remainingBudget` | The Safe's real balance is the limit |

Both enforce the same session rules. The module is simply the version a treasury
operator can actually say yes to.

## What it enforces

- A session is bound to **one agent address** and cannot be created twice,
  overwritten, regranted, or revived.
- **Per-call cap** and **total cap** per session, plus a validity window.
- The agent **signs** an EIP-712 `Payment`; any relayer can submit it, so the
  agent never needs gas.
- **Payment IDs are scoped to a session**, so two agents can never collide and a
  retry cannot double-charge.
- **Revocation is permanent.** `revokeSession` has no inverse.
- Optional **payee allowlist** per session.
- Owner can **pause** everything; the guardian-less design keeps the surface small.

## The property worth caring about

Every settlement proves the money moved **exactly** once, on **both** sides:

1. `balanceOf(safe)` must drop by exactly `amount`.
2. `balanceOf(payee)` must rise by exactly `amount`.

If either check fails — fee-on-transfer token, false-return token, partial
transfer, or a token that debits without crediting — the whole transaction
reverts and no session state is consumed. That is what "the treasury can't lie
about what it spent" means in practice, and it is the part most session-key
implementations do not check.

The module can only ever call `transfer` on the one configured token. It cannot
be repurposed to call arbitrary contracts, even by a compromised relayer.

## Install (testnet first)

1. Deploy `RatchetModule(executor = your Safe, token = your ERC-20)`.
   `executor` and `token` are immutable.
2. On the Safe, **enable the module** (Safe UI → Apps → Modules, or
   `enableModule(moduleAddress)` executed by the Safe).
3. Confirm `module.executor() == safe` and `module.token() == token`.
4. Grant a session **through the Safe** (a module admin call the Safe executes):

```solidity
// executed by the Safe, not by an EOA
grantSession(
  sessionId,        // bytes32, unique per authority grant
  agent,            // the agent's signing address
  perCallCap,       // e.g. 5e6 for 5 USDC at 6 decimals
  totalCap,         // e.g. 50e6
  validAfter,       // unix seconds
  validBefore,      // unix seconds
  payeeRestricted   // false for open, true to require an allowlist
);
```

5. The agent signs off-chain; a relayer calls `spend(payment, signature)`.

The EIP-712 domain is `name: "Ratchet"`, `version: "2"`,
`verifyingContract: <module address>`. It is the same typed-data shape as
`RatchetV2`, so `sdk/v2` builds, preflights, signs and submits against a module
address unchanged. The module has no internal budget getter, so preflight reports
`budget: null` and relies on the Safe balance the contract checks.

## What it does not do

- It does not custody funds, so it cannot guarantee a payment will succeed if the
  Safe is drained elsewhere. Caps are authorization ceilings, not reservations.
- It does not restrict what the *Safe itself* can do. A compromised Safe owner is
  out of scope; use a Safe with a threshold and signers you actually trust.
- It does not rate-limit by time, only by amount and window.
- It has no guardian role. Pause is a Safe call.
- It has **not been externally audited**. Treat it as testnet software.

## Operational rules

- One session per authority grant. Never widen an existing session; revoke and
  create a new one.
- Keep `validBefore` short for agents that run unattended.
- Use `payeeRestricted` whenever the destination set is known.
- Revoke on decommission. There is no expiry-by-inaction beyond `validBefore`.
- Fund the Safe, not the module. There is no balance in the module to recover.

## Verification

```bash
npm test                      # includes the module suite
npx hardhat test test/ratchet-module.cjs
```

Module tests cover: admin isolation, exact two-sided settlement, per-call and
total caps, replay, revocation, expiry, regrant refusal, wrong-agent signatures,
domain separation, payee allowlists, insufficient balance, fee-on-transfer
rollback, and pause.