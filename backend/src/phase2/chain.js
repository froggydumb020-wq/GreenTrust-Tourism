import crypto from 'node:crypto';
import { Contract, JsonRpcProvider, Wallet, getAddress, isAddress, keccak256, parseUnits, toUtf8Bytes } from 'ethers';

export const POLYGON_AMOY = {
  mode: 'polygon-amoy',
  network: 'Polygon Amoy',
  chainId: 80002,
  rpcUrl: 'https://rpc-amoy.polygon.technology',
  explorerBaseUrl: 'https://amoy.polygonscan.com',
};

export const CREDENTIAL_ABI = [
  'function issueCredential(bytes32 credentialId, bytes32 hotelIdHash, bytes32 credentialHash, uint16 performanceScore, uint16 trustScore, uint16 coveragePercent, uint64 issuedAt, uint64 expiresAt) external',
  'function revokeCredential(bytes32 credentialId, string reasonCode) external',
  'function supersedeCredential(bytes32 oldCredentialId, bytes32 newCredentialId) external',
  'function verifyCredential(bytes32 credentialId) external view returns (bool exists, bool active, bool expired, bool revoked, bool superseded)',
  'function getCredential(bytes32 credentialId) external view returns (tuple(bytes32 hotelIdHash, bytes32 credentialHash, uint16 performanceScore, uint16 trustScore, uint16 coveragePercent, uint64 issuedAt, uint64 expiresAt, address verifier, uint8 status, bytes32 supersededBy))',
];

/** Deterministic bytes32 for any app id/hash. 64-hex hashes pass through. */
export function toBytes32(value, label = 'value') {
  if (value === undefined || value === null || String(value).trim() === '') {
    throw new Error(`Missing ${label} for Polygon credential transaction`);
  }
  const text = String(value).trim();
  if (/^0x[0-9a-fA-F]{64}$/.test(text)) return text.toLowerCase();
  if (/^[0-9a-fA-F]{64}$/.test(text)) return `0x${text.toLowerCase()}`;
  return keccak256(toUtf8Bytes(text));
}

export function scoreToUint16(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 100) {
    throw new Error(`${label} must be between 0 and 100 for Polygon storage`);
  }
  return Math.round(number * 100);
}

export function toUnixSeconds(value, label) {
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  if (!Number.isFinite(ms)) throw new Error(`Invalid ${label} date for Polygon credential transaction`);
  return Math.floor(ms / 1000);
}

export function explorerTxUrl(txHash) {
  return txHash ? `${POLYGON_AMOY.explorerBaseUrl}/tx/${txHash}` : null;
}
export function explorerAddressUrl(address) {
  return address ? `${POLYGON_AMOY.explorerBaseUrl}/address/${address}` : null;
}

