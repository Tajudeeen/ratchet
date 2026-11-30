# Deployment manifests

`npm run deploy:v2` writes a manifest to `deployments/aevum-testnet.json` (or
`RATCHET_MANIFEST`).

A manifest is public, non-secret deployment evidence:

- chain ID and RPC/explorer URLs;
- contract, token, owner, and guardian addresses;
- deployment transaction and block;
- commit, compiler, and EVM version;
- build hash from the committed artifact;
- runtime hash from the live deployment.

Verify a manifest with:

```bash
npm run verify:deployment
```

Do not put private keys, API secrets, or signed payment payloads in manifests.

Quarantined manifests (`deployments/*.compromised.json`) are ignored by Git and
must never be published as live deployments.
