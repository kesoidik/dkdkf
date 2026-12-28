'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } = require('@simplewebauthn/server');
const nodemailer = require('nodemailer');
const { normalizeTonApiTrace, verifyNativeGramTrace, verifyJettonNotificationTrace, decodeTonStackAddress, verifySolanaTransaction, verifyEvmTransaction, verifyTronTransaction, tronBase58ToHex } = require('./ton-raw-deposit-verifier');
const { canonicalBalanceAtomic, randomIncrementAtomic, normalizeDecimalInput } = require('./deposit-accounting');
const DEFAULT_INFO_PAGES = require('./info-pages-defaults');
const { normalizeInfoPagePayload } = require('./site-pages');
const { resolveWebAuthnConfig, resolveClientIp, createPersistentRateLimiter, validateChatAttachment, scanBufferIfConfigured } = require('./security-helpers');
const { calculateCommissionSplit, parseRubKopeks } = require('./platform-finance');
const { encryptTotpSecret: encryptTotpSecretWithKey, decryptTotpSecret: decryptTotpSecretWithKey } = require('./totp-crypto');

// Tiny .env reader (no extra runtime dependencies required).
const ENV_PATH = path.join(__dirname, '.env');
if (fs.existsSync(ENV_PATH)) {
  for (const rawLine of fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const index = line.indexOf('=');
    if (index < 1) continue;
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim().replace(/^([\"'])(.*)\1$/, '$2');
    if (!process.env[key]) process.env[key] = value;
  }
}

const PORT = Number(process.env.PORT || 3000);
const { rpId: WEBAUTHN_RP_ID, origin: WEBAUTHN_ORIGIN } = resolveWebAuthnConfig({
  rpId: process.env.WEBAUTHN_RP_ID,
  origin: process.env.WEBAUTHN_ORIGIN,
  appBaseUrl: process.env.APP_BASE_URL,
  railwayPublicDomain: process.env.RAILWAY_PUBLIC_DOMAIN,
  port: PORT
});
const HOST = process.env.HOST || '127.0.0.1';
const OWNER_EMAIL = String(process.env.OWNER_EMAIL || '').trim().toLowerCase();
const OWNER_PASSWORD = String(process.env.OWNER_PASSWORD || '');
const SESSION_DAYS = 30;
const ROOT = __dirname;
const LEGACY_DATA_DIR = path.join(ROOT, 'data');
const DATA_DIR = path.resolve(process.env.BM_DATA_DIR || LEGACY_DATA_DIR);
fs.mkdirSync(DATA_DIR, { recursive: true });

// BERSERK_PERSISTENT_SQLITE_V1: initialize a mounted Railway volume once from the
// repository's existing database. Never overwrite an already-populated volume.
if (DATA_DIR !== path.resolve(LEGACY_DATA_DIR)) {
  const databaseFile = 'berserk-market.sqlite';
  const persistentDatabase = path.join(DATA_DIR, databaseFile);
  const legacyDatabase = path.join(LEGACY_DATA_DIR, databaseFile);
  if (!fs.existsSync(persistentDatabase) && fs.existsSync(legacyDatabase)) {
    const temporaryDatabase = persistentDatabase + '.migrating';
    fs.copyFileSync(legacyDatabase, temporaryDatabase);
    const legacyWal = legacyDatabase + '-wal';
    if (fs.existsSync(legacyWal)) fs.copyFileSync(legacyWal, temporaryDatabase + '-wal');
    fs.renameSync(temporaryDatabase, persistentDatabase);
    if (fs.existsSync(temporaryDatabase + '-wal')) {
      fs.renameSync(temporaryDatabase + '-wal', persistentDatabase + '-wal');
    }
    console.log('[storage] initialized persistent SQLite database from repository data');
  } else if (fs.existsSync(persistentDatabase)) {
    console.log('[storage] using existing persistent SQLite database');
  } else {
    console.warn('[storage] persistent SQLite database is missing; a new database will be initialized');
  }
}

const DEFAULT_TON_ADDRESS = 'UQAk6xAouiQGBkqE1t5roCbOQ8rMsomlhl9ekKQiTkpjn2Oy';
const NETWORKS = ['SOL', 'ETH', 'BNB', 'TRX', 'TON', 'BASE'];
const DEFAULT_PRODUCTS = [
  { id: 1, title: 'CS2 Prime Status Account', price: 1890, category: 'accounts', description: 'Полный прайм-статус, 5+ лет, чистая история. Мгновенная доставка после оплаты.', image: '', active: true },
  { id: 2, title: 'Steam Gift — Elden Ring', price: 2499, category: 'games', description: 'Лицензионный ключ Elden Ring (Steam). Регион: Россия + СНГ.', image: '', active: true },
  { id: 3, title: 'Discord Nitro 1 месяц', price: 399, category: 'keys', description: 'Подарочный код Discord Nitro Classic на 1 месяц.', image: '', active: true },
  { id: 4, title: 'Valorant VP 5350', price: 3200, category: 'other', description: 'Пополнение Valorant Points на аккаунт. Безопасно, через официальный магазин.', image: '', active: true },
  { id: 5, title: 'Telegram Stars', price: 1.5, category: 'telegram', description: 'Подарочные Telegram Stars. Укажите количество и username получателя.', image: '', active: true, special: 'stars' },
  { id: 6, title: 'Telegram Premium', price: 1290, premiumPrices: { 3: 1290, 6: 1790, 12: 2990, 24: 5500 }, premiumPricesGram: {}, category: 'telegram', description: 'Подписка Telegram Premium. Выберите срок: 3, 6, 12 или 24 месяца.', image: '', active: true, special: 'premium' },
  { id: 7, title: 'USDT', price: 0, priceTon: 5, category: 'crypto', description: 'Покупка USDT от $500. Чем больше сумма — тем выгоднее курс в GRAM.', image: '', active: true, networks: [...NETWORKS], special: 'usdt' }
];

const db = new DatabaseSync(path.join(DATA_DIR, 'berserk-market.sqlite'));
const checkRateLimit = createPersistentRateLimiter(db, {
  railwayEdge: Boolean(String(process.env.RAILWAY_PUBLIC_DOMAIN || '').trim()),
  trustedProxyIps: String(process.env.TRUSTED_PROXY_IPS || '').split(',').map(value => value.trim()).filter(Boolean)
});
let OWNER_USER_ID = 0;
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'customer',
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY,
    data TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ai_product_files (
    product_id INTEGER PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL,
    mime_type TEXT NOT NULL DEFAULT 'text/plain; charset=utf-8',
    data BLOB NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS advertisements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    image_url TEXT NOT NULL DEFAULT '',
    target_url TEXT NOT NULL,
    placement TEXT NOT NULL DEFAULT 'right' CHECK(placement IN ('left','right','both')),
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_advertisements_active_order ON advertisements(active, sort_order DESC, updated_at DESC);
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    guest_token_hash TEXT,
    data TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders(user_id);
  CREATE INDEX IF NOT EXISTS idx_orders_guest_token_hash ON orders(guest_token_hash);
  CREATE TABLE IF NOT EXISTS product_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
    rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
    body TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_product_reviews_product ON product_reviews(product_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS review_media (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    review_id INTEGER NOT NULL REFERENCES product_reviews(id) ON DELETE CASCADE,
    mime_type TEXT NOT NULL,
    file_name TEXT NOT NULL,
    data BLOB NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_review_media_review ON review_media(review_id, id);
  CREATE TABLE IF NOT EXISTS product_review_replies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    review_id INTEGER NOT NULL REFERENCES product_reviews(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_product_review_replies_review ON product_review_replies(review_id, created_at, id);
  CREATE TABLE IF NOT EXISTS order_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    actor_type TEXT NOT NULL,
    event_type TEXT NOT NULL,
    from_status TEXT,
    to_status TEXT,
    details TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_order_events_order_id ON order_events(order_id, id);
  CREATE TRIGGER IF NOT EXISTS order_events_no_update
    BEFORE UPDATE ON order_events BEGIN SELECT RAISE(ABORT, 'order events are immutable'); END;
  CREATE TRIGGER IF NOT EXISTS order_events_no_delete
    BEFORE DELETE ON order_events BEGIN SELECT RAISE(ABORT, 'order events are immutable'); END;
  CREATE TABLE IF NOT EXISTS admin_audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_user_id INTEGER NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL DEFAULT '',
    before_data TEXT NOT NULL DEFAULT '{}',
    after_data TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit_events(created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_admin_audit_actor ON admin_audit_events(actor_user_id, created_at DESC);
  CREATE TRIGGER IF NOT EXISTS admin_audit_no_update
    BEFORE UPDATE ON admin_audit_events BEGIN SELECT RAISE(ABORT, 'admin audit events are immutable'); END;
  CREATE TRIGGER IF NOT EXISTS admin_audit_no_delete
    BEFORE DELETE ON admin_audit_events BEGIN SELECT RAISE(ABORT, 'admin audit events are immutable'); END;
  INSERT INTO order_events(order_id,actor_user_id,actor_type,event_type,from_status,to_status,details,created_at)
    SELECT o.id,o.user_id,CASE WHEN o.user_id IS NULL THEN 'guest' ELSE 'user' END,
      'created',NULL,json_extract(o.data,'$.status'),
      json_object('type',json_extract(o.data,'$.type'),'legacyImport',1),o.created_at
    FROM orders o
    WHERE NOT EXISTS (SELECT 1 FROM order_events e WHERE e.order_id=o.id AND e.event_type='created');
  INSERT INTO order_events(order_id,actor_user_id,actor_type,event_type,from_status,to_status,details,created_at)
    SELECT o.id,NULL,'system','paid','awaiting_payment','paid',
      json_object('txHash',json_extract(o.data,'$.txHash'),'legacyImport',1),
      COALESCE(json_extract(o.data,'$.paidAt'),o.created_at)
    FROM orders o
    WHERE json_extract(o.data,'$.txHash') IS NOT NULL
      AND json_extract(o.data,'$.txHash')<>''
      AND NOT EXISTS (SELECT 1 FROM order_events e WHERE e.order_id=o.id AND e.event_type='paid');
  INSERT INTO order_events(order_id,actor_user_id,actor_type,event_type,from_status,to_status,details,created_at)
    SELECT o.id,NULL,'system','usdt_sent','paid','usdt_sent',
      json_object('legacyImport',1),COALESCE(json_extract(o.data,'$.fulfilledAt'),o.created_at)
    FROM orders o
    WHERE json_extract(o.data,'$.status')='usdt_sent'
      AND NOT EXISTS (SELECT 1 FROM order_events e WHERE e.order_id=o.id AND e.event_type='usdt_sent');
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS platform_finance_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_type TEXT NOT NULL CHECK(entry_type IN ('commission','donation','advertising','refund','expense')),
    currency TEXT NOT NULL DEFAULT 'RUB', amount_atomic TEXT NOT NULL, reference_id TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '', created_by INTEGER, metadata TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL,
    UNIQUE(entry_type, reference_id)
  );
  CREATE INDEX IF NOT EXISTS idx_platform_finance_created ON platform_finance_ledger(created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_platform_finance_type_created ON platform_finance_ledger(entry_type, created_at DESC);
  CREATE TRIGGER IF NOT EXISTS platform_finance_no_update BEFORE UPDATE ON platform_finance_ledger BEGIN SELECT RAISE(ABORT, 'platform finance ledger is immutable'); END;
  CREATE TRIGGER IF NOT EXISTS platform_finance_no_delete BEFORE DELETE ON platform_finance_ledger BEGIN SELECT RAISE(ABORT, 'platform finance ledger is immutable'); END;
  CREATE TABLE IF NOT EXISTS site_traffic_daily (
    visit_date TEXT NOT NULL, visitor_hash TEXT NOT NULL, first_seen_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL,
    sessions INTEGER NOT NULL DEFAULT 1, page_views INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(visit_date, visitor_hash)
  );
  CREATE INDEX IF NOT EXISTS idx_site_traffic_daily_date ON site_traffic_daily(visit_date);
  CREATE TABLE IF NOT EXISTS deposit_requests (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    network TEXT NOT NULL,
    asset TEXT NOT NULL,
    wallet_address TEXT NOT NULL,
    amount TEXT NOT NULL,
    memo TEXT,
    status TEXT NOT NULL DEFAULT 'awaiting_payment',
    tx_hash TEXT,
    created_at INTEGER NOT NULL,
    submitted_at INTEGER,
    verified_at INTEGER,
    rejection_reason TEXT,
    payment_amount TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_deposit_requests_user ON deposit_requests(user_id, created_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_deposit_tx_unique ON deposit_requests(network, tx_hash) WHERE tx_hash IS NOT NULL;

  CREATE TABLE IF NOT EXISTS account_balances (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    asset TEXT NOT NULL,
    amount_atomic TEXT NOT NULL DEFAULT '0',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(user_id, asset)
  );
  CREATE TABLE IF NOT EXISTS balance_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    asset TEXT NOT NULL,
    amount_atomic TEXT NOT NULL,
    entry_type TEXT NOT NULL,
    reference_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(entry_type, reference_id)
  );
  CREATE TRIGGER IF NOT EXISTS balance_ledger_no_update
    BEFORE UPDATE ON balance_ledger BEGIN SELECT RAISE(ABORT, 'balance ledger is immutable'); END;
  CREATE TRIGGER IF NOT EXISTS balance_ledger_no_delete
    BEFORE DELETE ON balance_ledger BEGIN SELECT RAISE(ABORT, 'balance ledger is immutable'); END;
`);
db.exec(`
  CREATE TABLE IF NOT EXISTS chats (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('order','support')),
    order_id TEXT UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
    owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    storage_bytes INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_chats_user_support ON chats(owner_user_id) WHERE kind='support';
  CREATE INDEX IF NOT EXISTS idx_chats_updated ON chats(updated_at DESC);
  CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    sender_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, body TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_chat_messages_chat ON chat_messages(chat_id,id);
  CREATE TABLE IF NOT EXISTS chat_attachments (
    id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL, mime_type TEXT NOT NULL, data BLOB NOT NULL, size_bytes INTEGER NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_chat_attachments_message ON chat_attachments(message_id);
  CREATE TABLE IF NOT EXISTS chat_reads (
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_read_at INTEGER NOT NULL, PRIMARY KEY(chat_id,user_id)
  );
  CREATE TABLE IF NOT EXISTS withdrawal_requests (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    asset TEXT NOT NULL CHECK(asset IN ('RUB','USDT')), amount TEXT NOT NULL, amount_atomic TEXT NOT NULL,
    wallet_address TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', tx_hash TEXT,
    receipt_mime TEXT, receipt_name TEXT, receipt_data BLOB, admin_note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, paid_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_withdrawals_user ON withdrawal_requests(user_id,created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_withdrawals_status ON withdrawal_requests(status,created_at DESC);
`);

// Chat management schema upgrades; safe on existing SQLite volumes.
{
  const chatCols = new Set(db.prepare('PRAGMA table_info(chats)').all().map(row => row.name));
  if (!chatCols.has('custom_title')) db.exec("ALTER TABLE chats ADD COLUMN custom_title TEXT NOT NULL DEFAULT ''");
  const messageCols = new Set(db.prepare('PRAGMA table_info(chat_messages)').all().map(row => row.name));
  if (!messageCols.has('edited_at')) db.exec('ALTER TABLE chat_messages ADD COLUMN edited_at INTEGER');
  const chatColumns = new Set(db.prepare('PRAGMA table_info(chats)').all().map(row => row.name));
  if (!chatColumns.has('chat_type')) db.exec("ALTER TABLE chats ADD COLUMN chat_type TEXT NOT NULL DEFAULT 'support'");
  if (!chatColumns.has('participant_a_id')) db.exec('ALTER TABLE chats ADD COLUMN participant_a_id INTEGER REFERENCES users(id) ON DELETE CASCADE');
  if (!chatColumns.has('participant_b_id')) db.exec('ALTER TABLE chats ADD COLUMN participant_b_id INTEGER REFERENCES users(id) ON DELETE CASCADE');
  if (!chatColumns.has('requester_user_id')) db.exec('ALTER TABLE chats ADD COLUMN requester_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE');
  if (!chatColumns.has('request_status')) db.exec("ALTER TABLE chats ADD COLUMN request_status TEXT NOT NULL DEFAULT 'accepted'");
  if (!chatColumns.has('e2ee_status')) db.exec("ALTER TABLE chats ADD COLUMN e2ee_status TEXT NOT NULL DEFAULT 'off'");
  if (!chatColumns.has('e2ee_requested_by')) db.exec('ALTER TABLE chats ADD COLUMN e2ee_requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL');
  if (!chatColumns.has('e2ee_requested_at')) db.exec('ALTER TABLE chats ADD COLUMN e2ee_requested_at INTEGER');
  if (!messageCols.has('encrypted')) db.exec('ALTER TABLE chat_messages ADD COLUMN encrypted INTEGER NOT NULL DEFAULT 0');
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_e2ee_identities (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      bundle_json TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  db.exec("UPDATE chats SET chat_type=CASE WHEN kind='order' THEN 'order' ELSE COALESCE(chat_type,'support') END");
  db.exec('DROP INDEX IF EXISTS idx_chats_user_support');
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_chats_user_support ON chats(owner_user_id) WHERE chat_type='support'");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_chats_direct_pair ON chats(participant_a_id,participant_b_id) WHERE chat_type='direct'");
}

// BERSERK_REVIEW_PER_PURCHASE_V2: migrate legacy one-review-per-product uniqueness
// to one-review-per-order. Keep review_media rows and all existing reviews intact.
{
  const reviewTableSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='product_reviews'").get()?.sql || '';
  if (/UNIQUE\s*\(\s*user_id\s*,\s*product_id\s*\)/i.test(reviewTableSql)) {
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`
        CREATE TABLE product_reviews_rebuild (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          product_id INTEGER NOT NULL,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
          rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
          body TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        );
        INSERT INTO product_reviews_rebuild(id,product_id,user_id,order_id,rating,body,created_at)
          SELECT id,product_id,user_id,order_id,rating,body,created_at FROM product_reviews;
        DROP TABLE product_reviews;
        ALTER TABLE product_reviews_rebuild RENAME TO product_reviews;
        CREATE INDEX idx_product_reviews_product ON product_reviews(product_id, created_at DESC);
      `);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      db.exec('PRAGMA foreign_keys = ON');
      throw error;
    }
    db.exec('PRAGMA foreign_keys = ON');
  }
}

// BERSERK_DEPOSIT_PAYMENT_AMOUNT_V1: add a nullable exact-payment field for existing databases.
const depositColumnNames = new Set(db.prepare('PRAGMA table_info(deposit_requests)').all().map(column => column.name));
if (!depositColumnNames.has('token_address')) db.exec('ALTER TABLE deposit_requests ADD COLUMN token_address TEXT');
if (!depositColumnNames.has('asset_decimals')) db.exec('ALTER TABLE deposit_requests ADD COLUMN asset_decimals INTEGER');
if (!depositColumnNames.has('payment_amount')) {
  db.exec('ALTER TABLE deposit_requests ADD COLUMN payment_amount TEXT');
}
db.exec("DROP INDEX IF EXISTS idx_deposit_payment_amount_unique");
const activePaymentAmountDuplicate = db.prepare("SELECT network,asset,wallet_address,payment_amount,COUNT(*) AS total FROM deposit_requests WHERE payment_amount IS NOT NULL AND network NOT IN ('TON','SOL') AND status IN ('awaiting_payment','pending_verification') GROUP BY network,asset,wallet_address,payment_amount HAVING COUNT(*)>1 LIMIT 1").get();
db.exec('CREATE INDEX IF NOT EXISTS idx_deposit_payment_amount_lookup ON deposit_requests(network,asset,wallet_address,payment_amount)');
if (!activePaymentAmountDuplicate) {
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_deposit_payment_amount_unique ON deposit_requests(network, asset, wallet_address, payment_amount) WHERE payment_amount IS NOT NULL AND network NOT IN ('TON','SOL') AND status IN ('awaiting_payment','pending_verification')");
} else {
  console.warn('Legacy duplicate pending deposit amounts detected; serialized uniqueness checks remain enabled until those requests are resolved.');
}

// Normalize all account balances to 18 decimal places across every chain and token.
const balanceLedgerColumns = new Set(db.prepare('PRAGMA table_info(balance_ledger)').all().map(column => column.name));
if (!balanceLedgerColumns.has('amount_decimals')) db.exec('ALTER TABLE balance_ledger ADD COLUMN amount_decimals INTEGER');
const balanceScaleVersion = db.prepare('SELECT value FROM settings WHERE key=?').get('balanceScaleVersion')?.value;
if (balanceScaleVersion !== '18') {
  const ledgerRows = db.prepare(`SELECT l.id,l.user_id,l.asset,l.amount_atomic,l.entry_type,l.reference_id,l.amount_decimals,
      d.user_id AS deposit_user_id,d.asset AS deposit_asset,d.network,d.asset_decimals
    FROM balance_ledger l LEFT JOIN deposit_requests d ON l.entry_type='deposit' AND l.reference_id=d.id ORDER BY l.id`).all();
  const supportedLedgerTypes = new Set(['deposit','escrow_release','withdrawal_hold','withdrawal_refund']);
  const unsupportedTypes = db.prepare('SELECT DISTINCT entry_type FROM balance_ledger').all().filter(row => !supportedLedgerTypes.has(String(row.entry_type)));
  const oldBalances = db.prepare('SELECT user_id,asset,amount_atomic FROM account_balances').all();
  if (unsupportedTypes.length) throw new Error('Balance scale migration stopped: unsupported ledger entry types exist');
  if (!ledgerRows.length && oldBalances.some(row => BigInt(row.amount_atomic || '0') !== 0n)) throw new Error('Balance scale migration stopped: non-zero balances exist without ledger history; manual reconciliation is required');
  const ledgerKeys = new Set(ledgerRows.map(row => JSON.stringify([Number(row.user_id), row.asset])));
  for (const row of oldBalances) if (BigInt(row.amount_atomic || '0') !== 0n && !ledgerKeys.has(JSON.stringify([Number(row.user_id), row.asset]))) throw new Error('Balance scale migration stopped: an existing non-zero balance has no ledger entry');
  const totals = new Map();
  for (const row of ledgerRows) {
    let decimals;
    let amount;
    if (row.entry_type === 'deposit') {
      if (!row.network || !row.reference_id || Number(row.deposit_user_id) !== Number(row.user_id) || row.deposit_asset !== row.asset) throw new Error('Balance scale migration stopped: a deposit ledger entry does not match its original deposit');
      decimals = row.amount_decimals == null ? (row.asset_decimals == null ? depositAssetDecimals(row.network, row.asset) : Number(row.asset_decimals)) : Number(row.amount_decimals);
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) throw new Error('Balance scale migration stopped: invalid historical asset precision');
      amount = canonicalBalanceAtomic(row.amount_atomic, decimals);
    } else {
      if (!row.reference_id || Number(row.amount_decimals) !== 18) throw new Error('Balance scale migration stopped: invalid native balance ledger entry');
      const rawAmount = BigInt(row.amount_atomic || '0');
      amount = rawAmount < 0n ? -canonicalBalanceAtomic(-rawAmount, 18) : canonicalBalanceAtomic(rawAmount, 18);
    }
    const key = JSON.stringify([Number(row.user_id), row.asset]);
    totals.set(key, (totals.get(key) || 0n) + amount);
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM account_balances').run();
    const insertBalance = db.prepare('INSERT INTO account_balances(user_id,asset,amount_atomic,updated_at) VALUES(?,?,?,?)');
    const updatedAt = Date.now();
    for (const [key, amount] of totals) { const [userId, asset] = JSON.parse(key); insertBalance.run(userId, asset, amount.toString(), updatedAt); }
    db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('balanceScaleVersion', '18');
    db.exec('COMMIT');
  } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
}

// BERSERK_SESSION_MANAGEMENT_V1: extend sessions without deleting existing rows.
const sessionColumnNames = new Set(db.prepare('PRAGMA table_info(sessions)').all().map(column => column.name));
const sessionColumnDefinitions = [
  ['id', 'TEXT'],
  ['device_name', "TEXT NOT NULL DEFAULT 'Unknown device'"],
  ['user_agent', "TEXT NOT NULL DEFAULT ''"],
  ['ip_address', "TEXT NOT NULL DEFAULT ''"],
  ['last_seen_at', 'INTEGER'],
  ['revoked_at', 'INTEGER'],
  ['device_public_key', 'TEXT'],
  ['device_key_created_at', 'INTEGER']
];
for (const [columnName, definition] of sessionColumnDefinitions) {
  if (!sessionColumnNames.has(columnName)) {
    db.exec('ALTER TABLE sessions ADD COLUMN ' + columnName + ' ' + definition);
  }
}
const sessionsNeedingId = db.prepare("SELECT token_hash, created_at FROM sessions WHERE id IS NULL OR id = ''").all();
const assignLegacySessionId = db.prepare('UPDATE sessions SET id=?, last_seen_at=COALESCE(last_seen_at, created_at) WHERE token_hash=?');
for (const row of sessionsNeedingId) assignLegacySessionId.run(crypto.randomUUID(), row.token_hash);
db.prepare('UPDATE sessions SET last_seen_at=created_at WHERE last_seen_at IS NULL').run();
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_id ON sessions(id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)');

// BERSERK_DEVICE_KEY_BINDING_V1: nonce store prevents replay of signed requests.
db.exec('CREATE TABLE IF NOT EXISTS device_proof_nonces (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, nonce TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY(session_id, nonce)); CREATE INDEX IF NOT EXISTS idx_device_proof_nonces_expiry ON device_proof_nonces(expires_at);');
// BERSERK_BROWSER_CLIENTS_V1: one session may be observed from several browsers.
db.exec(`
  CREATE TABLE IF NOT EXISTS session_clients (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_hash TEXT NOT NULL,
    device_name TEXT NOT NULL DEFAULT 'Unknown device',
    user_agent TEXT NOT NULL DEFAULT '',
    ip_address TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    UNIQUE(session_id, client_hash)
  );
  CREATE INDEX IF NOT EXISTS idx_session_clients_user_session
    ON session_clients(user_id, session_id);
`);
// BERSERK_ACCOUNT_IDENTITY_V1: additive account profile fields; users.id remains immutable.
const userColumnNames = new Set(db.prepare('PRAGMA table_info(users)').all().map(column => column.name));
const userColumnDefinitions = [
  ['backup_email', 'TEXT'],
  ['backup_email_verified_at', 'INTEGER'],
  ['display_name', 'TEXT'],
  ['bio', 'TEXT'],
  ['public_financials', 'INTEGER NOT NULL DEFAULT 0'],
  ['email_verified_at', 'INTEGER'],
  ['password_changed_at', 'INTEGER'],
  ['email_changed_at', 'INTEGER'],
  ['backup_email_changed_at', 'INTEGER'],
  ['login_locked', 'INTEGER NOT NULL DEFAULT 0'],
  ['totp_secret_enc', 'TEXT'],
  ['totp_pending_secret_enc', 'TEXT'],
  ['totp_pending_expires_at', 'INTEGER'],
  ['totp_enabled', 'INTEGER NOT NULL DEFAULT 0'],
  ['totp_last_counter', 'INTEGER NOT NULL DEFAULT -1'],
  ['root_session_id', 'TEXT'],
  ['deposit_instructions_dismissed_at', 'INTEGER']
];
for (const [columnName, definition] of userColumnDefinitions) {
  if (!userColumnNames.has(columnName)) {
    db.exec('ALTER TABLE users ADD COLUMN ' + columnName + ' ' + definition);
  }
}

// BERSERK_DEVICE_KEY_BINDING_V1: invalidate old cookie-only sessions exactly once.
// A fresh root session is assigned after the account's next successful login.
db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
const deviceBindingMigration = db.prepare('SELECT value FROM settings WHERE key=?').get('browserDeviceBindingVersion');
if (deviceBindingMigration?.value !== '1') {
  const migrationNow = Date.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE sessions SET revoked_at=? WHERE revoked_at IS NULL').run(migrationNow);
    db.prepare('UPDATE users SET root_session_id=NULL').run();
    db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('browserDeviceBindingVersion', '1');
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}
db.exec(`
  CREATE TABLE IF NOT EXISTS totp_recovery_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(user_id, code_hash)
  );
  CREATE INDEX IF NOT EXISTS idx_totp_recovery_user ON totp_recovery_codes(user_id);
  CREATE TABLE IF NOT EXISTS auth_challenges (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_auth_challenges_expiry ON auth_challenges(expires_at);
  CREATE TABLE IF NOT EXISTS security_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    event_type TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '{}',
    ip_hash TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_security_events_user_created ON security_events(user_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS security_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    notification_type TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '{}',
    read_at INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_security_notifications_user_created ON security_notifications(user_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS user_avatars (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    mime_type TEXT NOT NULL CHECK(mime_type IN ('image/jpeg','image/png','image/webp')),
    data BLOB NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS user_contact_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL DEFAULT '',
    label TEXT NOT NULL,
    url TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(user_id,url)
  );
  CREATE INDEX IF NOT EXISTS idx_user_contact_links_order ON user_contact_links(user_id,sort_order,id);
  CREATE TABLE IF NOT EXISTS user_wishlists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    visibility TEXT NOT NULL DEFAULT 'public' CHECK(visibility IN ('public','private')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(user_id,title)
  );
  CREATE INDEX IF NOT EXISTS idx_user_wishlists_user ON user_wishlists(user_id,visibility,updated_at DESC);
  CREATE TABLE IF NOT EXISTS user_wishes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wishlist_id INTEGER NOT NULL REFERENCES user_wishlists(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    product_url TEXT NOT NULL DEFAULT '',
    image_url TEXT NOT NULL DEFAULT '',
    price TEXT NOT NULL DEFAULT '',
    currency TEXT NOT NULL DEFAULT 'RUB',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_user_wishes_list ON user_wishes(wishlist_id,created_at DESC);
  CREATE TABLE IF NOT EXISTS user_wish_reservations (
    wish_id INTEGER PRIMARY KEY REFERENCES user_wishes(id) ON DELETE CASCADE,
    reserved_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_user_wish_reservations_user ON user_wish_reservations(reserved_by_user_id,created_at DESC);
  CREATE TABLE IF NOT EXISTS user_follows (
    follower_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    followed_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    notifications_enabled INTEGER NOT NULL DEFAULT 0 CHECK(notifications_enabled IN (0,1)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(follower_user_id,followed_user_id),
    CHECK(follower_user_id<>followed_user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_user_follows_followed ON user_follows(followed_user_id,notifications_enabled);
  CREATE TABLE IF NOT EXISTS user_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    notification_type TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '{}',
    read_at INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_user_notifications_user_created ON user_notifications(user_id,created_at DESC);
  CREATE TABLE IF NOT EXISTS pending_email_changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL CHECK(purpose IN ('primary','backup')),
    target_email TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(user_id,purpose)
  );
  CREATE INDEX IF NOT EXISTS idx_pending_email_expiry ON pending_email_changes(expires_at);
  CREATE TABLE IF NOT EXISTS password_reset_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_password_reset_expiry ON password_reset_tokens(expires_at);

  CREATE TABLE IF NOT EXISTS passkeys (
    credential_id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    public_key BLOB NOT NULL,
    counter INTEGER NOT NULL DEFAULT 0,
    transports TEXT NOT NULL DEFAULT '[]',
    device_type TEXT NOT NULL DEFAULT 'singleDevice',
    backed_up INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_passkeys_user ON passkeys(user_id);
  CREATE TABLE IF NOT EXISTS webauthn_challenges (
    request_id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL,
    purpose TEXT NOT NULL,
    challenge TEXT NOT NULL,
    method TEXT NOT NULL DEFAULT '',
    path TEXT NOT NULL DEFAULT '',
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_expiry ON webauthn_challenges(expires_at);
`);
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_backup_email_unique ON users(LOWER(backup_email)) WHERE backup_email IS NOT NULL AND backup_email <> ''");
const duplicatePrimaryEmail = db.prepare("SELECT LOWER(email) AS normalized,COUNT(*) AS total FROM users GROUP BY LOWER(email) HAVING COUNT(*)>1 LIMIT 1").get();
if (duplicatePrimaryEmail) throw new Error('В базе найдены основные email, отличающиеся только регистром. Исправьте дубликаты перед запуском.');
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique_lower ON users(LOWER(email))");
db.exec(`
  CREATE TRIGGER IF NOT EXISTS users_primary_email_not_backup_insert BEFORE INSERT ON users
  WHEN EXISTS(SELECT 1 FROM users WHERE LOWER(backup_email)=LOWER(NEW.email))
    OR (NEW.backup_email IS NOT NULL AND LOWER(NEW.backup_email)=LOWER(NEW.email))
  BEGIN SELECT RAISE(ABORT,'email already used as a backup address'); END;
  CREATE TRIGGER IF NOT EXISTS users_primary_email_not_backup_update BEFORE UPDATE OF email ON users
  WHEN EXISTS(SELECT 1 FROM users WHERE id<>NEW.id AND LOWER(backup_email)=LOWER(NEW.email))
    OR (NEW.backup_email IS NOT NULL AND LOWER(NEW.backup_email)=LOWER(NEW.email))
  BEGIN SELECT RAISE(ABORT,'email already used as a backup address'); END;
  CREATE TRIGGER IF NOT EXISTS users_backup_email_not_primary_insert BEFORE INSERT ON users
  WHEN NEW.backup_email IS NOT NULL AND NEW.backup_email<>'' AND EXISTS(SELECT 1 FROM users WHERE LOWER(email)=LOWER(NEW.backup_email))
  BEGIN SELECT RAISE(ABORT,'backup email already used as a primary address'); END;
  CREATE TRIGGER IF NOT EXISTS users_backup_email_not_primary_update BEFORE UPDATE OF backup_email ON users
  WHEN NEW.backup_email IS NOT NULL AND NEW.backup_email<>'' AND (
    LOWER(NEW.email)=LOWER(NEW.backup_email)
    OR EXISTS(SELECT 1 FROM users WHERE id<>NEW.id AND LOWER(email)=LOWER(NEW.backup_email))
  )
  BEGIN SELECT RAISE(ABORT,'backup email already used as a primary address'); END;
`);
const legacyEmailConflict = db.prepare("SELECT p.id AS primary_user_id,b.id AS backup_user_id FROM users p JOIN users b ON LOWER(p.email)=LOWER(b.backup_email) WHERE p.id<>b.id OR LOWER(p.email)=LOWER(p.backup_email) LIMIT 1").get();
if (legacyEmailConflict) console.warn('Legacy primary/backup email overlap detected; new conflicting changes are blocked until the existing backup address is corrected.');

// Upgrade databases created by earlier authenticated-only versions.
// A guest order has no user_id; its private browser token is stored as a hash only.
const orderColumns = db.prepare('PRAGMA table_info(orders)').all();
const userIdColumn = orderColumns.find(column => column.name === 'user_id');
if ((userIdColumn && Number(userIdColumn.notnull) === 1) || !orderColumns.some(column => column.name === 'guest_token_hash')) {
  db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE;');
  try {
    db.exec(`
      CREATE TABLE orders_migrated (
        id TEXT PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        guest_token_hash TEXT,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      INSERT INTO orders_migrated(id,user_id,guest_token_hash,data,created_at)
        SELECT id,user_id,NULL,data,created_at FROM orders;
      DROP TABLE orders;
      ALTER TABLE orders_migrated RENAME TO orders;
      CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders(user_id);
      CREATE INDEX IF NOT EXISTS idx_orders_guest_token_hash ON orders(guest_token_hash);
    `);
    db.exec('COMMIT;');
  } catch (error) {
    db.exec('ROLLBACK;');
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

// BERSERK_PAYMENT_TX_CLAIMS_V1: a chain transaction can settle at most one order.
// Legacy hashes are imported without failing startup if old data contains duplicates.
db.exec(`
  CREATE TABLE IF NOT EXISTS payment_transaction_claims (
    tx_hash TEXT PRIMARY KEY,
    order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  );
  INSERT OR IGNORE INTO payment_transaction_claims(tx_hash, order_id, created_at)
    SELECT json_extract(data, '$.txHash'), id, COALESCE(json_extract(data, '$.paidAt'), created_at)
    FROM orders
    WHERE json_extract(data, '$.txHash') IS NOT NULL
      AND json_extract(data, '$.txHash') <> '';
`);

if (db.prepare('SELECT COUNT(*) AS n FROM products').get().n === 0) {
  const insert = db.prepare('INSERT INTO products(id, data, updated_at) VALUES (?, ?, ?)');
  const now = Date.now();
  for (const product of DEFAULT_PRODUCTS) insert.run(product.id, JSON.stringify(product), now);
}
if (!db.prepare('SELECT value FROM settings WHERE key = ?').get('tonAddress')) {
  db.prepare('INSERT INTO settings(key, value) VALUES (?, ?)').run('tonAddress', DEFAULT_TON_ADDRESS);
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.webm': 'video/webm', '.svg': 'image/svg+xml', '.ico': 'image/x-icon'
};

function sendJson(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  const responseHeaders = { ...headers };
  const suppliedCookies = responseHeaders['Set-Cookie'];
  delete responseHeaders['Set-Cookie'];
  const pendingCookies = Array.isArray(res.__bmSetCookies) ? res.__bmSetCookies : [];
  const cookieHeaders = [
    ...pendingCookies,
    ...(Array.isArray(suppliedCookies) ? suppliedCookies : (suppliedCookies ? [suppliedCookies] : []))
  ];
  if (cookieHeaders.length) responseHeaders['Set-Cookie'] = cookieHeaders;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...responseHeaders });
  res.end(body);
}
function readBody(req, maxBytes = 4 * 1024 * 1024) {
  if (Buffer.isBuffer(req.__bmRawBody)) {
    const rawBody = req.__bmRawBody;
    if (rawBody.length > maxBytes) return Promise.reject(Object.assign(new Error('Слишком большой запрос'), { status: 413 }));
    if (!rawBody.length) return Promise.resolve({});
    try { return Promise.resolve(JSON.parse(rawBody.toString('utf8'))); }
    catch { return Promise.reject(Object.assign(new Error('Некорректный JSON'), { status: 400 })); }
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, tooLarge = false;
    req.on('data', chunk => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) { tooLarge = true; chunks.length = 0; return; }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    req.on('end', () => {
      if (tooLarge) return reject(Object.assign(new Error('Слишком большой запрос'), { status: 413 }));
      if (!size) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Object.assign(new Error('Некорректный JSON'), { status: 400 })); }
    });
    req.on('aborted', () => reject(Object.assign(new Error('Запрос был прерван'), { status: 400 })));
    req.on('error', reject);
  });
}
function readFormBody(req, maxBytes = 8_000) {
  if (Buffer.isBuffer(req.__bmRawBody)) {
    const rawBody = req.__bmRawBody;
    if (rawBody.length > maxBytes) return Promise.reject(Object.assign(new Error('Слишком большой запрос'), { status: 413 }));
    const params = new URLSearchParams(rawBody.toString('utf8'));
    const parsed = Object.create(null);
    for (const [key, value] of params) {
      if (Object.prototype.hasOwnProperty.call(parsed, key)) {
        if (!Array.isArray(parsed[key])) parsed[key] = [parsed[key]];
        parsed[key].push(value);
      } else parsed[key] = value;
    }
    return Promise.resolve(parsed);
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, tooLarge = false;
    req.on('data', chunk => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) { tooLarge = true; chunks.length = 0; return; }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    req.on('end', () => {
      if (tooLarge) return reject(Object.assign(new Error('Слишком большой запрос'), { status: 413 }));
      resolve(Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8'))));
    });
    req.on('aborted', () => reject(Object.assign(new Error('Запрос был прерван'), { status: 400 })));
    req.on('error', reject);
  });
}
function safeEqual(a, b) {
  const aa = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function scryptAsync(password, salt, keyLength = 64) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password), String(salt), keyLength, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, derivedKey) => {
      if (error) return reject(error);
      resolve(derivedKey);
    });
  });
}
async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const digest = (await scryptAsync(password, salt, 64)).toString('hex');
  return `${salt}:${digest}`;
}
async function verifyPassword(password, stored) {
  const [salt, digest] = String(stored || '').split(':');
  if (!salt || !digest || !/^[a-f0-9]{32,128}$/i.test(salt) || !/^[a-f0-9]{128}$/i.test(digest)) return false;
  const candidate = (await scryptAsync(password, salt, 64)).toString('hex');
  return safeEqual(candidate, digest);
}
// BERSERK_TOTP_V1: RFC 6238 TOTP with encrypted-at-rest secrets and one-time recovery codes.
function totpEncryptionKey() {
  const key = Buffer.from(String(process.env.TOTP_ENCRYPTION_KEY || ''), 'base64');
  if (key.length !== 32) throw new Error('TOTP_ENCRYPTION_KEY is missing or invalid in .env');
  return key;
}
function encryptTotpSecret(secret) {
  return encryptTotpSecretWithKey(secret, totpEncryptionKey());
}
function decryptTotpSecret(payload) {
  return decryptTotpSecretWithKey(payload, totpEncryptionKey());
}
function base32Encode(buffer) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += alphabet[(value << (5 - bits)) & 31];
  return output;
}
function base32Decode(input) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = String(input || '').toUpperCase().replace(/[=\s-]/g, '');
  let bits = 0;
  let value = 0;
  const output = [];
  for (const character of clean) {
    const index = alphabet.indexOf(character);
    if (index < 0) throw new Error('Invalid Base32 TOTP secret');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}
function matchingTotpCounter(secret, code, now = Date.now(), lastCounter = -1) {
  const supplied = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(supplied)) return null;
  const current = Math.floor(Number(now) / 30000);
  for (const counter of [current - 1, current, current + 1]) {
    if (counter < 0 || counter <= Number(lastCounter)) continue;
    const message = Buffer.alloc(8);
    message.writeBigUInt64BE(BigInt(counter));
    const digest = crypto.createHmac('sha1', secret).update(message).digest();
    const offset = digest[digest.length - 1] & 15;
    const binary = ((digest[offset] & 127) << 24) | ((digest[offset + 1] & 255) << 16) | ((digest[offset + 2] & 255) << 8) | (digest[offset + 3] & 255);
    const expected = String(binary % 1000000).padStart(6, '0');
    if (safeEqual(supplied, expected)) return counter;
  }
  return null;
}
function consumeTotpCode(userId, code) {
  const row = db.prepare('SELECT totp_secret_enc, totp_last_counter FROM users WHERE id=? AND totp_enabled=1').get(userId);
  if (!row || !row.totp_secret_enc) return false;
  let counter;
  try { counter = matchingTotpCounter(base32Decode(decryptTotpSecret(row.totp_secret_enc)), code, Date.now(), row.totp_last_counter); }
  catch { return false; }
  if (counter == null) return false;
  const result = db.prepare('UPDATE users SET totp_last_counter=? WHERE id=? AND totp_enabled=1 AND totp_last_counter<?')
    .run(counter, userId, counter);
  return result.changes === 1;
}
function normalizeRecoveryCode(code) {
  return String(code || '').toUpperCase().replace(/[\s-]/g, '');
}
function consumeRecoveryCode(userId, code) {
  const normalized = normalizeRecoveryCode(code);
  if (!/^[A-F0-9]{20}$/.test(normalized)) return false;
  const result = db.prepare('DELETE FROM totp_recovery_codes WHERE user_id=? AND code_hash=?')
    .run(userId, hashToken(normalized));
  return result.changes === 1;
}
function consumeTotpOrRecoveryCode(userId, code) {
  if (consumeTotpCode(userId, code)) return 'totp';
  if (consumeRecoveryCode(userId, code)) return 'recovery';
  return '';
}

// Create or repair the configured owner account exactly once per database.
// The password is immediately converted to a scrypt hash; it is never stored in SQLite as plaintext.
async function bootstrapOwnerAccount() {
  const storedOwner = db.prepare('SELECT value FROM settings WHERE key=?').get('ownerUserId');
  let ownerId = Number(storedOwner?.value || 0);
  let owner = ownerId ? db.prepare('SELECT id,email FROM users WHERE id=?').get(ownerId) : null;

  // A configured owner ID must never silently point to a missing account or be replaced.
  if (ownerId && !owner) throw new Error('Сохранённый ID владельца не найден в таблице users. Требуется ручная проверка базы данных.');

  // First bootstrap only: find the configured owner by email or create that account.
  // After ownerUserId is saved, email and password may change without changing account identity.
  if (!owner) {
    if (!OWNER_EMAIL) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(OWNER_EMAIL)) {
      throw new Error('OWNER_EMAIL в .env имеет некорректный формат');
    }
    owner = db.prepare('SELECT id,email FROM users WHERE email=?').get(OWNER_EMAIL);
    if (owner) {
      ownerId = Number(owner.id);
    } else {
      if (OWNER_PASSWORD.length < 10 || OWNER_PASSWORD.length > 200) {
        throw new Error('Для первоначального создания владельца OWNER_PASSWORD должен содержать от 10 до 200 символов');
      }
      const result = db.prepare('INSERT INTO users(email,password_hash,role,created_at) VALUES(?,?,?,?)')
        .run(OWNER_EMAIL, await hashPassword(OWNER_PASSWORD), 'admin', Date.now());
      ownerId = Number(result.lastInsertRowid);
    }
  }

  if (!Number.isSafeInteger(ownerId) || ownerId < 1) throw new Error('Не удалось определить постоянный ID владельца');
  OWNER_USER_ID = ownerId;
  db.prepare("UPDATE users SET role='admin' WHERE id=?").run(OWNER_USER_ID);
  db.prepare("UPDATE users SET role='customer' WHERE role='admin' AND id<>?").run(OWNER_USER_ID);
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run('ownerUserId', String(OWNER_USER_ID));
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run('ownerBootstrapCompleted', '1');
  console.log(`Аккаунт владельца проверен: ID ${OWNER_USER_ID}`);
}
const ownerBootstrapPromise = bootstrapOwnerAccount();

// BERSERK_INFO_PAGES_V1: public help pages are persisted so the owner can edit them.
// Seed defaults only for missing slugs; never overwrite existing owner edits.
db.exec(`
  CREATE TABLE IF NOT EXISTS site_pages (
    slug TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    intro TEXT NOT NULL,
    sections_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
  );
`);
const seedInfoPage = db.prepare('INSERT OR IGNORE INTO site_pages(slug,category,title,intro,sections_json,updated_at) VALUES(?,?,?,?,?,?)');
for (const [slug, page] of Object.entries(DEFAULT_INFO_PAGES)) {
  seedInfoPage.run(slug, page.category, page.title, page.intro, JSON.stringify(page.sections || []), Date.now());
}

// BERSERK_FEES_POLICY_COPY_V1: append missing required policy sections without
// overwriting any owner-edited page text already stored in the database.
const requiredPolicyHeadings = {
  faq: ['Как рассчитывается комиссия?','Возвращается ли комиссия?'],
  'seller-rules': ['Комиссия и выплата продавцу','Невозвратность комиссии'],
  refunds: ['Комиссия площадки'],
  terms: ['Комиссия и расчёты'],
  privacy: ['Аналитика посещений']
};
for (const [slug, headings] of Object.entries(requiredPolicyHeadings)) {
  const row = db.prepare('SELECT sections_json FROM site_pages WHERE slug=?').get(slug);
  if (!row) continue;
  let sections = [];
  try { sections = JSON.parse(row.sections_json || '[]'); } catch {}
  if (!Array.isArray(sections)) sections = [];
  const existing = new Set(sections.map(section => String(section?.heading || '').trim().toLowerCase()));
  const required = (DEFAULT_INFO_PAGES[slug]?.sections || []).filter(section => headings.includes(section.heading));
  const missing = required.filter(section => !existing.has(String(section.heading || '').trim().toLowerCase()));
  if (missing.length) {
    db.prepare('UPDATE site_pages SET sections_json=?,updated_at=? WHERE slug=?')
      .run(JSON.stringify([...sections, ...missing]), Date.now(), slug);
  }
}

// BERSERK_MARKETPLACE_SELLERS_V1
function resolveProductSellerId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) return OWNER_USER_ID;
  return db.prepare('SELECT id FROM users WHERE id=?').get(id) ? id : OWNER_USER_ID;
}
function ensureProductSellerOwnership() {
  const rows = db.prepare('SELECT id,data FROM products').all();
  const update = db.prepare('UPDATE products SET data=?,updated_at=? WHERE id=?');
  const now = Date.now();
  for (const row of rows) {
    let product;
    try { product = JSON.parse(row.data); } catch { continue; }
    const sellerId = resolveProductSellerId(product.sellerId);
    if (Number(product.sellerId) !== sellerId || Object.hasOwn(product, 'sellerLabel')) {
      product.sellerId = sellerId;
      delete product.sellerLabel;
      update.run(JSON.stringify(product), now, row.id);
    }
  }
}
function sellerDisplayName(sellerId) {
  const account = db.prepare('SELECT display_name FROM users WHERE id=?').get(Number(sellerId));
  const displayName = String(account?.display_name || '').normalize('NFC').trim();
  if (displayName) return displayName;
  return Number(sellerId) === OWNER_USER_ID ? 'Major' : 'Новый продавец';
}
function presentProduct(product) {
  const sellerId = resolveProductSellerId(product.sellerId);
  return {
    ...product,
    sellerId,
    sellerLabel: sellerDisplayName(sellerId),
    isCommunitySeller: sellerId !== OWNER_USER_ID
  };
}
function cookieValue(req, name) {
  const cookies = String(req.headers.cookie || '').split(';');
  for (const item of cookies) {
    const index = item.indexOf('=');
    if (index < 0) continue;
    if (item.slice(0, index).trim() === name) {
      try { return decodeURIComponent(item.slice(index + 1).trim()); }
      catch { return ''; }
    }
  }
  return '';
}
function sessionCookie(token, maxAge) {
  const secure = process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE !== 'false';
  return `bm_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

// BERSERK_BROWSER_CLIENTS_V1: a browser marker is for connection recognition only,
// never an authentication credential or a replacement for bm_session.
function browserClientCookie(token, maxAge = 365 * 86400) {
  const secure = process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE !== 'false';
  return `bm_client=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
function guestCookie(token, maxAge = 365 * 86400) {
  const secure = process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE !== 'false';
  return `bm_guest=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

// BERSERK_REQUEST_INTEGRITY_HTTPS_XSS_V1: request transport and raw-body helpers.
function bmNormalizeProxyIp(value) {
  const ip = String(value || '').trim().toLowerCase();
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}
function bmIsTrustedProxy(req) {
  const remoteIp = bmNormalizeProxyIp(req.socket?.remoteAddress || '');
  const trusted = String(process.env.TRUSTED_PROXY_IPS || '').split(',').map(bmNormalizeProxyIp).filter(Boolean);
  return Boolean(remoteIp && trusted.includes(remoteIp));
}
function bmIsLocalLoopbackRequest(req) {
  const remoteIp = bmNormalizeProxyIp(req.socket?.remoteAddress || '');
  let hostName = '';
  try { hostName = new URL('http://' + String(req.headers.host || 'localhost')).hostname.replace(/^\[|\]$/g, '').toLowerCase(); } catch {}
  return ['127.0.0.1', '::1'].includes(remoteIp) && ['localhost', '127.0.0.1', '::1'].includes(hostName);
}
function bmRequestProtocol(req) {
  if (req.socket?.encrypted) return 'https';

  // Railway terminates public TLS at its edge proxy. Trust its forwarded
  // protocol header when the Railway runtime identifies this deployment.
  // Keep the explicit IP allowlist for non-Railway reverse proxies.
  const railwayEdge = Boolean(String(process.env.RAILWAY_PUBLIC_DOMAIN || '').trim());
  if (railwayEdge || bmIsTrustedProxy(req)) {
    const forwarded = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    if (forwarded === 'https') return 'https';
  }
  return 'http';
}
function bmCaptureRawRequestBody(req, maxBytes = 4 * 1024 * 1024) {
  if (Buffer.isBuffer(req.__bmRawBody)) return Promise.resolve(req.__bmRawBody);
  const contentEncoding = String(req.headers['content-encoding'] || 'identity').trim().toLowerCase();
  if (contentEncoding && contentEncoding !== 'identity') return Promise.reject(Object.assign(new Error('Сжатое тело запроса не поддерживается.'), { status: 415 }));
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', chunk => {
      if (tooLarge) return;
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        reject(Object.assign(new Error('Слишком большой запрос'), { status: 413 }));
        return;
      }
      chunks.push(bytes);
    });
    req.on('end', () => {
      if (tooLarge) return;
      req.__bmRawBody = Buffer.concat(chunks);
      resolve(req.__bmRawBody);
    });
    req.on('aborted', () => reject(Object.assign(new Error('Запрос был прерван'), { status: 400 })));
    req.on('error', reject);
  });
}
// BERSERK_DEVICE_KEY_BINDING_V1: validate browser-generated ECDSA P-256 public keys.
function validateBrowserDevicePublicKey(value) {
  const encoded = String(value || '');
  if (!/^[A-Za-z0-9_-]{80,512}$/.test(encoded)) throw Object.assign(new Error('Некорректный ключ привязки браузера.'), { status: 400 });
  let keyObject;
  try { keyObject = crypto.createPublicKey({ key: Buffer.from(encoded, 'base64url'), format: 'der', type: 'spki' }); }
  catch { throw Object.assign(new Error('Не удалось проверить ключ браузера.'), { status: 400 }); }
  const curve = keyObject.asymmetricKeyDetails?.namedCurve;
  if (keyObject.asymmetricKeyType !== 'ec' || !['prime256v1', 'secp256r1'].includes(curve)) throw Object.assign(new Error('Нужен ключ ECDSA P-256.'), { status: 400 });
  return encoded;
}
function serializeAdminAuditData(value) {
  let serialized;
  try {
    serialized = JSON.stringify(value ?? {});
  } catch {
    return JSON.stringify({ _truncated: true, _reason: 'Не удалось сериализовать данные события' });
  }
  if (serialized.length <= 8000) return serialized;
  // Keep the stored JSON valid. The previous implementation sliced the raw JSON
  // and could cut a quoted string in half, making the entire audit endpoint fail.
  return JSON.stringify({
    _truncated: true,
    _reason: 'Данные события превышают лимит журнала; показан фрагмент',
    _preview: serialized.slice(0, 3500)
  });
}
function parseAdminAuditData(value) {
  const raw = String(value || '{}');
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : { value: parsed };
  } catch {
    // Older audit rows may already contain JSON cut mid-string. Return a safe
    // diagnostic object so one damaged historical row never blocks the journal.
    return {
      _truncated: true,
      _reason: 'Старая запись была обрезана предыдущей версией журнала',
      _preview: raw.slice(0, 1000)
    };
  }
}
function recordAdminAudit(actorUserId, action, targetType, targetId = '', beforeData = {}, afterData = {}) {
  db.prepare('INSERT INTO admin_audit_events(actor_user_id,action,target_type,target_id,before_data,after_data,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(Number(actorUserId), String(action).slice(0, 64), String(targetType).slice(0, 64), String(targetId).slice(0, 128),
      serializeAdminAuditData(beforeData), serializeAdminAuditData(afterData), Date.now());
}
function logSecurityEvent(req, userId, eventType, details = {}) {
  try {
    const ip = String(req.socket?.remoteAddress || '').slice(0, 128);
    const ipHash = ip ? hashToken(ip) : '';
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 256);
    const safeDetails = JSON.stringify(details).slice(0, 2000);
    db.prepare('INSERT INTO security_events(user_id,event_type,details,ip_hash,user_agent,created_at) VALUES(?,?,?,?,?,?)')
      .run(Number.isSafeInteger(Number(userId)) && Number(userId) > 0 ? Number(userId) : null, String(eventType).slice(0, 64), safeDetails, ipHash, userAgent, Date.now());
  } catch (error) { console.error('security event logging failed:', error.message); }
}

// BERSERK_TRANSACTIONAL_EMAIL_V2: prefer Brevo HTTPS API because Railway Free/Hobby blocks outbound SMTP.
function getMailSender() {
  const raw = String(process.env.MAIL_FROM || process.env.SMTP_USER || '').trim();
  const match = raw.match(/^(.*?)\s*<([^<>]+)>$/);
  const email = String(match ? match[2] : raw).trim();
  const name = String((match && match[1].trim().replace(/^["']|["']$/g, '')) || process.env.MAIL_FROM_NAME || 'Berserk Market').trim();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) return null;
  return { email, name, formatted: match ? raw : '"' + name.replace(/["\\]/g, '') + '" <' + email + '>' };
}
function getMailTransport() {
  const host = String(process.env.SMTP_HOST || '').trim();
  const port = Number(process.env.SMTP_PORT || 587);
  const user = String(process.env.SMTP_USER || '').trim();
  const pass = String(process.env.SMTP_PASS || '');
  const sender = getMailSender();
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !user || !pass || !sender) return null;
  const secure = String(process.env.SMTP_SECURE || '').toLowerCase() === 'true' || port === 465;
  return { transporter: nodemailer.createTransport({
    host, port, secure, auth: { user, pass },
    requireTLS: !secure,
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
    tls: { minVersion: 'TLSv1.2' }
  }), from: sender.formatted };
}
async function sendTransactionalEmail({ to, subject, text }) {
  const sender = getMailSender();
  if (!sender) throw Object.assign(new Error('Не настроен корректный адрес отправителя.'), { code: 'MAIL_NOT_CONFIGURED' });

  const brevoApiKey = String(process.env.BREVO_API_KEY || '').trim();
  if (brevoApiKey) {
    let response;
    try {
      response = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'accept': 'application/json',
          'content-type': 'application/json',
          'api-key': brevoApiKey
        },
        body: JSON.stringify({
          sender: { name: sender.name, email: sender.email },
          to: [{ email: String(to).trim() }],
          subject: String(subject || ''),
          textContent: String(text || ''),
          headers: { 'X-Auto-Response-Suppress': 'All' }
        }),
        signal: AbortSignal.timeout(15_000)
      });
    } catch (error) {
      const wrapped = new Error(error && error.name === 'TimeoutError'
        ? 'Brevo HTTPS API timed out.'
        : 'Brevo HTTPS API connection failed.');
      wrapped.code = error && error.name === 'TimeoutError' ? 'BREVO_API_TIMEOUT' : 'BREVO_API_NETWORK_ERROR';
      throw wrapped;
    }

    let result = {};
    try { result = await response.json(); } catch {}
    if (!response.ok) {
      const detail = String(result.message || result.code || `HTTP ${response.status}`).slice(0, 180);
      const error = new Error(`Brevo API rejected the email: ${detail}`);
      error.code = 'BREVO_API_ERROR';
      error.status = response.status;
      throw error;
    }
    return result;
  }

  // SMTP remains available for deployments whose hosting plan allows outbound SMTP.
  const config = getMailTransport();
  if (!config) throw Object.assign(new Error('Почтовый сервис ещё не настроен.'), { code: 'MAIL_NOT_CONFIGURED' });
  await config.transporter.sendMail({ from: config.from, to, subject, text, headers: { 'X-Auto-Response-Suppress': 'All' } });
}
function safeMailError(error) {
  return {
    code: String(error?.code || 'UNKNOWN').slice(0, 64),
    status: Number.isInteger(error?.status) ? error.status : null,
    message: String(error?.message || 'Unknown mail error').slice(0, 240)
  };
}

function emailVerificationPage(res, status, title, message) {
  const safeTitle = String(title).replace(/[&<>"]/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[ch]));
  const safeMessage = String(message).replace(/[&<>"]/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[ch]));
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store, max-age=0',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + safeTitle + '</title><body style="font:16px system-ui;max-width:560px;margin:12vh auto;padding:24px;background:#111827;color:#f9fafb"><h1>' + safeTitle + '</h1><p>' + safeMessage + '</p><p><a style="color:#93c5fd" href="/">Вернуться в Berserk Market</a></p></body></html>');
}
function mailConfigAvailable() {
  if (String(process.env.BREVO_API_KEY || '').trim()) return Boolean(getMailSender());
  const port = Number(process.env.SMTP_PORT || 587);
  return Boolean(String(process.env.SMTP_HOST || '').trim() && Number.isInteger(port) && port > 0 && port <= 65535 && String(process.env.SMTP_USER || '').trim() && process.env.SMTP_PASS && getMailSender());
}
function validAppBaseUrl() {
  try {
    const base = new URL(String(process.env.APP_BASE_URL || '').trim());
    if (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['localhost','127.0.0.1'].includes(base.hostname))) return null;
    return base;
  } catch { return null; }
}

function createSecurityNotification(userId, type, title, message, details = {}) {
  try {
    db.prepare('INSERT INTO security_notifications(user_id,notification_type,title,message,details,created_at) VALUES(?,?,?,?,?,?)')
      .run(userId, String(type).slice(0, 64), String(title).slice(0, 160), String(message).slice(0, 500), JSON.stringify(details).slice(0, 2000), Date.now());
  } catch (error) { console.error('security notification failed:', error.message); }
}

// Marketplace notifications are intentionally separate from security alerts.
function createUserNotification(userId, type, title, message, details = {}) {
  try {
    db.prepare('INSERT INTO user_notifications(user_id,notification_type,title,message,details,created_at) VALUES(?,?,?,?,?,?)')
      .run(Number(userId), String(type).slice(0, 64), String(title).slice(0, 160),
        String(message).slice(0, 500), JSON.stringify(details).slice(0, 2000), Date.now());
  } catch (error) { console.error('marketplace notification failed:', error.message); }
}
function notifyProductFollowers(sellerId, type, product) {
  const followers = db.prepare('SELECT follower_user_id FROM user_follows WHERE followed_user_id=? AND notifications_enabled=1')
    .all(Number(sellerId));
  const isNew = type === 'product_new';
  const productTitle = String(product?.title || 'Товар').slice(0, 120);
  for (const follower of followers) {
    createUserNotification(follower.follower_user_id, type,
      isNew ? 'Новый товар у продавца' : 'Изменилась цена товара',
      isNew ? 'Продавец добавил товар «' + productTitle + '».' : 'Изменилась цена товара «' + productTitle + '».',
      { sellerId: Number(sellerId), productId: Number(product?.id), productTitle });
  }
}
function cleanWishlistUrl(value, label) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.length > 1000) throw Object.assign(new Error(label + ': ссылка слишком длинная.'), { status: 400 });
  if (raw.startsWith('/') && !raw.startsWith('//') && !raw.includes('\\')) return raw;
  let parsed;
  try { parsed = new URL(raw); } catch { throw Object.assign(new Error(label + ': укажите корректный HTTPS-адрес.'), { status: 400 }); }
  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
    throw Object.assign(new Error(label + ': разрешены только HTTPS-ссылки.'), { status: 400 });
  }
  return parsed.href;
}
function cleanWishlistDetails(body = {}) {
  const title = String(body.title || '').normalize('NFC').replace(/[\x00-\x1f\x7f]/g,'').trim().slice(0,100);
  const description = String(body.description || '').normalize('NFC').replace(/[\x00-\x1f\x7f]/g,'').trim().slice(0,500);
  const visibility = body.visibility === 'private' ? 'private' : 'public';
  if (title.length < 2) throw Object.assign(new Error('Название списка должно содержать минимум 2 символа.'), { status: 400 });
  return { title, description, visibility };
}
function cleanWishDetails(body = {}) {
  const title = String(body.title || '').normalize('NFC').replace(/[\x00-\x1f\x7f]/g,'').trim().slice(0,120);
  const description = String(body.description || '').normalize('NFC').replace(/[\x00-\x1f\x7f]/g,'').trim().slice(0,600);
  const productUrl = cleanWishlistUrl(body.productUrl, 'Ссылка на товар');
  const imageUrl = cleanWishlistUrl(body.imageUrl, 'Ссылка на изображение');
  const rawPrice = String(body.price ?? '').trim().replace(',','.');
  if (rawPrice && !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(rawPrice)) {
    throw Object.assign(new Error('Укажите цену числом, не более 12 цифр и 2 знаков после запятой.'), { status: 400 });
  }
  const currency = ['RUB','USD','EUR','USDT'].includes(String(body.currency || '').toUpperCase()) ? String(body.currency).toUpperCase() : 'RUB';
  if (title.length < 2) throw Object.assign(new Error('Название желания должно содержать минимум 2 символа.'), { status: 400 });
  return { title, description, productUrl, imageUrl, price: rawPrice, currency };
}
function profileWishlists(ownerId, viewerId) {
  const lists = db.prepare(`SELECT id,title,description,visibility,created_at,updated_at
    FROM user_wishlists WHERE user_id=? AND (visibility='public' OR ?=?) ORDER BY updated_at DESC,id DESC`)
    .all(Number(ownerId), Number(viewerId || 0), Number(ownerId));
  return lists.map(list => {
    const rows = db.prepare(`SELECT w.id,w.title,w.description,w.product_url,w.image_url,w.price,w.currency,w.created_at,
      r.reserved_by_user_id
      FROM user_wishes w LEFT JOIN user_wish_reservations r ON r.wish_id=w.id
      WHERE w.wishlist_id=? ORDER BY w.created_at DESC,w.id DESC`).all(list.id);
    const reservedCount = rows.filter(row => row.reserved_by_user_id).length;
    const isOwner = Number(viewerId) === Number(ownerId);
    return {
      id: Number(list.id), title: list.title, description: list.description,
      visibility: list.visibility, createdAt: Number(list.created_at),
      wishes: rows.map(row => ({
        id: Number(row.id), title: row.title, description: row.description,
        productUrl: row.product_url, imageUrl: row.image_url,
        price: row.price, currency: row.currency, createdAt: Number(row.created_at),
        reservationStatus: isOwner ? 'hidden' : (!row.reserved_by_user_id ? 'free' :
          Number(row.reserved_by_user_id) === Number(viewerId) ? 'reserved_by_me' : 'reserved_by_other')
      })),
      reservedCount: isOwner ? reservedCount : undefined
    };
  });
}
function cleanUserContactLinks(value) {
  if (!Array.isArray(value) || value.length > 8) throw Object.assign(new Error('Можно добавить не более 8 ссылок для связи.'), { status: 400 });
  return value.map((item, index) => {
    const purpose = String(item?.purpose || '').normalize('NFC').trim().slice(0, 50);
    const label = String(item?.label || '').normalize('NFC').trim().slice(0, 50);
    const rawUrl = String(item?.url || '').trim();
    if (!label || label.length < 2) throw Object.assign(new Error('Подпись ссылки должна содержать минимум 2 символа.'), { status: 400 });
    if (!rawUrl || rawUrl.length > 500) throw Object.assign(new Error('Укажите ссылку длиной до 500 символов.'), { status: 400 });
    let parsed;
    try { parsed = new URL(rawUrl); } catch { throw Object.assign(new Error('Некорректная ссылка для связи.'), { status: 400 }); }
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
      throw Object.assign(new Error('Для ссылок профиля разрешены только безопасные HTTPS-адреса.'), { status: 400 });
    }
    return { purpose, label, url: parsed.href, sortOrder: index };
  });
}
function validateProfileAvatarDataUrl(value) {
  const match = String(value || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) throw Object.assign(new Error('Загрузите изображение PNG, JPG или WebP.'), { status: 400 });
  const mime = match[1], data = Buffer.from(match[2], 'base64');
  if (data.length < 16 || data.length > 1024 * 1024) throw Object.assign(new Error('Размер аватара должен быть не более 1 МБ.'), { status: 413 });
  const isPng = mime === 'image/png' && data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const isJpeg = mime === 'image/jpeg' && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  const isWebp = mime === 'image/webp' && data.toString('ascii',0,4) === 'RIFF' && data.toString('ascii',8,12) === 'WEBP';
  if (!(isPng || isJpeg || isWebp)) throw Object.assign(new Error('Содержимое файла не соответствует формату изображения.'), { status: 400 });
  return { mime, data };
}
function publicProfileStats(userId, snapshot) {
  const seller = sellerProfileFor(userId, snapshot);
  const completedOrders = db.prepare(`SELECT data FROM orders
    WHERE CAST(json_extract(data,'$.sellerId') AS INTEGER)=?
      AND json_extract(data,'$.status')='completed'`).all(Number(userId));
  let turnoverKopecks = 0n;
  for (const row of completedOrders) {
    let order;
    try { order = JSON.parse(row.data); } catch { continue; }
    if (!['service','escrow'].includes(String(order.type || ''))) continue;
    const value = Number(order.rubAmount);
    if (Number.isFinite(value) && value > 0) turnoverKopecks += BigInt(Math.round(value * 100));
  }
  const balanceRows = db.prepare("SELECT amount_atomic FROM account_balances WHERE user_id=? AND asset IN ('USDT','USDC')").all(Number(userId));
  let balanceAtomic = 0n;
  for (const row of balanceRows) { try { balanceAtomic += BigInt(row.amount_atomic || '0'); } catch {} }
  if (balanceAtomic < 0n) balanceAtomic = 0n;
  const balanceCents = (balanceAtomic + 5000000000000000n) / 10000000000000000n;
  const balanceUsd = (balanceCents / 100n).toString() + '.' + (balanceCents % 100n).toString().padStart(2,'0');
  return {
    salesCount: Number(seller.salesCount) || 0,
    reviewCount: Number(seller.reviewCount) || 0,
    averageRating: Number(seller.averageRating) || 0,
    turnoverRub: (turnoverKopecks / 100n).toString() + '.' + (turnoverKopecks % 100n).toString().padStart(2,'0'),
    balanceUsd
  };
}
function inspectSuccessfulLogin(req, userId) {
  const ip = String(req.socket?.remoteAddress || '').slice(0, 128);
  const ipHash = ip ? hashToken(ip) : '';
  const userAgent = String(req.headers['user-agent'] || '').slice(0, 256);
  const previous = db.prepare("SELECT ip_hash,user_agent FROM security_events WHERE user_id=? AND event_type IN ('login_succeeded','login_succeeded_2fa') ORDER BY created_at DESC LIMIT 1").get(userId);
  if (!previous) return;
  const clientToken = cookieValue(req, 'bm_client');
  const validClientToken = /^[A-Za-z0-9_-]{43}$/.test(clientToken);
  const knownClient = validClientToken ? db.prepare('SELECT id FROM session_clients WHERE user_id=? AND client_hash=? LIMIT 1').get(userId, hashToken(clientToken)) : null;
  const newDevice = !knownClient;
  const newNetwork = Boolean(previous.ip_hash && ipHash && previous.ip_hash !== ipHash);
  if (!newDevice && !newNetwork) return;
  const reasons = [];
  if (newDevice) reasons.push('браузер не встречался в сессиях этого аккаунта');
  if (newNetwork) reasons.push('изменился сетевой IP-отпечаток');
  const details = { newDevice, newNetwork, ipFingerprint: ipHash ? ipHash.slice(0, 12) : '', deviceName: String(userAgent || 'Неизвестный браузер').slice(0, 160) };
  logSecurityEvent(req, userId, 'suspicious_login', details);
  createSecurityNotification(userId, 'suspicious_login', 'Новый вход в аккаунт',
    'Вход выполнен с нового браузера или из новой сети. Если это были не вы, завершите неизвестные сессии и смените пароль.', details);
}
function guestTokenHash(req) {
  const token = cookieValue(req, 'bm_guest');
  return token ? hashToken(token) : '';
}
function createGuestToken() {
  return crypto.randomBytes(32).toString('base64url');
}
function linkGuestOrdersToUser(req, userId) {
  const hash = guestTokenHash(req);
  if (!hash) return;
  db.prepare('UPDATE orders SET user_id=?, guest_token_hash=NULL WHERE guest_token_hash=?').run(userId, hash);
}
function publicUser(user) {
  return user ? {
    id: user.id,
    accountId: `BM-${String(user.id).padStart(8, '0')}`,
    email: user.email,
    displayName: String(user.display_name || (Number(user.id) === OWNER_USER_ID ? 'Major' : '')),
    role: user.role,
    isAdmin: user.role === 'admin',
    isRootSession: Boolean(user.root_session_id && user.session_id && user.root_session_id === user.session_id),
    sessionId: user.session_id || null
  } : null;
}
function sessionDetails(req) {
  const userAgent = String(req.headers['user-agent'] || 'Unknown browser').slice(0, 512);
  const ipAddress = String(req.socket?.remoteAddress || 'unknown').slice(0, 64);
  return {
    id: crypto.randomUUID(),
    deviceName: userAgent.slice(0, 160) || 'Unknown device',
    userAgent,
    ipAddress
  };
}
function assignRootSessionIfMissing(userId) {
  const account = db.prepare('SELECT root_session_id FROM users WHERE id=?').get(userId);
  if (account?.root_session_id) return account.root_session_id;
  const activeSessions = db.prepare('SELECT id FROM sessions WHERE user_id=? AND revoked_at IS NULL AND expires_at>? ORDER BY created_at ASC,id ASC')
    .all(userId, Date.now());
  // Never guess which legacy device should inherit root privileges. Only a sole active
  // session can become root automatically; otherwise all existing sessions remain limited.
  if (activeSessions.length !== 1) return '';
  db.prepare('UPDATE users SET root_session_id=? WHERE id=? AND root_session_id IS NULL').run(activeSessions[0].id, userId);
  return db.prepare('SELECT root_session_id FROM users WHERE id=?').get(userId)?.root_session_id || '';
}

function getUser(req) {
  const token = cookieValue(req, 'bm_session');
  if (!token) return null;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const row = db.prepare(`SELECT u.id, u.email, u.role, u.display_name, u.root_session_id, s.id AS session_id, s.created_at AS session_created_at, s.device_public_key FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND s.revoked_at IS NULL`).get(tokenHash, Date.now());
  if (!row) return null;
  // Only the configured owner email can retain the administrator role.
  // Matching email alone must never silently elevate an existing customer account.
  const validAdminRole = row.role === 'admin' && Number(row.id) === OWNER_USER_ID;
  const effectiveRole = validAdminRole ? 'admin' : 'customer';
  if (row.role !== effectiveRole) db.prepare('UPDATE users SET role=? WHERE id=?').run(effectiveRole, row.id);
  row.role = effectiveRole;
  const now = Date.now();
  db.prepare('UPDATE sessions SET last_seen_at=? WHERE id=? AND (last_seen_at IS NULL OR last_seen_at<?)')
    .run(now, row.session_id, now - 60_000);
  return row;
}
function requireAuth(user) {
  if (!user) throw Object.assign(new Error('Войдите в аккаунт'), { status: 401 });
}
function requireAdmin(user) {
  requireAuth(user);
  if (user.role !== 'admin') throw Object.assign(new Error('Доступ разрешён только владельцу сайта'), { status: 403 });
}
function presentInfoPageRow(row) {
  if (!row) return null;
  let sections = [];
  try { sections = JSON.parse(row.sections_json || '[]'); } catch {}
  if (!Array.isArray(sections)) sections = [];
  return {
    slug: row.slug,
    category: row.category,
    title: row.title,
    intro: row.intro,
    sections,
    updatedAt: Number(row.updated_at) || 0
  };
}

function normalizeAdvertisementPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw Object.assign(new Error('Некорректные данные объявления'), { status: 400 });
  }
  const title = String(body.title || '').normalize('NFC').trim();
  const description = String(body.description || '').normalize('NFC').trim();
  const placement = String(body.placement || 'right');
  const sortOrder = Number(body.sortOrder ?? 0);
  const active = body.active === undefined ? true : body.active;
  const parseUrl = (value, required, label) => {
    const raw = String(value || '').trim();
    if (!raw && !required) return '';
    if (!raw || raw.length > 2048) throw Object.assign(new Error(label + ': укажите корректную ссылку'), { status: 400 });
    try {
      const parsed = new URL(raw);
      if (!['https:', 'http:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
        throw new Error('invalid');
      }
      return parsed.href;
    } catch {
      throw Object.assign(new Error(label + ': разрешены только обычные HTTP(S)-ссылки'), { status: 400 });
    }
  };
  if (!title || title.length > 80) throw Object.assign(new Error('Заголовок должен содержать от 1 до 80 символов'), { status: 400 });
  if (description.length > 180) throw Object.assign(new Error('Описание не должно превышать 180 символов'), { status: 400 });
  if (!['left', 'right', 'both'].includes(placement)) throw Object.assign(new Error('Выберите левую, правую или обе панели'), { status: 400 });
  if (!Number.isSafeInteger(sortOrder) || sortOrder < -1000 || sortOrder > 1000) {
    throw Object.assign(new Error('Порядок показа должен быть целым числом от -1000 до 1000'), { status: 400 });
  }
  if (typeof active !== 'boolean') throw Object.assign(new Error('Статус объявления должен быть логическим значением'), { status: 400 });
  return {
    title,
    description,
    imageUrl: parseUrl(body.imageUrl, false, 'Изображение'),
    targetUrl: parseUrl(body.targetUrl, true, 'Ссылка перехода'),
    placement,
    sortOrder,
    active
  };
}
function presentAdvertisement(row) {
  return {
    id: Number(row.id),
    title: row.title,
    description: row.description,
    imageUrl: row.image_url,
    targetUrl: row.target_url,
    placement: row.placement,
    active: Number(row.active) === 1,
    sortOrder: Number(row.sort_order),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at)
  };
}

// Enforce restrictions using the session creation timestamp stored by the server.
// Client-provided timestamps and 2FA state never shorten these waiting periods.
function requireSessionAge(user, minimumAgeMs, message) {
  requireAuth(user);
  if (user.root_session_id && user.session_id === user.root_session_id) return;
  const createdAt = Number(user.session_created_at);
  if (!Number.isFinite(createdAt) || createdAt <= 0) {
    throw Object.assign(new Error('Не удалось проверить возраст сессии. Повторите вход.'), { status: 403 });
  }
  const remainingMs = minimumAgeMs - (Date.now() - createdAt);
  if (remainingMs > 0) {
    const remainingMinutes = Math.ceil(remainingMs / 60000);
    throw Object.assign(new Error(`${message} Осталось примерно ${remainingMinutes} мин.`), { status: 403 });
  }
}
function validateWallet(value, network) {
  const wallet = String(value || '').trim();
  if (!wallet || wallet.length > 128) return false;
  if (network === 'ETH' || network === 'BNB' || network === 'BASE') return /^0x[a-fA-F0-9]{40}$/.test(wallet);
  if (network === 'TRX') return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(wallet);
  if (network === 'TON') return /^(?:[UE]Q[A-Za-z0-9_-]{46}|0:[a-fA-F0-9]{64})$/.test(wallet);
  if (network === 'SOL') {
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) return false;
    const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    let n = 0n;
    for (const ch of wallet) { const d = alphabet.indexOf(ch); if (d < 0) return false; n = n * 58n + BigInt(d); }
    let bytes = 0; while (n > 0n) { n >>= 8n; bytes++; }
    for (const ch of wallet) { if (ch !== '1') break; bytes++; }
    return bytes === 32;
  }
  return false;
}
function parseAiProductFile(raw) {
  if (raw == null) return null;
  if (!raw || typeof raw !== 'object') throw Object.assign(new Error('Некорректный файл ИИ-продукта'), { status: 400 });
  const rawName = String(raw.name || '').split(String.fromCharCode(92)).join('/');
  const fileName = path.basename(rawName).replaceAll(String.fromCharCode(13), '').replaceAll(String.fromCharCode(10), '').replaceAll('"', '').slice(0, 120);
  const ext = path.extname(fileName).toLowerCase();
  if (!fileName || !['.txt', '.md'].includes(ext)) throw Object.assign(new Error('Можно загрузить только текстовый файл .txt или .md'), { status: 400 });
  let encoded = String(raw.data || '');
  if (encoded.startsWith('data:')) { const commaIndex = encoded.indexOf(','); const header = commaIndex >= 0 ? encoded.slice(0, commaIndex) : ''; if (commaIndex < 0 || !header.toLowerCase().endsWith(';base64')) throw Object.assign(new Error('Файл должен быть обычным текстом в формате Base64'), { status: 400 }); encoded = encoded.slice(commaIndex + 1); }
  if (!encoded || encoded.length > 2800000) throw Object.assign(new Error('Файл повреждён или слишком большой'), { status: 400 });
  const buffer = Buffer.from(encoded, 'base64');
  if (!buffer.length || buffer.toString('base64') !== encoded) throw Object.assign(new Error('Файл повреждён или пустой'), { status: 400 });
  if (buffer.length > 2 * 1024 * 1024) throw Object.assign(new Error('Максимальный размер файла — 2 МБ'), { status: 413 });
  const decoded = buffer.toString('utf8');
  if (decoded.includes(String.fromCharCode(0)) || !Buffer.from(decoded, 'utf8').equals(buffer)) throw Object.assign(new Error('Файл должен быть обычным текстом в кодировке UTF-8'), { status: 400 });
  return { fileName, mimeType: 'text/plain; charset=utf-8', data: buffer, fileSize: buffer.length };
}
function aiProductFileInfo(productId) {
  const row = db.prepare('SELECT file_name AS fileName, length(data) AS fileSize FROM ai_product_files WHERE product_id=?').get(Number(productId));
  return row ? { fileName: row.fileName, fileSize: Number(row.fileSize) || 0 } : null;
}
function saveAiProductFile(productId, file) {
  db.prepare('INSERT INTO ai_product_files(product_id,file_name,mime_type,data,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(product_id) DO UPDATE SET file_name=excluded.file_name,mime_type=excluded.mime_type,data=excluded.data,updated_at=excluded.updated_at')
    .run(Number(productId), file.fileName, file.mimeType, file.data, Date.now());
}
function inlineProductImageBuffers(product) {
  const images = Array.isArray(product?.images) ? product.images : (product?.image ? [product.image] : []);
  const buffers = [];
  for (const value of images) {
    if (typeof value !== 'string' || !value.startsWith('data:')) continue;
    const match = value.match(/^data:image\/(?:jpeg|png|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/i);
    if (!match) continue;
    const buffer = Buffer.from(match[1], 'base64');
    if (buffer.length) buffers.push(buffer);
  }
  return buffers;
}

function normalizeProductImages(raw) {
  const supplied = Array.isArray(raw.images) && raw.images.length ? raw.images : (raw.image ? [raw.image] : []);
  if (supplied.length > 3) throw Object.assign(new Error('На одно объявление можно добавить не более трёх фотографий'), { status: 400 });
  const result = [];
  let totalImageBytes = 0;
  for (const item of supplied) {
    if (typeof item !== 'string') throw Object.assign(new Error('Некорректный формат фотографии'), { status: 400 });
    const value = item.trim();
    if (!value) continue;
    if (value.startsWith('data:')) {
      const match = value.match(/^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/i);
      if (!match) throw Object.assign(new Error('Фотографии должны быть JPG, PNG, WEBP или GIF'), { status: 400 });
      const bytes = Buffer.from(match[2], 'base64');
      if (!bytes.length || bytes.length > 2 * 1024 * 1024 || bytes.toString('base64').replace(/=+$/, '') !== match[2].replace(/=+$/, '')) {
        throw Object.assign(new Error('Размер одной фотографии должен быть не более 2 МБ'), { status: 400 });
      }
      totalImageBytes += bytes.length;
      if (totalImageBytes > 5 * 1024 * 1024) throw Object.assign(new Error('Общий размер фотографий не должен превышать 5 МБ'), { status: 400 });
      result.push(value);
    } else {
      let parsed;
      try { parsed = new URL(value); } catch { throw Object.assign(new Error('Ссылка на фотографию некорректна'), { status: 400 }); }
      if (!['http:', 'https:'].includes(parsed.protocol) || value.length > 2500) {
        throw Object.assign(new Error('Для фотографии используйте ссылку http:// или https:// длиной до 2500 символов'), { status: 400 });
      }
      result.push(value);
    }
  }
  return result;
}
function cleanProduct(raw, id, sellerId = OWNER_USER_ID, uploadedAiFileInfo = null) {
  if (!raw || typeof raw !== 'object') throw Object.assign(new Error('Некорректное объявление'), { status: 400 });
  const title = String(raw.title || '').trim().slice(0, 120);
  const serviceTitle = String(raw.serviceTitle || title).trim().slice(0, 80);
  const category = String(raw.category || 'other');
  const allowedServiceBrands = new Set(['antigravity','chatgpt','claude','claudecode','codexcode','cs2','cursor','deepseek','discord','eldenring','gemini','glm','grok','opencode','qwen','qwencode','steam','telegram','tencent','usdt','valorant','other']);
  const requestedServiceBrand = String(raw.serviceBrand || '').trim().toLowerCase();
  if (requestedServiceBrand && !allowedServiceBrands.has(requestedServiceBrand)) throw Object.assign(new Error('Выберите сервис из списка'), { status: 400 });
  const serviceBrand = ['stars','premium'].includes(raw.special) ? 'telegram' : requestedServiceBrand;
  const defaultPremiumPrices = { 3: 1290, 6: 1790, 12: 2990, 24: 5500 };
  let price = Number(raw.price);
  let telegramPricingFields = {};
  if (raw.special === 'premium') {
    if (category !== 'telegram') throw Object.assign(new Error('Telegram Premium должен оставаться в категории Telegram'), { status: 400 });
    const suppliedPrices = raw.premiumPrices && typeof raw.premiumPrices === 'object' ? raw.premiumPrices : {};
    const premiumPrices = {};
    for (const months of [3, 6, 12, 24]) {
      const amount = Number(suppliedPrices[months] ?? defaultPremiumPrices[months]);
      if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-7) {
        throw Object.assign(new Error('Укажите корректные цены Telegram Premium для всех сроков (до сотых)'), { status: 400 });
      }
      premiumPrices[months] = Math.round(amount * 100) / 100;
    }
    const suppliedGram = raw.premiumPricesGram && typeof raw.premiumPricesGram === 'object' ? raw.premiumPricesGram : {};
    const premiumPricesGram = {};
    for (const months of [3, 6, 12, 24]) {
      const rawAmount = suppliedGram[months];
      if (rawAmount == null || rawAmount === '') { premiumPricesGram[months] = null; continue; }
      const amount = Number(rawAmount);
      if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-7) {
        throw Object.assign(new Error('Цена Telegram Premium в GRAM должна быть положительной и указана до сотых'), { status: 400 });
      }
      premiumPricesGram[months] = Math.round(amount * 100) / 100;
    }
    price = Math.min(...Object.values(premiumPrices));
    telegramPricingFields = { premiumPrices, premiumPricesGram };
  } else if (raw.special === 'stars' && category !== 'telegram') {
    throw Object.assign(new Error('Telegram Stars должен оставаться в категории Telegram'), { status: 400 });
  }
  if (!title || !serviceTitle || !Number.isFinite(price) || price < 0 || price > 1_000_000_000 || Math.abs(price * 100 - Math.round(price * 100)) > 1e-7 || !['games', 'accounts', 'keys', 'telegram', 'crypto', 'ai', 'other'].includes(category)) {
    throw Object.assign(new Error('Проверьте название, категорию и цену: точность цен — до сотых'), { status: 400 });
  }
  if (raw.special === 'stars' && price <= 0) throw Object.assign(new Error('Цена одной Telegram Star должна быть больше нуля'), { status: 400 });
  const networks = [...new Set((Array.isArray(raw.networks) ? raw.networks : []).filter(n => NETWORKS.includes(n)))];
  const priceTon = raw.priceTon == null || raw.priceTon === '' ? null : Number(raw.priceTon);
  if (raw.special !== 'usdt' && priceTon !== null && (!Number.isFinite(priceTon) || priceTon < 0 || priceTon > 1_000_000_000 || Math.abs(priceTon * 100 - Math.round(priceTon * 100)) > 1e-7)) {
    throw Object.assign(new Error('Цена в GRAM должна быть числом с точностью до сотых'), { status: 400 });
  }
  if (raw.special === 'usdt' && category !== 'crypto') throw Object.assign(new Error('Объявление обмена USDT должно оставаться в категории «Крипто»'), { status: 400 });
  if (category === 'crypto' && networks.length === 0) throw Object.assign(new Error('Для крипто-объявления выберите хотя бы одну сеть'), { status: 400 });
  if (category === 'crypto' && raw.special !== 'usdt' && !(priceTon > 0)) throw Object.assign(new Error('Укажите цену в GRAM больше нуля'), { status: 400 });
  let aiFields = {};
  if (category === 'ai') {
    const aiTariff = String(raw.aiTariff || '').trim().toUpperCase();
    const aiModel = String(raw.aiModel || '').trim().slice(0, 80);
    if (!aiModel) throw Object.assign(new Error('Укажите модель ИИ, для которой предназначен продукт'), { status: 400 });
    if (!['FREE', 'PRO', 'MAX'].includes(aiTariff)) throw Object.assign(new Error('Выберите тариф FREE, PRO или MAX'), { status: 400 });
    if (aiTariff === 'FREE' && price !== 0) throw Object.assign(new Error('Для тарифа FREE цена должна быть 0 ₽'), { status: 400 });
    if ((aiTariff === 'PRO' || aiTariff === 'MAX') && price <= 0) throw Object.assign(new Error('Для тарифов PRO и MAX укажите цену больше 0 ₽'), { status: 400 });
    const fileInfo = uploadedAiFileInfo || aiProductFileInfo(id);
    if (raw.active !== false && !fileInfo) throw Object.assign(new Error('Для публикации ИИ-продукта загрузите текстовый файл .txt или .md'), { status: 400 });
    aiFields = { aiTariff, aiModel, aiHasFile: Boolean(fileInfo), aiFileName: fileInfo ? fileInfo.fileName : '', aiFileSize: fileInfo ? Number(fileInfo.fileSize) || 0 : 0 };
  }
  let exchangeConfig = {};
  if (raw.special === 'usdt') {
    const exchangeMinUsd = Number(raw.exchangeMinUsd ?? 500), exchangeBaseTon = Number(raw.exchangeBaseTon ?? 2.5), exchangeRateTon = Number(raw.exchangeRateTon ?? 0.005);
    const minimumGram = Math.round((exchangeBaseTon + exchangeRateTon * exchangeMinUsd) * 100) / 100;
    if (!Number.isSafeInteger(exchangeMinUsd) || exchangeMinUsd < 1 || exchangeMinUsd > 1000000 || !Number.isFinite(exchangeBaseTon) || exchangeBaseTon < 0 || exchangeBaseTon > 1000000 || Math.round(exchangeBaseTon * 100) !== exchangeBaseTon * 100 || !Number.isFinite(exchangeRateTon) || exchangeRateTon < 0.000001 || exchangeRateTon > 1000 || Math.round(exchangeRateTon * 1000000) !== exchangeRateTon * 1000000 || !Number.isFinite(minimumGram) || minimumGram <= 0) throw Object.assign(new Error('Проверьте параметры обмена: минимум USDT — целое число, базовая оплата GRAM — до 2 знаков, курс — до 6 знаков; минимальная оплата должна быть больше нуля.'), { status: 400 });
    exchangeConfig = { exchangeEnabled: raw.exchangeEnabled !== false, exchangeMinUsd, exchangeBaseTon, exchangeRateTon };
  }
  const images = normalizeProductImages(raw);
  const image = images[0] || '';
  const product = { ...raw, ...exchangeConfig, ...aiFields, ...telegramPricingFields, id, sellerId: resolveProductSellerId(sellerId), title, serviceTitle, serviceBrand, price, priceTon, category, networks: category === 'crypto' ? networks : [], active: raw.active !== false, description: String(raw.description || '').slice(0, 4000), image, images };
  if (category !== 'ai') { delete product.aiTariff; delete product.aiModel; delete product.aiHasFile; delete product.aiFileName; delete product.aiFileSize; }
  delete product.sellerLabel;
  return product;
}
function getProduct(id) {
  const row = db.prepare('SELECT data FROM products WHERE id=?').get(Number(id));
  return row ? JSON.parse(row.data) : null;
}
function saveProduct(product) {
  db.prepare('INSERT INTO products(id,data,updated_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at')
    .run(product.id, JSON.stringify(product), Date.now());
}
// Seller reputation and product liquidity are derived only from completed orders
// and verified-purchase reviews; no client-supplied rating fields are trusted.
function sellerMarketplaceSnapshot() {
  const profiles = new Map();
  const listingRows = db.prepare(`SELECT COALESCE(CAST(json_extract(data,'$.sellerId') AS INTEGER),?) AS sellerId,COUNT(*) AS listingCount
    FROM products GROUP BY sellerId`).all(OWNER_USER_ID);
  const reviewRows = db.prepare(`SELECT COALESCE(CAST(json_extract(p.data,'$.sellerId') AS INTEGER),?) AS sellerId,
      COUNT(r.id) AS reviewCount,ROUND(AVG(r.rating),2) AS averageRating
    FROM products p LEFT JOIN product_reviews r ON r.product_id=p.id
    GROUP BY sellerId`).all(OWNER_USER_ID);
  const salesRows = db.prepare(`SELECT COALESCE(CAST(json_extract(data,'$.sellerId') AS INTEGER),?) AS sellerId,COUNT(*) AS salesCount
    FROM orders WHERE (json_extract(data,'$.type')='service' AND json_extract(data,'$.status')='completed')
      OR (json_extract(data,'$.type')='crypto_product' AND json_extract(data,'$.status')='usdt_sent')
      OR (json_extract(data,'$.type')='escrow' AND json_extract(data,'$.status')='completed')
    GROUP BY sellerId`).all(OWNER_USER_ID);
  const demandRows = db.prepare(`SELECT CAST(json_extract(data,'$.productId') AS INTEGER) AS productId,
      COUNT(*) AS demandCount,
      SUM(CASE WHEN (json_extract(data,'$.type')='service' AND json_extract(data,'$.status')='completed')
        OR (json_extract(data,'$.type')='crypto_product' AND json_extract(data,'$.status')='usdt_sent')
        OR (json_extract(data,'$.type')='escrow' AND json_extract(data,'$.status')='completed') THEN 1 ELSE 0 END) AS salesCount
    FROM orders WHERE (json_extract(data,'$.type')='service' AND json_extract(data,'$.status') IN ('new','completed'))
      OR (json_extract(data,'$.type')='crypto_product' AND json_extract(data,'$.status') IN ('awaiting_payment','paid','usdt_sent'))
      OR (json_extract(data,'$.type')='escrow' AND json_extract(data,'$.status') IN ('awaiting_payment','paid','completed'))
    GROUP BY productId`).all();
  const reviewMap = new Map(reviewRows.map(row=>[Number(row.sellerId),row]));
  const salesMap = new Map(salesRows.map(row=>[Number(row.sellerId),Number(row.salesCount)||0]));
  const listingMap = new Map(listingRows.map(row=>[Number(row.sellerId),Number(row.listingCount)||0]));
  const sellerIds = new Set([...listingMap.keys(), ...reviewMap.keys(), ...salesMap.keys()]);
  for (const sellerId of sellerIds) {
    const reviews=reviewMap.get(sellerId);
    const reviewCount=Number(reviews?.reviewCount)||0,averageRating=Number(reviews?.averageRating)||0;
    const salesCount=salesMap.get(sellerId)||0;
    let level='beginner',levelLabel='Новичок',listingLimit=3,priority=1;
    if(sellerId===OWNER_USER_ID){level='owner';levelLabel='Владелец';listingLimit=null;priority=4;}
    else if(salesCount>=10&&reviewCount>=5&&averageRating>=4.7){level='top';levelLabel='Топ-продавец';listingLimit=30;priority=3;}
    else if(salesCount>=3&&reviewCount>=2&&averageRating>=4.5){level='trusted';levelLabel='Надёжный продавец';listingLimit=10;priority=2;}
    profiles.set(sellerId,{sellerId,level,levelLabel,listingLimit,priority,listingCount:listingMap.get(sellerId)||0,
      salesCount,reviewCount,averageRating});
  }
  const productActivity=new Map(demandRows.map(row=>[Number(row.productId),{
    demandCount:Number(row.demandCount)||0,salesCount:Number(row.salesCount)||0
  }]));
  return {profiles,productActivity};
}
function sellerProfileFor(sellerId,snapshot=sellerMarketplaceSnapshot()) {
  const id=Number(sellerId),existing=snapshot.profiles.get(id);
  if(existing)return existing;
  if(id===OWNER_USER_ID)return {sellerId:id,level:'owner',levelLabel:'Владелец',listingLimit:null,priority:4,listingCount:0,salesCount:0,reviewCount:0,averageRating:0};
  return {sellerId:id,level:'beginner',levelLabel:'Новичок',listingLimit:3,priority:1,listingCount:0,salesCount:0,reviewCount:0,averageRating:0};
}
function catalogProducts(products) {
  const snapshot=sellerMarketplaceSnapshot();
  return products.map(product=>{
    const profile=sellerProfileFor(product.sellerId,snapshot),activity=snapshot.productActivity.get(Number(product.id))||{demandCount:0,salesCount:0};
    return {...product,sellerLevel:profile.level,sellerLevelLabel:profile.levelLabel,
      sellerRating:profile.averageRating,sellerReviewCount:profile.reviewCount,sellerSalesCount:profile.salesCount,
      sellerListingCount:profile.listingCount,sellerListingLimit:profile.listingLimit,
      productSalesCount:activity.salesCount,productDemandCount:activity.demandCount,
      sellerPriority:profile.priority};
  }).sort((a,b)=>b.sellerPriority-a.sellerPriority||b.sellerRating-a.sellerRating||
    b.productSalesCount-a.productSalesCount||b.sellerReviewCount-a.sellerReviewCount||
    b.productDemandCount-a.productDemandCount||b.id-a.id);
}
function listProducts(includeHidden = false, ownerId = null) {
  const rows = db.prepare('SELECT data FROM products ORDER BY id ASC').all();
  return rows.map(r => presentProduct(JSON.parse(r.data)))
    .filter(p => (includeHidden || p.active) && (ownerId == null || Number(p.sellerId) === Number(ownerId)));
}
function getTonAddress() {
  return db.prepare('SELECT value FROM settings WHERE key=?').get('tonAddress')?.value || DEFAULT_TON_ADDRESS;
}
const DEPOSIT_NETWORKS = ['SOL', 'ETH', 'BNB', 'TRX', 'TON', 'BASE'];
const DEPOSIT_ASSETS = ['USDT', 'USDC', 'GRAM', 'TON', 'SOL', 'ETH', 'BNB', 'TRX'];
const OFFICIAL_TOKEN_CONTRACTS = Object.freeze({
  'TON:USDT': { address: 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs', decimals: 6 },
  'SOL:USDT': { address: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', decimals: 6 },
  'SOL:USDC': { address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6 },
  'TRX:USDT': { address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', decimals: 6 },
  'ETH:USDT': { address: '0xdac17f958d2ee523a2206206994597c13d831ec7', decimals: 6 },
  'ETH:USDC': { address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6 },
  'BASE:USDC': { address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 }
});
function officialTokenConfigMatches(network, asset, address, decimals) {
  const expected = OFFICIAL_TOKEN_CONTRACTS[network + ':' + asset];
  if (!expected || Number(decimals) !== expected.decimals) return false;
  const actual = String(address || '').trim();
  if (network === 'TON') return canonicalTonAddress(actual) === canonicalTonAddress(expected.address);
  if (network === 'TRX') return tronBase58ToHex(actual) === tronBase58ToHex(expected.address);
  if (network === 'SOL') return actual === expected.address;
  return actual.toLowerCase() === expected.address.toLowerCase();
}
function depositAssetDecimals(network, asset) {
  if ((network === 'TON' && (asset === 'GRAM' || asset === 'TON')) || asset === 'SOL') return 9;
  if (asset === 'ETH' || asset === 'BNB') return 18;
  if (asset === 'TRX') return 6;
  if (asset === 'USDT' || asset === 'USDC') return OFFICIAL_TOKEN_CONTRACTS[network + ':' + asset]?.decimals ?? (() => { throw Object.assign(new Error('Этот токен официально не поддерживается в выбранной сети'), { status: 400 }); })();
  throw Object.assign(new Error('Точность этого актива пока не настроена'), { status: 400 });
}
function decimalAmountToAtomic(value, decimals) {
  const match = normalizeDecimalInput(value).match(/^(0|[1-9][0-9]{0,11})(?:\.([0-9]{1,18}))?$/);
  if (!match || (match[2] || '').length > decimals) throw Object.assign(new Error('Сумма содержит слишком много знаков после запятой для этого актива'), { status: 400 });
  const scale = 10n ** BigInt(decimals);
  const fraction = (match[2] || '').padEnd(decimals, '0');
  return BigInt(match[1]) * scale + BigInt(fraction || '0');
}
function atomicToDecimal(value, decimals) {
  const scale = 10n ** BigInt(decimals);
  const whole = value / scale;
  const fraction = (value % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return fraction ? whole.toString() + '.' + fraction : whole.toString();
}
function createUniqueDepositPaymentAmount(network, asset, walletAddress, requestedAmount, decimalsOverride = null) {
  const decimals = Number.isInteger(decimalsOverride) && decimalsOverride >= 0 && decimalsOverride <= 18 ? decimalsOverride : depositAssetDecimals(network, asset);
  const baseAtomic = decimalAmountToAtomic(requestedAmount, decimals);
  // TON and Solana use a per-request memo; only networks without memo receive a random amount suffix.
  if (network === 'TON' || network === 'SOL') return atomicToDecimal(baseAtomic, decimals);
  // The random increment is strictly below 0.001 units at every supported precision.
  if (decimals < 4) throw Object.assign(new Error('Для сети без memo у токена должно быть не менее 4 знаков после запятой.'), { status: 400 });
  for (let attempt = 0; attempt < 64; attempt++) {
    const increment = randomIncrementAtomic(decimals);
    const paymentAmount = atomicToDecimal(baseAtomic + increment, decimals);
    const exists = db.prepare('SELECT 1 FROM deposit_requests WHERE network=? AND asset=? AND wallet_address=? AND payment_amount=? LIMIT 1')
      .get(network, asset, walletAddress, paymentAmount);
    if (!exists) return paymentAmount;
  }
  throw Object.assign(new Error('Не удалось подобрать свободную уникальную сумму. Попробуйте создать заявку ещё раз.'), { status: 409 });
}
function normalizeDepositTxHash(network, rawValue) {
  const raw = String(rawValue || '').trim();
  if (network === 'TON') {
    if (/^[a-f0-9]{64}$/i.test(raw)) return raw.toLowerCase();
    if (!/^[A-Za-z0-9_+/-]{43}=?$/.test(raw)) throw Object.assign(new Error('Укажите корректный TON transaction hash'), { status: 400 });
    const base64 = raw.replace(/-/g, '+').replace(/_/g, '/') + (raw.endsWith('=') ? '' : '=');
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length !== 32) throw Object.assign(new Error('Укажите корректный TON transaction hash'), { status: 400 });
    return bytes.toString('hex');
  }
  if (['ETH','BNB','BASE','TRX'].includes(network)) {
    if (!/^(?:0x)?[a-f0-9]{64}$/i.test(raw)) throw Object.assign(new Error('Укажите корректный хэш транзакции для выбранной сети'), { status: 400 });
    return raw.replace(/^0x/i, '').toLowerCase();
  }
  if (network === 'SOL') {
    if (!/^[1-9A-HJ-NP-Za-km-z]{80,100}$/.test(raw)) throw Object.assign(new Error('Укажите корректную подпись транзакции Solana'), { status: 400 });
    return raw;
  }
  if (raw.length < 32 || raw.length > 160 || !/^[A-Za-z0-9_+\/-]+={0,2}$/.test(raw)) {
    throw Object.assign(new Error('Проверьте хэш транзакции'), { status: 400 });
  }
  return raw;
}
function getDepositWallets() {
  const raw = db.prepare('SELECT value FROM settings WHERE key=?').get('depositWallets')?.value;
  if (!raw) return [{ network: 'TON', asset: 'GRAM', address: getTonAddress(), enabled: true }];
  try {
    const wallets = JSON.parse(raw);
    return Array.isArray(wallets) ? wallets : [];
  } catch { return []; }
}
function canonicalTonAddress(value) {
  const raw = String(value || '').trim();
  const rawMatch = raw.match(/^(-?\d+):([a-f0-9]{64})$/i);
  if (rawMatch) return Number(rawMatch[1]) + ':' + rawMatch[2].toLowerCase();
  const encoded = raw.replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]{48}$/.test(encoded)) return null;
  let bytes;
  try { bytes = Buffer.from(encoded, 'base64'); } catch { return null; }
  if (bytes.length !== 36) return null;
  let crc = 0;
  for (const byte of bytes.subarray(0, 34)) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  if (bytes[34] !== (crc >> 8) || bytes[35] !== (crc & 0xff)) return null;
  const workchain = bytes[1] > 127 ? bytes[1] - 256 : bytes[1];
  return workchain + ':' + bytes.subarray(2, 34).toString('hex');
}
async function tronRpcCall(method, body) {
  const endpoint = String(process.env.TRON_RPC_URL || 'https://api.trongrid.io').trim().replace(/\/+$/, '');
  if (!/^https:\/\//i.test(endpoint)) throw Object.assign(new Error('TRON_RPC_URL должен использовать HTTPS'), { status: 503 });
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (process.env.TRON_API_KEY) headers['TRON-PRO-API-KEY'] = process.env.TRON_API_KEY;
  const response = await fetch(endpoint + '/wallet/' + method, {
    method: 'POST',
    headers,
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw Object.assign(new Error(`TRON RPC вернул HTTP ${response.status}`), { status: 502 });
  const payload = await response.json();
  if (payload?.Error || payload?.error) throw Object.assign(new Error('TRON RPC: ' + String(payload.Error || payload.error.message || 'ошибка провайдера')), { status: 502 });
  return payload;
}

async function verifyTronDeposit(depositId, userId) {
  const deposit = db.prepare(`SELECT id,user_id,network,asset,wallet_address,amount,payment_amount,memo,status,tx_hash,created_at,token_address,asset_decimals
    FROM deposit_requests WHERE id=? AND user_id=?`).get(depositId, userId);
  if (!deposit) throw Object.assign(new Error('Заявка не найдена'), { status: 404 });
  if (deposit.status === 'verified') return { verified: true, credited: true, status: 'verified' };
  if (deposit.status !== 'pending_verification' || !deposit.tx_hash) {
    throw Object.assign(new Error('Заявка ещё не ожидает проверки транзакции'), { status: 409 });
  }
  if (deposit.network !== 'TRX' || !['TRX','USDT','USDC'].includes(deposit.asset)) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'Автопроверка этой сети и актива ещё не подключена.' };
  }
  if (!tronBase58ToHex(deposit.wallet_address)
      || (deposit.asset !== 'TRX' && (!tronBase58ToHex(deposit.token_address)
        || !Number.isInteger(Number(deposit.asset_decimals))
        || Number(deposit.asset_decimals) < 0 || Number(deposit.asset_decimals) > 18))) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'Для TRON-заявки не настроены корректные адрес получателя, TRC-20 contract или decimals. Средства не зачислены.' };
  }

  const [transaction, info, currentBlock] = await Promise.all([
    tronRpcCall('gettransactionbyid', { value: deposit.tx_hash }),
    tronRpcCall('gettransactioninfobyid', { value: deposit.tx_hash }),
    tronRpcCall('getnowblock', {})
  ]);
  const latestBlock = currentBlock?.block_header?.raw_data?.number;
  if (!transaction?.txID || !info?.blockNumber || !Number.isSafeInteger(Number(latestBlock))) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'Транзакция TRON ещё не найдена или не получила блок. Средства не зачислены.' };
  }
  const rawCheck = verifyTronTransaction(transaction, info, latestBlock, deposit);
  if (!rawCheck.verified) {
    return {
      verified: false,
      credited: false,
      status: 'pending_verification',
      message: rawCheck.reason === 'not_enough_confirmations'
        ? 'Платёж найден, ожидается подтверждение блоков TRON. Средства пока не зачислены.'
        : 'В TRON не подтверждены точный перевод, TRC-20 contract, получатель и сумма этой заявки. Средства не зачислены.'
    };
  }

  const decimals = deposit.asset === 'TRX' ? 6 : Number(deposit.asset_decimals);
  db.exec('BEGIN IMMEDIATE;');
  try {
    const current = db.prepare(`SELECT status,tx_hash,payment_amount,amount,wallet_address,created_at,token_address,asset_decimals
      FROM deposit_requests WHERE id=? AND user_id=?`).get(deposit.id, userId);
    if (!current) throw new Error('Deposit disappeared during verification');
    if (current.status === 'verified') {
      db.exec('COMMIT;');
      return { verified: true, credited: true, status: 'verified' };
    }
    if (current.status !== 'pending_verification' || current.tx_hash !== deposit.tx_hash
        || current.wallet_address !== deposit.wallet_address
        || Number(current.created_at) !== Number(deposit.created_at)
        || current.token_address !== deposit.token_address
        || Number(current.asset_decimals) !== Number(deposit.asset_decimals)
        || String(current.payment_amount || current.amount) !== String(deposit.payment_amount || deposit.amount)) {
      db.exec('ROLLBACK;');
      return { verified: false, credited: false, status: current.status, message: 'Данные заявки изменились во время проверки. Обновите историю.' };
    }
    const existingLedger = db.prepare("SELECT id FROM balance_ledger WHERE entry_type='deposit' AND reference_id=?").get(deposit.id);
    if (existingLedger) throw new Error('Deposit ledger exists before verified status');
    const amountAtomic = decimalAmountToAtomic(String(current.payment_amount || current.amount), decimals);
    const balanceAtomic = canonicalBalanceAtomic(amountAtomic, decimals);
    const balance = db.prepare('SELECT amount_atomic FROM account_balances WHERE user_id=? AND asset=?').get(userId, deposit.asset);
    const nextBalance = BigInt(balance?.amount_atomic || '0') + balanceAtomic;
    const now = Date.now();
    db.prepare(`INSERT INTO balance_ledger(user_id,asset,amount_atomic,entry_type,reference_id,amount_decimals,created_at)
      VALUES(?,?,?,?,?,?,?)`).run(userId, deposit.asset, amountAtomic.toString(), 'deposit', deposit.id, decimals, now);
    db.prepare(`INSERT INTO account_balances(user_id,asset,amount_atomic,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(user_id,asset) DO UPDATE SET amount_atomic=excluded.amount_atomic,updated_at=excluded.updated_at`)
      .run(userId, deposit.asset, nextBalance.toString(), now);
    const changed = db.prepare("UPDATE deposit_requests SET status='verified',verified_at=? WHERE id=? AND user_id=? AND status='pending_verification' AND tx_hash=?")
      .run(now, deposit.id, userId, deposit.tx_hash);
    if (Number(changed.changes) !== 1) throw new Error('Deposit status transition conflict');
    db.exec('COMMIT;');
    return {
      verified: true,
      credited: true,
      status: 'verified',
      creditedAmount: atomicToDecimal(amountAtomic, decimals),
      asset: deposit.asset,
      transactionHash: deposit.tx_hash,
      confirmations: rawCheck.confirmations
    };
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch {}
    throw error;
  }
}

const EVM_RPC_DEFAULTS = {
  ETH: 'https://cloudflare-eth.com',
  BNB: 'https://bsc-dataseed.binance.org',
  BASE: 'https://mainnet.base.org'
};
const EVM_RPC_ENV = { ETH: 'ETH_RPC_URL', BNB: 'BNB_RPC_URL', BASE: 'BASE_RPC_URL' };

async function evmRpcCall(network, method, params) {
  const endpoint = String(process.env[EVM_RPC_ENV[network]] || EVM_RPC_DEFAULTS[network] || '').trim();
  if (!/^https:\/\//i.test(endpoint)) throw Object.assign(new Error('Для EVM RPC требуется HTTPS URL'), { status: 503 });
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw Object.assign(new Error(`RPC ${network} вернул HTTP ${response.status}`), { status: 502 });
  const payload = await response.json();
  if (payload?.error) throw Object.assign(new Error(`RPC ${network}: ` + String(payload.error.message || 'ошибка провайдера')), { status: 502 });
  return payload?.result ?? null;
}

async function verifyEvmDeposit(depositId, userId) {
  const deposit = db.prepare(`SELECT id,user_id,network,asset,wallet_address,amount,payment_amount,memo,status,tx_hash,created_at,token_address,asset_decimals
    FROM deposit_requests WHERE id=? AND user_id=?`).get(depositId, userId);
  if (!deposit) throw Object.assign(new Error('Заявка не найдена'), { status: 404 });
  if (deposit.status === 'verified') return { verified: true, credited: true, status: 'verified' };
  if (deposit.status !== 'pending_verification' || !deposit.tx_hash) {
    throw Object.assign(new Error('Заявка ещё не ожидает проверки транзакции'), { status: 409 });
  }
  const nativeAsset = (deposit.network === 'ETH' && deposit.asset === 'ETH')
    || (deposit.network === 'BNB' && deposit.asset === 'BNB')
    || (deposit.network === 'BASE' && deposit.asset === 'ETH');
  const tokenAsset = ['USDT','USDC'].includes(deposit.asset);
  if (!EVM_RPC_DEFAULTS[deposit.network] || (!nativeAsset && !tokenAsset)) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'Автопроверка этой сети и актива ещё не подключена.' };
  }
  if (!validateWallet(deposit.wallet_address, deposit.network)
      || (tokenAsset && (!validateWallet(deposit.token_address, deposit.network)
        || !Number.isInteger(Number(deposit.asset_decimals))
        || Number(deposit.asset_decimals) < 0 || Number(deposit.asset_decimals) > 18))) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'Для EVM-заявки не настроены корректный адрес получателя, token contract или decimals. Средства не зачислены.' };
  }

  const rpcHash = '0x' + deposit.tx_hash;
  const [chainId, transaction, receipt] = await Promise.all([
    evmRpcCall(deposit.network, 'eth_chainId', []),
    evmRpcCall(deposit.network, 'eth_getTransactionByHash', [rpcHash]),
    evmRpcCall(deposit.network, 'eth_getTransactionReceipt', [rpcHash])
  ]);
  if (!transaction || !receipt || !receipt.blockNumber) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'Транзакция EVM ещё не включена в блок. Средства не зачислены.' };
  }
  const [latestBlock, block] = await Promise.all([
    evmRpcCall(deposit.network, 'eth_blockNumber', []),
    evmRpcCall(deposit.network, 'eth_getBlockByNumber', [receipt.blockNumber, false])
  ]);
  if (!latestBlock || !block) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'Провайдер пока не вернул данные блока. Средства не зачислены.' };
  }
  const rawCheck = verifyEvmTransaction({ chainId, transaction, receipt, latestBlock, block }, deposit);
  if (!rawCheck.verified) {
    return {
      verified: false,
      credited: false,
      status: 'pending_verification',
      message: rawCheck.reason === 'not_enough_confirmations'
        ? 'Платёж найден, ожидается необходимое число подтверждений сети. Средства пока не зачислены.'
        : 'В блокчейне не подтверждены точная сеть, контракт, адрес получателя и сумма этой заявки. Средства не зачислены.'
    };
  }

  const decimals = nativeAsset ? 18 : Number(deposit.asset_decimals);
  db.exec('BEGIN IMMEDIATE;');
  try {
    const current = db.prepare(`SELECT status,tx_hash,payment_amount,amount,wallet_address,created_at,token_address,asset_decimals
      FROM deposit_requests WHERE id=? AND user_id=?`).get(deposit.id, userId);
    if (!current) throw new Error('Deposit disappeared during verification');
    if (current.status === 'verified') {
      db.exec('COMMIT;');
      return { verified: true, credited: true, status: 'verified' };
    }
    if (current.status !== 'pending_verification' || current.tx_hash !== deposit.tx_hash
        || current.wallet_address !== deposit.wallet_address
        || Number(current.created_at) !== Number(deposit.created_at)
        || current.token_address !== deposit.token_address
        || Number(current.asset_decimals) !== Number(deposit.asset_decimals)
        || String(current.payment_amount || current.amount) !== String(deposit.payment_amount || deposit.amount)) {
      db.exec('ROLLBACK;');
      return { verified: false, credited: false, status: current.status, message: 'Данные заявки изменились во время проверки. Обновите историю.' };
    }
    const existingLedger = db.prepare("SELECT id FROM balance_ledger WHERE entry_type='deposit' AND reference_id=?").get(deposit.id);
    if (existingLedger) throw new Error('Deposit ledger exists before verified status');
    const amountAtomic = decimalAmountToAtomic(String(current.payment_amount || current.amount), decimals);
    const balanceAtomic = canonicalBalanceAtomic(amountAtomic, decimals);
    const balance = db.prepare('SELECT amount_atomic FROM account_balances WHERE user_id=? AND asset=?').get(userId, deposit.asset);
    const nextBalance = BigInt(balance?.amount_atomic || '0') + balanceAtomic;
    const now = Date.now();
    db.prepare(`INSERT INTO balance_ledger(user_id,asset,amount_atomic,entry_type,reference_id,amount_decimals,created_at)
      VALUES(?,?,?,?,?,?,?)`).run(userId, deposit.asset, amountAtomic.toString(), 'deposit', deposit.id, decimals, now);
    db.prepare(`INSERT INTO account_balances(user_id,asset,amount_atomic,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(user_id,asset) DO UPDATE SET amount_atomic=excluded.amount_atomic,updated_at=excluded.updated_at`)
      .run(userId, deposit.asset, nextBalance.toString(), now);
    const changed = db.prepare("UPDATE deposit_requests SET status='verified',verified_at=? WHERE id=? AND user_id=? AND status='pending_verification' AND tx_hash=?")
      .run(now, deposit.id, userId, deposit.tx_hash);
    if (Number(changed.changes) !== 1) throw new Error('Deposit status transition conflict');
    db.exec('COMMIT;');
    return {
      verified: true,
      credited: true,
      status: 'verified',
      creditedAmount: atomicToDecimal(amountAtomic, decimals),
      asset: deposit.asset,
      transactionHash: deposit.tx_hash,
      confirmations: rawCheck.confirmations
    };
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch {}
    throw error;
  }
}

async function solanaRpcCall(method, params) {
  const endpoint = String(process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com').trim();
  if (!/^https:\/\//i.test(endpoint)) throw Object.assign(new Error('SOLANA_RPC_URL должен использовать HTTPS'), { status: 503 });
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw Object.assign(new Error(`Solana RPC вернул HTTP ${response.status}`), { status: 502 });
  const payload = await response.json();
  if (payload?.error) throw Object.assign(new Error('Solana RPC: ' + String(payload.error.message || 'ошибка провайдера')), { status: 502 });
  return payload?.result ?? null;
}

async function verifySolanaDeposit(depositId, userId) {
  const deposit = db.prepare(`SELECT id,user_id,network,asset,wallet_address,amount,payment_amount,memo,status,tx_hash,created_at,token_address,asset_decimals
    FROM deposit_requests WHERE id=? AND user_id=?`).get(depositId, userId);
  if (!deposit) throw Object.assign(new Error('Заявка не найдена'), { status: 404 });
  if (deposit.status === 'verified') return { verified: true, credited: true, status: 'verified' };
  if (deposit.status !== 'pending_verification' || !deposit.tx_hash) {
    throw Object.assign(new Error('Заявка ещё не ожидает проверки транзакции'), { status: 409 });
  }
  if (deposit.network !== 'SOL' || !['SOL','USDT','USDC'].includes(deposit.asset)) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'Автопроверка этой сети и актива ещё не подключена.' };
  }
  if (!validateWallet(deposit.wallet_address, 'SOL')) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'В заявке указан некорректный адрес кошелька Solana. Средства не зачислены.' };
  }
  if (deposit.asset !== 'SOL' && (!validateWallet(deposit.token_address, 'SOL')
      || !Number.isInteger(Number(deposit.asset_decimals))
      || Number(deposit.asset_decimals) < 0 || Number(deposit.asset_decimals) > 18)) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'Для SPL-токена не настроены корректный mint и точность. Средства не зачислены.' };
  }

  const statusResult = await solanaRpcCall('getSignatureStatuses', [[deposit.tx_hash], { searchTransactionHistory: true }]);
  const transactionResult = await solanaRpcCall('getTransaction', [deposit.tx_hash, {
    encoding: 'jsonParsed',
    commitment: 'finalized',
    maxSupportedTransactionVersion: 0
  }]);
  if (!transactionResult) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'Транзакция Solana ещё не найдена в финализированной истории. Средства не зачислены.' };
  }
  const rawCheck = verifySolanaTransaction(statusResult, transactionResult, deposit);
  if (!rawCheck.verified) {
    return {
      verified: false,
      credited: false,
      status: 'pending_verification',
      message: 'В финализированной транзакции Solana не подтверждены точный перевод на ваш адрес, mint токена и memo. Средства не зачислены.'
    };
  }

  const decimals = deposit.asset === 'SOL' ? 9 : Number(deposit.asset_decimals);
  db.exec('BEGIN IMMEDIATE;');
  try {
    const current = db.prepare(`SELECT status,tx_hash,payment_amount,amount,wallet_address,memo,created_at,token_address,asset_decimals
      FROM deposit_requests WHERE id=? AND user_id=?`).get(deposit.id, userId);
    if (!current) throw new Error('Deposit disappeared during verification');
    if (current.status === 'verified') {
      db.exec('COMMIT;');
      return { verified: true, credited: true, status: 'verified' };
    }
    if (current.status !== 'pending_verification' || current.tx_hash !== deposit.tx_hash
        || current.wallet_address !== deposit.wallet_address || current.memo !== deposit.memo
        || Number(current.created_at) !== Number(deposit.created_at)
        || current.token_address !== deposit.token_address
        || Number(current.asset_decimals) !== Number(deposit.asset_decimals)
        || String(current.payment_amount || current.amount) !== String(deposit.payment_amount || deposit.amount)) {
      db.exec('ROLLBACK;');
      return { verified: false, credited: false, status: current.status, message: 'Данные заявки изменились во время проверки. Обновите историю.' };
    }
    const existingLedger = db.prepare("SELECT id FROM balance_ledger WHERE entry_type='deposit' AND reference_id=?").get(deposit.id);
    if (existingLedger) throw new Error('Deposit ledger exists before verified status');
    const amountAtomic = decimalAmountToAtomic(String(current.payment_amount || current.amount), decimals);
    const balanceAtomic = canonicalBalanceAtomic(amountAtomic, decimals);
    const balance = db.prepare('SELECT amount_atomic FROM account_balances WHERE user_id=? AND asset=?').get(userId, deposit.asset);
    const nextBalance = BigInt(balance?.amount_atomic || '0') + balanceAtomic;
    const now = Date.now();
    db.prepare(`INSERT INTO balance_ledger(user_id,asset,amount_atomic,entry_type,reference_id,amount_decimals,created_at)
      VALUES(?,?,?,?,?,?,?)`).run(userId, deposit.asset, amountAtomic.toString(), 'deposit', deposit.id, decimals, now);
    db.prepare(`INSERT INTO account_balances(user_id,asset,amount_atomic,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(user_id,asset) DO UPDATE SET amount_atomic=excluded.amount_atomic,updated_at=excluded.updated_at`)
      .run(userId, deposit.asset, nextBalance.toString(), now);
    const changed = db.prepare("UPDATE deposit_requests SET status='verified',verified_at=? WHERE id=? AND user_id=? AND status='pending_verification' AND tx_hash=?")
      .run(now, deposit.id, userId, deposit.tx_hash);
    if (Number(changed.changes) !== 1) throw new Error('Deposit status transition conflict');
    db.exec('COMMIT;');
    return {
      verified: true,
      credited: true,
      status: 'verified',
      creditedAmount: atomicToDecimal(amountAtomic, decimals),
      asset: deposit.asset,
      transactionSignature: deposit.tx_hash
    };
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch {}
    throw error;
  }
}

async function verifyTonJettonDeposit(depositId, userId) {
  const deposit = db.prepare(`SELECT id,user_id,network,asset,wallet_address,amount,payment_amount,memo,status,tx_hash,created_at,token_address,asset_decimals
    FROM deposit_requests WHERE id=? AND user_id=?`).get(depositId, userId);
  if (!deposit) throw Object.assign(new Error('Заявка не найдена'), { status: 404 });
  if (deposit.status === 'verified') return { verified: true, credited: true, status: 'verified' };
  if (deposit.status !== 'pending_verification' || !deposit.tx_hash) {
    throw Object.assign(new Error('Заявка ещё не ожидает проверки транзакции'), { status: 409 });
  }
  if (deposit.network !== 'TON' || !['USDT','USDC'].includes(deposit.asset)) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'Автопроверка для этой пары сети и актива ещё не подключена.' };
  }

  const masterAddress = canonicalTonAddress(deposit.token_address || '');
  const ownerAddress = canonicalTonAddress(deposit.wallet_address || '');
  const decimals = Number(deposit.asset_decimals);
  if (!masterAddress || !ownerAddress || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'Для Jetton-заявки не настроены проверяемые master-контракт, кошелёк получателя или точность токена. Средства не зачислены.' };
  }

  const headers = { Accept: 'application/json' };
  if (process.env.TONAPI_TOKEN) headers.Authorization = 'Bearer ' + process.env.TONAPI_TOKEN;
  const methodUrl = `https://tonapi.io/v2/blockchain/accounts/${encodeURIComponent(masterAddress)}/methods/get_wallet_address?args=${encodeURIComponent(ownerAddress)}`;
  const methodResponse = await fetch(methodUrl, { headers, signal: AbortSignal.timeout(12000) });
  if (methodResponse.status === 404) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'Master-контракт пока не вернул Jetton-кошелёк получателя. Средства не зачислены.' };
  }
  if (!methodResponse.ok) throw Object.assign(new Error(`Провайдер GRAM вернул HTTP ${methodResponse.status} при проверке Jetton-кошелька`), { status: 502 });
  const methodResult = await methodResponse.json();
  if (methodResult?.success !== true || Number(methodResult.exit_code) !== 0 || !Array.isArray(methodResult.stack) || methodResult.stack.length !== 1) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'Не удалось достоверно получить Jetton-кошелёк из master-контракта. Средства не зачислены.' };
  }
  const jettonWalletAddress = decodeTonStackAddress(methodResult.stack[0]);
  if (!jettonWalletAddress) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'Ответ master-контракта не содержит проверяемый адрес Jetton-кошелька. Средства не зачислены.' };
  }

  const traceUrl = `https://tonapi.io/v2/traces/${encodeURIComponent(deposit.tx_hash)}`;
  const traceResponse = await fetch(traceUrl, { headers, signal: AbortSignal.timeout(12000) });
  if (traceResponse.status === 404) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'Транзакция пока не найдена в GRAM. Средства не зачислены; повторите проверку позже.' };
  }
  if (!traceResponse.ok) throw Object.assign(new Error(`Провайдер GRAM вернул HTTP ${traceResponse.status} при проверке Jetton-перевода`), { status: 502 });
  const payload = await traceResponse.json();
  const trace = normalizeTonApiTrace(payload);
  const rawCheck = verifyJettonNotificationTrace(trace, deposit, jettonWalletAddress, canonicalTonAddress);
  if (!rawCheck.verified) {
    return {
      verified: false,
      credited: false,
      status: 'pending_verification',
      message: 'В исходных транзакциях GRAM не подтверждены перевод нужного Jetton, master-кошелёк, сумма и memo. Средства не зачислены.'
    };
  }

  db.exec('BEGIN IMMEDIATE;');
  try {
    const current = db.prepare(`SELECT status,tx_hash,payment_amount,amount,wallet_address,memo,created_at,token_address,asset_decimals
      FROM deposit_requests WHERE id=? AND user_id=?`).get(deposit.id, userId);
    if (!current) throw new Error('Deposit disappeared during verification');
    if (current.status === 'verified') {
      db.exec('COMMIT;');
      return { verified: true, credited: true, status: 'verified' };
    }
    if (current.status !== 'pending_verification' || current.tx_hash !== deposit.tx_hash
        || current.wallet_address !== deposit.wallet_address || current.memo !== deposit.memo
        || Number(current.created_at) !== Number(deposit.created_at)
        || current.token_address !== deposit.token_address
        || Number(current.asset_decimals) !== decimals
        || String(current.payment_amount || current.amount) !== String(deposit.payment_amount || deposit.amount)) {
      db.exec('ROLLBACK;');
      return { verified: false, credited: false, status: current.status, message: 'Данные заявки изменились во время проверки. Обновите историю.' };
    }
    const existingLedger = db.prepare("SELECT id FROM balance_ledger WHERE entry_type='deposit' AND reference_id=?").get(deposit.id);
    if (existingLedger) throw new Error('Deposit ledger exists before verified status');
    const amountAtomic = decimalAmountToAtomic(String(current.payment_amount || current.amount), decimals);
    const balanceAtomic = canonicalBalanceAtomic(amountAtomic, decimals);
    const balance = db.prepare('SELECT amount_atomic FROM account_balances WHERE user_id=? AND asset=?').get(userId, deposit.asset);
    const nextBalance = BigInt(balance?.amount_atomic || '0') + balanceAtomic;
    const now = Date.now();
    db.prepare(`INSERT INTO balance_ledger(user_id,asset,amount_atomic,entry_type,reference_id,amount_decimals,created_at)
      VALUES(?,?,?,?,?,?,?)`).run(userId, deposit.asset, amountAtomic.toString(), 'deposit', deposit.id, decimals, now);
    db.prepare(`INSERT INTO account_balances(user_id,asset,amount_atomic,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(user_id,asset) DO UPDATE SET amount_atomic=excluded.amount_atomic,updated_at=excluded.updated_at`)
      .run(userId, deposit.asset, nextBalance.toString(), now);
    const changed = db.prepare("UPDATE deposit_requests SET status='verified',verified_at=? WHERE id=? AND user_id=? AND status='pending_verification' AND tx_hash=?")
      .run(now, deposit.id, userId, deposit.tx_hash);
    if (Number(changed.changes) !== 1) throw new Error('Deposit status transition conflict');
    db.exec('COMMIT;');
    return {
      verified: true,
      credited: true,
      status: 'verified',
      creditedAmount: atomicToDecimal(amountAtomic, decimals),
      asset: deposit.asset,
      senderTransactionHash: rawCheck.senderTransactionHash,
      recipientTransactionHash: rawCheck.recipientTransactionHash
    };
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch {}
    throw error;
  }
}
async function verifyTonNativeDeposit(depositId, userId) {
  const deposit = db.prepare(`SELECT id,user_id,network,asset,wallet_address,amount,payment_amount,memo,status,tx_hash,created_at
    FROM deposit_requests WHERE id=? AND user_id=?`).get(depositId, userId);
  if (!deposit) throw Object.assign(new Error('Заявка не найдена'), { status: 404 });
  if (deposit.status === 'verified') return { verified: true, credited: true, status: 'verified' };
  if (deposit.status !== 'pending_verification' || !deposit.tx_hash) {
    throw Object.assign(new Error('Заявка ещё не ожидает проверки транзакции'), { status: 409 });
  }
  if (deposit.network !== 'TON' || !['GRAM','TON'].includes(deposit.asset)) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'Автопроверка для этой пары сети и актива ещё не подключена.' };
  }

  const endpoint = `https://tonapi.io/v2/traces/${encodeURIComponent(deposit.tx_hash)}`;
  const headers = { Accept: 'application/json' };
  if (process.env.TONAPI_TOKEN) headers.Authorization = 'Bearer ' + process.env.TONAPI_TOKEN;
  const response = await fetch(endpoint, { headers, signal: AbortSignal.timeout(12000) });
  if (response.status === 404) {
    return { verified: false, credited: false, status: 'pending_verification', message: 'Транзакция пока не найдена в GRAM. Средства не зачислены; повторите проверку позже.' };
  }
  if (!response.ok) throw Object.assign(new Error(`Провайдер GRAM вернул HTTP ${response.status}`), { status: 502 });
  const payload = await response.json();
  const trace = normalizeTonApiTrace(payload);
  const rawCheck = verifyNativeGramTrace(trace, deposit, canonicalTonAddress);
  if (!rawCheck.verified) {
    return {
      verified: false,
      credited: false,
      status: 'pending_verification',
      message: 'В исходных транзакциях GRAM пока не подтверждены точный перевод, memo и успешное зачисление на кошелёк. Средства не зачислены.'
    };
  }

  db.exec('BEGIN IMMEDIATE;');
  try {
    const current = db.prepare(`SELECT status,tx_hash,payment_amount,amount,wallet_address,memo,created_at,asset,network
      FROM deposit_requests WHERE id=? AND user_id=?`).get(deposit.id, userId);
    if (!current) throw new Error('Deposit disappeared during verification');
    if (current.status === 'verified') {
      db.exec('COMMIT;');
      return { verified: true, credited: true, status: 'verified' };
    }
    if (current.status !== 'pending_verification' || current.tx_hash !== deposit.tx_hash
        || current.wallet_address !== deposit.wallet_address || current.memo !== deposit.memo
        || Number(current.created_at) !== Number(deposit.created_at)
        || current.asset !== deposit.asset || current.network !== deposit.network
        || String(current.payment_amount || current.amount) !== String(deposit.payment_amount || deposit.amount)) {
      db.exec('ROLLBACK;');
      return { verified: false, credited: false, status: current.status, message: 'Заявка изменилась во время проверки. Обновите историю.' };
    }
    const existingLedger = db.prepare("SELECT id FROM balance_ledger WHERE entry_type='deposit' AND reference_id=?").get(deposit.id);
    if (existingLedger) throw new Error('Deposit ledger exists before verified status');
    const amountAtomic = decimalAmountToAtomic(String(current.payment_amount || current.amount), 9);
    const balanceAtomic = canonicalBalanceAtomic(amountAtomic, 9);
    const creditedAsset = deposit.asset === 'GRAM' ? 'GRAM' : 'TON';
    const balance = db.prepare('SELECT amount_atomic FROM account_balances WHERE user_id=? AND asset=?').get(userId, creditedAsset);
    const nextBalance = BigInt(balance?.amount_atomic || '0') + balanceAtomic;
    const now = Date.now();
    db.prepare(`INSERT INTO balance_ledger(user_id,asset,amount_atomic,entry_type,reference_id,amount_decimals,created_at)
      VALUES(?,?,?,?,?,?,?)`).run(userId, creditedAsset, amountAtomic.toString(), 'deposit', deposit.id, 9, now);
    db.prepare(`INSERT INTO account_balances(user_id,asset,amount_atomic,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(user_id,asset) DO UPDATE SET amount_atomic=excluded.amount_atomic,updated_at=excluded.updated_at`)
      .run(userId, creditedAsset, nextBalance.toString(), now);
    const changed = db.prepare("UPDATE deposit_requests SET status='verified',verified_at=? WHERE id=? AND user_id=? AND status='pending_verification' AND tx_hash=?")
      .run(now, deposit.id, userId, deposit.tx_hash);
    if (Number(changed.changes) !== 1) throw new Error('Deposit status transition conflict');
    db.exec('COMMIT;');
    return {
      verified: true,
      credited: true,
      status: 'verified',
      creditedAmount: atomicToDecimal(amountAtomic, 9),
      asset: creditedAsset,
      senderTransactionHash: rawCheck.senderTransactionHash,
      recipientTransactionHash: rawCheck.recipientTransactionHash
    };
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch {}
    throw error;
  }
}
function isValidDepositWalletConfig(network, asset, wallet) {
  const nativeAsset = { TON: asset === 'GRAM' || asset === 'TON' ? asset : null, SOL: 'SOL', ETH: 'ETH', BNB: 'BNB', BASE: 'ETH', TRX: 'TRX' }[network];
  const recipientValid = network === 'TON'
    ? !!canonicalTonAddress(wallet?.address || '')
    : network === 'TRX' ? !!tronBase58ToHex(wallet?.address || '')
      : validateWallet(wallet?.address || '', network);
  if (!recipientValid) return false;
  if (asset === 'GRAM') return network === 'TON' && Number(wallet?.decimals ?? 9) === 9 && !wallet?.tokenAddress;
  if (['USDT','USDC'].includes(asset)) {
    const tokenAddressValid = network === 'TON'
      ? !!canonicalTonAddress(wallet?.tokenAddress || '')
      : network === 'TRX' ? !!tronBase58ToHex(wallet?.tokenAddress || '')
        : validateWallet(wallet?.tokenAddress || '', network);
    const decimals = wallet?.decimals;
    return tokenAddressValid && officialTokenConfigMatches(network, asset, wallet?.tokenAddress, decimals);
  }
  return nativeAsset === asset;
}

function cleanDepositWallets(raw) {
  if (!Array.isArray(raw) || raw.length > 30) throw Object.assign(new Error('Добавьте не более 30 адресов'), { status: 400 });
  const seen = new Set();
  return raw.map((item, index) => {
    const network = String(item?.network || '').trim().toUpperCase();
    const asset = String(item?.asset || '').trim().toUpperCase();
    const address = String(item?.address || '').trim();
    const tokenAddress = String(item?.tokenAddress || '').trim();
    const assetDecimals = item?.decimals === undefined || item?.decimals === null || item?.decimals === '' ? null : Number(item.decimals);
    if (!DEPOSIT_NETWORKS.includes(network)) throw Object.assign(new Error('Неизвестная сеть в адресе №' + (index + 1)), { status: 400 });
    if (!DEPOSIT_ASSETS.includes(asset)) throw Object.assign(new Error('Неизвестный актив в адресе №' + (index + 1)), { status: 400 });
    if (!validateWallet(address, network)) throw Object.assign(new Error('Некорректный адрес ' + network + ' в записи №' + (index + 1)), { status: 400 });
    if (['GRAM','USDT','USDC'].includes(asset) && !isValidDepositWalletConfig(network, asset, { address, tokenAddress, decimals: assetDecimals })) {
      throw Object.assign(new Error('Для ' + network + ' укажите корректный token contract / mint и точную decimals (0–18) в записи №' + (index + 1)), { status: 400 });
    }
    if (['USDT','USDC'].includes(asset) && !['TON','SOL'].includes(network) && Number(assetDecimals) < 4) throw Object.assign(new Error('Для сети ' + network + ' без memo требуется минимум 4 знака после запятой у токена.'), { status: 400 });
    if (!['GRAM','USDT','USDC'].includes(asset) && !isValidDepositWalletConfig(network, asset, { address, tokenAddress, decimals: assetDecimals })) {
      throw Object.assign(new Error('Актив ' + asset + ' не поддерживается в сети ' + network), { status: 400 });
    }
    const key = network + ':' + asset;
    if (seen.has(key)) throw Object.assign(new Error('Адрес для ' + asset + ' в сети ' + network + ' уже добавлен'), { status: 400 });
    seen.add(key);
    return { network, asset, address, ...(tokenAddress ? { tokenAddress } : {}), ...(assetDecimals !== null ? { decimals: assetDecimals } : {}), enabled: item?.enabled !== false };
  });
}
// BERSERK_PRODUCT_REVIEWS_V1: verified-purchase reviews and bounded media.
function mp4DurationSeconds(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24 || buffer.toString('ascii',4,8)!=='ftyp') return null;
  let moovStart=-1,moovEnd=-1;
  for(let o=0;o+8<=buffer.length;){
    let size=buffer.readUInt32BE(o),h=8;
    if(size===1){if(o+16>buffer.length)return null;const n=buffer.readBigUInt64BE(o+8);if(n>BigInt(Number.MAX_SAFE_INTEGER))return null;size=Number(n);h=16;}
    else if(size===0)size=buffer.length-o;
    if(size<h||o+size>buffer.length)return null;
    if(buffer.toString('ascii',o+4,o+8)==='moov'){moovStart=o+h;moovEnd=o+size;break;}o+=size;
  }
  if(moovStart<0)return null;
  for(let o=moovStart;o+8<=moovEnd;){
    let size=buffer.readUInt32BE(o),h=8;
    if(size===1){if(o+16>moovEnd)return null;const n=buffer.readBigUInt64BE(o+8);if(n>BigInt(Number.MAX_SAFE_INTEGER))return null;size=Number(n);h=16;}
    else if(size===0)size=moovEnd-o;
    if(size<h||o+size>moovEnd)return null;
    if(buffer.toString('ascii',o+4,o+8)==='mvhd'){
      const p=o+h,v=buffer[p];
      if(v===0&&p+20<=o+size){const scale=buffer.readUInt32BE(p+12),duration=buffer.readUInt32BE(p+16);return scale?duration/scale:null;}
      if(v===1&&p+32<=o+size){const scale=buffer.readUInt32BE(p+20),duration=buffer.readBigUInt64BE(p+24);return scale?Number(duration)/scale:null;}
      return null;
    }o+=size;
  }return null;
}
function validateReviewMedia(raw,index) {
  if(!raw||typeof raw!=='object')throw Object.assign(new Error('Некорректное вложение'),{status:400});
  const mime=String(raw.type||'').toLowerCase(),encoded=String(raw.data||'');
  const match=encoded.match(/^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([a-z0-9+/=]+)$/i);
  if(!match||match[1].toLowerCase()!==mime)throw Object.assign(new Error('Некорректный формат файла'),{status:400});
  const buffer=Buffer.from(match[2],'base64');
  if(!buffer.length||buffer.toString('base64')!==match[2])throw Object.assign(new Error('Повреждённый файл'),{status:400});
  const name=path.basename(String(raw.name||('attachment-'+(index+1)))).replace(/[\r\n"]/g,'').slice(0,120)||('attachment-'+(index+1));
  if(mime.startsWith('image/')){
    if(buffer.length>4*1024*1024)throw Object.assign(new Error('Каждое изображение должно быть не больше 4 МБ'),{status:413});
    const valid=(mime==='image/jpeg'&&buffer[0]===255&&buffer[1]===216&&buffer[2]===255)||
      (mime==='image/png'&&buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))||
      (mime==='image/gif'&&['GIF87a','GIF89a'].includes(buffer.toString('ascii',0,6)))||
      (mime==='image/webp'&&buffer.toString('ascii',0,4)==='RIFF'&&buffer.toString('ascii',8,12)==='WEBP');
    if(!valid)throw Object.assign(new Error('Поддерживаются только настоящие JPEG, PNG, GIF и WebP изображения'),{status:400});
    return {mime,name,buffer,kind:'image'};
  }
  if(mime==='video/mp4'){
    if(buffer.length>24*1024*1024)throw Object.assign(new Error('Видео должно быть не больше 24 МБ'),{status:413});
    const duration=mp4DurationSeconds(buffer);
    if(!Number.isFinite(duration))throw Object.assign(new Error('Не удалось проверить длительность MP4. Пересохраните видео.'),{status:400});
    if(duration>30)throw Object.assign(new Error('Максимальная длительность видео — 30 секунд'),{status:400});
    return {mime,name,buffer,kind:'video',duration};
  }
  throw Object.assign(new Error('Поддерживаются JPEG, PNG, GIF, WebP или одно видео MP4'),{status:400});
}
function reviewPurchaseFor(userId,productId) {
  return db.prepare(`SELECT o.id,o.data FROM orders o
    WHERE o.user_id=? AND CAST(json_extract(o.data,'$.productId') AS INTEGER)=?
      AND ((json_extract(o.data,'$.type')='service' AND json_extract(o.data,'$.status')='completed')
        OR (json_extract(o.data,'$.type')='crypto_product' AND json_extract(o.data,'$.status')='usdt_sent')
        OR (json_extract(o.data,'$.type')='escrow' AND json_extract(o.data,'$.status')='completed'))
      AND NOT EXISTS (SELECT 1 FROM product_reviews r WHERE r.order_id=o.id)
    ORDER BY o.created_at DESC,o.id DESC LIMIT 1`).get(userId,productId)||null;
}
function reviewRepliesFor(reviewId) {
  return db.prepare(`SELECT rr.id,rr.user_id AS userId,rr.body,rr.created_at AS createdAt,
      COALESCE(NULLIF(u.display_name,''),'Пользователь #'||u.id) AS displayName,
      (SELECT updated_at FROM user_avatars ua WHERE ua.user_id=u.id) AS avatarUpdatedAt
    FROM product_review_replies rr JOIN users u ON u.id=rr.user_id
    WHERE rr.review_id=? ORDER BY rr.created_at,rr.id LIMIT 100`).all(reviewId).map(row => ({
      id:Number(row.id), userId:Number(row.userId), body:String(row.body||''),
      createdAt:Number(row.createdAt), displayName:String(row.displayName||'Пользователь'), isOwner:Number(row.userId)===OWNER_USER_ID,
      avatarUrl:row.avatarUpdatedAt ? '/api/profiles/'+Number(row.userId)+'/avatar?v='+Number(row.avatarUpdatedAt) : ''
    }));
}

function randomOrderId() { return `ORD-${crypto.randomBytes(7).toString('hex').toUpperCase()}`; }
function randomMemo() { return crypto.randomBytes(8).toString('hex').toUpperCase(); }
function getOrder(id) {
  const row = db.prepare('SELECT data,user_id FROM orders WHERE id=?').get(id);
  if (!row) return null;
  return { ...JSON.parse(row.data), buyerUserId: row.user_id == null ? null : Number(row.user_id) };
}
function appendOrderEvent(orderId, actorUserId, actorType, eventType, fromStatus, toStatus, details = {}, createdAt = Date.now()) {
  db.prepare(`INSERT INTO order_events(order_id,actor_user_id,actor_type,event_type,from_status,to_status,details,created_at)
    VALUES(?,?,?,?,?,?,?,?)`)
    .run(orderId, actorUserId || null, actorType, eventType, fromStatus || null, toStatus || null, JSON.stringify(details), createdAt);
}
function saveOrder(order, userId, guestHash = null) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare('INSERT INTO orders(id,user_id,guest_token_hash,data,created_at) VALUES(?,?,?,?,?)')
      .run(order.id, userId || null, guestHash || null, JSON.stringify(order), order.createdAt);
    appendOrderEvent(order.id, userId, userId ? 'user' : 'guest', 'created', null, order.status,
      { type: order.type, productId: order.productId || null }, order.createdAt);
    db.exec('COMMIT;');
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch {}
    throw error;
  }
}
function transitionOrder(order, expectedStatus, nextStatus, timestampField = '', actorUserId = null, actorType = 'system', details = {}) {
  const nextOrder = { ...order, status: nextStatus };
  if (timestampField) nextOrder[timestampField] = Date.now();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = db.prepare(`UPDATE orders SET data=?
      WHERE id=? AND json_extract(data, '$.status')=?`)
      .run(JSON.stringify(nextOrder), order.id, expectedStatus);
    if (result.changes !== 1) {
      db.exec('ROLLBACK;');
      return null;
    }
    appendOrderEvent(order.id, actorUserId, actorType, nextStatus, expectedStatus, nextStatus, details);
    db.exec('COMMIT;');
    return nextOrder;
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch {}
    throw error;
  }
}
function orderBelongsTo(orderId, user, guestHash = '') {
  const row = db.prepare("SELECT user_id, guest_token_hash, json_extract(data,'$.sellerId') AS seller_id FROM orders WHERE id=?").get(orderId);
  if (!row) return false;
  if (user?.role === 'admin') return true;
  if (user && (Number(row.user_id) === Number(user.id) || Number(row.seller_id) === Number(user.id))) return true;
  return !!guestHash && !!row.guest_token_hash && safeEqual(row.guest_token_hash, guestHash);
}

function decimalToAtomic18(value) {
  const match=String(value??'').trim().match(/^(0|[1-9]\d{0,11})(?:\.(\d{1,18}))?$/);
  if(!match) throw Object.assign(new Error('Укажите корректную сумму (до 18 знаков после запятой)'),{status:400});
  return BigInt(match[1])*(10n**18n)+BigInt((match[2]||'').padEnd(18,'0')||'0');
}
function atomic18ToDecimal(value) {
  const atomic=BigInt(value||'0'),negative=atomic<0n,abs=negative?-atomic:atomic;
  const whole=abs/(10n**18n),fraction=(abs%(10n**18n)).toString().padStart(18,'0').replace(/0+$/,'');
  return (negative?'-':'')+whole.toString()+(fraction?'.'+fraction:'');
}
function chatId(){return 'CHT-'+crypto.randomBytes(12).toString('hex').toUpperCase();}
function ensureSupportChat(userId){
  const found=db.prepare("SELECT id FROM chats WHERE chat_type='support' AND owner_user_id=?").get(userId);
  if(found)return found.id;
  const id=chatId(),now=Date.now();
  db.prepare("INSERT OR IGNORE INTO chats(id,kind,owner_user_id,storage_bytes,created_at,updated_at,chat_type) VALUES(?,'support',?,0,?,?,'support')").run(id,userId,now,now);
  return db.prepare("SELECT id FROM chats WHERE chat_type='support' AND owner_user_id=?").get(userId)?.id||id;
}
function ensureOrderChat(order){
  if(!order||order.type!=='escrow'||!Number(order.buyerUserId||order.userId||0))return '';
  const found=db.prepare('SELECT id FROM chats WHERE order_id=?').get(order.id);
  if(found)return found.id;
  const id=chatId(),now=Date.now();
  db.prepare("INSERT OR IGNORE INTO chats(id,kind,order_id,owner_user_id,storage_bytes,created_at,updated_at,chat_type) VALUES(?,'order',?,?,0,?,?,'order')")
    .run(id,order.id,Number(order.buyerUserId||order.userId),now,now);
  return db.prepare('SELECT id FROM chats WHERE order_id=?').get(order.id)?.id||id;
}
function getChatAccess(chatIdValue,user){
  const row=db.prepare("SELECT c.*,o.data AS order_data,o.user_id AS buyer_id FROM chats c LEFT JOIN orders o ON o.id=c.order_id WHERE c.id=?").get(chatIdValue);
  if(!row||!user)return null;
  const isOwner=Boolean(user.role==='admin'&&Number(user.id)===OWNER_USER_ID);
  const isDirect=row.chat_type==='direct';
  const isDirectParticipant=Boolean(isDirect&&(Number(row.participant_a_id)===Number(user.id)||Number(row.participant_b_id)===Number(user.id)));
  const isSupportOwner=Boolean(!isDirect&&row.chat_type==='support'&&Number(row.owner_user_id)===Number(user.id));
  const order=row.order_data?JSON.parse(row.order_data):null;
  const isBuyer=Boolean(user&&order&&Number(row.buyer_id)===Number(user.id));
  const isSeller=Boolean(user&&order&&Number(order.sellerId)===Number(user.id));
  if(isDirect?!isDirectParticipant:!isOwner&&!isSupportOwner&&!isBuyer&&!isSeller)return null;
  const funded=Boolean(order&&order.type==='escrow'&&order.escrowStatus==='funded');
  const released=Boolean(order&&order.type==='escrow'&&order.escrowStatus==='released');
  const canRead=isDirect||row.chat_type==='support'||funded||released;
  const canWrite=isDirect
    ? row.request_status==='accepted'||(row.request_status==='pending'&&Number(row.requester_user_id)===Number(user.id))
    : row.chat_type==='support'||funded;
  return {row,order,isOwner,isSupportOwner,isBuyer,isSeller,isDirect,isDirectParticipant,canRead,canWrite};
}
function isChatE2EEActive(row){
  return ['on','pending_off'].includes(String(row?.e2ee_status||'off'));
}
function getChatE2EEParticipantIds(access){
  if(!access?.row)return [];
  const row=access.row;
  let ids=[];
  if(row.chat_type==='direct')ids=[Number(row.participant_a_id),Number(row.participant_b_id)];
  else if(row.chat_type==='order')ids=[Number(row.buyer_id||0),Number(access.order?.sellerId||0)];
  else if(row.chat_type==='support')ids=[Number(row.owner_user_id||0),Number(OWNER_USER_ID||0)];
  return [...new Set(ids.filter(id=>Number.isSafeInteger(id)&&id>0))];
}
function getChatE2EEPublicParticipants(access){
  return getChatE2EEParticipantIds(access).map(userId=>{
    const row=db.prepare(`SELECT u.id,
      COALESCE(NULLIF(u.display_name,''),'Пользователь #'||u.id) AS display_name,
      i.bundle_json,i.fingerprint
      FROM users u LEFT JOIN chat_e2ee_identities i ON i.user_id=u.id WHERE u.id=?`).get(userId);
    if(!row)return {userId,displayName:'Пользователь #'+userId,hasKey:false,bundle:null,fingerprint:''};
    let bundle=null;
    if(row.bundle_json){try{bundle=JSON.parse(row.bundle_json);}catch{}}
    return {userId:Number(row.id),displayName:String(row.display_name||'Пользователь'),hasKey:Boolean(bundle),bundle,fingerprint:String(row.fingerprint||'')};
  });
}
function normalizeChatE2EEPublicBundle(value){
  if(!value||typeof value!=='object'||Array.isArray(value))throw Object.assign(new Error('Некорректный комплект публичных E2EE-ключей.'),{status:400});
  const normalizeKey=key=>{
    if(!key||typeof key!=='object'||key.kty!=='EC'||key.crv!=='P-256'||typeof key.x!=='string'||typeof key.y!=='string'||
      !/^[A-Za-z0-9_-]{43}$/.test(key.x)||!/^[A-Za-z0-9_-]{43}$/.test(key.y)||Object.prototype.hasOwnProperty.call(key,'d')){
      throw Object.assign(new Error('E2EE поддерживает только корректные публичные ключи P-256.'),{status:400});
    }
    return {kty:'EC',crv:'P-256',x:key.x,y:key.y};
  };
  if(!value.encryptionKey||!value.signingKey)throw Object.assign(new Error('В комплекте должны быть ключ шифрования и ключ подписи.'),{status:400});
  const bundle={encryptionKey:normalizeKey(value.encryptionKey),signingKey:normalizeKey(value.signingKey)};
  const fingerprint=crypto.createHash('sha256').update(JSON.stringify(bundle),'utf8').digest('hex').match(/.{1,4}/g).join(' ');
  return {bundle,fingerprint};
}
function verifyChatE2EEMessagePacket(packet,senderId,participantIds){
  const reject=message=>{throw Object.assign(new Error(message),{status:400});};
  if(!packet||typeof packet!=='object'||Array.isArray(packet))reject('Некорректный зашифрованный пакет.');
  const packetKeys=Object.keys(packet).sort(),expectedPacketKeys=['algorithm','ciphertext','context','envelopes','iv','signature','version'].sort();
  if(JSON.stringify(packetKeys)!==JSON.stringify(expectedPacketKeys))reject('Зашифрованный пакет содержит отсутствующие или лишние поля.');
  const base64url=value=>typeof value==='string'&&/^[A-Za-z0-9_-]+$/.test(value);
  if(packet.version!==1||packet.algorithm!=='ECDH-P256-HKDF-SHA256-AES-256-GCM'||
    !base64url(packet.context)||packet.context.length!==22||
    !base64url(packet.iv)||packet.iv.length!==16||
    !base64url(packet.ciphertext)||packet.ciphertext.length<22||packet.ciphertext.length>12*1024*1024||
    !base64url(packet.signature)||packet.signature.length!==86)reject('Параметры зашифрованного сообщения имеют неверный формат.');
  if(!packet.envelopes||typeof packet.envelopes!=='object'||Array.isArray(packet.envelopes))reject('Не найдены ключи участников зашифрованного сообщения.');
  const envelopeIds=Object.keys(packet.envelopes).sort(),expectedIds=participantIds.map(String).sort();
  if(participantIds.length!==2||envelopeIds.length!==expectedIds.length||envelopeIds.some((id,index)=>id!==expectedIds[index]))reject('Зашифрованное сообщение должно содержать ключи ровно двух участников этого чата.');
  const safeEnvelopes={};
  for(const id of envelopeIds){
    const envelope=packet.envelopes[id];
    if(!envelope||typeof envelope!=='object'||Array.isArray(envelope))reject('Некорректный конверт ключа участника.');
    const keys=Object.keys(envelope).sort();
    if(JSON.stringify(keys)!==JSON.stringify(['ephemeralPublicKey','iv','wrappedKey'].sort()))reject('Конверт ключа содержит лишние данные.');
    const jwk=envelope.ephemeralPublicKey;
    if(!jwk||typeof jwk!=='object'||Array.isArray(jwk)||jwk.kty!=='EC'||jwk.crv!=='P-256'||
      !base64url(jwk.x)||jwk.x.length!==43||!base64url(jwk.y)||jwk.y.length!==43||
      Object.prototype.hasOwnProperty.call(jwk,'d')||
      Object.keys(jwk).some(key=>!['kty','crv','x','y','ext','key_ops','alg'].includes(key))||
      (jwk.key_ops!==undefined&&(!Array.isArray(jwk.key_ops)||jwk.key_ops.length!==0))||
      (jwk.ext!==undefined&&jwk.ext!==true))reject('Некорректный эфемерный открытый ключ ECDH.');
    if(!base64url(envelope.iv)||envelope.iv.length!==16||
      !base64url(envelope.wrappedKey)||envelope.wrappedKey.length!==64)reject('Некорректный зашифрованный ключ сообщения.');
    safeEnvelopes[id]={ephemeralPublicKey:jwk,iv:envelope.iv,wrappedKey:envelope.wrappedKey};
  }
  const senderRecord=db.prepare('SELECT bundle_json FROM chat_e2ee_identities WHERE user_id=?').get(Number(senderId));
  if(!senderRecord)reject('У отправителя не зарегистрирован публичный E2EE-ключ.');
  let senderBundle;
  try{senderBundle=JSON.parse(senderRecord.bundle_json);}catch{reject('Публичный ключ отправителя повреждён.');}
  const signaturePayload={
    version:packet.version,algorithm:packet.algorithm,context:packet.context,iv:packet.iv,
    ciphertext:packet.ciphertext,
    envelopes:Object.fromEntries(Object.keys(safeEnvelopes).sort().map(id=>[id,safeEnvelopes[id]]))
  };
  let signatureValid=false;
  try{
    const publicKey=crypto.createPublicKey({key:senderBundle.signingKey,format:'jwk'});
    signatureValid=crypto.verify('sha256',Buffer.from(JSON.stringify(signaturePayload),'utf8'),
      {key:publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(packet.signature,'base64url'));
  }catch{reject('Не удалось проверить подпись E2EE-сообщения.');}
  if(!signatureValid)reject('Подпись E2EE-сообщения не подтверждена.');
  return {...signaturePayload,signature:packet.signature};
}
function createBalanceLedgerEntry(userId,asset,amountAtomic,entryType,referenceId){
  if(db.prepare('SELECT id FROM balance_ledger WHERE entry_type=? AND reference_id=?').get(entryType,referenceId))return false;
  const current=db.prepare('SELECT amount_atomic FROM account_balances WHERE user_id=? AND asset=?').get(userId,asset);
  const next=BigInt(current?.amount_atomic||'0')+BigInt(amountAtomic),now=Date.now();
  db.prepare('INSERT INTO balance_ledger(user_id,asset,amount_atomic,entry_type,reference_id,amount_decimals,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(userId,asset,BigInt(amountAtomic).toString(),entryType,referenceId,18,now);
  db.prepare("INSERT INTO account_balances(user_id,asset,amount_atomic,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_id,asset) DO UPDATE SET amount_atomic=excluded.amount_atomic,updated_at=excluded.updated_at")
    .run(userId,asset,next.toString(),now);
  return true;
}

const PLATFORM_COMMISSION_BPS = 300;
const RUB_ATOMIC_PER_KOPECK = 10n ** 16n;

function recordPlatformFinanceEntry(type,currency,amountAtomic,referenceId,description='',createdBy=null,metadata={}) {
  const amount=BigInt(amountAtomic);
  if(amount<=0n)throw new Error('Сумма финансовой записи должна быть положительной.');
  const existing=db.prepare('SELECT id FROM platform_finance_ledger WHERE entry_type=? AND reference_id=?').get(type,String(referenceId));
  if(existing)return false;
  db.prepare(`INSERT INTO platform_finance_ledger(entry_type,currency,amount_atomic,reference_id,description,created_by,metadata,created_at)
    VALUES(?,?,?,?,?,?,?,?)`).run(type,currency,amount.toString(),String(referenceId),String(description).slice(0,240),createdBy||null,JSON.stringify(metadata||{}),Date.now());
  return true;
}
function getAnalyticsHashSecret(){
  let row=db.prepare('SELECT value FROM settings WHERE key=?').get('site_analytics_hmac_key');
  if(!row?.value||String(row.value).length<48){const generated=crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('site_analytics_hmac_key',generated);row={value:generated};}
  return String(row.value);
}
function recordSiteVisit(req,url){
  if((req.method||'GET')!=='GET')return;
  const pathname=String(url.pathname||'/'),pagePath=pathname.endsWith('/')&&pathname.length>1?pathname.slice(0,-1):pathname;
  if(!(pagePath==='/'||pagePath==='/index.html'||PUBLIC_INFO_ROUTES.has(pagePath.slice(1))))return;
  const userAgent=String(req.headers['user-agent']||'').slice(0,256);
  if(/bot|crawler|spider|slurp|headless|preview|facebookexternalhit|whatsapp|telegrambot/i.test(userAgent))return;
  const clientIp=resolveClientIp(req,{railwayEdge:Boolean(String(process.env.RAILWAY_PUBLIC_DOMAIN||'').trim()),trustedProxyIps:String(process.env.TRUSTED_PROXY_IPS||'').split(',').map(value=>value.trim()).filter(Boolean)});
  if(!clientIp||clientIp==='unknown')return;
  const now=Date.now(),visitDate=new Date(now).toISOString().slice(0,10);
  const visitorHash=crypto.createHmac('sha256',getAnalyticsHashSecret()).update(`${visitDate}|${clientIp}|${userAgent}`).digest('hex');
  db.prepare(`INSERT INTO site_traffic_daily(visit_date,visitor_hash,first_seen_at,last_seen_at,sessions,page_views) VALUES(?,?,?, ?,1,1)
    ON CONFLICT(visit_date,visitor_hash) DO UPDATE SET last_seen_at=excluded.last_seen_at,
    sessions=site_traffic_daily.sessions+CASE WHEN site_traffic_daily.last_seen_at<=? THEN 1 ELSE 0 END,
    page_views=site_traffic_daily.page_views+1`).run(visitDate,visitorHash,now,now,now-30*60_000);
}
function atomic18ToRub(value){const kopeks=BigInt(value||'0')/RUB_ATOMIC_PER_KOPECK;return `${kopeks/100n}.${(kopeks%100n).toString().padStart(2,'0')}`;}

function safeChatFilename(value){return encodeURIComponent(String(value||'file').replace(/[\r\n"]/g,'').slice(0,120)||'file').replace(/['()]/g,ch=>'%'+ch.charCodeAt(0).toString(16).toUpperCase());}

function getContactLinks() {
  const raw = db.prepare('SELECT value FROM settings WHERE key=?').get('contactLinks')?.value;
  try { return Array.isArray(JSON.parse(raw || '[]')) ? JSON.parse(raw || '[]') : []; }
  catch { return []; }
}
function cleanContactLinks(raw) {
  if (!Array.isArray(raw)) throw Object.assign(new Error('Список ссылок для связи должен быть массивом'), { status: 400 });
  if (raw.length > 12) throw Object.assign(new Error('Можно добавить не более 12 ссылок'), { status: 400 });
  const result = [];
  for (const item of raw) {
    const label = String(item?.label || '').trim().slice(0, 40);
    const urlValue = String(item?.url || '').trim().slice(0, 500);
    if (!label || !urlValue) continue;
    let parsed;
    try { parsed = new URL(urlValue); } catch { throw Object.assign(new Error(`Некорректная ссылка: ${label}`), { status: 400 }); }
    if (!['https:', 'http:', 'mailto:', 'tel:'].includes(parsed.protocol)) {
      throw Object.assign(new Error(`Недопустимый протокол ссылки: ${label}`), { status: 400 });
    }
    if (['https:', 'http:'].includes(parsed.protocol) && !parsed.hostname) {
      throw Object.assign(new Error(`В ссылке «${label}» отсутствует домен`), { status: 400 });
    }
    result.push({ label, url: urlValue });
  }
  return result;
}
function extractComment(inMsg) {
  const decoded = inMsg?.decoded_body || inMsg?.decodedBody || {};
  if (typeof decoded.comment === 'string') return decoded.comment.trim();
  if (typeof decoded.text === 'string') return decoded.text.trim();
  const mc = inMsg?.message_content || inMsg?.messageContent;
  if (mc?.decoded && typeof mc.decoded.comment === 'string') return mc.decoded.comment.trim();
  return '';
}
async function verifyTonOrder(order) {
  if (order.status === 'paid' || order.status === 'usdt_sent') return order;
  const tonAddress = getTonAddress();
  if (!validateWallet(tonAddress, 'TON')) throw Object.assign(new Error('В настройках сервера некорректный TON-адрес'), { status: 500 });
  const url = `https://tonapi.io/v2/blockchain/accounts/${encodeURIComponent(tonAddress)}/transactions?limit=100`;
  const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw Object.assign(new Error(`TON API вернул ${response.status}`), { status: 502 });
  const data = await response.json();
  const txs = Array.isArray(data.transactions) ? data.transactions : (Array.isArray(data) ? data : []);
  const expectedNano = BigInt(Math.round(Number(order.tonAmount) * 1e9));
  const minTime = Math.floor(Number(order.createdAt) / 1000) - 30;
  for (const tx of txs) {
    const utime = Number(tx.utime || tx.now || 0);
    if (utime < minTime || tx.success !== true || tx.aborted === true || tx.emulated === true) continue;
    const inMsg = tx.in_msg || tx.inMsg;
    if (!inMsg || inMsg.bounced === true) continue;
    const ownerAddress = canonicalTonAddress(tonAddress), sourceAddress = canonicalTonAddress(inMsg.source || ''), destinationAddress = canonicalTonAddress(inMsg.destination || '');
    if (!ownerAddress || !sourceAddress || destinationAddress !== ownerAddress) continue;
    let value;
    try { value = BigInt(inMsg.value || inMsg.amount || 0); } catch { continue; }
    if (value !== expectedNano) continue;
    if (String(extractComment(inMsg)).trim().toUpperCase() !== String(order.memo).trim().toUpperCase()) continue;
    let hash;
    try { hash = normalizeDepositTxHash('TON', String(tx.hash || tx.transaction_id?.hash || '')); } catch { continue; }
    // Claim and order transition are one SQLite transaction. BEGIN IMMEDIATE serializes
    // concurrent verifiers; the unique hash prevents one chain transaction paying twice.
    db.exec('BEGIN IMMEDIATE;');
    try {
      const existingClaim = db.prepare('SELECT order_id FROM payment_transaction_claims WHERE tx_hash=?').get(hash);
      if (existingClaim) {
        db.exec('ROLLBACK;');
        if (existingClaim.order_id !== order.id) continue;
        return { ...(getOrder(order.id) || order), verifiedByServer: true };
      }
      const paidAt = Date.now();
      const nextOrder = { ...order, status: 'paid', paidAt, txHash: hash,
        ...(order.type === 'escrow' ? { escrowStatus: 'funded', fundedAt: paidAt } : {}) };
      const changed = db.prepare(`UPDATE orders SET data=?
        WHERE id=? AND json_extract(data, '$.status')='awaiting_payment'
          AND (json_extract(data, '$.txHash') IS NULL OR json_extract(data, '$.txHash')='')`)
        .run(JSON.stringify(nextOrder), order.id);
      if (changed.changes !== 1) {
        db.exec('ROLLBACK;');
        return { ...(getOrder(order.id) || order), verifiedByServer: true };
      }
      db.prepare('INSERT INTO payment_transaction_claims(tx_hash,order_id,created_at) VALUES(?,?,?)')
        .run(hash, order.id, paidAt);
      appendOrderEvent(order.id, null, 'system', 'paid', 'awaiting_payment', 'paid',
        { txHash: hash, verifiedBy: 'tonapi' }, paidAt);
      db.exec('COMMIT;');
      return { ...nextOrder, verifiedByServer: true };
    } catch (error) {
      try { db.exec('ROLLBACK;'); } catch {}
      if ((Number(error?.errcode) & 0xff) === 19) continue;
      throw error;
    }
  }
  return { ...order, verifiedByServer: true };
}

async function routeApi(req, res, url) {
  const method = req.method || 'GET';
  const pathname = url.pathname;
  const user = getUser(req);

  // BERSERK_DEVICE_KEY_BINDING_V1: cookies alone are not sufficient to authenticate a browser.
  const deviceBindingBootstrapPaths = new Set(['/api/auth/login', '/api/auth/login/2fa', '/api/auth/register']);
  // Public help pages and public profiles expose no private account fields and can be
  // requested directly by image elements, which cannot attach the browser proof header.
  const publicInfoRead = method === 'GET' && (
    pathname === '/api/health'
    || /^\/api\/info-pages\/[a-z0-9-]+$/.test(pathname)
    || /^\/api\/profiles(?:\/\d+)?$/.test(pathname)
    || /^\/api\/profiles\/\d+\/avatar$/.test(pathname)
    || /^\/api\/review-media\/\d+$/.test(pathname)
  );
  if (user && !deviceBindingBootstrapPaths.has(pathname) && !publicInfoRead) {
    const chatUploadRequest = pathname.startsWith('/api/chats/') && method === 'POST';
    const withdrawalReceiptUpload = pathname.startsWith('/api/admin/withdrawals/') && pathname.endsWith('/complete') && method === 'POST';
    const reviewMediaUpload = /^\/api\/products\/\d+\/reviews$/.test(pathname) && method === 'POST';
    const productImageUpload = (pathname === '/api/products' && method === 'POST') || (/^\/api\/products\/\d+$/.test(pathname) && method === 'PUT');
    const rawBodyLimit = reviewMediaUpload ? 36_000_000 : chatUploadRequest ? 14 * 1024 * 1024 : productImageUpload ? 12 * 1024 * 1024 : withdrawalReceiptUpload ? 6 * 1024 * 1024 : 4 * 1024 * 1024;
    const rawRequestBody = await bmCaptureRawRequestBody(req, rawBodyLimit);
    const actualBodyHash = crypto.createHash('sha256').update(rawRequestBody).digest('base64url');
    const actualContentType = String(req.headers['content-type'] || '').trim().toLowerCase();
    if (!user.device_public_key) return sendJson(res, 401, { error: 'Сессия не привязана к ключу исходного браузера. Выполните вход заново.' });
    let deviceProof = null;
    try { deviceProof = JSON.parse(String(req.headers['x-bm-device-proof'] || '')); } catch {}
    const proofTimestamp = Number(deviceProof?.timestamp);
    const proofNonce = String(deviceProof?.nonce || '');
    const proofSignature = String(deviceProof?.signature || '');
    const proofBodyHash = String(deviceProof?.bodyHash || '');
    const proofContentType = String(deviceProof?.contentType || '').trim().toLowerCase();
    if (deviceProof?.sessionId !== user.session_id || !Number.isSafeInteger(proofTimestamp) || Math.abs(Date.now() - proofTimestamp) > 90_000 || !/^[A-Za-z0-9_-]{20,64}$/.test(proofNonce) || !/^[A-Za-z0-9_-]{43}$/.test(proofBodyHash) || !/^[A-Za-z0-9_-]{80,100}$/.test(proofSignature) || proofBodyHash !== actualBodyHash || proofContentType !== actualContentType) {
      return sendJson(res, 401, { error: 'Этот браузер не подтвердил владение ключом сессии.' });
    }
    try {
      const publicKey = crypto.createPublicKey({ key: Buffer.from(user.device_public_key, 'base64url'), format: 'der', type: 'spki' });
      const signedData = Buffer.from([method, String(req.url || '/'), proofTimestamp, proofNonce, proofContentType, proofBodyHash].join(String.fromCharCode(10)), 'utf8');
      const signatureBytes = Buffer.from(proofSignature, 'base64url');
      const signatureValid = crypto.verify('sha256', signedData, { key: publicKey, dsaEncoding: 'ieee-p1363' }, signatureBytes);
      if (!signatureValid) return sendJson(res, 401, { error: 'Подпись браузера недействительна. Выполните вход заново.' });
      const now = Date.now();
      db.prepare('DELETE FROM device_proof_nonces WHERE expires_at<=?').run(now);
      db.prepare('INSERT INTO device_proof_nonces(session_id,nonce,expires_at) VALUES(?,?,?)').run(user.session_id, proofNonce, now + 120_000);
    } catch (error) {
      if (String(error.message || '').includes('UNIQUE') || String(error.code || '').includes('CONSTRAINT')) return sendJson(res, 401, { error: 'Этот запрос уже использован. Повторите действие.' });
      return sendJson(res, 401, { error: 'Не удалось проверить ключ браузера. Выполните вход заново.' });
    }
  }

  // BERSERK_BROWSER_CLIENTS_V1: bm_client identifies a browser connection only.
  // Copying bm_session alone into another browser creates a separate connection record.
  if (user) {
    let browserClientToken = cookieValue(req, 'bm_client');
    if (!/^[A-Za-z0-9_-]{43}$/.test(browserClientToken)) {
      browserClientToken = crypto.randomBytes(32).toString('base64url');
      res.__bmSetCookies = [browserClientCookie(browserClientToken)];
    }
    const browserClientHash = hashToken(browserClientToken);
    const browserNow = Date.now();
    const details = sessionDetails(req);
    const knownClient = db.prepare('SELECT id FROM session_clients WHERE session_id=? AND client_hash=?')
      .get(user.session_id, browserClientHash);
    if (knownClient) {
      db.prepare('UPDATE session_clients SET last_seen_at=?, device_name=?, user_agent=?, ip_address=? WHERE id=? AND last_seen_at<?')
        .run(browserNow, details.deviceName, details.userAgent, details.ipAddress, knownClient.id, browserNow - 60_000);
    } else {
      db.prepare('INSERT INTO session_clients(id,session_id,user_id,client_hash,device_name,user_agent,ip_address,created_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(details.id, user.session_id, user.id, browserClientHash, details.deviceName, details.userAgent, details.ipAddress, browserNow, browserNow);
    }
    req.bmClientHash = browserClientHash;
  }

  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const requestOrigin = String(req.headers.origin || '');
    const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    const expectedOrigin = `${bmRequestProtocol(req)}://${req.headers.host}`;
    if (!requestOrigin || requestOrigin !== expectedOrigin || fetchSite === 'cross-site') {
      return sendJson(res, 403, { error: 'Запрос с другого источника запрещён' });
    }
  }

  // A copied root-session cookie is not enough: every mutating request from any account's
  // root session must carry a fresh, path-bound WebAuthn assertion from its registered authenticator.
  const rootSession = Boolean(user && user.root_session_id && user.session_id === user.root_session_id);
  const mutatingMethod = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  const passkeyBootstrapPaths = new Set(['/api/auth/logout', '/api/auth/passkeys/register-options', '/api/auth/passkeys/register-verify', '/api/auth/passkeys/recover', '/api/auth/security-notifications/read-all', '/api/auth/password-reset/request', '/api/auth/password-reset', '/api/auth/email-verification/resend']);
  const rootPasskeyCount = rootSession && mutatingMethod && !passkeyBootstrapPaths.has(pathname)
    ? Number(db.prepare('SELECT COUNT(*) AS count FROM passkeys WHERE user_id=?').get(user.id).count) : 0;
  if (rootPasskeyCount > 0) {
    let proof;
    try { proof = JSON.parse(String(req.headers['x-bm-passkey-proof'] || '')); } catch { proof = null; }
    if (!proof || typeof proof.requestId !== 'string' || !proof.response) {
      return sendJson(res, 428, { error: 'Для этого действия требуется подтверждение Windows Hello или FIDO2.' });
    }
    const pending = db.prepare("SELECT request_id,user_id,session_id,purpose,challenge,method,path,expires_at FROM webauthn_challenges WHERE request_id=? AND user_id=? AND session_id=? AND purpose='root-proof'").get(proof.requestId, user.id, user.session_id);
    if (!pending || Number(pending.expires_at) <= Date.now() || pending.method !== method || pending.path !== pathname) {
      if (pending) db.prepare('DELETE FROM webauthn_challenges WHERE request_id=?').run(proof.requestId);
      return sendJson(res, 401, { error: 'Подтверждение устройства истекло или не соответствует действию. Повторите попытку.' });
    }
    const passkey = db.prepare('SELECT credential_id,public_key,counter,transports FROM passkeys WHERE user_id=? AND credential_id=?').get(user.id, String(proof.response.id || ''));
    if (!passkey) return sendJson(res, 401, { error: 'Ключ доступа не зарегистрирован для этого аккаунта.' });
    try {
      const verification = await verifyAuthenticationResponse({
        response: proof.response,
        expectedChallenge: pending.challenge,
        expectedOrigin: WEBAUTHN_ORIGIN,
        expectedRPID: WEBAUTHN_RP_ID,
        requireUserVerification: true,
        credential: { id: passkey.credential_id, publicKey: new Uint8Array(passkey.public_key), counter: Number(passkey.counter), transports: JSON.parse(passkey.transports || '[]') }
      });
      if (!verification.verified) throw new Error('Passkey assertion was not verified');
      const now = Date.now();
      db.exec('BEGIN IMMEDIATE');
      try {
        const consumed = db.prepare('DELETE FROM webauthn_challenges WHERE request_id=? AND expires_at>?').run(pending.request_id, now);
        if (!consumed.changes) throw new Error('WebAuthn challenge already used');
        db.prepare('UPDATE passkeys SET counter=?,last_used_at=? WHERE credential_id=? AND user_id=?')
          .run(verification.authenticationInfo.newCounter, now, passkey.credential_id, user.id);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      logSecurityEvent(req, user.id, 'root_action_passkey_verified', { method, path: pathname, credentialId: passkey.credential_id.slice(0, 18) });
    } catch (error) {
      db.prepare('DELETE FROM webauthn_challenges WHERE request_id=?').run(pending.request_id);
      logSecurityEvent(req, user.id, 'root_action_passkey_failed', { method, path: pathname });
      return sendJson(res, 401, { error: 'Не удалось подтвердить ключ доступа. Повторите попытку.' });
    }
  }

  if (pathname === '/api/health' && method === 'GET') {
    const health = db.prepare('SELECT 1 AS ok').get();
    if (Number(health?.ok) !== 1) throw Object.assign(new Error('Database unavailable'), { status: 503 });
    return sendJson(res, 200, { ok: true, database: 'sqlite' });
  }

  if (pathname === '/api/auth/me' && method === 'GET') return sendJson(res, 200, { user: publicUser(user) });

  if (pathname === '/api/auth/deposit-instructions' && method === 'GET') {
    requireAuth(user);
    checkRateLimit(req, 'deposit-instructions-read', 30, 60_000);
    const row = db.prepare('SELECT deposit_instructions_dismissed_at FROM users WHERE id=?').get(user.id);
    return sendJson(res, 200, { dismissed: Boolean(row?.deposit_instructions_dismissed_at) });
  }
  if (pathname === '/api/auth/deposit-instructions/dismiss' && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'deposit-instructions-dismiss', 10, 60_000);
    db.prepare('UPDATE users SET deposit_instructions_dismissed_at=COALESCE(deposit_instructions_dismissed_at, ?) WHERE id=?')
      .run(Date.now(), user.id);
    return sendJson(res, 200, { ok: true, dismissed: true });
  }

  // BERSERK_DEPOSITS_V2: request creation, chain-specific verification, and atomic balance crediting.
  if (pathname === '/api/deposits' && method === 'GET') {
    requireAuth(user);
    checkRateLimit(req, 'deposits-list', 30, 60_000);
    const requestedLimit = Number(url.searchParams.get('limit') || 50);
    const limit = Number.isSafeInteger(requestedLimit) ? Math.min(100, Math.max(1, requestedLimit)) : 50;
    let cursor = null;
    try { cursor = url.searchParams.get('before') ? JSON.parse(url.searchParams.get('before')) : null; } catch {}
    const cursorValid = cursor && Number.isSafeInteger(Number(cursor.createdAt)) && typeof cursor.id === 'string';
    const clauses = ['user_id=?'];
    const params = [user.id];
    const from = Number(url.searchParams.get('from'));
    const to = Number(url.searchParams.get('to'));
    if (Number.isSafeInteger(from) && from > 0) { clauses.push('created_at>=?'); params.push(from); }
    if (Number.isSafeInteger(to) && to > 0) { clauses.push('created_at<?'); params.push(to); }
    const states = [...new Set(url.searchParams.getAll('state'))].filter(x => ['successful','processing','rejected'].includes(x));
    const statusValues = states.flatMap(x => x === 'successful' ? ['verified'] : x === 'processing' ? ['awaiting_payment','pending_verification'] : ['rejected']);
    if (states.length) { clauses.push('status IN (' + statusValues.map(() => '?').join(',') + ')'); params.push(...statusValues); }
    const networks = [...new Set(url.searchParams.getAll('network'))].filter(x => DEPOSIT_NETWORKS.includes(x));
    if (networks.length) { clauses.push('network IN (' + networks.map(() => '?').join(',') + ')'); params.push(...networks); }
    if (cursorValid) { clauses.push('(created_at<? OR (created_at=? AND id<?))'); params.push(Number(cursor.createdAt), Number(cursor.createdAt), cursor.id); }
    const rows = db.prepare(`SELECT id,network,asset,wallet_address AS address,amount,COALESCE(payment_amount,amount) AS paymentAmount,memo,status,tx_hash AS txHash,created_at AS createdAt,submitted_at AS submittedAt
      FROM deposit_requests WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC,id DESC LIMIT ?`).all(...params, limit);
    const balances = db.prepare('SELECT asset,amount_atomic AS amountAtomic,updated_at AS updatedAt FROM account_balances WHERE user_id=? ORDER BY asset').all(user.id);
    const last = rows[rows.length - 1];
    return sendJson(res, 200, { deposits: rows, balances, nextBefore: rows.length === limit && last ? { createdAt: last.createdAt, id: last.id } : null });
  }
  if (pathname === '/api/deposits' && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'deposits-create', 8, 60_000);
    const body = await readBody(req, 4000);
    const network = String(body.network || '').trim().toUpperCase();
    const asset = String(body.asset || '').trim().toUpperCase();
    const amount = String(body.amount ?? '').trim();
    if (!DEPOSIT_NETWORKS.includes(network) || !DEPOSIT_ASSETS.includes(asset)) return sendJson(res, 400, { error: 'Выберите поддерживаемую сеть и актив' });
    if (!/^(?:0|[1-9][0-9]{0,11})(?:[.][0-9]{1,18})?$/.test(amount) || !/[1-9]/.test(amount)) return sendJson(res, 400, { error: 'Укажите корректную сумму' });
    const wallet = getDepositWallets().find(item => item.enabled && item.network === network && item.asset === asset);
    if (!wallet) return sendJson(res, 400, { error: 'Пополнение этим активом в выбранной сети сейчас недоступно' });
    if (!isValidDepositWalletConfig(network, asset, wallet)) {
      return sendJson(res, 400, { error: 'Для этой сети не настроены корректные адрес получателя, token contract / mint и decimals' });
    }
    let paymentAmount, id, memo, requestedAmount, createdAt;
    try {
      db.exec('BEGIN IMMEDIATE');
      paymentAmount = createUniqueDepositPaymentAmount(network, asset, wallet.address, amount, wallet.decimals ?? null);
      id = 'DEP-' + crypto.randomBytes(10).toString('hex').toUpperCase();
      memo = ['TON','SOL'].includes(network) ? 'BM-' + crypto.randomBytes(9).toString('hex').toUpperCase() : null;
      requestedAmount = memo ? paymentAmount : amount;
      createdAt = Date.now();
      db.prepare("INSERT INTO deposit_requests(id,user_id,network,asset,wallet_address,amount,payment_amount,memo,status,created_at,token_address,asset_decimals) VALUES(?,?,?,?,?,?,?,?,'awaiting_payment',?,?,?)").run(id, user.id, network, asset, wallet.address, requestedAmount, paymentAmount, memo, createdAt, wallet.tokenAddress || null, wallet.decimals ?? depositAssetDecimals(network, asset));
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      if ((Number(error?.errcode) & 0xff) === 19) return sendJson(res, 409, { error: 'Эта сумма уже занята другой заявкой. Повторите создание пополнения.' });
      return sendJson(res, error.status || 400, { error: error.message || 'Не удалось создать заявку на пополнение' });
    }
    logSecurityEvent(req, user.id, 'deposit_request_created', { depositId: id, network, asset });
    return sendJson(res, 201, { deposit: { id, network, asset, address: wallet.address, amount: requestedAmount, paymentAmount, memo, status: 'awaiting_payment', createdAt },
      verification: 'Транзакция не проверена. Баланс не пополнен.' });
  }
  const depositTxMatch = pathname.match(new RegExp('^/api/deposits/([A-Za-z0-9-]+)/transaction$'));
  if (depositTxMatch && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'deposit-submit-tx', 6, 60_000);
    const body = await readBody(req, 4000);
    const submittedHash = String(body.txHash || '').trim();
    const deposit = db.prepare('SELECT id,network,status,tx_hash FROM deposit_requests WHERE id=? AND user_id=?').get(depositTxMatch[1], user.id);
    if (!deposit) return sendJson(res, 404, { error: 'Заявка не найдена' });
    let txHash;
    try { txHash = normalizeDepositTxHash(deposit.network, submittedHash); }
    catch (error) { return sendJson(res, error.status || 400, { error: error.message || 'Проверьте хэш транзакции' }); }
    if (deposit.status !== 'awaiting_payment') return sendJson(res, 409, { error: 'Для этой заявки хэш уже отправлен или заявка закрыта' });
    try {
      const result = db.prepare(`UPDATE deposit_requests SET tx_hash=?,status='pending_verification',submitted_at=?
        WHERE id=? AND user_id=? AND status='awaiting_payment' AND tx_hash IS NULL`).run(txHash, Date.now(), deposit.id, user.id);
      if (Number(result.changes) !== 1) return sendJson(res, 409, { error: 'Заявка уже была обновлена' });
    } catch (error) {
      if ((Number(error?.errcode) & 0xff) === 19) return sendJson(res, 409, { error: 'Этот хэш уже использован в другой заявке' });
      throw error;
    }
    logSecurityEvent(req, user.id, 'deposit_tx_submitted', { depositId: deposit.id, network: deposit.network });
    if ((deposit.network === 'TON' && ['TON','GRAM','USDT','USDC'].includes(deposit.asset)) || (deposit.network === 'SOL' && ['SOL','USDT','USDC'].includes(deposit.asset)) || (['ETH','BNB','BASE'].includes(deposit.network) && ['ETH','BNB','USDT','USDC'].includes(deposit.asset)) || (deposit.network === 'TRX' && ['TRX','USDT','USDC'].includes(deposit.asset))) {
      try {
        const verification = deposit.network === 'TRX' ? await verifyTronDeposit(deposit.id, user.id)
          : ['ETH','BNB','BASE'].includes(deposit.network) ? await verifyEvmDeposit(deposit.id, user.id)
            : deposit.network === 'SOL' ? await verifySolanaDeposit(deposit.id, user.id)
              : ['GRAM','TON'].includes(deposit.asset) ? await verifyTonNativeDeposit(deposit.id, user.id) : await verifyTonJettonDeposit(deposit.id, user.id);
        return sendJson(res, verification.verified ? 200 : 202, { ok: true, ...verification });
      } catch (error) {
        return sendJson(res, 202, { ok: true, status: 'pending_verification', credited: false,
          message: 'Хэш сохранён, но проверить сеть сейчас не удалось. Зачисления пока нет; повторите проверку позже.' });
      }
    }
    return sendJson(res, 202, { ok: true, status: 'pending_verification', credited: false,
      message: 'Хэш сохранён. Автопроверка этой сети и актива ещё не подключена; баланс не изменён.' });
  }
  const depositVerifyMatch = pathname.match(/^\/api\/deposits\/([A-Za-z0-9-]+)\/verify$/);
  if (depositVerifyMatch && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'deposit-verify', 5, 60_000);
    try {
      const depositForVerify = db.prepare('SELECT network,asset FROM deposit_requests WHERE id=? AND user_id=?').get(depositVerifyMatch[1], user.id);
      if (!depositForVerify) return sendJson(res, 404, { error: 'Заявка не найдена' });
      const verification = depositForVerify.network === 'TON' && ['GRAM','TON'].includes(depositForVerify.asset)
        ? await verifyTonNativeDeposit(depositVerifyMatch[1], user.id)
        : depositForVerify.network === 'TON' && ['USDT','USDC'].includes(depositForVerify.asset)
          ? await verifyTonJettonDeposit(depositVerifyMatch[1], user.id)
          : depositForVerify.network === 'SOL' && ['SOL','USDT','USDC'].includes(depositForVerify.asset)
            ? await verifySolanaDeposit(depositVerifyMatch[1], user.id)
            : ['ETH','BNB','BASE'].includes(depositForVerify.network) && ['ETH','BNB','USDT','USDC'].includes(depositForVerify.asset)
              ? await verifyEvmDeposit(depositVerifyMatch[1], user.id)
              : depositForVerify.network === 'TRX' && ['TRX','USDT','USDC'].includes(depositForVerify.asset)
                ? await verifyTronDeposit(depositVerifyMatch[1], user.id)
                : { verified: false, credited: false, status: 'pending_verification', message: 'Автопроверка этой сети и актива ещё не подключена.' };
      return sendJson(res, verification.verified ? 200 : 202, { ok: true, ...verification });
    } catch (error) {
      return sendJson(res, error.status || 502, { error: error.message || 'Не удалось проверить транзакцию' });
    }
  }

  // BERSERK_EMAIL_VERIFICATION_RESEND_V1: allow an authenticated user to verify an existing account's current address.
  if (pathname === '/api/auth/email-verification/resend' && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'email-verification-resend', 3, 15 * 60_000);
    checkRateLimit.bySubject('email-verification-resend:' + String(user.id), 3, 15 * 60_000);
    const account = db.prepare('SELECT email,email_verified_at FROM users WHERE id=?').get(user.id);
    if (!account) return sendJson(res, 404, { error: 'Аккаунт не найден.' });
    if (account.email_verified_at) return sendJson(res, 409, { error: 'Этот email уже подтверждён.' });
    const baseUrl = validAppBaseUrl();
    if (!baseUrl || !mailConfigAvailable()) {
      return sendJson(res, 503, { error: 'Почтовый сервис пока не настроен. Повторите попытку позже.' });
    }
    const existing = db.prepare("SELECT target_email FROM pending_email_changes WHERE user_id=? AND purpose='primary'").get(user.id);
    if (existing && String(existing.target_email || '').toLowerCase() !== String(account.email || '').toLowerCase()) {
      return sendJson(res, 409, { error: 'Уже ожидает подтверждения другой основной email. Сначала завершите или отмените его изменение.' });
    }
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    const now = Date.now();
    const expiresAt = now + 30 * 60_000;
    db.prepare('DELETE FROM pending_email_changes WHERE expires_at<=?').run(now);
    db.prepare('INSERT INTO pending_email_changes(user_id,purpose,target_email,token_hash,expires_at,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,purpose) DO UPDATE SET target_email=excluded.target_email,token_hash=excluded.token_hash,expires_at=excluded.expires_at,created_at=excluded.created_at')
      .run(user.id, 'primary', account.email, tokenHash, expiresAt, now);
    const verifyUrl = new URL('/api/auth/email/verify', baseUrl);
    verifyUrl.searchParams.set('token', token);
    try {
      await sendTransactionalEmail({
        to: account.email,
        subject: 'Подтвердите email — Berserk Market',
        text: [
          'Вы запросили подтверждение адреса электронной почты Berserk Market.',
          '',
          'Чтобы подтвердить адрес, откройте ссылку:',
          verifyUrl.toString(),
          '',
          'Ссылка действует 30 минут и используется один раз.',
          'Если вы не запрашивали это действие, проигнорируйте письмо.'
        ].join('\n')
      });
    } catch (error) {
      db.prepare('DELETE FROM pending_email_changes WHERE user_id=? AND purpose=? AND token_hash=?').run(user.id, 'primary', tokenHash);
      console.error('email verification resend delivery failed:', safeMailError(error));
      return sendJson(res, 503, { error: 'Не удалось отправить письмо подтверждения. Проверьте настройки отправителя и повторите попытку.' });
    }
    logSecurityEvent(req, user.id, 'email_verification_resent');
    return sendJson(res, 200, { ok: true, expiresAt, message: 'Письмо подтверждения отправлено на текущий основной email.' });
  }

  // BERSERK_EMAIL_CHANGE_V1: the current address remains active until the target mailbox proves ownership.
  if (pathname === '/api/auth/email-change' && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'email-change', 4, 15 * 60_000);
    const body = await readBody(req, 8_000);
    const purpose = String(body.purpose || 'primary');
    if (!['primary','backup'].includes(purpose)) return sendJson(res, 400, { error: 'Неизвестный тип адреса.' });
    const targetEmail = String(body.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail) || targetEmail.length > 254) {
      return sendJson(res, 400, { error: 'Введите корректный email.' });
    }
    const account = db.prepare('SELECT email,backup_email,password_hash,totp_enabled FROM users WHERE id=?').get(user.id);
    if (!account || !await verifyPassword(String(body.password || ''), account.password_hash)) {
      return sendJson(res, 401, { error: 'Неверный текущий пароль.' });
    }
    const baseUrl = validAppBaseUrl();
    if (!baseUrl || !mailConfigAvailable()) {
      return sendJson(res, 503, { error: 'Подтверждение email пока недоступно: владелец сайта ещё не настроил почтовый сервис и APP_BASE_URL.' });
    }
    if (Number(account.totp_enabled) === 1 && !consumeTotpOrRecoveryCode(user.id, body.totpCode)) {
      return sendJson(res, 401, { error: 'Требуется актуальный код 2FA или резервный код.' });
    }
    if (purpose === 'primary' && targetEmail === account.email.toLowerCase()) {
      return sendJson(res, 409, { error: 'Этот адрес уже является основным.' });
    }
    if (purpose === 'primary' && targetEmail === String(account.backup_email || '').toLowerCase()) return sendJson(res, 409, { error: 'Основной и резервный email должны отличаться.' });
    if (purpose === 'backup' && targetEmail === String(account.backup_email || '').toLowerCase()) {
      return sendJson(res, 409, { error: 'Этот адрес уже указан как резервный.' });
    }
    const primaryOwner = db.prepare('SELECT id FROM users WHERE LOWER(email)=? AND id<>?').get(targetEmail, user.id);
    const backupOwner = db.prepare('SELECT id FROM users WHERE LOWER(backup_email)=? AND id<>?').get(targetEmail, user.id);
    if (primaryOwner || backupOwner || (purpose === 'backup' && targetEmail === account.email.toLowerCase())) {
      return sendJson(res, 409, { error: 'Этот адрес уже используется другим аккаунтом или основным адресом.' });
    }
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    const now = Date.now();
    const expiresAt = now + 30 * 60_000;
    db.prepare('DELETE FROM pending_email_changes WHERE expires_at<=?').run(now);
    db.prepare(`INSERT INTO pending_email_changes(user_id,purpose,target_email,token_hash,expires_at,created_at)
      VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,purpose) DO UPDATE SET
      target_email=excluded.target_email,token_hash=excluded.token_hash,expires_at=excluded.expires_at,created_at=excluded.created_at`)
      .run(user.id, purpose, targetEmail, tokenHash, expiresAt, now);
    const verifyUrl = new URL('/api/auth/email/verify', baseUrl);
    verifyUrl.searchParams.set('token', token);
    const subject = purpose === 'primary' ? 'Подтверждение нового email — Berserk Market' : 'Подтверждение резервного email — Berserk Market';
    const message = [
      'Здравствуйте!',
      '',
      purpose === 'primary' ? 'Вы запросили смену основного адреса Berserk Market.' : 'Вы запросили добавление или смену резервного адреса Berserk Market.',
      'Чтобы подтвердить владение этим адресом, откройте ссылку:',
      verifyUrl.toString(),
      '',
      'Ссылка действует 30 минут и может быть использована один раз.',
      'Если вы не запрашивали это действие, просто проигнорируйте письмо.'
    ].join('\n');
    try {
      await sendTransactionalEmail({ to: targetEmail, subject, text: message });
    } catch (error) {
      db.prepare('DELETE FROM pending_email_changes WHERE user_id=? AND purpose=? AND token_hash=?').run(user.id, purpose, tokenHash);
      console.error('email verification delivery failed:', safeMailError(error));
      return sendJson(res, 503, { error: error.code === 'MAIL_NOT_CONFIGURED' ? 'Почтовый сервис не настроен.' : 'Не удалось отправить письмо подтверждения. Адрес не изменён.' });
    }
    logSecurityEvent(req, user.id, 'email_change_requested', { purpose });
    createSecurityNotification(user.id, 'email_change_requested', 'Запрошено изменение email', 'На новый адрес отправлена ссылка подтверждения. Текущий адрес пока не изменён.', { purpose });
    return sendJson(res, 200, { ok: true, expiresAt, message: 'Письмо подтверждения отправлено. Текущий адрес останется активным до подтверждения.' });
  }

  if (pathname === '/api/auth/email/verify' && (method === 'GET' || method === 'POST')) {
    const body = method === 'POST' ? await readFormBody(req, 8_000) : {};
    const token = String(method === 'POST' ? body.token || '' : url.searchParams.get('token') || '');
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return emailVerificationPage(res, 400, 'Ссылка некорректна', 'Проверьте ссылку из письма или запросите новую.');
    const now = Date.now();
    const pending = db.prepare('SELECT p.user_id,p.purpose,p.target_email,p.token_hash,p.expires_at,u.email AS old_email,u.backup_email AS old_backup_email FROM pending_email_changes p JOIN users u ON u.id=p.user_id WHERE p.token_hash=? AND p.expires_at>?')
      .get(hashToken(token), now);
    if (!pending) return emailVerificationPage(res, 410, 'Ссылка недействительна', 'Ссылка уже использована, истекла или была заменена новым запросом.');
    // Mail security scanners often prefetch links. A GET only displays a confirmation form;
    // the one-time token is consumed only after the user explicitly submits the form.
    if (method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store, max-age=0', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
      return res.end('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Подтверждение email</title><body style="font:16px system-ui;max-width:560px;margin:12vh auto;padding:24px;background:#111827;color:#f9fafb"><h1>Подтвердить email?</h1><p>Нажмите кнопку, чтобы подтвердить новый адрес Berserk Market. Если вы не запрашивали изменение, просто закройте страницу.</p><form method="post" action="/api/auth/email/verify"><input type="hidden" name="token" value="' + token + '"><button style="padding:12px 18px;border:0;border-radius:8px;background:#60a5fa;color:#111827;font-weight:700;cursor:pointer">Подтвердить адрес</button></form></body></html>');
    }
    try {
      db.exec('BEGIN IMMEDIATE');
      const consumed = db.prepare('DELETE FROM pending_email_changes WHERE token_hash=? AND expires_at>?').run(pending.token_hash, now);
      if (!consumed.changes) throw new Error('EMAIL_TOKEN_ALREADY_USED');
      if (pending.purpose === 'primary') {
        db.prepare('UPDATE users SET email=?,email_verified_at=?,email_changed_at=? WHERE id=?')
          .run(pending.target_email, now, now, pending.user_id);
      } else {
        db.prepare('UPDATE users SET backup_email=?,backup_email_verified_at=?,backup_email_changed_at=? WHERE id=?')
          .run(pending.target_email, now, now, pending.user_id);
      }
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      if (String(error.message).includes('UNIQUE') || String(error.code || '').includes('CONSTRAINT')) {
        return emailVerificationPage(res, 409, 'Адрес уже занят', 'Этот email уже используется другим аккаунтом. Текущий адрес не изменён.');
      }
      return emailVerificationPage(res, 409, 'Не удалось подтвердить адрес', 'Запрос уже обработан или больше не действителен. Попробуйте запросить новую ссылку.');
    }
    logSecurityEvent(req, pending.user_id, pending.purpose === 'primary' ? 'email_changed' : 'backup_email_verified', { purpose: pending.purpose });
    createSecurityNotification(pending.user_id, 'email_changed', 'Адрес электронной почты подтверждён', pending.purpose === 'primary' ? 'Основной email аккаунта изменён после подтверждения нового адреса.' : 'Резервный email подтверждён.', { purpose: pending.purpose });
    if (pending.purpose === 'primary' && pending.old_email) {
      try {
        await sendTransactionalEmail({
          to: pending.old_email,
          subject: 'Изменён основной email Berserk Market',
          text: 'Основной адрес вашего аккаунта Berserk Market был изменён после подтверждения нового адреса. Если это сделали не вы, немедленно войдите в аккаунт, завершите неизвестные сессии и смените пароль.'
        });
      } catch (error) { console.error('old email change alert failed:', safeMailError(error)); }
    } else if (pending.purpose === 'backup' && pending.old_backup_email) {
      try {
        await sendTransactionalEmail({
          to: pending.old_backup_email,
          subject: 'Изменён резервный email Berserk Market',
          text: 'Резервный адрес вашего аккаунта Berserk Market был изменён после подтверждения нового адреса. Если это сделали не вы, войдите в аккаунт и проверьте настройки безопасности.'
        });
      } catch (error) { console.error('old backup email change alert failed:', safeMailError(error)); }
    }
    return emailVerificationPage(res, 200, 'Email подтверждён', pending.purpose === 'primary' ? 'Новый основной адрес успешно установлен. Постоянный ID аккаунта, заказы и история сохранены.' : 'Резервный адрес успешно подтверждён.');
  }

  // BERSERK_PASSWORD_RECOVERY_V1: reset only a verified mailbox; keep 2FA enabled.
  if (pathname === '/api/auth/password-reset/request' && method === 'POST') {
    checkRateLimit(req, 'password-reset-request', 5, 15 * 60_000);
    const body = await readBody(req, 4_000);
    const email = String(body.email || '').trim().toLowerCase();
    checkRateLimit.bySubject('password-reset-email:' + hashToken(email), 3, 60 * 60_000);
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254) {
      const account = db.prepare('SELECT id,email,email_verified_at FROM users WHERE email=?').get(email);
      const baseUrl = validAppBaseUrl();
      if (account && account.email_verified_at && baseUrl && mailConfigAvailable()) {
        const token = crypto.randomBytes(32).toString('base64url');
        const tokenHash = hashToken(token);
        const now = Date.now();
        db.prepare('DELETE FROM password_reset_tokens WHERE user_id=? OR expires_at<=?').run(account.id, now);
        db.prepare('INSERT INTO password_reset_tokens(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)')
          .run(tokenHash, account.id, now + 30 * 60_000, now);
        const resetUrl = new URL('/api/auth/password-reset', baseUrl);
        resetUrl.searchParams.set('token', token);
        void sendTransactionalEmail({
          to: account.email,
          subject: 'Восстановление доступа — Berserk Market',
          text: [
            'Вы запросили сброс пароля Berserk Market.',
            '',
            'Чтобы задать новый пароль, откройте ссылку:',
            resetUrl.toString(),
            '',
            'Ссылка действует 30 минут и используется один раз.',
            'После сброса все активные сессии будут завершены. Если включена 2FA, она останется включённой.',
            'Если вы не запрашивали сброс, проигнорируйте это письмо.'
          ].join('\n')
        }).then(() => {
          logSecurityEvent(req, account.id, 'password_reset_requested');
        }).catch(error => {
          db.prepare('DELETE FROM password_reset_tokens WHERE token_hash=?').run(tokenHash);
          console.error('password reset email delivery failed:', safeMailError(error));
        });
      }
    }
    // Always return the same response to avoid disclosing whether an account exists.
    return sendJson(res, 200, { ok: true, message: 'Если аккаунт с таким подтверждённым email существует и почта настроена, инструкция будет отправлена.' });
  }

  if (pathname === '/api/auth/password-reset' && (method === 'GET' || method === 'POST')) {
    const body = method === 'POST' ? await readFormBody(req, 8_000) : {};
    const token = String(method === 'POST' ? body.token || '' : url.searchParams.get('token') || '');
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return emailVerificationPage(res, 400, 'Ссылка некорректна', 'Проверьте ссылку из письма или запросите восстановление заново.');
    const tokenHash = hashToken(token);
    const now = Date.now();
    const pending = db.prepare('SELECT user_id FROM password_reset_tokens WHERE token_hash=? AND expires_at>?').get(tokenHash, now);
    if (!pending) return emailVerificationPage(res, 410, 'Ссылка недействительна', 'Ссылка уже использована, истекла или была заменена новым запросом.');
    if (method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store, max-age=0', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
      return res.end('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Новый пароль</title><body style="font:16px system-ui;max-width:560px;margin:12vh auto;padding:24px;background:#111827;color:#f9fafb"><h1>Задайте новый пароль</h1><p>Ссылка одноразовая. После сброса все активные сессии завершатся, а 2FA останется включённой.</p><form method="post" action="/api/auth/password-reset"><input type="hidden" name="token" value="' + token + '"><label>Новый пароль (12–200 символов)<br><input required minlength="12" maxlength="200" type="password" name="password" autocomplete="new-password" style="box-sizing:border-box;width:100%;padding:12px;margin:8px 0 14px"></label><label>Повторите пароль<br><input required minlength="12" maxlength="200" type="password" name="passwordConfirm" autocomplete="new-password" style="box-sizing:border-box;width:100%;padding:12px;margin:8px 0 14px"></label><button style="padding:12px 18px;border:0;border-radius:8px;background:#60a5fa;color:#111827;font-weight:700;cursor:pointer">Сменить пароль</button></form></body></html>');
    }
    const password = String(body.password || '');
    if (password.length < 12 || password.length > 200) return emailVerificationPage(res, 400, 'Пароль не подходит', 'Новый пароль должен содержать от 12 до 200 символов. Вернитесь назад и исправьте его.');
    if (password !== String(body.passwordConfirm || '')) return emailVerificationPage(res, 400, 'Пароли не совпадают', 'Повторите ввод нового пароля.');
    const passwordHash = await hashPassword(password);
    let account;
    try {
      db.exec('BEGIN IMMEDIATE');
      const current = db.prepare('SELECT t.user_id,u.email FROM password_reset_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=? AND t.expires_at>?')
        .get(tokenHash, Date.now());
      if (!current) throw new Error('PASSWORD_RESET_TOKEN_INVALID');
      const consumed = db.prepare('DELETE FROM password_reset_tokens WHERE token_hash=? AND expires_at>?').run(tokenHash, Date.now());
      if (!consumed.changes) throw new Error('PASSWORD_RESET_TOKEN_INVALID');
      const updated = db.prepare('UPDATE users SET password_hash=?,password_changed_at=?,root_session_id=NULL WHERE id=?')
        .run(passwordHash, Date.now(), current.user_id);
      if (!updated.changes) throw new Error('PASSWORD_RESET_ACCOUNT_MISSING');
      db.prepare('UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL').run(Date.now(), current.user_id);
      db.prepare('DELETE FROM auth_challenges WHERE user_id=?').run(current.user_id);
      db.prepare('DELETE FROM webauthn_challenges WHERE user_id=?').run(current.user_id);
      db.prepare('DELETE FROM password_reset_tokens WHERE user_id=?').run(current.user_id);
      db.prepare('DELETE FROM pending_email_changes WHERE user_id=?').run(current.user_id);
      account = { id: current.user_id, email: current.email };
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      if (error.message === 'PASSWORD_RESET_TOKEN_INVALID') return emailVerificationPage(res, 410, 'Ссылка недействительна', 'Ссылка уже использована или истекла. Запросите новую.');
      return emailVerificationPage(res, 409, 'Не удалось сменить пароль', 'Аккаунт не изменён. Запросите новую ссылку и попробуйте ещё раз.');
    }
    logSecurityEvent(req, account.id, 'password_reset_completed', { sessionsRevoked: true, twoFactorPreserved: true });
    createSecurityNotification(account.id, 'password_reset_completed', 'Пароль восстановлен', 'Пароль изменён через подтверждённый email. Все прежние сессии завершены; 2FA не отключена.');
    try {
      await sendTransactionalEmail({
        to: account.email,
        subject: 'Пароль Berserk Market изменён',
        text: 'Пароль вашего аккаунта Berserk Market был изменён через процедуру восстановления. Все прежние сессии завершены, 2FA сохранена. Если это сделали не вы, немедленно обратитесь к владельцу сайта.'
      });
    } catch (error) { console.error('password reset alert failed:', safeMailError(error)); }
    return emailVerificationPage(res, 200, 'Пароль изменён', 'Пароль успешно обновлён. Все прежние сессии завершены. Теперь можно войти с новым паролем; если была включена 2FA, она по-прежнему потребуется.');
  }

  // BERSERK_ACCOUNT_PROFILE_V1: profile fields are separate from immutable account identity.
  // BERSERK_ACCOUNT_DATA_EXPORT_V1: export only user-owned data; never expose credentials or token hashes.
  if (pathname === '/api/auth/export' && method === 'GET') {
    requireAuth(user);
    checkRateLimit(req, 'account-data-export', 3, 60 * 60_000);
    const account = db.prepare(`
      SELECT id,email,role,created_at,backup_email,backup_email_verified_at,
             display_name,bio,email_verified_at,password_changed_at,email_changed_at,
             backup_email_changed_at,login_locked,totp_enabled
      FROM users WHERE id=?
    `).get(user.id);
    if (!account) return sendJson(res, 404, { error: 'Аккаунт не найден.' });
    const orders = db.prepare('SELECT id,data,created_at FROM orders WHERE user_id=? ORDER BY created_at DESC').all(user.id)
      .map(row => {
        let orderData;
        try { orderData = JSON.parse(row.data); } catch { orderData = { rawDataUnavailable: true }; }
        return { id: row.id, createdAt: row.created_at, data: orderData };
      });
    const orderEvents = db.prepare(`
      SELECT e.order_id,e.actor_type,e.event_type,e.from_status,e.to_status,e.details,e.created_at
      FROM order_events e JOIN orders o ON o.id=e.order_id
      WHERE o.user_id=? ORDER BY e.created_at DESC,e.id DESC LIMIT 2000
    `).all(user.id).map(event => {
      let details = {};
      try { details = JSON.parse(event.details || '{}'); } catch {}
      return { orderId: event.order_id, actorType: event.actor_type, type: event.event_type,
        fromStatus: event.from_status, toStatus: event.to_status, details, createdAt: event.created_at };
    });
    const sessions = db.prepare(`
      SELECT id,device_name,user_agent,ip_address,created_at,last_seen_at,expires_at,revoked_at
      FROM sessions WHERE user_id=? ORDER BY created_at DESC
    `).all(user.id);
    const browserClients = db.prepare(`
      SELECT id,session_id,device_name,user_agent,ip_address,created_at,last_seen_at
      FROM session_clients WHERE user_id=? ORDER BY created_at DESC
    `).all(user.id);
    const securityEvents = db.prepare(`
      SELECT event_type,details,ip_hash,user_agent,created_at
      FROM security_events WHERE user_id=? ORDER BY created_at DESC LIMIT 500
    `).all(user.id).map(event => {
      let details = {};
      try { details = JSON.parse(event.details || '{}'); } catch {}
      return { type: event.event_type, details, ipFingerprint: event.ip_hash ? event.ip_hash.slice(0, 12) : '', userAgent: event.user_agent, createdAt: event.created_at };
    });
    const notifications = db.prepare(`
      SELECT notification_type,title,message,details,read_at,created_at
      FROM security_notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 500
    `).all(user.id).map(item => {
      let details = {};
      try { details = JSON.parse(item.details || '{}'); } catch {}
      return { type: item.notification_type, title: item.title, message: item.message, details, readAt: item.read_at, createdAt: item.created_at };
    });
    const passkeys = db.prepare('SELECT created_at,last_used_at,device_type,backed_up,transports FROM passkeys WHERE user_id=? ORDER BY created_at').all(user.id)
      .map(item => ({ createdAt: item.created_at, lastUsedAt: item.last_used_at, deviceType: item.device_type, backedUp: Boolean(item.backed_up), transports: (() => { try { return JSON.parse(item.transports || '[]'); } catch { return []; } })() }));
    const pendingEmailChanges = db.prepare('SELECT purpose,target_email,expires_at,created_at FROM pending_email_changes WHERE user_id=? ORDER BY created_at DESC').all(user.id);
    return sendJson(res, 200, {
      format: 'berserk-market-account-export',
      version: 1,
      generatedAt: Date.now(),
      account: {
        id: account.id, email: account.email, role: account.role, createdAt: account.created_at,
        backupEmail: account.backup_email || '', backupEmailVerifiedAt: account.backup_email_verified_at,
        displayName: account.display_name || '', bio: account.bio || '',
        emailVerifiedAt: account.email_verified_at, passwordChangedAt: account.password_changed_at,
        emailChangedAt: account.email_changed_at, backupEmailChangedAt: account.backup_email_changed_at,
        newLoginsLocked: Boolean(account.login_locked), twoFactorEnabled: Boolean(account.totp_enabled)
      },
      orders, orderEvents, sessions, browserClients, securityEvents, securityNotifications: notifications,
      passkeys, pendingEmailChanges,
      excludedForSecurity: ['password hashes', 'TOTP secrets', 'recovery-code hashes', 'passkey public keys', 'session and browser tokens', 'email-verification and password-reset tokens']
    });
  }

  if (pathname === '/api/auth/profile' && method === 'GET') {
    requireAuth(user);
    const profile = db.prepare('SELECT email,email_verified_at,backup_email,backup_email_verified_at,display_name,bio,public_financials FROM users WHERE id=?').get(user.id);
    const avatar = db.prepare('SELECT updated_at FROM user_avatars WHERE user_id=?').get(user.id);
    const contactLinks = db.prepare('SELECT purpose,label,url FROM user_contact_links WHERE user_id=? ORDER BY sort_order,id').all(user.id);
    return sendJson(res, 200, {
      email: profile.email,
      backupEmail: profile.backup_email || '',
      backupEmailVerified: Boolean(profile.backup_email_verified_at),
      emailVerified: Boolean(profile.email_verified_at),
      pendingEmailChange: db.prepare('SELECT purpose,target_email,expires_at FROM pending_email_changes WHERE user_id=? AND expires_at>? ORDER BY created_at DESC LIMIT 2').all(user.id, Date.now()).map(item => ({ purpose: item.purpose, targetEmail: item.target_email, expiresAt: item.expires_at })),
      displayName: profile.display_name || '',
      bio: profile.bio || '',
      showPublicFinance: Number(profile.public_financials) === 1,
      avatarUrl: avatar ? '/api/profiles/' + user.id + '/avatar?v=' + Number(avatar.updated_at) : '',
      contactLinks
    });
  }
  if (pathname === '/api/auth/profile' && method === 'PUT') {
    requireAuth(user);
    checkRateLimit(req, 'profile-update', 10, 60_000);
    const body = await readBody(req, 8_000);
    const displayName = String(body.displayName ?? '').normalize('NFC').replace(/[\x00-\x1f\x7f]/g, '').trim();
    const bio = String(body.bio ?? '').normalize('NFC').replace(/[\x00-\x1f\x7f]/g, '').trim();
    const showPublicFinance = body.showPublicFinance === true;
    if (displayName.length < 2 || displayName.length > 32) {
      return sendJson(res, 400, { error: 'Имя пользователя обязательно и должно содержать от 2 до 32 символов.' });
    }
    if (bio.length > 240) return sendJson(res, 400, { error: 'Описание профиля не должно превышать 240 символов.' });
    const now = Date.now();
    const result = db.prepare('UPDATE users SET display_name=?,bio=?,public_financials=? WHERE id=?')
      .run(displayName, bio || null, showPublicFinance ? 1 : 0, user.id);
    if (!result.changes) return sendJson(res, 404, { error: 'Аккаунт не найден.' });
    logSecurityEvent(req, user.id, 'profile_updated', { displayNameChanged: true, bioLength: bio.length, publicFinancials: showPublicFinance });
    return sendJson(res, 200, { ok: true, displayName, bio, showPublicFinance, updatedAt: now });
  }

  if (pathname === '/api/auth/profile/avatar' && method === 'PUT') {
    requireAuth(user);
    checkRateLimit(req, 'profile-avatar-upload', 8, 60_000);
    const body = await readBody(req, 2 * 1024 * 1024);
    let avatar;
    try { avatar = validateProfileAvatarDataUrl(body.dataUrl); }
    catch (error) { return sendJson(res, error.status || 400, { error: error.message }); }
    await scanBufferIfConfigured(avatar.data);
    const now = Date.now();
    db.prepare(`INSERT INTO user_avatars(user_id,mime_type,data,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET mime_type=excluded.mime_type,data=excluded.data,updated_at=excluded.updated_at`)
      .run(user.id, avatar.mime, avatar.data, now);
    return sendJson(res, 200, { ok: true, avatarUrl: '/api/profiles/' + user.id + '/avatar?v=' + now });
  }
  if (pathname === '/api/auth/profile/avatar' && method === 'DELETE') {
    requireAuth(user);
    checkRateLimit(req, 'profile-avatar-delete', 8, 60_000);
    db.prepare('DELETE FROM user_avatars WHERE user_id=?').run(user.id);
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/auth/profile/contact-links' && method === 'PUT') {
    requireAuth(user);
    checkRateLimit(req, 'profile-contact-links', 10, 60_000);
    const body = await readBody(req, 12_000);
    let links;
    try { links = cleanUserContactLinks(body.links); }
    catch (error) { return sendJson(res, error.status || 400, { error: error.message }); }
    const now = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM user_contact_links WHERE user_id=?').run(user.id);
      const insert = db.prepare('INSERT INTO user_contact_links(user_id,purpose,label,url,sort_order,created_at,updated_at) VALUES(?,?,?,?,?,?,?)');
      for (const link of links) insert.run(user.id, link.purpose, link.label, link.url, link.sortOrder, now, now);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return sendJson(res, 200, { ok: true, links: links.map(({purpose,label,url}) => ({purpose,label,url})) });
  }

  if (pathname === '/api/profiles' && method === 'GET') {
    checkRateLimit(req, 'public-profile-search', 60, 60_000);
    const rawQuery = String(url.searchParams.get('q') || '').normalize('NFC').trim().replace(/\s+/g,' ').slice(0,64);
    const limit = Math.max(1, Math.min(30, Number(url.searchParams.get('limit')) || 20));
    const profileIdQuery = rawQuery.match(/^BM-?(\d{1,8})$/i);
    const rows = db.prepare(`SELECT u.id,u.display_name,u.bio,u.created_at,
      (SELECT updated_at FROM user_avatars a WHERE a.user_id=u.id) AS avatar_updated_at
      FROM users u
      WHERE (?='' OR INSTR(LOWER(COALESCE(u.display_name,'')),LOWER(?))>0 OR (?<>'' AND u.id=?))
      ORDER BY CASE WHEN u.id=? THEN 0 ELSE 1 END,u.created_at DESC,u.id DESC LIMIT ?`)
      .all(rawQuery, rawQuery, profileIdQuery ? String(profileIdQuery[1]) : '', profileIdQuery ? Number(profileIdQuery[1]) : -1,
        user ? Number(user.id) : -1, limit);
    const snapshot = sellerMarketplaceSnapshot();
    const profiles = rows.map(row => {
      const stats = publicProfileStats(row.id, snapshot);
      const seller = sellerProfileFor(row.id, snapshot);
      return {
        id: Number(row.id), accountId: 'BM-' + String(row.id).padStart(8,'0'),
        displayName: String(row.display_name || '').trim() || (Number(row.id) === OWNER_USER_ID ? 'Major' : 'Пользователь #' + row.id),
        bio: String(row.bio || ''), createdAt: Number(row.created_at),
        avatarUrl: row.avatar_updated_at ? '/api/profiles/' + row.id + '/avatar?v=' + Number(row.avatar_updated_at) : '',
        rating: stats.averageRating, reviewCount: stats.reviewCount, salesCount: stats.salesCount,
        sellerLevel: seller.level, sellerLevelLabel: seller.levelLabel
      };
    });
    return sendJson(res, 200, { profiles, query: rawQuery });
  }
  const profilePath = pathname.split('/');
  const profileIdFromPath = profilePath.length >= 4 && profilePath[1] === 'api' && profilePath[2] === 'profiles' && /^\d+$/.test(profilePath[3])
    ? Number(profilePath[3]) : 0;
  if (profileIdFromPath && profilePath.length === 5 && profilePath[4] === 'avatar' && method === 'GET') {
    const avatar = db.prepare('SELECT mime_type,data,updated_at FROM user_avatars WHERE user_id=?').get(profileIdFromPath);
    if (!avatar) return sendJson(res, 404, { error: 'Аватар не найден.' });
    res.writeHead(200, {
      'Content-Type': avatar.mime_type, 'Content-Length': avatar.data.length,
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=600',
      'ETag': '"' + Number(avatar.updated_at) + '"'
    });
    return res.end(avatar.data);
  }
  if (profileIdFromPath && profilePath.length === 4 && method === 'GET') {
    checkRateLimit(req, 'public-profile-read', 120, 60_000);
    const profileId = profileIdFromPath;
    const profile = db.prepare('SELECT id,display_name,bio,created_at,public_financials FROM users WHERE id=?').get(profileId);
    if (!profile) return sendJson(res, 404, { error: 'Профиль не найден.' });
    const avatar = db.prepare('SELECT updated_at FROM user_avatars WHERE user_id=?').get(profileId);
    const snapshot = sellerMarketplaceSnapshot();
    const stats = publicProfileStats(profileId, snapshot);
    const seller = sellerProfileFor(profileId, snapshot);
    const products = catalogProducts(listProducts(false, profileId));
    const reviewRows = db.prepare(`SELECT r.id,r.rating,r.body,r.created_at AS createdAt,r.user_id AS reviewerId,
        p.id AS productId,json_extract(p.data,'$.title') AS productTitle,
        COALESCE(NULLIF(reviewer.display_name,''),'Пользователь #'||reviewer.id) AS reviewerName,
        (SELECT updated_at FROM user_avatars ua WHERE ua.user_id=reviewer.id) AS reviewerAvatarUpdatedAt
      FROM product_reviews r
      JOIN products p ON p.id=r.product_id
      JOIN users reviewer ON reviewer.id=r.user_id
      WHERE COALESCE(CAST(json_extract(p.data,'$.sellerId') AS INTEGER),?)=?
      ORDER BY r.created_at DESC,r.id DESC LIMIT 100`).all(OWNER_USER_ID,profileId);
    const reviews = reviewRows.map(row => ({
      id: Number(row.id), rating: Number(row.rating), body: String(row.body || ''),
      createdAt: Number(row.createdAt), productId: Number(row.productId),
      productTitle: String(row.productTitle || 'Товар'), reviewerId:Number(row.reviewerId), reviewerName: row.reviewerName,
      reviewerAvatarUrl:row.reviewerAvatarUpdatedAt ? '/api/profiles/'+Number(row.reviewerId)+'/avatar?v='+Number(row.reviewerAvatarUpdatedAt) : '',
      replies:reviewRepliesFor(row.id),
      attachments: db.prepare('SELECT id,mime_type AS type,file_name AS name FROM review_media WHERE review_id=? ORDER BY id').all(row.id)
        .map(file => ({...file,url:'/api/review-media/'+file.id}))
    }));
    const contactLinks = db.prepare('SELECT purpose,label,url FROM user_contact_links WHERE user_id=? ORDER BY sort_order,id').all(profileId);
    const wishlists = profileWishlists(profileId, user?.id);
    const totalReservedWishes = Number(db.prepare('SELECT COUNT(*) AS count FROM user_wish_reservations r JOIN user_wishes w ON w.id=r.wish_id JOIN user_wishlists l ON l.id=w.wishlist_id WHERE l.user_id=?').get(profileId).count);
    const follow = user && Number(user.id) !== profileId
      ? db.prepare('SELECT notifications_enabled FROM user_follows WHERE follower_user_id=? AND followed_user_id=?').get(user.id,profileId)
      : null;
    const followerCount = Number(db.prepare('SELECT COUNT(*) AS count FROM user_follows WHERE followed_user_id=?').get(profileId).count);
    return sendJson(res, 200, {
      id: profileId, accountId: 'BM-' + String(profileId).padStart(8,'0'),
      displayName: String(profile.display_name || '').trim() || (profileId === OWNER_USER_ID ? 'Major' : 'Пользователь #' + profileId),
      bio: String(profile.bio || ''), createdAt: Number(profile.created_at),
      avatarUrl: avatar ? '/api/profiles/' + profileId + '/avatar?v=' + Number(avatar.updated_at) : '',
      sellerLevel: seller.level, sellerLevelLabel: seller.levelLabel,
      rating: stats.averageRating, reviewCount: stats.reviewCount, salesCount: stats.salesCount,
      balanceUsd: Number(profile.public_financials) === 1 ? '$' + stats.balanceUsd : null,
      turnoverRub: Number(profile.public_financials) === 1 ? stats.turnoverRub : null,
      publicFinancials: Number(profile.public_financials) === 1,
      followerCount, following: Boolean(follow),
      notificationsEnabled: Boolean(follow && Number(follow.notifications_enabled) === 1),
      isOwnProfile: Boolean(user && Number(user.id) === profileId),
      wishlists, reservedWishesCount: Number(user && Number(user.id) === profileId ? totalReservedWishes : 0),
      products, reviews, contactLinks
    });
  }
  if (pathname === '/api/auth/wishlists' && method === 'GET') {
    requireAuth(user);
    checkRateLimit(req, 'wishlist-own-read', 30, 60_000);
    return sendJson(res, 200, { wishlists: profileWishlists(user.id, user.id) });
  }
  if (pathname === '/api/auth/wishlists' && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'wishlist-create', 15, 60_000);
    const body = await readBody(req, 5000);
    let list;
    try { list = cleanWishlistDetails(body); }
    catch (error) { return sendJson(res, error.status || 400, { error: error.message }); }
    const now = Date.now();
    try {
      const result = db.prepare('INSERT INTO user_wishlists(user_id,title,description,visibility,created_at,updated_at) VALUES(?,?,?,?,?,?)')
        .run(user.id,list.title,list.description,list.visibility,now,now);
      return sendJson(res, 201, { ok:true, id:Number(result.lastInsertRowid), ...list, wishes:[] });
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) return sendJson(res, 409, { error:'Список с таким названием уже существует.' });
      throw error;
    }
  }
  const wishlistPathMatch = pathname.match(/^\/api\/auth\/wishlists\/(\d+)$/);
  if (wishlistPathMatch && method === 'PUT') {
    requireAuth(user);
    checkRateLimit(req, 'wishlist-update', 20, 60_000);
    const body = await readBody(req, 5000);
    const id = Number(wishlistPathMatch[1]);
    const old = db.prepare('SELECT id,title,description,visibility FROM user_wishlists WHERE id=? AND user_id=?').get(id,user.id);
    if (!old) return sendJson(res,404,{error:'Список не найден.'});
    let list;
    try { list = cleanWishlistDetails({ title:body.title ?? old.title, description:body.description ?? old.description, visibility:body.visibility ?? old.visibility }); }
    catch (error) { return sendJson(res,error.status || 400,{error:error.message}); }
    try {
      db.prepare('UPDATE user_wishlists SET title=?,description=?,visibility=?,updated_at=? WHERE id=? AND user_id=?')
        .run(list.title,list.description,list.visibility,Date.now(),id,user.id);
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) return sendJson(res,409,{error:'Список с таким названием уже существует.'});
      throw error;
    }
    return sendJson(res,200,{ok:true,...list});
  }
  if (wishlistPathMatch && method === 'DELETE') {
    requireAuth(user);
    checkRateLimit(req, 'wishlist-delete', 10, 60_000);
    const id = Number(wishlistPathMatch[1]);
    const result = db.prepare('DELETE FROM user_wishlists WHERE id=? AND user_id=?').run(id,user.id);
    if (!result.changes) return sendJson(res,404,{error:'Список не найден.'});
    return sendJson(res,200,{ok:true});
  }
  const wishlistWishesPathMatch = pathname.match(/^\/api\/auth\/wishlists\/(\d+)\/wishes$/);
  if (wishlistWishesPathMatch && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'wishlist-add-wish', 40, 60_000);
    const listId = Number(wishlistWishesPathMatch[1]);
    if (!db.prepare('SELECT id FROM user_wishlists WHERE id=? AND user_id=?').get(listId,user.id))
      return sendJson(res,404,{error:'Список не найден.'});
    const body = await readBody(req, 12_000);
    let wish;
    try { wish = cleanWishDetails(body); }
    catch (error) { return sendJson(res,error.status || 400,{error:error.message}); }
    const count = Number(db.prepare('SELECT COUNT(*) AS count FROM user_wishes WHERE user_id=?').get(user.id).count);
    if (count >= 200) return sendJson(res,429,{error:'Можно хранить не более 200 желаний.'});
    const now = Date.now();
    const result = db.prepare('INSERT INTO user_wishes(wishlist_id,user_id,title,description,product_url,image_url,price,currency,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(listId,user.id,wish.title,wish.description,wish.productUrl,wish.imageUrl,wish.price,wish.currency,now,now);
    db.prepare('UPDATE user_wishlists SET updated_at=? WHERE id=?').run(now,listId);
    return sendJson(res,201,{ok:true,id:Number(result.lastInsertRowid),...wish,createdAt:now});
  }
  const wishOwnerPathMatch = pathname.match(/^\/api\/auth\/wishes\/(\d+)$/);
  if (wishOwnerPathMatch && method === 'PUT') {
    requireAuth(user);
    checkRateLimit(req,'wishlist-wish-update',30,60_000);
    const id=Number(wishOwnerPathMatch[1]);
    const old=db.prepare('SELECT w.*,l.id AS list_id FROM user_wishes w JOIN user_wishlists l ON l.id=w.wishlist_id WHERE w.id=? AND w.user_id=?')
      .get(id,user.id);
    if (!old) return sendJson(res,404,{error:'Желание не найдено.'});
    const body=await readBody(req,12000);
    let wish;
    try { wish=cleanWishDetails({title:body.title ?? old.title,description:body.description ?? old.description,productUrl:body.productUrl ?? old.product_url,imageUrl:body.imageUrl ?? old.image_url,price:body.price ?? old.price,currency:body.currency ?? old.currency}); }
    catch(error) { return sendJson(res,error.status || 400,{error:error.message}); }
    db.prepare('UPDATE user_wishes SET title=?,description=?,product_url=?,image_url=?,price=?,currency=?,updated_at=? WHERE id=? AND user_id=?')
      .run(wish.title,wish.description,wish.productUrl,wish.imageUrl,wish.price,wish.currency,Date.now(),id,user.id);
    db.prepare('UPDATE user_wishlists SET updated_at=? WHERE id=?').run(Date.now(),old.list_id);
    return sendJson(res,200,{ok:true,...wish});
  }
  if (wishOwnerPathMatch && method === 'DELETE') {
    requireAuth(user);
    checkRateLimit(req,'wishlist-wish-delete',30,60_000);
    const id=Number(wishOwnerPathMatch[1]);
    const result=db.prepare('DELETE FROM user_wishes WHERE id=? AND user_id=?').run(id,user.id);
    if (!result.changes) return sendJson(res,404,{error:'Желание не найдено.'});
    return sendJson(res,200,{ok:true});
  }
  const reserveWishMatch=pathname.match(/^\/api\/wishes\/(\d+)\/reserve$/);
  if (reserveWishMatch && (method==='POST' || method==='DELETE')) {
    requireAuth(user);
    checkRateLimit(req,'wish-reserve',30,60_000);
    const wishId=Number(reserveWishMatch[1]);
    const wish=db.prepare('SELECT w.id,w.user_id,l.visibility FROM user_wishes w JOIN user_wishlists l ON l.id=w.wishlist_id WHERE w.id=?').get(wishId);
    if (!wish) return sendJson(res,404,{error:'Желание не найдено.'});
    if (method==='POST') {
      if (wish.visibility!=='public') return sendJson(res,404,{error:'Желание не найдено.'});
      if (Number(wish.user_id)===Number(user.id)) return sendJson(res,400,{error:'Нельзя бронировать собственное желание.'});
      try {
        db.prepare('INSERT INTO user_wish_reservations(wish_id,reserved_by_user_id,created_at) VALUES(?,?,?)').run(wishId,user.id,Date.now());
      } catch (error) {
        if (String(error.message).includes('UNIQUE')) return sendJson(res,409,{error:'Это желание уже забронировал другой пользователь.'});
        throw error;
      }
    } else {
      // A reserver can cancel their own reservation even after the owner makes the list private.
      db.prepare('DELETE FROM user_wish_reservations WHERE wish_id=? AND reserved_by_user_id=?').run(wishId,user.id);
    }
    const current=db.prepare('SELECT reserved_by_user_id FROM user_wish_reservations WHERE wish_id=?').get(wishId);
    return sendJson(res,200,{reservationStatus:!current?'free':Number(current.reserved_by_user_id)===Number(user.id)?'reserved_by_me':'reserved_by_other'});
  }

  if (profileIdFromPath && profilePath.length === 5 && profilePath[4] === 'follow' && (method === 'POST' || method === 'DELETE')) {
    requireAuth(user);
    checkRateLimit(req, 'profile-follow', 30, 60_000);
    const followedId = profileIdFromPath;
    if (!db.prepare('SELECT id FROM users WHERE id=?').get(followedId)) return sendJson(res, 404, { error: 'Профиль не найден.' });
    if (followedId === Number(user.id)) return sendJson(res, 400, { error: 'Нельзя подписаться на собственный профиль.' });
    if (method === 'POST') {
      const now = Date.now();
      db.prepare('INSERT INTO user_follows(follower_user_id,followed_user_id,notifications_enabled,created_at,updated_at) VALUES(?,?,0,?,?) ON CONFLICT(follower_user_id,followed_user_id) DO NOTHING')
        .run(user.id, followedId, now, now);
    } else {
      db.prepare('DELETE FROM user_follows WHERE follower_user_id=? AND followed_user_id=?').run(user.id,followedId);
    }
    const current = db.prepare('SELECT notifications_enabled FROM user_follows WHERE follower_user_id=? AND followed_user_id=?').get(user.id,followedId);
    return sendJson(res, 200, { following: Boolean(current), notificationsEnabled: Boolean(current && Number(current.notifications_enabled) === 1) });
  }
  if (profileIdFromPath && profilePath.length === 5 && profilePath[4] === 'notifications' && method === 'PUT') {
    requireAuth(user);
    checkRateLimit(req, 'profile-notification-setting', 30, 60_000);
    const body = await readBody(req, 2000);
    const enabled = body.enabled === true;
    const result = db.prepare('UPDATE user_follows SET notifications_enabled=?,updated_at=? WHERE follower_user_id=? AND followed_user_id=?')
      .run(enabled ? 1 : 0, Date.now(), user.id, profileIdFromPath);
    if (!result.changes) return sendJson(res, 409, { error: 'Сначала подпишитесь на этот профиль.' });
    return sendJson(res, 200, { notificationsEnabled: enabled });
  }

  if (pathname === '/api/auth/notifications' && method === 'GET') {
    requireAuth(user);
    checkRateLimit(req, 'market-notifications-read', 60, 60_000);
    const notifications = db.prepare('SELECT id,notification_type,title,message,details,read_at,created_at FROM user_notifications WHERE user_id=? ORDER BY created_at DESC,id DESC LIMIT 100')
      .all(user.id).map(item => ({
        id: Number(item.id), type: item.notification_type, title: item.title, message: item.message,
        details: (() => { try { return JSON.parse(item.details || '{}'); } catch { return {}; } })(),
        readAt: item.read_at, createdAt: Number(item.created_at)
      }));
    return sendJson(res, 200, { notifications, unreadCount: notifications.filter(item => !item.readAt).length });
  }
  const marketNotificationPath = pathname.split('/');
  if (marketNotificationPath[1] === 'api' && marketNotificationPath[2] === 'auth' && marketNotificationPath[3] === 'notifications') {
    if (marketNotificationPath.length === 6 && /^\d+$/.test(marketNotificationPath[4]) && marketNotificationPath[5] === 'read' && method === 'POST') {
      requireAuth(user);
      const id = Number(marketNotificationPath[4]);
      const result = db.prepare('UPDATE user_notifications SET read_at=COALESCE(read_at,?) WHERE id=? AND user_id=?').run(Date.now(),id,user.id);
      if (!result.changes) return sendJson(res, 404, { error: 'Уведомление не найдено.' });
      return sendJson(res, 200, { ok: true });
    }
  }
  if (pathname === '/api/auth/notifications/read-all' && method === 'POST') {
    requireAuth(user);
    const result = db.prepare('UPDATE user_notifications SET read_at=? WHERE user_id=? AND read_at IS NULL').run(Date.now(),user.id);
    return sendJson(res, 200, { ok: true, markedRead: result.changes });
  }

  if (pathname === '/api/auth/passkeys/status' && method === 'GET') {
    requireAuth(user);
    const row = db.prepare('SELECT totp_enabled FROM users WHERE id=?').get(user.id);
    const passkeys = db.prepare('SELECT credential_id,created_at,last_used_at,device_type,backed_up,transports FROM passkeys WHERE user_id=? ORDER BY created_at ASC').all(user.id);
    return sendJson(res, 200, { enabled: passkeys.length > 0, count: passkeys.length, totpEnabled: Number(row?.totp_enabled || 0) === 1, passkeys: passkeys.map((item, index) => ({ id: item.credential_id, label: `Ключ доступа ${index + 1}`, createdAt: item.created_at, lastUsedAt: item.last_used_at, deviceType: item.device_type, backedUp: Boolean(item.backed_up), transports: JSON.parse(item.transports || '[]') })), rootSession: Boolean(user.root_session_id && user.root_session_id === user.session_id) });
  }

  const passkeyRevokeMatch = pathname.match(/^\/api\/auth\/passkeys\/([^/]+)$/);
  if (passkeyRevokeMatch && method === 'DELETE') {
    requireAuth(user);
    if (!user.root_session_id || user.root_session_id !== user.session_id) return sendJson(res, 403, { error: 'Удалять ключи доступа можно только из исходной корневой сессии.' });
    let credentialId;
    try { credentialId = decodeURIComponent(passkeyRevokeMatch[1]); }
    catch { return sendJson(res, 400, { error: 'Некорректный идентификатор ключа доступа.' }); }
    if (!credentialId || credentialId.length > 2048) return sendJson(res, 400, { error: 'Некорректный идентификатор ключа доступа.' });
    db.exec('BEGIN IMMEDIATE');
    try {
      const owned = db.prepare('SELECT credential_id FROM passkeys WHERE user_id=? AND credential_id=?').get(user.id, credentialId);
      if (!owned) { db.exec('ROLLBACK'); return sendJson(res, 404, { error: 'Ключ доступа не найден.' }); }
      const count = Number(db.prepare('SELECT COUNT(*) AS count FROM passkeys WHERE user_id=?').get(user.id).count);
      if (count <= 1) { db.exec('ROLLBACK'); return sendJson(res, 409, { error: 'Нельзя удалить последний ключ. Для полной очистки используйте восстановление с паролем и 2FA.' }); }
      db.prepare('DELETE FROM passkeys WHERE user_id=? AND credential_id=?').run(user.id, credentialId);
      db.prepare('DELETE FROM webauthn_challenges WHERE user_id=?').run(user.id);
      db.exec('COMMIT');
    } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
    logSecurityEvent(req, user.id, 'passkey_revoked', { credentialId: credentialId.slice(0, 18) });
    createSecurityNotification(user.id, 'passkey_revoked', 'Ключ доступа удалён', 'Один из ключей Windows Hello / FIDO2 был удалён из аккаунта.', { credentialIdPrefix: credentialId.slice(0, 18) });
    return sendJson(res, 200, { ok: true, message: 'Ключ доступа удалён.' });
  }

  if (pathname === '/api/auth/passkeys/register-options' && method === 'POST') {
    requireAuth(user);
    if (!user.root_session_id || user.root_session_id !== user.session_id) return sendJson(res, 403, { error: 'Добавлять ключи доступа можно только из исходной корневой сессии.' });
    checkRateLimit(req, 'passkey-register', 5);
    const body = await readBody(req, 12_000);
    const account = db.prepare('SELECT email,password_hash,totp_enabled FROM users WHERE id=?').get(user.id);
    if (!account || !await verifyPassword(String(body.password || ''), account.password_hash)) return sendJson(res, 401, { error: 'Введите правильный текущий пароль.' });
    if (Number(account.totp_enabled) === 1 && !consumeTotpOrRecoveryCode(user.id, body.totpCode)) return sendJson(res, 401, { error: 'Введите действующий код 2FA или резервный код.' });
    const existing = db.prepare('SELECT credential_id,transports FROM passkeys WHERE user_id=?').all(user.id);
    const options = await generateRegistrationOptions({
      rpName: 'Berserk Market', rpID: WEBAUTHN_RP_ID,
      userID: Buffer.from(String(user.id)), userName: account.email, userDisplayName: account.email,
      attestationType: 'none',
      excludeCredentials: existing.map(item => ({ id: item.credential_id, transports: JSON.parse(item.transports || '[]') })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      supportedAlgorithmIDs: [-7, -257]
    });
    const requestId = crypto.randomUUID();
    const now = Date.now();
    db.prepare('DELETE FROM webauthn_challenges WHERE expires_at<=?').run(now);
    db.prepare('INSERT INTO webauthn_challenges(request_id,user_id,session_id,purpose,challenge,expires_at,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(requestId, user.id, user.session_id, 'register', options.challenge, now + 5 * 60_000, now);
    return sendJson(res, 200, { requestId, options });
  }

  if (pathname === '/api/auth/passkeys/register-verify' && method === 'POST') {
    requireAuth(user);
    if (!user.root_session_id || user.root_session_id !== user.session_id) return sendJson(res, 403, { error: 'Завершить регистрацию ключа можно только из исходной корневой сессии.' });
    const body = await readBody(req, 32_000);
    const pending = db.prepare("SELECT * FROM webauthn_challenges WHERE request_id=? AND user_id=? AND session_id=? AND purpose='register'").get(String(body.requestId || ''), user.id, user.session_id);
    if (!pending || Number(pending.expires_at) <= Date.now()) return sendJson(res, 401, { error: 'Запрос регистрации ключа истёк. Начните заново.' });
    let verification;
    try {
      verification = await verifyRegistrationResponse({ response: body.response, expectedChallenge: pending.challenge, expectedOrigin: WEBAUTHN_ORIGIN, expectedRPID: WEBAUTHN_RP_ID, requireUserVerification: true, supportedAlgorithmIDs: [-7, -257] });
    } catch (error) {
      db.prepare('DELETE FROM webauthn_challenges WHERE request_id=?').run(pending.request_id);
      return sendJson(res, 400, { error: 'Не удалось проверить регистрацию ключа доступа.' });
    }
    if (!verification.verified || !verification.registrationInfo) return sendJson(res, 400, { error: 'Регистрация ключа не подтверждена.' });
    const info = verification.registrationInfo;
    const credential = info.credential;
    try {
      db.exec('BEGIN IMMEDIATE');
      db.prepare('INSERT INTO passkeys(credential_id,user_id,public_key,counter,transports,device_type,backed_up,created_at) VALUES(?,?,?,?,?,?,?,?)')
        .run(credential.id, user.id, Buffer.from(credential.publicKey), Number(credential.counter || 0), JSON.stringify(credential.transports || []), info.credentialDeviceType || 'singleDevice', info.credentialBackedUp ? 1 : 0, Date.now());
      db.prepare('DELETE FROM webauthn_challenges WHERE request_id=?').run(pending.request_id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      if (String(error.message).includes('UNIQUE')) return sendJson(res, 409, { error: 'Этот ключ доступа уже зарегистрирован.' });
      throw error;
    }
    logSecurityEvent(req, user.id, 'passkey_registered', { deviceType: info.credentialDeviceType || 'singleDevice', backedUp: Boolean(info.credentialBackedUp) });
    createSecurityNotification(user.id, 'passkey_registered', 'Добавлен ключ доступа', 'В аккаунте зарегистрирован новый ключ Windows Hello / FIDO2.', { deviceType: info.credentialDeviceType || 'singleDevice', backedUp: Boolean(info.credentialBackedUp) });
    return sendJson(res, 201, { ok: true });
  }

  if (pathname === '/api/auth/passkeys/recover' && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'passkey-recovery', 3);
    if (!user.root_session_id || user.root_session_id !== user.session_id) {
      return sendJson(res, 403, { error: 'Восстановление ключа доступно только из исходной корневой сессии. Если она потеряна, потребуется восстановление владельцем базы данных.' });
    }
    const body = await readBody(req, 12_000);
    const password = String(body.password || '');
    const totpCode = String(body.totpCode || '');
    let recoveryResult = '';
    const account = db.prepare('SELECT password_hash,totp_enabled FROM users WHERE id=?').get(user.id);
    if (!account || !await verifyPassword(password, account.password_hash)) {
      return sendJson(res, 401, { error: 'Неверный текущий пароль. Ключи доступа не изменены.' });
    }
    try {
      db.exec('BEGIN IMMEDIATE');
      const currentAccount = db.prepare('SELECT password_hash,totp_enabled FROM users WHERE id=?').get(user.id);
      if (!currentAccount || currentAccount.password_hash !== account.password_hash) {
        db.exec('ROLLBACK');
        return sendJson(res, 409, { error: 'Пароль изменился во время проверки. Повторите попытку.' });
      }
      const existingPasskeyCount = Number(db.prepare('SELECT COUNT(*) AS count FROM passkeys WHERE user_id=?').get(user.id).count);
      if (existingPasskeyCount === 0) {
        db.exec('ROLLBACK');
        return sendJson(res, 409, { error: 'В аккаунте нет зарегистрированных ключей доступа для восстановления.' });
      }
      if (Number(account.totp_enabled) === 1) {
        recoveryResult = consumeTotpOrRecoveryCode(user.id, totpCode);
        if (!recoveryResult) {
          db.exec('ROLLBACK');
          return sendJson(res, 401, { error: 'Неверный код 2FA или резервный код. Ключи доступа не изменены.' });
        }
      } else {
        recoveryResult = 'password';
      }
      const now = Date.now();
      db.prepare('UPDATE sessions SET revoked_at=? WHERE user_id=? AND id<>? AND revoked_at IS NULL')
        .run(now, user.id, user.session_id);
      db.prepare('UPDATE users SET root_session_id=? WHERE id=?').run(user.session_id, user.id);
      const removed = db.prepare('DELETE FROM passkeys WHERE user_id=?').run(user.id);
      db.prepare('DELETE FROM webauthn_challenges WHERE user_id=?').run(user.id);
      db.exec('COMMIT');
      logSecurityEvent(req, user.id, 'passkeys_recovered', {
        removedPasskeys: Number(removed.changes || 0),
        revokedOtherSessions: true,
        proof: recoveryResult
      });
      createSecurityNotification(user.id, 'passkeys_recovered', 'Ключи доступа восстановлены', 'Все прежние ключи доступа удалены, остальные активные сессии завершены. Зарегистрируйте новый ключ.', { removedPasskeys: Number(removed.changes || 0), revokedOtherSessions: true });
      return sendJson(res, 200, {
        ok: true,
        removedPasskeys: Number(removed.changes || 0),
        message: 'Старые ключи удалены, остальные сессии завершены. Зарегистрируйте новый ключ доступа.'
      });
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  if (pathname === '/api/auth/root-proof/options' && method === 'GET') {
    requireAuth(user);
    if (!user.root_session_id || user.root_session_id !== user.session_id) return sendJson(res, 403, { error: 'Подтверждение корневой сессии недоступно для этого устройства.' });
    const targetMethod = String(url.searchParams.get('method') || '').toUpperCase();
    const targetPath = String(url.searchParams.get('path') || '');
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(targetMethod) || !targetPath.startsWith('/api/') || targetPath === '/api/auth/root-proof/options' || passkeyBootstrapPaths.has(targetPath)) return sendJson(res, 400, { error: 'Некорректное защищённое действие.' });
    const passkeys = db.prepare('SELECT credential_id,transports FROM passkeys WHERE user_id=?').all(user.id);
    if (!passkeys.length) return sendJson(res, 200, { required: false });
    const options = await generateAuthenticationOptions({ rpID: WEBAUTHN_RP_ID, allowCredentials: passkeys.map(item => ({ id: item.credential_id, transports: JSON.parse(item.transports || '[]') })), userVerification: 'required' });
    const requestId = crypto.randomUUID(); const now = Date.now();
    db.prepare('DELETE FROM webauthn_challenges WHERE expires_at<=?').run(now);
    db.prepare('INSERT INTO webauthn_challenges(request_id,user_id,session_id,purpose,challenge,method,path,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(requestId, user.id, user.session_id, 'root-proof', options.challenge, targetMethod, targetPath, now + 90_000, now);
    return sendJson(res, 200, { requestId, options });
  }

    // BERSERK_SESSION_RENEWAL_V1: extend the same active session without resetting its security age.
  if (pathname === '/api/auth/session-renewal' && method === 'GET') {
    requireAuth(user);
    const row = db.prepare('SELECT created_at, expires_at FROM sessions WHERE id=? AND user_id=? AND revoked_at IS NULL AND expires_at>?')
      .get(user.session_id, user.id, Date.now());
    if (!row) return sendJson(res, 401, { error: 'Текущая сессия завершена или истекла. Войдите заново.' });
    const now = Date.now();
    return sendJson(res, 200, {
      sessionCreatedAt: row.created_at,
      expiresAt: row.expires_at,
      remainingMs: Math.max(0, Number(row.expires_at) - now)
    });
  }
  if (pathname === '/api/auth/session-renewal' && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'session-renewal', 5);
    const body = await readBody(req, 16_000);
    const password = String(body.password || '');
    const credential = db.prepare('SELECT password_hash, totp_enabled FROM users WHERE id=?').get(user.id);
    if (!credential || !await verifyPassword(password, credential.password_hash)) {
      return sendJson(res, 401, { error: 'Неверный текущий пароль. Сессия не продлена.' });
    }
    if (Number(credential.totp_enabled) === 1 && !consumeTotpOrRecoveryCode(user.id, body.totpCode)) {
      return sendJson(res, 401, { error: 'Для продления сессии требуется актуальный код 2FA или резервный код.' });
    }

    const oldToken = cookieValue(req, 'bm_session');
    if (!oldToken) return sendJson(res, 401, { error: 'Токен текущей сессии не найден. Войдите заново.' });
    const oldTokenHash = hashToken(oldToken);
    const newToken = crypto.randomBytes(32).toString('base64url');
    const newTokenHash = hashToken(newToken);
    const now = Date.now();
    const expiresAt = now + SESSION_DAYS * 86400000;

    // Rotate the bearer token in the existing row. Deliberately do NOT change created_at:
    // the two-hour and seven-day security restrictions continue from the original login.
    const result = db.prepare('UPDATE sessions SET token_hash=?, expires_at=?, last_seen_at=? WHERE id=? AND user_id=? AND token_hash=? AND revoked_at IS NULL AND expires_at>?')
      .run(newTokenHash, expiresAt, now, user.session_id, user.id, oldTokenHash, now);
    if (!result.changes) return sendJson(res, 409, { error: 'Сессия уже изменилась или истекла. Войдите заново.' });

    return sendJson(res, 200, { ok: true, expiresAt, sessionId: user.session_id }, {
      'Set-Cookie': sessionCookie(newToken, SESSION_DAYS * 86400)
    });
  }
  // BERSERK_TOTP_V1: setup is initiated from an already authenticated session; the secret is shown only once.
  if (pathname === '/api/auth/2fa/status' && method === 'GET') {
    requireAuth(user);
    const row = db.prepare('SELECT totp_enabled FROM users WHERE id=?').get(user.id);
    const remaining = db.prepare('SELECT COUNT(*) AS count FROM totp_recovery_codes WHERE user_id=?').get(user.id).count;
    return sendJson(res, 200, { enabled: Number(row?.totp_enabled || 0) === 1, recoveryCodesRemaining: Number(remaining) });
  }
  if (pathname === '/api/auth/2fa/setup' && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'totp-setup', 5);
    const body = await readBody(req, 16_000);
    const account = db.prepare('SELECT password_hash, totp_enabled FROM users WHERE id=?').get(user.id);
    if (!account || !await verifyPassword(String(body.password || ''), account.password_hash)) {
      return sendJson(res, 401, { error: 'Неверный текущий пароль' });
    }
    if (Number(account.totp_enabled) === 1) return sendJson(res, 409, { error: '2FA уже включена. Сначала отключите её с подтверждением.' });
    const secret = base32Encode(crypto.randomBytes(20));
    const expiresAt = Date.now() + 10 * 60 * 1000;
    db.prepare('UPDATE users SET totp_pending_secret_enc=?, totp_pending_expires_at=? WHERE id=? AND totp_enabled=0')
      .run(encryptTotpSecret(secret), expiresAt, user.id);
    const label = encodeURIComponent(`Berserk Market:${user.email}`);
    const issuer = encodeURIComponent('Berserk Market');
    const otpauthUri = `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
    return sendJson(res, 200, { secret, otpauthUri, expiresAt, digits: 6, period: 30 });
  }
  if (pathname === '/api/auth/2fa/confirm' && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'totp-confirm', 8);
    const body = await readBody(req, 8_000);
    const pending = db.prepare('SELECT totp_pending_secret_enc, totp_pending_expires_at, totp_enabled FROM users WHERE id=?').get(user.id);
    if (!pending || Number(pending.totp_enabled) === 1 || !pending.totp_pending_secret_enc || Number(pending.totp_pending_expires_at) < Date.now()) {
      return sendJson(res, 409, { error: 'Настройка 2FA отсутствует или истекла. Начните её заново.' });
    }
    let secret;
    let counter;
    try {
      secret = decryptTotpSecret(pending.totp_pending_secret_enc);
      counter = matchingTotpCounter(base32Decode(secret), body.code, Date.now(), -1);
    } catch { counter = null; }
    if (counter == null) return sendJson(res, 400, { error: 'Неверный код. Проверьте время на телефоне и попробуйте снова.' });
    const recoveryCodes = Array.from({ length: 10 }, () => crypto.randomBytes(10).toString('hex').toUpperCase());
    db.exec('BEGIN IMMEDIATE');
    try {
      const update = db.prepare('UPDATE users SET totp_secret_enc=totp_pending_secret_enc, totp_pending_secret_enc=NULL, totp_pending_expires_at=NULL, totp_enabled=1, totp_last_counter=? WHERE id=? AND totp_enabled=0 AND totp_pending_secret_enc=?')
        .run(counter, user.id, pending.totp_pending_secret_enc);
      if (!update.changes) throw new Error('TOTP setup state changed; retry setup');
      db.prepare('DELETE FROM totp_recovery_codes WHERE user_id=?').run(user.id);
      const insert = db.prepare('INSERT INTO totp_recovery_codes(user_id,code_hash,created_at) VALUES(?,?,?)');
      for (const code of recoveryCodes) insert.run(user.id, hashToken(code), Date.now());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    logSecurityEvent(req, user.id, 'totp_enabled');
    createSecurityNotification(user.id, 'totp_enabled', 'Двухфакторная защита включена', 'Для входа и важных изменений теперь требуется дополнительный код 2FA. Сохраните резервные коды.');
    return sendJson(res, 200, { ok: true, enabled: true, recoveryCodes });
  }
  if (pathname === '/api/auth/2fa/disable' && method === 'POST') {
    requireAuth(user);
    requireSessionAge(user, 7 * 24 * 60 * 60 * 1000, 'Отключать 2FA можно через 7 дней после входа с этого устройства.');
    checkRateLimit(req, 'totp-disable', 5);
    const body = await readBody(req, 8_000);
    const account = db.prepare('SELECT password_hash, totp_enabled FROM users WHERE id=?').get(user.id);
    if (!account || Number(account.totp_enabled) !== 1) return sendJson(res, 409, { error: 'Двухфакторная аутентификация не включена.' });
    if (!await verifyPassword(String(body.password || ''), account.password_hash)) return sendJson(res, 401, { error: 'Неверный текущий пароль' });
    if (!consumeTotpOrRecoveryCode(user.id, body.code)) return sendJson(res, 401, { error: 'Неверный код 2FA или резервный код' });
    db.prepare('UPDATE users SET totp_secret_enc=NULL, totp_pending_secret_enc=NULL, totp_pending_expires_at=NULL, totp_enabled=0, totp_last_counter=-1 WHERE id=?').run(user.id);
    db.prepare('DELETE FROM totp_recovery_codes WHERE user_id=?').run(user.id);
    logSecurityEvent(req, user.id, 'totp_disabled');
    createSecurityNotification(user.id, 'totp_disabled', 'Двухфакторная защита отключена', '2FA отключена. Если это сделали не вы, немедленно защитите аккаунт и завершите неизвестные сессии.');
    return sendJson(res, 200, { ok: true, enabled: false });
  }
  // BERSERK_LOGIN_LOCK_V1: block only future logins for this account; existing sessions remain active.
  if (pathname === '/api/auth/login-lock' && method === 'GET') {
    requireAuth(user);
    const row = db.prepare('SELECT login_locked FROM users WHERE id=?').get(user.id);
    return sendJson(res, 200, { loginLocked: Number(row?.login_locked || 0) === 1 });
  }
  if (pathname === '/api/auth/login-lock' && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'login-lock', 8);
    const body = await readBody(req, 16_000);
    if (typeof body.enabled !== 'boolean') return sendJson(res, 400, { error: 'Некорректное значение настройки входа' });
    const password = String(body.password || '');
    const row = db.prepare('SELECT password_hash, totp_enabled FROM users WHERE id=?').get(user.id);
    if (!row || !await verifyPassword(password, row.password_hash)) {
      return sendJson(res, 401, { error: 'Неверный текущий пароль' });
    }
    if (Number(row.totp_enabled) === 1 && !consumeTotpOrRecoveryCode(user.id, body.totpCode)) {
      return sendJson(res, 401, { error: 'Для изменения настройки требуется актуальный код 2FA или резервный код.' });
    }
    db.prepare('UPDATE users SET login_locked=? WHERE id=?').run(body.enabled ? 1 : 0, user.id);
    const lockType = body.enabled ? 'login_lock_enabled' : 'login_lock_disabled';
    logSecurityEvent(req, user.id, lockType);
    createSecurityNotification(user.id, lockType, body.enabled ? 'Новые входы запрещены' : 'Новые входы разрешены', body.enabled ? 'Для аккаунта включён запрет новых входов. Уже открытые сессии продолжают работать.' : 'Для аккаунта снова разрешены новые входы.');
    return sendJson(res, 200, { ok: true, loginLocked: body.enabled });
  }
// BERSERK_SESSION_MANAGEMENT_V1: authenticated device/session management.
  // BERSERK_PASSWORD_CHANGE_V1: verify current credentials before changing the password.
  if (pathname === '/api/auth/password' && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'password-change', 5);
    const body = await readBody(req, 16_000);
    const currentPassword = String(body.currentPassword || '');
    const newPassword = String(body.newPassword || '');
    if (newPassword.length < 12 || newPassword.length > 200) {
      return sendJson(res, 400, { error: 'Новый пароль должен содержать от 12 до 200 символов.' });
    }
    if (newPassword === currentPassword) return sendJson(res, 400, { error: 'Новый пароль должен отличаться от текущего.' });
    if (typeof body.revokeOtherSessions !== 'boolean') return sendJson(res, 400, { error: 'Укажите, нужно ли завершить остальные сессии.' });
    const account = db.prepare('SELECT password_hash,totp_enabled,root_session_id FROM users WHERE id=?').get(user.id);
    if (!account || !await verifyPassword(currentPassword, account.password_hash)) {
      logSecurityEvent(req, user.id, 'password_change_failed', { reason: 'current_password' });
      return sendJson(res, 401, { error: 'Неверный текущий пароль.' });
    }
    if (Number(account.totp_enabled) === 1 && !consumeTotpOrRecoveryCode(user.id, body.totpCode)) {
      logSecurityEvent(req, user.id, 'password_change_failed', { reason: 'two_factor' });
      return sendJson(res, 401, { error: 'Для смены пароля требуется действующий код 2FA или резервный код.' });
    }
    const now = Date.now();
    const nextHash = await hashPassword(newPassword);
    db.exec('BEGIN IMMEDIATE');
    let revoked = 0;
    try {
      const updated = db.prepare('UPDATE users SET password_hash=?,password_changed_at=? WHERE id=? AND password_hash=?')
        .run(nextHash, now, user.id, account.password_hash);
      if (!updated.changes) throw new Error('PASSWORD_CHANGED_CONCURRENTLY');
      if (body.revokeOtherSessions) {
        db.prepare('UPDATE users SET root_session_id=NULL WHERE id=?').run(user.id);
        const result = db.prepare('UPDATE sessions SET revoked_at=? WHERE user_id=? AND id<>? AND revoked_at IS NULL AND expires_at>?')
          .run(now, user.id, user.session_id, now);
        revoked = result.changes;
        assignRootSessionIfMissing(user.id);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      if (error.message === 'PASSWORD_CHANGED_CONCURRENTLY') return sendJson(res, 409, { error: 'Пароль уже изменился в другой сессии. Обновите страницу и повторите попытку.' });
      throw error;
    }
    logSecurityEvent(req, user.id, 'password_changed', { otherSessionsRevoked: body.revokeOtherSessions, revokedSessionCount: revoked });
    createSecurityNotification(user.id, 'password_changed', 'Пароль аккаунта изменён',
      body.revokeOtherSessions
        ? 'Пароль изменён. Остальные активные сессии завершены; текущая сессия сохранена.'
        : 'Пароль изменён. Остальные активные сессии не затронуты.',
      { otherSessionsRevoked: body.revokeOtherSessions, revokedSessionCount: revoked });
    const root = db.prepare('SELECT root_session_id FROM users WHERE id=?').get(user.id);
    return sendJson(res, 200, { ok: true, revokedSessions: revoked, isRootSession: Boolean(root?.root_session_id && root.root_session_id === user.session_id) });
  }

  if (pathname === '/api/auth/security-notifications' && method === 'GET') {
    requireAuth(user);
    const notifications = db.prepare('SELECT id,notification_type,title,message,details,read_at,created_at FROM security_notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 30')
      .all(user.id).map(item => ({ id: item.id, type: item.notification_type, title: item.title, message: item.message,
        details: (() => { try { return JSON.parse(item.details); } catch { return {}; } })(), readAt: item.read_at, createdAt: item.created_at }));
    return sendJson(res, 200, { notifications, unreadCount: notifications.filter(item => !item.readAt).length });
  }
  const notificationReadMatch = pathname.match(/^\/api\/auth\/security-notifications\/(\d+)\/read$/);
  if (notificationReadMatch && method === 'POST') {
    requireAuth(user);
    const notificationId = Number(notificationReadMatch[1]);
    if (!Number.isSafeInteger(notificationId) || notificationId <= 0) return sendJson(res, 400, { error: 'Некорректный идентификатор предупреждения.' });
    const result = db.prepare('UPDATE security_notifications SET read_at=COALESCE(read_at,?) WHERE id=? AND user_id=?').run(Date.now(), notificationId, user.id);
    if (!result.changes) return sendJson(res, 404, { error: 'Предупреждение не найдено.' });
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/auth/security-notifications/read-all' && method === 'POST') {
    requireAuth(user);
    const result = db.prepare('UPDATE security_notifications SET read_at=? WHERE user_id=? AND read_at IS NULL').run(Date.now(), user.id);
    return sendJson(res, 200, { ok: true, markedRead: result.changes });
  }
  if (pathname === '/api/auth/security-events' && method === 'GET') {
    requireAuth(user);
    const events = db.prepare('SELECT id,event_type,details,ip_hash,user_agent,created_at FROM security_events WHERE user_id=? ORDER BY created_at DESC LIMIT 50')
      .all(user.id).map(event => ({
        id: event.id,
        type: event.event_type,
        details: (() => { try { return JSON.parse(event.details); } catch { return {}; } })(),
        ipFingerprint: event.ip_hash ? event.ip_hash.slice(0, 12) : '',
        userAgent: event.user_agent,
        createdAt: event.created_at
      }));
    return sendJson(res, 200, { events });
  }
  if (pathname === '/api/auth/sessions' && method === 'GET') {
    requireAuth(user);
    const now = Date.now();
    const rows = db.prepare('SELECT id, device_name, user_agent, ip_address, created_at, last_seen_at, expires_at FROM sessions WHERE user_id=? AND revoked_at IS NULL AND expires_at>? ORDER BY COALESCE(last_seen_at, created_at) DESC')
      .all(user.id, now);
    const clientRows = db.prepare(`
      SELECT sc.id, sc.session_id, sc.device_name, sc.user_agent, sc.ip_address,
             sc.created_at, sc.last_seen_at, sc.client_hash
      FROM session_clients sc
      JOIN sessions s ON s.id=sc.session_id
      WHERE sc.user_id=? AND s.revoked_at IS NULL AND s.expires_at>?
      ORDER BY COALESCE(sc.last_seen_at, sc.created_at) DESC
    `).all(user.id, now);
    const clientsBySession = new Map();
    for (const client of clientRows) {
      if (!clientsBySession.has(client.session_id)) clientsBySession.set(client.session_id, []);
      clientsBySession.get(client.session_id).push({
        id: client.id,
        deviceName: client.device_name,
        userAgent: client.user_agent,
        ipAddress: client.ip_address,
        createdAt: client.created_at,
        lastSeenAt: client.last_seen_at,
        current: client.client_hash === req.bmClientHash
      });
    }
    const sessions = rows.map(row => ({
      id: row.id,
      deviceName: row.device_name,
      userAgent: row.user_agent,
      ipAddress: row.ip_address,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      expiresAt: row.expires_at,
      current: row.id === user.session_id,
      root: Boolean(user.root_session_id && row.id === user.root_session_id),
      clients: clientsBySession.get(row.id) || []
    }));
    return sendJson(res, 200, { currentSessionId: user.session_id, sessions });
  }

  if (pathname === '/api/auth/sessions/revoke-others' && method === 'POST') {
    requireSessionAge(user, 7 * 24 * 60 * 60 * 1000, 'Завершать остальные сессии можно через 7 дней после входа с этого устройства.');
    const result = db.prepare('UPDATE sessions SET revoked_at=? WHERE user_id=? AND id<>? AND revoked_at IS NULL')
      .run(Date.now(), user.id, user.session_id);
    return sendJson(res, 200, { ok: true, revoked: result.changes });
  }

  const sessionRevokeMatch = pathname.match(/^\/api\/auth\/sessions\/([0-9a-f-]{36})$/i);
  if (sessionRevokeMatch && method === 'DELETE') {
    requireAuth(user);
    const sessionId = sessionRevokeMatch[1];
    if (sessionId !== user.session_id) {
      requireSessionAge(user, 7 * 24 * 60 * 60 * 1000, 'Завершать другие сессии можно через 7 дней после входа с этого устройства.');
    } else if (Number(user.id) === OWNER_USER_ID) {
      const activeCount = db.prepare('SELECT COUNT(*) AS count FROM sessions WHERE user_id=? AND revoked_at IS NULL AND expires_at>?')
        .get(user.id, Date.now()).count;
      if (Number(activeCount) <= 1) {
        return sendJson(res, 409, { error: 'Нельзя завершить последнюю активную сессию владельца через список устройств. Сначала войдите на другом устройстве. Обычный выход из аккаунта остаётся доступен.' });
      }
    }
    const result = db.prepare('UPDATE sessions SET revoked_at=? WHERE id=? AND user_id=? AND revoked_at IS NULL')
      .run(Date.now(), sessionId, user.id);
    if (!result.changes) return sendJson(res, 404, { error: 'Сессия не найдена или уже завершена' });
    logSecurityEvent(req, user.id, 'session_revoked', { targetSessionId: sessionId, current: sessionId === user.session_id });
    const headers = sessionId === user.session_id ? { 'Set-Cookie': sessionCookie('', 0) } : {};
    return sendJson(res, 200, { ok: true }, headers);
  }

  if (pathname === '/api/auth/register' && method === 'POST') {
    checkRateLimit(req, 'register', 6);
    const body = await readBody(req, 16_000);
    const devicePublicKey = validateBrowserDevicePublicKey(body.devicePublicKey);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const displayName = String(body.displayName ?? '').normalize('NFC').replace(/[\x00-\x1f\x7f]/g, '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return sendJson(res, 400, { error: 'Введите корректный email' });
    if (password.length < 10 || password.length > 200) return sendJson(res, 400, { error: 'Пароль должен содержать минимум 10 символов' });
    if (displayName.length < 2 || displayName.length > 32) return sendJson(res, 400, { error: 'Укажите имя пользователя длиной от 2 до 32 символов.' });
    if (!OWNER_USER_ID && OWNER_EMAIL && email === OWNER_EMAIL) {
      return sendJson(res, 403, { error: 'Аккаунт владельца уже создаётся сервером. Войдите с настроенными данными.' });
    }
    if (db.prepare('SELECT 1 FROM users WHERE LOWER(backup_email)=?').get(email)) return sendJson(res, 409, { error: 'Этот email уже указан как резервный адрес другого аккаунта.' });
    const role = 'customer';
    try {
      const passwordHash = await hashPassword(password);
      const result = db.prepare('INSERT INTO users(email,password_hash,role,display_name,created_at) VALUES(?,?,?,?,?)').run(email, passwordHash, role, displayName, Date.now());
      const token = crypto.randomBytes(32).toString('base64url');
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      const expiresAt = Date.now() + SESSION_DAYS * 86400000;
      const details = sessionDetails(req);
      db.prepare('INSERT INTO sessions(id,token_hash,user_id,expires_at,created_at,device_name,user_agent,ip_address,last_seen_at,device_public_key,device_key_created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(details.id, tokenHash, Number(result.lastInsertRowid), expiresAt, Date.now(), details.deviceName, details.userAgent, details.ipAddress, Date.now(), devicePublicKey, Date.now());
      db.prepare('UPDATE users SET root_session_id=? WHERE id=? AND root_session_id IS NULL').run(details.id, Number(result.lastInsertRowid));
      const created = db.prepare('SELECT id,email,role,display_name,root_session_id FROM users WHERE id=?').get(Number(result.lastInsertRowid));
      created.session_id = details.id;
      linkGuestOrdersToUser(req, created.id);
      logSecurityEvent(req, created.id, 'account_registered');
      let emailVerificationSent = false;
      const verificationBaseUrl = validAppBaseUrl();
      if (verificationBaseUrl && mailConfigAvailable()) {
        const verificationToken = crypto.randomBytes(32).toString('base64url');
        const verificationHash = hashToken(verificationToken);
        const verificationNow = Date.now();
        db.prepare('INSERT INTO pending_email_changes(user_id,purpose,target_email,token_hash,expires_at,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,purpose) DO UPDATE SET target_email=excluded.target_email,token_hash=excluded.token_hash,expires_at=excluded.expires_at,created_at=excluded.created_at')
          .run(created.id, 'primary', email, verificationHash, verificationNow + 30 * 60_000, verificationNow);
        const verificationUrl = new URL('/api/auth/email/verify', verificationBaseUrl);
        verificationUrl.searchParams.set('token', verificationToken);
        try {
          await sendTransactionalEmail({
            to: email,
            subject: 'Подтвердите email — Berserk Market',
            text: ['Добро пожаловать в Berserk Market!', '', 'Подтвердите адрес электронной почты, открыв ссылку:', verificationUrl.toString(), '', 'Ссылка действует 30 минут и используется один раз.'].join('\n')
          });
          emailVerificationSent = true;
        } catch (error) {
          db.prepare('DELETE FROM pending_email_changes WHERE user_id=? AND purpose=? AND token_hash=?').run(created.id, 'primary', verificationHash);
          console.error('registration email verification delivery failed:', safeMailError(error));
        }
      }
      return sendJson(res, 201, { user: publicUser(created), emailVerificationSent }, { 'Set-Cookie': sessionCookie(token, SESSION_DAYS * 86400) });
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) return sendJson(res, 409, { error: 'Аккаунт с таким email уже существует' });
      throw e;
    }
  }
  if (pathname === '/api/auth/login' && method === 'POST') {
    checkRateLimit(req, 'login', 12);
    const body = await readBody(req, 16_000);
    const devicePublicKey = validateBrowserDevicePublicKey(body.devicePublicKey);
    const email = String(body.email || '').trim().toLowerCase();
    checkRateLimit.bySubject('login-account:' + hashToken(email), 10, 15 * 60_000);
    const password = String(body.password || '');
    const row = db.prepare('SELECT id,email,password_hash,role,display_name,login_locked,totp_enabled,root_session_id FROM users WHERE email=?').get(email);
    if (!row || !await verifyPassword(password, row.password_hash)) { logSecurityEvent(req, row?.id || null, 'login_failed', { stage: 'password' }); return sendJson(res, 401, { error: 'Неверный email или пароль' }); }
    if (Number(row.login_locked) === 1) { logSecurityEvent(req, row.id, 'login_blocked'); return sendJson(res, 403, { error: 'Новые входы в этот аккаунт запрещены. Используйте уже открытую сессию, чтобы изменить настройку.' }); }
    if (Number(row.totp_enabled) === 1) {
      db.prepare('DELETE FROM auth_challenges WHERE expires_at<=?').run(Date.now());
      const challengeToken = crypto.randomBytes(32).toString('base64url');
      db.prepare('INSERT INTO auth_challenges(token_hash,user_id,expires_at,attempts,created_at) VALUES(?,?,?,?,?)')
        .run(hashToken(challengeToken), row.id, Date.now() + 5 * 60 * 1000, 0, Date.now());
      return sendJson(res, 200, { twoFactorRequired: true, challengeToken, expiresIn: 300 });
    }
    const role = Number(row.id) === OWNER_USER_ID ? 'admin' : 'customer';
    if (row.role !== role) db.prepare('UPDATE users SET role=? WHERE id=?').run(role, row.id);
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const expiresAt = Date.now() + SESSION_DAYS * 86400000;
    const details = sessionDetails(req);
    db.prepare('INSERT INTO sessions(id,token_hash,user_id,expires_at,created_at,device_name,user_agent,ip_address,last_seen_at,device_public_key,device_key_created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(details.id, tokenHash, row.id, expiresAt, Date.now(), details.deviceName, details.userAgent, details.ipAddress, Date.now(), devicePublicKey, Date.now());
    row.root_session_id = assignRootSessionIfMissing(row.id);
    linkGuestOrdersToUser(req, row.id);
    inspectSuccessfulLogin(req, row.id);
    logSecurityEvent(req, row.id, 'login_succeeded');
    return sendJson(res, 200, { user: publicUser({ ...row, role, session_id: details.id }) }, { 'Set-Cookie': sessionCookie(token, SESSION_DAYS * 86400) });
  }
  if (pathname === '/api/auth/login/2fa' && method === 'POST') {
    checkRateLimit(req, 'login-2fa', 12);
    const body = await readBody(req, 8_000);
    const devicePublicKey = validateBrowserDevicePublicKey(body.devicePublicKey);
    const challengeToken = String(body.challengeToken || '');
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(challengeToken)) return sendJson(res, 400, { error: 'Некорректный запрос подтверждения 2FA' });
    const challengeHash = hashToken(challengeToken);
    const challenge = db.prepare('SELECT user_id, expires_at, attempts FROM auth_challenges WHERE token_hash=?').get(challengeHash);
    if (challenge) checkRateLimit.bySubject('login-2fa-user:' + String(challenge.user_id), 10, 15 * 60_000);
    if (!challenge || Number(challenge.expires_at) <= Date.now() || Number(challenge.attempts) >= 5) {
      db.prepare('DELETE FROM auth_challenges WHERE token_hash=?').run(challengeHash);
      return sendJson(res, 401, { error: 'Запрос подтверждения истёк. Войдите заново.' });
    }
    const attemptUpdate = db.prepare('UPDATE auth_challenges SET attempts=attempts+1 WHERE token_hash=? AND attempts<5 AND expires_at>?')
      .run(challengeHash, Date.now());
    if (!attemptUpdate.changes) return sendJson(res, 429, { error: 'Слишком много попыток. Войдите заново.' });
    const account = db.prepare('SELECT id,email,role,display_name,login_locked,totp_enabled,root_session_id FROM users WHERE id=?').get(challenge.user_id);
    if (!account || Number(account.totp_enabled) !== 1) {
      db.prepare('DELETE FROM auth_challenges WHERE token_hash=?').run(challengeHash);
      return sendJson(res, 401, { error: 'Подтверждение 2FA больше недоступно. Войдите заново.' });
    }
    if (Number(account.login_locked) === 1) {
      db.prepare('DELETE FROM auth_challenges WHERE token_hash=?').run(challengeHash);
      return sendJson(res, 403, { error: 'Новые входы в этот аккаунт запрещены.' });
    }
    if (!consumeTotpOrRecoveryCode(account.id, body.code)) {
      logSecurityEvent(req, account.id, 'login_failed_2fa', { stage: 'totp' });
      const current = db.prepare('SELECT attempts FROM auth_challenges WHERE token_hash=?').get(challengeHash);
      if (!current || Number(current.attempts) >= 5) db.prepare('DELETE FROM auth_challenges WHERE token_hash=?').run(challengeHash);
      return sendJson(res, 401, { error: 'Неверный код 2FA или резервный код.' });
    }
    db.prepare('DELETE FROM auth_challenges WHERE token_hash=?').run(challengeHash);
    const role = Number(account.id) === OWNER_USER_ID ? 'admin' : 'customer';
    if (account.role !== role) db.prepare('UPDATE users SET role=? WHERE id=?').run(role, account.id);
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + SESSION_DAYS * 86400000;
    const details = sessionDetails(req);
    db.prepare('INSERT INTO sessions(id,token_hash,user_id,expires_at,created_at,device_name,user_agent,ip_address,last_seen_at,device_public_key,device_key_created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(details.id, hashToken(token), account.id, expiresAt, Date.now(), details.deviceName, details.userAgent, details.ipAddress, Date.now(), devicePublicKey, Date.now());
    account.root_session_id = assignRootSessionIfMissing(account.id);
    linkGuestOrdersToUser(req, account.id);
    inspectSuccessfulLogin(req, account.id);
    logSecurityEvent(req, account.id, 'login_succeeded_2fa');
    return sendJson(res, 200, { user: publicUser({ ...account, role, session_id: details.id }) }, { 'Set-Cookie': sessionCookie(token, SESSION_DAYS * 86400) });
  }
  if (pathname === '/api/auth/logout' && method === 'POST') {
    const token = cookieValue(req, 'bm_session');
    if (token) db.prepare('UPDATE sessions SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL').run(Date.now(), hashToken(token));
    if (token) { const row = db.prepare('SELECT user_id FROM sessions WHERE token_hash=?').get(hashToken(token)); if (row) logSecurityEvent(req, row.user_id, 'logout'); }
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }


  const publicInfoPageMatch = pathname.match(/^\/api\/info-pages\/([a-z0-9-]+)$/);
  if (publicInfoPageMatch && method === 'GET') {
    checkRateLimit(req, 'public-info-pages-read', 120, 60_000);
    const slug = publicInfoPageMatch[1];
    if (!Object.hasOwn(DEFAULT_INFO_PAGES, slug)) return sendJson(res, 404, { error: 'Справочная страница не найдена.' });
    const row = db.prepare('SELECT slug,category,title,intro,sections_json,updated_at FROM site_pages WHERE slug=?').get(slug);
    if (!row) return sendJson(res, 404, { error: 'Справочная страница не найдена.' });
    return sendJson(res, 200, { page: presentInfoPageRow(row) });
  }

  if (pathname === '/api/admin/info-pages' && method === 'GET') {
    requireAdmin(user);
    checkRateLimit(req, 'admin-info-pages-read', 30, 60_000);
    const pages = db.prepare('SELECT slug,category,title,intro,sections_json,updated_at FROM site_pages ORDER BY slug').all()
      .map(presentInfoPageRow);
    return sendJson(res, 200, { pages });
  }

  const adminInfoPageMatch = pathname.match(/^\/api\/admin\/info-pages\/([a-z0-9-]+)$/);
  if (adminInfoPageMatch && method === 'PUT') {
    requireAdmin(user);
    checkRateLimit(req, 'admin-info-page-update', 20, 60_000);
    const slug = adminInfoPageMatch[1];
    const fallbackPage = DEFAULT_INFO_PAGES[slug];
    if (!fallbackPage) return sendJson(res, 404, { error: 'Справочная страница не найдена.' });
    const beforeRow = db.prepare('SELECT slug,category,title,intro,sections_json,updated_at FROM site_pages WHERE slug=?').get(slug);
    if (!beforeRow) return sendJson(res, 404, { error: 'Справочная страница не найдена.' });
    const body = await readBody(req, 96 * 1024);
    const page = normalizeInfoPagePayload(body, fallbackPage);
    const now = Date.now();
    db.prepare('UPDATE site_pages SET title=?,intro=?,sections_json=?,updated_at=?,updated_by=? WHERE slug=?')
      .run(page.title, page.intro, JSON.stringify(page.sections), now, user.id, slug);
    const updatedRow = db.prepare('SELECT slug,category,title,intro,sections_json,updated_at FROM site_pages WHERE slug=?').get(slug);
    const updatedPage = presentInfoPageRow(updatedRow);
    recordAdminAudit(user.id, 'info_page_updated', 'info_page', slug, presentInfoPageRow(beforeRow), updatedPage);
    return sendJson(res, 200, { page: updatedPage });
  }

  if (pathname === '/api/ads' && method === 'GET') {
    checkRateLimit(req, 'ads-public-read', 120, 60_000);
    const rows = db.prepare(`
      SELECT id,title,description,image_url,target_url,placement,active,sort_order,created_at,updated_at
      FROM advertisements
      WHERE active=1
      ORDER BY sort_order DESC, updated_at DESC, id DESC
      LIMIT 20
    `).all();
    return sendJson(res, 200, { ads: rows.map(presentAdvertisement) });
  }

  if (pathname === '/api/admin/ads' && method === 'GET') {
    requireAdmin(user);
    checkRateLimit(req, 'admin-ads-read', 30, 60_000);
    const rows = db.prepare(`
      SELECT id,title,description,image_url,target_url,placement,active,sort_order,created_at,updated_at
      FROM advertisements ORDER BY sort_order DESC, updated_at DESC, id DESC LIMIT 200
    `).all();
    return sendJson(res, 200, { ads: rows.map(presentAdvertisement) });
  }

  if (pathname === '/api/admin/ads' && method === 'POST') {
    requireAdmin(user);
    checkRateLimit(req, 'admin-ads-create', 20, 60_000);
    const body = await readBody(req, 16_000);
    const ad = normalizeAdvertisementPayload(body);
    const now = Date.now();
    const result = db.prepare(`
      INSERT INTO advertisements(title,description,image_url,target_url,placement,active,sort_order,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)
    `).run(ad.title, ad.description, ad.imageUrl, ad.targetUrl, ad.placement, ad.active ? 1 : 0, ad.sortOrder, now, now);
    const id = Number(result.lastInsertRowid);
    recordAdminAudit(user.id, 'advertisement_created', 'advertisement', id, {}, ad);
    const row = db.prepare('SELECT * FROM advertisements WHERE id=?').get(id);
    return sendJson(res, 201, { ad: presentAdvertisement(row) });
  }

  const adminAdMatch = pathname.match(/^\/api\/admin\/ads\/(\d+)$/);
  if (adminAdMatch && method === 'PATCH') {
    requireAdmin(user);
    checkRateLimit(req, 'admin-ads-update', 30, 60_000);
    const id = Number(adminAdMatch[1]);
    if (!Number.isSafeInteger(id) || id < 1) return sendJson(res, 400, { error: 'Некорректный ID объявления' });
    const body = await readBody(req, 16_000);
    const ad = normalizeAdvertisementPayload(body);
    const beforeRow = db.prepare('SELECT * FROM advertisements WHERE id=?').get(id);
    if (!beforeRow) return sendJson(res, 404, { error: 'Рекламное объявление не найдено' });
    const before = presentAdvertisement(beforeRow);
    const now = Date.now();
    db.prepare(`
      UPDATE advertisements SET title=?,description=?,image_url=?,target_url=?,placement=?,active=?,sort_order=?,updated_at=?
      WHERE id=?
    `).run(ad.title, ad.description, ad.imageUrl, ad.targetUrl, ad.placement, ad.active ? 1 : 0, ad.sortOrder, now, id);
    recordAdminAudit(user.id, 'advertisement_updated', 'advertisement', id, before, ad);
    const row = db.prepare('SELECT * FROM advertisements WHERE id=?').get(id);
    return sendJson(res, 200, { ad: presentAdvertisement(row) });
  }

  if (adminAdMatch && method === 'DELETE') {
    requireAdmin(user);
    checkRateLimit(req, 'admin-ads-delete', 20, 60_000);
    const id = Number(adminAdMatch[1]);
    if (!Number.isSafeInteger(id) || id < 1) return sendJson(res, 400, { error: 'Некорректный ID объявления' });
    const beforeRow = db.prepare('SELECT * FROM advertisements WHERE id=?').get(id);
    if (!beforeRow) return sendJson(res, 404, { error: 'Рекламное объявление не найдено' });
    recordAdminAudit(user.id, 'advertisement_deleted', 'advertisement', id, presentAdvertisement(beforeRow), { deleted: true });
    db.prepare('DELETE FROM advertisements WHERE id=?').run(id);
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/admin/deposits' && method === 'GET') {
    requireAdmin(user);
    checkRateLimit(req, 'admin-deposits-read', 30, 60_000);
    const requestedLimit = Number(url.searchParams.get('limit') || 50);
    const limit = Number.isSafeInteger(requestedLimit) ? Math.min(100, Math.max(1, requestedLimit)) : 50;
    let cursor = null;
    try { cursor = url.searchParams.get('before') ? JSON.parse(url.searchParams.get('before')) : null; } catch {}
    const cursorValid = cursor && Number.isSafeInteger(Number(cursor.createdAt)) && typeof cursor.id === 'string';
    const clauses = [];
    const params = [];
    const from = Number(url.searchParams.get('from'));
    const to = Number(url.searchParams.get('to'));
    if (Number.isSafeInteger(from) && from > 0) { clauses.push('d.created_at>=?'); params.push(from); }
    if (Number.isSafeInteger(to) && to > 0) { clauses.push('d.created_at<?'); params.push(to); }
    const states = [...new Set(url.searchParams.getAll('state'))].filter(x => ['successful','processing','rejected'].includes(x));
    const statusValues = states.flatMap(x => x === 'successful' ? ['verified'] : x === 'processing' ? ['awaiting_payment','pending_verification'] : ['rejected']);
    if (states.length) { clauses.push('d.status IN (' + statusValues.map(() => '?').join(',') + ')'); params.push(...statusValues); }
    const networks = [...new Set(url.searchParams.getAll('network'))].filter(x => DEPOSIT_NETWORKS.includes(x));
    if (networks.length) { clauses.push('d.network IN (' + networks.map(() => '?').join(',') + ')'); params.push(...networks); }
    if (cursorValid) { clauses.push('(d.created_at<? OR (d.created_at=? AND d.id<?))'); params.push(Number(cursor.createdAt), Number(cursor.createdAt), cursor.id); }
    const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
    const rows = db.prepare(`SELECT d.id,d.user_id AS userId,u.email,d.network,d.asset,d.amount,d.payment_amount AS paymentAmount,
        d.wallet_address AS address,d.memo,d.status,d.tx_hash AS txHash,d.created_at AS createdAt,d.submitted_at AS submittedAt
      FROM deposit_requests d JOIN users u ON u.id=d.user_id${where}
      ORDER BY d.created_at DESC,d.id DESC LIMIT ?`).all(...params, limit);
    const last = rows[rows.length - 1];
    return sendJson(res, 200, { deposits: rows, nextBefore: rows.length === limit && last ? { createdAt: last.createdAt, id: last.id } : null });
  }

  if (pathname === '/api/admin/finance' && method === 'GET') {
    requireAdmin(user);checkRateLimit(req,'admin-finance-read',30,60_000);
    const now=Date.now(),cutoff=now-29*24*60*60_000;
    const ledgerRows=db.prepare(`SELECT id,entry_type AS entryType,currency,amount_atomic AS amountAtomic,reference_id AS referenceId,description,created_by AS createdBy,created_at AS createdAt FROM platform_finance_ledger ORDER BY created_at DESC,id DESC`).all();
    const totals={commission:0n,donation:0n,advertising:0n,refund:0n,expense:0n};
    for(const row of ledgerRows)if(row.currency==='RUB'&&Object.hasOwn(totals,row.entryType))totals[row.entryType]+=BigInt(row.amountAtomic||'0');
    const completedEscrowRows=db.prepare(`SELECT data FROM orders WHERE json_extract(data,'$.type')='escrow' AND json_extract(data,'$.status')='completed'`).all();
    let turnoverAtomic=0n;for(const row of completedEscrowRows){try{turnoverAtomic+=parseRubKopeks(Number(JSON.parse(row.data).rubAmount).toFixed(2))*RUB_ATOMIC_PER_KOPECK;}catch{}}
    const completedDeals=Number(db.prepare(`SELECT COUNT(*) AS count FROM orders WHERE
      (json_extract(data,'$.type')='escrow' AND json_extract(data,'$.status')='completed') OR
      (json_extract(data,'$.type') IN ('crypto_product','usdt') AND json_extract(data,'$.status')='usdt_sent') OR
      (json_extract(data,'$.type')='service' AND json_extract(data,'$.status')='completed')`).get()?.count||0);
    const completedGramRows=db.prepare(`SELECT data FROM orders WHERE json_extract(data,'$.type') IN ('crypto_product','usdt') AND json_extract(data,'$.status')='usdt_sent'`).all();
    let turnoverGramAtomic=0n,turnoverUsd=0;
    for(const row of completedGramRows){try{const order=JSON.parse(row.data);if(order.tonAmount)turnoverGramAtomic+=decimalToAtomic18(Number(order.tonAmount).toFixed(6));if(order.type==='usdt')turnoverUsd+=Number(order.usd)||0;}catch{}}
    const trafficToday=db.prepare(`SELECT COUNT(*) AS visitors,COALESCE(SUM(sessions),0) AS sessions,COALESCE(SUM(page_views),0) AS pageViews FROM site_traffic_daily WHERE visit_date=?`).get(new Date(now).toISOString().slice(0,10));
    const traffic30=db.prepare(`SELECT COUNT(*) AS visitorDays,COALESCE(SUM(sessions),0) AS sessions,COALESCE(SUM(page_views),0) AS pageViews FROM site_traffic_daily WHERE visit_date>=?`).get(new Date(cutoff).toISOString().slice(0,10));
    const daily=new Map();for(let dayOffset=29;dayOffset>=0;dayOffset--){const date=new Date(now-dayOffset*24*60*60_000).toISOString().slice(0,10);daily.set(date,{date,turnoverAtomic:0n,commissionAtomic:0n,donationAtomic:0n,advertisingAtomic:0n,refundAtomic:0n,expenseAtomic:0n,visitors:0,sessions:0,pageViews:0});}
    const dailyLedgerRows=db.prepare(`SELECT entry_type AS entryType,currency,amount_atomic AS amountAtomic,created_at AS createdAt FROM platform_finance_ledger WHERE created_at>=?`).all(cutoff);
    for(const row of dailyLedgerRows){if(row.currency!=='RUB')continue;const day=daily.get(new Date(Number(row.createdAt)).toISOString().slice(0,10));if(!day)continue;const field=({commission:'commissionAtomic',donation:'donationAtomic',advertising:'advertisingAtomic',refund:'refundAtomic',expense:'expenseAtomic'})[row.entryType];if(field)day[field]+=BigInt(row.amountAtomic||'0');}
    const recentCompleted=db.prepare(`SELECT data,created_at AS createdAt FROM orders WHERE json_extract(data,'$.type')='escrow' AND json_extract(data,'$.status')='completed' AND CAST(json_extract(data,'$.completedAt') AS INTEGER)>=?`).all(cutoff);
    for(const row of recentCompleted){try{const order=JSON.parse(row.data),date=new Date(Number(order.completedAt||row.createdAt)).toISOString().slice(0,10),day=daily.get(date);if(day)day.turnoverAtomic+=parseRubKopeks(Number(order.rubAmount).toFixed(2))*RUB_ATOMIC_PER_KOPECK;}catch{}}
    const trafficRows=db.prepare('SELECT visit_date AS visitDate,COUNT(*) AS visitors,COALESCE(SUM(sessions),0) AS sessions,COALESCE(SUM(page_views),0) AS pageViews FROM site_traffic_daily WHERE visit_date>=? GROUP BY visit_date').all(new Date(cutoff).toISOString().slice(0,10));
    for(const row of trafficRows){const day=daily.get(row.visitDate);if(day){day.visitors=Number(row.visitors)||0;day.sessions=Number(row.sessions)||0;day.pageViews=Number(row.pageViews)||0;}}
    const asRub=value=>atomic18ToRub(value.toString()),netAtomic=totals.commission+totals.donation+totals.advertising-totals.refund-totals.expense;
    const activeAds=Number(db.prepare('SELECT COUNT(*) AS count FROM advertisements WHERE active=1').get()?.count||0);
    return sendJson(res,200,{metrics:{turnoverRub:asRub(turnoverAtomic),turnoverGram:atomic18ToDecimal(turnoverGramAtomic.toString()),turnoverUsd:String(turnoverUsd),completedDeals,completedEscrowDeals:completedEscrowRows.length,
      commissionRub:asRub(totals.commission),donationsRub:asRub(totals.donation),advertisingRub:asRub(totals.advertising),refundsRub:asRub(totals.refund),expensesRub:asRub(totals.expense),netRub:asRub(netAtomic),activeAds,
      visitorsToday:Number(trafficToday?.visitors||0),sessionsToday:Number(trafficToday?.sessions||0),pageViewsToday:Number(trafficToday?.pageViews||0),visitorDays30:Number(traffic30?.visitorDays||0),sessions30:Number(traffic30?.sessions||0),pageViews30:Number(traffic30?.pageViews||0)},
      chart:[...daily.values()].map(day=>({date:day.date,turnoverRub:asRub(day.turnoverAtomic),commissionRub:asRub(day.commissionAtomic),donationsRub:asRub(day.donationAtomic),advertisingRub:asRub(day.advertisingAtomic),refundsRub:asRub(day.refundAtomic),expensesRub:asRub(day.expenseAtomic),visitors:day.visitors,sessions:day.sessions,pageViews:day.pageViews})),
      entries:ledgerRows.slice(0,100).map(row=>({...row,amountRub:row.currency==='RUB'?asRub(BigInt(row.amountAtomic||'0')):null}))});
  }

  if (pathname === '/api/admin/finance/entries' && method === 'POST') {
    requireAdmin(user);checkRateLimit(req,'admin-finance-entry',20,60_000);
    const body=await readBody(req,8000),type=String(body.type||'').trim();
    if(!['donation','advertising','refund','expense'].includes(type))return sendJson(res,400,{error:'Выберите допустимый тип финансовой записи.'});
    const description=String(body.description||'').trim().slice(0,240);if(description.length<3)return sendJson(res,400,{error:'Добавьте описание или источник платежа.'});
    let amountAtomic;try{amountAtomic=parseRubKopeks(body.amount)*RUB_ATOMIC_PER_KOPECK;}catch(error){return sendJson(res,400,{error:error.message});}
    if(amountAtomic<=0n)return sendJson(res,400,{error:'Сумма должна быть больше нуля.'});
    const referenceId='MANUAL-FIN-'+crypto.randomBytes(12).toString('hex').toUpperCase();db.exec('BEGIN IMMEDIATE');
    try{recordPlatformFinanceEntry(type,'RUB',amountAtomic,referenceId,description,user.id,{source:'owner_manual_verified_entry'});
      recordAdminAudit(user.id,'finance_entry_created','finance_entry',referenceId,{}, {type,currency:'RUB',amountRub:atomic18ToRub(amountAtomic.toString()),description});db.exec('COMMIT');}
    catch(error){try{db.exec('ROLLBACK')}catch{};throw error;}
    return sendJson(res,201,{ok:true,entry:{id:referenceId,type,currency:'RUB',amountRub:atomic18ToRub(amountAtomic.toString()),description,createdAt:Date.now()}});
  }

  if (pathname === '/api/admin/audit' && method === 'GET') {
    requireAdmin(user);
    checkRateLimit(req, 'admin-audit-read', 30, 60_000);
    const requestedLimit = Number(url.searchParams.get('limit') || 100);
    const limit = Number.isSafeInteger(requestedLimit) ? Math.min(200, Math.max(1, requestedLimit)) : 100;
    const beforeId = Number(url.searchParams.get('before') || 0);
    const rows = beforeId > 0
      ? db.prepare('SELECT id,actor_user_id,action,target_type,target_id,before_data,after_data,created_at FROM admin_audit_events WHERE id<? ORDER BY id DESC LIMIT ?').all(beforeId, limit)
      : db.prepare('SELECT id,actor_user_id,action,target_type,target_id,before_data,after_data,created_at FROM admin_audit_events ORDER BY id DESC LIMIT ?').all(limit);
    const events = rows.map(row => ({ ...row, before: parseAdminAuditData(row.before_data), after: parseAdminAuditData(row.after_data), before_data: undefined, after_data: undefined }));
    return sendJson(res, 200, { events, nextBefore: rows.length === limit ? rows[rows.length - 1].id : null });
  }

  if (pathname === '/api/admin/users' && method === 'GET') {
    requireAdmin(user);
    checkRateLimit(req, 'admin-users-read', 30, 60_000);
    const rows = db.prepare(`
      SELECT id,email,role,created_at,login_locked,totp_enabled,email_verified_at
      FROM users ORDER BY id DESC LIMIT 500
    `).all();
    return sendJson(res, 200, { users: rows.map(row => ({
      id: row.id, email: row.email, role: row.role, createdAt: row.created_at,
      loginLocked: Number(row.login_locked || 0) === 1,
      twoFactorEnabled: Number(row.totp_enabled || 0) === 1,
      emailVerified: Boolean(row.email_verified_at),
      protectedOwner: Number(row.id) === OWNER_USER_ID
    })) });
  }

  const adminUserMatch = pathname.match(/^\/api\/admin\/users\/(\d+)$/);
  if (adminUserMatch && method === 'PATCH') {
    requireAdmin(user);
    checkRateLimit(req, 'admin-user-update', 20, 60_000);
    const targetId = Number(adminUserMatch[1]);
    if (!Number.isSafeInteger(targetId) || targetId < 1) return sendJson(res, 400, { error: 'Некорректный ID аккаунта' });
    if (targetId === OWNER_USER_ID) return sendJson(res, 403, { error: 'Главный аккаунт владельца защищён от изменений через панель' });
    if (targetId === Number(user.id)) return sendJson(res, 403, { error: 'Нельзя менять собственную роль или блокировать свой аккаунт отсюда' });
    const body = await readBody(req);
    if (Object.keys(body).length !== 1 || !Object.hasOwn(body, 'loginLocked')) {
      return sendJson(res, 400, { error: 'Через панель разрешено изменять только loginLocked. Роль владельца назначается при первоначальной настройке.' });
    }
    if (typeof body.loginLocked !== 'boolean') {
      return sendJson(res, 400, { error: 'loginLocked должен быть логическим значением' });
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = db.prepare('SELECT id,email,login_locked FROM users WHERE id=?').get(targetId);
      if (!current) { db.exec('ROLLBACK'); return sendJson(res, 404, { error: 'Аккаунт не найден' }); }
      const next = { loginLocked: body.loginLocked };
      db.prepare('UPDATE users SET login_locked=? WHERE id=?').run(next.loginLocked ? 1 : 0, targetId);
      recordAdminAudit(user.id, 'user_login_lock_updated', 'user', targetId,
        { loginLocked: Number(current.login_locked || 0) === 1 }, next);
      logSecurityEvent(req, targetId, 'admin_login_lock_updated', { actorUserId: user.id, loginLocked: next.loginLocked });
      db.exec('COMMIT');
      return sendJson(res, 200, { ok: true, user: { id: targetId, email: current.email, ...next } });
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  const aiFileMatch = pathname.match(/^\/api\/products\/(\d+)\/ai-file$/);
  if (aiFileMatch && method === 'GET') {
    const productId = Number(aiFileMatch[1]);
    const product = getProduct(productId);
    if (!product || product.category !== 'ai') return sendJson(res, 404, { error: 'ИИ-продукт не найден' });
    const file = db.prepare('SELECT file_name,mime_type,data FROM ai_product_files WHERE product_id=?').get(productId);
    if (!file) return sendJson(res, 404, { error: 'Файл товара ещё не загружен' });
    const sellerId = resolveProductSellerId(product.sellerId);
    const isOwner = Boolean(user && user.role === 'admin' && Number(user.id) === OWNER_USER_ID);
    const isSeller = Boolean(user && Number(user.id) === sellerId);
    let allowed = isOwner || isSeller || (product.aiTariff === 'FREE' && product.active !== false);
    if (!allowed && product.aiTariff !== 'FREE') {
      const buyerOrder = user ? db.prepare("SELECT id FROM orders WHERE user_id=? AND CAST(json_extract(data,'$.productId') AS INTEGER)=? AND json_extract(data,'$.aiProduct')=1 AND json_extract(data,'$.status')='completed' AND json_extract(data,'$.type') IN ('service','escrow') LIMIT 1").get(Number(user.id), productId) : null;
      const guestHash = !user ? guestTokenHash(req) : '';
      const guestOrder = guestHash ? db.prepare("SELECT id FROM orders WHERE guest_token_hash=? AND CAST(json_extract(data,'$.productId') AS INTEGER)=? AND json_extract(data,'$.type')='service' AND json_extract(data,'$.aiProduct')=1 AND json_extract(data,'$.status')='completed' LIMIT 1").get(guestHash, productId) : null;
      allowed = Boolean(buyerOrder || guestOrder);
    }
    if (!allowed) return sendJson(res, 403, { error: product.aiTariff === 'FREE' ? 'Бесплатный файл сейчас недоступен' : 'Скачивание откроется после подтверждения заказа продавцом' });
    const encodedName = encodeURIComponent(file.file_name).replace(/['()]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase());
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': file.data.length, 'Content-Disposition': "attachment; filename*=UTF-8''" + encodedName, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store, max-age=0' });
    return res.end(file.data);
  }

  const reviewMatch=pathname.match(/^\/api\/products\/(\d+)\/reviews$/);
  if(reviewMatch&&method==='GET'){
    const productId=Number(reviewMatch[1]),product=getProduct(productId);
    if(!product)return sendJson(res,404,{error:'Товар не найден'});
    const rows=db.prepare(`SELECT r.id,r.user_id AS userId,r.rating,r.body,r.created_at AS createdAt,
        COALESCE(NULLIF(u.display_name,''),'Пользователь #'||u.id) AS displayName,
        (SELECT updated_at FROM user_avatars ua WHERE ua.user_id=u.id) AS avatarUpdatedAt
      FROM product_reviews r JOIN users u ON u.id=r.user_id
      WHERE r.product_id=? ORDER BY r.created_at DESC,r.id DESC LIMIT 100`).all(productId);
    const reviews=rows.map(row=>({
      id:Number(row.id),userId:Number(row.userId),rating:Number(row.rating),body:String(row.body||''),
      createdAt:Number(row.createdAt),displayName:String(row.displayName||'Покупатель'),
      avatarUrl:row.avatarUpdatedAt ? '/api/profiles/'+Number(row.userId)+'/avatar?v='+Number(row.avatarUpdatedAt) : '',
      replies:reviewRepliesFor(row.id),
      attachments:db.prepare('SELECT id,mime_type AS type,file_name AS name FROM review_media WHERE review_id=? ORDER BY id').all(row.id)
        .map(file=>({...file,url:'/api/review-media/'+file.id}))
    }));
    const summary=db.prepare('SELECT COUNT(*) AS count,ROUND(AVG(rating),1) AS average FROM product_reviews WHERE product_id=?').get(productId);
    const existing=user&&db.prepare('SELECT id FROM product_reviews WHERE product_id=? AND user_id=? LIMIT 1').get(productId,user.id);
    const isOwnProduct=user&&resolveProductSellerId(product.sellerId)===Number(user.id);
    const purchase=user&&!isOwnProduct?reviewPurchaseFor(user.id,productId):null;
    return sendJson(res,200,{reviews,summary,canReview:Boolean(purchase),alreadyReviewed:Boolean(existing&&!purchase),signedIn:Boolean(user),
      reason:!user?'Войдите в аккаунт, чтобы оставить отзыв.':isOwnProduct?'Нельзя оставлять отзыв на собственный товар.':!purchase&&existing?'Вы уже оставили отзывы за все завершённые покупки этого товара.':!purchase?'Оставить отзыв можно после завершённой покупки этого товара.':''});
  }
  if(reviewMatch&&method==='POST'){
    requireAuth(user);checkRateLimit(req,'product-review-create',5,60*60_000);
    const productId=Number(reviewMatch[1]);
    const reviewProduct=getProduct(productId);if(!reviewProduct)return sendJson(res,404,{error:'Товар не найден'});
    if(resolveProductSellerId(reviewProduct.sellerId)===Number(user.id))return sendJson(res,403,{error:'Нельзя оставлять отзыв на собственный товар'});
    const body=await readBody(req,36_000_000),rating=Number(body.rating),reviewText=String(body.text||'').trim();
    if(!Number.isInteger(rating)||rating<1||rating>5)return sendJson(res,400,{error:'Выберите оценку от 1 до 5 звёзд'});
    if(reviewText.length>3000)return sendJson(res,400,{error:'Текст отзыва не должен превышать 3000 символов'});
    const raw=Array.isArray(body.attachments)?body.attachments:[];
    if(!reviewText&&!raw.length)return sendJson(res,400,{error:'Добавьте текст или вложение к отзыву'});
    if(raw.length>5)return sendJson(res,400,{error:'Можно добавить не более 5 изображений или одно видео'});
    let media;try{media=raw.map(validateReviewMedia);}catch(e){return sendJson(res,e.status||400,{error:e.message});}
    for (const file of media) await scanBufferIfConfigured(file.buffer);
    if(media.some(x=>x.kind==='video')&&(media.length!==1||raw.length!==1))return sendJson(res,400,{error:'Видео можно добавить только одно, без изображений'});
    if(media.some(x=>x.kind==='image')&&media.some(x=>x.kind==='video'))return sendJson(res,400,{error:'Нельзя смешивать изображения и видео в одном отзыве'});
    if(media.reduce((n,x)=>n+x.buffer.length,0)>24*1024*1024)return sendJson(res,413,{error:'Общий размер вложений не должен превышать 24 МБ'});
    db.exec('BEGIN IMMEDIATE');
    try{
      const purchase=reviewPurchaseFor(user.id,productId);
      if(!purchase){db.exec('ROLLBACK');return sendJson(res,403,{error:'Для нового отзыва нужна ещё одна завершённая покупка этого товара'});}
      const now=Date.now(),insert=db.prepare('INSERT INTO product_reviews(product_id,user_id,order_id,rating,body,created_at) VALUES(?,?,?,?,?,?)')
        .run(productId,user.id,purchase.id,rating,reviewText,now),reviewId=Number(insert.lastInsertRowid);
      const add=db.prepare('INSERT INTO review_media(review_id,mime_type,file_name,data,created_at) VALUES(?,?,?,?,?)');
      for(const file of media)add.run(reviewId,file.mime,file.name,file.buffer,now);
      db.exec('COMMIT');return sendJson(res,201,{ok:true,reviewId});
    }catch(e){try{db.exec('ROLLBACK');}catch{}if(String(e.message).includes('UNIQUE constraint failed'))return sendJson(res,409,{error:'За эту покупку отзыв уже оставлен'});throw e;}
  }
  const reviewReplyMatch=pathname.match(/^\/api\/reviews\/(\d+)\/replies$/);
  if(reviewReplyMatch&&method==='POST'){
    requireAuth(user);checkRateLimit(req,'product-review-reply',20,60*60_000);
    const reviewId=Number(reviewReplyMatch[1]),exists=db.prepare('SELECT id FROM product_reviews WHERE id=?').get(reviewId);
    if(!exists)return sendJson(res,404,{error:'Отзыв не найден.'});
    const body=await readBody(req,8000),replyText=String(body.text||'').replace(/\u0000/g,'').trim();
    if(!replyText)return sendJson(res,400,{error:'Напишите ответ на отзыв.'});
    if(replyText.length>2000)return sendJson(res,400,{error:'Ответ не должен превышать 2000 символов.'});
    const now=Date.now(),insert=db.prepare('INSERT INTO product_review_replies(review_id,user_id,body,created_at) VALUES(?,?,?,?)').run(reviewId,user.id,replyText,now);
    const author=db.prepare("SELECT display_name,(SELECT updated_at FROM user_avatars ua WHERE ua.user_id=users.id) AS avatar_updated_at FROM users WHERE id=?").get(user.id);
    return sendJson(res,201,{ok:true,reply:{
      id:Number(insert.lastInsertRowid),userId:Number(user.id),isOwner:Number(user.id)===OWNER_USER_ID,
      displayName:String(author?.display_name||'').trim()||'Пользователь #'+Number(user.id),
      avatarUrl:author?.avatar_updated_at?'/api/profiles/'+Number(user.id)+'/avatar?v='+Number(author.avatar_updated_at):'',
      body:replyText,createdAt:now
    }});
  }
  const mediaMatch=pathname.match(/^\/api\/review-media\/(\d+)$/);
  if(mediaMatch&&method==='GET'){
    const file=db.prepare('SELECT mime_type,file_name,data FROM review_media WHERE id=?').get(Number(mediaMatch[1]));
    if(!file)return sendJson(res,404,{error:'Файл не найден'});
    res.writeHead(200,{'Content-Type':file.mime_type,'Content-Length':file.data.length,'Content-Disposition':"inline; filename*=UTF-8''"+encodeURIComponent(file.file_name),
      'X-Content-Type-Options':'nosniff','Cache-Control':'public, max-age=31536000, immutable'});
    return res.end(file.data);
  }

  if (pathname === '/api/products' && method === 'GET') return sendJson(res, 200, { products: catalogProducts(listProducts(user?.role === 'admin')) });
  if (pathname === '/api/seller/products' && method === 'GET') {
    requireAuth(user);
    checkRateLimit(req, 'seller-products-read', 30, 60_000);
    const snapshot=sellerMarketplaceSnapshot();
    return sendJson(res, 200, { products: listProducts(true, user.id), sellerProfile:sellerProfileFor(user.id,snapshot) });
  }
  if (pathname === '/api/products' && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'products-create', 10, 60_000);
    const body = await readBody(req, 12 * 1024 * 1024);
    const raw = body.product;
    if (!raw || typeof raw !== 'object') return sendJson(res, 400, { error: 'Некорректное объявление' });
    const isOwner = user.role === 'admin' && Number(user.id) === OWNER_USER_ID;
    if (!isOwner && (raw.category === 'crypto' || raw.special)) return sendJson(res, 403, { error: 'Пользовательские объявления не могут использовать специальные крипто- и сервисные настройки' });
    const uploadedAiFile = parseAiProductFile(body.aiFile);
    if (uploadedAiFile) await scanBufferIfConfigured(uploadedAiFile.data);
    if (uploadedAiFile && raw.category !== 'ai') return sendJson(res, 400, { error: 'Текстовый файл можно прикрепить только к ИИ-продукту' });
    const maxId = db.prepare('SELECT COALESCE(MAX(id),0) AS id FROM products').get().id;
    const product = cleanProduct(raw, maxId + 1, user.id, uploadedAiFile ? { fileName: uploadedAiFile.fileName, fileSize: uploadedAiFile.fileSize } : null);
    for (const imageBuffer of inlineProductImageBuffers(product)) await scanBufferIfConfigured(imageBuffer);
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!isOwner) {
        const profile=sellerProfileFor(user.id),count=Number(db.prepare("SELECT COUNT(*) AS n FROM products WHERE CAST(json_extract(data,'$.sellerId') AS INTEGER)=?").get(user.id).n);
        if (count >= profile.listingLimit) {
          db.exec('ROLLBACK');
          return sendJson(res, 429, { error: 'Лимит уровня «'+profile.levelLabel+'» — '+profile.listingLimit+' объявления. Выполняйте заказы и получайте отзывы за покупки, чтобы повысить уровень.' });
        }
      }
      saveProduct(product);
      if (uploadedAiFile) saveAiProductFile(product.id, uploadedAiFile);
      if (isOwner) recordAdminAudit(user.id, 'product_created', 'product', product.id, {}, product);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    if (product.active) notifyProductFollowers(user.id, 'product_new', product);
    return sendJson(res, 201, { product: presentProduct(product) });
  }
  if (pathname === '/api/products/import' && method === 'PUT') {
    requireAdmin(user);
    const body = await readBody(req);
    if (!Array.isArray(body.products) || body.products.length > 500) return sendJson(res, 400, { error: 'Неверный список товаров' });
    const preparedProducts = [];
    for (const raw of body.products) {
      const id = Number(raw.id);
      if (!Number.isSafeInteger(id) || id < 1) continue;
      const product = cleanProduct(raw, id, resolveProductSellerId(raw.sellerId));
      for (const imageBuffer of inlineProductImageBuffers(product)) await scanBufferIfConfigured(imageBuffer);
      preparedProducts.push({ id, product });
    }
    const tx = db.prepare('INSERT INTO products(id,data,updated_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at');
    const now = Date.now();
    const changedIds = [];
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const item of preparedProducts) {
        const { id, product } = item;
        tx.run(id, JSON.stringify(product), now);
        changedIds.push(id);
      }
      recordAdminAudit(user.id, 'products_imported', 'product_batch', '', {}, { count: changedIds.length, productIds: changedIds.slice(0, 500) });
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return sendJson(res, 200, { products: listProducts(true) });
  }
  const productMatch = pathname.match(/^\/api\/products\/(\d+)$/);
  if (productMatch && method === 'PUT') {
    requireAuth(user);
    checkRateLimit(req, 'products-update', 30, 60_000);
    const id = Number(productMatch[1]);
    const previousProduct = getProduct(id);
    if (!previousProduct) return sendJson(res, 404, { error: 'Объявление не найдено' });
    const isOwner = user.role === 'admin' && Number(user.id) === OWNER_USER_ID;
    const previousSellerId = resolveProductSellerId(previousProduct.sellerId);
    if (!isOwner && previousSellerId !== Number(user.id)) return sendJson(res, 403, { error: 'Можно изменять только собственные объявления' });
    const body = await readBody(req, 12 * 1024 * 1024);
    if (!body.product || typeof body.product !== 'object') return sendJson(res, 400, { error: 'Некорректное объявление' });
    if (!isOwner && (body.product.category === 'crypto' || body.product.special)) return sendJson(res, 403, { error: 'Недопустимый тип пользовательского объявления' });
    const uploadedAiFile = parseAiProductFile(body.aiFile);
    if (uploadedAiFile) await scanBufferIfConfigured(uploadedAiFile.data);
    if (uploadedAiFile && body.product.category !== 'ai') return sendJson(res, 400, { error: 'Текстовый файл можно прикрепить только к ИИ-продукту' });
    const oldAiFileInfo = aiProductFileInfo(id);
    const product = cleanProduct(body.product, id, previousSellerId, uploadedAiFile ? { fileName: uploadedAiFile.fileName, fileSize: uploadedAiFile.fileSize } : oldAiFileInfo);
    for (const imageBuffer of inlineProductImageBuffers(product)) await scanBufferIfConfigured(imageBuffer);
    db.exec('BEGIN IMMEDIATE');
    try {
      saveProduct(product);
      if (uploadedAiFile) saveAiProductFile(id, uploadedAiFile);
      if (product.category !== 'ai') db.prepare('DELETE FROM ai_product_files WHERE product_id=?').run(id);
      if (isOwner) recordAdminAudit(user.id, 'product_updated', 'product', id, previousProduct, product);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    const priceChanged = Number(previousProduct.price || 0) !== Number(product.price || 0)
      || Number(previousProduct.priceTon || 0) !== Number(product.priceTon || 0);
    if (product.active && previousProduct.active && priceChanged) notifyProductFollowers(previousSellerId, 'price_changed', product);
    else if (product.active && !previousProduct.active) notifyProductFollowers(previousSellerId, 'product_new', product);
    return sendJson(res, 200, { product: presentProduct(product) });
  }
  if (productMatch && method === 'DELETE') {
    requireAuth(user);
    checkRateLimit(req, 'products-delete', 20, 60_000);
    const id = Number(productMatch[1]);
    const previousProduct = getProduct(id);
    if (!previousProduct) return sendJson(res, 404, { error: 'Объявление не найдено' });
    const isOwner = user.role === 'admin' && Number(user.id) === OWNER_USER_ID;
    if (!isOwner && resolveProductSellerId(previousProduct.sellerId) !== Number(user.id)) return sendJson(res, 403, { error: 'Можно удалять только собственные объявления' });
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM products WHERE id=?').run(id);
      if (isOwner) recordAdminAudit(user.id, 'product_deleted', 'product', id, previousProduct, {});
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/settings' && method === 'GET') return sendJson(res, 200, { tonAddress: getTonAddress(), contactLinks: getContactLinks(), depositWallets: user?.role === 'admin' ? getDepositWallets() : getDepositWallets().filter(wallet => wallet.enabled) });
  if (pathname === '/api/settings' && method === 'PUT') {
    requireAdmin(user);
    const body = await readBody(req, 32_000);
    const tonAddress = String(body.tonAddress || getTonAddress()).trim();
    if (!validateWallet(tonAddress, 'TON')) return sendJson(res, 400, { error: 'Некорректный TON-адрес' });
    const saveSetting = db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
    const previousSettings = { tonAddress: getTonAddress(), contactLinks: getContactLinks() };
    let contactLinks = previousSettings.contactLinks;
    if (Object.hasOwn(body, 'contactLinks')) {
      try { contactLinks = cleanContactLinks(body.contactLinks); }
      catch (error) { return sendJson(res, error.status || 400, { error: error.message }); }
    }
    let depositWallets = getDepositWallets();
    if (Object.hasOwn(body, 'depositWallets')) {
      try { depositWallets = cleanDepositWallets(body.depositWallets); }
      catch (error) { return sendJson(res, error.status || 400, { error: error.message }); }
    }
    const updatedSettings = { tonAddress, contactLinks, depositWallets };
    const previousAuditSettings = { ...previousSettings, depositWallets: getDepositWallets() };
    db.exec('BEGIN IMMEDIATE');
    try {
      saveSetting.run('tonAddress', tonAddress);
      if (Object.hasOwn(body, 'contactLinks')) saveSetting.run('contactLinks', JSON.stringify(contactLinks));
      if (Object.hasOwn(body, 'depositWallets')) saveSetting.run('depositWallets', JSON.stringify(depositWallets));
      recordAdminAudit(user.id, 'settings_updated', 'site_settings', 'global', previousAuditSettings, updatedSettings);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return sendJson(res, 200, updatedSettings);
  }


  // BERSERK_ESCROW_CHATS_V1
  if(pathname==='/api/e2ee/identity'&&method==='PUT'){
    requireAuth(user);
    checkRateLimit(req,'e2ee-identity',10,60*60_000);
    const body=await readBody(req,12000);
    let normalized;
    try{normalized=normalizeChatE2EEPublicBundle(body.bundle);}catch(error){return sendJson(res,error.status||400,{error:error.message||'Некорректный E2EE-ключ.'});}
    const existing=db.prepare('SELECT fingerprint FROM chat_e2ee_identities WHERE user_id=?').get(user.id);
    if(existing&&existing.fingerprint!==normalized.fingerprint){
      return sendJson(res,409,{error:'Для аккаунта уже зарегистрирован другой E2EE-ключ. Восстановите исходный ключ из файла восстановления; автоматическая замена отключена, чтобы не потерять историю.'});
    }
    const now=Date.now();
    db.prepare(`INSERT INTO chat_e2ee_identities(user_id,bundle_json,fingerprint,created_at,updated_at)
      VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET updated_at=excluded.updated_at`)
      .run(user.id,JSON.stringify(normalized.bundle),normalized.fingerprint,now,now);
    return sendJson(res,200,{ok:true,fingerprint:normalized.fingerprint});
  }
  const directChatCreateMatch=pathname.match(/^\/api\/chats\/direct\/(\d+)$/);
  if(directChatCreateMatch&&method==='POST'){
    requireAuth(user);checkRateLimit(req,'direct-chat-create',30,60*60_000);
    const recipientId=Number(directChatCreateMatch[1]);
    if(!Number.isSafeInteger(recipientId)||recipientId<1)return sendJson(res,400,{error:'Некорректный пользователь.'});
    if(recipientId===Number(user.id))return sendJson(res,400,{error:'Нельзя начать переписку с самим собой.'});
    const recipient=db.prepare('SELECT id,display_name FROM users WHERE id=?').get(recipientId);
    if(!recipient)return sendJson(res,404,{error:'Пользователь не найден.'});
    const first=Math.min(Number(user.id),recipientId),second=Math.max(Number(user.id),recipientId);
    let chat=db.prepare("SELECT id,request_status,requester_user_id FROM chats WHERE chat_type='direct' AND participant_a_id=? AND participant_b_id=?").get(first,second);
    if(!chat){
      const id=chatId(),now=Date.now();
      db.prepare("INSERT OR IGNORE INTO chats(id,kind,owner_user_id,storage_bytes,created_at,updated_at,chat_type,participant_a_id,participant_b_id,requester_user_id,request_status) VALUES(?,'support',?,0,?,?,'direct',?,?,?,'pending')")
        .run(id,user.id,now,now,first,second,user.id);
      chat=db.prepare("SELECT id,request_status,requester_user_id FROM chats WHERE chat_type='direct' AND participant_a_id=? AND participant_b_id=?").get(first,second);
    }
    const messageCount=Number(db.prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE chat_id=?').get(chat.id).count);
    const requestStatus=String(chat.request_status||'pending');
    if(requestStatus==='declined'&&Number(chat.requester_user_id)===Number(user.id))return sendJson(res,403,{error:'Пользователь отклонил запрос на переписку.'});
    return sendJson(res,200,{ok:true,chatId:chat.id,requestStatus,requesterId:Number(chat.requester_user_id),hasMessages:messageCount>0});
  }
  if(pathname==='/api/chats'&&method==='GET'){
    requireAuth(user);checkRateLimit(req,'chats-list',60,60000);if(user.role!=='admin')ensureSupportChat(user.id);
    const selectSql=`SELECT c.*,o.data AS order_data,o.user_id AS buyer_id,
      COALESCE(NULLIF(u.display_name,''),'Пользователь #'||u.id) AS support_name,
      COALESCE(NULLIF(buyer.display_name,''),'Покупатель #'||o.user_id) AS buyer_name,
      COALESCE(NULLIF(seller.display_name,''),'Продавец') AS seller_name,
      buyer_avatar.updated_at AS buyer_avatar_updated_at,seller_avatar.updated_at AS seller_avatar_updated_at,
      participant_a.display_name AS participant_a_name,participant_b.display_name AS participant_b_name,
      participant_a_avatar.updated_at AS participant_a_avatar_updated_at,participant_b_avatar.updated_at AS participant_b_avatar_updated_at,
      (SELECT CASE WHEN m.encrypted=1 THEN '🔒 Зашифрованное сообщение' ELSE m.body END FROM chat_messages m WHERE m.chat_id=c.id ORDER BY m.id DESC LIMIT 1) AS last_message,
      (SELECT m.created_at FROM chat_messages m WHERE m.chat_id=c.id ORDER BY m.id DESC LIMIT 1) AS last_message_at
      FROM chats c LEFT JOIN orders o ON o.id=c.order_id
      LEFT JOIN users u ON u.id=c.owner_user_id LEFT JOIN users buyer ON buyer.id=o.user_id
      LEFT JOIN users seller ON seller.id=json_extract(o.data,'$.sellerId')
      LEFT JOIN user_avatars buyer_avatar ON buyer_avatar.user_id=buyer.id
      LEFT JOIN user_avatars seller_avatar ON seller_avatar.user_id=seller.id
      LEFT JOIN users participant_a ON participant_a.id=c.participant_a_id
      LEFT JOIN users participant_b ON participant_b.id=c.participant_b_id
      LEFT JOIN user_avatars participant_a_avatar ON participant_a_avatar.user_id=participant_a.id
      LEFT JOIN user_avatars participant_b_avatar ON participant_b_avatar.user_id=participant_b.id`;
    let rows;
    if(user.role==='admin'&&Number(user.id)===OWNER_USER_ID){
      rows=db.prepare(selectSql+" WHERE (c.chat_type='direct' AND (c.requester_user_id=? OR EXISTS (SELECT 1 FROM chat_messages request_message WHERE request_message.chat_id=c.id))) OR c.chat_type='order' OR EXISTS (SELECT 1 FROM chat_messages support_message WHERE support_message.chat_id=c.id AND support_message.sender_user_id=c.owner_user_id) ORDER BY COALESCE(last_message_at,c.updated_at) DESC,c.id DESC").all(user.id);
      rows=rows.filter(row=>row.chat_type!=='direct'||Number(row.participant_a_id)===Number(user.id)||Number(row.participant_b_id)===Number(user.id));
    }else{
      rows=db.prepare(selectSql+" WHERE (c.chat_type='support' AND c.owner_user_id=?) OR (c.chat_type='order' AND (o.user_id=? OR json_extract(o.data,'$.sellerId')=?)) OR (c.chat_type='direct' AND (c.participant_a_id=? OR c.participant_b_id=?) AND (c.requester_user_id=? OR EXISTS (SELECT 1 FROM chat_messages request_message WHERE request_message.chat_id=c.id))) ORDER BY COALESCE(last_message_at,c.updated_at) DESC,c.id DESC")
        .all(user.id,user.id,user.id,user.id,user.id,user.id);
    }
    const chats=rows.map(row=>{
      const order=row.order_data?JSON.parse(row.order_data):null;
      const readAt=Number(db.prepare('SELECT last_read_at FROM chat_reads WHERE chat_id=? AND user_id=?').get(row.id,user.id)?.last_read_at||0);
      const unreadMessages=Number(db.prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE chat_id=? AND sender_user_id<>? AND created_at>?').get(row.id,user.id,readAt).count);
      const unreadCount=unreadMessages>0?1:0;
      const direct=row.chat_type==='direct';
      const peerIsA=Number(row.participant_a_id)===Number(user.id);
      const peerUserId=direct?(peerIsA?Number(row.participant_b_id):Number(row.participant_a_id))
        :row.chat_type==='support'?(user.role==='admin'?Number(row.owner_user_id):OWNER_USER_ID)
        :(Number(row.buyer_id)===Number(user.id)?Number(order?.sellerId||0):Number(row.buyer_id||0));
      const peerName=direct?String((peerIsA?row.participant_b_name:row.participant_a_name)||'Пользователь')
        :row.chat_type==='support'?(user.role==='admin'?row.support_name:'Поддержка')
        :(Number(row.buyer_id)===Number(user.id)?row.seller_name:row.buyer_name);
      const peerAvatarUpdatedAt=direct?(peerIsA?row.participant_b_avatar_updated_at:row.participant_a_avatar_updated_at)
        :row.chat_type==='support'?(user.role==='admin'?db.prepare('SELECT updated_at FROM user_avatars WHERE user_id=?').get(row.owner_user_id)?.updated_at:null)
        :(Number(row.buyer_id)===Number(user.id)?row.seller_avatar_updated_at:row.buyer_avatar_updated_at);
      const title=direct?String(peerName||'Пользователь')
        :row.chat_type==='support'?(user.role==='admin'?'Обращение · '+String(peerName||'пользователь'):'Поддержка')
        :(String(row.custom_title||'').trim()||(order?.productTitle||'Заказ эскроу')+' · '+String(order?.id||'').replace(/^ORD-/,'#'));
      return {id:row.id,kind:row.kind,chatType:row.chat_type,orderId:row.order_id||'',title,unreadCount,lastMessage:String(row.last_message||'').slice(0,180),updatedAt:Number(row.last_message_at||row.updated_at),
        storageBytes:Number(row.storage_bytes||0),escrowStatus:order?.escrowStatus||'',orderStatus:order?.status||'',buyerConfirmed:Boolean(order?.buyerConfirmed),sellerConfirmed:Boolean(order?.sellerConfirmed),
        requestStatus:row.request_status||'accepted',requesterId:Number(row.requester_user_id||0),isRequestRecipient:direct&&Number(row.requester_user_id)!==Number(user.id),
        canAcceptRequest:direct&&row.request_status==='pending'&&Number(row.requester_user_id)!==Number(user.id),
        e2eeStatus:String(row.e2ee_status||'off'),e2eeRequestedBy:Number(row.e2ee_requested_by||0),
        e2eeIsParticipant:getChatE2EEParticipantIds({row,order}).includes(Number(user.id)),
        canWrite:direct?(row.request_status==='accepted'||(row.request_status==='pending'&&Number(row.requester_user_id)===Number(user.id)&&unreadMessages>=0&&Number(db.prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE chat_id=?').get(row.id).count)===0))
          :row.chat_type==='support'||(order?.escrowStatus==='funded'&&order?.status==='paid'),
        locked:row.chat_type==='order'&&order?.escrowStatus!=='funded'&&order?.escrowStatus!=='released',
        peerName,peerUserId:peerUserId||null,
        peerAvatarUrl:row.chat_type==='support'&&Number(peerUserId)===OWNER_USER_ID?'/assets/support-avatar.svg':peerAvatarUpdatedAt&&peerUserId?'/api/profiles/'+peerUserId+'/avatar?v='+Number(peerAvatarUpdatedAt):'',
        tonAmount:order?.tonAmount||null,memo:order?.memo||'',walletAddress:order?.wallet||'',isBuyer:Boolean(order&&Number(row.buyer_id)===Number(user.id))};
    });
    const unreadTotal=chats.reduce((sum,c)=>sum+c.unreadCount,0),pendingWithdrawals=user.role==='admin'?Number(db.prepare("SELECT COUNT(*) AS count FROM withdrawal_requests WHERE status='pending'").get().count):0;
    return sendJson(res,200,{chats,unreadTotal,pendingWithdrawals});
  }
  const chatE2EEActionMatch=pathname.match(/^\/api\/chats\/(CHT-[A-F0-9]{24})\/e2ee$/i);
  if(chatE2EEActionMatch&&method==='POST'){
    requireAuth(user);
    checkRateLimit(req,'chat-e2ee-'+chatE2EEActionMatch[1],20,60000);
    const access=getChatAccess(chatE2EEActionMatch[1],user);
    if(!access)return sendJson(res,404,{error:'Чат не найден.'});
    if(!access.canRead||!access.canWrite)return sendJson(res,423,{error:'Настройки E2EE можно менять только в доступном для переписки чате.'});
    const participantIds=getChatE2EEParticipantIds(access);
    if(participantIds.length!==2||!participantIds.includes(Number(user.id)))return sendJson(res,403,{error:'E2EE доступно только двум участникам этого диалога.'});
    if(access.isDirect&&access.row.request_status!=='accepted')return sendJson(res,423,{error:'Сначала собеседник должен принять запрос на личную переписку.'});
    const body=await readBody(req,2000),action=String(body.action||'');
    const status=String(access.row.e2ee_status||'off'),requestedBy=Number(access.row.e2ee_requested_by||0),now=Date.now();
    const publicParticipants=getChatE2EEPublicParticipants(access);
    const allKeysReady=publicParticipants.length===2&&publicParticipants.every(p=>p.hasKey&&p.bundle);
    if(['request-enable','accept-enable'].includes(action)&&!allKeysReady){
      const missing=publicParticipants.filter(p=>!p.hasKey).map(p=>p.displayName);
      return sendJson(res,409,{error:'Для включения E2EE оба участника должны подготовить ключи восстановления.',missingParticipants:missing});
    }
    let nextStatus='',nextRequestedBy=null;
    if(action==='request-enable'){
      if(status!=='off')return sendJson(res,409,{error:'E2EE уже включено или запрос уже ожидает решения.'});
      nextStatus='pending_on';nextRequestedBy=Number(user.id);
    }else if(action==='accept-enable'){
      if(status!=='pending_on'||requestedBy===Number(user.id))return sendJson(res,409,{error:'Нет запроса на включение E2EE от собеседника.'});
      nextStatus='on';nextRequestedBy=null;
    }else if(action==='cancel-enable'){
      if(status!=='pending_on'||requestedBy!==Number(user.id))return sendJson(res,403,{error:'Отменить этот запрос может только его автор.'});
      nextStatus='off';nextRequestedBy=null;
    }else if(action==='request-disable'){
      if(status!=='on')return sendJson(res,409,{error:'E2EE сейчас не включено.'});
      nextStatus='pending_off';nextRequestedBy=Number(user.id);
    }else if(action==='accept-disable'){
      if(status!=='pending_off'||requestedBy===Number(user.id))return sendJson(res,409,{error:'Нет запроса на отключение E2EE от собеседника.'});
      nextStatus='off';nextRequestedBy=null;
    }else if(action==='cancel-disable'){
      if(status!=='pending_off'||requestedBy!==Number(user.id))return sendJson(res,403,{error:'Отменить этот запрос может только его автор.'});
      nextStatus='on';nextRequestedBy=null;
    }else return sendJson(res,400,{error:'Неизвестное действие E2EE.'});
    const changed=db.prepare(`UPDATE chats SET e2ee_status=?,e2ee_requested_by=?,e2ee_requested_at=?,updated_at=?
      WHERE id=? AND e2ee_status=? AND COALESCE(e2ee_requested_by,0)=?`)
      .run(nextStatus,nextRequestedBy,nextRequestedBy?now:null,now,access.row.id,status,requestedBy);
    if(!changed.changes)return sendJson(res,409,{error:'Состояние E2EE уже изменилось. Обновите чат.'});
    return sendJson(res,200,{ok:true,e2eeStatus:nextStatus,e2eeRequestedBy:nextRequestedBy});
  }
  const chatMessagesMatch=pathname.match(/^\/api\/chats\/(CHT-[A-F0-9]{24})\/messages$/i);
  const directChatActionMatch=pathname.match(/^\/api\/chats\/(CHT-[A-F0-9]{24})\/(accept|decline)$/i);
  if(directChatActionMatch&&method==='POST'){
    requireAuth(user);const access=getChatAccess(directChatActionMatch[1],user);
    if(!access||!access.isDirect)return sendJson(res,404,{error:'Запрос на переписку не найден.'});
    if(access.row.request_status!=='pending')return sendJson(res,409,{error:'Запрос уже обработан.'});
    if(Number(access.row.requester_user_id)===Number(user.id))return sendJson(res,403,{error:'Запрос может принять только получатель.'});
    const firstMessageCount=Number(db.prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE chat_id=?').get(access.row.id).count);
    if(!firstMessageCount)return sendJson(res,409,{error:'Сначала дождитесь первого сообщения.'});
    const accepted=directChatActionMatch[2].toLowerCase()==='accept';
    db.prepare('UPDATE chats SET request_status=?,updated_at=? WHERE id=? AND request_status=\'pending\'')
      .run(accepted?'accepted':'declined',Date.now(),access.row.id);
    return sendJson(res,200,{ok:true,requestStatus:accepted?'accepted':'declined'});
  }
  if(chatMessagesMatch&&method==='GET'){
    requireAuth(user);const access=getChatAccess(chatMessagesMatch[1],user);if(!access)return sendJson(res,404,{error:'Чат не найден'});
    if(!access.canRead)return sendJson(res,200,{messages:[],locked:true,reason:'Сначала дождитесь подтверждения оплаты эскроу.',order:access.order?{id:access.order.id,type:access.order.type,productTitle:access.order.productTitle,status:access.order.status,escrowStatus:access.order.escrowStatus,rubAmount:access.order.rubAmount,commissionRateBps:access.order.commissionRateBps,commissionAmount:access.order.commissionAmount,sellerNetAmount:access.order.sellerNetAmount,tonAmount:access.order.tonAmount,memo:access.order.memo,walletAddress:access.order.wallet,isBuyer:access.isBuyer,isSeller:access.isSeller,buyerConfirmed:Boolean(access.order.buyerConfirmed),sellerConfirmed:Boolean(access.order.sellerConfirmed)}:null});
    const rows=db.prepare("SELECT m.id,m.body,m.encrypted,m.sender_user_id AS senderUserId,m.created_at AS createdAt,m.edited_at AS editedAt,u.display_name,(SELECT updated_at FROM user_avatars ua WHERE ua.user_id=u.id) AS avatarUpdatedAt FROM chat_messages m JOIN users u ON u.id=m.sender_user_id WHERE m.chat_id=? ORDER BY m.id DESC LIMIT 100").all(access.row.id).reverse();
    const messages=rows.map(m=>{
      const supportUser=access.row.chat_type==='support'&&Number(m.senderUserId)!==OWNER_USER_ID;
      const profile=String(m.display_name||'').normalize('NFC').trim()||'Пользователь #'+m.senderUserId;
      const senderName=access.row.chat_type==='support'&&Number(m.senderUserId)===OWNER_USER_ID?'Поддержка':profile;
      const senderAvatarUrl=access.row.chat_type==='support'&&Number(m.senderUserId)===OWNER_USER_ID
        ?'/assets/support-avatar.svg':m.avatarUpdatedAt?'/api/profiles/'+Number(m.senderUserId)+'/avatar?v='+Number(m.avatarUpdatedAt):'';
      const attachments=db.prepare('SELECT id,file_name AS name,mime_type AS type,size_bytes AS sizeBytes FROM chat_attachments WHERE message_id=? ORDER BY created_at,id').all(m.id).map(f=>({...f,url:'/api/chat-attachments/'+f.id}));
      const isMine=Number(m.senderUserId)===Number(user.id);
      return {id:m.id,body:m.body,encrypted:Boolean(m.encrypted),senderUserId:m.senderUserId,senderProfileId:Number(m.senderUserId),senderName,senderAvatarUrl,isMine,canEdit:isMine&&access.canWrite&&!Boolean(m.encrypted),canDelete:(isMine||access.isOwner)&&access.canWrite,canForward:access.canWrite&&!Boolean(m.encrypted),createdAt:m.createdAt,editedAt:m.editedAt||null,attachments};
    });
    db.prepare("INSERT INTO chat_reads(chat_id,user_id,last_read_at) VALUES(?,?,?) ON CONFLICT(chat_id,user_id) DO UPDATE SET last_read_at=excluded.last_read_at").run(access.row.id,user.id,Date.now());
    const direct=access.isDirect;
    const peerUserId=direct
      ?(Number(access.row.participant_a_id)===Number(user.id)?Number(access.row.participant_b_id):Number(access.row.participant_a_id))
      :access.row.chat_type==='support'
        ?(Number(user.id)===OWNER_USER_ID?Number(access.row.owner_user_id):OWNER_USER_ID)
        :(access.isBuyer?Number(access.order?.sellerId||0):Number(access.row.buyer_id||0));
    const peer=peerUserId?db.prepare("SELECT u.display_name,(SELECT updated_at FROM user_avatars a WHERE a.user_id=u.id) AS avatarUpdatedAt FROM users u WHERE u.id=?").get(peerUserId):null;
    const isSupportAccount=access.row.chat_type==='support'&&peerUserId===OWNER_USER_ID;
    const peerName=isSupportAccount?'Поддержка':String(peer?.display_name||'').trim()||'Пользователь #'+peerUserId;
    const peerAvatarUrl=isSupportAccount?'/assets/support-avatar.svg':peer?.avatarUpdatedAt?'/api/profiles/'+peerUserId+'/avatar?v='+Number(peer.avatarUpdatedAt):'';
    const participantIds=getChatE2EEParticipantIds(access);
    const isE2EEParticipant=participantIds.includes(Number(user.id));
    const e2eeParticipants=isE2EEParticipant?getChatE2EEPublicParticipants(access):[];
    const chatInfoBase=direct
      ?{chatType:'direct',requestStatus:access.row.request_status,requesterId:Number(access.row.requester_user_id),isRequestRecipient:Number(access.row.requester_user_id)!==Number(user.id),peerUserId,peerName,peerAvatarUrl}
      :{chatType:access.row.chat_type||access.row.kind,requestStatus:'accepted',peerUserId,peerName,peerAvatarUrl};
    const chatInfo={...chatInfoBase,e2eeStatus:String(access.row.e2ee_status||'off'),e2eeRequestedBy:Number(access.row.e2ee_requested_by||0),e2eeIsParticipant:isE2EEParticipant,e2eeParticipants};
    return sendJson(res,200,{messages,locked:false,chat:chatInfo,storageBytes:Number(access.row.storage_bytes),storageLimit:10*1024*1024,order:access.order?{id:access.order.id,status:access.order.status,escrowStatus:access.order.escrowStatus,buyerConfirmed:Boolean(access.order.buyerConfirmed),sellerConfirmed:Boolean(access.order.sellerConfirmed),isBuyer:access.isBuyer,isSeller:access.isSeller,rubAmount:access.order.rubAmount}:null});
  }
  if(chatMessagesMatch&&method==='POST'){
    requireAuth(user);checkRateLimit(req,'chat-send-'+chatMessagesMatch[1],40,60000);const access=getChatAccess(chatMessagesMatch[1],user);
    if(!access)return sendJson(res,404,{error:'Чат не найден'});if(!access.canWrite)return sendJson(res,423,{error:'Переписка откроется после подтверждения запроса получателем.'});
    if(access.isDirect&&access.row.request_status==='pending'){
      const existingCount=Number(db.prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE chat_id=?').get(access.row.id).count);
      if(Number(access.row.requester_user_id)!==Number(user.id)||existingCount>0)return sendJson(res,423,{error:'Первое сообщение уже отправлено. Дождитесь, пока собеседник примет запрос.'});
    }
    if(access.row.kind==='order'&&access.order?.escrowStatus!=='funded')return sendJson(res,423,{error:'Эскроу уже завершён или пока не оплачен.'});
    const body=await readBody(req,14*1024*1024),rawFiles=Array.isArray(body.attachments)?body.attachments:[];
    const e2eeActive=isChatE2EEActive(access.row);
    let messageText='',encryptedMessage=0,files=[];
    if(e2eeActive){
      const packet=body.encryptedPayload,participantIds=getChatE2EEParticipantIds(access);
      if(!participantIds.includes(Number(user.id)))return sendJson(res,403,{error:'Отправлять E2EE-сообщения могут только два участника этого диалога.'});
      if(body.text||rawFiles.length||!packet)return sendJson(res,400,{error:'Этот чат работает в режиме E2EE. Отправьте зашифрованное текстовое сообщение; открытый текст и обычные вложения запрещены.'});
      let safePacket;
      try{safePacket=verifyChatE2EEMessagePacket(packet,user.id,participantIds);}
      catch(error){return sendJson(res,error.status||400,{error:error.message||'Не удалось проверить зашифрованное сообщение.'});}
      messageText=JSON.stringify(safePacket);encryptedMessage=1;
      if(Buffer.byteLength(messageText,'utf8')>9*1024*1024)return sendJson(res,413,{error:'Зашифрованное сообщение превышает лимит 9 МБ.'});
    }else{
      if(body.encryptedPayload)return sendJson(res,409,{error:'E2EE в этом чате ещё не включено. Обновите состояние чата.'});
      const plainText=String(body.text||'').replace(/\u0000/g,'').trim().slice(0,10000);
      if(!plainText&&!rawFiles.length)return sendJson(res,400,{error:'Напишите сообщение или прикрепите файл.'});
      if(rawFiles.length>8)return sendJson(res,400,{error:'За одно сообщение можно отправить не более 8 файлов.'});
      messageText=plainText;
      files=rawFiles.map(validateChatAttachment);
      for (const file of files) await scanBufferIfConfigured(file.buffer);
    }
    const textBytes=Buffer.byteLength(messageText,'utf8'),incomingBytes=textBytes+files.reduce((sum,f)=>sum+f.buffer.length,0);
    if(incomingBytes>9*1024*1024)return sendJson(res,413,{error:'Одно сообщение не должно превышать 9 МБ.'});
    db.exec('BEGIN IMMEDIATE');
    try{
      if(access.isDirect&&access.row.request_status==='pending'){
        const currentMessages=Number(db.prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE chat_id=?').get(access.row.id).count);
        if(Number(access.row.requester_user_id)!==Number(user.id)||currentMessages>0){
          db.exec('ROLLBACK');
          return sendJson(res,423,{error:'Первое сообщение уже отправлено. Дождитесь, пока собеседник примет запрос.'});
        }
      }
      const current=db.prepare('SELECT storage_bytes,e2ee_status FROM chats WHERE id=?').get(access.row.id);if(!current)throw Object.assign(new Error('Чат не найден'),{status:404});
      const currentE2EEActive=isChatE2EEActive(current);
      if(currentE2EEActive!==Boolean(encryptedMessage)){
        db.exec('ROLLBACK');
        return sendJson(res,409,{error:currentE2EEActive
          ?'В этом чате уже включено E2EE. Обновите переписку и отправьте сообщение повторно в зашифрованном режиме.'
          :'Режим E2EE только что отключён. Обновите переписку и отправьте сообщение повторно.'});
      }
      if(Number(current.storage_bytes)+incomingBytes>10*1024*1024){db.exec('ROLLBACK');return sendJson(res,413,{error:'Лимит хранения этого чата — 10 МБ. История не будет удаляться автоматически.'});}
      const now=Date.now(),inserted=db.prepare('INSERT INTO chat_messages(chat_id,sender_user_id,body,created_at,encrypted) VALUES(?,?,?,?,?)').run(access.row.id,user.id,messageText,now,encryptedMessage);
      const messageId=Number(inserted.lastInsertRowid),addFile=db.prepare('INSERT INTO chat_attachments(id,chat_id,message_id,file_name,mime_type,data,size_bytes,created_at) VALUES(?,?,?,?,?,?,?,?)');
      for(const f of files)addFile.run('ATT-'+crypto.randomBytes(12).toString('hex').toUpperCase(),access.row.id,messageId,f.name,f.mime,f.buffer,f.buffer.length,now);
      db.prepare('UPDATE chats SET storage_bytes=storage_bytes+?,updated_at=? WHERE id=?').run(incomingBytes,now,access.row.id);db.exec('COMMIT');
      return sendJson(res,201,{ok:true,messageId,storageBytes:Number(current.storage_bytes)+incomingBytes});
    }catch(error){try{db.exec('ROLLBACK')}catch{};throw error;}
  }
  // Chat titles and message actions. Every operation re-checks membership server-side.
  const chatTitleMatch=pathname.match(/^\/api\/chats\/(CHT-[A-F0-9]{24})\/title$/i);
  if(chatTitleMatch&&method==='PATCH'){
    requireAuth(user);const access=getChatAccess(chatTitleMatch[1],user);if(!access)return sendJson(res,404,{error:'Чат не найден'});
    if(access.row.kind==='support')return sendJson(res,403,{error:'Название чата поддержки менять нельзя.'});
    const body=await readBody(req,4000),title=String(body.title||'').replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,60);
    if(!title)return sendJson(res,400,{error:'Введите название чата.'});
    db.prepare('UPDATE chats SET custom_title=?,updated_at=? WHERE id=?').run(title,Date.now(),access.row.id);
    return sendJson(res,200,{ok:true,title});
  }
  const chatMessageActionMatch=pathname.match(/^\/api\/chats\/(CHT-[A-F0-9]{24})\/messages\/(\d+)(?:\/(forward))?$/i);
  if(chatMessageActionMatch){
    requireAuth(user);const access=getChatAccess(chatMessageActionMatch[1],user);if(!access)return sendJson(res,404,{error:'Чат не найден'});
    if(!access.canRead)return sendJson(res,423,{error:'Чат пока закрыт.'});
    const messageId=Number(chatMessageActionMatch[2]),forwardAction=chatMessageActionMatch[3]||'';
    const message=db.prepare('SELECT id,chat_id,sender_user_id,body,encrypted,created_at FROM chat_messages WHERE id=? AND chat_id=?').get(messageId,access.row.id);
    if(!message)return sendJson(res,404,{error:'Сообщение не найдено'});
    if(method==='PATCH'&&!forwardAction){
      if(Number(message.sender_user_id)!==Number(user.id))return sendJson(res,403,{error:'Изменять можно только свои сообщения.'});
      if(!access.canWrite)return sendJson(res,423,{error:'Чат доступен только для чтения.'});
      if(isChatE2EEActive(access.row)||Boolean(message.encrypted))return sendJson(res,423,{error:'Редактирование зашифрованных сообщений пока отключено. Отправьте новое сообщение.'});
      const body=await readBody(req,16000),text=String(body.text||'').replace(/\u0000/g,'').trim().slice(0,10000);
      const hasFiles=Number(db.prepare('SELECT COUNT(*) AS count FROM chat_attachments WHERE message_id=?').get(messageId).count)>0;
      if(!text&&!hasFiles)return sendJson(res,400,{error:'Сообщение не может быть пустым.'});
      const oldBytes=Buffer.byteLength(String(message.body||''),'utf8'),newBytes=Buffer.byteLength(text,'utf8'),delta=newBytes-oldBytes,now=Date.now();
      db.exec('BEGIN IMMEDIATE');try{
        const current=db.prepare('SELECT storage_bytes FROM chats WHERE id=?').get(access.row.id);
        if(!current||Number(current.storage_bytes)+delta>10*1024*1024){db.exec('ROLLBACK');return sendJson(res,413,{error:'Лимит хранения этого чата — 10 МБ.'});}
        db.prepare('UPDATE chat_messages SET body=?,edited_at=? WHERE id=?').run(text,now,messageId);
        db.prepare('UPDATE chats SET storage_bytes=MAX(0,storage_bytes+?),updated_at=? WHERE id=?').run(delta,now,access.row.id);db.exec('COMMIT');
      }catch(error){try{db.exec('ROLLBACK')}catch{};throw error;}
      return sendJson(res,200,{ok:true,editedAt:now});
    }
    if(method==='DELETE'&&!forwardAction){
      if(Number(message.sender_user_id)!==Number(user.id)&&!access.isOwner)return sendJson(res,403,{error:'Удалить можно только своё сообщение.'});
      if(!access.canWrite)return sendJson(res,423,{error:'Чат доступен только для чтения.'});
      const fileBytes=Number(db.prepare('SELECT COALESCE(SUM(size_bytes),0) AS total FROM chat_attachments WHERE message_id=?').get(messageId).total||0),used=Buffer.byteLength(String(message.body||''),'utf8')+fileBytes,now=Date.now();
      db.exec('BEGIN IMMEDIATE');try{db.prepare('DELETE FROM chat_messages WHERE id=? AND chat_id=?').run(messageId,access.row.id);db.prepare('UPDATE chats SET storage_bytes=MAX(0,storage_bytes-?),updated_at=? WHERE id=?').run(used,now,access.row.id);db.exec('COMMIT');}catch(error){try{db.exec('ROLLBACK')}catch{};throw error;}
      return sendJson(res,200,{ok:true});
    }
    if(method==='POST'&&forwardAction==='forward'){
      if(!access.canWrite)return sendJson(res,423,{error:'В этот чат нельзя отправлять сообщения.'});
      const body=await readBody(req,4000),targetId=String(body.targetChatId||'').trim(),target=getChatAccess(targetId,user);
      if(!target||!target.canRead||!target.canWrite)return sendJson(res,404,{error:'Чат для пересылки не найден или недоступен.'});
      if(target.row.id===access.row.id)return sendJson(res,400,{error:'Выберите другой чат.'});
      if(Boolean(message.encrypted)||isChatE2EEActive(access.row)||isChatE2EEActive(target.row))return sendJson(res,423,{error:'Пересылка между обычными и E2EE-чатами запрещена. Скопируйте текст и отправьте его заново в нужном чате.'});
      const sourceFiles=db.prepare('SELECT file_name,mime_type,data,size_bytes FROM chat_attachments WHERE message_id=? ORDER BY created_at,id').all(messageId);
      const bytes=Buffer.byteLength(String(message.body||''),'utf8')+sourceFiles.reduce((sum,file)=>sum+Number(file.size_bytes||0),0);
      db.exec('BEGIN IMMEDIATE');try{
        const targetRow=db.prepare('SELECT storage_bytes FROM chats WHERE id=?').get(target.row.id);
        if(!targetRow||Number(targetRow.storage_bytes)+bytes>10*1024*1024){db.exec('ROLLBACK');return sendJson(res,413,{error:'В выбранном чате недостаточно места для пересылки.'});}
        const now=Date.now(),inserted=db.prepare('INSERT INTO chat_messages(chat_id,sender_user_id,body,created_at) VALUES(?,?,?,?)').run(target.row.id,user.id,message.body,now),newId=Number(inserted.lastInsertRowid);
        const add=db.prepare('INSERT INTO chat_attachments(id,chat_id,message_id,file_name,mime_type,data,size_bytes,created_at) VALUES(?,?,?,?,?,?,?,?)');
        for(const file of sourceFiles)add.run('ATT-'+crypto.randomBytes(12).toString('hex').toUpperCase(),target.row.id,newId,file.file_name,file.mime_type,file.data,file.size_bytes,now);
        db.prepare('UPDATE chats SET storage_bytes=storage_bytes+?,updated_at=? WHERE id=?').run(bytes,now,target.row.id);db.exec('COMMIT');
        return sendJson(res,201,{ok:true,messageId:newId,targetChatId:target.row.id});
      }catch(error){try{db.exec('ROLLBACK')}catch{};throw error;}
    }
    return sendJson(res,405,{error:'Метод не поддерживается.'});
  }
  const chatAttachmentMatch=pathname.match(/^\/api\/chat-attachments\/(ATT-[A-F0-9]{24})$/i);
  if(chatAttachmentMatch&&method==='GET'){
    requireAuth(user);const file=db.prepare("SELECT a.file_name,a.mime_type,a.data,a.chat_id,c.kind FROM chat_attachments a JOIN chats c ON c.id=a.chat_id WHERE a.id=?").get(chatAttachmentMatch[1]);
    if(!file)return sendJson(res,404,{error:'Файл не найден'});const access=getChatAccess(file.chat_id,user);if(!access)return sendJson(res,404,{error:'Файл не найден'});if(!access.canRead)return sendJson(res,423,{error:'Чат пока закрыт.'});
    const inline=/^(image\/|video\/|audio\/)/.test(file.mime_type);
    res.writeHead(200,{'Content-Type':file.mime_type,'Content-Length':file.data.length,'Content-Disposition':(inline?'inline':'attachment')+"; filename*=UTF-8''"+safeChatFilename(file.file_name),'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store, max-age=0'});
    return res.end(file.data);
  }
  // BERSERK_ESCROW_WITHDRAWALS_V1
  if(pathname==='/api/withdrawals'&&method==='GET'){
    requireAuth(user);
    const balances=db.prepare('SELECT asset,amount_atomic AS amountAtomic,updated_at AS updatedAt FROM account_balances WHERE user_id=? ORDER BY asset').all(user.id);
    const withdrawals=db.prepare('SELECT id,asset,amount,wallet_address AS walletAddress,status,tx_hash AS txHash,admin_note AS adminNote,created_at AS createdAt,updated_at AS updatedAt,paid_at AS paidAt FROM withdrawal_requests WHERE user_id=? ORDER BY created_at DESC LIMIT 50').all(user.id);
    const ledger=db.prepare(`SELECT l.id,l.asset,l.amount_atomic AS amountAtomic,l.amount_decimals AS amountDecimals,
      l.entry_type AS entryType,l.reference_id AS referenceId,l.created_at AS createdAt,
      CASE WHEN l.entry_type='escrow_release' THEN json_extract(o.data,'$.rubAmount') END AS grossAmount,
      CASE WHEN l.entry_type='escrow_release' THEN json_extract(o.data,'$.commissionAmount') END AS commissionAmount,
      CASE WHEN l.entry_type='escrow_release' THEN json_extract(o.data,'$.sellerNetAmount') END AS sellerNetAmount
      FROM balance_ledger l LEFT JOIN orders o ON l.entry_type='escrow_release' AND o.id=l.reference_id
      WHERE l.user_id=? ORDER BY l.created_at DESC,l.id DESC LIMIT 100`).all(user.id);
    return sendJson(res,200,{balances,withdrawals,ledger});
  }
  if(pathname==='/api/withdrawals'&&method==='POST'){
    requireAuth(user);checkRateLimit(req,'withdrawals-create',5,60000);const body=await readBody(req,6000),asset=String(body.asset||'').trim().toUpperCase(),walletAddress=String(body.walletAddress||'').trim();
    if(!['RUB','USDT'].includes(asset))return sendJson(res,400,{error:'Выберите RUB или USDT.'});if(!walletAddress||walletAddress.length>256||/[\r\n\u0000]/.test(walletAddress))return sendJson(res,400,{error:'Укажите корректный адрес кошелька.'});
    const rawAmount=String(body.amount??'').trim(),fraction=(rawAmount.split('.')[1]||'');
    if((asset==='RUB'&&fraction.length>2)||(asset==='USDT'&&fraction.length>6))return sendJson(res,400,{error:asset==='RUB'?'Для RUB допускается не более 2 знаков после запятой.':'Для USDT допускается не более 6 знаков после запятой.'});
    let amount;try{amount=decimalToAtomic18(rawAmount)}catch(error){return sendJson(res,error.status||400,{error:error.message})}if(amount<=0n)return sendJson(res,400,{error:'Сумма вывода должна быть больше нуля.'});
    const id='WDR-'+crypto.randomBytes(10).toString('hex').toUpperCase(),now=Date.now();db.exec('BEGIN IMMEDIATE');
    try{
      const current=db.prepare('SELECT amount_atomic FROM account_balances WHERE user_id=? AND asset=?').get(user.id,asset),available=BigInt(current?.amount_atomic||'0');
      if(available<amount){db.exec('ROLLBACK');return sendJson(res,409,{error:'Недостаточно средств на балансе '+asset+'.'});}
      db.prepare("INSERT INTO withdrawal_requests(id,user_id,asset,amount,amount_atomic,wallet_address,status,created_at,updated_at) VALUES(?,?,?,?,?,?,'pending',?,?)").run(id,user.id,asset,atomic18ToDecimal(amount),amount.toString(),walletAddress,now,now);
      createBalanceLedgerEntry(user.id,asset,-amount,'withdrawal_hold',id);db.exec('COMMIT');return sendJson(res,201,{ok:true,withdrawal:{id,asset,amount:atomic18ToDecimal(amount),walletAddress,status:'pending',createdAt:now}});
    }catch(error){try{db.exec('ROLLBACK')}catch{};throw error;}
  }
  if(pathname==='/api/admin/withdrawals'&&method==='GET'){
    requireAdmin(user);
    const rows=db.prepare("SELECT w.id,w.user_id AS userId,w.asset,w.amount,w.wallet_address AS walletAddress,w.status,w.tx_hash AS txHash,w.admin_note AS adminNote,w.receipt_name AS receiptName,w.created_at AS createdAt,w.updated_at AS updatedAt,w.paid_at AS paidAt,u.email,COALESCE(NULLIF(u.display_name,''),'Пользователь #'||u.id) AS displayName FROM withdrawal_requests w JOIN users u ON u.id=w.user_id ORDER BY CASE w.status WHEN 'pending' THEN 0 ELSE 1 END,w.created_at DESC LIMIT 200").all();
    return sendJson(res,200,{withdrawals:rows,pendingCount:rows.filter(r=>r.status==='pending').length});
  }
  const withdrawalActionMatch=pathname.match(/^\/api\/admin\/withdrawals\/(WDR-[A-F0-9]{20})\/(complete|reject)$/i);
  if(withdrawalActionMatch&&method==='POST'){
    requireAdmin(user);
    const id=withdrawalActionMatch[1],action=withdrawalActionMatch[2],body=await readBody(req,12*1024*1024);
    let receipt=null,txHash='';
    if(action==='complete'){
      txHash=String(body.txHash||'').trim();
      if(!txHash||txHash.length>256||/[\r\n\u0000]/.test(txHash))return sendJson(res,400,{error:'Укажите корректный хэш транзакции.'});
      if(body.receipt){
        receipt=validateReviewMedia(body.receipt,0);
        if(receipt.kind!=='image')return sendJson(res,400,{error:'Чек должен быть изображением JPEG, PNG, GIF или WebP.'});
        if(receipt.buffer.length>4*1024*1024)return sendJson(res,413,{error:'Фото чека должно быть не больше 4 МБ.'});
        await scanBufferIfConfigured(receipt.buffer);
      }
    }
    db.exec('BEGIN IMMEDIATE');
    try{
      const withdrawal=db.prepare('SELECT * FROM withdrawal_requests WHERE id=?').get(id);if(!withdrawal){db.exec('ROLLBACK');return sendJson(res,404,{error:'Заявка на вывод не найдена.'})}
      if(withdrawal.status!=='pending'){db.exec('ROLLBACK');return sendJson(res,409,{error:'Эта заявка уже обработана.'})}const now=Date.now();
      if(action==='reject'){
        createBalanceLedgerEntry(Number(withdrawal.user_id),withdrawal.asset,BigInt(withdrawal.amount_atomic),'withdrawal_refund',id);
        db.prepare("UPDATE withdrawal_requests SET status='rejected',updated_at=?,admin_note=? WHERE id=? AND status='pending'").run(now,String(body.note||'').slice(0,500),id);
      }else{
        db.prepare("UPDATE withdrawal_requests SET status='paid',tx_hash=?,receipt_mime=?,receipt_name=?,receipt_data=?,updated_at=?,paid_at=?,admin_note=? WHERE id=? AND status='pending'").run(txHash,receipt?.mime||null,receipt?.name||null,receipt?.buffer||null,now,now,String(body.note||'').slice(0,500),id);
      }
      db.exec('COMMIT');return sendJson(res,200,{ok:true,status:action==='complete'?'paid':'rejected'});
    }catch(error){try{db.exec('ROLLBACK')}catch{};throw error;}
  }
  const withdrawalReceiptMatch=pathname.match(/^\/api\/admin\/withdrawal-receipts\/(WDR-[A-F0-9]{20})$/i);
  if(withdrawalReceiptMatch&&method==='GET'){
    requireAdmin(user);const receipt=db.prepare("SELECT receipt_name,receipt_mime,receipt_data FROM withdrawal_requests WHERE id=? AND status='paid'").get(withdrawalReceiptMatch[1]);
    if(!receipt?.receipt_data)return sendJson(res,404,{error:'Фото чека не найдено.'});
    res.writeHead(200,{'Content-Type':receipt.receipt_mime,'Content-Length':receipt.receipt_data.length,'Content-Disposition':"inline; filename*=UTF-8''"+safeChatFilename(receipt.receipt_name),'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store, max-age=0'});return res.end(receipt.receipt_data);
  }
  if (pathname === '/api/orders' && method === 'GET') {
    const guestHash = guestTokenHash(req);
    let rows;
    if (user?.role === 'admin') {
      rows = db.prepare('SELECT o.id,o.data,o.user_id,u.email AS buyer_email FROM orders o LEFT JOIN users u ON u.id=o.user_id ORDER BY o.created_at DESC').all();
    } else if (user) {
      rows = guestHash
        ? db.prepare("SELECT o.id,o.data,o.user_id,u.email AS buyer_email FROM orders o LEFT JOIN users u ON u.id=o.user_id WHERE o.user_id=? OR json_extract(o.data,'$.sellerId')=? OR o.guest_token_hash=? ORDER BY o.created_at DESC").all(user.id, user.id, guestHash)
        : db.prepare("SELECT o.id,o.data,o.user_id,u.email AS buyer_email FROM orders o LEFT JOIN users u ON u.id=o.user_id WHERE o.user_id=? OR json_extract(o.data,'$.sellerId')=? ORDER BY o.created_at DESC").all(user.id, user.id);
    } else if (guestHash) {
      rows = db.prepare('SELECT o.id,o.data,o.user_id,u.email AS buyer_email FROM orders o LEFT JOIN users u ON u.id=o.user_id WHERE o.guest_token_hash=? ORDER BY o.created_at DESC').all(guestHash);
    } else rows = [];
    const result = rows.map(r => {
      const order = JSON.parse(r.data);
      const isBuyer = Boolean(user && Number(r.user_id) === Number(user.id));
      const sellerId = Number(order.sellerId);
      const currentSellerLabel = Number.isSafeInteger(sellerId) && sellerId > 0
        ? sellerDisplayName(resolveProductSellerId(sellerId))
        : '';
      return {
        ...order,
        ...(currentSellerLabel ? { sellerLabel: currentSellerLabel } : {}),
        buyerUserId: r.user_id == null ? null : Number(r.user_id),
        buyerEmail: user?.role === 'admin' || isBuyer ? (r.buyer_email || '') : ''
      };
    });
    return sendJson(res, 200, { orders: result });
  }
  if (pathname === '/api/orders' && method === 'POST') {
    // Limit guest and authenticated order creation before doing database or payment work.
    checkRateLimit(req, 'orders-create', 30, 60_000);
    if (user) checkRateLimit.bySubject('orders-create-user:' + String(user.id), 15, 60_000);
    const body = await readBody(req, 16_000);
    const type = String(body.type || '');
    // Financial purchases remain age-gated; community seller inquiries are not payments.
    if (user && type !== 'service') requireSessionAge(user, 2 * 60 * 60 * 1000, 'Покупки из аккаунта будут доступны через 2 часа после входа с этого устройства.');
    const network = String(body.network || '');
    const wallet = String(body.wallet || '').trim();
    const buyerContact = String(body.buyerContact || '').trim().slice(0, 120);
    if (buyerContact.length < 3) return sendJson(res, 400, { error: 'Укажите контакт для связи (Telegram, email или телефон)' });
    let guestHash = null;
    let guestSetCookie = '';
    if (!user) {
      let guestToken = cookieValue(req, 'bm_guest');
      if (!guestToken || guestToken.length < 32) {
        guestToken = createGuestToken();
        guestSetCookie = guestCookie(guestToken);
      }
      guestHash = hashToken(guestToken);
    }
    const orderHeaders = guestSetCookie ? { 'Set-Cookie': guestSetCookie } : {};
    if (type === 'escrow') {
      requireAuth(user);
      requireSessionAge(user, 2 * 60 * 60 * 1000, 'Покупки через эскроу доступны через 2 часа после входа с этого устройства.');
      const product = getProduct(Number(body.productId));
      if (!product || !product.active || product.category === 'crypto' || ['stars','premium','usdt'].includes(String(product.special || ''))) return sendJson(res,404,{error:'Этот товар нельзя оформить через эскроу. Выберите обычное объявление с фиксированной ценой.'});
      const sellerId=resolveProductSellerId(product.sellerId);
      if(sellerId===Number(user.id))return sendJson(res,400,{error:'Нельзя купить собственное объявление.'});
      const rubAmount=Number(product.price),tonAmount=Number(product.priceTon);
      if(!Number.isFinite(rubAmount)||rubAmount<=0)return sendJson(res,400,{error:'В объявлении не указана цена в рублях.'});
      if(!Number.isFinite(tonAmount)||tonAmount<=0)return sendJson(res,400,{error:'Продавец должен указать цену эскроу в TON в своём объявлении.'});
      const tonAddress=getTonAddress();
      if(!validateWallet(tonAddress,'TON'))return sendJson(res,500,{error:'В настройках владельца указан некорректный TON-адрес.'});
      if(product.category==='ai'&&!db.prepare('SELECT product_id FROM ai_product_files WHERE product_id=?').get(product.id))return sendJson(res,409,{error:'Файл ИИ-продукта пока не загружен продавцом.'});
      const order={id:randomOrderId(),type:'escrow',productId:product.id,productTitle:product.title,sellerId,sellerLabel:sellerDisplayName(sellerId),buyerContact,
        rubAmount:Math.round(rubAmount*100)/100,tonAmount,network:'TON',wallet:tonAddress,memo:randomMemo(),status:'awaiting_payment',escrowStatus:'awaiting_payment',
        commissionRateBps:PLATFORM_COMMISSION_BPS,
        commissionAmount:calculateCommissionSplit((Math.round(rubAmount*100)/100).toFixed(2),PLATFORM_COMMISSION_BPS).commissionRub,
        sellerNetAmount:calculateCommissionSplit((Math.round(rubAmount*100)/100).toFixed(2),PLATFORM_COMMISSION_BPS).sellerNetRub,
        buyerConfirmed:false,sellerConfirmed:false,createdAt:Date.now(),paidAt:null,fundedAt:null,txHash:null,note:'',
        aiProduct:product.category==='ai',aiTariff:product.aiTariff||'',aiModel:product.aiModel||'',aiFileName:product.aiFileName||''};
      saveOrder(order,user.id);order.buyerUserId=user.id;
      const chatIdValue=ensureOrderChat(order);
      return sendJson(res,201,{order:{...order,chatId:chatIdValue},tonAddress});
    }
    if (type === 'usdt' || type === 'crypto_product') {
      if (!NETWORKS.includes(network)) return sendJson(res, 400, { error: 'Неизвестная сеть' });
      if (!validateWallet(wallet, network)) return sendJson(res, 400, { error: `Некорректный адрес сети ${network}` });
    }
    let tonAmount; let extra = {};
    if (type === 'usdt') {
      const usdtProduct = db.prepare("SELECT data FROM products WHERE json_extract(data,'$.special')='usdt'").get();
      const usdtListing = usdtProduct ? JSON.parse(usdtProduct.data) : null;
      if (!usdtListing || !usdtListing.active || usdtListing.exchangeEnabled === false) return sendJson(res, 409, { error: 'Обмен GRAM → USDT временно отключён владельцем сайта.' });
      const minimumUsd = Number(usdtListing.exchangeMinUsd ?? 500), baseGram = Number(usdtListing.exchangeBaseTon ?? 2.5), gramPerUsd = Number(usdtListing.exchangeRateTon ?? 0.005);
      const usd = Number(body.usd);
      if (!Number.isSafeInteger(usd) || usd < minimumUsd || usd > 1_000_000) return sendJson(res, 400, { error: 'Минимальная сумма USDT — $' + minimumUsd + ', максимум — $1 000 000.' });
      const allowed = Array.isArray(usdtListing.networks) ? usdtListing.networks : [];
      if (!allowed.includes(network)) return sendJson(res, 400, { error: 'Эта сеть недоступна для объявления USDT' });
      tonAmount = Math.round((baseGram + gramPerUsd * usd) * 100) / 100;
      if (!Number.isFinite(tonAmount) || tonAmount <= 0) return sendJson(res, 409, { error: 'Для этой суммы не настроена положительная оплата в GRAM.' });
      extra = { usd, exchangeConfig: { minimumUsd, baseGram, gramPerUsd } };
    } else if (type === 'crypto_product') {
      const product = getProduct(Number(body.productId));
      if (!product || !product.active || product.category !== 'crypto' || product.special === 'usdt') return sendJson(res, 404, { error: 'Крипто-объявление не найдено' });
      if (!Array.isArray(product.networks) || !product.networks.includes(network)) return sendJson(res, 400, { error: 'Эта сеть не разрешена для объявления' });
      if (!(Number(product.priceTon) > 0)) return sendJson(res, 400, { error: 'Для объявления не задана цена в GRAM' });
      tonAmount = Number(product.priceTon);
      extra = { productId: product.id, productTitle: product.title };
    } else if (type === 'service') {
      const product = getProduct(Number(body.productId));
      if (!product || !product.active || product.category === 'crypto') return sendJson(res, 404, { error: 'Товар или услуга не найдены' });
      const sellerId = resolveProductSellerId(product.sellerId);
      if (sellerId !== OWNER_USER_ID || !['stars','premium'].includes(String(product.special || ''))) {
        return sendJson(res, 409, { error: 'Для связи с продавцом сначала оформите оплату через эскроу.' });
      }
      if (user && sellerId === OWNER_USER_ID) requireSessionAge(user, 2 * 60 * 60 * 1000, 'Покупки из аккаунта будут доступны через 2 часа после входа с этого устройства.');
      const sellerLabel = sellerDisplayName(sellerId);
      const username = String(body.username || '').trim().replace(/^@/, '').slice(0, 32);
      if (product.category === 'ai') {
        if (!['PRO', 'MAX'].includes(product.aiTariff) || !(Number(product.price) > 0)) return sendJson(res, 400, { error: 'Для покупки доступны только тарифы PRO и MAX с положительной ценой' });
        if (!db.prepare('SELECT product_id FROM ai_product_files WHERE product_id=?').get(product.id)) return sendJson(res, 409, { error: 'Продавец ещё не загрузил файл этого ИИ-продукта' });
        extra = { productId: product.id, productTitle: product.title, aiProduct: true, aiTariff: product.aiTariff, aiModel: product.aiModel, aiFileName: product.aiFileName || 'ai-product.txt', details: 'ИИ-продукт · тариф ' + product.aiTariff + '. После получения оплаты продавец подтвердит заказ и откроет скачивание файла.', rubAmount: Number(product.price), sellerId, sellerLabel };
      } else if (product.special === 'stars') {
        const quantity = Number(body.quantity);
        if (!Number.isInteger(quantity) || quantity < 50 || quantity > 10000) return sendJson(res, 400, { error: 'Количество Stars должно быть от 50 до 10 000' });
        if (!/^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(username)) return sendJson(res, 400, { error: 'Некорректный Telegram username' });
        const rubPerStar = Number(product.price);
        if (!Number.isFinite(rubPerStar) || rubPerStar <= 0) return sendJson(res, 409, { error: 'Продавец ещё не настроил цену Telegram Stars' });
        const rubAmount = Math.round(quantity * rubPerStar * 100) / 100;
        const gramPerStar = Number(product.priceTon);
        const gramAmount = Number.isFinite(gramPerStar) && gramPerStar > 0 ? Math.round(quantity * gramPerStar * 100) / 100 : null;
        const details = `${quantity} Stars → @${username} · ${rubAmount.toFixed(2)} ₽${gramAmount ? ' · ' + gramAmount.toFixed(2) + ' GRAM' : ''}`;
        extra = { productId: product.id, productTitle: product.title, username, quantity, details, rubAmount, ...(gramAmount ? { gramAmount } : {}), sellerId, sellerLabel };
      } else if (product.special === 'premium') {
        const months = Number(body.months);
        const defaultPrices = { 3: 1290, 6: 1790, 12: 2990, 24: 5500 };
        const configuredPrices = product.premiumPrices && typeof product.premiumPrices === 'object' ? product.premiumPrices : defaultPrices;
        if (![3, 6, 12, 24].includes(months)) return sendJson(res, 400, { error: 'Выберите срок Premium: 3, 6, 12 или 24 месяца' });
        if (!/^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(username)) return sendJson(res, 400, { error: 'Некорректный Telegram username' });
        const rubAmount = Number(configuredPrices[months]);
        if (!Number.isFinite(rubAmount) || rubAmount <= 0) return sendJson(res, 409, { error: 'Продавец ещё не настроил цену этого срока Premium' });
        const configuredGramPrices = product.premiumPricesGram && typeof product.premiumPricesGram === 'object' ? product.premiumPricesGram : {};
        const gramPrice = Number(configuredGramPrices[months]);
        const gramAmount = Number.isFinite(gramPrice) && gramPrice > 0 ? Math.round(gramPrice * 100) / 100 : null;
        const details = `Telegram Premium ${months} мес. → @${username} · ${rubAmount.toFixed(2)} ₽${gramAmount ? ' · ' + gramAmount.toFixed(2) + ' GRAM' : ''}`;
        extra = { productId: product.id, productTitle: product.title, username, months, details, rubAmount, ...(gramAmount ? { gramAmount } : {}), sellerId, sellerLabel };
      } else {
        const details = String(body.details || 'Покупатель просит связаться для оформления заказа').trim().slice(0, 1000);
        extra = { productId: product.id, productTitle: product.title, details, rubAmount: Number(product.price) || null, sellerId, sellerLabel };
      }
      const serviceOrder = {
        id: randomOrderId(), type: 'service', ...extra, buyerContact, network: '—', wallet: username ? `@${username}` : '—',
        tonAmount: null, memo: null, status: 'new', createdAt: Date.now(), paidAt: null, txHash: null, note: ''
      };
      saveOrder(serviceOrder, user?.id || null, guestHash);
      return sendJson(res, 201, { order: { ...serviceOrder, buyerEmail: user?.email || '' } }, orderHeaders);
    } else {
      return sendJson(res, 400, { error: 'Этот тип заказа пока не поддерживается' });
    }
    const order = {
      id: randomOrderId(), type, ...extra, buyerContact, network, wallet, tonAmount, memo: randomMemo(),
      status: 'awaiting_payment', createdAt: Date.now(), paidAt: null, txHash: null, note: ''
    };
    saveOrder(order, user?.id || null, guestHash);
    return sendJson(res, 201, { order: { ...order, buyerEmail: user?.email || '' }, tonAddress: getTonAddress(), contactLinks: getContactLinks() }, orderHeaders);
  }
  const orderMatch = pathname.match(/^\/api\/orders\/([A-Z0-9-]+)(?:\/(check-payment|fulfill|complete|history|buyer-confirm|seller-confirm))?$/i);
  if (orderMatch) {
    const orderId = orderMatch[1];
    const action = orderMatch[2] || '';
    const order = getOrder(orderId);
    if (!order) return sendJson(res, 404, { error: 'Заказ не найден' });
    if (!orderBelongsTo(orderId, user, guestTokenHash(req))) return sendJson(res, 403, { error: 'Нет доступа к этому заказу' });
    if (method === 'GET' && !action) return sendJson(res, 200, { order });
    if (method === 'GET' && action === 'history') {
      const events = db.prepare(`SELECT id, actor_user_id AS actorUserId, actor_type AS actorType,
        event_type AS eventType, from_status AS fromStatus, to_status AS toStatus, details, created_at AS createdAt
        FROM order_events WHERE order_id=? ORDER BY id ASC LIMIT 500`).all(orderId)
        .map(event => ({ ...event, details: (() => { try { return JSON.parse(event.details); } catch { return {}; } })() }));
      return sendJson(res, 200, { events });
    }
    if (method === 'POST' && action === 'check-payment') {
      if (!['usdt', 'crypto_product', 'escrow'].includes(order.type) || !['awaiting_payment', 'paid', 'usdt_sent'].includes(order.status)) return sendJson(res, 409, { error: 'Для этого заказа проверка TON не применяется' });
      checkRateLimit(req, `toncheck-${orderId}`, 12, 60_000);
      try {
        const verified = await verifyTonOrder(order);
        return sendJson(res, 200, { order: verified });
      } catch (e) {
        return sendJson(res, e.status || 502, { error: e.message || 'Не удалось проверить платёж' });
      }
    }
    if(method==='POST'&&(action==='buyer-confirm'||action==='seller-confirm')){
      requireAuth(user);
      if(order.type!=='escrow'||order.status!=='paid'||order.escrowStatus!=='funded')return sendJson(res,409,{error:'Подтверждение доступно только после заморозки средств.'});
      const isBuyer=action==='buyer-confirm',allowed=isBuyer?Number(order.buyerUserId)===Number(user.id):Number(order.sellerId)===Number(user.id);
      if(!allowed)return sendJson(res,403,{error:'Подтвердить сделку может только соответствующая сторона.'});
      db.exec('BEGIN IMMEDIATE');
      try{
        const current=getOrder(orderId);
        if(!current||current.status!=='paid'||current.escrowStatus!=='funded'){db.exec('ROLLBACK');return sendJson(res,409,{error:'Статус эскроу уже изменился.'});}
        const now=Date.now(),next={...current,...(isBuyer?{buyerConfirmed:true,buyerConfirmedAt:current.buyerConfirmedAt||now}:{sellerConfirmed:true,sellerConfirmedAt:current.sellerConfirmedAt||now})};
        if(next.buyerConfirmed&&next.sellerConfirmed){
          const split=calculateCommissionSplit(Number(next.rubAmount).toFixed(2),PLATFORM_COMMISSION_BPS);
          createBalanceLedgerEntry(Number(next.sellerId),'RUB',BigInt(split.sellerNetAtomic),'escrow_release',orderId);
          if(BigInt(split.commissionAtomic)>0n)recordPlatformFinanceEntry('commission','RUB',BigInt(split.commissionAtomic),orderId,`Комиссия 3% по сделке ${orderId}`,null,
            {orderId,sellerId:Number(next.sellerId),grossRub:split.grossRub,commissionBps:PLATFORM_COMMISSION_BPS,sellerNetRub:split.sellerNetRub});
          next.commissionRateBps=PLATFORM_COMMISSION_BPS;next.commissionAmount=split.commissionRub;next.sellerNetAmount=split.sellerNetRub;
          next.status='completed';next.escrowStatus='released';next.completedAt=now;
        }
        const updated=db.prepare("UPDATE orders SET data=? WHERE id=? AND json_extract(data,'$.status')='paid' AND json_extract(data,'$.escrowStatus')='funded'").run(JSON.stringify(next),orderId);
        if(updated.changes!==1){db.exec('ROLLBACK');return sendJson(res,409,{error:'Статус заказа уже изменился.'});}
        appendOrderEvent(orderId,user.id,isBuyer?'buyer':'seller',action,'paid',next.status,{buyerConfirmed:next.buyerConfirmed,sellerConfirmed:next.sellerConfirmed},now);
        if(next.escrowStatus==='released')appendOrderEvent(orderId,null,'system','escrow_released','funded','released',{sellerUserId:next.sellerId,asset:'RUB',amount:next.rubAmount},now);
        db.exec('COMMIT');return sendJson(res,200,{order:next,released:next.escrowStatus==='released'});
      }catch(error){try{db.exec('ROLLBACK')}catch{};throw error;}
    }
    if (method === 'POST' && action === 'complete') {
      requireAuth(user);
      const isOwner = user.role === 'admin' && Number(user.id) === OWNER_USER_ID;
      if (!isOwner && Number(order.sellerId) !== Number(user.id)) return sendJson(res, 403, { error: 'Завершить можно только заявку по собственному объявлению' });
      if (order.type !== 'service' || order.status !== 'new') return sendJson(res, 409, { error: 'Эту заявку нельзя завершить в текущем статусе' });
      const completedOrder = transitionOrder(order, 'new', 'completed', 'fulfilledAt', user.id, isOwner ? 'admin' : 'seller');
      if (!completedOrder) return sendJson(res, 409, { error: 'Статус заявки уже изменился' });
      return sendJson(res, 200, { order: completedOrder });
    }
    if (method === 'POST' && action === 'fulfill') {
      requireAdmin(user);
      if (order.type === 'escrow') return sendJson(res, 409, { error: 'Эскроу завершается только после подтверждения обеих сторон.' });
      if (order.status !== 'paid') return sendJson(res, 409, { error: 'Сначала необходимо подтвердить оплату' });
      const fulfilledOrder = transitionOrder(order, 'paid', 'usdt_sent', 'fulfilledAt', user.id, 'admin');
      if (!fulfilledOrder) return sendJson(res, 409, { error: 'Статус заказа уже изменился' });
      return sendJson(res, 200, { order: fulfilledOrder });
    }
    if (method === 'PATCH' && !action) {
      const body = await readBody(req, 16_000);
      if (body.status === 'cancelled' && order.type !== 'escrow' && order.status === 'awaiting_payment') {
        const cancelledOrder = transitionOrder(order, 'awaiting_payment', 'cancelled', '', user?.id || null, user ? 'user' : 'guest');
        if (!cancelledOrder) return sendJson(res, 409, { error: 'Статус заказа уже изменился; обновите страницу' });
        return sendJson(res, 200, { order: cancelledOrder });
      }
      if (body.status === 'usdt_sent') {
        requireAdmin(user);
        if (order.type === 'escrow') return sendJson(res, 409, { error: 'Нельзя обходить двустороннее подтверждение эскроу.' });
        if (order.status !== 'paid') return sendJson(res, 409, { error: 'Нельзя выдать токен до подтверждения оплаты' });
        const fulfilledOrder = transitionOrder(order, 'paid', 'usdt_sent', 'fulfilledAt', user.id, 'admin');
        if (!fulfilledOrder) return sendJson(res, 409, { error: 'Статус заказа уже изменился' });
        return sendJson(res, 200, { order: fulfilledOrder });
      }
      return sendJson(res, 403, { error: 'Недопустимое изменение заказа' });
    }
  }

  return sendJson(res, 404, { error: 'API маршрут не найден' });
}

const PUBLIC_INFO_ROUTES = new Set(['faq','documentation','seller-rules','become-seller','refunds','contacts','reviews','terms','privacy','partners','fees']);

function serveStatic(req, res, url) {
  if (!['GET', 'HEAD'].includes(req.method || 'GET')) {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', 'Allow': 'GET, HEAD', 'Cache-Control': 'no-store' });
    return res.end('Method not allowed');
  }
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); }
  catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Bad request');
  }

  // Reject Windows path separators and NUL bytes before resolving a file path.
  // Encoded backslashes can otherwise bypass a slash-based allow-list on Windows.
  if (pathname.includes('\\') || pathname.includes('\0')) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
    return res.end('Not found');
  }
  if (pathname === '/') pathname = '/index.html';
  let infoSlug = pathname.charAt(0) === '/' ? pathname.slice(1) : pathname;
  if (infoSlug.endsWith('/')) infoSlug = infoSlug.slice(0, -1);
  if (PUBLIC_INFO_ROUTES.has(infoSlug)) pathname = '/info.html';

  const segments = pathname.split('/').slice(1);
  if (segments.some(part => part === '.' || part === '..' || part.startsWith('.'))) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
    return res.end('Not found');
  }

  // Only public frontend files may be served.
  const isPublicRootFile = ['/index.html', '/app.js', '/chat-e2ee.js', '/chat-e2ee-ui.js', '/style.css', '/info.html', '/info.js', '/info.css'].includes(pathname);
  const isPublicAsset = pathname.startsWith('/assets/') && segments.length > 1;
  if (!isPublicRootFile && !isPublicAsset) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
    return res.end('Not found');
  }

  const fullPath = path.resolve(ROOT, `.${pathname}`);
  const relativePath = path.relative(ROOT, fullPath);
  if (!relativePath || relativePath === '..' || relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
    return res.end('Not found');
  }

  fs.readFile(fullPath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
      return res.end('Not found');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(fullPath).toLowerCase()] || 'application/octet-stream',
      'Content-Length': data.length,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Cache-Control': path.extname(fullPath).toLowerCase() === '.html' ? 'no-cache' : 'public, max-age=3600'
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}
const server = http.createServer(async (req, res) => {
  // Set baseline protections before rate limiting so rejection responses are protected too.
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Origin-Agent-Cluster', '?1');
  res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; script-src-attr 'none'; script-src-elem 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https:; connect-src 'self' https: wss:; font-src 'self' data: https://fonts.gstatic.com https:; media-src 'self' blob: data:; worker-src 'self' blob:; manifest-src 'self'; upgrade-insecure-requests");
  const cloudflareOriginSecret = String(process.env.CLOUDFLARE_ORIGIN_SECRET || '');
  let requestPath = '';
  try { requestPath = new URL(req.url, 'http://' + (req.headers.host || 'localhost')).pathname; } catch {}
  if (cloudflareOriginSecret && requestPath !== '/api/health' &&
      !safeEqual(req.headers['x-bm-cloudflare-origin'] || '', cloudflareOriginSecret)) {
    sendJson(res, 403, { error: 'Прямой доступ к серверу заблокирован. Используйте основной домен сайта.' });
    return;
  }
  try {
    checkRateLimit(req, 'http-global', 600, 60_000);
  } catch (error) {
    sendJson(res, 429, { error: error.message || 'Слишком много запросов. Попробуйте позже.' }, { 'Retry-After': String(error.retryAfterSeconds || 60) });
    return;
  }
  const productionMode = process.env.NODE_ENV === 'production' || Boolean(String(process.env.RAILWAY_PUBLIC_DOMAIN || '').trim());
  const secureRequest = bmRequestProtocol(req) === 'https';
  const localLoopbackRequest = bmIsLocalLoopbackRequest(req);
  if (productionMode && requestPath !== '/api/health' && !secureRequest && !localLoopbackRequest) {
    res.writeHead(426, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Connection': 'close' });
    res.end('HTTPS is required. Configure TLS or set TRUSTED_PROXY_IPS for the HTTPS reverse proxy.');
    return;
  }
  if (productionMode && secureRequest) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) await routeApi(req, res, url);
    else { try { recordSiteVisit(req,url); } catch (analyticsError) { console.error('[analytics] visit record failed:',analyticsError.message); } serveStatic(req, res, url); }
  } catch (error) {
    if (!res.headersSent) sendJson(res, error.status || 500, { error: error.status ? error.message : 'Внутренняя ошибка сервера' }, error.status === 429 && error.retryAfterSeconds ? { 'Retry-After': String(error.retryAfterSeconds) } : {});
    else res.end();
    if (!error.status) console.error(error);
  }
});

server.headersTimeout = 15_000;
server.requestTimeout = 60_000;
server.keepAliveTimeout = 5_000;
server.maxHeadersCount = 100;

ownerBootstrapPromise.then(() => {
  ensureProductSellerOwnership();
  server.listen(PORT, HOST, () => {
    console.log(`Berserk Market работает: http://localhost:${PORT}`);
    console.log(`WebAuthn origin: ${WEBAUTHN_ORIGIN}; RP ID: ${WEBAUTHN_RP_ID}`);
    if (process.env.NODE_ENV === 'production' || process.env.RAILWAY_PUBLIC_DOMAIN) {
      if (!String(process.env.CLAMAV_HOST || '').trim()) console.warn('[security] ClamAV не настроен: загружаемые файлы проходят текущую проверку типа/сигнатуры, но не полноценный антивирусный анализ.');
      if (String(process.env.FILE_SCAN_REQUIRED || '').toLowerCase() === 'true' && !String(process.env.CLAMAV_HOST || '').trim()) console.error('[security] FILE_SCAN_REQUIRED включён без CLAMAV_HOST: загрузки будут отклоняться.');
    }
    if (!OWNER_EMAIL) console.warn('ВНИМАНИЕ: OWNER_EMAIL не задан. Админ-аккаунт не будет назначен. Заполните .env / переменные окружения.');
    if (!OWNER_PASSWORD) console.warn('ВНИМАНИЕ: OWNER_PASSWORD не задан. Аккаунт владельца не будет автоматически создан. Заполните .env.');
  });
}).catch(error => {
  console.error('[startup] owner account bootstrap failed:', error);
  process.exitCode = 1;
});

process.on('SIGINT', () => { db.close(); process.exit(0); });
process.on('SIGTERM', () => { db.close(); process.exit(0); });
