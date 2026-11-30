const { expect } = require('chai');
const { ethers } = require('hardhat');

// Deterministic PRNG so failures are reproducible.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TYPES = { Payment: [
  { name: 'sessionId', type: 'bytes32' },
  { name: 'agent', type: 'address' },
  { name: 'payee', type: 'address' },
  { name: 'amount', type: 'uint256' },
  { name: 'paymentId', type: 'bytes32' },
  { name: 'deadline', type: 'uint256' },
] };

describe('RatchetV2 randomized invariants', function () {
  it('preserves accounting, caps, and replay safety over random operation sequences', async function () {
    this.timeout(120000);
    const [owner, guardian, a1, a2, a3, m1, m2, relayer] = await ethers.getSigners();
    const Token = await ethers.getContractFactory('MockTUSD8');
    const token = await Token.deploy();
    await token.waitForDeployment();
    const Ratchet = await ethers.getContractFactory('RatchetV2');
    const ratchet = await Ratchet.deploy(await token.getAddress(), guardian.address);
    await ratchet.waitForDeployment();

    const initial = 5_000_000n;
    await token.mint(owner.address, initial);
    await token.approve(await ratchet.getAddress(), initial);
    await ratchet.fund(initial);

    const now = (await ethers.provider.getBlock('latest')).timestamp;
    const agents = [a1, a2, a3];
    const sessions = agents.map((signer, i) => ({
      id: ethers.id('invariant-session-' + i),
      agent: signer,
      perCall: 300_000n,
      total: 1_000_000n,
      spent: 0n,
      revoked: false,
    }));
    for (const s of sessions) {
      await ratchet.grantSession(s.id, s.agent.address, s.perCall, s.total, now - 1, now + 7200, false);
    }

    const rand = mulberry32(0x5eed);
    const payees = [m1.address, m2.address];
    const settled = [];
    const seenIds = new Set();
    let withdrawn = 0n;

    for (let i = 0; i < 60; i++) {
      const roll = rand();
      if (roll < 0.08) {
        const amount = 10_000n + BigInt(Math.floor(rand() * 50_000));
        if (amount <= await ratchet.remainingBudget()) {
          await ratchet.withdraw(m1.address, amount);
          withdrawn += amount;
        }
      } else if (roll < 0.14) {
        const target = sessions[Math.floor(rand() * sessions.length)];
        if (!target.revoked) {
          await ratchet.revoke(target.id);
          target.revoked = true;
        }
      } else {
        const s = sessions[Math.floor(rand() * sessions.length)];
        const amount = 1n + BigInt(Math.floor(rand() * Number(s.perCall)));
        const paymentId = ethers.id('invariant-payment-' + i);
        const payment = {
          sessionId: s.id,
          agent: s.agent.address,
          payee: payees[Math.floor(rand() * payees.length)],
          amount,
          paymentId,
          deadline: now + 7200,
        };
        const network = await ethers.provider.getNetwork();
        const signature = await s.agent.signTypedData(
          { name: 'Ratchet', version: '2', chainId: network.chainId, verifyingContract: await ratchet.getAddress() },
          TYPES,
          payment
        );
        try {
          await ratchet.connect(relayer).spend(payment, signature);
          s.spent += amount;
          settled.push({ sessionId: s.id, paymentId, amount });
          seenIds.add(s.id + ':' + paymentId);
        } catch (err) {
          expect(err.message).to.match(/reverted|CapExceeded|BudgetExhausted|SessionRevoked|Paused|SessionNotActive/);
        }
      }

      const budget = await ratchet.remainingBudget();
      const actual = await token.balanceOf(await ratchet.getAddress());
      expect(budget).to.be.lte(actual);
      expect(await ratchet.accountedInvariant()).to.equal(true);
      for (const s of sessions) {
        const onchain = await ratchet.sessions(s.id);
        expect(onchain.spent).to.be.lte(onchain.totalCap);
        expect(onchain.spent).to.equal(s.spent);
      }
    }

    const totalSettled = settled.reduce((acc, p) => acc + p.amount, 0n);
    expect(await ratchet.remainingBudget()).to.equal(initial - totalSettled - withdrawn);
    expect(await ratchet.remainingBudget() + totalSettled + withdrawn).to.equal(initial);
    expect(seenIds.size).to.equal(settled.length);

    for (const s of sessions) {
      const onchain = await ratchet.sessions(s.id);
      expect(onchain.spent).to.be.lte(onchain.totalCap);
    }
  });

  it('never settles the same payment authorization twice', async function () {
    this.timeout(60000);
    const [owner, guardian, agent, merchant, relayer] = await ethers.getSigners();
    const Token = await ethers.getContractFactory('MockTUSD8');
    const token = await Token.deploy();
    await token.waitForDeployment();
    const Ratchet = await ethers.getContractFactory('RatchetV2');
    const ratchet = await Ratchet.deploy(await token.getAddress(), guardian.address);
    await ratchet.waitForDeployment();
    await token.mint(owner.address, 1_000_000n);
    await token.approve(await ratchet.getAddress(), 1_000_000n);
    await ratchet.fund(1_000_000n);
    const now = (await ethers.provider.getBlock('latest')).timestamp;
    const sid = ethers.id('replay-session');
    await ratchet.grantSession(sid, agent.address, 100_000n, 500_000n, now - 1, now + 3600, false);
    const payment = {
      sessionId: sid,
      agent: agent.address,
      payee: merchant.address,
      amount: 100_000n,
      paymentId: ethers.id('replay-payment'),
      deadline: now + 1800,
    };
    const network = await ethers.provider.getNetwork();
    const signature = await agent.signTypedData(
      { name: 'Ratchet', version: '2', chainId: network.chainId, verifyingContract: await ratchet.getAddress() },
      TYPES,
      payment
    );
    await ratchet.connect(relayer).spend(payment, signature);
    await expect(ratchet.connect(relayer).spend(payment, signature))
      .to.be.revertedWithCustomError(ratchet, 'PaymentAlreadySettled');
    expect(await token.balanceOf(merchant.address)).to.equal(100_000n);
  });
});
