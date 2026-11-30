# Ratchet

Scoped, expiring, revocable ERC-20 payment sessions for AI agents sharing one treasury.

A ratchet only turns one way: every `spend()` clicks the shared budget down one notch. Caps, expiry, allowlists, instant revocation, pause, and session-scoped payment IDs are enforced **on-chain**.

## Ratchet v2

The supported product is **`contracts/RatchetV2.sol`**, an immutable treasury authorization primitive for one ERC-20 balance shared by multiple AI agents.

- Agent signs an EIP-712 `Payment`; any funded relayer broadcasts `spend`.
- Sessions are created once and cannot be overwritten, regranted, or revived.
- Payment IDs are scoped to their session, so independent agents do not collide.
- EOA signatures require canonical low-`s` ECDSA; ERC-1271 contract agents are supported.
- Funding and settlement verify exact token balance deltas.
- Owner is two-step transferable; guardian can pause but cannot move funds or unpause.
- Direct token transfers are tracked as surplus and can be synchronized or recovered.
- Session caps are authorization ceilings, not guaranteed allocations.

**Model:** unreserved shared liquidity. If guaranteed allocation is required, use separate treasuries or add a reservation layer.

### Quick start

```bash
npm ci
npm run compile
npm run abi           # regenerate sdk/v2/abi.json after contract changes
npm test              # contract, adversarial, invariant, SDK, and build-identity tests
npm run test:v2       # v2 suites only
```

Deploy to Aevum testnet:

```bash
cp .env.example .env   # fill in testnet values; .env is gitignored
# or set DEPLOYER_PRIVATE_KEY, GUARDIAN_ADDRESS, TOKEN_ADDRESS in your shell
npm run preflight:v2
npm run deploy:v2
export GUARDIAN_ADDRESS=0x...
export TOKEN_ADDRESS=0x...
npm run deploy:v2
npm run verify:deployment
```

Verify a published deployment:

```bash
npm run verify:deployment
# checks chain, runtime hash, normalized build hash, and committed ABI/build identity
```

Operate:

```bash
npm run ratchet2 -- inspect
npm run ratchet2 -- session 0x<Sid> 0x<Agent> 0.2 0.5 24
npm run ratchet2 -- budget
npm run ratchet2 -- status 0x<Sid>
npm run ratchet2 -- sign 0x<Sid> 0x<Agent> 0x<Payee> 0.2 0x<Pid>
npm run ratchet2 -- pay  0x<Sid> 0x<Agent> 0x<Payee> 0.2 0x<Pid>
npm run ratchet2 -- verify 0x<TxHash>
```

Environment variables and manifests are documented in [`.env.example`](.env.example), [`docs/ARCHITECTURE-V2.md`](docs/ARCHITECTURE-V2.md), [`docs/SECURITY-V2.md`](docs/SECURITY-V2.md), and [`docs/MIGRATION-V2.md`](docs/MIGRATION-V2.md).

### Legacy v1 deployment

The original tUSD8 Aevum demo at `0x2B38CC9b84Bd3a568ccc7817B10Dc98C8ABdAB36` has an immutable owner whose deployer key was previously disclosed. **It is frozen as a historical demonstration and must not receive new funds.** There is no in-place upgrade. See [`docs/MIGRATION-V2.md`](docs/MIGRATION-V2.md).

---

# Legacy v1 demonstration (do not fund)

## What Is Actually Real (as of 2026-11-27)

