'use strict';
const { expect } = require('chai');
const hre = require('hardhat');
const { ethers } = require('ethers');
const sdk = require('../../sdk/v2');

const SID = ethers.id('sdk-v2-session');
const PID = ethers.id('sdk-v2-payment');

async function deploy() {
  const [owner, guardian, agent, merchant, relayer] = await hre.ethers.getSigners();
  const Token = await hre.ethers.getContractFactory('MockTUSD8');
  const token = await Token.deploy();
  await token.waitForDeployment();
  const Ratchet = await hre.ethers.getContractFactory('RatchetV2');
  const ratchet = await Ratchet.deploy(await token.getAddress(), guardian.address);
  await ratchet.waitForDeployment();
  await token.mint(owner.address, 1_000_000n);
  await token.approve(await ratchet.getAddress(), 1_000_000n);
  await ratchet.fund(1_000_000n);
  const now = (await hre.ethers.provider.getBlock('latest')).timestamp;
  await ratchet.grantSession(SID, agent.address, 300_000n, 500_000n, now - 1, now + 3600, false);
  return { owner, guardian, agent, merchant, relayer, token, ratchet };
}

function clientFor(ratchet, chainId = 31337) {
  return sdk.createClient({
    rpc: 'http://in-process',
    chainId,
    address: ratchet.target,
    decimals: 6,
    provider: new ethers.BrowserProvider(hre.network.provider),
  });
}

describe('Ratchet v2 SDK integration', function () {
  it('parses amounts exactly and rejects float-style inputs', function () {
    expect(sdk.toUnits('0.2', 6)).to.equal(200_000n);
    expect(sdk.toUnits('1', 6)).to.equal(1_000_000n);
    expect(sdk.toUnits('0.000001', 6)).to.equal(1n);
    expect(() => sdk.toUnits('0.0000001', 6)).to.throw(/decimal places/);
    expect(() => sdk.toUnits('1e6', 6)).to.throw(/plain positive decimal/);
    expect(() => sdk.toUnits('0')).to.throw(/positive/);
    expect(() => sdk.toUnits('-1')).to.throw(/plain positive decimal/);
  });

  it('verifies chain and contract domain before acting', async function () {
    const c = await deploy();
    const client = clientFor(c.ratchet, 31337);
    const info = await client.assertDeployment();
    expect(info.chainId).to.equal(31337);
    expect(info.address).to.equal(c.ratchet.target);

    const wrong = clientFor(c.ratchet, 1);
    await expect(wrong.assertDeployment()).to.be.rejectedWith(/wrong chain/);
  });

  it('signs against live state, relays, and verifies the receipt', async function () {
    const c = await deploy();
    const client = clientFor(c.ratchet);
    await client.assertDeployment();

    const payment = {
      sessionId: SID,
      agent: c.agent.address,
      payee: c.merchant.address,
      amount: '0.2',
      paymentId: PID,
      deadline: Math.floor(Date.now() / 1000) + 1800,
    };
    const built = await client.sign(c.agent, payment);
    expect(built.value.amount).to.equal(200_000n);
    expect(built.digest).to.match(/^0x[0-9a-f]{64}$/);

    const tx = await client.submit(c.relayer, built);
    const rc = await client.receipt(tx.hash, 1);
    expect(rc.status).to.equal(1);
    expect(rc.events.map((e) => e.name)).to.include('PaymentSettled');
    const settled = rc.events.find((e) => e.name === 'PaymentSettled');
    expect(settled.args.paymentId).to.equal(PID);
    expect(settled.args.relayer).to.equal(c.relayer.address);

    expect(await client.contract.remainingBudget()).to.equal(800_000n);
    const session = await client.readSession(SID);
    expect(session.spent).to.equal(200_000n);
    expect(session.available).to.equal(300_000n);
  });

  it('preflights failures before asking the agent to sign', async function () {
    const c = await deploy();
    const client = clientFor(c.ratchet);
    const base = {
      sessionId: SID,
      agent: c.agent.address,
      payee: c.merchant.address,
      amount: '0.4',
      paymentId: ethers.id('too-big'),
      deadline: Math.floor(Date.now() / 1000) + 1800,
    };
    await expect(client.sign(c.agent, base)).to.be.rejectedWith(/CapExceeded/);

    await c.ratchet.pause();
    await expect(client.sign(c.agent, { ...base, amount: '0.1' })).to.be.rejectedWith(/PausedError/);
    await c.ratchet.unpause();

    await c.ratchet.revoke(SID);
    await expect(client.sign(c.agent, { ...base, amount: '0.1' })).to.be.rejectedWith(/SessionRevokedError/);
  });

  it('refuses to sign when the key does not match payment.agent', async function () {
    const c = await deploy();
    const client = clientFor(c.ratchet);
    await expect(client.sign(c.relayer, {
      sessionId: SID,
      agent: c.agent.address,
      payee: c.merchant.address,
      amount: '0.1',
      paymentId: ethers.id('wrong-signer'),
      deadline: Math.floor(Date.now() / 1000) + 1800,
    })).to.be.rejectedWith(/does not match payment\.agent/);
  });

  it('decodes contract custom errors into structured objects', async function () {
    const c = await deploy();
    const client = clientFor(c.ratchet);
    const built = await client.sign(c.agent, {
      sessionId: SID,
      agent: c.agent.address,
      payee: c.merchant.address,
      amount: '0.1',
      paymentId: ethers.id('double-spend'),
      deadline: Math.floor(Date.now() / 1000) + 1800,
    });
    await client.submit(c.relayer, built);

    const rebuilt = { ...built, value: { ...built.value, paymentId: built.value.paymentId } };
    try {
      await client.submit(c.relayer, rebuilt);
      throw new Error('should have reverted');
    } catch (e) {
      expect(e).to.be.instanceOf(sdk.RatchetError);
      expect(e.code).to.equal('PaymentAlreadySettled');
    }
  });

  it('rejects a client pointed at an address without Ratchet code', async function () {
    await deploy();
    const client = sdk.createClient({
      rpc: 'http://in-process',
      chainId: 31337,
      address: '0x000000000000000000000000000000000000dEaD',
      provider: new ethers.BrowserProvider(hre.network.provider),
    });
    await expect(client.assertDeployment()).to.be.rejectedWith(/no contract/);
  });
});
