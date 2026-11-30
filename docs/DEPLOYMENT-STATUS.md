# Aevum Deployment Status

## 2026-11-30 deployment — DO NOT FUND

| Field | Value |
|---|---|
| Contract | `0x739E55be9042b05Adb87D1D11c0e7263c0B57f7A` |
| Chain | 44005 |
| Deploy tx | `0xe4b541ad55e7348c7aa0ed1f197ff392ee78e87305cec82c0b915cda37c2805c` |
| Deploy block | 4501870 |
| Token | tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` |
| Owner | `0x541291139b59570D1CD5D0E64df217b3F6efd7c8` |
| Guardian | `0x79936cCAB58861B39969ECdFfA9f197BD02B4A20` |
| Treasury balance | 0 tUSD8 |
| Paused | false |

The contract code, runtime hash, normalized build hash, committed build, and
EIP-712 domain separator were independently verified.

**The deployment is not approved for use.** Its owner is the previously
disclosed legacy deployer address. A disclosed private key cannot be safely
rotated for an immutable-owner deployment. Do not send funds, create sessions,
or publish this manifest as a valid deployment.

## Required remediation

1. Redeploy `RatchetV2` from a fresh, never-disclosed deployer key.
2. Use a multisig as the final owner and a separate guardian.
3. Run `npm run verify:deployment` against the new manifest.
4. Transfer ownership with the two-step flow and have the multisig accept.
5. Fund only after ownership and guardian state are verified.

The previous manifest was quarantined locally as
`deployments/aevum-testnet.compromised.json` and is ignored by Git. Do not
publish it as a live deployment manifest.
