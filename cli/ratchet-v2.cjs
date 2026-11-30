#!/usr/bin/env node
'use strict';
/**
 * Ratchet v2 CLI — operator and agent workflows.
 *
 * Reads deployment coordinates from a manifest (default
 * deployments/aevum-testnet.json) and secrets from environment variables only.
 *
 *   ratchet-v2 budget
 *   ratchet-v2 status <sessionId>
 *   ratchet-v2 session <sessionId> <agent> <perCall> <total> <hours> [restricted]
 *   ratchet-v2 revoke <sessionId>
 *   ratchet-v2 payee <sessionId> <payee> <true|false>
 *   ratchet-v2 fund <amount>
 *   ratchet-v2 withdraw <to> <amount>
 *   ratchet-v2 sync-surplus
 *   ratchet-v2 recover-surplus <to> <amount>
 *   ratchet-v2 pause | unpause
 *   ratchet-v2 guardian <address>
 *   ratchet-v2 transfer-owner <address>
 *   ratchet-v2 accept-owner
 *   ratchet-v2 sign <sessionId> <agent> <payee> <amount> <paymentId> [deadline]
 *   ratchet-v2 pay  <sessionId> <agent> <payee> <amount> <paymentId> [deadline]
 *   ratchet-v2 verify <txHash>
 *   ratchet-v2 inspect
 *
 * Env:
 *   OWNER_KEY     owner/treasury key (testnet only; production uses a multisig)
 *   AGENT_KEY     bound agent key; signs only, never needs gas
 *   RELAYER_KEY   funded broadcaster for `pay` (defaults to OWNER_KEY)
 *   RATCHET_MANIFEST  manifest path override
 */
const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');
const sdk = require('../sdk/v2');
require('../lib/env.cjs').loadEnv();

const USAGE = `Ratchet v2

  ratchet-v2 budget
  ratchet-v2 status <sessionId>
  ratchet-v2 session <sessionId> <agent> <perCall> <total> <hours> [restricted]
  ratchet-v2 revoke <sessionId>
  ratchet-v2 payee <sessionId> <payee> <true|false>
  ratchet-v2 fund <amount>
  ratchet-v2 withdraw <to> <amount>
  ratchet-v2 sync-surplus
  ratchet-v2 recover-surplus <to> <amount>
  ratchet-v2 pause | unpause
  ratchet-v2 guardian <address>
  ratchet-v2 transfer-owner <address>
  ratchet-v2 accept-owner
  ratchet-v2 sign <sessionId> <agent> <payee> <amount> <paymentId> [deadline]
  ratchet-v2 pay  <sessionId> <agent> <payee> <amount> <paymentId> [deadline]
  ratchet-v2 verify <txHash>
  ratchet-v2 inspect

Env: OWNER_KEY, AGENT_KEY, RELAYER_KEY, RATCHET_MANIFEST
Docs: docs/ARCHITECTURE-V2.md, docs/MIGRATION-V2.md`;

function readKey(env, name) {
  const key = env[name];
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error(name + ' must be a 0x-prefixed 32-byte private key');
  }
  return key;
}

function loadManifest(env, cwd) {
  const file = path.resolve(cwd, env.RATCHET_MANIFEST || 'deployments/aevum-testnet.json');
  if (!fs.existsSync(file)) throw new Error('deployment manifest not found: ' + file);
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!m.address || !m.chainId) throw new Error('manifest must include address and chainId');
  return { manifest: m, file };
}

