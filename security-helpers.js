'use strict';

const crypto = require('node:crypto');
const net = require('node:net');
const path = require('node:path');

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function resolveWebAuthnConfig({ rpId, origin, appBaseUrl, railwayPublicDomain, port = 3000 } = {}) {
  const publicHost = String(railwayPublicDomain || '').trim().replace(/^https?:\/\//i, '').split('/')[0];
  const candidate = String(origin || appBaseUrl || (publicHost ? 'https://' + publicHost : 'http://localhost:' + port)).trim();
  let parsed;
  try { parsed = new URL(candidate); }
  catch { throw new Error('WEBAUTHN_ORIGIN / APP_BASE_URL must be a valid absolute URL.'); }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('WebAuthn origin must not contain credentials, query parameters, or a fragment.');
  }
  const localHost = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname.toLowerCase());
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && localHost && !publicHost)) {
    throw new Error('WebAuthn must use HTTPS outside local development.');
  }
  if (publicHost && localHost) throw new Error('WebAuthn cannot use localhost as its origin on Railway.');

  const normalizedOrigin = parsed.origin;
  const normalizedHost = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const rawRpId = String(rpId || normalizedHost).trim().toLowerCase().replace(/\.$/, '');
  let rpHost;
  try { rpHost = new URL('https://' + rawRpId).hostname.toLowerCase().replace(/\.$/, ''); }
  catch { throw new Error('WEBAUTHN_RP_ID must be a valid hostname.'); }
  if (!rawRpId || rpHost !== rawRpId || (normalizedHost !== rawRpId && !normalizedHost.endsWith('.' + rawRpId))) {
    throw new Error('WEBAUTHN_RP_ID must match the WebAuthn origin host or be its parent domain.');
  }
  return { rpId: rawRpId, origin: normalizedOrigin };
}

function normalizeIp(value) {
  let ip = String(value || '').trim();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  return net.isIP(ip) ? ip.toLowerCase() : '';
}

function resolveClientIp(req, { railwayEdge = false, trustedProxyIps = [] } = {}) {
  const remoteIp = normalizeIp(req && req.socket && req.socket.remoteAddress);
  const headers = (req && req.headers) || {};
  const trusted = trustedProxyIps instanceof Set ? trustedProxyIps : new Set(trustedProxyIps.map(normalizeIp).filter(Boolean));
  // Railway's public HTTP edge overwrites X-Real-IP. Trust it only on the public-edge path.
  // This assumes only trusted services in this Railway environment can reach the app privately.
  if (railwayEdge) {
    const realIp = normalizeIp(headers['x-real-ip']);
    if (realIp) return realIp;
  }
  if (remoteIp && trusted.has(remoteIp)) {
    const realIp = normalizeIp(headers['x-real-ip']);
    if (realIp) return realIp;
    const chain = String(headers['x-forwarded-for'] || '').split(',').map(normalizeIp).filter(Boolean);
    let current = remoteIp;
    for (let i = chain.length - 1; i >= 0 && trusted.has(current); i--) current = chain[i];
    if (normalizeIp(current)) return normalizeIp(current);
  }
  return remoteIp || 'unknown';
}

function createPersistentRateLimiter(db, { railwayEdge = false, trustedProxyIps = [], maxBuckets = 10000 } = {}) {
  db.exec('CREATE TABLE IF NOT EXISTS rate_limit_buckets (bucket_key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL, updated_at INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_reset_at ON rate_limit_buckets(reset_at);');
  const upsert = db.prepare(
    'INSERT INTO rate_limit_buckets(bucket_key, count, reset_at, updated_at) VALUES(?, 1, ?, ?) ' +
    'ON CONFLICT(bucket_key) DO UPDATE SET ' +
    'count = CASE WHEN rate_limit_buckets.reset_at <= ? THEN 1 ELSE rate_limit_buckets.count + 1 END, ' +
    'reset_at = CASE WHEN rate_limit_buckets.reset_at <= ? THEN excluded.reset_at ELSE rate_limit_buckets.reset_at END, ' +
    'updated_at = excluded.updated_at RETURNING count'
  );
  const deleteExpired = db.prepare('DELETE FROM rate_limit_buckets WHERE reset_at <= ?');
  const countBuckets = db.prepare('SELECT COUNT(*) AS count FROM rate_limit_buckets');
  const pruneOldest = db.prepare('DELETE FROM rate_limit_buckets WHERE bucket_key IN (SELECT bucket_key FROM rate_limit_buckets ORDER BY updated_at ASC LIMIT ?)');
  const readReset = db.prepare('SELECT reset_at FROM rate_limit_buckets WHERE bucket_key=?');
  let operations = 0;

  function consume(bucketKey, max, windowMs) {
    const now = Date.now();
    const row = upsert.get(bucketKey, now + windowMs, now, now, now);
    const count = Number(row && row.count || 0);
    operations++;
    if (operations >= 128) {
      operations = 0;
      deleteExpired.run(now);
      const total = Number(countBuckets.get().count || 0);
      if (total > maxBuckets) pruneOldest.run(total - maxBuckets);
    }
    if (count > max) {
      const resetAt = Number((readReset.get(bucketKey) || {}).reset_at || now);
      throw Object.assign(new Error('Слишком много запросов. Попробуйте позже.'), {
        status: 429,
        retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000))
      });
    }
  }

  const checkRateLimit = (req, key, max = 12, windowMs = 10 * 60 * 1000) => {
    const ip = resolveClientIp(req, { railwayEdge, trustedProxyIps });
    const ipHash = crypto.createHash('sha256').update(ip).digest('hex').slice(0, 32);
    consume('ip:' + String(key).slice(0, 160) + ':' + ipHash, max, windowMs);
  };
  checkRateLimit.bySubject = (subjectKey, max = 10, windowMs = 15 * 60 * 1000) => {
    const subjectHash = crypto.createHash('sha256').update(String(subjectKey)).digest('hex');
    consume('subject:' + subjectHash, max, windowMs);
  };
  return checkRateLimit;
}

