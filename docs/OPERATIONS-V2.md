# Ratchet v2 Operations

## Role separation

| Role | Recommended holder | Can do |
|---|---|---|
| Owner | Multisig | fund, withdraw, grant/revoke sessions, allowlists, guardian, ownership transfer, unpause |
| Guardian | Separate incident-response key or multisig | pause only |
| Agent | Per-agent scoped key | sign payments within one session |
| Relayer | Funded hot wallet or service | submit signed payments, pay gas |

Do not use one key for all roles in production.

## Key handling

- Testnet may use environment variables. Production should use a hardware wallet
  or multisig transaction builder, not a plaintext environment key.
- Never commit private keys. `.env` is ignored; use `.env.example` for names only.
- The legacy v1 deployer key was disclosed. Do not reuse it for v2 authority.
- Rotate the guardian independently of the owner.
- Keep agent keys scoped to one session and revoke on decommission.

## Deployment checklist

Status of existing deployments is tracked in [DEPLOYMENT-STATUS.md](DEPLOYMENT-STATUS.md).
Do not fund any address listed there as compromised or frozen.

1. Run `npm run preflight:v2`; confirm chain, token code, guardian, gas estimate, and deployer balance.
2. Deploy with `npm run deploy:v2`.
3. Confirm the script reports a matching build/runtime hash.
4. Run `npm run verify:deployment`.
5. Transfer ownership to the multisig with `transfer-owner`, then have the
   multisig call `accept-owner`.
6. Re-run `inspect` and confirm owner, guardian, token, pause state, and budget.
7. Fund with a small canary amount and settle one payment.
8. Only then fund the operating treasury.

## Session policy

- Use a new session ID for every authority grant.
- Prefer short validity windows and small per-call caps.
- Use payee allowlists when the payment destination is known.
- Revoke sessions that are no longer needed; revocation is permanent.
- Remember that caps do not reserve liquidity. Separate treasuries are required
  for guaranteed allocations.

## Incident runbook

1. Guardian or owner calls `pause`.
2. Owner revokes affected sessions.
3. Inspect `PaymentSettled`, `Withdrawn`, `SurplusRecovered`, and `Funded` events.
4. Reconcile `remainingBudget` against the token balance and the deployment
   manifest.
5. If the owner key is suspected compromised, pause immediately and move any
   recoverable value to a new treasury. The contract cannot rotate itself; a new
   deployment is required.
6. Unpause only after the incident is understood and affected sessions are
   revoked.

## Monitoring

Alert on:

- `paused` transitions;
- large `Withdrawn` or `SurplusRecovered` events;
- session creation above policy limits;
- repeated `BudgetExhausted` or `CapExceeded` reverts from one agent;
- `remainingBudget` diverging from expected token balance;
- ownership or guardian changes.

## Reconciliation

`remainingBudget` is the contract's internal accounted budget. The token balance
may exceed it because of direct transfers. Use `syncSurplus` to incorporate
surplus into the budget or `recoverSurplus` to move it without changing the
budget. Never assume the token balance is spendable until it is accounted for.
