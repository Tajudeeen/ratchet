const { expect } = require('chai');
const { ethers } = require('hardhat');

const SID = ethers.id('v2-session');
const SID2 = ethers.id('v2-session-2');
const ZERO_ID = ethers.ZeroHash;

async function fixture(tokenName = 'MockTUSD8') {
  const [owner, guardian, pendingOwner, agent, agent2, merchant, relayer, stranger] = await ethers.getSigners();
  const Token = await ethers.getContractFactory(tokenName);
  const token = await Token.deploy();
  await token.waitForDeployment();
  const Ratchet = await ethers.getContractFactory('RatchetV2');
  const ratchet = await Ratchet.deploy(await token.getAddress(), guardian.address);
  await ratchet.waitForDeployment();
  return { owner, guardian, pendingOwner, agent, agent2, merchant, relayer, stranger, token, ratchet };
}

async function now() {
  return (await ethers.provider.getBlock('latest')).timestamp;
}

async function fund(ctx, amount = 1_000_000n) {
  await ctx.token.mint(ctx.owner.address, amount);
  await ctx.token.approve(await ctx.ratchet.getAddress(), amount);
  await ctx.ratchet.fund(amount);
}

async function grant(ctx, overrides = {}) {
  const t = await now();
  const values = {
    sid: SID,
    agent: ctx.agent.address,
    perCall: 300_000n,
    total: 500_000n,
    validAfter: t - 1,
    validBefore: t + 3600,
    restricted: false,
    ...overrides,
  };
  await ctx.ratchet.grantSession(
    values.sid, values.agent, values.perCall, values.total,
    values.validAfter, values.validBefore, values.restricted
  );
  return values;
}

function payment(session, payee, overrides = {}) {
  return {
    sessionId: session.sid,
    agent: session.agent,
    payee,
    amount: 100_000n,
    paymentId: ethers.id('payment-' + Math.random()),
    deadline: session.validBefore,
    ...overrides,
  };
}

