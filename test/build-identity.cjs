const { expect } = require('chai');
const { ethers } = require('hardhat');
const sdk = require('../sdk/v2');

function normalizeRuntime(code, immutableReferences) {
  const bytes = ethers.getBytes(code);
  for (const refs of Object.values(immutableReferences || {})) {
    for (const ref of refs) bytes.fill(0, ref.start, ref.start + ref.length);
  }
  return ethers.keccak256(bytes);
}

describe('RatchetV2 build identity', function () {
  it('normalizes immutable slots so live runtime code matches the committed build', async function () {
    const [, guardian] = await ethers.getSigners();
    const Token = await ethers.getContractFactory('MockTUSD8');
    const token = await Token.deploy();
    await token.waitForDeployment();
    const Ratchet = await ethers.getContractFactory('RatchetV2');
    const ratchet = await Ratchet.deploy(await token.getAddress(), guardian.address);
    await ratchet.waitForDeployment();

    const code = await ethers.provider.getCode(await ratchet.getAddress());
    const normalized = normalizeRuntime(code, sdk.immutableReferences);
    expect(normalized).to.equal(sdk.deployedBytecodeHash);
    const keys = Object.keys(sdk.immutableReferences);
    expect(keys.length).to.be.greaterThan(0);
    // Keys must be positional indices so the committed build identity is
    // reproducible across machines and compiler runs.
    expect(keys).to.deep.equal(keys.map((_, i) => String(i)));
  });
});
