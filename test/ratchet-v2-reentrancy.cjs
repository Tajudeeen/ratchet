const { expect } = require('chai');
const { ethers } = require('hardhat');

const SID = ethers.id('reentrancy-session');

async function signPayment(ratchet, signer, p) {
  const network = await ethers.provider.getNetwork();
  return signer.signTypedData(
    { name: 'Ratchet', version: '2', chainId: network.chainId, verifyingContract: await ratchet.getAddress() },
    { Payment: [
      { name: 'sessionId', type: 'bytes32' },
      { name: 'agent', type: 'address' },
      { name: 'payee', type: 'address' },
      { name: 'amount', type: 'uint256' },
      { name: 'paymentId', type: 'bytes32' },
      { name: 'deadline', type: 'uint256' },
    ] },
    p
  );
}

describe('RatchetV2 reentrancy resistance', function () {
  it('rolls back the settlement when the token reenters spend', async function () {
    const [owner, guardian, agent, merchant, relayer] = await ethers.getSigners();
    const Token = await ethers.getContractFactory('MockReentrantToken');
    const token = await Token.deploy();
    await token.waitForDeployment();
    const Ratchet = await ethers.getContractFactory('RatchetV2');
    const ratchet = await Ratchet.deploy(await token.getAddress(), guardian.address);
    await ratchet.waitForDeployment();

    await token.mint(owner.address, 1_000_000n);
    await token.approve(await ratchet.getAddress(), 1_000_000n);
    await ratchet.fund(1_000_000n);

    const now = (await ethers.provider.getBlock('latest')).timestamp;
    await ratchet.grantSession(SID, agent.address, 300_000n, 500_000n, now - 1, now + 3600, false);

    const payment = {
      sessionId: SID,
      agent: agent.address,
      payee: merchant.address,
      amount: 100_000n,
      paymentId: ethers.id('reentrant-payment'),
      deadline: now + 1800,
    };
    const signature = await signPayment(ratchet, agent, payment);
    const payload = ratchet.interface.encodeFunctionData('spend', [payment, signature]);
    await token.configure(await ratchet.getAddress(), payload);

    await expect(ratchet.connect(relayer).spend(payment, signature))
      .to.be.revertedWithCustomError(ratchet, 'TokenCallFailed');

    expect(await ratchet.remainingBudget()).to.equal(1_000_000n);
    expect((await ratchet.sessions(SID)).spent).to.equal(0n);
    expect(await ratchet.usedPaymentIds(SID, payment.paymentId)).to.equal(false);
    expect(await token.attackSucceeded()).to.equal(false);
  });

  it('rolls back withdraw when the token reenters a state-changing function', async function () {
    const [owner, guardian, merchant] = await ethers.getSigners();
    const Token = await ethers.getContractFactory('MockReentrantToken');
    const token = await Token.deploy();
    await token.waitForDeployment();
    const Ratchet = await ethers.getContractFactory('RatchetV2');
    const ratchet = await Ratchet.deploy(await token.getAddress(), guardian.address);
    await ratchet.waitForDeployment();

    await token.mint(owner.address, 1_000_000n);
    await token.approve(await ratchet.getAddress(), 1_000_000n);
    await ratchet.fund(1_000_000n);

    const payload = ratchet.interface.encodeFunctionData('withdraw', [merchant.address, 1n]);
    await token.configure(await ratchet.getAddress(), payload);

    await expect(ratchet.withdraw(merchant.address, 100_000n))
      .to.be.revertedWithCustomError(ratchet, 'TokenCallFailed');
    expect(await ratchet.remainingBudget()).to.equal(1_000_000n);
    expect(await token.attackSucceeded()).to.equal(false);
  });
});
