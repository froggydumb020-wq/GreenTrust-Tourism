import test from 'node:test';
import assert from 'node:assert/strict';
import { createChainAdapter, toBytes32, scoreToUint16, toUnixSeconds, explorerTxUrl } from '../src/phase2/chain.js';

const payload = {
  credential_id: 'cred-test-1',
  hotel_id_hash: 'a'.repeat(64),
  credential_hash: 'b'.repeat(64),
  performance_score: 83.04,
  trust_score: 91.94,
  coverage_percent: 100,
  issued_at: '2026-12-23T00:00:00.000Z',
  expires_at: '2027-06-23T00:00:00.000Z',
};

test('bytes32 conversion: hex hash passes through, app id is hashed', () => {
  assert.equal(toBytes32('A'.repeat(64)), `0x${'a'.repeat(64)}`);
  assert.match(toBytes32('cred-123'), /^0x[0-9a-f]{64}$/);
  assert.equal(toBytes32('cred-123'), toBytes32('cred-123'));
  assert.throws(() => toBytes32(''), /Missing/);
});

test('score and timestamp conversion', () => {
  assert.equal(scoreToUint16(83.04, 'performance_score'), 8304);
  assert.equal(scoreToUint16(100, 'coverage_percent'), 10000);
  assert.throws(() => scoreToUint16(101, 'x'), /between 0 and 100/);
  assert.equal(toUnixSeconds('2026-12-23T00:00:00.000Z', 'issued_at'), Date.parse('2026-12-23T00:00:00.000Z') / 1000);
});

test('local-mock still works offline with no explorer link', async () => {
  const chain = createChainAdapter({ chainMode: 'local-mock' });
  const record = await chain.issueCredential(payload);
  assert.equal(record.mode, 'local-mock');
  assert.equal(record.explorer_url, null);
  const verify = await chain.verifyCredential({ ...payload, status: 'active' });
  assert.equal(verify.active, true);
});

test('polygon-amoy without env gives a clear setup error', async () => {
  const chain = createChainAdapter({ chainMode: 'polygon-amoy', credentialContractAddress: '', issuerPrivateKey: '' });
  await assert.rejects(chain.issueCredential(payload), /CREDENTIAL_CONTRACT_ADDRESS and ISSUER_PRIVATE_KEY/);
});

test('unknown chain mode is rejected clearly', () => {
  assert.throws(() => createChainAdapter({ chainMode: 'mainnet' }), /Unknown CHAIN_MODE/);
});

test('polygon adapter stores, revokes, supersedes, verifies via contract', async () => {
  const calls = [];
  const fakeTx = (hash) => ({ hash, wait: async () => ({ hash, status: 1, blockNumber: 123 }) });
  const contract = {
    async issueCredential(...args) { calls.push(['issue', args]); return fakeTx('0xissue'); },
    async revokeCredential(...args) { calls.push(['revoke', args]); return fakeTx('0xrevoke'); },
    async supersedeCredential(...args) { calls.push(['supersede', args]); return fakeTx('0xsupersede'); },
    async verifyCredential(id) { calls.push(['verify', id]); return [true, true, false, false, false]; },
  };
  const chain = createChainAdapter({
    chainMode: 'polygon-amoy',
    credentialContractAddress: '0x1111111111111111111111111111111111111111',
    contract,
  });

  const issued = await chain.issueCredential(payload);
  assert.equal(issued.network, 'Polygon Amoy');
  assert.equal(issued.explorer_url, 'https://amoy.polygonscan.com/tx/0xissue');
  const issueArgs = calls[0][1];
  assert.equal(issueArgs[1], `0x${'a'.repeat(64)}`);
  assert.deepEqual(issueArgs.slice(3, 6), [8304, 9194, 10000]);
  // Amoy minimum priority fee is 25 gwei; default override must be 30 gwei.
  assert.deepEqual(issueArgs[8], { maxPriorityFeePerGas: 30000000000n });

  const revoked = await chain.revokeCredential({ credential_id: payload.credential_id, reason: 'Evidence expired' });
  assert.equal(revoked.tx_hash, '0xrevoke');
  assert.deepEqual(calls[1][1][2], { maxPriorityFeePerGas: 30000000000n });

  const superseded = await chain.supersedeCredential({ old_credential_id: 'cred-old', new_credential_id: 'cred-new' });
  assert.equal(superseded.tx_hash, '0xsupersede');
  assert.deepEqual(calls[2][1][2], { maxPriorityFeePerGas: 30000000000n });

  const verified = await chain.verifyCredential(payload);
  assert.equal(verified.status, 'active');
  assert.equal(verified.active, true);
  assert.equal(explorerTxUrl('0xabc'), 'https://amoy.polygonscan.com/tx/0xabc');
});
