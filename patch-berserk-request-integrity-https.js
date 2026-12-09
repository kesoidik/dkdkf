'use strict';

// Berserk Market hardening patch, stage 2:
// - Bind the request body and Content-Type to the browser device-key signature.
// - Buffer authenticated API bodies once so signature verification and normal parsers
//   consume exactly the same bytes.
// - Enforce HTTPS in production, trusting X-Forwarded-Proto only from TRUSTED_PROXY_IPS.
// - Add HSTS and a strict CSP Report-Only policy as a compatibility/audit phase.
// - Report potentially dangerous DOM sinks for a source-level XSS review.
//
// This patch does NOT claim to remove every XSS sink. A final enforced CSP and
// context-aware DOM fixes require reviewing the current index.html/app.js.

const fs = require('node:fs');
const path = require('node:path');

const serverPath = path.resolve(process.cwd(), 'server.js');
const appPath = path.resolve(process.cwd(), 'app.js');
const htmlPath = path.resolve(process.cwd(), 'index.html');

if (!fs.existsSync(serverPath) || !fs.existsSync(appPath)) {
  console.error('ERROR: Run this script from the Berserk Market project folder containing server.js and app.js.');
  process.exit(1);
}

let server = fs.readFileSync(serverPath, 'utf8');
let app = fs.readFileSync(appPath, 'utf8');
const html = fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, 'utf8') : '';

if (!server.includes('BERSERK_DEVICE_KEY_BINDING_V1') || !app.includes('BERSERK_DEVICE_KEY_BINDING_V1')) {
  console.error('ERROR: The previous browser device-key binding patch was not found in server.js and app.js.');
  console.error('No files were changed.');
  process.exit(1);
}
if (server.includes('BERSERK_REQUEST_INTEGRITY_HTTPS_XSS_V1') || app.includes('BERSERK_REQUEST_INTEGRITY_HTTPS_XSS_V1')) {
  console.error('ERROR: This hardening patch is already installed. No files were changed.');
  process.exit(1);
}

function replaceOnce(source, marker, replacement, label) {
  const at = source.indexOf(marker);
  if (at < 0) throw new Error('Could not find patch anchor: ' + label);
  if (source.indexOf(marker, at + marker.length) >= 0) throw new Error('Patch anchor is not unique: ' + label);
  return source.slice(0, at) + replacement + source.slice(at + marker.length);
}

