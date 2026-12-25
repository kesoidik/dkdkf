/* Berserk Market E2EE protocol core v1.
 * Browser Web Crypto only. This module is not wired into chat delivery until
 * key verification, recovery UX, multi-device behavior and migration are reviewed.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BerserkChatE2EE = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = 1;
  const ALGORITHM = 'ECDH-P256-HKDF-SHA256-AES-256-GCM';
  const DEFAULT_PBKDF2_ITERATIONS = 310000;
  const textEncoder = new TextEncoder();
  const textDecoder = new TextDecoder('utf-8', { fatal: true });

  function getCrypto(cryptoImpl) {
    const value = cryptoImpl || (typeof globalThis !== 'undefined' ? globalThis.crypto : null);
    if (!value || !value.subtle || typeof value.getRandomValues !== 'function') {
      throw new Error('Для E2EE нужен защищённый контекст с поддержкой Web Crypto.');
    }
    return value;
  }

  function toBase64Url(value) {
    const bytes = new Uint8Array(value);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  function fromBase64Url(value) {
    const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) throw new Error('Некорректное кодирование E2EE-данных.');
    const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
    const binary = atob(padded);
    return Uint8Array.from(binary, ch => ch.charCodeAt(0));
  }

  function randomBytes(length, cryptoImpl) {
    return getCrypto(cryptoImpl).getRandomValues(new Uint8Array(length));
  }

  function requireId(value, label) {
    const result = String(value ?? '').trim();
    if (!result || result.length > 200 || /[\u0000-\u001f]/.test(result)) {
      throw new Error('Некорректный идентификатор ' + label + ' для E2EE.');
    }
    return result;
  }

  async function generateIdentityKeyPair(cryptoImpl) {
    const crypto = getCrypto(cryptoImpl);
    const encryption = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const signing = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    return {
      privateKey: encryption.privateKey,
      publicKey: encryption.publicKey,
      signingPrivateKey: signing.privateKey,
      signingPublicKey: signing.publicKey
    };
  }

  async function exportPublicKeyJwk(publicKey, cryptoImpl) {
    const crypto = getCrypto(cryptoImpl);
    return crypto.subtle.exportKey('jwk', publicKey);
  }

  async function exportIdentityPublicBundle(identity, cryptoImpl) {
    if (!identity?.publicKey || !identity?.signingPublicKey) throw new Error('Публичные ключи E2EE не найдены.');
    return {
      encryptionKey: await exportPublicKeyJwk(identity.publicKey, cryptoImpl),
      signingKey: await exportPublicKeyJwk(identity.signingPublicKey, cryptoImpl)
    };
  }

  async function createRecoveryPackage(identity, passphrase, cryptoImpl) {
    const crypto = getCrypto(cryptoImpl);
    const password = String(passphrase || '');
    if (password.length < 12 || password.length > 512) {
      throw new Error('Фраза восстановления должна содержать от 12 до 512 символов.');
    }
    if (!identity?.privateKey || !identity?.publicKey || !identity?.signingPrivateKey || !identity?.signingPublicKey) {
      throw new Error('Полный комплект ключей E2EE не найден.');
    }

    const keyBundle = {
      version: VERSION,
      privateKey: await crypto.subtle.exportKey('jwk', identity.privateKey),
      publicKey: await crypto.subtle.exportKey('jwk', identity.publicKey),
      signingPrivateKey: await crypto.subtle.exportKey('jwk', identity.signingPrivateKey),
      signingPublicKey: await crypto.subtle.exportKey('jwk', identity.signingPublicKey)
    };
    const salt = randomBytes(16, crypto);
    const iv = randomBytes(12, crypto);
    const iterations = DEFAULT_PBKDF2_ITERATIONS;
    const material = await crypto.subtle.importKey('raw', textEncoder.encode(password), 'PBKDF2', false, ['deriveKey']);
    const wrappingKey = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt']
    );
    const aad = textEncoder.encode('BERSERK-CHAT-RECOVERY-V1');
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
      wrappingKey,
      textEncoder.encode(JSON.stringify(keyBundle))
    );
    return {
      version: VERSION,
      kdf: 'PBKDF2-SHA256',
      iterations,
      salt: toBase64Url(salt),
      iv: toBase64Url(iv),
      ciphertext: toBase64Url(ciphertext)
    };
  }

  async function restoreIdentityKeyPair(recoveryPackage, passphrase, cryptoImpl) {
    const crypto = getCrypto(cryptoImpl);
    if (!recoveryPackage || recoveryPackage.version !== VERSION || recoveryPackage.kdf !== 'PBKDF2-SHA256') {
      throw new Error('Файл восстановления E2EE имеет неподдерживаемый формат.');
    }
    const iterations = Number(recoveryPackage.iterations);
    if (!Number.isInteger(iterations) || iterations < 200000 || iterations > 2000000) {
      throw new Error('Небезопасные параметры файла восстановления E2EE.');
    }
    const salt = fromBase64Url(recoveryPackage.salt);
    const iv = fromBase64Url(recoveryPackage.iv);
    const ciphertext = fromBase64Url(recoveryPackage.ciphertext);
    if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 32 || ciphertext.length > 16_384) {
      throw new Error('Файл восстановления E2EE повреждён.');
    }
    const material = await crypto.subtle.importKey('raw', textEncoder.encode(String(passphrase || '')), 'PBKDF2', false, ['deriveKey']);
    const wrappingKey = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    let plaintext;
    try {
      plaintext = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: textEncoder.encode('BERSERK-CHAT-RECOVERY-V1'), tagLength: 128 },
        wrappingKey,
        ciphertext
      );
    } catch {
      throw new Error('Не удалось открыть ключ E2EE. Проверьте фразу восстановления.');
    }
    let bundle;
    try { bundle = JSON.parse(textDecoder.decode(plaintext)); }
    catch { throw new Error('Файл восстановления E2EE повреждён.'); }
    if (bundle?.version !== VERSION || !bundle.privateKey?.d || !bundle.publicKey?.x || !bundle.publicKey?.y ||
        !bundle.signingPrivateKey?.d || !bundle.signingPublicKey?.x || !bundle.signingPublicKey?.y) {
      throw new Error('Файл восстановления E2EE не содержит полный комплект ключей.');
    }
    const algorithm = { name: 'ECDH', namedCurve: 'P-256' };
    const privateKey = await crypto.subtle.importKey('jwk', bundle.privateKey, algorithm, true, ['deriveBits']);
    const publicKey = await crypto.subtle.importKey('jwk', bundle.publicKey, algorithm, true, []);
    const signingAlgorithm = { name: 'ECDSA', namedCurve: 'P-256' };
    const signingPrivateKey = await crypto.subtle.importKey('jwk', bundle.signingPrivateKey, signingAlgorithm, true, ['sign']);
    const signingPublicKey = await crypto.subtle.importKey('jwk', bundle.signingPublicKey, signingAlgorithm, true, ['verify']);
    return { privateKey, publicKey, signingPrivateKey, signingPublicKey };
  }

  async function deriveWrappingKey(ephemeralPrivateKey, recipientPublicKey, chatId, senderId, recipientId, context, crypto) {
    const shared = await crypto.subtle.deriveBits(
      { name: 'ECDH', public: recipientPublicKey },
      ephemeralPrivateKey,
      256
    );
    const material = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    const salt = await crypto.subtle.digest('SHA-256', textEncoder.encode('BM-E2EE-SALT-V1|' + chatId + '|' + context));
    const info = textEncoder.encode('BM-E2EE-WRAP-V1|' + chatId + '|' + senderId + '|' + recipientId + '|' + context);
    return crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt, info },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function importRecipientPublicKey(key, crypto) {
    if (key && key.type === 'public') return key;
    if (!key || key.kty !== 'EC' || key.crv !== 'P-256' || !key.x || !key.y) {
      throw new Error('У собеседника отсутствует корректный E2EE-ключ.');
    }
    return crypto.subtle.importKey('jwk', key, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
  }

  async function encryptMessage({ chatId, senderId, payload, identity, recipients }, cryptoImpl) {
    const crypto = getCrypto(cryptoImpl);
    const chat = requireId(chatId, 'чата');
    const sender = requireId(senderId, 'отправителя');
    if (!identity?.privateKey || !identity?.publicKey || !identity?.signingPrivateKey || !identity?.signingPublicKey) {
      throw new Error('Локальный комплект ключей E2EE не найден.');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Сообщение E2EE должно быть объектом.');
    if (!Array.isArray(recipients) || recipients.length > 20) throw new Error('Некорректный список участников E2EE.');

    const participantMap = new Map();
    for (const recipient of recipients) {
      const userId = requireId(recipient?.userId, 'получателя');
      if (participantMap.has(userId)) continue;
      participantMap.set(userId, recipient.publicKey);
    }
    participantMap.set(sender, identity.publicKey);
    const participantIds = [...participantMap.keys()];
    if (participantIds.length < 2) throw new Error('Для E2EE-чата нужен хотя бы один собеседник.');

    const ephemeral = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const ephemeralPublicKey = await crypto.subtle.exportKey('jwk', ephemeral.publicKey);
    const context = toBase64Url(randomBytes(16, crypto));
    const contentKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    const contentKeyBytes = await crypto.subtle.exportKey('raw', contentKey);
    const payloadIv = randomBytes(12, crypto);
    const payloadAad = textEncoder.encode('BM-E2EE-PAYLOAD-V1|' + chat + '|' + sender + '|' + context);
    const payloadBytes = textEncoder.encode(JSON.stringify(payload));
    if (payloadBytes.length > 12 * 1024 * 1024) throw new Error('Сообщение с вложениями слишком велико для E2EE.');
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: payloadIv, additionalData: payloadAad, tagLength: 128 },
      contentKey,
      payloadBytes
    );

    const envelopes = {};
    for (const recipientId of participantIds) {
      const peerPublicKey = await importRecipientPublicKey(participantMap.get(recipientId), crypto);
      const wrappingKey = await deriveWrappingKey(ephemeral.privateKey, peerPublicKey, chat, sender, recipientId, context, crypto);
      const iv = randomBytes(12, crypto);
      const aad = textEncoder.encode('BM-E2EE-KEY-V1|' + chat + '|' + sender + '|' + recipientId + '|' + context);
      const wrappedKey = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
        wrappingKey,
        contentKeyBytes
      );
      envelopes[recipientId] = {
        ephemeralPublicKey,
        iv: toBase64Url(iv),
        wrappedKey: toBase64Url(wrappedKey)
      };
    }

    const orderedEnvelopes = Object.fromEntries(Object.keys(envelopes).sort().map(key => [key, envelopes[key]]));
    const signaturePayload = {
      version: VERSION,
      algorithm: ALGORITHM,
      context,
      iv: toBase64Url(payloadIv),
      ciphertext: toBase64Url(ciphertext),
      envelopes: orderedEnvelopes
    };
    const signature = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      identity.signingPrivateKey,
      textEncoder.encode(JSON.stringify(signaturePayload))
    );
    return { ...signaturePayload, signature: toBase64Url(signature) };
  }

  async function importSigningPublicKey(value, crypto) {
    if (value && value.type === 'public') return value;
    if (!value || value.kty !== 'EC' || value.crv !== 'P-256' || !value.x || !value.y) {
      throw new Error('Нет проверенного открытого ключа подписи отправителя.');
    }
    return crypto.subtle.importKey('jwk', value, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']);
  }

  async function decryptMessage({ chatId, senderId, recipientId, encryptedMessage, identity, senderSigningPublicKey }, cryptoImpl) {
    const crypto = getCrypto(cryptoImpl);
    const chat = requireId(chatId, 'чата');
    const sender = requireId(senderId, 'отправителя');
    const recipient = requireId(recipientId, 'получателя');
    const message = encryptedMessage;
    if (!message || message.version !== VERSION || message.algorithm !== ALGORITHM) {
      throw new Error('Сообщение использует неподдерживаемый формат E2EE.');
    }
    if (!identity?.privateKey) throw new Error('На этом устройстве нет приватного ключа E2EE.');
    const envelope = message.envelopes?.[recipient];
    if (!envelope) throw new Error('Для этого устройства нет ключа расшифровки сообщения.');
    const context = requireId(message.context, 'контекста сообщения');
    const signaturePayload = {
      version: message.version,
      algorithm: message.algorithm,
      context: message.context,
      iv: message.iv,
      ciphertext: message.ciphertext,
      envelopes: Object.fromEntries(Object.keys(message.envelopes || {}).sort().map(key => [key, message.envelopes[key]]))
    };
    const signingPublicKey = await importSigningPublicKey(senderSigningPublicKey, crypto);
    const signatureValid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      signingPublicKey,
      fromBase64Url(message.signature),
      textEncoder.encode(JSON.stringify(signaturePayload))
    );
    if (!signatureValid) throw new Error('Подпись сообщения не подтверждена. Возможна подмена отправителя или данных.');
    const ephemeralPublicKey = await importRecipientPublicKey(envelope.ephemeralPublicKey, crypto);
    const wrappingKey = await deriveWrappingKey(identity.privateKey, ephemeralPublicKey, chat, sender, recipient, context, crypto);
    let rawContentKey;
    try {
      rawContentKey = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: fromBase64Url(envelope.iv),
          additionalData: textEncoder.encode('BM-E2EE-KEY-V1|' + chat + '|' + sender + '|' + recipient + '|' + context),
          tagLength: 128
        },
        wrappingKey,
        fromBase64Url(envelope.wrappedKey)
      );
    } catch {
      throw new Error('Не удалось расшифровать ключ сообщения. Проверьте ключи участников чата.');
    }
    const contentKey = await crypto.subtle.importKey('raw', rawContentKey, { name: 'AES-GCM' }, false, ['decrypt']);
    let plaintext;
    try {
      plaintext = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: fromBase64Url(message.iv),
          additionalData: textEncoder.encode('BM-E2EE-PAYLOAD-V1|' + chat + '|' + sender + '|' + context),
          tagLength: 128
        },
        contentKey,
        fromBase64Url(message.ciphertext)
      );
    } catch {
      throw new Error('Целостность зашифрованного сообщения нарушена.');
    }
    try { return JSON.parse(textDecoder.decode(plaintext)); }
    catch { throw new Error('Расшифрованное сообщение имеет неверный формат.'); }
  }

  async function fingerprint(publicKeyJwk, cryptoImpl) {
    const crypto = getCrypto(cryptoImpl);
    if (!publicKeyJwk || publicKeyJwk.kty !== 'EC' || publicKeyJwk.crv !== 'P-256' || !publicKeyJwk.x || !publicKeyJwk.y) {
      throw new Error('Некорректный открытый E2EE-ключ.');
    }
    const canonical = JSON.stringify({ kty: 'EC', crv: 'P-256', x: publicKeyJwk.x, y: publicKeyJwk.y });
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', textEncoder.encode(canonical)));
    return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('').match(/.{1,4}/g).join(' ');
  }


  async function fingerprintIdentityBundle(bundle, cryptoImpl) {
    const crypto = getCrypto(cryptoImpl);
    const normalize = value => {
      if (!value || value.kty !== 'EC' || value.crv !== 'P-256' || !value.x || !value.y) {
        throw new Error('В комплекте E2EE отсутствует корректный открытый ключ.');
      }
      return { kty: 'EC', crv: 'P-256', x: value.x, y: value.y };
    };
    const canonical = JSON.stringify({
      encryptionKey: normalize(bundle?.encryptionKey),
      signingKey: normalize(bundle?.signingKey)
    });
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', textEncoder.encode(canonical)));
    return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('').match(/.{1,4}/g).join(' ');
  }

  return {
    VERSION,
    ALGORITHM,
    generateIdentityKeyPair,
    exportPublicKeyJwk,
    exportIdentityPublicBundle,
    createRecoveryPackage,
    restoreIdentityKeyPair,
    encryptMessage,
    decryptMessage,
    fingerprint,
    fingerprintIdentityBundle
  };
});
