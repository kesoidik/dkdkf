'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const {
  resolveWebAuthnConfig,
  resolveClientIp,
  createPersistentRateLimiter,
  validateChatAttachment,
  scanBufferWithClamAV
} = require('./security-helpers');

test('WebAuthn derives the RP ID and HTTPS origin from the configured app URL', () => {
  assert.deepEqual(
    resolveWebAuthnConfig({ appBaseUrl: 'https://market.example.test/path', railwayPublicDomain: 'market.example.test' }),
    { rpId: 'market.example.test', origin: 'https://market.example.test' }
  );
});

test('WebAuthn falls back to the Railway public domain when APP_BASE_URL is absent', () => {
  assert.deepEqual(
    resolveWebAuthnConfig({ railwayPublicDomain: 'shop.example.test', port: 8080 }),
    { rpId: 'shop.example.test', origin: 'https://shop.example.test' }
  );
});

test('WebAuthn rejects an insecure production origin and a mismatched RP ID', () => {
  assert.throws(() => resolveWebAuthnConfig({ origin: 'http://shop.example.test', railwayPublicDomain: 'shop.example.test' }), /HTTPS/);
  assert.throws(() => resolveWebAuthnConfig({ origin: 'https://shop.example.test', rpId: 'attacker.test', railwayPublicDomain: 'shop.example.test' }), /RP_ID/);
});

test('Railway rate limiting uses the edge-supplied X-Real-IP and ignores socket proxy IP', () => {
  const req = {
    socket: { remoteAddress: '100.64.0.5' },
    headers: { 'x-real-ip': '203.0.113.27', 'x-forwarded-for': '198.51.100.9' }
  };
  assert.equal(resolveClientIp(req, { railwayEdge: true }), '203.0.113.27');
});

test('untrusted direct peers cannot choose a rate-limit identity with forwarded headers', () => {
  const req = {
    socket: { remoteAddress: '198.51.100.10' },
    headers: { 'x-real-ip': '203.0.113.27', 'x-forwarded-for': '203.0.113.27' }
  };
  assert.equal(resolveClientIp(req), '198.51.100.10');
});

test('persistent IP rate limits survive limiter reconstruction and return a retry interval', () => {
  const db = new DatabaseSync(':memory:');
  const req = { socket: { remoteAddress: '203.0.113.8' }, headers: {} };
  const limiter1 = createPersistentRateLimiter(db);
  limiter1(req, 'login', 1, 60000);
  assert.throws(() => limiter1(req, 'login', 1, 60000), error => error.status === 429 && error.retryAfterSeconds > 0);
  const limiter2 = createPersistentRateLimiter(db);
  assert.throws(() => limiter2(req, 'login', 1, 60000), error => error.status === 429);
  db.close();
});

test('subject rate limits apply across source IPs', () => {
  const db = new DatabaseSync(':memory:');
  const limiter = createPersistentRateLimiter(db);
  limiter.bySubject('login-account:hashed-email', 1, 60000);
  assert.throws(() => limiter.bySubject('login-account:hashed-email', 1, 60000), error => error.status === 429);
  db.close();
});

test('chat uploads reject MIME spoofing, executable MIME and octet-stream files', () => {
  const data = Buffer.from('<script>alert(1)</script>').toString('base64');
  for (const type of ['text/html', 'image/svg+xml', 'application/octet-stream']) {
    assert.throws(() => validateChatAttachment({ name: 'payload.bin', type, data: 'data:' + type + ';base64,' + data }));
  }
});

test('chat uploads validate actual file signatures before storing inline media', () => {
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
  const valid = validateChatAttachment({ name: 'image.png', type: 'image/png', data: 'data:image/png;base64,' + png.toString('base64') });
  assert.equal(valid.mime, 'image/png');
  const spoofed = Buffer.from('<script>bad</script>').toString('base64');
  assert.throws(() => validateChatAttachment({ name: 'fake.png', type: 'image/png', data: 'data:image/png;base64,' + spoofed }), /PNG/);
});


test('HTML escaping also neutralizes single quotes used by single-quoted attributes', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  const match = app.match(/function escapeHtml\(str\) \{[\s\S]*?\n\}/);
  assert.ok(match, 'escapeHtml helper must exist');
  const escapeHtml = vm.runInNewContext('(' + match[0] + ')');
  assert.equal(escapeHtml("'" + '"' + "><&"), '&#39;&quot;&gt;&lt;&amp;');
});

test('password verification and hashing use asynchronous scrypt', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  assert.match(server, /crypto\.scrypt\(/);
  assert.doesNotMatch(server, /scryptSync/);
  assert.match(server, /async function hashPassword/);
  assert.match(server, /async function verifyPassword/);
});

test('all API traffic has a persistent global ceiling and unsafe mutations require the canonical Origin', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  assert.match(server, /checkRateLimit\(req, 'http-global', 600, 60_000\)/);
  assert.match(server, /requestOrigin !== expectedOrigin/);
  assert.match(server, /const expectedOrigin = `\$\{bmRequestProtocol\(req\)\}:\/\/\$\{req\.headers\.host\}`/);
  assert.match(server, /fetchSite === 'cross-site'/);
  assert.match(server, /'Retry-After'/);
});