try {
  // Shared server helpers. X-Forwarded-Proto is accepted only from an explicitly trusted proxy.
  const transportHelpers = [
    '// BERSERK_REQUEST_INTEGRITY_HTTPS_XSS_V1: request transport and raw-body helpers.',
    'function bmNormalizeProxyIp(value) {',
    "  const ip = String(value || '').trim().toLowerCase();",
    "  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;",
    '}',
    'function bmIsTrustedProxy(req) {',
    "  const remoteIp = bmNormalizeProxyIp(req.socket?.remoteAddress || '');",
    "  const trusted = String(process.env.TRUSTED_PROXY_IPS || '').split(',').map(bmNormalizeProxyIp).filter(Boolean);",
    '  return Boolean(remoteIp && trusted.includes(remoteIp));',
    '}',
    'function bmIsLocalLoopbackRequest(req) {',
    "  const remoteIp = bmNormalizeProxyIp(req.socket?.remoteAddress || '');",
    "  let hostName = '';",
    "  try { hostName = new URL('http://' + String(req.headers.host || 'localhost')).hostname.replace(/^\\[|\\]$/g, '').toLowerCase(); } catch {}",
    "  return ['127.0.0.1', '::1'].includes(remoteIp) && ['localhost', '127.0.0.1', '::1'].includes(hostName);",
    '}',
    'function bmRequestProtocol(req) {',
    '  if (req.socket?.encrypted) return \'https\';',
    '  if (bmIsTrustedProxy(req)) {',
    "    const forwarded = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();",
    "    if (forwarded === 'https') return 'https';",
    '  }',
    "  return 'http';",
    '}',
    'function bmCaptureRawRequestBody(req, maxBytes = 4 * 1024 * 1024) {',
    '  if (Buffer.isBuffer(req.__bmRawBody)) return Promise.resolve(req.__bmRawBody);',
    "  const contentEncoding = String(req.headers['content-encoding'] || 'identity').trim().toLowerCase();",
    "  if (contentEncoding && contentEncoding !== 'identity') return Promise.reject(Object.assign(new Error('Сжатое тело запроса не поддерживается.'), { status: 415 }));",
    '  return new Promise((resolve, reject) => {',
    '    const chunks = [];',
    '    let size = 0;',
    '    let tooLarge = false;',
    '    req.on(\'data\', chunk => {',
    '      if (tooLarge) return;',
    '      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);',
    '      size += bytes.length;',
    '      if (size > maxBytes) {',
    '        tooLarge = true;',
    '        chunks.length = 0;',
    "        reject(Object.assign(new Error('Слишком большой запрос'), { status: 413 }));",
    '        return;',
    '      }',
    '      chunks.push(bytes);',
    '    });',
    '    req.on(\'end\', () => {',
    '      if (tooLarge) return;',
    '      req.__bmRawBody = Buffer.concat(chunks);',
    '      resolve(req.__bmRawBody);',
    '    });',
    "    req.on('aborted', () => reject(Object.assign(new Error('Запрос был прерван'), { status: 400 })));",
    '    req.on(\'error\', reject);',
    '  });',
    '}',
    ''
  ].join('\n');
  server = replaceOnce(server,
    '// BERSERK_DEVICE_KEY_BINDING_V1: validate browser-generated ECDSA P-256 public keys.',
    transportHelpers + '// BERSERK_DEVICE_KEY_BINDING_V1: validate browser-generated ECDSA P-256 public keys.',
    'device-key validation helper insertion');

  // The JSON parser must use the exact buffer already hashed by the authentication middleware.
  server = replaceOnce(server,
    'function readBody(req, maxBytes = 4 * 1024 * 1024) {\n  return new Promise((resolve, reject) => {',
    [
      'function readBody(req, maxBytes = 4 * 1024 * 1024) {',
      '  if (Buffer.isBuffer(req.__bmRawBody)) {',
      '    const rawBody = req.__bmRawBody;',
      "    if (rawBody.length > maxBytes) return Promise.reject(Object.assign(new Error('Слишком большой запрос'), { status: 413 }));",
      '    if (!rawBody.length) return Promise.resolve({});',
      "    try { return Promise.resolve(JSON.parse(rawBody.toString('utf8'))); }",
      "    catch { return Promise.reject(Object.assign(new Error('Некорректный JSON'), { status: 400 })); }",
      '  }',
      '  return new Promise((resolve, reject) => {'
    ].join('\n'),
    'readBody raw-buffer support');

  // Preserve the URL-encoded parser if an authenticated route uses it.
  server = replaceOnce(server,
    'function readFormBody(req, maxBytes = 8_000) {\n  return new Promise((resolve, reject) => {',
    [
      'function readFormBody(req, maxBytes = 8_000) {',
      '  if (Buffer.isBuffer(req.__bmRawBody)) {',
      '    const rawBody = req.__bmRawBody;',
      "    if (rawBody.length > maxBytes) return Promise.reject(Object.assign(new Error('Слишком большой запрос'), { status: 413 }));",
      "    const params = new URLSearchParams(rawBody.toString('utf8'));",
      '    const parsed = Object.create(null);',
      '    for (const [key, value] of params) {',
      '      if (Object.prototype.hasOwnProperty.call(parsed, key)) {',
      '        if (!Array.isArray(parsed[key])) parsed[key] = [parsed[key]];',
      '        parsed[key].push(value);',
      '      } else parsed[key] = value;',
      '    }',
      '    return Promise.resolve(parsed);',
      '  }',
      '  return new Promise((resolve, reject) => {'
    ].join('\n'),
    'readFormBody raw-buffer support');

  // Capture/hash the body before any route handler parses it, then bind hash and content type.
  server = replaceOnce(server,
    "  if (user && !deviceBindingBootstrapPaths.has(pathname)) {\n    if (!user.device_public_key) return sendJson(res, 401, { error: 'Сессия не привязана к ключу исходного браузера. Выполните вход заново.' });",
    [
      '  if (user && !deviceBindingBootstrapPaths.has(pathname)) {',
      '    const rawRequestBody = await bmCaptureRawRequestBody(req);',
      "    const actualBodyHash = crypto.createHash('sha256').update(rawRequestBody).digest('base64url');",
      "    const actualContentType = String(req.headers['content-type'] || '').trim().toLowerCase();",
      "    if (!user.device_public_key) return sendJson(res, 401, { error: 'Сессия не привязана к ключу исходного браузера. Выполните вход заново.' });"
    ].join('\n'),
    'server device proof raw body capture');

  server = replaceOnce(server,
    "    const proofSignature = String(deviceProof?.signature || '');\n    if (deviceProof?.sessionId !== user.session_id || !Number.isSafeInteger(proofTimestamp) || Math.abs(Date.now() - proofTimestamp) > 90_000 || !/^[A-Za-z0-9_-]{20,64}$/.test(proofNonce) || !/^[A-Za-z0-9_-]{80,100}$/.test(proofSignature)) {",
    [
      "    const proofSignature = String(deviceProof?.signature || '');",
      "    const proofBodyHash = String(deviceProof?.bodyHash || '');",
      "    const proofContentType = String(deviceProof?.contentType || '').trim().toLowerCase();",
      "    if (deviceProof?.sessionId !== user.session_id || !Number.isSafeInteger(proofTimestamp) || Math.abs(Date.now() - proofTimestamp) > 90_000 || !/^[A-Za-z0-9_-]{20,64}$/.test(proofNonce) || !/^[A-Za-z0-9_-]{43}$/.test(proofBodyHash) || !/^[A-Za-z0-9_-]{80,100}$/.test(proofSignature) || proofBodyHash !== actualBodyHash || proofContentType !== actualContentType) {"
    ].join('\n'),
    'device proof body and content-type validation');

  server = replaceOnce(server,
    "      const signedData = Buffer.from([method, String(req.url || '/'), proofTimestamp, proofNonce].join(String.fromCharCode(10)), 'utf8');",
    "      const signedData = Buffer.from([method, String(req.url || '/'), proofTimestamp, proofNonce, proofContentType, proofBodyHash].join(String.fromCharCode(10)), 'utf8');",
    'server signature canonical body binding');

  // Ensure Origin validation uses the same trusted-proxy logic as HTTPS enforcement.
  server = replaceOnce(server,
    "    const forwardedProto = req.headers['x-forwarded-proto'];\n    const proto = forwardedProto ? String(forwardedProto).split(',')[0] : (process.env.NODE_ENV === 'production' ? 'https' : 'http');",
    "    const proto = bmRequestProtocol(req);",
    'trusted forwarded protocol in origin validation');

  // HTTPS enforcement + HSTS + CSP Report-Only. Report-Only is intentionally non-breaking;
  // active CSP is deferred until inline scripts/event handlers are audited and migrated.
  server = replaceOnce(server,
    "  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');\n  try {",
    [
      "  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');",
      "  res.setHeader('Content-Security-Policy-Report-Only', \"default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' https: wss:; font-src 'self' data: https:; require-trusted-types-for 'script'\");",
      "  const productionMode = process.env.NODE_ENV === 'production';",
      '  const secureRequest = bmRequestProtocol(req) === \'https\';',
      '  const localLoopbackRequest = bmIsLocalLoopbackRequest(req);',
      '  if (productionMode && !secureRequest && !localLoopbackRequest) {',
      "    res.writeHead(426, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Connection': 'close' });",
      "    res.end('HTTPS is required. Configure TLS or set TRUSTED_PROXY_IPS for the HTTPS reverse proxy.');",
      '    return;',
      '  }',
      "  if (productionMode && secureRequest) res.setHeader('Strict-Transport-Security', 'max-age=31536000');",
      '  try {'
    ].join('\n'),
    'HTTPS HSTS CSP response headers');

  // Front-end: calculate SHA-256 over the exact request body bytes and sign the digest + type.
  const oldClientProof = [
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
    '}'
  ].join('\n');
  const newClientProof = [
    '// BERSERK_REQUEST_INTEGRITY_HTTPS_XSS_V1: sign method, URL, content type and body hash.',
    'async function bmCreateDeviceRequestProof(path, method, requestBody, contentType) {',
    '  const sessionId = localStorage.getItem(BM_DEVICE_SESSION_STORAGE_KEY);',
    '  if (!sessionId) return null;',
    '  const record = await bmReadDeviceKeyRecord(sessionId);',
    '  if (!record?.privateKey) return null;',
    '  const requestUrl = new URL(path, window.location.origin);',
    '  const requestTarget = requestUrl.pathname + requestUrl.search;',
    '  const timestamp = Date.now();',
    '  const nonce = bmBytesToBase64Url(crypto.getRandomValues(new Uint8Array(18)));',
    "  if (requestBody != null && typeof requestBody !== 'string') throw new Error('Защищённые API-запросы должны отправлять тело через JSON.stringify().');",
    "  const bodyBytes = new TextEncoder().encode(requestBody == null ? '' : requestBody);",
    "  const bodyHash = bmBytesToBase64Url(await crypto.subtle.digest('SHA-256', bodyBytes));",
    "  const normalizedContentType = String(contentType || '').trim().toLowerCase();",
    '  const canonical = [method, requestTarget, timestamp, nonce, normalizedContentType, bodyHash].join(String.fromCharCode(10));',
    "  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, record.privateKey, new TextEncoder().encode(canonical));",
    '  return { sessionId, timestamp, nonce, contentType: normalizedContentType, bodyHash, signature: bmBytesToBase64Url(signature) };',
    '}'
  ].join('\n');
  app = replaceOnce(app, oldClientProof, newClientProof, 'client proof helper body binding');

  app = replaceOnce(app,
    '    const deviceProof = await bmCreateDeviceRequestProof(path, requestMethod);',
    "    const contentType = headers['Content-Type'] || headers['content-type'] || '';\n    const deviceProof = await bmCreateDeviceRequestProof(path, requestMethod, options.body, contentType);",
    'pass request body and content type to signer');

  if (!server.includes('BERSERK_REQUEST_INTEGRITY_HTTPS_XSS_V1') || !app.includes('BERSERK_REQUEST_INTEGRITY_HTTPS_XSS_V1')) {
    throw new Error('Patch marker validation failed.');
  }
  if (!server.includes('proofBodyHash !== actualBodyHash') || !server.includes('bmRequestProtocol(req)')) {
    throw new Error('Server request-integrity or HTTPS validation was not installed completely.');
  }
  if (!app.includes('bodyHash') || !app.includes('normalizedContentType')) {
    throw new Error('Browser request-signing update was not installed completely.');
  }

  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const serverBackup = path.resolve(process.cwd(), `server.js.before-request-integrity-${stamp}`);
  const appBackup = path.resolve(process.cwd(), `app.js.before-request-integrity-${stamp}`);
  fs.copyFileSync(serverPath, serverBackup);
  fs.copyFileSync(appPath, appBackup);
  fs.writeFileSync(serverPath, server, 'utf8');
  fs.writeFileSync(appPath, app, 'utf8');

  console.log('SUCCESS: request-body integrity and HTTPS hardening patch installed.');
  console.log('Backups created:');
  console.log('  ' + path.basename(serverBackup));
  console.log('  ' + path.basename(appBackup));
  console.log('HTTPS enforcement is active only when NODE_ENV=production.');
  console.log('Behind an HTTPS reverse proxy, TRUSTED_PROXY_IPS must contain the proxy IP(s), comma-separated.');
  console.log('CSP is currently REPORT-ONLY: it reports likely inline-script / Trusted-Types violations but does not block them.');
  console.log('A final enforced XSS policy requires reviewing index.html and all DOM sinks in app.js.');

  // A small static sink inventory helps identify exact places needing contextual fixes.
  const filesToScan = [
    ['app.js', app],
    ...(html ? [['index.html', html]] : [])
  ];
  const sinkPattern = /\b(?:innerHTML|outerHTML|insertAdjacentHTML|document\.write|document\.writeln|eval|Function)\b/g;
  let sinkCount = 0;
  console.log('\nPotential XSS-sensitive DOM/code sinks (review required; matches are not automatically vulnerabilities):');
  for (const [fileName, source] of filesToScan) {
    const lines = source.split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
      if (sinkPattern.test(lines[index])) {
        sinkPattern.lastIndex = 0;
        sinkCount++;
        console.log(`  ${fileName}:${index + 1}: ${lines[index].trim().slice(0, 220)}`);
      } else {
        sinkPattern.lastIndex = 0;
      }
    }
  }
  if (!sinkCount) console.log('  No listed sink names found by the simple scan. This is not proof of absence of XSS.');
  console.log('\nNext: run "node --check server.js && node --check app.js" before restarting the server.');
} catch (error) {
  console.error('ERROR: Patch was not installed. No original files were written.');
  console.error(error.message || error);
  process.exit(1);
}
