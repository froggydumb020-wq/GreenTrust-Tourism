require('@nomicfoundation/hardhat-ethers');
try {
  for (const line of require('fs').readFileSync('backend/.env', 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
} catch { /* backend/.env optional for local tests */ }

const privateKey = process.env.ISSUER_PRIVATE_KEY || '';

/** Polygon Amoy testnet (chain 80002). Secrets come from backend/.env only. */
module.exports = {
  solidity: '0.8.20',
  paths: { sources: './contracts', tests: './test/contracts', cache: './cache', artifacts: './artifacts' },
  networks: {
    hardhat: {},
    polygonAmoy: {
      url: process.env.POLYGON_RPC_URL || 'https://rpc-amoy.polygon.technology',
      chainId: 80002,
      accounts: privateKey ? [privateKey] : [],
    },
  },
};
