'use strict';
/**
 * Ratchet v2 SDK.
 *
 * The contract is the authority. This SDK:
 *   - parses amounts exactly (no floating point),
 *   - builds and signs EIP-712 payments for domain ("Ratchet", "2"),
 *   - verifies the RPC's chain and the deployment before acting,
 *   - preflights payments against live session state,
 *   - decodes custom errors into structured objects.
 */
const { ethers } = require('ethers');
const artifact = require('./abi.json');

const PAYMENT_TYPES = Object.freeze({
  Payment: [
    { name: 'sessionId', type: 'bytes32' },
    { name: 'agent', type: 'address' },
    { name: 'payee', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'paymentId', type: 'bytes32' },
    { name: 'deadline', type: 'uint256' },
  ],
});

const ABI = artifact.abi;
const iface = new ethers.Interface(ABI);
const ERRORS = Object.freeze(ABI.filter((f) => f.type === 'error').map((f) => f.name));

class RatchetError extends Error {
  constructor(code, args, cause) {
    super(code + (args && args.length ? '(' + args.map(String).join(', ') + ')' : ''));
    this.name = 'RatchetError';
    this.code = code;
    this.args = args || [];
    this.cause = cause;
  }
}

function requireBytes32(name, value) {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new TypeError(name + ' must be a 0x-prefixed 32-byte hex string');
  }
  if (/^0x0{64}$/.test(value)) throw new TypeError(name + ' must not be zero');
  return value;
}

function requireAddress(name, value) {
  if (!ethers.isAddress(value)) throw new TypeError(name + ' must be an address');
  return ethers.getAddress(value);
}

/**
 * Convert a human decimal amount to base units exactly.
 * Accepts bigint (already base units) or a decimal string/number with at most
 * `decimals` fractional digits. Rejects scientific notation, zero, and negatives.
 */
function toUnits(amount, decimals = 6) {
  if (typeof amount === 'bigint') {
    if (amount <= 0n) throw new TypeError('amount must be positive');
    return amount;
  }
  const s = String(amount).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) {
    throw new TypeError('amount must be a plain positive decimal, got "' + s + '"');
  }
  const frac = s.split('.')[1] || '';
  if (frac.length > decimals) {
    throw new TypeError('amount has more than ' + decimals + ' decimal places: ' + s);
  }
  const units = ethers.parseUnits(s, decimals);
  if (units <= 0n) throw new TypeError('amount must be positive');
  return units;
}

/** Decode a revert into a RatchetError when it matches a contract custom error. */
function decodeError(err) {
  let data = err && (err.data || (err.info && err.info.error && err.info.error.data) || (err.error && err.error.data));
  if (data && typeof data === 'object' && data.data) data = data.data;
  if (typeof data === 'string' && data.length >= 10) {
    try {
      const parsed = iface.parseError(data);
      if (parsed) return new RatchetError(parsed.name, Array.from(parsed.args), err);
    } catch (_) { /* not one of ours */ }
  }
  if (err && err.revert && err.revert.name) {
    return new RatchetError(err.revert.name, Array.from(err.revert.args || []), err);
  }
  return err;
}

/**
 * @param {object} deployment
 * @param {string} deployment.rpc
 * @param {number} deployment.chainId
 * @param {string} deployment.address        RatchetV2 address
 * @param {number} [deployment.decimals=6]   token decimals
 * @param {string} [deployment.explorer]
 * @param {object} [deployment.provider]     optional pre-built ethers provider (tests)
 */
