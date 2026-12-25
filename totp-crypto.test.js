'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');
const { encryptTotpSecret, decryptTotpSecret } = require('./totp-crypto');

const key = Buffer.alloc(32, 0x5a);

test('TOTP AES-256-GCM envelope keeps its v1 format and round-trips the secret', () => {
  const payload = encryptTotpSecret('JBSWY3DPEHPK3PXP', key);
  const parts = payload.split(':');
  assert.equal(parts.length, 4);
  assert.equal(parts[0], 'v1');
  assert.equal(Buffer.from(parts[1], 'base64url').length, 12);
  assert.equal(Buffer.from(parts[2], 'base64url').length, 16);
  assert.equal(decryptTotpSecret(payload, key), 'JBSWY3DPEHPK3PXP');
});

test('TOTP decryption rejects a truncated authentication tag before decrypting', () => {
  const payload = encryptTotpSecret('JBSWY3DPEHPK3PXP', key);
  const parts = payload.split(':');
  parts[2] = Buffer.from(parts[2], 'base64url').subarray(0, 12).toString('base64url');
  assert.throws(() => decryptTotpSecret(parts.join(':'), key), /parameters/);
});

test('TOTP decryption rejects a changed tag and a wrong key', () => {
  const payload = encryptTotpSecret('JBSWY3DPEHPK3PXP', key);
  const parts = payload.split(':');
  const tag = Buffer.from(parts[2], 'base64url');
  tag[0] ^= 0x80;
  parts[2] = tag.toString('base64url');
  assert.throws(() => decryptTotpSecret(parts.join(':'), key), /authenticate|auth/i);
  assert.throws(() => decryptTotpSecret(payload, crypto.randomBytes(32)), /authenticate|auth/i);
});

test('TOTP decryption rejects malformed envelopes and invalid key sizes', () => {
  assert.throws(() => decryptTotpSecret('v1:bad:bad:bad', key), /Invalid encrypted TOTP/);
  assert.throws(() => encryptTotpSecret('secret', Buffer.alloc(31)), /32 bytes/);
  assert.throws(() => decryptTotpSecret('v1:a:b:c', Buffer.alloc(33)), /32 bytes/);
});
