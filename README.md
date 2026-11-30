# Ratchet

Scoped, expiring, revocable ERC-20 payment sessions for AI agents sharing one treasury.

A ratchet only turns one way: every `spend()` clicks the shared budget down one notch.
Caps, expiry, allowlists, instant revocation, pause, and session-scoped payment IDs are
enforced **on-chain**, not by prompt text.

## Deployment status

**No approved public deployment exists.** Nothing here is live, funded, audited for
production, or safe to treat as a product endpoint.

| Deployment | Chain | Status |
|---|---|---|
| RatchetV2 `0x739E55be9042b05Adb87D1D11c0e7263c0B57f7A` | 44005 | **Compromised - do not fund.** Correct code, unsafe owner (disclosed key). |
| Ratchet v1 `0x2B38CC9b84Bd3a568ccc7817B10Dc98C8ABdAB36` | 44005 | **Frozen historical demo - do not fund.** Immutable owner, disclosed key. |

Details, evidence, and the remediation checklist:
[`docs/DEPLOYMENT-STATUS.md`](docs/DEPLOYMENT-STATUS.md).
Until a fresh deployment passes that checklist, treat every address above as read-only
history and spend no gas or tokens on them.

## What Ratchet v2 is

The supported product is [`contracts/RatchetV2.sol`](contracts/RatchetV2.sol): an
immutable treasury authorization primitive for one ERC-20 balance shared by multiple
AI agents.

- Agent signs an EIP-712 `Payment`; any funded relayer broadcasts `spend`.
- Sessions are created once and cannot be overwritten, regranted, or revived.
- Payment IDs are scoped to their session, so independent agents do not collide.
- EOA signatures require canonical low-`s` ECDSA; ERC-1271 contract agents are supported.
- Funding and settlement verify exact token balance deltas.
- Owner is two-step transferable; guardian can pause but cannot move funds or unpause.
- Direct token transfers are tracked as surplus and can be synchronized or recovered.
- Session caps are authorization ceilings, not guaranteed allocations.

**Model:** unreserved shared liquidity. If you need guaranteed per-agent allocation,
use separate treasuries or add a reservation layer. See
[`docs/ARCHITECTURE-V2.md`](docs/ARCHITECTURE-V2.md).

## Install on an existing Safe (the adoption path)

`RatchetV2` is a standalone treasury. `RatchetModule` is the same policy engine
installed **inside a Safe you already use** - no custody, no new address to fund,
nothing to migrate. If you are evaluating whether this is useful, start here:
[`docs/MODULE-SAFE.md`](docs/MODULE-SAFE.md).

```solidity
// installed on your Safe; funds never leave it
RatchetModule module = new RatchetModule(address(safe), address(usdc));
safe.enableModule(address(module));

// executed BY the Safe
module.grantSession(sessionId, agent, perCallCap, totalCap, validAfter, validBefore, false);
```

The property that distinguishes it: every settlement must debit the Safe and
credit the payee by **exactly** the signed amount, or the whole call reverts.
Fee-on-transfer, false-return, and partial tokens fail atomically.

## Quick start

```bash
npm ci
npm run compile
npm run abi           # regenerate sdk/v2/abi.json after contract changes
npm test              # contract, adversarial, invariant, SDK, and build-identity tests
npm run test:v2       # v2 suites only
npm run abi:check     # fails if the committed ABI/build identity is stale
```

`npm test` and `npm run abi:check` need no wallet, no network, and no secrets.

## Deploy a new instance

Deploy only from a **fresh** testnet key. The tooling refuses the disclosed legacy
deployer address and refuses to target a known-compromised contract.

```bash
cp .env.example .env          # local only; .env is gitignored
# edit .env:
#   DEPLOYER_PRIVATE_KEY=<fresh throwaway testnet key>
#   GUARDIAN_ADDRESS=<separate guardian account>
#   TOKEN_ADDRESS=<exact-transfer ERC-20 on chain 44005>

npm run preflight:v2          # read-only: chain, token code, gas, fresh deployer
npm run deploy:v2             # writes deployments/aevum-testnet.json
npm run verify:deployment     # chain, runtime hash, build hash, committed build
```

Then, before any funding:

