'use strict';
const fs = require('node:fs');
const path = require('node:path');

const serverPath = path.resolve(process.cwd(), 'server.js');
const appPath = path.resolve(process.cwd(), 'app.js');
if (!fs.existsSync(serverPath) || !fs.existsSync(appPath)) {
  console.error('ERROR: Run this script from the Berserk Market project folder containing server.js and app.js.');
  process.exit(1);
}
let server = fs.readFileSync(serverPath, 'utf8');
let app = fs.readFileSync(appPath, 'utf8');
if (server.includes('BERSERK_DEVICE_KEY_BINDING_V1') || app.includes('BERSERK_DEVICE_KEY_BINDING_V1')) {
  console.error('ERROR: Device-key binding patch marker already exists. No files were changed.');
  process.exit(1);
}

function replaceOnce(source, marker, replacement, label) {
  const at = source.indexOf(marker);
  if (at < 0) throw new Error('Could not find patch anchor: ' + label);
  if (source.indexOf(marker, at + marker.length) >= 0) throw new Error('Patch anchor is not unique: ' + label);
  return source.slice(0, at) + replacement + source.slice(at + marker.length);
}
function replaceAllCount(source, marker, replacement, expectedCount, label) {
  const count = source.split(marker).length - 1;
  if (count !== expectedCount) throw new Error(label + ': expected ' + expectedCount + ' occurrence(s), found ' + count);
  return source.split(marker).join(replacement);
}