**VERIFIED — LOCAL:**
- `npx hardhat test` → **8 passing** (see `TESTING-STATUS.md` for the exact run).
- Solidity compiles for **evm target: shanghai** (Aevum's EVM), solc 0.8.24.
- Tests cover: 2 approvals from one shared pot; blocks for `BUDGET_EXHAUSTED`,
  `PAYMENT_ALREADY_SETTLED`, `SESSION_REVOKED`, `SESSION_EXPIRED`, `CAP_EXCEEDED`,
  `BAD_SIGNATURE`, `RECIPIENT_NOT_ALLOWED`, and owner-only access.

**VERIFIED — TESTNET INFRASTRUCTURE (2026-11-26/27):**
- Aevum RPC `https://rpc-test.qday.info`, chain 44005 — `eth_chainId` = `0xabe5`, live blocks.
- tUSD8 at `0x456569838f1d43009A91ebA4263147Afd7233483`, `decimals()` = 6 (eth_call).
- Explorer `https://explorer-test.qday.info/`, faucet `https://faucet.qday.info/en`.

**VERIFIED — LIVE ON-CHAIN (2026-11-27):**
- Ratchet deployed to Aevum chain 44005 at `0x2B38CC9b84Bd3a568ccc7817B10Dc98C8ABdAB36`
  — deploy tx `0xe288823e3cdafaa104ef98828e18a50759dc4d5d8227e3efc6a6d5a9ea50515e`
  (receipt status 0x1, block 0x40bd70; code 4095 bytes; `token()` = tUSD8,
  `owner()` = 0x5412...7c8).
- Live proof sequence (`evidence/m2-onchain.json`): FUND, GRANT x3, APPROVE x2,
  REVOKE, DRAIN all succeeded; BLOCK_DUP_ID, BLOCK_REVOKED, BLOCK_EMPTY all reverted
  on-chain. At the time of that tape, `remainingBudget()` = 0; payee received 2.68 tUSD8. Later SDK proof runs re-funded the contract (current value is always readable with `npm run ratchet -- budget`).
- Explorer: https://explorer-test.qday.info/address/0x2B38CC9b84Bd3a568ccc7817B10Dc98C8ABdAB36

**NOT VERIFIED YET — DO NOT CLAIM:**
- Demo video not recorded. Explorer source identity is pinned by repo + commit, not the
  broken upstream verifier.
- No mainnet deployment; no production claim. The test wallets used in the proof are
  throwaway. The deployer key was pasted in a chat once — rotate that wallet after the event.

## Problem

Circle (2026-11-19): "A prompt that says 'stay within budget' expresses intent, but nothing enforces it." Per-agent caps don't compose across a shared treasury; retries after timeouts double-charge. Ratchet solves all three with one on-chain budget contract.

## Design

- Owner funds one shared tUSD8 pot (`fund()`).
- Owner grants agent sessions (`grantSession()`): per-call cap, total cap, validity window, bound signer, optional payee allowlist.
- Agent signs an EIP-712 `Payment` (sessionId, agent, payee, amount, paymentId, deadline).
- `spend()` revalidates everything on-chain, decrements atomically, transfers tUSD8, emits `PaymentSettled`.
- Owner can `revoke()` instantly; `paymentId` is single-use (idempotent retries).

## Agent integration (the product layer)

`Ratchet.sol` is the primitive; `sdk/` + `cli/` are how an agent developer uses it:
no gas needed for the agent key (sign-only), a funded relayer broadcasts, and every
rule failure is a named on-chain error. See `docs/INTEGRATION.md`.
`docs/USE-CASES.md` answers who this is for — including the honest case where it
should NOT be used (a single agent with its own budget: use Aevum's native
session-key wallet instead).

Operator commands (need `OWNER_KEY`, a funded Aevum wallet):
```bash
npm run ratchet -- fund 2                                   # approve + load shared pot
npm run ratchet -- grant 0x<Sid> 0x<Agent> 0.2 0.5 24       # per-call/total caps, hours
npm run ratchet -- revoke 0x<Sid>                           # instant kill switch
```

Agent commands:

```bash
npm run ratchet -- budget                       # live shared budget
npm run ratchet -- status 0x<sessionId>         # live on-chain session state
npm run ratchet -- sign 0x<Sid> 0x<Agent> 0x<Payee> 0.2 0x<Pid>
npm run ratchet -- verify 0x<txHash>            # decode receipt from chain state
```

## Site (multi-page, no build step)

Four pages with shared header/footer and a printed-receipt visual language:
`index.html` (typographic entry + sample tape line), `audit-tape.html` (the main
surface: ten ruled lines, seven SETTLED and three REFUSED stamps, real hashes),
`how-it-works.html` (mechanism + boundaries), `proof.html` (provenance + repro commands).
No explorer, no live-data instrument — the durable record is the demo.

**Canonical live site:** https://tajudeeen.github.io/ratchet/
(GitHub Pages, `gh-pages` branch; GitHub About → Website set to the same URL.)
Serve locally with `npm run site` → http://127.0.0.1:8777/index.html
(the site uses relative paths, so it works from the repo root and the `/ratchet/` Pages subpath).

## Three ways to test / use Ratchet

1. **Judge, no setup:** open https://tajudeeen.github.io/ratchet/audit-tape.html —
   the full proof sequence is presented as a printed receipt, with every settled
   tx hash linked to the public explorer.
2. **Verifier, fresh clone, no key:** run the `npm run test` / `ratchet verify` /
   `ratchet status` commands below. They read the deployed contract and published
   receipts from chain state. No wallet or tokens needed.
3. **Integrator:** use `sdk/` + `cli/` as documented in `docs/INTEGRATION.md`.
   An agent signs EIP-712 typed data with its own key (no gas); a funded relayer
   broadcasts `spend()`. To deploy your own instance, claim tQDAY + tUSD8 from
   the Aevum faucet and run `npm run deploy:aevum` with your own key in `.env`.

## Build / verify locally

```bash
npm install
npm run test               # 15 passing: 8 contract + 7 SDK
npm run site               # serve the audit-tape site at http://127.0.0.1:8777

# Verify a published claim directly from Aevum chain state (no local deployment needed)
npm run ratchet -- verify 0x5198b40dbaa635405e4bcd442f664ad51d81edb3f7c115bc94b4e9cadc310649

# Read live on-chain state for any published session
npm run ratchet -- status 0x6ee10c27a6693d9423aeb88fbab6e9d86e352ef899adeecfd018a865dd923053
```

Deploy to Aevum (requires `DEPLOYER_PRIVATE_KEY` env, funded test wallet):

```bash
npm run deploy:aevum
```

Use a throwaway wallet only. Never commit a private key. Web faucet is gated (Turnstile + mainnet funds); the reliable route is Discord `#verify` then `/faucet <address>` (1 tQDAY + 5 tUSD8).

## Constraints discovered (design inputs)

- EVM is **Shanghai**, not Cancun — no `mcopy`, no OZ v5.
- No official SDK (Q1 2027), no WebSocket RPC, `eth_getLogs` capped at 1000 blocks.
- Explorer verification broken → README carries address + exact commit link.

## License

MIT. Full specification and research artifacts live in `~/hackathon-lab/research/aevum/`.
