const { ethers } = require("hardhat");

// Legacy v1 deployer. Kept for historical reproduction only; the supported
// product deploys with scripts/deploy-v2.cjs.
// Never reuse a wallet whose private key has been disclosed anywhere.

// The legacy v1 owner. That key was disclosed publicly, so any deployment
// owned by it is unsafe. Refuse it instead of nudging anyone to reuse it.
const DISCLOSED_DEPLOYER = "0x541291139b59570D1CD5D0E64df217b3F6efd7c8";

async function main() {
  const signers = await ethers.getSigners();
  if (!process.env.DEPLOYER_PRIVATE_KEY || signers.length === 0) {
    throw new Error(
      "DEPLOYER_PRIVATE_KEY is not set. Export it in your own terminal, or put it in a " +
      "gitignored .env file. Use a fresh throwaway testnet wallet. Never paste a key into chat."
    );
  }
  const [deployer] = signers;
  const address = await deployer.getAddress();
  if (address.toLowerCase() === DISCLOSED_DEPLOYER.toLowerCase()) {
    throw new Error(
      "Refusing to deploy from the disclosed legacy deployer wallet " + address + ". " +
      "Use a fresh key; see docs/DEPLOYMENT-STATUS.md."
    );
  }

  const chainId = (await ethers.provider.getNetwork()).chainId;
  if (chainId !== 44005n) throw new Error(`Wrong chain ${chainId}, expected 44005 (Aevum).`);

  const gas = await ethers.provider.getBalance(address);
  if (gas < ethers.parseEther("0.01")) {
    throw new Error(`Gas too low: ${ethers.formatEther(gas)} tQDAY. Claim from https://faucet.qday.info/en`);
  }

  const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
  const Ratchet = await ethers.getContractFactory("Ratchet");
  const ratchet = await Ratchet.deploy(TUSD8);
  await ratchet.waitForDeployment();
  const deployed = await ratchet.getAddress();

  const Mock = await ethers.getContractFactory("MockTUSD8");
  const code = await ethers.provider.getCode(TUSD8);
  if (code === "0x") throw new Error("tUSD8 has no code on this chain");

  console.log("CHAIN_ID:", chainId.toString());
  console.log("DEPLOYER:", address);
  console.log("RATCHET_ADDRESS:", deployed);
  console.log("TUSD8_ADDRESS:", TUSD8, "(code bytes:", (code.length - 2) / 2 + ")");
  console.log("DEPLOY_TX_HASH:", ratchet.deploymentTransaction().hash);
  console.log("REMAINING_GAS:", ethers.formatEther(await ethers.provider.getBalance(address)), "tQDAY");
}

main().catch((e) => { console.error(e.message); process.exit(1); });
