const hre = require('hardhat');

async function main() {
  const [deployer] = await hre.ethers.getSigners();
  if (!deployer) throw new Error('No deployer account. Set ISSUER_PRIVATE_KEY in backend/.env (testnet wallet only).');
  console.log('Deploying GreenTrustCredential with issuer wallet:', deployer.address);
  const factory = await hre.ethers.getContractFactory('GreenTrustCredential');
  const contract = await factory.deploy();
  await contract.waitForDeployment();
  const address = await contract.getAddress();
  console.log('GreenTrustCredential deployed to:', address);
  console.log('Polygonscan:', `https://amoy.polygonscan.com/address/${address}`);
  console.log('\nNow put these in backend/.env:');
  console.log('CHAIN_MODE=polygon-amoy');
  console.log('POLYGON_RPC_URL=https://rpc-amoy.polygon.technology');
  console.log(`CREDENTIAL_CONTRACT_ADDRESS=${address}`);
  console.log('ISSUER_PRIVATE_KEY=<same testnet wallet key, never commit>');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
