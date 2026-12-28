'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const nodeCrypto = require('node:crypto');
const { webcrypto } = nodeCrypto;
const E2EE = require('./chat-e2ee');

test('ECDH-P256 identity keys encrypt and decrypt a message for both participants', async () => {
  const alice = await E2EE.generateIdentityKeyPair(webcrypto);
  const bob = await E2EE.generateIdentityKeyPair(webcrypto);
  const alicePublic = await E2EE.exportPublicKeyJwk(alice.publicKey, webcrypto);
  const bobPublic = await E2EE.exportPublicKeyJwk(bob.publicKey, webcrypto);
  const aliceSigningPublic = await E2EE.exportPublicKeyJwk(alice.signingPublicKey, webcrypto);

  const encrypted = await E2EE.encryptMessage({
    chatId: 'CHT-0123456789ABCDEF01234567',
    senderId: '1',
    identity: alice,
    recipients: [{ userId: '2', publicKey: bobPublic }],
    payload: { text: 'секретное сообщение', attachments: [{ name: 'note.txt', bytes: 'YQ==' }] }
  }, webcrypto);

  const aliceCopy = await E2EE.decryptMessage({
    chatId: 'CHT-0123456789ABCDEF01234567', senderId: '1', recipientId: '1',
    encryptedMessage: encrypted, identity: alice, senderSigningPublicKey: aliceSigningPublic
  }, webcrypto);
  const bobCopy = await E2EE.decryptMessage({
    chatId: 'CHT-0123456789ABCDEF01234567', senderId: '1', recipientId: '2',
    encryptedMessage: encrypted, identity: bob, senderSigningPublicKey: aliceSigningPublic
  }, webcrypto);

  assert.deepEqual(aliceCopy, { text: 'секретное сообщение', attachments: [{ name: 'note.txt', bytes: 'YQ==' }] });
  assert.deepEqual(bobCopy, aliceCopy);
  assert.ok(encrypted.ciphertext);
  assert.ok(encrypted.envelopes['1']);
  assert.ok(encrypted.envelopes['2']);
  assert.equal(JSON.stringify(encrypted).includes('секретное сообщение'), false);
  assert.equal(JSON.stringify(encrypted).includes('note.txt'), false);
});

test('ciphertext is bound to the exact chat and tampering is detected', async () => {
  const alice = await E2EE.generateIdentityKeyPair(webcrypto);
  const bob = await E2EE.generateIdentityKeyPair(webcrypto);
  const bobPublic = await E2EE.exportPublicKeyJwk(bob.publicKey, webcrypto);
  const aliceSigningPublic = await E2EE.exportPublicKeyJwk(alice.signingPublicKey, webcrypto);
  const encrypted = await E2EE.encryptMessage({
    chatId: 'chat-one', senderId: 'alice', identity: alice,
    recipients: [{ userId: 'bob', publicKey: bobPublic }], payload: { text: 'original' }
  }, webcrypto);

  await assert.rejects(E2EE.decryptMessage({
    chatId: 'chat-two', senderId: 'alice', recipientId: 'bob', encryptedMessage: encrypted, identity: bob, senderSigningPublicKey: aliceSigningPublic
  }, webcrypto), /ключ сообщения|Подпись сообщения/i);

  const tampered = { ...encrypted, ciphertext: encrypted.ciphertext.slice(0, -2) + 'AA' };
  await assert.rejects(E2EE.decryptMessage({
    chatId: 'chat-one', senderId: 'alice', recipientId: 'bob', encryptedMessage: tampered, identity: bob, senderSigningPublicKey: aliceSigningPublic
  }, webcrypto), /Подпись сообщения/i);
});

test('a recipient without a key envelope cannot decrypt a message', async () => {
  const alice = await E2EE.generateIdentityKeyPair(webcrypto);
  const bob = await E2EE.generateIdentityKeyPair(webcrypto);
  const bobPublic = await E2EE.exportPublicKeyJwk(bob.publicKey, webcrypto);
  const aliceSigningPublic = await E2EE.exportPublicKeyJwk(alice.signingPublicKey, webcrypto);
  const encrypted = await E2EE.encryptMessage({
    chatId: 'chat-one', senderId: 'alice', identity: alice,
    recipients: [{ userId: 'bob', publicKey: bobPublic }], payload: { text: 'secret' }
  }, webcrypto);

  await assert.rejects(E2EE.decryptMessage({
    chatId: 'chat-one', senderId: 'alice', recipientId: 'mallory', encryptedMessage: encrypted, identity: bob, senderSigningPublicKey: aliceSigningPublic
  }, webcrypto), /нет ключа расшифровки/i);
});

