# Security Policy

## Supported version

Ratchet v2 (`contracts/RatchetV2.sol`) is the supported contract. The legacy
`contracts/Ratchet.sol` deployment is frozen as a hackathon demonstration and is
not supported for new funds.

Deployment status, including addresses that must not be funded, is tracked in
[docs/DEPLOYMENT-STATUS.md](docs/DEPLOYMENT-STATUS.md).

## Reporting

Report suspected vulnerabilities privately to the repository owner. Do not open
a public issue containing an exploit, private key, or live signed payment.

Include:

- affected commit and contract address;
- impact and prerequisites;
- reproduction steps or a failing test;
- whether funds are at risk.

## Scope

In scope: `RatchetV2.sol`, `sdk/v2`, `cli/ratchet-v2.cjs`, deployment manifests,
and verification scripts.

Out of scope: the legacy v1 contract, test mocks, the static legacy website, and
the token contract itself.

## Operational assumptions

- The owner is trusted and should be a multisig in production.
- The guardian can pause but cannot move funds or unpause.
- The treasury token must transfer exact amounts.
- Session caps are authorization ceilings, not reserved allocations.