function validateChatAttachment(raw, index = 0) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('Некорректное вложение');
  const mime = String(raw.type || '').trim().toLowerCase();
  const encoded = String(raw.data || '');
  const match = encoded.match(/^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([a-z0-9+/=]+)$/i);
  if (!match || match[1].toLowerCase() !== mime) fail('Некорректный формат файла');
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length || buffer.toString('base64') !== match[2]) fail('Повреждённый файл');
  if (buffer.length > 8 * 1024 * 1024) fail('Один файл не должен превышать 8 МБ', 413);

  const allowed = new Set([
    'image/jpeg', 'image/png', 'image/gif', 'image/webp',
    'video/mp4', 'video/webm', 'video/quicktime', 'video/3gpp',
    'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/x-wav',
    'application/pdf', 'text/plain', 'text/csv', 'application/rtf',
    'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/zip'
  ]);
  if (!allowed.has(mime)) fail('Формат файла не поддерживается');

  const starts = (bytes) => buffer.subarray(0, bytes.length).equals(Buffer.from(bytes));
  const isZip = () => starts([0x50, 0x4b]) && [0x03, 0x05, 0x07].includes(buffer[2]) && [0x04, 0x06, 0x08].includes(buffer[3]);
  const isFtyp = () => buffer.length >= 12 && buffer.toString('ascii', 4, 8) === 'ftyp';
  const oleSignature = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

  if (mime === 'image/jpeg' && !starts([0xff, 0xd8, 0xff])) fail('Файл не является JPEG');
  if (mime === 'image/png' && !starts([137, 80, 78, 71, 13, 10, 26, 10])) fail('Файл не является PNG');
  if (mime === 'image/gif' && !['GIF87a', 'GIF89a'].includes(buffer.toString('ascii', 0, 6))) fail('Файл не является GIF');
  if (mime === 'image/webp' && !(buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP')) fail('Файл не является WebP');
  if (['video/mp4', 'video/quicktime', 'video/3gpp', 'audio/mp4'].includes(mime) && !isFtyp()) fail('Файл не соответствует заявленному MP4-контейнеру');
  if (['video/webm', 'audio/webm'].includes(mime) && !starts([0x1a, 0x45, 0xdf, 0xa3])) fail('Файл не является WebM');
  if (mime === 'audio/ogg' && buffer.toString('ascii', 0, 4) !== 'OggS') fail('Файл не является OGG');
  if (mime === 'audio/mpeg' && !(buffer.toString('ascii', 0, 3) === 'ID3' || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0))) fail('Файл не является MP3');
  if (['audio/wav', 'audio/x-wav'].includes(mime) && !(buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE')) fail('Файл не является WAV');
  if (mime === 'application/pdf' && buffer.toString('ascii', 0, 5) !== '%PDF-') fail('Файл не является PDF');
  if (mime === 'application/zip' && !isZip()) fail('Файл не является ZIP');
  if (mime === 'application/rtf' && !buffer.toString('utf8', 0, 6).startsWith('{\\rtf')) fail('Файл не является RTF');
  if (['application/msword', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint'].includes(mime) && !starts(oleSignature)) {
    fail('Файл не соответствует заявленному формату Office');
  }
  if ([
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ].includes(mime) && !isZip()) fail('Файл Office Open XML должен быть ZIP-контейнером');

  if (['text/plain', 'text/csv'].includes(mime)) {
    const decoded = buffer.toString('utf8');
    if (!Buffer.from(decoded, 'utf8').equals(buffer) || decoded.includes('\0') || /[\u0001-\u0008\u000b\u000c\u000e-\u001f]/.test(decoded)) {
      fail('Текстовый файл должен содержать корректный UTF-8 без управляющих байтов');
    }
  }

  const rawName = String(raw.name || 'attachment-' + (index + 1)).replace(/\\/g, '/');
  const name = path.basename(rawName).replace(/[\r\n"]/g, '').slice(0, 120) || 'attachment-' + (index + 1);
  return { name, mime, buffer };
}


/**
 * Scan a raw upload using ClamAV clamd's INSTREAM protocol.
 *
 * The TCP endpoint must be reachable only over a trusted private network.
 * ClamD does not authenticate TCP clients; never expose its port publicly.
 */
async function scanBufferWithClamAV(buffer, options = {}) {
  if (!Buffer.isBuffer(buffer)) {
    throw Object.assign(new TypeError('ClamAV scanner requires a Buffer'), { status: 400, code: 'INVALID_SCAN_BUFFER' });
  }

  const host = String(options.host ?? process.env.CLAMAV_HOST ?? '').trim();
  const requiredValue = options.required ?? /^(1|true|yes)$/i.test(String(process.env.CLAMAV_REQUIRED || '').trim());
  const maxBytes = Number(options.maxBytes || 32 * 1024 * 1024);

  if (!host) {
    if (requiredValue) {
      throw Object.assign(new Error('Проверка файла временно недоступна. Повторите попытку позже.'), {
        status: 503,
        code: 'CLAMAV_NOT_CONFIGURED'
      });
    }
    return { status: 'skipped', reason: 'scanner_not_configured' };
  }

  if (host.length > 253 || /\s|[/\\]/.test(host)) {
    throw Object.assign(new Error('Некорректная конфигурация антивирусного сканера.'), {
      status: 503,
      code: 'CLAMAV_INVALID_HOST'
    });
  }
  if (!buffer.length) return { status: 'clean', engine: 'clamd' };
  if (buffer.length > maxBytes) {
    throw Object.assign(new Error('Файл превышает лимит антивирусной проверки.'), {
      status: 413,
      code: 'CLAMAV_STREAM_TOO_LARGE'
    });
  }

  const port = Number(options.port ?? process.env.CLAMAV_PORT ?? 3310);
  const timeoutMs = Math.max(1000, Math.min(60_000, Number(options.timeoutMs ?? process.env.CLAMAV_TIMEOUT_MS ?? 15_000)));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw Object.assign(new Error('Некорректный порт антивирусного сканера.'), {
      status: 503,
      code: 'CLAMAV_INVALID_PORT'
    });
  }

  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    socket.setNoDelay(true);
    socket.setTimeout(timeoutMs);
    let response = Buffer.alloc(0);
    let settled = false;

    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const scannerUnavailable = code => Object.assign(
      new Error('Проверка файла временно недоступна. Повторите попытку позже.'),
      { status: 503, code }
    );

    const consumeResponse = (allowPartial = false) => {
      const nulIndex = response.indexOf(0);
      const newlineIndex = response.indexOf(10);
      const terminators = [nulIndex, newlineIndex].filter(index => index >= 0);
      if (!terminators.length && !allowPartial) return false;
      const endIndex = terminators.length ? Math.min(...terminators) : response.length;
      const result = response.subarray(0, endIndex).toString('utf8').trim();
      if (/\bFOUND\s*$/i.test(result)) {
        finish(Object.assign(
          new Error('Файл заблокирован: обнаружена вредоносная сигнатура.'),
          { status: 422, code: 'MALWARE_DETECTED' }
        ));
        return true;
      }
      if (/\bOK\s*$/i.test(result)) {
        finish(null, { status: 'clean', engine: 'clamd' });
        return true;
      }
      finish(scannerUnavailable('CLAMAV_INVALID_RESPONSE'));
      return true;
    };

    socket.once('connect', () => {
      try {
        socket.write(Buffer.from('zINSTREAM\\0', 'ascii'));
        const chunkSize = 64 * 1024;
        for (let offset = 0; offset < buffer.length; offset += chunkSize) {
          const chunk = buffer.subarray(offset, Math.min(buffer.length, offset + chunkSize));
          const header = Buffer.allocUnsafe(4);
          header.writeUInt32BE(chunk.length, 0);
          socket.write(header);
          socket.write(chunk);
        }
        // A zero-length chunk terminates INSTREAM. Half-close the write side;
        // the scanner can still return its NUL-terminated response.
        socket.end(Buffer.from([0, 0, 0, 0]));
      } catch {
        finish(scannerUnavailable('CLAMAV_STREAM_FAILED'));
      }
    });

    socket.on('data', chunk => {
      if (settled) return;
      response = Buffer.concat([response, chunk]);
      if (response.length > 8192) {
        finish(scannerUnavailable('CLAMAV_RESPONSE_TOO_LARGE'));
        return;
      }
      consumeResponse(false);
    });
    socket.once('timeout', () => finish(scannerUnavailable('CLAMAV_TIMEOUT')));
    socket.once('error', () => finish(scannerUnavailable('CLAMAV_CONNECTION_FAILED')));
    socket.once('end', () => {
      if (!settled) consumeResponse(true);
    });
    socket.once('close', () => {
      if (!settled) finish(scannerUnavailable('CLAMAV_CONNECTION_CLOSED'));
    });
  });
}

module.exports = {
  resolveWebAuthnConfig,
  normalizeIp,
  resolveClientIp,
  createPersistentRateLimiter,
  validateChatAttachment,
  scanBufferWithClamAV
};
