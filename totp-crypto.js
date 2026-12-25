'use strict';

const crypto = require('node:crypto');

const KEY_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

function validateKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
    throw new Error('TOTP encryption key must be exactly 32 bytes.');
  }
}

function decodeBase64Url(value, label) {
  const input = String(value || '');
  if (!/^[A-Za-z0-9_-]+$/.test(input)) {
    throw new Error('Invalid encrypted TOTP ' + label);
  }
  const decoded = Buffer.from(input, 'base64url');
  if (!decoded.length || decoded.toString('base64url') !== input) {
    throw new Error('Invalid encrypted TOTP ' + label);
  }
  return decoded;
}

function encryptTotpSecret(secret, key) {
  validateKey(key);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES });
  const encrypted = Buffer.concat([cipher.update(String(secret), 'utf8'), cipher.final()]);
  return [
    'v1',
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    encrypted.toString('base64url')
  ].join(':');
}

function decryptTotpSecret(payload, key) {
  validateKey(key);
  const parts = String(payload || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Invalid encrypted TOTP secret');
  }

  const iv = decodeBase64Url(parts[1], 'IV');
  const authTag = decodeBase64Url(parts[2], 'authentication tag');
  const ciphertext = decodeBase64Url(parts[3], 'ciphertext');
  if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES) {
    throw new Error('Invalid encrypted TOTP secret parameters');
  }

  // GCM requires the full 128-bit tag; never accept shorter authentication tags.
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES });
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

module.exports = { encryptTotpSecret, decryptTotpSecret };
