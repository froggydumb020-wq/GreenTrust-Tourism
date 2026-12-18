import test from 'node:test';
import assert from 'node:assert/strict';

process.env.AUDITOR_EMAILS = 'hotel@example.com,legacy-auditor@example.com';
const { accountType, isAuditor, isHotelAccount, sanitizeHotel } = await import('../src/auth.js');

test('hotel account cannot become auditor through AUDITOR_EMAILS', () => {
  const hotel = {
    _id: 'hotel-1',
    hotel_name: 'Azure Mornings',
    email: 'hotel@example.com',
    account_type: 'hotel',
    role: 'hotel',
  };
  assert.equal(accountType(hotel), 'hotel');
  assert.equal(isHotelAccount(hotel), true);
  assert.equal(isAuditor(hotel), false);
  assert.equal(sanitizeHotel(hotel).is_auditor, false);
});

test('separate auditor account can review and issue credentials', () => {
  const auditor = {
    _id: 'auditor-1',
    hotel_name: 'GreenTrust Auditor Office',
    email: 'auditor@example.com',
    account_type: 'auditor',
    role: 'auditor',
  };
  assert.equal(accountType(auditor), 'auditor');
  assert.equal(isHotelAccount(auditor), false);
  assert.equal(isAuditor(auditor), true);
  assert.equal(sanitizeHotel(auditor).is_auditor, true);
});

test('legacy auditor account still works through allowlist', () => {
  const auditor = {
    _id: 'auditor-2',
    hotel_name: 'Legacy Auditor',
    email: 'legacy-auditor@example.com',
    account_type: 'auditor',
    role: 'hotel',
  };
  assert.equal(isAuditor(auditor), true);
});
