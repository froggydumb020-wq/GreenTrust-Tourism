import crypto from 'node:crypto';

/**
 * Blockchain adapter interface.
 *
 * Default mode is "local-mock": no keys, no funds and no network calls.
 * It returns deterministic pseudo transaction hashes so the full demo
 * (issue -> QR -> verify -> revoke) works offline.
 *
 * To go live later, implement the same three methods with ethers.js
 * against contracts/GreenTrustCredential.sol on Polygon Amoy testnet,
 * reading RPC URL / contract address / signer key from environment
 * variables only. Never commit secrets.
 */
export function createChainAdapter(config = {}) {
  const mode = config.chainMode || process.env.CHAIN_MODE || 'local-mock';
  if (mode !== 'local-mock') {
    throw new Error(
      `CHAIN_MODE=${mode} is not wired in this prototype. ` +
      'Deploy contracts/GreenTrustCredential.sol (Hardhat / Polygon Amoy) and implement this adapter with ethers.js, or keep CHAIN_MODE=local-mock.',
    );
  }

  const pseudoTx = (action, payload) => ({
    mode,
    network: 'local-mock',
    contract_address: null,
    tx_hash: `0x${crypto.createHash('sha256').update(`${action}:${JSON.stringify(payload)}`).digest('hex')}`,
    recorded_at: new Date().toISOString(),
  });

  return {
    mode,
    async issueCredential(payload) { return pseudoTx('issue', payload); },
    async revokeCredential(payload) { return pseudoTx('revoke', payload); },
    async supersedeCredential(payload) { return pseudoTx('supersede', payload); },
    async verifyCredential(credential) {
      return {
        mode,
        network: 'local-mock',
        credential_id: credential.credential_id,
        credential_hash: credential.credential_hash,
        status: credential.status,
        active: credential.status === 'active' && new Date(credential.expires_at) > new Date(),
      };
    },
  };
}