function createClient(deployment) {
  if (!deployment) throw new TypeError('deployment config is required');
  const cfg = Object.freeze({
    rpc: deployment.rpc,
    chainId: Number(deployment.chainId),
    address: requireAddress('deployment.address', deployment.address),
    decimals: deployment.decimals == null ? 6 : Number(deployment.decimals),
    explorer: deployment.explorer || null,
  });
  if (!Number.isInteger(cfg.chainId) || cfg.chainId <= 0) throw new TypeError('deployment.chainId must be a positive integer');

  const provider = deployment.provider || new ethers.JsonRpcProvider(cfg.rpc, cfg.chainId, { staticNetwork: true });
  const contract = new ethers.Contract(cfg.address, ABI, provider);

  const domain = Object.freeze({
    name: 'Ratchet', version: '2', chainId: cfg.chainId, verifyingContract: cfg.address,
  });

  /** Ask the RPC directly for its chain id and confirm contract code exists. */
  async function assertDeployment() {
    const raw = await provider.send('eth_chainId', []);
    const actual = Number(BigInt(raw));
    if (actual !== cfg.chainId) throw new Error('wrong chain: expected ' + cfg.chainId + ', RPC reports ' + actual);
    const code = await provider.getCode(cfg.address);
    if (code === '0x') throw new Error('no contract at ' + cfg.address);
    const onchainDomain = await contract.DOMAIN_SEPARATOR();
    const expectedDomain = ethers.TypedDataEncoder.hashDomain(domain);
    if (onchainDomain !== expectedDomain) {
      throw new Error('domain separator mismatch: contract is not RatchetV2 at the configured chain/address');
    }
    return { chainId: actual, address: cfg.address, codeHash: ethers.keccak256(code) };
  }

  function buildPayment({ sessionId, agent, payee, amount, paymentId, deadline }) {
    const value = {
      sessionId: requireBytes32('sessionId', sessionId),
      agent: requireAddress('agent', agent),
      payee: requireAddress('payee', payee),
      amount: toUnits(amount, cfg.decimals),
      paymentId: requireBytes32('paymentId', paymentId),
      deadline: BigInt(deadline),
    };
    if (value.deadline <= 0n) throw new TypeError('deadline must be a positive unix timestamp');
    return {
      typedData: { domain, types: PAYMENT_TYPES, value },
      value,
      digest: ethers.TypedDataEncoder.hash(domain, PAYMENT_TYPES, value),
    };
  }

  async function readSession(sessionId) {
    requireBytes32('sessionId', sessionId);
    const s = await contract.sessions(sessionId);
    const exists = s.agent !== ethers.ZeroAddress;
    const [active, available] = await Promise.all([
      contract.isSessionActive(sessionId),
      contract.sessionAvailable(sessionId),
    ]);
    return {
      exists,
      agent: s.agent,
      perCallCap: s.perCallCap,
      totalCap: s.totalCap,
      spent: s.spent,
      available,
      validAfter: s.validAfter,
      validBefore: s.validBefore,
      revoked: s.revoked,
      payeeRestricted: s.payeeRestricted,
      active,
    };
  }

  /**
   * Check a payment against live state before signing. The contract re-checks
   * everything; this only gives fast, readable failures.
   */
  /**
   * Internal budget, where the deployment has one. The standalone RatchetV2
   * tracks `remainingBudget`; the Safe module has none because the Safe's token
   * balance is the hard limit. Returns null when the getter is absent.
   */
  async function readBudget() {
    try {
      return await contract.remainingBudget();
    } catch (_) {
      return null;
    }
  }

  async function preflight(value) {
    const [session, budget, paused, used] = await Promise.all([
      readSession(value.sessionId),
      readBudget(),
      contract.paused(),
      contract.usedPaymentIds(value.sessionId, value.paymentId),
    ]);
    const fail = (code, args) => { throw new RatchetError(code, args); };
    if (paused) fail('PausedError');
    if (!session.exists) fail('SessionNotFound', [value.sessionId]);
    if (session.revoked) fail('SessionRevokedError', [value.sessionId]);
    if (!session.active) fail('SessionNotActive', [value.sessionId]);
    if (ethers.getAddress(session.agent) !== value.agent) fail('BadSignature');
    if (used) fail('PaymentAlreadySettled', [value.sessionId, value.paymentId]);
    if (value.amount > session.perCallCap) fail('CapExceeded', [value.amount, session.perCallCap]);
    if (value.amount > session.available) fail('CapExceeded', [value.amount, session.available]);
    if (budget !== null && value.amount > budget) fail('BudgetExhausted', [value.amount, budget]);
    if (session.payeeRestricted && !(await contract.allowedPayees(value.sessionId, value.payee))) {
      fail('RecipientNotAllowed', [value.sessionId, value.payee]);
    }
    return { session, budget };
  }

  /**
   * Sign a payment with the agent key. Refuses to sign if the signer does not
   * match the agent field (EOA agents) or if preflight fails.
   * @param {object} opts { preflight: true, eoa: true }
   */
  async function sign(agentSigner, payment, opts = {}) {
    const built = buildPayment(payment);
    if (opts.eoa !== false) {
      const signerAddress = ethers.getAddress(await agentSigner.getAddress());
      if (signerAddress !== built.value.agent) {
        throw new Error('signer ' + signerAddress + ' does not match payment.agent ' + built.value.agent);
      }
    }
    if (opts.preflight !== false) await preflight(built.value);
    built.signature = await agentSigner.signTypedData(domain, PAYMENT_TYPES, built.value);
    return built;
  }

  /** Broadcast a signed payment. Any funded account may relay. */
  async function submit(relayer, built) {
    if (!built || !built.value || !built.signature) throw new TypeError('signed payment required');
    try {
      return await contract.connect(relayer).spend(built.value, built.signature);
    } catch (err) {
      throw decodeError(err);
    }
  }

  /** Decode a receipt into Ratchet events, requiring `confirmations` blocks. */
  async function receipt(txHash, confirmations = 1) {
    if (typeof txHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
      throw new TypeError('txHash must be a 0x-prefixed 32-byte hex string');
    }
    const r = await provider.getTransactionReceipt(txHash);
    if (!r) throw new Error('no receipt for ' + txHash);
    const head = await provider.getBlockNumber();
    const depth = head - Number(r.blockNumber) + 1;
    const events = r.logs
      .filter((l) => l.address.toLowerCase() === cfg.address.toLowerCase())
      .map((l) => { try { return iface.parseLog(l); } catch (_) { return null; } })
      .filter(Boolean)
      .map((e) => ({ name: e.name, args: e.args.toObject() }));
    return {
      hash: txHash,
      status: r.status,
      block: Number(r.blockNumber),
      blockHash: r.blockHash,
      confirmations: depth,
      final: depth >= confirmations,
      events,
      explorerUrl: cfg.explorer ? cfg.explorer + '/tx/' + txHash : null,
    };
  }

  return {
    config: cfg, provider, contract, domain, abi: ABI, errors: ERRORS,
    assertDeployment, buildPayment, readSession, preflight, sign, submit, receipt,
    toUnits: (a) => toUnits(a, cfg.decimals),
    formatUnits: (u) => ethers.formatUnits(u, cfg.decimals),
  };
}

module.exports = {
  createClient, toUnits, decodeError, RatchetError,
  PAYMENT_TYPES, ABI, ERRORS,
  deployedBytecodeHash: artifact.deployedBytecodeHash,
  immutableReferences: artifact.immutableReferences || {},
};