try {
  // New sessions will store the public key that belongs to the originating browser.
  server = replaceOnce(server,
    "  ['revoked_at', 'INTEGER']\n];",
    "  ['revoked_at', 'INTEGER'],\n  ['device_public_key', 'TEXT'],\n  ['device_key_created_at', 'INTEGER']\n];",
    'sessions migration columns');

  const nonceBlock = [
    "db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)');",
    '',
    '// BERSERK_DEVICE_KEY_BINDING_V1: nonce store prevents replay of signed requests.',
    "db.exec('CREATE TABLE IF NOT EXISTS device_proof_nonces (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, nonce TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY(session_id, nonce)); CREATE INDEX IF NOT EXISTS idx_device_proof_nonces_expiry ON device_proof_nonces(expires_at);');"
  ].join('\n');
  server = replaceOnce(server,
    "db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)');",
    nonceBlock,
    'device nonce table');

  const migrationBlock = [
    '// BERSERK_DEVICE_KEY_BINDING_V1: invalidate old cookie-only sessions exactly once.',
    "// A fresh root session is assigned after the account's next successful login.",
    "db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');",
    "const deviceBindingMigration = db.prepare('SELECT value FROM settings WHERE key=?').get('browserDeviceBindingVersion');",
    "if (deviceBindingMigration?.value !== '1') {",
    '  const migrationNow = Date.now();',
    "  db.exec('BEGIN IMMEDIATE');",
    '  try {',
    "    db.prepare('UPDATE sessions SET revoked_at=? WHERE revoked_at IS NULL').run(migrationNow);",
    "    db.prepare('UPDATE users SET root_session_id=NULL').run();",
    "    db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('browserDeviceBindingVersion', '1');",
    "    db.exec('COMMIT');",
    '  } catch (error) {',
    "    try { db.exec('ROLLBACK'); } catch {}",
    '    throw error;',
    '  }',
    '}',
    ''
  ].join('\n');
  const totpTableAnchor = "db.exec(`\n  CREATE TABLE IF NOT EXISTS totp_recovery_codes (";
  server = replaceOnce(server, totpTableAnchor, migrationBlock + totpTableAnchor, 'one-time session migration');

  server = replaceOnce(server,
    "    isRootSession: Boolean(user.root_session_id && user.session_id && user.root_session_id === user.session_id)\n  } : null;",
    "    isRootSession: Boolean(user.root_session_id && user.session_id && user.root_session_id === user.session_id),\n    sessionId: user.session_id || null\n  } : null;",
    'publicUser session id');

  server = replaceOnce(server,
    'SELECT u.id, u.email, u.role, u.root_session_id, s.id AS session_id, s.created_at AS session_created_at FROM sessions s',
    'SELECT u.id, u.email, u.role, u.root_session_id, s.id AS session_id, s.created_at AS session_created_at, s.device_public_key FROM sessions s',
    'getUser device public key');

  server = replaceOnce(server,
    "function hashToken(token) {\n  return crypto.createHash('sha256').update(String(token)).digest('hex');\n}",
    [
      'function hashToken(token) {',
      "  return crypto.createHash('sha256').update(String(token)).digest('hex');",
      '}',
      '',
      '// BERSERK_DEVICE_KEY_BINDING_V1: validate browser-generated ECDSA P-256 public keys.',
      'function validateBrowserDevicePublicKey(value) {',
      "  const encoded = String(value || '');",
      "  if (!/^[A-Za-z0-9_-]{80,512}$/.test(encoded)) throw Object.assign(new Error('Некорректный ключ привязки браузера.'), { status: 400 });",
      '  let keyObject;',
      '  try { keyObject = crypto.createPublicKey({ key: Buffer.from(encoded, \'base64url\'), format: \'der\', type: \'spki\' }); }',
      "  catch { throw Object.assign(new Error('Не удалось проверить ключ браузера.'), { status: 400 }); }",
      '  const curve = keyObject.asymmetricKeyDetails?.namedCurve;',
      "  if (keyObject.asymmetricKeyType !== 'ec' || !['prime256v1', 'secp256r1'].includes(curve)) throw Object.assign(new Error('Нужен ключ ECDSA P-256.'), { status: 400 });",
      '  return encoded;',
      '}'
    ].join('\n'),
    'device public key validator');

  const deviceMiddleware = [
    '  const user = getUser(req);',
    '',
    '  // BERSERK_DEVICE_KEY_BINDING_V1: cookies alone are not sufficient to authenticate a browser.',
    "  const deviceBindingBootstrapPaths = new Set(['/api/auth/login', '/api/auth/login/2fa', '/api/auth/register']);",
    '  if (user && !deviceBindingBootstrapPaths.has(pathname)) {',
    "    if (!user.device_public_key) return sendJson(res, 401, { error: 'Сессия не привязана к ключу исходного браузера. Выполните вход заново.' });",
    '    let deviceProof = null;',
    "    try { deviceProof = JSON.parse(String(req.headers['x-bm-device-proof'] || '')); } catch {}",
    '    const proofTimestamp = Number(deviceProof?.timestamp);',
    "    const proofNonce = String(deviceProof?.nonce || '');",
    "    const proofSignature = String(deviceProof?.signature || '');",
    '    if (deviceProof?.sessionId !== user.session_id || !Number.isSafeInteger(proofTimestamp) || Math.abs(Date.now() - proofTimestamp) > 90_000 || !/^[A-Za-z0-9_-]{20,64}$/.test(proofNonce) || !/^[A-Za-z0-9_-]{80,100}$/.test(proofSignature)) {',
    "      return sendJson(res, 401, { error: 'Этот браузер не подтвердил владение ключом сессии.' });",
    '    }',
    '    try {',
    "      const publicKey = crypto.createPublicKey({ key: Buffer.from(user.device_public_key, 'base64url'), format: 'der', type: 'spki' });",
    "      const signedData = Buffer.from([method, String(req.url || '/'), proofTimestamp, proofNonce].join(String.fromCharCode(10)), 'utf8');",
    "      const signatureBytes = Buffer.from(proofSignature, 'base64url');",
    "      const signatureValid = crypto.verify('sha256', signedData, { key: publicKey, dsaEncoding: 'ieee-p1363' }, signatureBytes);",
    "      if (!signatureValid) return sendJson(res, 401, { error: 'Подпись браузера недействительна. Выполните вход заново.' });",
    '      const now = Date.now();',
    "      db.prepare('DELETE FROM device_proof_nonces WHERE expires_at<=?').run(now);",
    "      db.prepare('INSERT INTO device_proof_nonces(session_id,nonce,expires_at) VALUES(?,?,?)').run(user.session_id, proofNonce, now + 120_000);",
    '    } catch (error) {',
    "      if (String(error.message || '').includes('UNIQUE') || String(error.code || '').includes('CONSTRAINT')) return sendJson(res, 401, { error: 'Этот запрос уже использован. Повторите действие.' });",
    "      return sendJson(res, 401, { error: 'Не удалось проверить ключ браузера. Выполните вход заново.' });",
    '    }',
    '  }',
    '',
    '  // BERSERK_BROWSER_CLIENTS_V1:'
  ].join('\n');
  server = replaceOnce(server,
    '  const user = getUser(req);\n\n  // BERSERK_BROWSER_CLIENTS_V1:',
    deviceMiddleware,
    'device proof middleware');

  const oldInsert = 'INSERT INTO sessions(id,token_hash,user_id,expires_at,created_at,device_name,user_agent,ip_address,last_seen_at) VALUES(?,?,?,?,?,?,?,?,?)';
  const newInsert = 'INSERT INTO sessions(id,token_hash,user_id,expires_at,created_at,device_name,user_agent,ip_address,last_seen_at,device_public_key,device_key_created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)';
  server = replaceAllCount(server, oldInsert, newInsert, 3, 'session INSERT statements');

  server = replaceOnce(server,
    "  if (pathname === '/api/auth/register' && method === 'POST') {\n    checkRateLimit(req, 'register', 6);\n    const body = await readBody(req, 16_000);",
    "  if (pathname === '/api/auth/register' && method === 'POST') {\n    checkRateLimit(req, 'register', 6);\n    const body = await readBody(req, 16_000);\n    const devicePublicKey = validateBrowserDevicePublicKey(body.devicePublicKey);",
    'registration public key input');
  server = replaceOnce(server,
    "  if (pathname === '/api/auth/login' && method === 'POST') {\n    checkRateLimit(req, 'login', 12);\n    const body = await readBody(req, 16_000);",
    "  if (pathname === '/api/auth/login' && method === 'POST') {\n    checkRateLimit(req, 'login', 12);\n    const body = await readBody(req, 16_000);\n    const devicePublicKey = validateBrowserDevicePublicKey(body.devicePublicKey);",
    'login public key input');
  server = replaceOnce(server,
    "  if (pathname === '/api/auth/login/2fa' && method === 'POST') {\n    checkRateLimit(req, 'login-2fa', 12);\n    const body = await readBody(req, 8_000);",
    "  if (pathname === '/api/auth/login/2fa' && method === 'POST') {\n    checkRateLimit(req, 'login-2fa', 12);\n    const body = await readBody(req, 8_000);\n    const devicePublicKey = validateBrowserDevicePublicKey(body.devicePublicKey);",
    '2FA public key input');

  server = replaceOnce(server,
    '.run(details.id, tokenHash, Number(result.lastInsertRowid), expiresAt, Date.now(), details.deviceName, details.userAgent, details.ipAddress, Date.now());',
    '.run(details.id, tokenHash, Number(result.lastInsertRowid), expiresAt, Date.now(), details.deviceName, details.userAgent, details.ipAddress, Date.now(), devicePublicKey, Date.now());',
    'registration session insert values');
  server = replaceOnce(server,
    '.run(details.id, tokenHash, row.id, expiresAt, Date.now(), details.deviceName, details.userAgent, details.ipAddress, Date.now());',
    '.run(details.id, tokenHash, row.id, expiresAt, Date.now(), details.deviceName, details.userAgent, details.ipAddress, Date.now(), devicePublicKey, Date.now());',
    'login session insert values');
  server = replaceOnce(server,
    '.run(details.id, hashToken(token), account.id, expiresAt, Date.now(), details.deviceName, details.userAgent, details.ipAddress, Date.now());',
    '.run(details.id, hashToken(token), account.id, expiresAt, Date.now(), details.deviceName, details.userAgent, details.ipAddress, Date.now(), devicePublicKey, Date.now());',
    '2FA session insert values');

  const browserKeyHelpers = [
    '// BERSERK_DEVICE_KEY_BINDING_V1: private keys are stored in this browser\'s IndexedDB.',
    "const BM_DEVICE_KEY_DB_NAME = 'berserk-market-device-keys-v1';",
    "const BM_DEVICE_KEY_STORE = 'sessionKeys';",
    "const BM_DEVICE_SESSION_STORAGE_KEY = 'bm_device_session_id';",
    '',
    'function bmBytesToBase64Url(value) {',
    '  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);',
    "  let binary = '';",
    '  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);',
    "  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '');",
    '}',
    '',
    'function bmOpenDeviceKeyDatabase() {',
    '  return new Promise((resolve, reject) => {',
    "    if (!window.indexedDB) return reject(new Error('Этот браузер не поддерживает IndexedDB.'));",
    '    const request = indexedDB.open(BM_DEVICE_KEY_DB_NAME, 1);',
    '    request.onupgradeneeded = () => {',
    '      const database = request.result;',
    '      if (!database.objectStoreNames.contains(BM_DEVICE_KEY_STORE)) database.createObjectStore(BM_DEVICE_KEY_STORE, { keyPath: \'sessionId\' });',
    '    };',
    '    request.onsuccess = () => resolve(request.result);',
    "    request.onerror = () => reject(request.error || new Error('Не удалось открыть хранилище ключа устройства.'));",
    "    request.onblocked = () => reject(new Error('Хранилище ключей занято другой вкладкой. Закройте лишние вкладки и повторите вход.'));",
    '  });',
    '}',
    '',
    'async function bmReadDeviceKeyRecord(sessionId) {',
    '  const database = await bmOpenDeviceKeyDatabase();',
    '  return new Promise((resolve, reject) => {',
    "    const transaction = database.transaction(BM_DEVICE_KEY_STORE, 'readonly');",
    '    const request = transaction.objectStore(BM_DEVICE_KEY_STORE).get(String(sessionId));',
    '    request.onsuccess = () => resolve(request.result || null);',
    "    request.onerror = () => reject(request.error || new Error('Не удалось прочитать ключ устройства.'));",
    '    transaction.oncomplete = () => database.close();',
    "    transaction.onerror = () => { database.close(); reject(transaction.error || new Error('Ошибка чтения ключа устройства.')); };",
    '  });',
    '}',
    '',
    'async function bmWriteDeviceKeyRecord(record) {',
    '  const database = await bmOpenDeviceKeyDatabase();',
    '  return new Promise((resolve, reject) => {',
    "    const transaction = database.transaction(BM_DEVICE_KEY_STORE, 'readwrite');",
    '    transaction.objectStore(BM_DEVICE_KEY_STORE).put(record);',
    '    transaction.oncomplete = () => { database.close(); resolve(); };',
    "    transaction.onerror = () => { database.close(); reject(transaction.error || new Error('Не удалось сохранить ключ устройства.')); };",
    '    transaction.onabort = () => { database.close(); reject(transaction.error || new Error(\'Сохранение ключа устройства отменено.\')); };',
    '  });',
    '}',
    '',
    'async function bmDeleteDeviceKeyRecord(sessionId) {',
    '  if (!sessionId || !window.indexedDB) return;',
    '  const database = await bmOpenDeviceKeyDatabase();',
    '  return new Promise((resolve, reject) => {',
    "    const transaction = database.transaction(BM_DEVICE_KEY_STORE, 'readwrite');",
    '    transaction.objectStore(BM_DEVICE_KEY_STORE).delete(String(sessionId));',
    '    transaction.oncomplete = () => { database.close(); resolve(); };',
    "    transaction.onerror = () => { database.close(); reject(transaction.error || new Error('Не удалось удалить ключ устройства.')); };",
    '    transaction.onabort = () => { database.close(); reject(transaction.error || new Error(\'Удаление ключа устройства отменено.\')); };',
    '  });',
    '}',
    '',
    'async function bmCreateLoginDeviceKey() {',
    "  if (!window.isSecureContext || !window.crypto?.subtle) throw new Error('Для защиты устройства нужен HTTPS или localhost и поддержка Web Crypto API.');",
    "  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);",
    "  const exportedPublicKey = await crypto.subtle.exportKey('spki', pair.publicKey);",
    '  return { privateKey: pair.privateKey, publicKey: bmBytesToBase64Url(exportedPublicKey) };',
    '}',
    '',
    'async function bmSaveDeviceKeyForSession(sessionId, keyPair) {',
    "  if (!sessionId || !keyPair?.privateKey || !keyPair?.publicKey) throw new Error('Сервер не передал идентификатор сессии для привязки браузера.');",
    '  await bmWriteDeviceKeyRecord({ sessionId: String(sessionId), privateKey: keyPair.privateKey, publicKey: keyPair.publicKey });',
    '  localStorage.setItem(BM_DEVICE_SESSION_STORAGE_KEY, String(sessionId));',
    '}',
    '',
    'async function bmCreateDeviceRequestProof(path, method) {',
    '  const sessionId = localStorage.getItem(BM_DEVICE_SESSION_STORAGE_KEY);',
    '  if (!sessionId) return null;',
    '  const record = await bmReadDeviceKeyRecord(sessionId);',
    '  if (!record?.privateKey) return null;',
    '  const requestUrl = new URL(path, window.location.origin);',
    '  const requestTarget = requestUrl.pathname + requestUrl.search;',
    '  const timestamp = Date.now();',
    '  const nonce = bmBytesToBase64Url(crypto.getRandomValues(new Uint8Array(18)));',
    '  const canonical = [method, requestTarget, timestamp, nonce].join(String.fromCharCode(10));',
    "  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, record.privateKey, new TextEncoder().encode(canonical));",
    '  return { sessionId, timestamp, nonce, signature: bmBytesToBase64Url(signature) };',
    '}',
    ''
  ].join('\n');
  app = replaceOnce(app, 'async function apiRequest(path, options = {}) {', browserKeyHelpers + '\nasync function apiRequest(path, options = {}) {', 'browser key helper functions');

  app = replaceOnce(app,
    "  const requestPath = String(path).split('?')[0];\n  const passkeyExemptPaths = ['/api/auth/logout',",
    "  const requestPath = String(path).split('?')[0];\n  const deviceProofExemptPaths = ['/api/auth/login', '/api/auth/login/2fa', '/api/auth/register'];\n  if (!deviceProofExemptPaths.includes(requestPath)) {\n    const deviceProof = await bmCreateDeviceRequestProof(path, requestMethod);\n    if (deviceProof) headers['X-BM-Device-Proof'] = JSON.stringify(deviceProof);\n  }\n  const passkeyExemptPaths = ['/api/auth/logout',",
    'sign API requests');

  app = replaceOnce(app,
    '  return data;\n}\n\n\nfunction base64UrlToBytes(value) {',
    "  if (requestPath === '/api/auth/logout') {\n    const oldSessionId = localStorage.getItem(BM_DEVICE_SESSION_STORAGE_KEY);\n    try { await bmDeleteDeviceKeyRecord(oldSessionId); } catch (error) { console.warn('Не удалось удалить локальный ключ устройства:', error); }\n    localStorage.removeItem(BM_DEVICE_SESSION_STORAGE_KEY);\n  }\n  return data;\n}\n\n\nfunction base64UrlToBytes(value) {",
    'clear local device key after logout');

  app = replaceOnce(app,
    "      const wasRegister = authRegisterMode;\n      const endpoint = authRegisterMode ? '/api/auth/register' : '/api/auth/login';\n      let result = await apiRequest(endpoint, { method: 'POST', body: JSON.stringify({ email, password }) });",
    "      const wasRegister = authRegisterMode;\n      const deviceKeyPair = await bmCreateLoginDeviceKey();\n      const endpoint = authRegisterMode ? '/api/auth/register' : '/api/auth/login';\n      let result = await apiRequest(endpoint, { method: 'POST', body: JSON.stringify({ email, password, devicePublicKey: deviceKeyPair.publicKey }) });",
    'create device key before login');

  app = replaceOnce(app,
    '          body: JSON.stringify({ challengeToken: result.challengeToken, code: code.trim() })',
    '          body: JSON.stringify({ challengeToken: result.challengeToken, code: code.trim(), devicePublicKey: deviceKeyPair.publicKey })',
    'send device key with 2FA');

  app = replaceOnce(app,
    '      currentUser = result.user;\n      isAdmin = !!currentUser.isAdmin;',
    '      await bmSaveDeviceKeyForSession(result.user.sessionId, deviceKeyPair);\n      currentUser = result.user;\n      isAdmin = !!currentUser.isAdmin;',
    'persist device key after authentication');

  if (!server.includes('BERSERK_DEVICE_KEY_BINDING_V1') || !app.includes('BERSERK_DEVICE_KEY_BINDING_V1')) throw new Error('Patch marker validation failed.');
  if ((server.match(/device_public_key/g) || []).length < 5) throw new Error('Server patch did not add all expected device-key references.');

  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  fs.copyFileSync(serverPath, path.resolve(process.cwd(), `server.js.before-device-key-binding-${stamp}`));
  fs.copyFileSync(appPath, path.resolve(process.cwd(), `app.js.before-device-key-binding-${stamp}`));
  fs.writeFileSync(serverPath, server, 'utf8');
  fs.writeFileSync(appPath, app, 'utf8');
  console.log('SUCCESS: browser device-key binding patch installed.');
  console.log('Backups created:');
  console.log(`  server.js.before-device-key-binding-${stamp}`);
  console.log(`  app.js.before-device-key-binding-${stamp}`);
  console.log('Existing active sessions will be revoked once during the next server startup.');
  console.log('Next: run "node --check server.js" and "node --check app.js", then restart the server.');
} catch (error) {
  console.error('ERROR: Patch was not installed. No original files were written.');
  console.error(error.message || error);
  process.exit(1);
}