test('E2EE recovery package is encrypted, portable and rejects a wrong passphrase', async () => {
  const identity = await E2EE.generateIdentityKeyPair(webcrypto);
  const recovery = await E2EE.createRecoveryPackage(identity, 'correct horse battery staple', webcrypto);
  assert.equal(JSON.stringify(recovery).includes('signingPrivateKey'), false);
  assert.equal(JSON.stringify(recovery).includes('"d"'), false);

  const restored = await E2EE.restoreIdentityKeyPair(recovery, 'correct horse battery staple', webcrypto);
  const originalPublic = await E2EE.exportPublicKeyJwk(identity.publicKey, webcrypto);
  const restoredPublic = await E2EE.exportPublicKeyJwk(restored.publicKey, webcrypto);
  assert.ok(restored.signingPrivateKey && restored.signingPublicKey);
  assert.deepEqual(
    { x: restoredPublic.x, y: restoredPublic.y, crv: restoredPublic.crv },
    { x: originalPublic.x, y: originalPublic.y, crv: originalPublic.crv }
  );
  await assert.rejects(
    E2EE.restoreIdentityKeyPair(recovery, 'wrong passphrase value', webcrypto),
    /Не удалось открыть ключ E2EE/
  );
});

test('E2EE key fingerprints are stable and reject malformed public keys', async () => {
  const identity = await E2EE.generateIdentityKeyPair(webcrypto);
  const publicKey = await E2EE.exportPublicKeyJwk(identity.publicKey, webcrypto);
  assert.equal(await E2EE.fingerprint(publicKey, webcrypto), await E2EE.fingerprint(publicKey, webcrypto));
  await assert.rejects(E2EE.fingerprint({ kty: 'RSA' }, webcrypto), /Некорректный открытый E2EE-ключ/);
});


test('combined E2EE fingerprint binds both encryption and signing public keys', async () => {
  const identity = await E2EE.generateIdentityKeyPair(webcrypto);
  const secondIdentity = await E2EE.generateIdentityKeyPair(webcrypto);
  const bundle = await E2EE.exportIdentityPublicBundle(identity, webcrypto);
  const secondBundle = await E2EE.exportIdentityPublicBundle(secondIdentity, webcrypto);
  const firstFingerprint = await E2EE.fingerprintIdentityBundle(bundle, webcrypto);
  assert.equal(firstFingerprint, await E2EE.fingerprintIdentityBundle(bundle, webcrypto));
  assert.notEqual(firstFingerprint, await E2EE.fingerprintIdentityBundle(secondBundle, webcrypto));
  assert.notEqual(firstFingerprint, await E2EE.fingerprintIdentityBundle({
    encryptionKey: bundle.signingKey,
    signingKey: bundle.encryptionKey
  }, webcrypto));
  await assert.rejects(E2EE.fingerprintIdentityBundle({ encryptionKey: bundle.encryptionKey }, webcrypto), /открытый ключ/i);
});


test('Node server-side ECDSA verification matches Web Crypto E2EE signatures', async () => {
  const alice = await E2EE.generateIdentityKeyPair(webcrypto);
  const bob = await E2EE.generateIdentityKeyPair(webcrypto);
  const bobPublic = await E2EE.exportPublicKeyJwk(bob.publicKey, webcrypto);
  const bundle = await E2EE.exportIdentityPublicBundle(alice, webcrypto);
  const encrypted = await E2EE.encryptMessage({
    chatId: 'server-signature-check',
    senderId: '1',
    identity: alice,
    recipients: [{ userId: '2', publicKey: bobPublic }],
    payload: { text: 'server signature validation' }
  }, webcrypto);
  const signaturePayload = {
    version: encrypted.version,
    algorithm: encrypted.algorithm,
    context: encrypted.context,
    iv: encrypted.iv,
    ciphertext: encrypted.ciphertext,
    envelopes: Object.fromEntries(Object.keys(encrypted.envelopes).sort().map(id => [id, encrypted.envelopes[id]]))
  };
  const publicKey = nodeCrypto.createPublicKey({ key: bundle.signingKey, format: 'jwk' });
  const signature = Buffer.from(encrypted.signature, 'base64url');
  assert.equal(signature.length, 64);
  assert.equal(nodeCrypto.verify(
    'sha256',
    Buffer.from(JSON.stringify(signaturePayload), 'utf8'),
    { key: publicKey, dsaEncoding: 'ieee-p1363' },
    signature
  ), true);
  assert.equal(nodeCrypto.verify(
    'sha256',
    Buffer.from(JSON.stringify({ ...signaturePayload, ciphertext: signaturePayload.ciphertext + 'A' }), 'utf8'),
    { key: publicKey, dsaEncoding: 'ieee-p1363' },
    signature
  ), false);
});