async function sign(ratchet, signer, p, domainOverrides = {}) {
  const network = await ethers.provider.getNetwork();
  const domain = {
    name: 'Ratchet', version: '2', chainId: network.chainId,
    verifyingContract: await ratchet.getAddress(), ...domainOverrides,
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

describe('RatchetV2', function () {
  describe('administration', function () {
    it('uses two-step ownership and separates guardian authority', async function () {
      const c = await fixture();
      await c.ratchet.transferOwnership(c.pendingOwner.address);
      expect(await c.ratchet.owner()).to.equal(c.owner.address);
      await expect(c.ratchet.connect(c.stranger).acceptOwnership()).to.be.revertedWithCustomError(c.ratchet, 'NotPendingOwner');
      await c.ratchet.connect(c.pendingOwner).acceptOwnership();
      expect(await c.ratchet.owner()).to.equal(c.pendingOwner.address);

      await c.ratchet.connect(c.guardian).pause();
      await expect(c.ratchet.connect(c.guardian).unpause()).to.be.revertedWithCustomError(c.ratchet, 'NotOwner');
      await c.ratchet.connect(c.pendingOwner).unpause();
    });

    it('prevents unauthorized treasury and session administration', async function () {
      const c = await fixture();
      const t = await now();
      await expect(c.ratchet.connect(c.stranger).grantSession(SID, c.agent.address, 1, 1, t, t + 1, false))
        .to.be.revertedWithCustomError(c.ratchet, 'NotOwner');
      await expect(c.ratchet.connect(c.stranger).withdraw(c.stranger.address, 1))
        .to.be.revertedWithCustomError(c.ratchet, 'NotOwner');
      await expect(c.ratchet.connect(c.stranger).pause())
        .to.be.revertedWithCustomError(c.ratchet, 'NotOwnerOrGuardian');
    });
  });

  describe('immutable sessions', function () {
    it('rejects regrant and cannot revive a revoked session', async function () {
      const c = await fixture();
      const s = await grant(c);
      await c.ratchet.revoke(SID);
      await expect(c.ratchet.grantSession(SID, c.agent2.address, 1, 1, s.validAfter, s.validBefore, false))
        .to.be.revertedWithCustomError(c.ratchet, 'SessionAlreadyExists').withArgs(SID);
      expect((await c.ratchet.sessions(SID)).revoked).to.equal(true);
    });

    it('validates IDs, caps, and time windows', async function () {
      const c = await fixture();
      const t = await now();
      await expect(c.ratchet.grantSession(ZERO_ID, c.agent.address, 1, 1, t, t + 2, false))
        .to.be.revertedWithCustomError(c.ratchet, 'ZeroId');
      await expect(c.ratchet.grantSession(SID, c.agent.address, 2, 1, t, t + 2, false))
        .to.be.revertedWithCustomError(c.ratchet, 'BadAmount');
      await expect(c.ratchet.grantSession(SID, c.agent.address, 1, 1, t + 2, t + 1, false))
        .to.be.revertedWithCustomError(c.ratchet, 'BadWindow');
    });

    it('fixes restriction mode and enforces the managed allowlist', async function () {
      const c = await fixture();
      await fund(c);
      const s = await grant(c, { restricted: true });
      let p = payment(s, c.merchant.address);
      await expect(c.ratchet.spend(p, await sign(c.ratchet, c.agent, p)))
        .to.be.revertedWithCustomError(c.ratchet, 'RecipientNotAllowed');
      await c.ratchet.setPayeeAllowed(SID, c.merchant.address, true);
      await c.ratchet.spend(p, await sign(c.ratchet, c.agent, p));
      await c.ratchet.setPayeeAllowed(SID, c.merchant.address, false);
      p = payment(s, c.merchant.address);
      await expect(c.ratchet.spend(p, await sign(c.ratchet, c.agent, p)))
        .to.be.revertedWithCustomError(c.ratchet, 'RecipientNotAllowed');
    });
  });

  describe('payments and replay protection', function () {
    it('settles through any relayer and updates exact accounting', async function () {
      const c = await fixture();
      await fund(c);
      const s = await grant(c);
      const p = payment(s, c.merchant.address, { amount: 200_000n });
      await expect(c.ratchet.connect(c.relayer).spend(p, await sign(c.ratchet, c.agent, p)))
        .to.emit(c.ratchet, 'PaymentSettled')
        .withArgs(SID, p.paymentId, c.merchant.address, c.agent.address, c.relayer.address, 200_000n);
      expect(await c.ratchet.remainingBudget()).to.equal(800_000n);
      expect((await c.ratchet.sessions(SID)).spent).to.equal(200_000n);
      expect(await c.token.balanceOf(c.merchant.address)).to.equal(200_000n);
      expect(await c.ratchet.accountedInvariant()).to.equal(true);
    });

    it('scopes identical payment IDs to their sessions', async function () {
      const c = await fixture();
      await fund(c);
      const s1 = await grant(c);
      const s2 = await grant(c, { sid: SID2, agent: c.agent2.address });
      const pid = ethers.id('shared-external-id');
      const p1 = payment(s1, c.merchant.address, { paymentId: pid });
      const p2 = payment(s2, c.merchant.address, { paymentId: pid });
      await c.ratchet.spend(p1, await sign(c.ratchet, c.agent, p1));
      await c.ratchet.spend(p2, await sign(c.ratchet, c.agent2, p2));
      await expect(c.ratchet.spend(p1, await sign(c.ratchet, c.agent, p1)))
        .to.be.revertedWithCustomError(c.ratchet, 'PaymentAlreadySettled').withArgs(SID, pid);
    });

    it('enforces per-call, total, deadline, session time, revocation, pause, and budget', async function () {
      const c = await fixture();
      await fund(c, 200_000n);
      const s = await grant(c, { perCall: 150_000n, total: 150_000n });
      let p = payment(s, c.merchant.address, { amount: 150_001n });
      await expect(c.ratchet.spend(p, await sign(c.ratchet, c.agent, p))).to.be.revertedWithCustomError(c.ratchet, 'CapExceeded');
      p = payment(s, c.merchant.address, { deadline: (await now()) - 1 });
      await expect(c.ratchet.spend(p, await sign(c.ratchet, c.agent, p))).to.be.revertedWithCustomError(c.ratchet, 'SessionNotActive');
      await c.ratchet.pause();
      p = payment(s, c.merchant.address);
      await expect(c.ratchet.spend(p, await sign(c.ratchet, c.agent, p))).to.be.revertedWithCustomError(c.ratchet, 'PausedError');
      await c.ratchet.unpause();
      await c.ratchet.revoke(SID);
      await expect(c.ratchet.spend(p, await sign(c.ratchet, c.agent, p))).to.be.revertedWithCustomError(c.ratchet, 'SessionRevokedError');
    });

    it('rejects wrong-domain, wrong-agent, malformed, and high-s signatures', async function () {
      const c = await fixture();
      await fund(c);
      const s = await grant(c);
      const p = payment(s, c.merchant.address);
      await expect(c.ratchet.spend(p, '0x1234')).to.be.revertedWithCustomError(c.ratchet, 'BadSignature');
      await expect(c.ratchet.spend(p, await sign(c.ratchet, c.agent2, p))).to.be.revertedWithCustomError(c.ratchet, 'BadSignature');
      await expect(c.ratchet.spend(p, await sign(c.ratchet, c.agent, p, { chainId: 1 }))).to.be.revertedWithCustomError(c.ratchet, 'BadSignature');

      const sig = ethers.Signature.from(await sign(c.ratchet, c.agent, p));
      const n = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');
      const highS = ethers.concat([sig.r, ethers.toBeHex(n - BigInt(sig.s), 32), ethers.toBeHex(sig.v === 27 ? 28 : 27, 1)]);
      await expect(c.ratchet.spend(p, highS)).to.be.revertedWithCustomError(c.ratchet, 'BadSignature');
    });

    it('supports ERC-1271 contract agents', async function () {
      const c = await fixture();
      await fund(c);
      const Wallet = await ethers.getContractFactory('Mock1271Agent');
      const wallet = await Wallet.deploy(c.agent.address);
      await wallet.waitForDeployment();
      const s = await grant(c, { agent: await wallet.getAddress() });
      const p = payment(s, c.merchant.address);
      await c.ratchet.connect(c.relayer).spend(p, await sign(c.ratchet, c.agent, p));
      expect(await c.token.balanceOf(c.merchant.address)).to.equal(100_000n);
    });
  });

  describe('token accounting and recovery', function () {
    it('withdraws accounted funds and manages direct-transfer surplus', async function () {
      const c = await fixture();
      await fund(c);
      await c.ratchet.withdraw(c.merchant.address, 100_000n);
      expect(await c.ratchet.remainingBudget()).to.equal(900_000n);

      await c.token.mint(c.owner.address, 200_000n);
      await c.token.transfer(await c.ratchet.getAddress(), 200_000n);
      await c.ratchet.recoverSurplus(c.merchant.address, 50_000n);
      expect(await c.ratchet.remainingBudget()).to.equal(900_000n);
      await c.ratchet.syncSurplus();
      expect(await c.ratchet.remainingBudget()).to.equal(1_050_000n);
      expect(await c.ratchet.accountedInvariant()).to.equal(true);
    });

    it('rejects fee-on-transfer funding and false-return tokens atomically', async function () {
      const c = await fixture('MockBehaviorToken');
      await c.token.mint(c.owner.address, 1_000_000n);
      await c.token.approve(await c.ratchet.getAddress(), 1_000_000n);
      await c.token.configure(100, false);
      await expect(c.ratchet.fund(1_000_000n)).to.be.revertedWithCustomError(c.ratchet, 'NonExactTransfer');
      expect(await c.ratchet.remainingBudget()).to.equal(0n);
      expect(await c.token.balanceOf(c.owner.address)).to.equal(1_000_000n);

      await c.token.configure(0, true);
      await expect(c.ratchet.fund(1_000_000n)).to.be.revertedWithCustomError(c.ratchet, 'TokenCallFailed');
    });

    it('rolls back payment state if the token stops transferring exactly', async function () {
      const c = await fixture('MockBehaviorToken');
      await fund(c);
      const s = await grant(c);
      const p = payment(s, c.merchant.address);
      await c.token.configure(100, false);
      await expect(c.ratchet.spend(p, await sign(c.ratchet, c.agent, p)))
        .to.be.revertedWithCustomError(c.ratchet, 'NonExactTransfer');
      expect(await c.ratchet.remainingBudget()).to.equal(1_000_000n);
      expect((await c.ratchet.sessions(SID)).spent).to.equal(0n);
      expect(await c.ratchet.usedPaymentIds(SID, p.paymentId)).to.equal(false);
    });
  });
});