function requireArgs(args, names, command) {
  if (args.length < names.length) {
    throw new Error(command + ' requires ' + names.map((n) => '<' + n + '>').join(' '));
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || argv[0] === '--help' || argv[0] === '-h') {
    console.log(USAGE);
    return;
  }
  const [cmd, ...args] = argv;
  const { manifest, file } = loadManifest(process.env, process.cwd());

  const client = sdk.createClient({
    rpc: process.env.RATCHET_RPC || process.env.AEVUM_RPC_URL || manifest.rpc,
    chainId: Number(manifest.chainId),
    address: manifest.address,
    decimals: manifest.decimals == null ? 6 : Number(manifest.decimals),
    explorer: manifest.explorer || null,
  });
  await client.assertDeployment();

  const ownerSigner = () => new ethers.Wallet(readKey(process.env, 'OWNER_KEY'), client.provider);

  async function broadcast(label, fn) {
    const tx = await fn();
    console.log(label + ' tx:', tx.hash);
    const rc = await tx.wait();
    console.log('status:', rc.status, 'block:', Number(rc.blockNumber));
    if (client.config.explorer) console.log('explorer:', client.config.explorer + '/tx/' + tx.hash);
    if (rc.status !== 1) process.exitCode = 1;
  }

  if (cmd === 'inspect') {
    const [budget, paused, owner, guardian, pending] = await Promise.all([
      client.contract.remainingBudget(),
      client.contract.paused(),
      client.contract.owner(),
      client.contract.guardian(),
      client.contract.pendingOwner(),
    ]);
    console.log(JSON.stringify({
      manifest: path.relative(process.cwd(), file),
      chainId: client.config.chainId,
      address: client.config.address,
      buildHash: sdk.deployedBytecodeHash,
      owner, pendingOwner: pending, guardian, paused,
      remainingBudget: client.formatUnits(budget),
      accountedInvariant: await client.contract.accountedInvariant(),
    }, null, 2));
    return;
  }

  if (cmd === 'budget') {
    console.log(client.formatUnits(await client.contract.remainingBudget()));
    return;
  }

  if (cmd === 'status') {
    requireArgs(args, ['sessionId'], cmd);
    const s = await client.readSession(args[0]);
    console.log(JSON.stringify({
      sessionId: args[0], exists: s.exists, agent: s.agent,
      perCallCap: client.formatUnits(s.perCallCap),
      totalCap: client.formatUnits(s.totalCap),
      spent: client.formatUnits(s.spent),
      available: client.formatUnits(s.available),
      validAfter: s.validAfter, validBefore: s.validBefore,
      revoked: s.revoked, payeeRestricted: s.payeeRestricted, active: s.active,
    }, null, 2));
    return;
  }

  if (cmd === 'session') {
    requireArgs(args, ['sessionId', 'agent', 'perCallCap', 'totalCap', 'hours'], cmd);
    const [sid, agent, perCall, total, hours, restricted] = args;
    const now = Math.floor(Date.now() / 1000);
    const validFor = Number(hours) * 3600;
    if (!Number.isFinite(validFor) || validFor <= 0) throw new Error('hours must be positive');
    const owner = ownerSigner();
    await broadcast('grant', () => client.contract.connect(owner).grantSession(
      sid, agent, client.toUnits(perCall), client.toUnits(total), now - 60, now + validFor,
      String(restricted).toLowerCase() === 'true'
    ));
    return;
  }

  if (cmd === 'revoke') {
    requireArgs(args, ['sessionId'], cmd);
    const owner = ownerSigner();
    await broadcast('revoke', () => client.contract.connect(owner).revoke(args[0]));
    return;
  }

  if (cmd === 'payee') {
    requireArgs(args, ['sessionId', 'payee', 'allowed'], cmd);
    const [sid, payee, allowed] = args;
    if (!/^(true|false)$/i.test(allowed)) throw new Error('allowed must be true or false');
    const owner = ownerSigner();
    await broadcast('payee', () => client.contract.connect(owner).setPayeeAllowed(sid, payee, allowed.toLowerCase() === 'true'));
    return;
  }

  if (cmd === 'fund') {
    requireArgs(args, ['amount'], cmd);
    const owner = ownerSigner();
    const units = client.toUnits(args[0]);
    const token = new ethers.Contract(manifest.token, [
      'function approve(address,uint256) returns (bool)',
      'function balanceOf(address) view returns (uint256)',
    ], owner);
    const bal = await token.balanceOf(owner.address);
    if (bal < units) throw new Error('owner balance ' + client.formatUnits(bal) + ' < ' + args[0]);
    await broadcast('approve', () => token.approve(client.config.address, units));
    await broadcast('fund', () => client.contract.connect(owner).fund(units));
    return;
  }

  if (cmd === 'withdraw') {
    requireArgs(args, ['to', 'amount'], cmd);
    const owner = ownerSigner();
    await broadcast('withdraw', () => client.contract.connect(owner).withdraw(args[0], client.toUnits(args[1])));
    return;
  }

  if (cmd === 'sync-surplus') {
    const owner = ownerSigner();
    await broadcast('syncSurplus', () => client.contract.connect(owner).syncSurplus());
    return;
  }

  if (cmd === 'recover-surplus') {
    requireArgs(args, ['to', 'amount'], cmd);
    const owner = ownerSigner();
    await broadcast('recoverSurplus', () => client.contract.connect(owner).recoverSurplus(args[0], client.toUnits(args[1])));
    return;
  }

  if (cmd === 'pause' || cmd === 'unpause') {
    const keyName = cmd === 'pause' ? (process.env.OWNER_KEY ? 'OWNER_KEY' : 'GUARDIAN_KEY') : 'OWNER_KEY';
    const signer = new ethers.Wallet(readKey(process.env, keyName), client.provider);
    await broadcast(cmd, () => client.contract.connect(signer)[cmd]());
    return;
  }

  if (cmd === 'guardian') {
    requireArgs(args, ['address'], cmd);
    const owner = ownerSigner();
    await broadcast('guardian', () => client.contract.connect(owner).setGuardian(args[0]));
    return;
  }

  if (cmd === 'transfer-owner') {
    requireArgs(args, ['address'], cmd);
    const owner = ownerSigner();
    await broadcast('transferOwnership', () => client.contract.connect(owner).transferOwnership(args[0]));
    return;
  }

  if (cmd === 'accept-owner') {
    const owner = ownerSigner();
    await broadcast('acceptOwnership', () => client.contract.connect(owner).acceptOwnership());
    return;
  }

  if (cmd === 'sign' || cmd === 'pay') {
    requireArgs(args, ['sessionId', 'agent', 'payee', 'amount', 'paymentId'], cmd);
    const [sid, agent, payee, amount, paymentId, deadlineArg] = args;
    const agentWallet = new ethers.Wallet(readKey(process.env, 'AGENT_KEY'));
    const deadline = deadlineArg ? Number(deadlineArg) : Math.floor(Date.now() / 1000) + 1800;
    const built = await client.sign(agentWallet, { sessionId: sid, agent, payee, amount, paymentId, deadline });
    console.log('digest:', built.digest);
    console.log('signature:', built.signature);
    console.log('payment:', JSON.stringify(built.value, (k, v) => (typeof v === 'bigint' ? v.toString() : v)));

    if (cmd === 'pay') {
      const relayerKey = process.env.RELAYER_KEY || process.env.OWNER_KEY;
      if (!relayerKey) throw new Error('RELAYER_KEY or OWNER_KEY is required for pay');
      const relayer = new ethers.Wallet(relayerKey, client.provider);
      if ((await client.provider.getBalance(relayer.address)) === 0n) throw new Error('relayer has no gas');
      const tx = await client.submit(relayer, built);
      const rc = await client.receipt(tx.hash, 1);
      console.log('tx:', rc.hash, 'status:', rc.status, 'block:', rc.block);
      if (rc.explorerUrl) console.log('explorer:', rc.explorerUrl);
      if (rc.status !== 1) process.exitCode = 1;
    }
    return;
  }

  if (cmd === 'verify') {
    requireArgs(args, ['txHash'], cmd);
    const rc = await client.receipt(args[0], 1);
    console.log(JSON.stringify(rc, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
    return;
  }

  throw new Error('unknown command: ' + cmd + ' (try --help)');
}

main().catch((e) => {
  const decoded = sdk.decodeError(e);
  console.error('ERROR:', decoded.code || decoded.message);
  process.exit(1);
});