```bash
npm run ratchet2 -- transfer-owner 0x<Multisig>
# the multisig must accept ownership with `npm run ratchet2 -- accept-owner`
npm run ratchet2 -- inspect   # confirm owner, guardian, paused, treasury balance
```

Do not fund a deployment whose `owner()` is a single EOA or whose deployer key has
ever been shared. See [`docs/OPERATIONS-V2.md`](docs/OPERATIONS-V2.md).

## Operate

```bash
npm run ratchet2 -- inspect
npm run ratchet2 -- session 0x<Sid> 0x<Agent> 0.2 0.5 24
npm run ratchet2 -- budget
npm run ratchet2 -- status 0x<Sid>
npm run ratchet2 -- sign 0x<Sid> 0x<Agent> 0x<Payee> 0.2 0x<Pid>
npm run ratchet2 -- pay  0x<Sid> 0x<Agent> 0x<Payee> 0.2 0x<Pid>
npm run ratchet2 -- verify 0x<TxHash>
```

The CLI reads deployment coordinates from `deployments/aevum-testnet.json`
(override with `RATCHET_MANIFEST`) and keys from the environment only.

## Secrets and credential policy

This repository must never contain a usable secret. That includes commit history.

- **Never commit `.env`.** It is gitignored along with `.env.*`; only `.env.example`
  (empty assignments) is tracked.
- **Never paste a private key or seed phrase into chat, issues, PRs, screenshots, or
  logs.** If a key was ever shared, consider it disclosed and retire the wallet.
- **Never reuse a disclosed wallet.** Tooling blocks the known legacy deployer; do not
  work around it.
- **Use throwaway, freshly generated keys for testnet.** Fund them only with faucet
  tokens. Treat every testnet key as public.
- **Production ownership belongs to a multisig**, never to a single hot key.
- **CI enforces this.** `.github/workflows/ci.yml` scans every tracked file for
  key-like assignments, wallet constructors with 32-byte literals, and mnemonic
  phrases. Tests generate wallets at runtime instead of embedding keys.
- **Addresses are not secrets.** Public contract, owner, and transaction addresses are
  published deliberately; private keys and signed payloads are not.

If you believe a secret was committed: stop, rotate the credential first, then rewrite
history and force-push with the owner's approval. Cleaning the working tree alone is
not sufficient.

## Repository layout

| Path | Purpose |
|---|---|
| `contracts/RatchetV2.sol` | Standalone treasury contract (custody model) |
| `contracts/RatchetModule.sol` | Safe module: same policy, no custody (recommended) |
| `sdk/v2/` | Agent-side client, typed data, and committed ABI/build identity |
| `cli/ratchet-v2.cjs` | Operator and agent CLI |
| `scripts/preflight-v2.cjs`, `scripts/deploy-v2.cjs`, `scripts/verify-deployment.cjs` | Deploy pipeline |
| `test/` | Contract, reentrancy, invariant, SDK, and build-identity tests |
| `docs/` | Architecture, security, operations, migration, audit, deployment status, Safe module, first-customer motion |
| `deployments/` | Deployment manifests written by the deploy script |
| `lib/unsafe-addresses.cjs` | Disclosed and compromised addresses the tooling refuses |

## Testing and audit status

- Local: `npm test` passes contract, adversarial, invariant, SDK, and build-identity
  suites. See [`TESTING-STATUS-V2.md`](TESTING-STATUS-V2.md).
- Internal audit notes: [`docs/AUDIT-INTERNAL-V2.md`](docs/AUDIT-INTERNAL-V2.md).
- **No external audit has been performed.** Dev-tool dependency findings remain and
  would require a deliberate Hardhat 3 migration. Do not describe this code as
  audited-for-production.

## Legacy v1 (frozen)

`contracts/Ratchet.sol`, `sdk/index.js`, `cli/ratchet.cjs`, the legacy deploy/verify
scripts, the `evidence/` tapes, and the static site pages are kept only as historical
reproduction of the original hackathon demonstration. Its deployment is frozen and
must not receive funds. There is no in-place upgrade; see
[`docs/MIGRATION-V2.md`](docs/MIGRATION-V2.md).

## License

MIT.
