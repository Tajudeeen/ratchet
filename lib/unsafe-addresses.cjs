'use strict';
/**
 * Publicly disclosed or otherwise unsafe addresses.
 *
 * These are addresses, not secrets. They are listed so tooling can refuse to
 * reuse a wallet whose key leaked, and so nobody funds a known-bad deployment.
 */
const DISCLOSED_DEPLOYERS = Object.freeze([
  // Legacy v1 owner (contracts/Ratchet.sol). Owner was immutable and the
  // deployer key was disclosed publicly, so this wallet must never be reused.
  '0x541291139b59570D1CD5D0E64df217b3F6efd7c8',
]);

const COMPROMISED_DEPLOYMENTS = Object.freeze([
  // 2026-11-30 RatchetV2 attempt. Correct code, unsafe owner. Do not fund.
  '0x739E55be9042b05Adb87D1D11c0e7263c0B57f7A',
]);

function isDisclosedDeployer(address) {
  if (!address) return false;
  const a = String(address).toLowerCase();
  return DISCLOSED_DEPLOYERS.some((d) => d.toLowerCase() === a);
}

function isCompromisedDeployment(address) {
  if (!address) return false;
  const a = String(address).toLowerCase();
  return COMPROMISED_DEPLOYMENTS.some((d) => d.toLowerCase() === a);
}

module.exports = {
  DISCLOSED_DEPLOYERS,
  COMPROMISED_DEPLOYMENTS,
  isDisclosedDeployer,
  isCompromisedDeployment,
};