const assert = require('node:assert/strict');
const hre = require('hardhat');

const id = (n) => hre.ethers.keccak256(hre.ethers.toUtf8Bytes(n));

describe('GreenTrustCredential (basic storing + life cycle)', function () {
  let contract, owner, other;
  const now = Math.floor(Date.now() / 1000);
  const expiry = now + 182 * 86400;

  beforeEach(async function () {
    [owner, other] = await hre.ethers.getSigners();
    contract = await (await hre.ethers.getContractFactory('GreenTrustCredential')).deploy();
    await contract.waitForDeployment();
  });

  async function issue(cred = 'cred-1', exp = expiry) {
    return contract.issueCredential(id(cred), id('hotel-1'), id('hash-1'), 8304, 9194, 10000, now, exp);
  }

  it('stores a credential and verifies it active', async function () {
    await issue();
    const [exists, active, expired, revoked, superseded] = await contract.verifyCredential(id('cred-1'));
    assert.deepEqual([exists, active, expired, revoked, superseded], [true, true, false, false, false]);
    const stored = await contract.getCredential(id('cred-1'));
    assert.equal(Number(stored.performanceScore), 8304);
    assert.equal(Number(stored.trustScore), 9194);
    assert.equal(stored.verifier, owner.address);
  });

  it('rejects duplicate issue of the same credential id', async function () {
    await issue();
    await assert.rejects(issue(), /already issued/);
  });

  it('only issuer can issue and revoke', async function () {
    await assert.rejects(contract.connect(other).issueCredential(id('x'), id('h'), id('c'), 1, 1, 1, now, expiry), /only issuer/);
    await issue();
    await assert.rejects(contract.connect(other).revokeCredential(id('cred-1'), 'X'), /only issuer/);
  });

  it('revokes: verify then shows revoked and not active', async function () {
    await issue();
    await contract.revokeCredential(id('cred-1'), 'EVIDENCE_EXPIRED');
    const [, active, , revoked] = await contract.verifyCredential(id('cred-1'));
    assert.equal(active, false);
    assert.equal(revoked, true);
  });

  it('supersedes old credential with a new active one', async function () {
    await issue('cred-old');
    await issue('cred-new');
    await contract.supersedeCredential(id('cred-old'), id('cred-new'));
    const [, active, , , superseded] = await contract.verifyCredential(id('cred-old'));
    assert.equal(active, false);
    assert.equal(superseded, true);
    assert.equal((await contract.getCredential(id('cred-old'))).supersededBy, id('cred-new'));
  });

  it('expired credential verifies as expired, not active', async function () {
    const past = now - 1000;
    await contract.issueCredential(id('cred-exp'), id('hotel-1'), id('hash-1'), 8000, 9000, 10000, past - 1000, past);
    const [exists, active, expired] = await contract.verifyCredential(id('cred-exp'));
    assert.deepEqual([exists, active, expired], [true, false, true]);
  });
});