test('SQL statements only interpolate prebuilt filter clauses into prepared SQL', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  const tick = String.fromCharCode(96);
  const marker = String.fromCharCode(36) + '{';
  const statementPattern = new RegExp('db\\.prepare\\s*\\(\\s*' + tick + '([\\s\\S]*?)' + tick + '\\s*\\)', 'g');
  const preparedTemplates = [...server.matchAll(statementPattern)];
  const interpolated = preparedTemplates.filter(match => match[1].includes(marker));
  assert.equal(interpolated.length, 2, 'only two deposit list filters interpolate prebuilt clause lists');
  assert.ok(server.includes('WHERE ' + marker + "clauses.join(' AND ')}"));
  assert.ok(server.includes('u.id=d.user_id' + marker + 'where}'));
  assert.match(server, /clauses\.push\('d\.network IN \('/);
  assert.match(server, /params\.push\(\.\.\.networks\)/);
  assert.match(server, /const where = clauses\.length \? ' WHERE ' \+ clauses\.join\(' AND '\) : ''/);
});


test('session, client and guest cookies default to Secure unless explicitly disabled', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  const securePolicy = "process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE !== 'false'";
  assert.equal(server.split(securePolicy).length - 1, 3);
});


test('Railway public-domain presence enables production HTTPS enforcement', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  assert.match(server, /const productionMode = process\.env\.NODE_ENV === 'production' \|\| Boolean\(String\(process\.env\.RAILWAY_PUBLIC_DOMAIN \|\| ''\)\.trim\(\)\)/);
  assert.match(server, /if \(productionMode && !secureRequest && !localLoopbackRequest\)/);
  assert.match(server, /if \(productionMode && secureRequest\) res\.setHeader\('Strict-Transport-Security'/);
});


test('seller ownership migration waits until owner bootstrap has completed', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  assert.match(server, /ownerBootstrapPromise\.then\(\(\) => \{\s*ensureProductSellerOwnership\(\);\s*server\.listen/);
  assert.doesNotMatch(server, /\}\nensureProductSellerOwnership\(\);\nfunction sellerDisplayName/);
});


test('device request proof captures bodies up to the exact validated upload limits', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  assert.match(server, /reviewMediaUpload[\s\S]*?36_000_000/);
  assert.match(server, /productImageUpload[\s\S]*?12 \* 1024 \* 1024/);
  assert.match(server, /chatUploadRequest[\s\S]*?14 \* 1024 \* 1024/);
  assert.match(server, /withdrawalReceiptUpload[\s\S]*?6 \* 1024 \* 1024/);
});


test('SQLite starts with WAL, foreign keys and a bounded busy timeout', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  assert.match(server, /PRAGMA journal_mode = WAL/);
  assert.match(server, /PRAGMA foreign_keys = ON/);
  assert.match(server, /PRAGMA busy_timeout = 5000/);
});

const net = require('node:net');

async function fakeClamd(responseText) {
  const responseBytes = Buffer.from(responseText + '\\0', 'ascii');
  const server = net.createServer(client => {
    let pending = Buffer.alloc(0);
    let commandRead = false;
    let replied = false;
    client.on('data', chunk => {
      if (replied) return;
      pending = Buffer.concat([pending, chunk]);
      if (!commandRead) {
        const commandEnd = pending.indexOf(0);
        if (commandEnd < 0) return;
        assert.equal(pending.subarray(0, commandEnd).toString('ascii'), 'zINSTREAM');
        pending = pending.subarray(commandEnd + 1);
        commandRead = true;
      }
      while (pending.length >= 4) {
        const length = pending.readUInt32BE(0);
        if (pending.length < 4 + length) return;
        pending = pending.subarray(4 + length);
        if (length === 0) {
          replied = true;
          client.end(responseBytes);
          return;
        }
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return { server, port: server.address().port };
}

test('ClamAV INSTREAM reports clean files only after the daemon returns OK', async () => {
  const daemon = await fakeClamd('stream: OK');
  try {
    const result = await scanBufferWithClamAV(Buffer.from('clean test file'), {
      host: '127.0.0.1', port: daemon.port, required: true
    });
    assert.deepEqual(result, { status: 'clean', engine: 'clamd' });
  } finally {
    await new Promise(resolve => daemon.server.close(resolve));
  }
});

test('ClamAV INSTREAM rejects infected files before the caller can store them', async () => {
  const daemon = await fakeClamd('stream: Eicar-Test-Signature FOUND');
  try {
    await assert.rejects(
      scanBufferWithClamAV(Buffer.from('infected test file'), {
        host: '127.0.0.1', port: daemon.port, required: true
      }),
      error => error.status === 422 && error.code === 'MALWARE_DETECTED'
    );
  } finally {
    await new Promise(resolve => daemon.server.close(resolve));
  }
});

test('ClamAV can be optional during rollout but required mode fails closed without a scanner', async () => {
  assert.deepEqual(
    await scanBufferWithClamAV(Buffer.from('sample'), { host: '', required: false }),
    { status: 'skipped', reason: 'scanner_not_configured' }
  );
  await assert.rejects(
    scanBufferWithClamAV(Buffer.from('sample'), { host: '', required: true }),
    error => error.status === 503 && error.code === 'CLAMAV_NOT_CONFIGURED'
  );
});

test('ClamAV refuses oversized streams and does not trust malformed scanner responses', async () => {
  await assert.rejects(
    scanBufferWithClamAV(Buffer.from('oversize'), { host: '127.0.0.1', required: true, maxBytes: 2 }),
    error => error.status === 413 && error.code === 'CLAMAV_STREAM_TOO_LARGE'
  );
  const daemon = await fakeClamd('unexpected response');
  try {
    await assert.rejects(
      scanBufferWithClamAV(Buffer.from('sample'), {
        host: '127.0.0.1', port: daemon.port, required: true
      }),
      error => error.status === 503 && error.code === 'CLAMAV_INVALID_RESPONSE'
    );
  } finally {
    await new Promise(resolve => daemon.server.close(resolve));
  }
});
