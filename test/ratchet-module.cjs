const { expect } = require('chai');
const { ethers } = require('hardhat');

const SID = ethers.id('module-session');
const SID2 = ethers.id('module-session-2');

async function fixture(tokenName = 'MockTUSD8') {
  const [safeOwner, agent, agent2, merchant, relayer, stranger] = await ethers.getSigners();

  const Token = await ethers.getContractFactory(tokenName);
  const token = await Token.deploy();
  await token.waitForDeployment();

  const Safe = await ethers.getContractFactory('MockSafeExecutor');
  const safe = await Safe.deploy(safeOwner.address);
  await safe.waitForDeployment();

  const Module = await ethers.getContractFactory('RatchetModule');
  const mod = await Module.deploy(await safe.getAddress(), await token.getAddress());
  await mod.waitForDeployment();

  await safe.enableModule(await mod.getAddress());
  await token.mint(await safe.getAddress(), 10_000_000n);

  return { safeOwner, agent, agent2, merchant, relayer, stranger, token, safe, mod };
}

const asSafe = async (ctx, target, fn, args) =>
  ctx.safe.execute(await target.getAddress(), target.interface.encodeFunctionData(fn, args));

async function now() {
  return (await ethers.provider.getBlock('latest')).timestamp;
}

async function grant(ctx, overrides = {}) {
  const t = await now();
  const v = {
    sid: SID,
    agent: ctx.agent.address,
    perCall: 300_000n,
    total: 500_000n,
    validAfter: t - 1,
    validBefore: t + 3600,
    restricted: false,
    ...overrides,
  };
  await asSafe(ctx, ctx.mod, 'grantSession', [
    v.sid, v.agent, v.perCall, v.total, v.validAfter, v.validBefore, v.restricted,
  ]);
  return v;
}

function payment(session, payee, overrides = {}) {
  return {
    sessionId: session.sid,
    agent: session.agent,
    payee,
    amount: 100_000n,
    paymentId: ethers.id('pid-' + Math.random()),
    deadline: session.validBefore,
    ...overrides,
  };
}

async function sign(ctx, signer, p, addressOverride) {
  const network = await ethers.provider.getNetwork();
  const domain = {
    name: 'Ratchet',
    version: '2',
    chainId: network.chainId,
    verifyingContract: addressOverride || (await ctx.mod.getAddress()),
  };
  const types = { Payment: [
    { name: 'sessionId', type: 'bytes32' },
    { name: 'agent', type: 'address' },
    { name: 'payee', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'paymentId', type: 'bytes32' },
    { name: 'deadline', type: 'uint256' },
  ] };
  return signer.signTypedData(domain, types, p);
}

