# Migrating from legacy Ratchet to v2

The legacy Aevum deployment at `0x2B38CC9b84Bd3a568ccc7817B10Dc98C8ABdAB36` is a historical hackathon demonstration. Its owner is immutable and its deployer credential was previously disclosed, so it must not receive new funds.

There is no in-place upgrade path.

1. Stop funding the legacy contract.
2. Deploy `RatchetV2` with the intended exact-transfer token and a separate guardian.
3. Verify constructor state and runtime bytecode.
4. Transfer ownership with the two-step flow to a multisig.
5. Recreate required sessions with new session IDs; old signatures are invalid because the EIP-712 verifying contract changes.
6. Update SDK deployment configuration and evidence manifest.
7. Run a limited-value canary settlement before broader use.

Do not reuse the legacy owner wallet, session IDs, agent demo keys, or deterministic proof wallets for production authority.
