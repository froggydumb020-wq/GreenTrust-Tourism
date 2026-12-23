const hre = require('hardhat');

async function main() {
  const [deployer] = await hre.ethers.getSigners();
  if (!deployer) throw new Error('No deployer account. Set ISSUER_PRIVATE_KEY in backend/.env (testnet wallet only).');
  console.log('Deploying GreenTrustCredential with issuer wallet:', deployer.address);
  // Polygon Amoy rejects priority fees below 25 gwei (found live 23 Dec 2026:
  // "gas tip cap 1, minimum needed 25000000000"). Default 30 gwei.
  const priorityFeeGwei = process.env.POLYGON_MIN_PRIORITY_FEE_GWEI || '30';
  const maxPriorityFeePerGas = hre.ethers.parseUnits(String(priorityFeeGwei), 'gwei');
  console.log(`Using priority fee: ${priorityFeeGwei} gwei (POLYGON_MIN_PRIORITY_FEE_GWEI)`);
  const factory = await hre.ethers.getContractFactory('GreenTrustCredential');
  const contract = await factory.deploy({ maxPriorityFeePerGas });
  await contract.waitForDeployment();
  const address = await contract.getAddress();
  console.log('GreenTrustCredential deployed to:', address);
  console.log('Polygonscan:', `https://amoy.polygonscan.com/address/${address}`);
  console.log('\nNow put these in backend/.env:');
  console.log('CHAIN_MODE=polygon-amoy');
  console.log('POLYGON_RPC_URL=https://rpc-amoy.polygon.technology');
  console.log(`POLYGON_MIN_PRIORITY_FEE_GWEI=${priorityFeeGwei}`);
  console.log(`CREDENTIAL_CONTRACT_ADDRESS=${address}`);
  console.log('ISSUER_PRIVATE_KEY=<same testnet wallet key, never commit>');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