function localMockAdapter(mode) {
  const pseudoTx = (action, payload) => ({
    mode,
    network: 'local-mock',
    contract_address: null,
    tx_hash: `0x${crypto.createHash('sha256').update(`${action}:${JSON.stringify(payload)}`).digest('hex')}`,
    explorer_url: null,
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

function polygonAdapter(config = {}) {
  const rpcUrl = config.polygonRpcUrl || process.env.POLYGON_RPC_URL || POLYGON_AMOY.rpcUrl;
  const contractAddressRaw = config.credentialContractAddress || process.env.CREDENTIAL_CONTRACT_ADDRESS || '';
  const privateKey = config.issuerPrivateKey || process.env.ISSUER_PRIVATE_KEY || '';
  // Polygon Amoy rejects priority fees below 25 gwei (found live 23 Dec 2026:
  // "gas tip cap 1, minimum needed 25000000000"). Default 30 gwei for every
  // write transaction; override with POLYGON_MIN_PRIORITY_FEE_GWEI.
  const priorityFeeGwei = config.polygonMinPriorityFeeGwei || process.env.POLYGON_MIN_PRIORITY_FEE_GWEI || '30';
  const txOverrides = { maxPriorityFeePerGas: parseUnits(String(priorityFeeGwei), 'gwei') };

  // Injectable contract for unit tests (no live network).
  let contract = config.contract || null;
  let contractAddress = contractAddressRaw || null;

  function requireContract() {
    if (contract) return contract;
    const missing = [];
    if (!contractAddressRaw) missing.push('CREDENTIAL_CONTRACT_ADDRESS');
    if (!privateKey) missing.push('ISSUER_PRIVATE_KEY');
    if (missing.length) {
      throw new Error(
        `CHAIN_MODE=polygon-amoy needs ${missing.join(' and ')} in backend/.env. ` +
        'Deploy contracts/GreenTrustCredential.sol to Polygon Amoy first (see docs/POLYGON-AMOY-GUIDE.md), ' +
        'or set CHAIN_MODE=local-mock for the offline demo.',
      );
    }
    if (!isAddress(contractAddressRaw)) {
      throw new Error('CREDENTIAL_CONTRACT_ADDRESS is not a valid Polygon address (expected 0x followed by 40 hex characters)');
    }
    contractAddress = getAddress(contractAddressRaw);
    let wallet;
    try {
      wallet = new Wallet(privateKey, new JsonRpcProvider(rpcUrl, POLYGON_AMOY.chainId));
    } catch {
      throw new Error('ISSUER_PRIVATE_KEY is not a valid wallet private key. Use the testnet issuer wallet key only; never commit it.');
    }
    contract = new Contract(contractAddress, CREDENTIAL_ABI, wallet);
    return contract;
  }

  async function send(action, call) {
    const tx = await call(requireContract());
    const receipt = tx && typeof tx.wait === 'function' ? await tx.wait() : null;
    const txHash = receipt?.hash || tx?.hash || null;
    if (receipt && receipt.status !== undefined && Number(receipt.status) === 0) {
      throw new Error(`Polygon ${action} transaction failed on-chain (${txHash || 'no hash'})`);
    }
    return {
      mode: POLYGON_AMOY.mode,
      network: POLYGON_AMOY.network,
      chain_id: POLYGON_AMOY.chainId,
      contract_address: contractAddress,
      contract_explorer_url: explorerAddressUrl(contractAddress),
      tx_hash: txHash,
      explorer_url: explorerTxUrl(txHash),
      block_number: receipt?.blockNumber ?? null,
      recorded_at: new Date().toISOString(),
    };
  }

  return {
    mode: POLYGON_AMOY.mode,
    async issueCredential(payload) {
      const args = [
        toBytes32(payload.credential_id, 'credential_id'),
        toBytes32(payload.hotel_id_hash, 'hotel_id_hash'),
        toBytes32(payload.credential_hash, 'credential_hash'),
        scoreToUint16(payload.performance_score, 'performance_score'),
        scoreToUint16(payload.trust_score, 'trust_score'),
        scoreToUint16(payload.coverage_percent, 'coverage_percent'),
        toUnixSeconds(payload.issued_at, 'issued_at'),
        toUnixSeconds(payload.expires_at, 'expires_at'),
      ];
      if (args[7] <= args[6]) throw new Error('expires_at must be after issued_at for Polygon credential storage');
      return send('issueCredential', (c) => c.issueCredential(...args, txOverrides));
    },
    async revokeCredential(payload) {
      const reason = String(payload.reason || 'REVOKED_BY_AUDITOR').slice(0, 120);
      return send('revokeCredential', (c) => c.revokeCredential(toBytes32(payload.credential_id, 'credential_id'), reason, txOverrides));
    },
    async supersedeCredential(payload) {
      return send('supersedeCredential', (c) => c.supersedeCredential(
        toBytes32(payload.old_credential_id, 'old_credential_id'),
        toBytes32(payload.new_credential_id, 'new_credential_id'),
        txOverrides,
      ));
    },
    async verifyCredential(credential) {
      const id = toBytes32(credential.credential_id, 'credential_id');
      const result = await requireContract().verifyCredential(id);
      const [exists, active, expired, revoked, superseded] = result;
      const status = !exists ? 'not_found' : revoked ? 'revoked' : superseded ? 'superseded' : expired ? 'expired' : 'active';
      return {
        mode: POLYGON_AMOY.mode,
        network: POLYGON_AMOY.network,
        chain_id: POLYGON_AMOY.chainId,
        contract_address: contractAddress,
        contract_explorer_url: explorerAddressUrl(contractAddress),
        credential_id: credential.credential_id,
        credential_id_bytes32: id,
        credential_hash: credential.credential_hash,
        exists: Boolean(exists),
        active: Boolean(active),
        expired: Boolean(expired),
        revoked: Boolean(revoked),
        superseded: Boolean(superseded),
        status,
      };
    },
  };
}

/**
 * Blockchain adapter: local-mock (default demo) or polygon-amoy (basic
 * storing + life-cycle: issue / verify / expire / revoke / supersede).
 * Only hashes, scores, timestamps and status go on-chain.
 */
export function createChainAdapter(config = {}) {
  const mode = config.chainMode || process.env.CHAIN_MODE || 'local-mock';
  if (mode === 'local-mock') return localMockAdapter(mode);
  if (mode === 'polygon-amoy') return polygonAdapter(config);
  throw new Error(`Unknown CHAIN_MODE=${mode}. Use CHAIN_MODE=local-mock or CHAIN_MODE=polygon-amoy.`);
}