describe('RatchetModule (Safe module)', function () {
  it('only the Safe can administer sessions', async function () {
    const ctx = await fixture();
    const t = await now();
    await expect(
      ctx.mod.connect(ctx.stranger).grantSession(SID, ctx.agent.address, 1n, 2n, t, t + 60, false)
    ).to.be.revertedWithCustomError(ctx.mod, 'NotExecutor');
    await expect(
      ctx.mod.connect(ctx.safeOwner).pause()
    ).to.be.revertedWithCustomError(ctx.mod, 'NotExecutor');
  });

  it('settles a signed payment from the Safe and moves exactly the signed amount', async function () {
    const ctx = await fixture();
    const s = await grant(ctx);
    const p = payment(s, ctx.merchant.address);

    const safeBefore = await ctx.token.balanceOf(await ctx.safe.getAddress());
    const payeeBefore = await ctx.token.balanceOf(ctx.merchant.address);

    await expect(ctx.mod.connect(ctx.relayer).spend(p, await sign(ctx, ctx.agent, p)))
      .to.emit(ctx.mod, 'PaymentSettled')
      .withArgs(p.sessionId, p.paymentId, p.payee, p.agent, ctx.relayer.address, p.amount);

    expect(safeBefore - (await ctx.token.balanceOf(await ctx.safe.getAddress()))).to.equal(p.amount);
    expect((await ctx.token.balanceOf(ctx.merchant.address)) - payeeBefore).to.equal(p.amount);

    const session = await ctx.mod.sessions(p.sessionId);
    expect(session.spent).to.equal(p.amount);
    expect(await ctx.mod.isSessionActive(p.sessionId)).to.equal(true);
  });

  it('enforces per-call cap, total cap, and rejects a replay', async function () {
    const ctx = await fixture();
    const s = await grant(ctx, { perCall: 200_000n, total: 300_000n });

    const overCap = payment(s, ctx.merchant.address, { amount: 200_001n });
    await expect(ctx.mod.spend(overCap, await sign(ctx, ctx.agent, overCap)))
      .to.be.revertedWithCustomError(ctx.mod, 'CapExceeded');

    const first = payment(s, ctx.merchant.address, { amount: 200_000n });
    const sig = await sign(ctx, ctx.agent, first);
    await ctx.mod.spend(first, sig);

    const replay = payment(s, ctx.merchant.address, { amount: 100_000n, paymentId: first.paymentId });
    await expect(ctx.mod.spend(replay, await sign(ctx, ctx.agent, replay)))
      .to.be.revertedWithCustomError(ctx.mod, 'PaymentAlreadySettled');

    const exhaust = payment(s, ctx.merchant.address, { amount: 100_001n });
    await expect(ctx.mod.spend(exhaust, await sign(ctx, ctx.agent, exhaust)))
      .to.be.revertedWithCustomError(ctx.mod, 'CapExceeded');
  });

  it('revocation and expiry stop the session permanently', async function () {
    const ctx = await fixture();
    const s = await grant(ctx);
    const p = payment(s, ctx.merchant.address);
    const sig = await sign(ctx, ctx.agent, p);

    await asSafe(ctx, ctx.mod, 'revokeSession', [s.sid]);
    await expect(ctx.mod.spend(p, sig))
      .to.be.revertedWithCustomError(ctx.mod, 'SessionRevokedError');

    const t = await now();
    const short = await grant(ctx, {
      sid: SID2, validAfter: t - 1, validBefore: t + 2,
    });
    const q = payment(short, ctx.merchant.address, { deadline: short.validBefore });
    const qsig = await sign(ctx, ctx.agent, q);
    await ethers.provider.send('evm_increaseTime', [10]);
    await ethers.provider.send('evm_mine', []);
    await expect(ctx.mod.spend(q, qsig))
      .to.be.revertedWithCustomError(ctx.mod, 'SessionNotActive');
  });

  it('cannot regrant or overwrite an existing session', async function () {
    const ctx = await fixture();
    const s = await grant(ctx);
    const t = await now();
    await expect(
      asSafe(ctx, ctx.mod, 'grantSession', [
        s.sid, ctx.agent2.address, 1n, 2n, t, t + 60, false,
      ])
    ).to.be.revertedWithCustomError(ctx.mod, 'SessionAlreadyExists');
  });

  it('rejects a signature from anyone but the bound agent', async function () {
    const ctx = await fixture();
    const s = await grant(ctx);
    const p = payment(s, ctx.merchant.address);
    await expect(ctx.mod.spend(p, await sign(ctx, ctx.agent2, p)))
      .to.be.revertedWithCustomError(ctx.mod, 'BadSignature');

    // A signature over a different session's domain is not reusable either.
    const other = await grant(ctx, { sid: SID2 });
    const q = payment(other, ctx.merchant.address);
    await expect(ctx.mod.spend(q, await sign(ctx, ctx.agent, q, ctx.stranger.address)))
      .to.be.revertedWithCustomError(ctx.mod, 'BadSignature');
  });

  it('honours payee allowlists when restricted', async function () {
    const ctx = await fixture();
    const s = await grant(ctx, { restricted: true });
    const p = payment(s, ctx.merchant.address);

    await expect(ctx.mod.spend(p, await sign(ctx, ctx.agent, p)))
      .to.be.revertedWithCustomError(ctx.mod, 'RecipientNotAllowed');

    await asSafe(ctx, ctx.mod, 'setPayeeAllowed', [s.sid, ctx.merchant.address, true]);
    await ctx.mod.spend(p, await sign(ctx, ctx.agent, p));
    expect((await ctx.mod.sessions(s.sid)).spent).to.equal(p.amount);
  });

  it('refuses to spend more than the Safe actually holds', async function () {
    const ctx = await fixture();
    const t = await now();
    const Safe2 = await ethers.getContractFactory('MockSafeExecutor');
    const emptySafe = await Safe2.deploy(ctx.safeOwner.address);
    await emptySafe.waitForDeployment();
    const Module = await ethers.getContractFactory('RatchetModule');
    const emptyMod = await Module.deploy(await emptySafe.getAddress(), await ctx.token.getAddress());
    await emptyMod.waitForDeployment();
    await emptySafe.enableModule(await emptyMod.getAddress());

    await emptySafe.execute(
      await emptyMod.getAddress(),
      emptyMod.interface.encodeFunctionData('grantSession', [
        SID, ctx.agent.address, 500_000n, 500_000n, t - 1, t + 3600, false,
      ])
    );

    const p = {
      sessionId: SID, agent: ctx.agent.address, payee: ctx.merchant.address,
      amount: 100_000n, paymentId: ethers.id('pid-empty'), deadline: t + 3600,
    };
    const network = await ethers.provider.getNetwork();
    const domain = {
      name: 'Ratchet', version: '2', chainId: network.chainId,
      verifyingContract: await emptyMod.getAddress(),
    };
    const types = { Payment: [
      { name: 'sessionId', type: 'bytes32' },
      { name: 'agent', type: 'address' },
      { name: 'payee', type: 'address' },
      { name: 'amount', type: 'uint256' },
      { name: 'paymentId', type: 'bytes32' },
      { name: 'deadline', type: 'uint256' },
    ] };
    const sig = await ctx.agent.signTypedData(domain, types, p);
    await expect(emptyMod.spend(p, sig))
      .to.be.revertedWithCustomError(emptyMod, 'InsufficientBalance');
  });

  it('rolls back atomically when the token does not move the exact amount', async function () {
    const ctx = await fixture('MockBehaviorToken');
    await ctx.token.mint(await ctx.safe.getAddress(), 10_000_000n);
    await ctx.token.configure(100, false); // 1% fee on transfer

    const s = await grant(ctx);
    const p = payment(s, ctx.merchant.address);
    const sig = await sign(ctx, ctx.agent, p);

    await expect(ctx.mod.spend(p, sig))
      .to.be.revertedWithCustomError(ctx.mod, 'NonExactTransfer');

    // Nothing stuck: session spend is unchanged and the ID is not consumed.
    expect((await ctx.mod.sessions(s.sid)).spent).to.equal(0n);
    expect(await ctx.mod.usedPaymentIds(s.sid, p.paymentId)).to.equal(false);
  });

  it('pausing blocks all settlement until the Safe unpauses', async function () {
    const ctx = await fixture();
    const s = await grant(ctx);
    const p = payment(s, ctx.merchant.address);
    const sig = await sign(ctx, ctx.agent, p);

    await asSafe(ctx, ctx.mod, 'pause', []);
    await expect(ctx.mod.spend(p, sig)).to.be.revertedWithCustomError(ctx.mod, 'PausedError');
    await asSafe(ctx, ctx.mod, 'unpause', []);
    await ctx.mod.spend(p, sig);
  });

  it('works with the v2 SDK: preflight, sign, and relay against a module address', async function () {
    const ctx = await fixture();
    const s = await grant(ctx);
    const sdk = require('../sdk/v2');
    const network = await ethers.provider.getNetwork();

    const client = sdk.createClient({
      rpc: 'http://localhost:8545',
      chainId: Number(network.chainId),
      address: await ctx.mod.getAddress(),
      decimals: 6,
      provider: ethers.provider,
    });

    await client.assertDeployment();

    const p = payment(s, ctx.merchant.address);
    const built = client.buildPayment({
      sessionId: p.sessionId,
      agent: p.agent,
      payee: p.payee,
      amount: '0.1',
      paymentId: p.paymentId,
      deadline: p.deadline,
    });

    // No internal budget getter on a module; preflight must still pass.
    const pre = await client.preflight(built.value);
    expect(pre.budget).to.equal(null);

    const signed = await client.sign(ctx.agent, {
      sessionId: p.sessionId,
      agent: p.agent,
      payee: p.payee,
      amount: '0.1',
      paymentId: p.paymentId,
      deadline: p.deadline,
    });
    const tx = await client.submit(ctx.relayer, signed);
    const rc = await tx.wait();
    expect(rc.status).to.equal(1);
    expect((await ctx.mod.sessions(s.sid)).spent).to.equal(100_000n);
  });
  it('exposes the same EIP-712 domain name and version as RatchetV2', async function () {
    const ctx = await fixture();
    const network = await ethers.provider.getNetwork();
    const expected = ethers.TypedDataEncoder.hashDomain({
      name: 'Ratchet', version: '2', chainId: network.chainId,
      verifyingContract: await ctx.mod.getAddress(),
    });
    expect(await ctx.mod.DOMAIN_SEPARATOR()).to.equal(expected);
    expect(await ctx.mod.executor()).to.equal(await ctx.safe.getAddress());
    expect(await ctx.mod.token()).to.equal(await ctx.token.getAddress());
  });
});