// ===================== DATA =====================
const DEFAULT_TON_ADDRESS = 'UQAk6xAouiQGBkqE1t5roCbOQ8rMsomlhl9ekKQiTkpjn2Oy';
const USDT_NETWORKS = ['SOL', 'ETH', 'BNB', 'TRX', 'TON', 'BASE'];
const USDT_MIN_USD = 500;
const DEFAULT_USDT_EXCHANGE = Object.freeze({ minUsd: 500, baseGram: 2.5, rateGram: 0.005 });
function getUsdtExchangeConfig(product) {
  const minUsd = Number(product?.exchangeMinUsd ?? DEFAULT_USDT_EXCHANGE.minUsd), baseGram = Number(product?.exchangeBaseTon ?? DEFAULT_USDT_EXCHANGE.baseGram), rateGram = Number(product?.exchangeRateTon ?? DEFAULT_USDT_EXCHANGE.rateGram);
  return { enabled: product?.exchangeEnabled !== false, minUsd: Number.isSafeInteger(minUsd) && minUsd >= 1 && minUsd <= 1_000_000 ? minUsd : DEFAULT_USDT_EXCHANGE.minUsd, baseGram: Number.isFinite(baseGram) && baseGram >= 0 && baseGram <= 1_000_000 ? baseGram : DEFAULT_USDT_EXCHANGE.baseGram, rateGram: Number.isFinite(rateGram) && rateGram >= 0.000001 && rateGram <= 1000 ? rateGram : DEFAULT_USDT_EXCHANGE.rateGram };
}
function usdtToTon(usd, config = DEFAULT_USDT_EXCHANGE) {
  const amount = Number(usd);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.round((config.baseGram + config.rateGram * amount) * 100) / 100;
}
function tonToUsdt(ton, config = DEFAULT_USDT_EXCHANGE) {
  const amount = Number(ton), minimumGram = usdtToTon(config.minUsd, config);
  if (!Number.isFinite(amount) || amount < minimumGram) return 0;
  return Math.max(config.minUsd, Math.round((amount - config.baseGram) / config.rateGram));
}

function getProductNetworks(product) {
  if (!product) return [];
  const networks = Array.isArray(product.networks) ? product.networks : [];
  return [...new Set(networks.filter(n => USDT_NETWORKS.includes(n)))];
}

let products = [];
let currentCategory = 'all';
let selectedCatalogCategories = new Set();
let selectedCatalogBrands = new Set();
let currentAiTier = 'all';
let searchQuery = '';
let isAdmin = false;
let editingId = null;
let settings = { tonAddress: DEFAULT_TON_ADDRESS, contactLinks: [], depositWallets: [] };
function getTonAddress() { return settings.tonAddress || DEFAULT_TON_ADDRESS; }
let orders = [];
let activePaymentPoll = null;
let currentUser = null;
let sellerProducts = [];
let sellerProfile = null;
let editingSellerProductId = null;
let activeReviewProductId = null;

document.addEventListener('load', event => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || !image.matches('.product-title-brand img')) return;
  image.parentElement.classList.add('is-loaded');
}, true);

document.addEventListener('error', event => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || !image.matches('.product-title-brand img')) return;
  const wrapper = image.parentElement;
  image.remove();
  wrapper.classList.add('is-fallback');
}, true);

// BERSERK_DEVICE_KEY_BINDING_V1: private keys are stored in this browser's IndexedDB.
const BM_DEVICE_KEY_DB_NAME = 'berserk-market-device-keys-v1';
const BM_DEVICE_KEY_STORE = 'sessionKeys';
const BM_DEVICE_SESSION_STORAGE_KEY = 'bm_device_session_id';

function bmBytesToBase64Url(value) {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '');
}

function bmOpenDeviceKeyDatabase() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('Этот браузер не поддерживает IndexedDB.'));
    const request = indexedDB.open(BM_DEVICE_KEY_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(BM_DEVICE_KEY_STORE)) database.createObjectStore(BM_DEVICE_KEY_STORE, { keyPath: 'sessionId' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Не удалось открыть хранилище ключа устройства.'));
    request.onblocked = () => reject(new Error('Хранилище ключей занято другой вкладкой. Закройте лишние вкладки и повторите вход.'));
  });
}

async function bmReadDeviceKeyRecord(sessionId) {
  const database = await bmOpenDeviceKeyDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(BM_DEVICE_KEY_STORE, 'readonly');
    const request = transaction.objectStore(BM_DEVICE_KEY_STORE).get(String(sessionId));
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('Не удалось прочитать ключ устройства.'));
    transaction.oncomplete = () => database.close();
    transaction.onerror = () => { database.close(); reject(transaction.error || new Error('Ошибка чтения ключа устройства.')); };
  });
}

async function bmWriteDeviceKeyRecord(record) {
  const database = await bmOpenDeviceKeyDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(BM_DEVICE_KEY_STORE, 'readwrite');
    transaction.objectStore(BM_DEVICE_KEY_STORE).put(record);
    transaction.oncomplete = () => { database.close(); resolve(); };
    transaction.onerror = () => { database.close(); reject(transaction.error || new Error('Не удалось сохранить ключ устройства.')); };
    transaction.onabort = () => { database.close(); reject(transaction.error || new Error('Сохранение ключа устройства отменено.')); };
  });
}

async function bmDeleteDeviceKeyRecord(sessionId) {
  if (!sessionId || !window.indexedDB) return;
  const database = await bmOpenDeviceKeyDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(BM_DEVICE_KEY_STORE, 'readwrite');
    transaction.objectStore(BM_DEVICE_KEY_STORE).delete(String(sessionId));
    transaction.oncomplete = () => { database.close(); resolve(); };
    transaction.onerror = () => { database.close(); reject(transaction.error || new Error('Не удалось удалить ключ устройства.')); };
    transaction.onabort = () => { database.close(); reject(transaction.error || new Error('Удаление ключа устройства отменено.')); };
  });
}

async function bmCreateLoginDeviceKey() {
  if (!window.isSecureContext || !window.crypto?.subtle) throw new Error('Для защиты устройства нужен HTTPS или localhost и поддержка Web Crypto API.');
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const exportedPublicKey = await crypto.subtle.exportKey('spki', pair.publicKey);
  return { privateKey: pair.privateKey, publicKey: bmBytesToBase64Url(exportedPublicKey) };
}

async function bmSaveDeviceKeyForSession(sessionId, keyPair) {
  if (!sessionId || !keyPair?.privateKey || !keyPair?.publicKey) throw new Error('Сервер не передал идентификатор сессии для привязки браузера.');
  await bmWriteDeviceKeyRecord({ sessionId: String(sessionId), privateKey: keyPair.privateKey, publicKey: keyPair.publicKey });
  localStorage.setItem(BM_DEVICE_SESSION_STORAGE_KEY, String(sessionId));
}

// BERSERK_REQUEST_INTEGRITY_HTTPS_XSS_V1: sign method, URL, content type and body hash.
async function bmCreateDeviceRequestProof(path, method, requestBody, contentType) {
  const sessionId = localStorage.getItem(BM_DEVICE_SESSION_STORAGE_KEY);
  if (!sessionId) return null;
  const record = await bmReadDeviceKeyRecord(sessionId);
  if (!record?.privateKey) return null;
  const requestUrl = new URL(path, window.location.origin);
  const requestTarget = requestUrl.pathname + requestUrl.search;
  const timestamp = Date.now();
  const nonce = bmBytesToBase64Url(crypto.getRandomValues(new Uint8Array(18)));
  if (requestBody != null && typeof requestBody !== 'string') throw new Error('Защищённые API-запросы должны отправлять тело через JSON.stringify().');
  const bodyBytes = new TextEncoder().encode(requestBody == null ? '' : requestBody);
  const bodyHash = bmBytesToBase64Url(await crypto.subtle.digest('SHA-256', bodyBytes));
  const normalizedContentType = String(contentType || '').trim().toLowerCase();
  const canonical = [method, requestTarget, timestamp, nonce, normalizedContentType, bodyHash].join(String.fromCharCode(10));
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, record.privateKey, new TextEncoder().encode(canonical));
  return { sessionId, timestamp, nonce, contentType: normalizedContentType, bodyHash, signature: bmBytesToBase64Url(signature) };
}

async function apiRequest(path, options = {}) {
  const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) };
  const requestMethod = String(options.method || 'GET').toUpperCase();
  const requestPath = String(path).split('?')[0];
  const deviceProofExemptPaths = ['/api/auth/login', '/api/auth/login/2fa', '/api/auth/register'];
  if (!deviceProofExemptPaths.includes(requestPath)) {
    const contentType = headers['Content-Type'] || headers['content-type'] || '';
    const deviceProof = await bmCreateDeviceRequestProof(path, requestMethod, options.body, contentType);
    if (deviceProof) headers['X-BM-Device-Proof'] = JSON.stringify(deviceProof);
  }
  const passkeyExemptPaths = ['/api/auth/logout', '/api/auth/passkeys/register-options', '/api/auth/passkeys/register-verify', '/api/auth/passkeys/recover', '/api/auth/email-verification/resend'];
  if (currentUser?.isRootSession && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(requestMethod) && !passkeyExemptPaths.includes(requestPath)) {
    const proof = await createRootPasskeyProof(requestPath, requestMethod);
    if (proof) headers['X-BM-Passkey-Proof'] = JSON.stringify(proof);
  }
  let response;
  try {
    response = await fetch(path, { ...options, headers, credentials: 'same-origin' });
  } catch (error) {
    throw new Error('Сервер сайта недоступен. Хостинг должен запускать проект как Node.js-приложение, а не только раздавать HTML-файлы.');
  }
  const contentType = response.headers.get('content-type') || '';
  let data = {};
  if (contentType.includes('application/json')) {
    data = await response.json().catch(() => ({}));
  } else {
    const raw = await response.text().catch(() => '');
    if (response.status === 404 || /<!doctype html|<html[\s>]/i.test(raw)) {
      throw new Error('Серверная часть не найдена на этом адресе. Сейчас хостинг, похоже, отдаёт только статические файлы. Нужен запуск Node.js-команды npm start.');
    }
  }
  if (response.status === 401 && currentUser &&
      !['/api/auth/me', '/api/auth/login', '/api/auth/login/2fa', '/api/auth/register', '/api/auth/logout'].includes(path)) {
    // The server has rejected the current session (for example, it was revoked elsewhere).
    // Clear client-side privileges immediately; the next protected action must require sign-in.
    currentUser = null;
    isAdmin = false;
    orders = [];
    try {
      refreshAccountUI();
      document.getElementById('adminLogin')?.style && (document.getElementById('adminLogin').style.display = 'none');
      document.getElementById('adminDashboard')?.style && (document.getElementById('adminDashboard').style.display = 'none');
      closeForm();
      renderMyOrders();
      navigateTo('account');
      showToast('Сессия завершена. Войдите в аккаунт снова.', 'error');
    } catch (uiError) {
      console.warn('Не удалось обновить интерфейс после завершения сессии:', uiError);
    }
  }
  if (!response.ok) throw new Error(data.error || `Ошибка сервера (${response.status})`);
  if (!contentType.includes('application/json')) {
    throw new Error('Сервер вернул не JSON-ответ. Проверьте настройки Node.js-хостинга и маршруты /api.');
  }
  if (requestPath === '/api/auth/logout') {
    const oldSessionId = localStorage.getItem(BM_DEVICE_SESSION_STORAGE_KEY);
    try { await bmDeleteDeviceKeyRecord(oldSessionId); } catch (error) { console.warn('Не удалось удалить локальный ключ устройства:', error); }
    localStorage.removeItem(BM_DEVICE_SESSION_STORAGE_KEY);
  }
  return data;
}


function base64UrlToBytes(value) {
  const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
function bytesToBase64Url(value) {
  const bytes = new Uint8Array(value);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function preparePublicKeyOptions(options) {
  const prepared = { ...options, challenge: base64UrlToBytes(options.challenge) };
  if (options.user?.id) prepared.user = { ...options.user, id: base64UrlToBytes(options.user.id) };
  if (Array.isArray(options.allowCredentials)) prepared.allowCredentials = options.allowCredentials.map(item => ({ ...item, id: base64UrlToBytes(item.id) }));
  if (Array.isArray(options.excludeCredentials)) prepared.excludeCredentials = options.excludeCredentials.map(item => ({ ...item, id: base64UrlToBytes(item.id) }));
  return prepared;
}
function serializeWebAuthnCredential(credential) {
  const response = credential.response;
  const result = { id: credential.id, rawId: bytesToBase64Url(credential.rawId), type: credential.type, response: {} };
  if (response.clientDataJSON) result.response.clientDataJSON = bytesToBase64Url(response.clientDataJSON);
  if (response.attestationObject) result.response.attestationObject = bytesToBase64Url(response.attestationObject);
  if (response.authenticatorData) result.response.authenticatorData = bytesToBase64Url(response.authenticatorData);
  if (response.signature) result.response.signature = bytesToBase64Url(response.signature);
  if (response.userHandle) result.response.userHandle = bytesToBase64Url(response.userHandle);
  if (typeof response.getTransports === 'function') result.response.transports = response.getTransports();
  if (typeof credential.getClientExtensionResults === 'function') result.clientExtensionResults = credential.getClientExtensionResults();
  if (credential.authenticatorAttachment) result.authenticatorAttachment = credential.authenticatorAttachment;
  return result;
}
async function createRootPasskeyProof(targetPath, targetMethod) {
  const query = new URLSearchParams({ method: targetMethod, path: targetPath });
  const challengeData = await apiRequest('/api/auth/root-proof/options?' + query.toString());
  if (challengeData.required === false) return null;
  if (!window.PublicKeyCredential || !navigator.credentials?.get) throw new Error('Этот браузер не поддерживает WebAuthn. Откройте Berserk Market в актуальном браузере через localhost или HTTPS.');
  const assertion = await navigator.credentials.get({ publicKey: preparePublicKeyOptions(challengeData.options) });
  if (!assertion) throw new Error('Подтверждение ключом доступа отменено. Операция не выполнена.');
  return { requestId: challengeData.requestId, response: serializeWebAuthnCredential(assertion) };
}

// ===================== INIT =====================
document.addEventListener('DOMContentLoaded', async () => {
  try {
    await loadProducts();
    await loadSettings();
    const auth = await apiRequest('/api/auth/me');
    currentUser = auth.user;
    isAdmin = isOwnerAccount(currentUser);
    if (isAdmin) { await loadProducts(); await migrateLegacyProducts(); }
    await loadOrders();
  } catch (error) {
    console.error('Не удалось загрузить данные сайта:', error);
    const empty = document.getElementById('emptyState');
    if (empty) {
      empty.style.display = 'block';
      empty.innerHTML = `<p>${escapeHtml(error.message || 'Не удалось загрузить каталог.')}</p>`;
    }
    showToast(error.message || 'Не удалось подключиться к серверу.', 'error');
  }
  populateProductServiceSelectors();
  populateCatalogServiceFilters();
  renderProducts();
  setupNavigation();
  setupFilters();
  setupSearch();
  setupAdmin();
  loadSidebarAds();
  if (isAdmin) { loadAdminAds(); loadAdminFinance(); }
  setupAccount();
  setupModal();
  refreshAccountUI();
  initParticles();
  initDragScroll();
  // An authenticated owner goes straight to the admin workspace; buyers stay in the catalog.
  if (isOwnerAccount()) navigateTo('admin');
});

// Horizontal drag + wheel scroll for catalog
function initDragScroll() {
  const el = document.querySelector('.products-scroll-wrap');
  if (!el) return;

  let isDown = false;
  let startX;
  let scrollLeft;

  el.addEventListener('mousedown', (e) => {
    isDown = true;
    startX = e.pageX - el.offsetLeft;
    scrollLeft = el.scrollLeft;
  });
  el.addEventListener('mouseleave', () => { isDown = false; });
  el.addEventListener('mouseup', () => { isDown = false; });
  el.addEventListener('mousemove', (e) => {
    if (!isDown) return;
    e.preventDefault();
    const x = e.pageX - el.offsetLeft;
    el.scrollLeft = scrollLeft - (x - startX) * 1.5;
  });

  el.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      el.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  }, { passive: false });
}

// ===================== LIVE PARTICLES =====================
function initParticles() {
  const canvas = document.getElementById('particles');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  let particles = [];
  let w, h;

  function resize() {
    w = canvas.width = window.innerWidth;
    h = canvas.height = window.innerHeight;
  }
  resize();
  window.addEventListener('resize', resize);

  class Particle {
    constructor() {
      this.reset(true);
    }
    reset(initial = false) {
      this.x = Math.random() * w;
      this.y = initial ? Math.random() * h : h + 10;
      this.size = Math.random() * 2.2 + 0.6;
      this.speedY = -(Math.random() * 0.6 + 0.15);
      this.speedX = (Math.random() - 0.5) * 0.4;
      this.opacity = Math.random() * 0.6 + 0.2;
      this.life = 0;
      this.maxLife = 200 + Math.random() * 300;
    }
    update() {
      this.x += this.speedX;
      this.y += this.speedY;
      this.life++;
      if (this.life > this.maxLife || this.y < -10) this.reset();
    }
    draw() {
      ctx.beginPath();
      ctx.arc(this.x, this.y, this.size, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 40, 50, ${this.opacity})`;
      ctx.shadowBlur = 8;
      ctx.shadowColor = 'rgba(255, 30, 40, 0.8)';
      ctx.fill();
      ctx.shadowBlur = 0;
    }
  }

  for (let i = 0; i < 55; i++) particles.push(new Particle());

  function animate() {
    ctx.clearRect(0, 0, w, h);
    particles.forEach(p => {
      p.update();
      p.draw();
    });
    requestAnimationFrame(animate);
  }
  animate();
}

// ===================== STORAGE =====================
async function loadProducts() {
  const data = await apiRequest('/api/products');
  products = Array.isArray(data.products) ? data.products : [];
  return products;
}

async function refreshProducts() {
  await loadProducts();
  renderProducts();
  if (isAdmin) {
    updateStats();
    renderAdminTable();
  }
  return products;
}

// Import legacy listings saved by the previous static version in this same browser.
// A backup is retained locally after the server confirms the migration.
async function migrateLegacyProducts() {
  if (!isAdmin || localStorage.getItem('bm_legacy_products_migrated') === '1') return;
  const raw = localStorage.getItem('berserk_market_products');
  if (!raw) return;
  let legacy;
  try { legacy = JSON.parse(raw); } catch { return; }
  if (!Array.isArray(legacy) || legacy.length === 0 || legacy.length > 500) return;
  const merged = new Map();
  for (const product of products) if (product && Number.isSafeInteger(Number(product.id))) merged.set(Number(product.id), product);
  for (const product of legacy) if (product && Number.isSafeInteger(Number(product.id))) merged.set(Number(product.id), product);
  try {
    await apiRequest('/api/products/import', { method: 'PUT', body: JSON.stringify({ products: [...merged.values()] }) });
    localStorage.setItem('bm_legacy_products_backup', raw);
    localStorage.setItem('bm_legacy_products_migrated', '1');
    await refreshProducts();
    showToast(`Восстановлено объявлений из старого браузера: ${legacy.length}`, 'success');
  } catch (error) {
    console.warn('Миграция старых объявлений не выполнена:', error);
    showToast('Старые объявления найдены, но не перенесены. Проверьте подключение к серверу.', 'error');
  }
}

async function loadSettings() {
  const data = await apiRequest('/api/settings');
  settings = { tonAddress: data.tonAddress || DEFAULT_TON_ADDRESS, contactLinks: Array.isArray(data.contactLinks) ? data.contactLinks : [], depositWallets: Array.isArray(data.depositWallets) ? data.depositWallets : [] };
}

// Load orders visible to the current session. The server decides whether this
// session is the owner, a signed-in buyer, or a guest and returns only the
// orders this visitor is allowed to see.
async function loadOrders() {
  const data = await apiRequest('/api/orders');
  orders = Array.isArray(data.orders) ? data.orders : [];
  if (isAdmin) renderOrdersTable();
  renderMyOrders();
  renderSellerOrders();
  return orders;
}

async function saveSettings() {
  const data = await apiRequest('/api/settings', {
    method: 'PUT', body: JSON.stringify({ tonAddress: settings.tonAddress, contactLinks: settings.contactLinks || [], depositWallets: settings.depositWallets || [] })
  });
  settings = { tonAddress: data.tonAddress, contactLinks: Array.isArray(data.contactLinks) ? data.contactLinks : settings.contactLinks || [], depositWallets: Array.isArray(data.depositWallets) ? data.depositWallets : settings.depositWallets || [] };
}

const PRODUCT_SERVICE_BRAND_LABELS = {
  antigravity: 'Antigravity', chatgpt: 'ChatGPT', claude: 'Claude', claudecode: 'Claude Code',
  codexcode: 'Codex Code', cs2: 'Counter-Strike 2', cursor: 'Cursor', deepseek: 'DeepSeek',
  discord: 'Discord', eldenring: 'Elden Ring', gemini: 'Gemini', glm: 'GLM / Z.ai',
  grok: 'Grok', opencode: 'OpenCode', qwen: 'Qwen', qwencode: 'Qwen Code',
  steam: 'Steam', telegram: 'Telegram', tencent: 'Tencent Hunyuan', usdt: 'USDT / Tether',
  valorant: 'VALORANT', other: 'Другое / без иконки'
};
const PRODUCT_SERVICE_BRAND_GROUPS = {
  latin: ['antigravity','chatgpt','claude','claudecode','codexcode','cs2','cursor','deepseek','discord','eldenring','gemini','glm','grok','opencode','qwen','qwencode','steam','telegram','tencent','usdt','valorant'],
  russian: [
    ['antigravity','Антигравити'],['valorant','Валорант'],['gemini','Гемини'],['glm','ГЛМ / Z.ai'],['grok','Грок'],
    ['deepseek','Дипсик'],['discord','Дискорд'],['eldenring','Елден Ринг'],['qwen','Квэн'],['qwencode','Квэн Код'],
    ['claude','Клод'],['claudecode','Клод Код'],['codexcode','Кодекс Код'],['cs2','Контр-Страйк 2'],['cursor','Курсор'],
    ['opencode','ОпенКод'],['steam','Стим'],['usdt','Тезер / USDT'],['telegram','Телеграм'],['tencent','Тенсент Хуньюань'],
    ['chatgpt','ЧатГПТ']
  ]
};
function getProductServiceBrandLabel(brand) { return PRODUCT_SERVICE_BRAND_LABELS[String(brand || '')] || ''; }
function populateProductServiceSelectors() {
  const latin = PRODUCT_SERVICE_BRAND_GROUPS.latin.map(id => '<option value="' + id + '">' + escapeHtml(getProductServiceBrandLabel(id)) + '</option>').join('');
  const russian = PRODUCT_SERVICE_BRAND_GROUPS.russian.map(([id,label]) => '<option value="' + id + '">' + escapeHtml(label) + '</option>').join('');
  ['productServiceBrand','sellerProductServiceBrand'].forEach(id => {
    const select = document.getElementById(id);
    if (!select) return;
    const selected = select.value;
    select.innerHTML = '<option value="">Выберите сервис…</option><optgroup label="A–Z">' + latin + '</optgroup><optgroup label="А–Я">' + russian + '</optgroup><option value="other">Другое / без иконки</option>';
    select.value = selected;
  });
}
function populateCatalogServiceFilters() {
  const host = document.getElementById('serviceFilters');
  if (!host) return;
  host.innerHTML = '<span class="service-filter-label">Сервисы:</span>' + PRODUCT_SERVICE_BRAND_GROUPS.latin.map(id =>
    '<button type="button" class="filter-btn" data-brand="' + id + '" aria-pressed="false">' + escapeHtml(getProductServiceBrandLabel(id)) + '</button>'
  ).join('');
}

function getProductServiceBrand(product) {
  const explicitBrand = String(product?.serviceBrand || '').trim().toLowerCase();
  if (explicitBrand === 'other') return '';
  if (Object.prototype.hasOwnProperty.call(PRODUCT_SERVICE_BRAND_LABELS, explicitBrand) && explicitBrand !== 'other') return explicitBrand;
  const category = String(product?.category || '').trim().toLowerCase();
  const nameText = [product?.serviceTitle, product?.title]
    .map(value => String(value || '')).join(' ').normalize('NFKC');
  const allText = [nameText, product?.description, product?.special, category]
    .map(value => String(value || '')).join(' ').normalize('NFKC').toLocaleLowerCase('ru-RU').replace(/ё/g, 'е');
  const hasTelegramName = /telegram|телеграмм?|телега|telega|(^|[^a-zа-я0-9])тг([^a-zа-я0-9]|$)|(^|[^a-z0-9])tg([^a-z0-9]|$)/i.test(allText);

  // Specific coding tools are checked before their parent brands.
  if (/claude[\s-]*code|claudecode/i.test(nameText)) return 'claudecode';
  if (/codex[\s-]*code|codexcode|\bcodex\b/i.test(nameText)) return 'codexcode';
  if (/qwen[\s-]*code|qwencode/i.test(nameText)) return 'qwencode';
  if (/open[\s-]*code|opencode/i.test(nameText)) return 'opencode';
  if (/antigravity/i.test(nameText)) return 'antigravity';
  if (/cursor/i.test(nameText)) return 'cursor';
  if (/\bglm\b|zhipu|z\.ai|chatglm/i.test(nameText)) return 'glm';
  if (/tencent|hunyuan|腾讯|混元/i.test(nameText)) return 'tencent';
  if (/deepseek/i.test(nameText)) return 'deepseek';
  if (/gemini/i.test(nameText)) return 'gemini';
  if (/qwen|tongyi|千问/i.test(nameText)) return 'qwen';
  if (/chat[\s-]*gpt|chatgpt|openai/i.test(nameText)) return 'chatgpt';
  if (/grok/i.test(nameText)) return 'grok';
  if (/claude|anthropic/i.test(nameText)) return 'claude';

  if (/elden[\s-]*ring|элден\s*ринг/i.test(nameText)) return 'eldenring';
  if (/counter[\s-]*strike|counterstrike|\bcs\s*2\b|\bcs2\b|кс\s*2|кс2|контр-?страйк/i.test(nameText)) return 'cs2';
  if (/valorant|валорант/i.test(nameText)) return 'valorant';
  if (/discord|дискорд/i.test(nameText)) return 'discord';
  if (product?.special === 'usdt' || /\busdt\b|\btether\b|тезер/i.test(allText)) return 'usdt';
  if (category === 'telegram' || hasTelegramName) return 'telegram';
  if (/steam|стим/i.test(nameText)) return 'steam';
  return '';
}
function getProductTitleBrandMarkup(product, size = 'card') {
  const brand = getProductServiceBrand(product);
  if (!brand) return '';
  const icons = {
    telegram: { label: 'Telegram', src: 'https://cdn.simpleicons.org/telegram/ffffff', fallback: 'TG' },
    steam: { label: 'Steam', src: 'https://cdn.simpleicons.org/steam/ffffff', fallback: 'S' },
    usdt: { label: 'USDT Tether', src: 'https://upload.wikimedia.org/wikipedia/commons/0/01/USDT_Logo.png', fallback: '₮' },
    valorant: { label: 'VALORANT', src: 'https://toppng.com/uploads/preview/valorant-logo-icon-11608279985p9bg0vbcxu.png', fallback: 'V' },
    eldenring: { label: 'Elden Ring', src: 'https://images.seeklogo.com/logo-png/43/1/elden-ring-logo-png_seeklogo-431290.png', fallback: 'ER' },
    cs2: { label: 'Counter-Strike 2', src: 'https://liquipedia.net/commons/images/archive/6/69/20250102182756%21Counter-Strike_2_gameicon_allmode.png', fallback: 'CS2' },
    discord: { label: 'Discord', src: 'https://cdn.simpleicons.org/discord/ffffff', fallback: 'D' },
    grok: { label: 'Grok', src: 'https://grok.com/images/favicon.svg', fallback: 'G' },
    claude: { label: 'Claude', src: 'https://upload.wikimedia.org/wikipedia/commons/b/b0/Claude_AI_symbol.svg', fallback: 'C' },
    chatgpt: { label: 'ChatGPT', src: 'https://upload.wikimedia.org/wikipedia/commons/6/66/OpenAI_logo_2025_%28symbol%29.svg', fallback: 'GPT' },
    qwen: { label: 'Qwen', src: 'https://cdn.simpleicons.org/qwen/5E52D3', fallback: 'Q' },
    gemini: { label: 'Gemini', src: 'https://upload.wikimedia.org/wikipedia/commons/1/1d/Google_Gemini_icon_2025.svg', fallback: 'G' },
    deepseek: { label: 'DeepSeek', src: 'https://upload.wikimedia.org/wikipedia/commons/9/95/DeepSeek-icon.svg', fallback: 'DS' },
    qwencode: { label: 'Qwen Code', src: 'https://cdn.simpleicons.org/qwen/5E52D3', fallback: 'QC' },
    glm: { label: 'GLM / Z.ai', src: 'https://upload.wikimedia.org/wikipedia/commons/f/f4/Z.ai_%28company_logo%29.svg', fallback: 'GLM' },
    tencent: { label: 'Tencent Hunyuan', src: 'https://cdn.simpleicons.org/tencenthy/0052D9', fallback: 'T' },
    cursor: { label: 'Cursor', src: 'https://cdn.simpleicons.org/cursor/171717', fallback: 'C' },
    antigravity: { label: 'Antigravity', src: 'https://antigravity.google/assets/image/brand/antigravity-icon__full-color.svg', fallback: 'A' },
    opencode: { label: 'OpenCode', src: 'https://cdn.simpleicons.org/opencode/171717', fallback: 'OC' },
    claudecode: { label: 'Claude Code', src: 'https://upload.wikimedia.org/wikipedia/commons/b/b0/Claude_AI_symbol.svg', fallback: 'CC' },
    codexcode: { label: 'Codex Code', src: 'https://images.ctfassets.net/8su2tbn87fck/37ep8OPlSuUYpcTFkkW9NO/1a6381ac6612a83ec6d07b3fac5c5228/Blossom_4k_Icon_1.png?fm=webp&q=80&w=250', fallback: 'CX' }
  };
  const icon = icons[brand];
  const iconClass = `product-title-brand product-title-brand--${brand} product-title-brand--${size}`;
  if (brand === 'eldenring') return `<span class="${iconClass} is-fallback" role="img" aria-label="Elden Ring"><span class="product-title-brand-fallback" aria-hidden="true">ER</span></span>`;
  const fallbackText = icon.fallback || icon.label.slice(0, 2).toUpperCase();
  return `<span class="${iconClass}" role="img" aria-label="${icon.label}"><span class="product-title-brand-fallback" aria-hidden="true">${escapeHtml(fallbackText)}</span><img src="${icon.src}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></span>`;
}

function getProductTitleMarkup(product, title, size = 'card') {
  const safeTitle = escapeHtml(title || product?.title || '');
  return `<span class="product-title-inline product-title-inline--${size}">${getProductTitleBrandMarkup(product, size)}<span class="product-title-text">${safeTitle}</span></span>`;
}

// Product photographs remain independent of logos and brand icons.
function getProductPhotos(product) {
  const photos = Array.isArray(product?.images) ? product.images.filter(value => typeof value === 'string' && value.trim()).slice(0, 3) : [];
  if (!photos.length && typeof product?.image === 'string' && product.image.trim()) photos.push(product.image.trim());
  return photos;
}
function getProductImageMarkup(product) {
  const image = getProductPhotos(product)[0] || '';
  if (image) return `<img src="${escapeHtml(image)}" alt="${escapeHtml(product?.title || '')}" data-bm-hide-on-error>`;
  return getCategoryEmoji(product?.category);
}
function renderProductGallery(product, fallbackMarkup = '') {
  const photos = getProductPhotos(product);
  if (!photos.length) return fallbackMarkup || getCategoryEmoji(product?.category);
  const multiple = photos.length > 1;
  return `<div class="product-gallery" data-product-gallery>
    <img class="product-gallery-main" src="${escapeHtml(photos[0])}" alt="${escapeHtml(product?.title || 'Фото товара')}" decoding="async">
    ${multiple ? '<button type="button" class="product-gallery-arrow product-gallery-arrow--left" data-gallery-prev aria-label="Предыдущее фото" hidden>←</button><button type="button" class="product-gallery-arrow product-gallery-arrow--right" data-gallery-next aria-label="Следующее фото">→</button><span class="product-gallery-counter" data-gallery-counter>1 / ' + photos.length + '</span>' : ''}
  </div>`;
}
function bindProductGallery(root, product) {
  const photos = getProductPhotos(product);
  if (photos.length < 2) return;
  root.querySelectorAll('[data-product-gallery]').forEach(gallery => {
    const image = gallery.querySelector('.product-gallery-main');
    const prev = gallery.querySelector('[data-gallery-prev]');
    const next = gallery.querySelector('[data-gallery-next]');
    const counter = gallery.querySelector('[data-gallery-counter]');
    let index = 0;
    const show = () => {
      image.src = photos[index];
      image.alt = (product?.title || 'Фото товара') + ' · ' + (index + 1);
      prev.hidden = index === 0;
      next.hidden = index === photos.length - 1;
      if (counter) counter.textContent = (index + 1) + ' / ' + photos.length;
    };
    prev.addEventListener('click', () => { if (index > 0) { index--; show(); } });
    next.addEventListener('click', () => { if (index < photos.length - 1) { index++; show(); } });
  });
}

// ===================== RENDER CATALOG =====================
function syncAiProductFields(kind) {
  const seller = kind === 'seller', category = document.getElementById(seller ? 'sellerProductCategory' : 'productCategory'), tariff = document.getElementById(seller ? 'sellerProductAiTariff' : 'productAiTariff'), price = document.getElementById(seller ? 'sellerProductPrice' : 'productPrice'), box = document.getElementById(seller ? 'sellerAiProductFields' : 'adminAiProductFields');
  if (!category || !price || !box) return;
  const visible = category.value === 'ai'; if (seller) box.hidden = !visible; else box.style.display = visible ? 'block' : 'none';
  const modelInput = document.getElementById(seller ? 'sellerProductAiModel' : 'productAiModel');
  if (modelInput) { modelInput.disabled = !visible; modelInput.required = visible; }
  if (visible && tariff && tariff.value === 'FREE') { price.value = '0'; price.disabled = true; } else price.disabled = false;
  if (seller) syncSellerTelegramFields();
}
function validateAiFileSelection(inputId, statusId) {
  const input = document.getElementById(inputId), status = document.getElementById(statusId), file = input && input.files && input.files[0]; if (!file) return;
  const ext = file.name.toLowerCase().split('.').pop();
  if (!['txt', 'md'].includes(ext)) { input.value = ''; if (status) status.textContent = 'Поддерживаются только .txt и .md'; showToast('Выберите текстовый файл .txt или .md.', 'error'); return; }
  if (file.size < 1 || file.size > 2 * 1024 * 1024) { input.value = ''; if (status) status.textContent = 'Файл должен быть от 1 байта до 2 МБ.'; showToast('Размер файла должен быть не больше 2 МБ.', 'error'); return; }
  if (status) status.textContent = 'Выбран файл: ' + file.name + ' · ' + formatPrice(file.size) + ' байт';
}
async function readAiUploadFromInput(inputId) {
  const input = document.getElementById(inputId), file = input && input.files && input.files[0]; if (!file) return null;
  if (file.size < 1 || file.size > 2 * 1024 * 1024) throw new Error('Файл должен быть от 1 байта до 2 МБ.');
  const ext = file.name.toLowerCase().split('.').pop(); if (!['txt', 'md'].includes(ext)) throw new Error('Поддерживаются только текстовые файлы .txt и .md.');
  const result = await fileAsDataUrl(file), encoded = String(result.data || '').split(',').pop(); if (!encoded) throw new Error('Не удалось прочитать текстовый файл.');
  return { name: file.name, data: encoded };
}
async function downloadAiProductFile(product) {
  const endpoint = '/api/products/' + encodeURIComponent(product.id) + '/ai-file', headers = {};
  try { const proof = await bmCreateDeviceRequestProof(endpoint, 'GET', null, ''); if (proof) headers['X-BM-Device-Proof'] = JSON.stringify(proof);
    const response = await fetch(endpoint, { method: 'GET', headers, credentials: 'same-origin' });
    if (!response.ok) { const payload = await response.json().catch(() => ({})); throw new Error(payload.error || 'Не удалось скачать файл.'); }
    const blob = await response.blob(), objectUrl = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = objectUrl; link.download = product.aiFileName || 'ai-product.txt'; document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500); showToast('Файл подготовлен к скачиванию.', 'success');
  } catch (error) { showToast(error.message || 'Не удалось скачать файл.', 'error'); }
}
function getAiBuyerOrders(product) { return orders.filter(order => order.type === 'service' && order.aiProduct && Number(order.productId) === Number(product.id) && (!currentUser || Number(order.sellerId) !== Number(currentUser.id))); }
function renderAiProductModal(product, body) {
  const tariff = String(product.aiTariff || 'FREE').toUpperCase(), isSeller = Boolean(currentUser && Number(product.sellerId) === Number(currentUser.id)), buyerOrders = getAiBuyerOrders(product);
  const completed = buyerOrders.find(order => order.status === 'completed'), pending = buyerOrders.find(order => order.status === 'new'), isFree = tariff === 'FREE', canDownload = isSeller || isFree || Boolean(completed), tierClass = 'ai-tier--' + tariff.toLowerCase();
  let actionHtml = '';
  if (canDownload) actionHtml = '<button type="button" class="btn btn-primary" id="aiProductDownloadBtn" style="width:100%;">' + (isFree ? 'Скачать бесплатно' : 'Скачать файл') + '</button>';
  else if (pending) actionHtml = '<button type="button" class="btn btn-outline" id="aiProductRefreshBtn" style="width:100%;">Проверить статус заказа</button><p class="ai-product-notice">Заявка отправлена. После получения оплаты продавец подтвердит заказ, и здесь появится скачивание.</p>';
  else actionHtml = '<button type="button" class="btn btn-primary" id="aiProductBuyBtn" style="width:100%;">Купить за ' + formatPrice(product.price) + ' ₽</button>';
  body.innerHTML = '<div class="product-modal-service-visual">' + renderProductGallery(product) + '</div>' + '<div class="product-category">ИИ-продукт · ' + escapeHtml(product.sellerLabel || 'Продавец') + '</div>' + '<h2 class="product-modal-title">' + getProductTitleMarkup(product, product.title, 'modal') + '</h2>' + '<div class="ai-product-modal-tier"><span class="ai-product-tier ' + tierClass + '">' + escapeHtml(tariff) + '</span><strong>' + (isFree ? 'Бесплатно' : formatPrice(product.price) + ' ₽') + (Number(product.priceTon) > 0 ? ' · ' + formatListingGram(product.priceTon) + ' TON' : '') + '</strong></div>' + '<div class="ai-product-model-info">Модель: <strong>' + escapeHtml(product.aiModel || 'Не указана') + '</strong></div>' + '<p>' + escapeHtml(product.description || 'Цифровой продукт для работы с ИИ.') + '</p>' + '<div class="ai-product-file-info">Файл: <strong>' + escapeHtml(product.aiFileName || 'Текстовый файл продавца') + '</strong></div>' + (!isFree && !isSeller ? '<p class="ai-product-notice">PRO/MAX оплачивается через эскроу на адрес владельца. После проверки TON-перевода откроется чат; файл станет доступен после подтверждения сделки обеими сторонами.</p>' : '') + actionHtml;
  document.getElementById('productModal').classList.add('open');
  bindProductGallery(body, product);
  document.getElementById('aiProductDownloadBtn')?.addEventListener('click', () => downloadAiProductFile(product));
  document.getElementById('aiProductRefreshBtn')?.addEventListener('click', async () => { const button = document.getElementById('aiProductRefreshBtn'); if (button) button.disabled = true; try { await loadOrders(); renderAiProductModal(product, body); } catch (error) { showToast(error.message || 'Не удалось обновить заказ.', 'error'); } });
  document.getElementById('aiProductBuyBtn')?.addEventListener('click', async () => { const buyerContact = requestBuyerContact(); if (!buyerContact) return; const button = document.getElementById('aiProductBuyBtn'); if (button) button.disabled = true; try { await createServiceOrder({ product, buyerContact, details: 'Покупка ИИ-продукта, тариф ' + tariff + '. Продавец связывается для получения оплаты.' }); renderAiProductModal(product, body); showToast('Заявка отправлена продавцу. После оплаты он откроет скачивание.', 'success'); } catch (error) { showToast(error.message || 'Не удалось оформить покупку.', 'error'); if (button) button.disabled = false; } });
}
function renderProducts() {
  const grid = document.getElementById('productsGrid');
  const empty = document.getElementById('emptyState');
  let filtered = products.filter(p => p.active);
  if (selectedCatalogCategories.size) {
    filtered = filtered.filter(p => {
      const brand = getProductServiceBrand(p);
      return selectedCatalogCategories.has(p.category) ||
        (selectedCatalogCategories.has('accounts') && p.category === 'telegram' && brand === 'telegram');
    });
  }
  if (selectedCatalogBrands.size) {
    filtered = filtered.filter(p => [...selectedCatalogBrands].some(brand => getProductServiceBrand(p) === brand));
  }
  const aiOnlySelected = selectedCatalogCategories.size === 1 && selectedCatalogCategories.has('ai');
  if (aiOnlySelected && currentAiTier !== 'all') filtered = filtered.filter(p => String(p.aiTariff || '').toUpperCase() === currentAiTier);
  const tierFilters = document.getElementById('aiTariffFilters'); if (tierFilters) tierFilters.hidden = !aiOnlySelected;
  if (searchQuery) {
    const q = searchQuery.toLowerCase();
    filtered = filtered.filter(p => p.title.toLowerCase().includes(q) || (p.serviceTitle || '').toLowerCase().includes(q) || (p.description || '').toLowerCase().includes(q));
  }
  if (filtered.length === 0) {
    grid.innerHTML = '';
    empty.style.display = 'block';
    const emptyMessage = isAdmin
      ? 'Товаров пока нет. Добавьте объявление через админ-панель.'
      : 'Товаров пока нет.';
    const emptyParagraph = empty.querySelector('p');
    if (emptyParagraph) emptyParagraph.textContent = emptyMessage;
    else empty.textContent = emptyMessage;
    return;
  }
  empty.style.display = 'none';
  grid.innerHTML = filtered.map(p => `
    <div class='product-card' data-id='${p.id}'>
      <div class='product-service-title' title='${escapeHtml(p.serviceTitle || p.title)}'><span class='product-title-text'>${escapeHtml(p.serviceTitle || p.title)}</span></div>
      <div class='product-image'>
        ${getProductImageMarkup(p)}
      </div>
      <div class='product-body'>
        ${p.category === 'ai' ? '<div class="ai-product-card-tag"><span class="ai-product-tier ai-tier--' + String(p.aiTariff || 'FREE').toLowerCase() + '">' + escapeHtml(String(p.aiTariff || 'FREE').toUpperCase()) + '</span></div>' : ''}
        ${p.category === 'ai' && p.aiModel ? '<div class="ai-product-card-model">Модель: ' + escapeHtml(p.aiModel) + '</div>' : ''}
        <div class='product-meta-row'>
          <div class='product-meta-info'>
        <div class='product-price'>${p.category === 'ai' ? (String(p.aiTariff || 'FREE').toUpperCase() === 'FREE' ? 'Бесплатно' : formatPrice(p.price) + ' ₽') + (p.priceTon > 0 ? ' · ' + formatListingGram(p.priceTon) + ' <span>TON</span>' : '') : (p.special === 'stars' || p.special === 'premium') ? getSpecialListingPriceMarkup(p) : p.special === 'usdt' ? (() => { const x=getUsdtExchangeConfig(p); return 'от ' + formatTon(usdtToTon(x.minUsd,x)) + ' GRAM / $' + x.minUsd; })() : (p.priceTon > 0 ? formatListingGram(p.priceTon) + ' <span>TON</span> · ' : '') + (p.price > 0 ? formatPrice(p.price) + ' <span>₽</span>' : 'Цена по запросу')}</div>
            <div class='product-seller'>Продавец: <strong>${escapeHtml(p.sellerLabel || 'Новый продавец')}</strong></div>
          </div>
          <div class='product-brand-icons' aria-label='Сервис объявления'>${getProductTitleBrandMarkup(p, 'meta')}</div>
        </div>
      </div>
    </div>
  `).join('');
  grid.querySelectorAll('.product-card').forEach(card => card.addEventListener('click', () => openProductModal(parseInt(card.dataset.id))));
}
function getCategoryName(cat) {
  const map = { games: 'Игры', accounts: 'Аккаунты', keys: 'Ключи', other: 'Другое', telegram: 'Telegram', crypto: 'Крипто', ai: 'ИИ-продукты' };
  return map[cat] || cat;
}

function getCategoryEmoji(cat) {
  const map = { games: '🎮', accounts: '👤', keys: '🔑', other: '📦', telegram: '✈️', crypto: '₮', ai: '🤖' };
  return map[cat] || '📦';
}

function formatPrice(n) {
  return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(Number(n) || 0);
}
function formatListingGram(n) {
  return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(Number(n) || 0);
}
function hasAtMostTwoDecimals(n) {
  return Number.isFinite(Number(n)) && Math.abs(Number(n) * 100 - Math.round(Number(n) * 100)) < 1e-7;
}
function formatTon(n) {
  return new Intl.NumberFormat('ru-RU', {
    maximumFractionDigits: 4
  }).format(Number(n) || 0);
}
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function requestBuyerContact() {
  const previous = localStorage.getItem('bm_buyer_contact') || '';
  const value = window.prompt('Оставьте контакт для связи по заказу (Telegram @username, email или телефон):', previous);
  if (value === null) return '';
  const contact = value.trim().slice(0, 120);
  if (contact.length < 3) { showToast('Укажите корректный контакт для связи', 'error'); return ''; }
  localStorage.setItem('bm_buyer_contact', contact);
  return contact;
}

async function createUsdtOrder({ usd, network, wallet, buyerContact }) {
  const result = await apiRequest('/api/orders', {
    method: 'POST', body: JSON.stringify({ type: 'usdt', usd, network, wallet, buyerContact })
  });
  const order = result.order;
  orders.unshift(order);
  renderMyOrders();
  return order;
}

async function createCryptoProductOrder({ product, network, wallet, buyerContact }) {
  const result = await apiRequest('/api/orders', {
    method: 'POST', body: JSON.stringify({ type: 'crypto_product', productId: product.id, network, wallet, buyerContact })
  });
  const order = result.order;
  orders.unshift(order);
  renderMyOrders();
  return order;
}

async function createServiceOrder({ product, username = '', quantity, months, details, buyerContact }) {
  const result = await apiRequest('/api/orders', {
    method: 'POST', body: JSON.stringify({ type: 'service', productId: product.id, username, quantity, months, details, buyerContact })
  });
  const order = result.order;
  orders.unshift(order);
  renderMyOrders();
  renderSellerOrders();
  if (isAdmin) renderOrdersTable();
  return order;
}

async function updateOrder(id, patch) {
  const result = await apiRequest(`/api/orders/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify(patch)
  });
  const updated = result.order;
  const index = orders.findIndex(order => order.id === id);
  if (index >= 0) orders[index] = updated; else orders.unshift(updated);
  if (isAdmin) renderOrdersTable();
  renderMyOrders();
  return updated;
}

function stopPaymentPoll() {
  if (activePaymentPoll) {
    clearInterval(activePaymentPoll);
    activePaymentPoll = null;
  }
}

function startPaymentPoll(orderId, onPaid, onTick) {
  stopPaymentPoll();
  const order = orders.find(o => o.id === orderId);
  if (!order) return;
  let tries = 0;
  let checking = false;
  const tick = async () => {
    if (checking) return;
    checking = true;
    tries++;
    if (onTick) onTick(tries);
    try {
      const data = await apiRequest(`/api/orders/${encodeURIComponent(orderId)}/check-payment`, { method: 'POST' });
      const updated = data.order;
      const index = orders.findIndex(o => o.id === orderId);
      if (index >= 0) orders[index] = updated;
      else orders.unshift(updated);
      renderMyOrders();
      if (updated.status === 'paid' || updated.status === 'usdt_sent') {
        stopPaymentPoll();
        if (onPaid) onPaid({ hash: updated.txHash, valueTon: updated.tonAmount });
      }
    } catch (e) {
      console.warn('server payment check', e);
      if (onTick) onTick(tries, e.message || 'ошибка сети');
    } finally {
      checking = false;
    }
    if (tries > 120) stopPaymentPoll();
  };
  tick();
  activePaymentPoll = setInterval(tick, 7000);
}

function renderOrdersTable() {
  const tbody = document.getElementById('ordersTableBody');
  const empty = document.getElementById('ordersEmpty');
  if (!tbody) return;
  if (!orders.length) {
    tbody.innerHTML = '';
    if (empty) empty.style.display = 'block';
    return;
  }
  if (empty) empty.style.display = 'none';
  const statusRu = {
    new: 'Новая заявка',
    awaiting_payment: 'Ждёт GRAM',
    paid: 'GRAM получен',
    usdt_sent: 'Токен отправлен',
    completed: 'Выполнено',
    cancelled: 'Отменён'
  };
  tbody.innerHTML = orders.map(o => `
    <tr>
      <td><code>${escapeHtml(o.id)}</code>${o.memo ? `<br><span style="font-size:0.7rem;color:var(--accent);">MEMO ${escapeHtml(o.memo)}</span>` : ''}</td>
      <td>${escapeHtml(o.productTitle || (o.type === 'usdt' ? 'Покупка USDT' : 'Крипто-товар'))}${o.type === 'usdt' ? `<br>$${formatPrice(o.usd)}` : ''}${o.rubAmount ? `<br>${formatPrice(o.rubAmount)} ₽` : ''}${o.details ? `<br><small>${escapeHtml(o.details)}</small>` : ''}<br><small>${escapeHtml(o.buyerEmail || 'Гость')}</small><br><small>Связь: ${escapeHtml(o.buyerContact || '—')}</small></td>
      <td>${escapeHtml(o.network || '—')}</td>
      <td style="max-width:140px;overflow:hidden;text-overflow:ellipsis;" title="${escapeHtml(o.wallet || '—')}"><code style="font-size:0.75rem;">${escapeHtml(o.wallet || '—')}</code></td>
      <td>${o.tonAmount ? `${formatTon(o.tonAmount)} ${o.type === 'escrow' ? 'TON' : 'GRAM'}` : (o.rubAmount ? `${formatPrice(o.rubAmount)} ₽` : '—')}</td>
      <td>${statusRu[o.status] || escapeHtml(o.status)}</td>
      <td style="white-space:nowrap;">
        ${o.status === 'new' && o.type === 'service' ? `<button class="btn btn-primary" style="padding:4px 8px;font-size:0.8rem;" data-bm-action="completeServiceOrder" data-bm-id="${escapeHtml(o.id)}">Выполнено</button>` : ''}
        ${o.status === 'paid' ? `<button class="btn btn-primary" style="padding:4px 8px;font-size:0.8rem;" data-bm-action="markUsdtSent" data-bm-id="${escapeHtml(o.id)}">Токен отправлен</button>` : ''}
        ${o.status === 'awaiting_payment' ? `<button class="btn btn-outline" style="padding:4px 8px;font-size:0.8rem;" data-bm-action="verifyOrderTon" data-bm-id="${escapeHtml(o.id)}">Проверить GRAM</button>` : ''}
        ${o.txHash ? `<span style="font-size:0.7rem;color:var(--text-muted);">tx</span>` : ''}
        <button class="btn btn-outline" style="padding:4px 8px;font-size:0.8rem;" data-bm-action="showOrderHistory" data-bm-id="${escapeHtml(o.id)}">История</button>
      </td>
    </tr>
  `).join('');
}

window.markUsdtSent = async function(id) {
  try { await updateOrder(id, { status: 'usdt_sent' }); showToast('Заказ отмечен: токен отправлен', 'success'); }
  catch (error) { showToast(error.message, 'error'); }
};

window.completeServiceOrder = async function(id) {
  try {
    const result = await apiRequest(`/api/orders/${encodeURIComponent(id)}/complete`, { method: 'POST', body: '{}' });
    const index = orders.findIndex(order => order.id === id);
    if (index >= 0) orders[index] = result.order;
    renderOrdersTable();
    renderMyOrders();
    showToast('Заявка отмечена выполненной', 'success');
  } catch (error) { showToast(error.message, 'error'); }
};

window.verifyOrderTon = async function(id) {
  try {
    const data = await apiRequest(`/api/orders/${encodeURIComponent(id)}/check-payment`, { method: 'POST' });
    const updated = data.order;
    const index = orders.findIndex(item => item.id === id);
    if (index >= 0) orders[index] = updated;
    renderOrdersTable();
    renderMyOrders();
    if (updated.status === 'paid' || updated.status === 'usdt_sent') showToast('GRAM-платёж подтверждён сервером по блокчейну', 'success');
    else showToast('Транзакция с точной суммой и MEMO пока не найдена', 'error');
  } catch (error) {
    showToast('Ошибка проверки GRAM: ' + (error.message || 'неизвестная ошибка'), 'error');
  }
};

function renderContactLinks() {
  const container=document.getElementById('contactLinksList'); if(!container) return;
  const links=settings.contactLinks||[];
  container.innerHTML=links.length ? links.map(item=>`<a class="contact-link-item" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer"><span>${escapeHtml(item.label)}</span><span aria-hidden="true">›</span></a>`).join('') : '<p class="empty-state">Ссылки для связи пока не добавлены.</p>';
}

// ===================== NAVIGATION =====================
function setupNavigation() {
  document.getElementById('contactLinksNav')?.addEventListener('click', (e) => { e.preventDefault(); renderContactLinks(); document.getElementById('contactLinksModal')?.classList.add('open'); });
  document.getElementById('contactLinksClose')?.addEventListener('click', () => document.getElementById('contactLinksModal')?.classList.remove('open'));
  document.querySelectorAll('.nav-link').forEach(link => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      const page = link.dataset.page;
      navigateTo(page);
    });
  });
}

// ===================== FILTERS & SEARCH =====================
function setupFilters() {
  const filterButtons = [...document.querySelectorAll('.filter-btn')];
  const syncFilterButtons = () => {
    filterButtons.forEach(btn => {
      const active = btn.dataset.category === 'all'
        ? selectedCatalogCategories.size === 0 && selectedCatalogBrands.size === 0
        : btn.dataset.brand
          ? selectedCatalogBrands.has(btn.dataset.brand)
          : selectedCatalogCategories.has(btn.dataset.category);
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  };
  filterButtons.forEach(btn => btn.addEventListener('click', () => {
    if (btn.dataset.category === 'all') {
      selectedCatalogCategories.clear();
      selectedCatalogBrands.clear();
    } else if (btn.dataset.brand) {
      const brand = btn.dataset.brand;
      if (selectedCatalogBrands.has(brand)) selectedCatalogBrands.delete(brand);
      else selectedCatalogBrands.add(brand);
    } else if (btn.dataset.category) {
      const category = btn.dataset.category;
      if (selectedCatalogCategories.has(category)) selectedCatalogCategories.delete(category);
      else selectedCatalogCategories.add(category);
    }
    currentCategory = selectedCatalogCategories.size === 1 ? [...selectedCatalogCategories][0] : 'all';
    if (!(selectedCatalogCategories.size === 1 && selectedCatalogCategories.has('ai'))) {
      currentAiTier = 'all';
      document.querySelectorAll('.ai-tariff-filter').forEach(b => b.classList.toggle('active', b.dataset.aiTier === 'all'));
    }
    syncFilterButtons();
    renderProducts();
  }));
  document.querySelectorAll('.ai-tariff-filter').forEach(btn => btn.addEventListener('click', () => {
    currentAiTier = btn.dataset.aiTier || 'all';
    document.querySelectorAll('.ai-tariff-filter').forEach(b => b.classList.toggle('active', b === btn));
    renderProducts();
  }));
  syncFilterButtons();
}

function setupSearch() {
  const input = document.getElementById('searchInput');
  let timeout;
  input.addEventListener('input', () => {
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      searchQuery = input.value.trim();
      renderProducts();
    }, 250);
  });
}

// ===================== ACCOUNT / AUTH =====================
let authRegisterMode = false;

function isOwnerAccount(user = currentUser) {
  return Boolean(user && user.isAdmin === true && user.accountId === 'BM-00000001');
}

function navigateTo(page) {
  if (page === 'admin' && !isOwnerAccount()) {
    page = 'account';
    showToast('Сначала войдите в аккаунт владельца.', 'error');
  }
  document.querySelectorAll('.nav-link').forEach(link => {
    link.classList.toggle('active', link.dataset.page === page);
  });
  document.querySelectorAll('.page').forEach(section => {
    section.classList.toggle('active', section.id === `page-${page}`);
  });
  if (page === 'admin') checkAdminAuth();
  if (page === 'account') refreshAccountUI();
}

async function requestAccountPasswordReset() {
  const emailField = document.getElementById('authEmail');
  const email = String(emailField?.value || '').trim() || String(window.prompt('Введите email, привязанный к аккаунту:') || '').trim();
  if (!email) return;
  const button = document.getElementById('authPasswordResetBtn');
  if (button) button.disabled = true;
  try {
    const result = await apiRequest('/api/auth/password-reset/request', {
      method: 'POST',
      body: JSON.stringify({ email })
    });
    showToast(result.message || 'Если адрес подтверждён, инструкция будет отправлена.', 'success');
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

function depositNetworkLabel(network) { return network; }
function depositAssetLabel(asset) { return asset; }

function depositStatusLabel(status) {
  return ({ awaiting_payment: 'Ожидает перевода', pending_verification: 'Хэш отправлен — ожидает проверки', credited: 'Зачислено', verified: 'Зачислено', rejected: 'Отклонено', expired: 'Истекла' })[status] || status;
}
let userDepositsBefore = null;
async function loadMoreUserDeposits() {
  const button = document.getElementById('depositHistoryMoreBtn');
  const list = document.getElementById('depositRequestsList');
  if (!button || !list || !userDepositsBefore) return;
  button.disabled = true;
  try {
    const query = new URLSearchParams({ limit: '50', before: JSON.stringify(userDepositsBefore) });
    appendDepositFilters(query, 'userDeposit');
    const data = await apiRequest('/api/deposits?' + query.toString());
    const html = (data.deposits || []).map(d => `<article style="padding:12px;border:1px solid var(--border);border-radius:9px;background:rgba(0,0,0,.12);"><strong>${escapeHtml(d.asset)} · ${escapeHtml(depositNetworkLabel(d.network))} — ${escapeHtml(d.paymentAmount || d.amount)} к оплате</strong><span style="margin-left:8px;color:var(--text-muted);font-size:.8rem;">${escapeHtml(depositStatusLabel(d.status))}</span>${d.txHash ? '<p><code style="overflow-wrap:anywhere;">'+escapeHtml(d.txHash)+'</code></p>' : ''}${d.status === 'pending_verification' ? '<button type="button" class="btn btn-outline" data-deposit-verify="'+escapeHtml(d.id)+'" style="margin-top:8px;">Проверить ещё раз</button>' : ''}</article>`).join('');
    list.insertAdjacentHTML('beforeend', html);
    userDepositsBefore = data.nextBefore || null;
    button.style.display = userDepositsBefore ? '' : 'none';
  } catch (error) { showToast(error.message || 'Не удалось загрузить историю', 'error'); }
  finally { button.disabled = false; }
}

async function loadDepositPanel() {
  const status = document.getElementById('depositPanelStatus');
  const list = document.getElementById('depositRequestsList');
  if (!currentUser || !status || !list) return;
  try {
    userDepositsBefore = null;
    const historyQuery = new URLSearchParams({ limit: '50' });
    appendDepositFilters(historyQuery, 'userDeposit');
    const [config, data] = await Promise.all([apiRequest('/api/settings'), apiRequest('/api/deposits?' + historyQuery.toString())]);
    const balanceNode = document.getElementById('accountDepositBalances');
    if (balanceNode) {
      const labels = { GRAM: 'GRAM', TON: 'TON', SOL: 'SOL', ETH: 'ETH', BNB: 'BNB', TRX: 'TRX', USDT: 'USDT', USDC: 'USDC' }, scale = 10n ** 18n;
      const rows = (data.balances || []).map(balance => { const atomic = BigInt(String(balance.amountAtomic || '0')), whole = atomic / scale, fraction = (atomic % scale).toString().padStart(18, '0').replace(/0+$/, ''); return { atomic, label: labels[balance.asset] || balance.asset, amount: whole.toString() + (fraction ? '.' + fraction : '') }; }).filter(balance => balance.atomic > 0n);
      balanceNode.textContent = rows.length ? 'Баланс: ' + rows.map(balance => balance.label + ' — ' + balance.amount + ' ' + balance.label).join(' · ') : 'Баланс: пока нет зачисленных средств';
    }
    const wallets = (Array.isArray(config.depositWallets) ? config.depositWallets : []).filter(w => w.enabled);
    const assetSelect = document.getElementById('depositAssetSelect');
    const networkSelect = document.getElementById('depositNetworkSelect');
    const pairs = [...new Map(wallets.map(w => [w.asset + ':' + w.network, w])).values()];
    const assets = [...new Set(pairs.map(w => w.asset))];
    const selectedAsset = assets.includes(assetSelect.value) ? assetSelect.value : (assets[0] || '');
    assetSelect.innerHTML = assets.map(asset => '<option value="' + escapeHtml(asset) + '">' + escapeHtml(depositAssetLabel(asset)) + '</option>').join('');
    assetSelect.value = selectedAsset;
    const networks = pairs.filter(w => w.asset === selectedAsset);
    const selectedNetwork = networks.some(w => w.network === networkSelect.value) ? networkSelect.value : (networks[0]?.network || '');
    networkSelect.innerHTML = networks.map(w => '<option value="' + escapeHtml(w.network) + '">' + escapeHtml(depositNetworkLabel(w.network)) + '</option>').join('');
    networkSelect.value = selectedNetwork;
    const create = document.getElementById('depositCreateBtn');
    create.disabled = pairs.length === 0;
    status.textContent = pairs.length ? 'Доступные способы пополнения загружены.' : 'Владелец сайта ещё не настроил адреса для пополнения.';
    list.innerHTML = (data.deposits || []).map(d => `
      <article style="padding:12px;border:1px solid var(--border);border-radius:9px;background:rgba(0,0,0,.12);">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;"><strong>${escapeHtml(d.asset)} · ${escapeHtml(depositNetworkLabel(d.network))} — ${escapeHtml(d.paymentAmount || d.amount)} к оплате</strong>${d.paymentAmount && d.paymentAmount !== d.amount ? '<div style="font-size:.78rem;color:var(--text-muted);margin-top:4px;">Вы указали: '+escapeHtml(d.amount)+' · Уникальная сумма заявки: '+escapeHtml(d.paymentAmount)+'</div>' : ''}<span style="font-size:.8rem;color:var(--text-muted);">${escapeHtml(depositStatusLabel(d.status))}</span></div>
        <p style="font-size:.78rem;color:var(--text-muted);margin:7px 0 3px;">Адрес получателя</p><code style="display:block;overflow-wrap:anywhere;user-select:all;">${escapeHtml(d.address)}</code>
        ${d.memo ? '<p style="font-size:.78rem;color:var(--text-muted);margin:8px 0 3px;">Memo / комментарий — обязательно укажите</p><code style="display:block;overflow-wrap:anywhere;user-select:all;">'+escapeHtml(d.memo)+'</code>' : ''}
        ${d.txHash ? '<p style="font-size:.78rem;color:var(--text-muted);margin:8px 0 3px;">Хэш транзакции</p><code style="display:block;overflow-wrap:anywhere;">'+escapeHtml(d.txHash)+'</code>' : ''}
        ${d.status === 'awaiting_payment' ? '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;"><input data-deposit-hash="'+escapeHtml(d.id)+'" maxlength="160" placeholder="Хэш транзакции" style="flex:1;min-width:190px;padding:9px;background:rgba(255,255,255,.06);border:1px solid var(--border);border-radius:8px;color:var(--text);"><button type="button" class="btn btn-outline" data-deposit-submit="'+escapeHtml(d.id)+'">Я оплатил</button></div>' : ''}
         ${d.status === 'pending_verification' ? '<p style="font-size:.78rem;color:var(--warning,#f0b44d);margin:8px 0 0;">Платёж ожидает независимой проверки. Баланс пока не пополнен.</p>' + '<button type="button" class="btn btn-outline" data-deposit-verify="'+escapeHtml(d.id)+'" style="margin-top:8px;">Проверить ещё раз</button>' : ''}
         ${d.status === 'verified' ? '<p style="font-size:.78rem;color:var(--success,#55c98a);margin:8px 0 0;">Платёж подтверждён, средства зачислены.</p>' : ''}
      </article>`).join('') || '<p class="empty-state">Заявок на пополнение пока нет.</p>';
    userDepositsBefore = data.nextBefore || null;
    const historyMore = document.getElementById('depositHistoryMoreBtn');
    if (historyMore) historyMore.style.display = userDepositsBefore ? '' : 'none';
  } catch (error) {
    status.textContent = error.message || 'Не удалось загрузить пополнения.';
  }
}
async function createDepositRequest() {
  const button = document.getElementById('depositCreateBtn');
  const amount = document.getElementById('depositAmountInput')?.value.trim();
  button.disabled = true;
  try {
    await showDepositInstructionsBeforeDeposit(async () => {
      const result = await apiRequest('/api/deposits', { method: 'POST', body: JSON.stringify({
        asset: document.getElementById('depositAssetSelect').value,
        network: document.getElementById('depositNetworkSelect').value,
        amount
      }) });
      document.getElementById('depositAmountInput').value = '';
      showToast('Заявка создана. Проверьте адрес и сумму.', 'success');
      await loadDepositPanel();
    });
  } catch (error) { showToast(error.message || 'Не удалось создать заявку', 'error'); }
  finally { button.disabled = false; }
}
async function retryDepositVerification(id, button) {
  button.disabled = true;
  try {
    const result = await apiRequest('/api/deposits/' + encodeURIComponent(id) + '/verify', { method: 'POST', body: '{}' });
    showToast(result.message || (result.credited ? 'Платёж подтверждён и зачислен.' : 'Транзакция пока не подтверждена.'), result.credited ? 'success' : 'info');
    await loadDepositPanel();
  } catch (error) { showToast(error.message || 'Не удалось проверить транзакцию', 'error'); }
  finally { button.disabled = false; }
}
async function submitDepositHash(id, button) {
  const input = document.querySelector('[data-deposit-hash="' + CSS.escape(id) + '"]');
  button.disabled = true;
  try {
    const result = await apiRequest('/api/deposits/' + encodeURIComponent(id) + '/transaction', {
      method: 'POST', body: JSON.stringify({ txHash: input?.value.trim() || '' })
    });
    showToast(result.message || 'Хэш отправлен. Ожидает проверки.', 'success');
    await loadDepositPanel();
  } catch (error) { showToast(error.message || 'Не удалось отправить хэш', 'error'); }
  finally { button.disabled = false; }
}
let activeAccountTab = 'overview';

function setAccountTab(tab) {
  const dashboard = document.getElementById('accountDashboard');
  if (!dashboard) return;
  const panels = [...dashboard.querySelectorAll('[data-account-panel]')];
  const target = panels.find(panel => panel.getAttribute('data-account-panel') === tab);
  if (!target) tab = 'overview';
  panels.forEach(panel => {
    const active = panel.getAttribute('data-account-panel') === tab;
    panel.hidden = !active;
    panel.classList.toggle('is-active', active);
  });
  dashboard.querySelectorAll('[data-account-tab]').forEach(button => {
    const active = button.getAttribute('data-account-tab') === tab;
    button.classList.toggle('active', active);
    if (button.classList.contains('account-nav-button')) {
      button.setAttribute('aria-current', active ? 'page' : 'false');
    }
  });
  activeAccountTab = tab;
  if (tab === 'listings' && currentUser) loadSellerWorkspace();
}

function setupAccount() {
  document.getElementById('accountDashboard')?.addEventListener('click', event => {
    const trigger = event.target.closest('[data-account-tab]');
    if (!trigger || !document.getElementById('accountDashboard')?.contains(trigger)) return;
    setAccountTab(trigger.getAttribute('data-account-tab'));
  });
  document.getElementById('sellerNewProductBtn')?.addEventListener('click', () => openSellerProductForm());
  document.getElementById('sellerProductCancelBtn')?.addEventListener('click', closeSellerProductForm);
  document.getElementById('sellerProductForm')?.addEventListener('submit', saveSellerProduct);
  document.getElementById('sellerProductCategory')?.addEventListener('change', () => { syncAiProductFields('seller'); syncSellerTelegramFields(); });
  document.querySelectorAll('[data-premium-rub]').forEach(input => input.addEventListener('input', updateSellerPremiumBasePrice));
  document.getElementById('sellerProductForm')?.addEventListener('paste', event => handleProductImagePaste(event, 'seller'));
  document.getElementById('sellerProductImageFiles')?.addEventListener('change', handleSellerImageUpload);
  document.getElementById('sellerProductImage')?.addEventListener('input', handleSellerImageUrlInput);
  document.getElementById('sellerProductImagePreview')?.addEventListener('click', handleProductPhotoRemove);
  document.getElementById('sellerProductAiTariff')?.addEventListener('change', () => syncAiProductFields('seller'));
  document.getElementById('sellerProductAiFile')?.addEventListener('change', () => validateAiFileSelection('sellerProductAiFile', 'sellerProductAiFileStatus'));
  document.getElementById('sellerListingsList')?.addEventListener('click', handleSellerListingClick);
  document.getElementById('sellerOrdersRefreshBtn')?.addEventListener('click', async () => {
    const button = document.getElementById('sellerOrdersRefreshBtn');
    if (button) button.disabled = true;
    try { await loadOrders(); }
    catch (error) { showToast(error.message || 'Не удалось обновить заявки', 'error'); }
    finally { if (button) button.disabled = false; }
  });

  document.getElementById('depositCreateBtn')?.addEventListener('click', createDepositRequest);
  document.getElementById('depositHistoryMoreBtn')?.addEventListener('click', loadMoreUserDeposits);
  ['userDepositPeriod','userDepositState','userDepositNetwork'].forEach(id => document.getElementById(id)?.addEventListener('change', loadDepositPanel));
  document.getElementById('depositAssetSelect')?.addEventListener('change', loadDepositPanel);
  document.getElementById('depositNetworkSelect')?.addEventListener('change', () => {});
  document.getElementById('depositRequestsList')?.addEventListener('click', event => {
    const verifyButton = event.target.closest('button[data-deposit-verify]');
    if (verifyButton) { retryDepositVerification(verifyButton.getAttribute('data-deposit-verify'), verifyButton); return; }
    const button = event.target.closest('button[data-deposit-submit]');
    if (button) submitDepositHash(button.getAttribute('data-deposit-submit'), button);
  });

  document.getElementById('authPasswordResetBtn')?.addEventListener('click', requestAccountPasswordReset);
  document.getElementById('authModeToggle')?.addEventListener('click', () => {
    authRegisterMode = !authRegisterMode;
    const title = document.getElementById('authTitle');
    const button = document.getElementById('authSubmitBtn');
    const toggle = document.getElementById('authModeToggle');
    const displayNameGroup = document.getElementById('authDisplayNameGroup');
    const displayNameInput = document.getElementById('authDisplayName');
    if (displayNameGroup) displayNameGroup.style.display = authRegisterMode ? '' : 'none';
    if (displayNameInput) displayNameInput.required = authRegisterMode;
    title.textContent = authRegisterMode ? 'Создать аккаунт' : 'Вход в аккаунт';
    button.textContent = authRegisterMode ? 'Зарегистрироваться' : 'Войти';
    toggle.textContent = authRegisterMode ? 'Уже есть аккаунт? Войти' : 'Нет аккаунта? Зарегистрироваться';
    document.getElementById('authPassword').setAttribute('autocomplete', authRegisterMode ? 'new-password' : 'current-password');
    const resetButton = document.getElementById('authPasswordResetBtn');
    if (resetButton) resetButton.style.display = authRegisterMode ? 'none' : '';
  });
  document.getElementById('authForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    const email = document.getElementById('authEmail').value.trim();
    const password = document.getElementById('authPassword').value;
    const displayNameInput = document.getElementById('authDisplayName');
    const displayName = String(displayNameInput?.value || '').normalize('NFC').trim();
    const button = document.getElementById('authSubmitBtn');
    button.disabled = true;
    try {
      const wasRegister = authRegisterMode;
      if (wasRegister && (displayName.length < 2 || displayName.length > 32)) throw new Error('Укажите имя пользователя длиной от 2 до 32 символов.');
      const deviceKeyPair = await bmCreateLoginDeviceKey();
      const endpoint = wasRegister ? '/api/auth/register' : '/api/auth/login';
      let result = await apiRequest(endpoint, {
        method: 'POST',
        body: JSON.stringify({ email, password, devicePublicKey: deviceKeyPair.publicKey, ...(wasRegister ? { displayName } : {}) })
      });
      if (!wasRegister && result.twoFactorRequired) {
        const code = window.prompt('Введите шестизначный код из приложения-аутентификатора или один резервный код:');
        if (code === null) throw new Error('Вход отменён. Полноценная сессия не создавалась.');
        result = await apiRequest('/api/auth/login/2fa', {
          method: 'POST',
          body: JSON.stringify({ challengeToken: result.challengeToken, code: code.trim(), devicePublicKey: deviceKeyPair.publicKey })
        });
      }
      if (!result.user) throw new Error('Сервер не завершил авторизацию. Повторите вход.');
      await bmSaveDeviceKeyForSession(result.user.sessionId, deviceKeyPair);
      currentUser = result.user;
      isAdmin = isOwnerAccount(currentUser);
      document.getElementById('authPassword').value = '';
      if (authRegisterMode) {
        authRegisterMode = false;
        document.getElementById('authTitle').textContent = 'Вход в аккаунт';
        document.getElementById('authSubmitBtn').textContent = 'Войти';
        document.getElementById('authModeToggle').textContent = 'Нет аккаунта? Зарегистрироваться';
        if (displayNameInput) { displayNameInput.value = ''; displayNameInput.required = false; }
        const displayNameGroup = document.getElementById('authDisplayNameGroup');
        if (displayNameGroup) displayNameGroup.style.display = 'none';
      }
      if (isAdmin) { await loadProducts(); await migrateLegacyProducts(); }
      await loadOrders();
      refreshAccountUI();
      showToast(wasRegister ? (result.emailVerificationSent ? 'Аккаунт создан. Проверьте почту для подтверждения email.' : 'Аккаунт создан. Откройте настройки безопасности в профиле и запросите письмо подтверждения.') : 'Вы вошли в аккаунт', 'success');
      if (isAdmin) navigateTo('admin');
    } catch (error) {
      showToast(error.message, 'error');
    } finally { button.disabled = false; }
  });
  document.getElementById('accountLogoutBtn')?.addEventListener('click', logout);
  document.getElementById('accountPasswordChangeBtn')?.addEventListener('click', changeAccountPassword);
  document.getElementById('accountProfileSaveBtn')?.addEventListener('click', saveAccountProfile);
  document.getElementById('accountDataExportBtn')?.addEventListener('click', exportAccountData);
  document.getElementById('accountPrimaryEmailRequestBtn')?.addEventListener('click', () => requestAccountEmailChange('primary'));
  document.getElementById('accountBackupEmailRequestBtn')?.addEventListener('click', () => requestAccountEmailChange('backup'));
  document.getElementById('securityRefreshBtn')?.addEventListener('click', loadSecuritySessions);
  document.getElementById('securityEventsRefreshBtn')?.addEventListener('click', loadSecurityEvents);
  document.getElementById('securityNotificationsReadBtn')?.addEventListener('click', markSecurityNotificationsRead);
  document.getElementById('securityNotificationsList')?.addEventListener('click', handleSecurityNotificationClick);
  document.getElementById('securityRevokeOthersBtn')?.addEventListener('click', revokeOtherSecuritySessions);
  document.getElementById('securitySessionsList')?.addEventListener('click', handleSecuritySessionListClick);
  document.getElementById('accountLoginLockBtn')?.addEventListener('click', toggleAccountLoginLock);
  document.getElementById('accountTotpSetupBtn')?.addEventListener('click', startTotpSetup);
  document.getElementById('accountTotpConfirmBtn')?.addEventListener('click', confirmTotpSetup);
  document.getElementById('accountTotpDisableBtn')?.addEventListener('click', disableTotp);
  document.getElementById('accountTotpRecoveryCloseBtn')?.addEventListener('click', () => {
    const box = document.getElementById('accountTotpRecoveryBox');
    if (box) box.style.display = 'none';
    const codes = document.getElementById('accountTotpRecoveryCodes');
    if (codes) codes.textContent = '';
  });
  document.getElementById('sessionRenewalBtn')?.addEventListener('click', renewCurrentSession);
  document.getElementById('passkeyRegisterBtn')?.addEventListener('click', registerAccountPasskey);
  document.getElementById('passkeyRecoverBtn')?.addEventListener('click', recoverAccountPasskeys);
  document.getElementById('passkeyList')?.addEventListener('click', event => {
    const button = event.target.closest('button[data-passkey-revoke]');
    if (button) revokeAccountPasskey(button.getAttribute('data-passkey-revoke'), button);
  });
}

function refreshAccountUI() {
  const authPanel = document.getElementById('authPanel');
  const dashboard = document.getElementById('accountDashboard');
  const nav = document.getElementById('accountNav');
  const adminNav = document.getElementById('adminNav');
  if (adminNav) adminNav.hidden = !isOwnerAccount(); 
  if (!authPanel || !dashboard) return;
  authPanel.style.display = currentUser ? 'none' : 'block';
  dashboard.style.display = currentUser ? 'block' : 'none';
  setAccountTab(currentUser ? activeAccountTab : 'overview');
  if (nav) {
    const navLabel = nav.querySelector('.nav-link-label');
    if (navLabel) navLabel.textContent = 'Мой аккаунт';
  }
  const email = document.getElementById('accountEmail');
  const accountId = document.getElementById('accountStableId');
  const displayNameLabel = document.getElementById('accountDisplayName');
  const role = document.getElementById('accountRole');
  if (email) email.textContent = currentUser ? currentUser.email : '';
  if (displayNameLabel) displayNameLabel.textContent = currentUser ? (currentUser.displayName || 'Имя пользователя не указано') : '';
  if (accountId) accountId.textContent = currentUser ? (currentUser.accountId || ('BM-' + String(currentUser.id).padStart(8, '0'))) : '';
  if (role) role.textContent = currentUser ? (isOwnerAccount() ? 'Владелец сайта' : 'Пользователь') : '';
  if (!currentUser) { sellerProducts = []; sellerProfile = null; renderSellerListings(); renderSellerOrders(); }
  renderMyOrders();
  if (currentUser) {
    loadAccountProfile();
    loadDepositPanel();
    loadSecuritySessions();
    loadSecurityEvents();
    loadSecurityNotifications();
    loadAccountLoginLock();
    loadSessionRenewalStatus();
    loadTotpStatus();
    loadPasskeyStatus();
  } else {
    accountLoginLocked = false;
    renderAccountLoginLock();
    const securityList = document.getElementById('securitySessionsList');
    const securityStatus = document.getElementById('securitySessionsStatus');
    if (securityList) securityList.innerHTML = '';
    if (securityStatus) securityStatus.textContent = 'Войдите в аккаунт, чтобы просматривать устройства.';
    const eventsList = document.getElementById('securityEventsList');
    const eventsStatus = document.getElementById('securityEventsStatus');
    if (eventsList) eventsList.innerHTML = '';
    if (eventsStatus) eventsStatus.textContent = 'Войдите в аккаунт, чтобы просматривать историю безопасности.';
    const notificationList = document.getElementById('securityNotificationsList');
    const notificationStatus = document.getElementById('securityNotificationsStatus');
    const notificationBadge = document.getElementById('securityNotificationsBadge');
    if (notificationList) notificationList.innerHTML = '';
    if (notificationStatus) notificationStatus.textContent = 'Войдите в аккаунт, чтобы получать предупреждения.';
    if (notificationBadge) notificationBadge.style.display = 'none';
    const passkeyPanel = document.getElementById('passkeySecurityPanel');
    if (passkeyPanel) passkeyPanel.style.display = 'none';
    const profileName = document.getElementById('accountProfileName');
    const profileBio = document.getElementById('accountProfileBio');
    if (profileName) profileName.value = '';
    if (profileBio) profileBio.value = '';
    ['accountPrimaryEmailNew','accountBackupEmailNew','accountEmailChangePassword','accountEmailChangeTotp'].forEach(id => { const field = document.getElementById(id); if (field) field.value = ''; });
    const emailPending = document.getElementById('accountEmailPending'); if (emailPending) emailPending.textContent = 'Нет ожидающих запросов.';
  }
}

let accountLoginLocked = false;

// BERSERK_SECURITY_UI_V1
let securitySessionsCache = [];

function renderAccountLoginLock() {
  const status = document.getElementById('accountLoginLockStatus');
  const button = document.getElementById('accountLoginLockBtn');
  if (status) status.textContent = accountLoginLocked
    ? 'Новые входы запрещены. Уже открытые сессии продолжают работать.'
    : 'Новые входы в аккаунт разрешены.';
  if (button) button.textContent = accountLoginLocked ? 'Разрешить новые входы' : 'Запретить новые входы';
}

async function loadAccountProfile() {
  if (!currentUser) return;
  const nameInput = document.getElementById('accountProfileName');
  const bioInput = document.getElementById('accountProfileBio');
  const status = document.getElementById('accountProfileStatus');
  if (!nameInput || !bioInput) return;
  try {
    const profile = await apiRequest('/api/auth/profile');
    nameInput.value = String(profile.displayName || '');
    bioInput.value = String(profile.bio || '');
    currentUser.displayName = String(profile.displayName || '');
    const displayNameLabel = document.getElementById('accountDisplayName');
    if (displayNameLabel) displayNameLabel.textContent = currentUser.displayName || 'Имя пользователя не указано';
    if (!currentUser.displayName && status) status.textContent = 'Укажите имя пользователя, чтобы оно отображалось в ваших объявлениях.';
    const primary = document.getElementById('accountPrimaryEmailCurrent');
    const backup = document.getElementById('accountBackupEmailCurrent');
    const backupState = document.getElementById('accountBackupEmailState');
    if (primary) primary.textContent = String(profile.email || '');
    const primaryState = document.getElementById('accountPrimaryEmailState');
    if (primaryState) primaryState.textContent = profile.emailVerified ? 'Подтверждён' : 'Не подтверждён';
    let resendVerificationButton = document.getElementById('accountEmailVerificationResendBtn');
    if (!profile.emailVerified && !resendVerificationButton && primaryState) {
      resendVerificationButton = document.createElement('button');
      resendVerificationButton.type = 'button';
      resendVerificationButton.id = 'accountEmailVerificationResendBtn';
      resendVerificationButton.className = 'btn btn-outline';
      resendVerificationButton.style.margin = '6px 0 8px';
      resendVerificationButton.textContent = 'Отправить письмо подтверждения повторно';
      resendVerificationButton.addEventListener('click', resendAccountEmailVerification);
      primaryState.insertAdjacentElement('afterend', resendVerificationButton);
    }
    if (resendVerificationButton) resendVerificationButton.hidden = Boolean(profile.emailVerified);
    if (backup) backup.textContent = profile.backupEmail || 'Не указан';
    if (backupState) backupState.textContent = profile.backupEmailVerified ? 'Подтверждён' : (profile.backupEmail ? 'Не подтверждён' : 'Не настроен');
    const pending = document.getElementById('accountEmailPending');
    if (pending) pending.textContent = (profile.pendingEmailChange || []).map(item => (item.purpose === 'primary' ? 'Основной: ' : 'Резервный: ') + item.targetEmail + ' — ожидает подтверждения').join(' · ') || 'Нет ожидающих запросов.';
    if (status) status.textContent = 'Профиль загружен.';
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось загрузить профиль.';
  }
}

async function resendAccountEmailVerification() {
  const button = document.getElementById('accountEmailVerificationResendBtn');
  const status = document.getElementById('accountEmailChangeStatus');
  if (button) button.disabled = true;
  if (status) status.textContent = 'Отправляем письмо подтверждения…';
  try {
    const result = await apiRequest('/api/auth/email-verification/resend', {
      method: 'POST',
      body: JSON.stringify({})
    });
    if (status) status.textContent = result.message || 'Письмо отправлено.';
    showToast(result.message || 'Письмо подтверждения отправлено.', 'success');
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось отправить письмо.';
    showToast(error.message || 'Не удалось отправить письмо.', 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

async function requestAccountEmailChange(purpose) {
  const isPrimary = purpose === 'primary';
  const emailInput = document.getElementById(isPrimary ? 'accountPrimaryEmailNew' : 'accountBackupEmailNew');
  const passwordInput = document.getElementById('accountEmailChangePassword');
  const totpInput = document.getElementById('accountEmailChangeTotp');
  const status = document.getElementById('accountEmailChangeStatus');
  const button = document.getElementById(isPrimary ? 'accountPrimaryEmailRequestBtn' : 'accountBackupEmailRequestBtn');
  const email = String(emailInput?.value || '').trim().toLowerCase();
  const password = String(passwordInput?.value || '');
  const totpCode = String(totpInput?.value || '').trim();
  if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email) || email.length > 254) {
    showToast('Введите корректный email.', 'error');
    emailInput?.focus();
    return;
  }
  if (!password) {
    showToast('Введите текущий пароль.', 'error');
    passwordInput?.focus();
    return;
  }
  if (button) button.disabled = true;
  if (status) status.textContent = 'Проверяем данные и отправляем письмо…';
  try {
    const result = await apiRequest('/api/auth/email-change', {
      method: 'POST',
      body: JSON.stringify({ purpose, email, password, totpCode })
    });
    if (emailInput) emailInput.value = '';
    if (passwordInput) passwordInput.value = '';
    if (totpInput) totpInput.value = '';
    if (status) status.textContent = result.message || 'Письмо отправлено.';
    showToast('Письмо подтверждения отправлено.', 'success');
    await loadAccountProfile();
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось отправить подтверждение.';
    showToast(error.message || 'Не удалось отправить подтверждение.', 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

async function exportAccountData() {
  const button = document.getElementById('accountDataExportBtn');
  const status = document.getElementById('accountDataExportStatus');
  if (button) button.disabled = true;
  if (status) status.textContent = 'Готовим архив данных…';
  try {
    const data = await apiRequest('/api/auth/export');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const accountId = String(data.account?.id || 'account').replace(/[^a-zA-Z0-9_-]/g, '');
    const date = new Date(data.generatedAt || Date.now()).toISOString().slice(0, 10);
    link.href = objectUrl;
    link.download = 'berserk-market-account-' + accountId + '-' + date + '.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(objectUrl);
    if (status) status.textContent = 'Экспорт подготовлен. Храните файл в безопасном месте: он содержит персональные данные и историю заказов.';
    showToast('Данные аккаунта подготовлены к скачиванию.', 'success');
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось подготовить экспорт.';
    showToast(error.message || 'Не удалось подготовить экспорт.', 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

async function saveAccountProfile() {
  const nameInput = document.getElementById('accountProfileName');
  const bioInput = document.getElementById('accountProfileBio');
  const status = document.getElementById('accountProfileStatus');
  const button = document.getElementById('accountProfileSaveBtn');
  const displayName = String(nameInput?.value || '').normalize('NFC').trim();
  const bio = String(bioInput?.value || '').trim();
  if (displayName.length < 2 || displayName.length > 32) {
    showToast('Имя пользователя обязательно: от 2 до 32 символов.', 'error');
    nameInput?.focus();
    return;
  }
  if (bio.length > 240) {
    showToast('Описание профиля не должно превышать 240 символов.', 'error');
    bioInput?.focus();
    return;
  }
  if (button) button.disabled = true;
  try {
    const result = await apiRequest('/api/auth/profile', {
      method: 'PUT',
      body: JSON.stringify({ displayName, bio })
    });
    if (nameInput) nameInput.value = result.displayName || '';
    if (bioInput) bioInput.value = result.bio || '';
    if (currentUser) currentUser.displayName = result.displayName || '';
    const displayNameLabel = document.getElementById('accountDisplayName');
    if (displayNameLabel) displayNameLabel.textContent = currentUser?.displayName || '';
    try { await refreshProducts(); } catch (refreshError) { console.warn('Не удалось обновить каталог после смены имени:', refreshError); }
    if (status) status.textContent = 'Изменения сохранены.';
    showToast('Профиль обновлён.', 'success');
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось сохранить профиль.';
    showToast(error.message || 'Не удалось сохранить профиль.', 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

async function changeAccountPassword() {
  const currentInput = document.getElementById('accountPasswordCurrent');
  const nextInput = document.getElementById('accountPasswordNew');
  const confirmInput = document.getElementById('accountPasswordConfirm');
  const totpInput = document.getElementById('accountPasswordTotp');
  const button = document.getElementById('accountPasswordChangeBtn');
  const currentPassword = currentInput?.value || '';
  const newPassword = nextInput?.value || '';
  const confirmPassword = confirmInput?.value || '';
  const revokeOtherSessions = !!document.getElementById('accountPasswordRevokeOthers')?.checked;
  if (!currentPassword || !newPassword) {
    showToast('Введите текущий и новый пароль.', 'error');
    (!currentPassword ? currentInput : nextInput)?.focus();
    return;
  }
  if (newPassword.length < 12) {
    showToast('Новый пароль должен содержать минимум 12 символов.', 'error');
    nextInput?.focus();
    return;
  }
  if (newPassword !== confirmPassword) {
    showToast('Подтверждение нового пароля не совпадает.', 'error');
    confirmInput?.focus();
    return;
  }
  const message = revokeOtherSessions
    ? 'Изменить пароль и завершить все остальные активные сессии? Текущая сессия останется открытой.'
    : 'Изменить пароль? Остальные активные сессии продолжат работать.';
  if (!window.confirm(message)) return;
  if (button) button.disabled = true;
  try {
    const result = await apiRequest('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword, revokeOtherSessions, totpCode: totpInput?.value || '' })
    });
    if (currentInput) currentInput.value = '';
    if (nextInput) nextInput.value = '';
    if (confirmInput) confirmInput.value = '';
    if (totpInput) totpInput.value = '';
    if (currentUser) currentUser.isRootSession = !!result.isRootSession;
    showToast('Пароль успешно изменён. Завершено сессий: ' + Number(result.revokedSessions || 0) + '.', 'success');
    await Promise.all([loadSecuritySessions(), loadSecurityEvents(), loadSecurityNotifications(), loadPasskeyStatus()]);
  } catch (error) {
    showToast(error.message || 'Не удалось изменить пароль.', 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

async function loadAccountLoginLock() {
  if (!currentUser) return;
  const status = document.getElementById('accountLoginLockStatus');
  try {
    const result = await apiRequest('/api/auth/login-lock');
    accountLoginLocked = !!result.loginLocked;
    renderAccountLoginLock();
  } catch (error) {
    if (status) status.textContent = 'Не удалось загрузить настройку запрета входов.';
  }
}

async function toggleAccountLoginLock() {
  const passwordInput = document.getElementById('accountLoginLockPassword');
  const button = document.getElementById('accountLoginLockBtn');
  const password = passwordInput?.value || '';
  if (!password) {
    showToast('Введите текущий пароль для изменения настройки.', 'error');
    passwordInput?.focus();
    return;
  }
  const enabled = !accountLoginLocked;
  const message = enabled
    ? 'Запретить новые входы в этот аккаунт? Уже открытые сессии продолжат работать. Не выходите из последней активной сессии.'
    : 'Разрешить новые входы в этот аккаунт?';
  if (!window.confirm(message)) return;
  if (button) button.disabled = true;
  try {
    const result = await apiRequest('/api/auth/login-lock', {
      method: 'POST',
      body: JSON.stringify({ enabled, password, totpCode: document.getElementById('accountLoginLockTotpCode')?.value || '' })
    });
    accountLoginLocked = !!result.loginLocked;
    if (passwordInput) passwordInput.value = '';
    const lockTotpInput = document.getElementById('accountLoginLockTotpCode');
    if (lockTotpInput) lockTotpInput.value = '';
    renderAccountLoginLock();
    showToast(accountLoginLocked ? 'Новые входы запрещены' : 'Новые входы разрешены', 'success');
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    if (button) button.disabled = false;
  }
}
// BERSERK_SESSION_RENEWAL_V1
function renderSessionRenewalStatus(data) {
  const status = document.getElementById('sessionRenewalStatus');
  const button = document.getElementById('sessionRenewalBtn');
  if (!status || !button) return;
  const expiresAt = Number(data?.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    status.textContent = 'Срок действия сессии истёк. Войдите в аккаунт заново.';
    button.disabled = true;
    return;
  }
  button.disabled = false;
  const remainingMs = expiresAt - Date.now();
  const expiresText = new Date(expiresAt).toLocaleString('ru-RU');
  if (remainingMs <= 24 * 60 * 60 * 1000) {
    status.textContent = `Сессия истекает в ближайшие 24 часа (${expiresText}). Рекомендуем продлить её сейчас.`;
  } else if (remainingMs <= 7 * 24 * 60 * 60 * 1000) {
    status.textContent = `До окончания сессии менее 7 дней. Дата истечения: ${expiresText}.`;
  } else {
    const days = Math.ceil(remainingMs / 86400000);
    status.textContent = `Сессия действует до ${expiresText}. Осталось примерно ${days} дн. Продлить можно заранее.`;
  }
}

async function loadSessionRenewalStatus() {
  if (!currentUser) return;
  const status = document.getElementById('sessionRenewalStatus');
  const button = document.getElementById('sessionRenewalBtn');
  try {
    const data = await apiRequest('/api/auth/session-renewal');
    renderSessionRenewalStatus(data);
  } catch (error) {
    if (status) status.textContent = 'Не удалось загрузить срок действия сессии: ' + error.message;
    if (button) button.disabled = true;
  }
}

async function renewCurrentSession() {
  const passwordInput = document.getElementById('sessionRenewalPassword');
  const button = document.getElementById('sessionRenewalBtn');
  const password = passwordInput?.value || '';
  if (!password) {
    showToast('Введите текущий пароль для продления сессии.', 'error');
    passwordInput?.focus();
    return;
  }
  if (!window.confirm('Продлить текущую сессию ещё на 30 дней? Её ID и первоначальный возраст для ограничений безопасности сохранятся.')) return;
  if (button) button.disabled = true;
  try {
    const result = await apiRequest('/api/auth/session-renewal', {
      method: 'POST',
      body: JSON.stringify({ password, totpCode: document.getElementById('sessionRenewalTotpCode')?.value || '' })
    });
    if (passwordInput) passwordInput.value = '';
    const renewalTotpInput = document.getElementById('sessionRenewalTotpCode');
    if (renewalTotpInput) renewalTotpInput.value = '';
    showToast('Сессия продлена ещё на 30 дней', 'success');
    renderSessionRenewalStatus(result);
    await loadSecuritySessions();
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    if (button) button.disabled = false;
  }
}
// BERSERK_TOTP_UI_V1: enrollment uses a manual TOTP key; secrets and recovery codes are not stored in browser storage.
let accountTotpEnabled = false;
async function loadTotpStatus() {
  if (!currentUser) return;
  const status = document.getElementById('accountTotpStatus');
  const setup = document.getElementById('accountTotpSetupControls');
  const disable = document.getElementById('accountTotpDisableControls');
  if (status) status.textContent = 'Загрузка состояния 2FA…';
  try {
    const result = await apiRequest('/api/auth/2fa/status');
    accountTotpEnabled = !!result.enabled;
    if (status) status.textContent = accountTotpEnabled
      ? `2FA включена. Осталось резервных кодов: ${Number(result.recoveryCodesRemaining || 0)}.`
      : '2FA выключена. Владелец должен включить её из этой действующей сессии; после включения новые входы потребуют код.';
    if (setup) setup.style.display = accountTotpEnabled ? 'none' : 'flex';
    if (disable) disable.style.display = accountTotpEnabled ? 'flex' : 'none';
    renderOptionalTotpInputs(accountTotpEnabled);
  } catch (error) {
    renderOptionalTotpInputs(true);
    if (status) status.textContent = 'Не удалось загрузить состояние 2FA: ' + error.message;
  }
}
function renderOptionalTotpInputs(enabled) {
  document.querySelectorAll('[data-totp-optional]').forEach(field => {
    field.hidden = !enabled;
  });
}
async function startTotpSetup() {
  const passwordInput = document.getElementById('accountTotpPassword');
  const password = passwordInput?.value || '';
  if (!password) { showToast('Введите текущий пароль для настройки 2FA.', 'error'); passwordInput?.focus(); return; }
  const button = document.getElementById('accountTotpSetupBtn');
  if (button) button.disabled = true;
  try {
    const result = await apiRequest('/api/auth/2fa/setup', { method: 'POST', body: JSON.stringify({ password }) });
    const secret = document.getElementById('accountTotpSecret');
    const pending = document.getElementById('accountTotpPending');
    if (secret) secret.textContent = result.secret;
    if (pending) pending.style.display = 'block';
    if (passwordInput) passwordInput.value = '';
    showToast('Добавьте ключ в приложение-аутентификатор и подтвердите кодом.', 'success');
  } catch (error) { showToast(error.message, 'error'); }
  finally { if (button) button.disabled = false; }
}
async function confirmTotpSetup() {
  const codeInput = document.getElementById('accountTotpConfirmCode');
  const code = codeInput?.value || '';
  if (!/^\d{6}$/.test(code.trim())) { showToast('Введите шестизначный код из приложения.', 'error'); codeInput?.focus(); return; }
  const button = document.getElementById('accountTotpConfirmBtn');
  if (button) button.disabled = true;
  try {
    const result = await apiRequest('/api/auth/2fa/confirm', { method: 'POST', body: JSON.stringify({ code: code.trim() }) });
    const pending = document.getElementById('accountTotpPending');
    const secret = document.getElementById('accountTotpSecret');
    const box = document.getElementById('accountTotpRecoveryBox');
    const codes = document.getElementById('accountTotpRecoveryCodes');
    if (pending) pending.style.display = 'none';
    if (secret) secret.textContent = '';
    if (codeInput) codeInput.value = '';
    if (codes) codes.textContent = (result.recoveryCodes || []).join('\n');
    if (box) box.style.display = 'block';
    showToast('2FA включена. Сохраните резервные коды — повторно они не появятся.', 'success');
    await loadTotpStatus();
  } catch (error) { showToast(error.message, 'error'); }
  finally { if (button) button.disabled = false; }
}
async function disableTotp() {
  const password = document.getElementById('accountTotpDisablePassword')?.value || '';
  const code = document.getElementById('accountTotpDisableCode')?.value || '';
  if (!password || !code) { showToast('Введите пароль и код 2FA или резервный код.', 'error'); return; }
  if (!window.confirm('Отключить 2FA? Это чувствительное действие доступно только после 7 дней с момента входа с этого устройства.')) return;
  const button = document.getElementById('accountTotpDisableBtn');
  if (button) button.disabled = true;
  try {
    await apiRequest('/api/auth/2fa/disable', { method: 'POST', body: JSON.stringify({ password, code }) });
    const passwordInput = document.getElementById('accountTotpDisablePassword');
    const codeInput = document.getElementById('accountTotpDisableCode');
    if (passwordInput) passwordInput.value = '';
    if (codeInput) codeInput.value = '';
    showToast('2FA отключена.', 'success');
    await loadTotpStatus();
  } catch (error) { showToast(error.message, 'error'); }
  finally { if (button) button.disabled = false; }
}
function formatSecurityDate(value) {
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return 'Неизвестно';
  return new Date(timestamp).toLocaleString('ru-RU');
}

function getSecurityDeviceLabel(session) {
  const ua = String(session.userAgent || session.deviceName || '');
  if (!ua || ua === 'Unknown device') return 'Неизвестное устройство';
  let platform = 'Устройство';
  if (/Windows/i.test(ua)) platform = 'Windows';
  else if (/Android/i.test(ua)) platform = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) platform = 'iOS';
  else if (/Mac OS|Macintosh/i.test(ua)) platform = 'macOS';
  else if (/Linux/i.test(ua)) platform = 'Linux';
  let browser = 'Браузер не определён';
  let match;
  if ((match = ua.match(/YaBrowser\/([0-9.]+)/i))) browser = 'Yandex Browser ' + match[1];
  else if ((match = ua.match(/Edg\/([0-9.]+)/i))) browser = 'Microsoft Edge ' + match[1];
  else if ((match = ua.match(/Firefox\/([0-9.]+)/i))) browser = 'Firefox ' + match[1];
  else if ((match = ua.match(/Chrome\/([0-9.]+)/i))) browser = 'Chrome ' + match[1];
  else if (/Safari/i.test(ua)) browser = 'Safari';
  return platform + ' · ' + browser;
}

// BERSERK_BROWSER_CLIENTS_UI_V1
function renderSecuritySessions(data) {
  const list = document.getElementById('securitySessionsList');
  const status = document.getElementById('securitySessionsStatus');
  const revokeOthersButton = document.getElementById('securityRevokeOthersBtn');
  if (!list) return;
  const sessions = Array.isArray(data.sessions) ? data.sessions : [];
  securitySessionsCache = sessions;
  const otherSessionCount = sessions.filter(session => !session.current).length;
  const connectionCount = sessions.reduce((sum, session) => sum + (Array.isArray(session.clients) ? session.clients.length : 0), 0);
  if (revokeOthersButton) revokeOthersButton.disabled = otherSessionCount === 0;
  if (status) {
    status.textContent = 'Активных сессий: ' + sessions.length + '. Обнаружено браузерных подключений: ' + connectionCount +
      '. Если несколько браузеров используют один токен, завершение подключения завершит всю общую сессию.';
  }
  if (!sessions.length) {
    list.innerHTML = '<p class="empty-state">Активных сессий не найдено.</p>';
    return;
  }
  list.innerHTML = sessions.map(session => {
    const created = escapeHtml(formatSecurityDate(session.createdAt));
    const currentTag = session.current
      ? '<span style="display:inline-block;color:var(--success, #35c98a);font-size:.78rem;font-weight:600;margin-top:5px;">Текущая сессия</span>'
      : '';
    const rootTag = session.root
      ? '<span style="display:inline-block;color:#f5d9a0;font-size:.76rem;font-weight:600;margin:5px 0 0 8px;">Корневая сессия</span>'
      : '';
    const expires = session.expiresAt
      ? '<div style="color:var(--text-muted);font-size:.76rem;margin-top:5px;">Истекает: ' + escapeHtml(formatSecurityDate(session.expiresAt)) + '</div>'
      : '';
    const clients = Array.isArray(session.clients) ? session.clients : [];
    const clientsMarkup = clients.length
      ? '<div style="display:grid;gap:9px;margin-top:12px;">' + clients.map(client => {
          const label = escapeHtml(getSecurityDeviceLabel(client));
          const firstSeen = escapeHtml(formatSecurityDate(client.createdAt));
          const lastSeen = escapeHtml(formatSecurityDate(client.lastSeenAt));
          const ip = client.ipAddress
            ? '<div style="color:var(--text-muted);font-size:.76rem;margin-top:3px;">IP: ' + escapeHtml(client.ipAddress) + '</div>'
            : '';
          const clientCurrent = client.current
            ? '<span style="display:inline-block;color:var(--success, #35c98a);font-size:.76rem;font-weight:600;margin-top:4px;">Этот браузер</span>'
            : '<span style="display:inline-block;color:var(--text-muted);font-size:.76rem;margin-top:4px;">Другое подключение</span>';
          const revokeButton = client.current ? '' :
            '<button type="button" class="btn btn-outline" data-security-revoke="' + escapeHtml(session.id) +
            '" data-security-client="' + escapeHtml(client.id) +
            '" style="white-space:nowrap;margin-top:7px;">Завершить всю сессию</button>';
          return '<div style="padding:10px;border:1px solid var(--border, rgba(255,255,255,.1));border-radius:9px;background:rgba(255,255,255,.02);">' +
            '<div style="font-weight:600;overflow-wrap:anywhere;">' + label + '</div>' +
            '<div style="color:var(--text-muted);font-size:.76rem;margin-top:4px;">Подключение обнаружено: ' + firstSeen + '</div>' +
            '<div style="color:var(--text-muted);font-size:.76rem;margin-top:3px;">Последняя активность: ' + lastSeen + '</div>' +
            ip + clientCurrent + (revokeButton ? '<div>' + revokeButton + '</div>' : '') +
            '</div>';
        }).join('') + '</div>'
      : '<div style="color:var(--text-muted);font-size:.8rem;margin-top:8px;">' +
        escapeHtml(getSecurityDeviceLabel(session)) +
        (session.ipAddress ? ' · IP: ' + escapeHtml(session.ipAddress) : '') +
        '<br>Последняя активность: ' + escapeHtml(formatSecurityDate(session.lastSeenAt)) +
        '</div>' +
        (!session.current ? '<button type="button" class="btn btn-outline" data-security-revoke="' + escapeHtml(session.id) +
          '" style="white-space:nowrap;margin-top:8px;">Завершить сессию</button>' : '');
    return '<article style="padding:14px;border:1px solid var(--border, rgba(255,255,255,.12));border-radius:12px;background:rgba(255,255,255,.025);">' +
      '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">' +
      '<div><div style="font-weight:600;">Сессия · вход ' + created + '</div>' + currentTag + rootTag + '</div></div>' +
      expires + clientsMarkup +
      '</article>';
  }).join('');
}


async function loadPasskeyStatus() {
  const panel = document.getElementById('passkeySecurityPanel');
  const status = document.getElementById('passkeySecurityStatus');
  const button = document.getElementById('passkeyRegisterBtn');
  const recoverButton = document.getElementById('passkeyRecoverBtn');
  const list = document.getElementById('passkeyList');
  if (!panel || !currentUser) return;
  panel.style.display = currentUser.isRootSession ? 'block' : 'none';
  if (!currentUser.isRootSession) return;
  try {
    const data = await apiRequest('/api/auth/passkeys/status');
    const passkeys = Array.isArray(data.passkeys) ? data.passkeys : [];
    if (recoverButton) recoverButton.style.display = Number(data.count || 0) > 0 ? '' : 'none';
    if (status) status.textContent = data.count
      ? 'Зарегистрировано ключей доступа: ' + data.count + '. Для каждого изменяющего действия требуется подтверждение.'
      : 'Windows Hello / FIDO2 не включён. Изменения и пополнения доступны без этого подтверждения.';
    if (button) button.textContent = data.count ? 'Добавить ещё один ключ доступа' : 'Зарегистрировать Windows Hello / FIDO2';
    if (list) list.innerHTML = passkeys.length ? passkeys.map(item => {
      const transports = Array.isArray(item.transports) && item.transports.length ? item.transports.join(', ') : 'не указан';
      const deviceType = item.deviceType === 'multiDevice' ? 'Синхронизируемый ключ' : 'Ключ одного устройства';
      const backup = item.backedUp ? ' · резервная копия доступна' : '';
      const created = escapeHtml(formatSecurityDate(item.createdAt));
      const lastUsed = item.lastUsedAt ? escapeHtml(formatSecurityDate(item.lastUsedAt)) : 'ещё не использовался';
      const id = encodeURIComponent(String(item.id || ''));
      const deleteButton = passkeys.length > 1
        ? '<button type="button" class="btn btn-outline" data-passkey-revoke="' + escapeHtml(id) + '" style="margin-top:9px;">Удалить этот ключ</button>'
        : '<p style="color:var(--text-muted);font-size:.76rem;margin:8px 0 0;">Последний ключ защищён от обычного удаления.</p>';
      return '<article style="padding:11px 12px;border:1px solid var(--border, rgba(255,255,255,.1));border-radius:9px;">' +
        '<strong>' + escapeHtml(item.label || 'Ключ доступа') + '</strong>' +
        '<div style="color:var(--text-muted);font-size:.76rem;margin-top:4px;">Добавлен: ' + created + '</div>' +
        '<div style="color:var(--text-muted);font-size:.76rem;margin-top:3px;">Последнее использование: ' + lastUsed + '</div>' +
        '<div style="color:var(--text-muted);font-size:.76rem;margin-top:3px;">' + escapeHtml(deviceType + backup + ' · транспорт: ' + transports) + '</div>' +
        deleteButton + '</article>';
    }).join('') : '<p class="empty-state">Ключи доступа пока не зарегистрированы.</p>';
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось проверить ключи доступа.';
    if (list) list.innerHTML = '<p class="empty-state">Не удалось загрузить список ключей.</p>';
  }
}

async function revokeAccountPasskey(encodedId, button) {
  const credentialId = decodeURIComponent(String(encodedId || ''));
  if (!credentialId || !window.confirm('Удалить выбранный ключ доступа? Для подтверждения потребуется Windows Hello / FIDO2. Последний ключ удалить нельзя.')) return;
  if (button) button.disabled = true;
  try {
    await apiRequest('/api/auth/passkeys/' + encodeURIComponent(credentialId), { method: 'DELETE' });
    showToast('Ключ доступа удалён.', 'success');
    await loadPasskeyStatus();
    await loadSecurityEvents();
  } catch (error) {
    if (button) button.disabled = false;
    showToast(error.message || 'Не удалось удалить ключ доступа.', 'error');
  }
}

async function registerAccountPasskey() {
  const button = document.getElementById('passkeyRegisterBtn');
  const status = document.getElementById('passkeySecurityStatus');
  if (!window.PublicKeyCredential || !navigator.credentials?.create) {
    showToast('Браузер не поддерживает регистрацию WebAuthn. Используйте актуальный браузер через localhost или HTTPS.', 'error');
    return;
  }
  const password = window.prompt('Введите текущий пароль аккаунта для регистрации ключа доступа:');
  if (password === null || !password) return;
  let totpCode = '';
  try {
    const currentStatus = await apiRequest('/api/auth/passkeys/status');
    if (currentStatus.totpEnabled) {
      totpCode = window.prompt('Введите код 2FA или один резервный код:') || '';
      if (!totpCode) throw new Error('Регистрация отменена: требуется подтверждение 2FA.');
    }
    if (button) button.disabled = true;
    if (status) status.textContent = 'Подготавливаем регистрацию ключа…';
    const challenge = await apiRequest('/api/auth/passkeys/register-options', {
      method: 'POST', body: JSON.stringify({ password, totpCode })
    });
    const credential = await navigator.credentials.create({ publicKey: preparePublicKeyOptions(challenge.options) });
    if (!credential) throw new Error('Регистрация ключа доступа отменена.');
    await apiRequest('/api/auth/passkeys/register-verify', {
      method: 'POST', body: JSON.stringify({ requestId: challenge.requestId, response: serializeWebAuthnCredential(credential) })
    });
    showToast('Ключ доступа зарегистрирован', 'success');
    await loadPasskeyStatus();
    await loadSecurityEvents();
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось зарегистрировать ключ доступа.';
    showToast(error.message || 'Не удалось зарегистрировать ключ доступа.', 'error');
  } finally {
    if (button) button.disabled = false;
  }
}


async function recoverAccountPasskeys() {
  const button = document.getElementById('passkeyRecoverBtn');
  const status = document.getElementById('passkeySecurityStatus');
  const password = window.prompt('Для восстановления введите текущий пароль аккаунта:');
  if (password === null || !password) return;
  if (button) button.disabled = true;
  try {
    const currentStatus = await apiRequest('/api/auth/passkeys/status');
    if (!Number(currentStatus.count || 0)) throw new Error('В аккаунте нет зарегистрированных ключей доступа для восстановления.');
    let totpCode = '';
    if (currentStatus.totpEnabled) {
      const enteredCode = window.prompt('Введите действующий код 2FA или один резервный код. Код будет использован однократно:');
      if (enteredCode === null || !enteredCode.trim()) return;
      totpCode = enteredCode.trim();
    }
    const confirmed = window.confirm('ВНИМАНИЕ: все зарегистрированные ключи доступа будут удалены, а все остальные сессии завершены. Текущий браузер останется корневым. Продолжить?');
    if (!confirmed) return;
    const result = await apiRequest('/api/auth/passkeys/recover', {
      method: 'POST',
      body: JSON.stringify({ password, totpCode })
    });
    if (status) status.textContent = 'Старые ключи удалены. Зарегистрируйте новый ключ Windows Hello / FIDO2.';
    showToast(result.message || 'Ключи доступа восстановлены. Зарегистрируйте новый ключ.', 'success');
    await loadPasskeyStatus();
    await loadSecuritySessions();
    await loadSecurityEvents();
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось восстановить ключи доступа.';
    showToast(error.message || 'Не удалось восстановить ключи доступа.', 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

async function loadSecurityNotifications() {
  const list = document.getElementById('securityNotificationsList');
  const status = document.getElementById('securityNotificationsStatus');
  const readButton = document.getElementById('securityNotificationsReadBtn');
  const badge = document.getElementById('securityNotificationsBadge');
  if (!list || !currentUser) return;
  try {
    const data = await apiRequest('/api/auth/security-notifications');
    const notifications = Array.isArray(data.notifications) ? data.notifications : [];
    const unread = Number(data.unreadCount || 0);
    if (status) status.textContent = unread ? 'Непрочитанных предупреждений: ' + unread : 'Новых предупреждений нет.';
    if (badge) { badge.textContent = unread ? String(unread) : ''; badge.style.display = unread ? 'inline-flex' : 'none'; }
    if (readButton) readButton.style.display = unread ? '' : 'none';
    list.innerHTML = notifications.length ? notifications.map(item => {
      const details = item.details || {};
      const reasons = [];
      if (details.newDevice) reasons.push('новый браузер');
      if (details.newNetwork) reasons.push('новая сеть / IP');
      const date = escapeHtml(formatSecurityDate(item.createdAt));
      const title = escapeHtml(item.title || 'Предупреждение безопасности');
      const message = escapeHtml(item.message || '');
      const context = reasons.length ? '<div style="font-size:.76rem;color:var(--text-muted);margin-top:5px;">Причина: ' + escapeHtml(reasons.join(', ')) + '</div>' : '';
      const state = item.readAt ? '' : '<span style="font-size:.7rem;color:#f5d9a0;margin-left:8px;">НОВОЕ</span>';
      const notificationId = Number(item.id);
      const markButton = !item.readAt && Number.isSafeInteger(notificationId) && notificationId > 0
        ? '<button type="button" class="btn btn-outline" data-security-notification-read="' + notificationId + '" style="margin-top:8px;padding:5px 9px;font-size:.76rem;">Прочитано</button>'
        : '';
      return '<article style="padding:11px 12px;border:1px solid var(--border, rgba(255,255,255,.1));border-radius:9px;' + (item.readAt ? 'opacity:.72;' : '') + '"><strong>' + title + state + '</strong><div style="font-size:.82rem;margin-top:5px;">' + message + '</div>' + context + '<div style="font-size:.74rem;color:var(--text-muted);margin-top:6px;">' + date + '</div>' + markButton + '</article>';
    }).join('') : '<p class="empty-state">Предупреждений безопасности пока нет.</p>';
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось загрузить предупреждения.';
    list.innerHTML = '<p class="empty-state">Не удалось загрузить предупреждения безопасности.</p>';
  }
}
async function handleSecurityNotificationClick(event) {
  const button = event.target.closest('button[data-security-notification-read]');
  if (!button) return;
  const notificationId = button.getAttribute('data-security-notification-read') || '';
  if (!/^\\d+$/.test(notificationId)) return;
  button.disabled = true;
  try {
    await apiRequest('/api/auth/security-notifications/' + notificationId + '/read', { method: 'POST' });
    await loadSecurityNotifications();
  } catch (error) {
    button.disabled = false;
    showToast(error.message || 'Не удалось отметить предупреждение прочитанным.', 'error');
  }
}

async function markSecurityNotificationsRead() {
  const button = document.getElementById('securityNotificationsReadBtn');
  if (button) button.disabled = true;
  try {
    await apiRequest('/api/auth/security-notifications/read-all', { method: 'POST' });
    await loadSecurityNotifications();
  } catch (error) { showToast(error.message || 'Не удалось отметить предупреждения прочитанными.', 'error'); }
  finally { if (button) button.disabled = false; }
}

async function loadSecurityEvents() {
  const list = document.getElementById('securityEventsList');
  const status = document.getElementById('securityEventsStatus');
  const button = document.getElementById('securityEventsRefreshBtn');
  if (!list || !currentUser) return;
  if (button) button.disabled = true;
  if (status) status.textContent = 'Загружаем историю безопасности…';
  try {
    const data = await apiRequest('/api/auth/security-events');
    const events = Array.isArray(data.events) ? data.events : [];
    const labels = { suspicious_login: 'Подозрительный вход', login_failed_2fa: 'Неудачная проверка 2FA', login_blocked: 'Новый вход заблокирован', passkey_revoked: 'Ключ доступа удалён', password_changed: 'Пароль изменён', profile_updated: 'Профиль обновлён', email_change_requested: 'Запрошена смена email', email_changed: 'Основной email изменён', backup_email_verified: 'Резервный email подтверждён', totp_enabled: '2FA включена', totp_disabled: '2FA отключена', login_lock_enabled: 'Новые входы запрещены', login_lock_disabled: 'Новые входы разрешены', account_registered: 'Аккаунт создан', login_succeeded: 'Успешный вход', login_succeeded_2fa: 'Успешный вход с 2FA', login_failed: 'Неудачная попытка входа', logout: 'Выход из аккаунта', session_revoked: 'Сессия завершена', passkey_registered: 'Зарегистрирован ключ доступа', passkeys_recovered: 'Ключи доступа восстановлены', root_action_passkey_verified: 'Подтверждено действие корневой сессии', root_action_passkey_failed: 'Неудачная проверка ключа доступа' };
    if (status) status.textContent = events.length ? 'Последние события безопасности: ' + events.length : 'Событий пока нет.';
    list.innerHTML = events.length ? events.map(event => {
      const label = labels[event.type] || 'Событие безопасности';
      const date = escapeHtml(formatSecurityDate(event.createdAt));
      const agent = event.userAgent ? '<div style="color:var(--text-muted);font-size:.76rem;margin-top:3px;overflow-wrap:anywhere;">' + escapeHtml(event.userAgent) + '</div>' : '';
      const fingerprint = event.ipFingerprint ? '<div style="color:var(--text-muted);font-size:.72rem;margin-top:3px;">Отпечаток IP: ' + escapeHtml(event.ipFingerprint) + '</div>' : '';
      return '<article style="padding:10px 12px;border:1px solid var(--border, rgba(255,255,255,.1));border-radius:9px;"><strong>' + escapeHtml(label) + '</strong><div style="color:var(--text-muted);font-size:.78rem;margin-top:4px;">' + date + '</div>' + agent + fingerprint + '</article>';
    }).join('') : '<p class="empty-state">История пока пуста.</p>';
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось загрузить историю безопасности.';
    list.innerHTML = '<p class="empty-state">Не удалось получить историю. Попробуйте обновить.</p>';
  } finally { if (button) button.disabled = false; }
}
async function loadSecuritySessions() {
  const list = document.getElementById('securitySessionsList');
  const status = document.getElementById('securitySessionsStatus');
  const refreshButton = document.getElementById('securityRefreshBtn');
  if (!list || !currentUser) return;
  if (refreshButton) refreshButton.disabled = true;
  if (status) status.textContent = 'Обновляем список устройств…';
  try {
    const data = await apiRequest('/api/auth/sessions');
    renderSecuritySessions(data);
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось загрузить список устройств.';
    list.innerHTML = '<p class="empty-state">Не удалось получить список сессий. Нажмите «Обновить».</p>';
  } finally {
    if (refreshButton) refreshButton.disabled = false;
  }
}

async function handleSecuritySessionListClick(event) {
  const button = event.target.closest('button[data-security-revoke]');
  if (!button) return;
  const sessionId = button.getAttribute('data-security-revoke') || '';
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return;
  const wasCurrentSession = securitySessionsCache.some(session => session.id === sessionId && session.current);
  const confirmation = button.hasAttribute('data-security-client')
    ? 'Завершить всю сессию, в которой обнаружено это браузерное подключение? Все браузеры с тем же токеном, включая текущий, потеряют доступ.'
    : 'Завершить эту сессию? Все браузеры, использующие её токен, потеряют доступ.';
  if (!window.confirm(confirmation)) return;
  button.disabled = true;
  try {
    await apiRequest('/api/auth/sessions/' + encodeURIComponent(sessionId), { method: 'DELETE' });
    if (wasCurrentSession) {
      await logout();
      return;
    }
    showToast('Сессия завершена. Все подключения с её токеном потеряли доступ.', 'success');
    await loadSecuritySessions();
  } catch (error) {
    button.disabled = false;
    showToast(error.message || 'Не удалось завершить сессию.', 'error');
  }
}

async function revokeOtherSecuritySessions() {
  const button = document.getElementById('securityRevokeOthersBtn');
  if (!window.confirm('Завершить все остальные сессии? Браузеры, использующие текущую сессию и её токен, останутся подключёнными.')) return;
  if (button) button.disabled = true;
  try {
    const result = await apiRequest('/api/auth/sessions/revoke-others', { method: 'POST' });
    showToast('Завершено других сессий: ' + Number(result.revoked || 0), 'success');
    await loadSecuritySessions();
  } catch (error) {
    if (button) button.disabled = false;
    showToast(error.message || 'Не удалось завершить остальные сессии.', 'error');
  }
}

window.showOrderHistory = async function(id) {
  try {
    const result = await apiRequest(`/api/orders/${encodeURIComponent(id)}/history`);
    const labels = {
      created: 'Заказ создан',
      paid: 'Оплата подтверждена',
      cancelled: 'Заказ отменён',
      usdt_sent: 'Токен отправлен',
      completed: 'Заявка выполнена'
    };
    const lines = (result.events || []).map(event => {
      const when = new Date(Number(event.createdAt)).toLocaleString();
      const action = labels[event.eventType] || event.eventType;
      const transition = event.fromStatus || event.toStatus
        ? ` (${event.fromStatus || '—'} → ${event.toStatus || '—'})`
        : '';
      const tx = event.details?.txHash ? `\nTX: ${event.details.txHash}` : '';
      return `${when} — ${action}${transition}${tx}`;
    });
    window.alert(lines.length ? `История заказа ${id}\n\n${lines.join('\n\n')}` : 'История пока пуста.');
  } catch (error) {
    showToast(error.message || 'Не удалось загрузить историю заказа', 'error');
  }
};

function renderMyOrders() {
  const container = document.getElementById('myOrdersList');
  if (!container) return;
  if (!currentUser) { container.innerHTML = '<p class="empty-state">Оформлять заказы можно без аккаунта. Войдите или зарегистрируйтесь, чтобы привязать гостевые заказы к профилю и видеть историю покупок.</p>'; return; }
  const statusRu = { new: 'Заявка принята', awaiting_payment: 'Ожидает оплату GRAM', paid: 'GRAM получен · ожидает выдачи', usdt_sent: 'Токен отправлен', completed: 'Выполнено', cancelled: 'Отменён' };
  // GET /api/orders is already scoped by immutable user_id (and the guest-order token).
  // Do not filter by mutable email: that would hide guest-linked orders from the account.
  const ownOrders = orders.filter(order => Number(order.sellerId) !== Number(currentUser.id));
  if (!ownOrders.length) { container.innerHTML = '<p class="empty-state">У вас пока нет заказов.</p>'; return; }
  container.innerHTML = `<div class="admin-table-wrap glass"><table class="admin-table"><thead><tr><th>Заказ</th><th>Товар</th><th>Сеть</th><th>Сумма TON / GRAM</th><th>Статус</th><th>История</th></tr></thead><tbody>${ownOrders.map(order => `<tr><td><code>${escapeHtml(order.id)}</code></td><td>${escapeHtml(order.productTitle || (order.type === 'usdt' ? 'USDT' : 'Крипто-заказ'))}${order.details ? `<br><small>${escapeHtml(order.details)}</small>` : ''}${order.aiProduct ? `<br><small>Модель: ${escapeHtml(order.aiModel || 'Не указана')}</small>` : ''}</td><td>${escapeHtml(depositNetworkLabel(order.network || '—'))}</td><td>${order.tonAmount ? `${formatTon(order.tonAmount)} ${order.type === 'escrow' ? 'TON' : 'GRAM'}` : (order.rubAmount ? `${formatPrice(order.rubAmount)} ₽` : '—')}</td><td>${statusRu[order.status] || escapeHtml(order.status)}</td><td><button class="btn btn-outline" style="padding:4px 8px;font-size:0.8rem;" data-bm-action="showOrderHistory" data-bm-id="${escapeHtml(order.id)}">Открыть</button>${order.aiProduct && order.status === 'completed' ? '<button type="button" class="btn btn-primary" style="padding:4px 8px;font-size:0.8rem;" data-ai-order-download="' + escapeHtml(order.id) + '">Скачать файл</button>' : ''}</td></tr>`).join('')}</tbody></table></div>`;
   container.querySelectorAll('[data-ai-order-download]').forEach(button => button.addEventListener('click', () => { const order = ownOrders.find(item => item.id === button.getAttribute('data-ai-order-download')); if (order) downloadAiProductFile({ id: order.productId, aiFileName: order.aiFileName || 'ai-product.txt' }); }));
}


// ===================== COMMUNITY SELLER WORKSPACE =====================
async function loadSellerWorkspace() {
  if (!currentUser) return;
  const status = document.getElementById('sellerListingsStatus');
  if (status) status.textContent = 'Загружаем ваши объявления…';
  try {
    const data = await apiRequest('/api/seller/products');
    sellerProducts = Array.isArray(data.products) ? data.products : [];
    sellerProfile = data.sellerProfile || null;
    renderSellerListings();
    renderSellerOrders();
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось загрузить объявления.';
    const list = document.getElementById('sellerListingsList');
    if (list) list.innerHTML = '<p class="empty-state">Не удалось загрузить ваши объявления.</p>';
  }
}
function renderSellerListings() {
  const list = document.getElementById('sellerListingsList');
  const status = document.getElementById('sellerListingsStatus');
  if (!list) return;
  if (!currentUser) { list.innerHTML = '<p class="empty-state">Войдите в аккаунт, чтобы продавать товары.</p>'; if (status) status.textContent = ''; return; }
  const limit=sellerProfile?.listingLimit;
  const level=sellerProfile?.levelLabel||'Новичок';
  if (status) status.textContent = 'Уровень: '+level+' · Объявлений: '+sellerProducts.length+' / '+(limit==null?'∞':limit)+
    (sellerProfile?.salesCount?' · Продаж: '+sellerProfile.salesCount:'')+
    (sellerProfile?.reviewCount?' · Рейтинг: '+Number(sellerProfile.averageRating).toFixed(1)+' ('+sellerProfile.reviewCount+')':'');
  const newButton=document.getElementById('sellerNewProductBtn');
  if(newButton){newButton.disabled=limit!=null&&sellerProducts.length>=limit;newButton.title=newButton.disabled?'Достигнут лимит уровня '+level:'';}
  if (!sellerProducts.length) {
    list.innerHTML = '<p class="empty-state">У вас пока нет объявлений. Нажмите «Добавить товар», чтобы выставить первый.</p>';
    return;
  }
  list.innerHTML = sellerProducts.map(product => {
    const editableTelegramService = ['stars', 'premium'].includes(product.special) && isAdmin;
    const protectedListing = product.category === 'crypto' || (Boolean(product.special) && !editableTelegramService);
    const price = editableTelegramService
      ? getSpecialListingPriceText(product)
      : (product.price > 0 ? formatPrice(product.price) + ' ₽' : 'Цена по запросу') + (Number(product.priceTon) > 0 ? ' · ' + formatListingGram(product.priceTon) + ' TON' : '');
    return `
      <article class="seller-listing">
        <div class="seller-listing-main">
          <div class="product-category">${escapeHtml(getCategoryName(product.category))}</div>
          <strong class="seller-listing-title">${getProductTitleMarkup(product, product.title, 'small')}</strong>
          <div class="seller-listing-meta">#${product.id} · ${price} · <span class="${product.active ? 'seller-state-active' : 'seller-state-hidden'}">${product.active ? 'Опубликовано' : 'Скрыто'}</span></div>
        </div>
        <div class="seller-listing-actions">
          ${protectedListing ? '<span class="form-hint">Управляется в админ-панели</span>' : `
            <button type="button" class="btn btn-outline" data-seller-edit="${product.id}">Изменить</button>
            <button type="button" class="btn btn-outline" data-seller-toggle="${product.id}">${product.active ? 'Скрыть' : 'Опубликовать'}</button>
            <button type="button" class="btn btn-outline" data-seller-delete="${product.id}">Удалить</button>
          `}
        </div>
      </article>`;
  }).join('');
}
function openSellerProductForm(product = null) {
  const wrap = document.getElementById('sellerProductFormWrap');
  const form = document.getElementById('sellerProductForm');
  if (!wrap || !form) return;
  editingSellerProductId = product ? Number(product.id) : null;
  document.getElementById('sellerProductFormTitle').textContent = product ? 'Редактировать объявление' : 'Новое объявление';
  document.getElementById('sellerProductTitle').value = product?.title || '';
  const sellerServiceBrand = ['stars','premium'].includes(product?.special) ? 'telegram' : (product?.serviceBrand || getProductServiceBrand(product) || '');
  document.getElementById('sellerProductServiceBrand').value = sellerServiceBrand;
  document.getElementById('sellerProductPrice').value = product?.price ?? '';
  document.getElementById('sellerProductPriceTon').value = product?.priceTon ?? '';
  document.getElementById('sellerProductCategory').value = product?.category || 'games';
  document.getElementById('sellerProductCategory').disabled = Boolean(product?.special);
  const premiumRub = product?.premiumPrices || PREMIUM_PRICES;
  const premiumGram = product?.premiumPricesGram || {};
  for (const months of [3, 6, 12, 24]) {
    const rubInput = document.getElementById('sellerPremiumRub' + months);
    const gramInput = document.getElementById('sellerPremiumGram' + months);
    if (rubInput) rubInput.value = premiumRub[months] ?? PREMIUM_PRICES[months];
    if (gramInput) gramInput.value = premiumGram[months] ?? '';
  }
  document.getElementById('sellerProductAiTariff').value = product?.aiTariff || 'FREE';
  document.getElementById('sellerProductAiModel').value = product?.aiModel || '';
  document.getElementById('sellerProductAiFile').value = '';
  document.getElementById('sellerProductAiFileStatus').textContent = product?.aiHasFile ? 'Загружен файл: ' + (product.aiFileName || 'текстовый файл') + ' · выберите новый файл, чтобы заменить его.' : 'Загрузите текстовый файл до 2 МБ. Для PRO/MAX продавец подтверждает получение оплаты вручную.';
  syncAiProductFields('seller');
  syncSellerTelegramFields(product);
  document.getElementById('sellerProductDescription').value = product?.description || '';
  sellerProductImages = getProductPhotos(product);
  const firstSellerImage = sellerProductImages[0] || '';
  document.getElementById('sellerProductImage').value = firstSellerImage && !firstSellerImage.startsWith('data:') ? firstSellerImage : '';
  document.getElementById('sellerProductImageFiles').value = '';
  renderProductImagePreviews('seller');
  document.getElementById('sellerProductActive').value = product ? String(product.active !== false) : 'true';
  wrap.hidden = false;
  wrap.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
function closeSellerProductForm() {
  const wrap = document.getElementById('sellerProductFormWrap');
  const form = document.getElementById('sellerProductForm');
  if (wrap) wrap.hidden = true;
  if (form) form.reset();
  editingSellerProductId = null;
  sellerProductImages = [];
  renderProductImagePreviews('seller');
}
async function saveSellerProduct(event) {
  event.preventDefault();
  const title = document.getElementById('sellerProductTitle').value.trim();
  const category = document.getElementById('sellerProductCategory').value;
  const existing = editingSellerProductId ? sellerProducts.find(item => Number(item.id) === editingSellerProductId) : null;
  const special = existing?.special || '';
  const serviceBrand = ['stars','premium'].includes(special) ? 'telegram' : (document.getElementById('sellerProductServiceBrand')?.value || '');
  const serviceTitle = getProductServiceBrandLabel(serviceBrand) || 'Другое';
  const isPremium = special === 'premium';
  const aiTariff = category === 'ai' ? document.getElementById('sellerProductAiTariff').value : '';
  const aiModel = category === 'ai' ? document.getElementById('sellerProductAiModel').value.trim() : '';
  let price = category === 'ai' && aiTariff === 'FREE' ? 0 : Number(document.getElementById('sellerProductPrice').value);
  let priceTon = null;
  const priceTonRaw = document.getElementById('sellerProductPriceTon').value.trim();
  if (!isPremium && priceTonRaw !== '') priceTon = Number(priceTonRaw);
  let premiumPrices = null;
  let premiumPricesGram = null;
  if (isPremium) {
    premiumPrices = {};
    premiumPricesGram = {};
    for (const months of [3, 6, 12, 24]) {
      const rubValue = Number(document.getElementById('sellerPremiumRub' + months).value);
      const gramRaw = document.getElementById('sellerPremiumGram' + months).value.trim();
      const gramValue = gramRaw === '' ? null : Number(gramRaw);
      if (!Number.isFinite(rubValue) || rubValue <= 0 || rubValue > 1_000_000_000 || !hasAtMostTwoDecimals(rubValue)) {
        showToast('Укажите цену в рублях для каждого срока Premium (до сотых).', 'error');
        return;
      }
      if (gramValue !== null && (!Number.isFinite(gramValue) || gramValue <= 0 || gramValue > 1_000_000_000 || !hasAtMostTwoDecimals(gramValue))) {
        showToast('Цена Premium в GRAM должна быть положительной и указана до сотых.', 'error');
        return;
      }
      premiumPrices[months] = Math.round(rubValue * 100) / 100;
      premiumPricesGram[months] = gramValue === null ? null : Math.round(gramValue * 100) / 100;
    }
    price = Math.min(...Object.values(premiumPrices));
  }
  const description = document.getElementById('sellerProductDescription').value.trim();
  let images = [...sellerProductImages];
  const imageUrl = document.getElementById('sellerProductImage').value.trim();
  if (imageUrl) { if (images.length) images[0] = imageUrl; else images.push(imageUrl); }
  images = images.slice(0, 3);
  const image = images[0] || '';
  const active = document.getElementById('sellerProductActive').value === 'true';
  if (!title || title.length > 120 || !serviceTitle || serviceTitle.length > 80 || !Number.isFinite(price) || price < 0 || price > 1_000_000_000 || !hasAtMostTwoDecimals(price)) {
    showToast('Проверьте название и цену товара: точность — до сотых.', 'error');
    return;
  }
  if (priceTon !== null && (!Number.isFinite(priceTon) || priceTon < 0 || priceTon > 1_000_000_000 || !hasAtMostTwoDecimals(priceTon))) {
    showToast('Цена в GRAM должна быть указана до сотых.', 'error');
    return;
  }
  if (special === 'stars' && price <= 0) { showToast('Цена одной Telegram Star должна быть больше нуля.', 'error'); return; }
  if (image && !isAllowedProductImageSource(image)) {
    showToast('Вставьте или загрузите фото либо укажите ссылку http:// или https://.', 'error');
    return;
  }
  if (category === 'ai' && !aiModel) { showToast('Укажите модель ИИ, для которой предназначен продукт.', 'error'); return; }
  if (category === 'ai' && aiModel.length > 80) { showToast('Название модели должно быть не длиннее 80 символов.', 'error'); return; }
  if (category === 'ai' && !['FREE', 'PRO', 'MAX'].includes(aiTariff)) { showToast('Выберите тариф FREE, PRO или MAX.', 'error'); return; }
  if (category === 'ai' && aiTariff !== 'FREE' && price <= 0) { showToast('Для PRO/MAX укажите цену больше 0 ₽.', 'error'); return; }
  const product = {
    ...(existing || {}), title, serviceTitle, serviceBrand, price, priceTon, category,
    ...(category === 'ai' ? { aiTariff, aiModel } : {}),
    ...(isPremium ? { premiumPrices, premiumPricesGram } : {}),
    description, image, images, active
  };
  const button = document.getElementById('sellerProductSaveBtn');
  if (button) button.disabled = true;
  try {
    const endpoint = editingSellerProductId ? '/api/products/' + editingSellerProductId : '/api/products';
    const aiFile = category === 'ai' ? await readAiUploadFromInput('sellerProductAiFile') : null;
    await apiRequest(endpoint, { method: editingSellerProductId ? 'PUT' : 'POST', body: JSON.stringify({ product, ...(aiFile ? { aiFile } : {}) }) });
    showToast(editingSellerProductId ? 'Объявление обновлено' : 'Товар опубликован', 'success');
    closeSellerProductForm();
    await loadSellerWorkspace();
    await refreshProducts();
  } catch (error) {
    showToast(error.message || 'Не удалось сохранить объявление.', 'error');
  } finally { if (button) button.disabled = false; }
}
async function handleSellerListingClick(event) {
  const button = event.target.closest('button[data-seller-edit],button[data-seller-toggle],button[data-seller-delete]');
  if (!button) return;
  const id = Number(button.getAttribute('data-seller-edit') || button.getAttribute('data-seller-toggle') || button.getAttribute('data-seller-delete'));
  if (!Number.isSafeInteger(id) || id < 1) return;
  const product = sellerProducts.find(item => Number(item.id) === id);
  if (!product) return;
  if (button.hasAttribute('data-seller-edit')) { openSellerProductForm(product); return; }
  if (button.hasAttribute('data-seller-delete')) {
    if (!window.confirm('Удалить объявление «' + product.title + '»?')) return;
    button.disabled = true;
    try {
      await apiRequest('/api/products/' + id, { method: 'DELETE' });
      await loadSellerWorkspace();
      await refreshProducts();
      showToast('Объявление удалено', 'success');
    } catch (error) { showToast(error.message || 'Не удалось удалить объявление.', 'error'); button.disabled = false; }
    return;
  }
  button.disabled = true;
  try {
    await apiRequest('/api/products/' + id, { method: 'PUT', body: JSON.stringify({ product: { ...product, active: !product.active } }) });
    await loadSellerWorkspace();
    await refreshProducts();
  } catch (error) { showToast(error.message || 'Не удалось изменить публикацию.', 'error'); button.disabled = false; }
}
function renderSellerOrders() {
  const list = document.getElementById('sellerOrdersList');
  if (!list) return;
  if (!currentUser) { list.innerHTML = '<p class="empty-state">Войдите в аккаунт, чтобы получать заявки.</p>'; return; }
  const incoming = orders.filter(order => Number(order.sellerId) === Number(currentUser.id));
  if (!incoming.length) { list.innerHTML = '<p class="empty-state">Заявок по вашим объявлениям пока нет.</p>'; return; }
  const states = { new: 'Новая заявка', completed: 'Выполнено', cancelled: 'Отменено' };
  list.innerHTML = incoming.map(order => `
    <article class="seller-order">
      <div class="seller-order-head"><strong>${escapeHtml(order.productTitle || 'Объявление')}</strong><span>${escapeHtml(states[order.status] || escapeHtml(order.status))}</span></div>
      <div class="seller-listing-meta">Заказ ${escapeHtml(order.id)} · ${new Date(Number(order.createdAt)).toLocaleString()}</div>
      <div class="seller-order-contact">Контакт покупателя: <strong>${escapeHtml(order.buyerContact || 'Не указан')}</strong></div>
      ${order.details ? `<p>${escapeHtml(order.details)}</p>` : ''}
      ${order.aiProduct ? '<div class="seller-listing-meta">Модель ИИ: <strong>' + escapeHtml(order.aiModel || 'Не указана') + '</strong></div>' : ''}
      ${order.aiProduct && order.status === 'new' ? '<p class="ai-product-notice">Не завершайте заказ, пока не получите оплату. После подтверждения покупатель сможет скачать файл.</p>' : ''}
      ${order.buyerUserId ? `<div class="seller-listing-meta">ID покупателя: ${Number(order.buyerUserId)}</div>` : '<div class="seller-listing-meta">Покупатель без аккаунта</div>'}
      <div class="seller-listing-actions">
        <button type="button" class="btn btn-outline" data-bm-action="showOrderHistory" data-bm-id="${escapeHtml(order.id)}">История</button>
        ${order.status === 'new' ? `<button type="button" class="btn btn-primary" data-seller-order-complete="${escapeHtml(order.id)}">${order.aiProduct ? 'Подтвердить оплату и открыть скачивание' : 'Отметить выполненным'}</button>` : ''}
      </div>
    </article>`);
  list.querySelectorAll('[data-seller-order-complete]').forEach(button => button.addEventListener('click', async () => {
    const id = button.getAttribute('data-seller-order-complete');
    button.disabled = true;
    try {
      await apiRequest('/api/orders/' + encodeURIComponent(id) + '/complete', { method: 'POST', body: '{}' });
      await loadOrders();
      showToast('Заявка отмечена выполненной', 'success');
    } catch (error) { showToast(error.message || 'Не удалось завершить заявку.', 'error'); button.disabled = false; }
  }));
}

// ===================== PRODUCT REVIEWS =====================
function reviewStars(rating){
 const n=Math.max(0,Math.min(5,Number(rating)||0));
 return '<span class="review-stars" aria-label="'+n+' из 5">'+'★'.repeat(n)+'<span>'+'☆'.repeat(5-n)+'</span></span>';
}
function reviewTextHtml(value){
 return escapeHtml(String(value||'')).replace(/(https?:\/\/[^\s<]+)/g,'<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
}
async function loadProductReviews(productId){
 activeReviewProductId=Number(productId);const root=document.getElementById('productReviews');if(!root)return;
 root.innerHTML='<p class="seller-help">Загружаем отзывы…</p>';
 try{const data=await apiRequest('/api/products/'+productId+'/reviews');if(activeReviewProductId===Number(productId))renderProductReviews(productId,data);}
 catch{if(activeReviewProductId===Number(productId))root.innerHTML='<p class="seller-help">Не удалось загрузить отзывы.</p>';}
}
function renderProductReviews(productId,data){
 const root=document.getElementById('productReviews');if(!root)return;
 const summary=data.summary||{count:0,average:0};
 const cards=(data.reviews||[]).map(r=>{
  const media=(r.attachments||[]).map(f=>f.type.startsWith('video/')
   ?'<video class="review-media" controls preload="metadata" src="'+escapeHtml(f.url)+'"></video>'
   :'<a href="'+escapeHtml(f.url)+'" target="_blank" rel="noopener noreferrer"><img class="review-media" loading="lazy" src="'+escapeHtml(f.url)+'" alt="'+escapeHtml(f.name)+'"></a>').join('');
  return '<article class="review-card"><div class="review-card-head"><strong>User #'+Number(r.userId)+'</strong>'+reviewStars(r.rating)+'<time>'+new Date(Number(r.createdAt)).toLocaleDateString()+'</time></div>'+
   (r.body?'<p class="review-body">'+reviewTextHtml(r.body)+'</p>':'')+(media?'<div class="review-media-grid">'+media+'</div>':'')+'</article>';
 }).join('');
 const form=data.canReview?'<form id="productReviewForm" class="review-form"><h4>Оставить отзыв о покупке</h4>'+
  '<label for="reviewRating">Ваша оценка</label><select id="reviewRating" required><option value="5">★★★★★ — Отлично</option><option value="4">★★★★☆ — Хорошо</option><option value="3">★★★☆☆ — Нормально</option><option value="2">★★☆☆☆ — Плохо</option><option value="1">★☆☆☆☆ — Ужасно</option></select>'+
  '<label for="reviewText">Текст и ссылки</label><textarea id="reviewText" maxlength="3000" rows="4" placeholder="Расскажите о покупке…"></textarea>'+
  '<label for="reviewFiles">До 5 фото или одно видео MP4 до 30 секунд</label><input id="reviewFiles" type="file" accept="image/jpeg,image/png,image/gif,image/webp,video/mp4" multiple>'+
  '<p class="seller-help">До 4 МБ на фото, до 24 МБ на видео. В одном отзыве — фото или видео.</p><button class="btn btn-primary" type="submit" id="reviewSubmitBtn">Опубликовать отзыв</button></form>'
  :'<p class="review-gate">'+escapeHtml(data.reason||'Отзыв пока недоступен.')+'</p>';
 root.innerHTML='<section class="product-reviews-section"><div class="review-section-head"><h3>Отзывы покупателей</h3><div>'+
  (summary.count?reviewStars(Math.round(Number(summary.average)))+' <strong>'+Number(summary.average).toFixed(1)+'/5</strong>':'Пока нет отзывов')+
  ' <span class="seller-help">('+Number(summary.count)+')</span></div></div>'+form+
  '<div class="review-list">'+(cards||'<p class="seller-help">Пока нет отзывов.</p>')+'</div></section>';
 document.getElementById('productReviewForm')?.addEventListener('submit',e=>submitProductReview(e,productId));
 document.getElementById('reviewFiles')?.addEventListener('change',e=>{
  const files=[...e.target.files],ok=files.length<=5&&(files.every(f=>f.type.startsWith('image/'))||(files.length===1&&files[0].type==='video/mp4'));
  if(!ok){e.target.value='';showToast('Выберите до 5 фото или одно MP4-видео.','error');return;}
  if(files.some(f=>f.size>(f.type==='video/mp4'?24:4)*1024*1024)){e.target.value='';showToast('Файл превышает допустимый размер.','error');}
 });
}
function fileAsDataUrl(file){
 return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve({name:file.name,type:file.type,data:reader.result});reader.onerror=()=>reject(new Error('Не удалось прочитать файл '+file.name));reader.readAsDataURL(file);});
}
async function submitProductReview(event,productId){
 event.preventDefault();const button=document.getElementById('reviewSubmitBtn'),files=[...(document.getElementById('reviewFiles')?.files||[])];if(button)button.disabled=true;
 try{
  const attachments=await Promise.all(files.map(fileAsDataUrl));
  await apiRequest('/api/products/'+productId+'/reviews',{method:'POST',body:JSON.stringify({rating:Number(document.getElementById('reviewRating').value),text:document.getElementById('reviewText').value,attachments})});
  showToast('Отзыв опубликован','success');await loadProductReviews(productId);
 }catch(e){showToast(e.message||'Не удалось опубликовать отзыв','error');if(button)button.disabled=false;}
}

// ===================== ADMIN =====================
let adminInfoPages = [];
let adminFinanceSnapshot = null;

function infoPageSectionsToEditorText(sections) {
  return (Array.isArray(sections) ? sections : []).map(section => {
    const parts = [];
    if (section.heading) parts.push('## ' + section.heading);
    for (const paragraph of Array.isArray(section.paragraphs) ? section.paragraphs : []) parts.push(paragraph);
    for (const bullet of Array.isArray(section.bullets) ? section.bullets : []) parts.push('- ' + bullet);
    return parts.join('\n\n');
  }).join('\n\n');
}

function infoPageEditorTextToSections(value) {
  const sections = [];
  let current = null;
  let paragraphLines = [];
  const ensureSection = () => {
    if (!current) current = { heading: '', paragraphs: [], bullets: [] };
  };
  const flushParagraph = () => {
    if (!paragraphLines.length) return;
    ensureSection();
    current.paragraphs.push(paragraphLines.join('\n').trim());
    paragraphLines = [];
  };
  const flushSection = () => {
    flushParagraph();
    if (current && (current.heading || current.paragraphs.length || current.bullets.length)) sections.push(current);
    current = null;
  };

  for (const rawLine of String(value || '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim();
    const heading = line.match(/^##\s+(.+)$/);
    if (heading) {
      flushSection();
      current = { heading: heading[1].trim(), paragraphs: [], bullets: [] };
      continue;
    }
    const bullet = line.match(/^[-*]\s+(.+)$/);
    if (bullet) {
      flushParagraph();
      ensureSection();
      current.bullets.push(bullet[1].trim());
      continue;
    }
    if (!line) {
      flushParagraph();
      continue;
    }
    ensureSection();
    paragraphLines.push(line);
  }
  flushSection();
  return sections;
}

function renderAdminInfoPageEditor(slug) {
  const page = adminInfoPages.find(item => item.slug === slug);
  if (!page) return;
  const title = document.getElementById('adminInfoPageTitle');
  const intro = document.getElementById('adminInfoPageIntro');
  const content = document.getElementById('adminInfoPageContent');
  const meta = document.getElementById('adminInfoPageMeta');
  if (title) title.value = page.title || '';
  if (intro) intro.value = page.intro || '';
  if (content) content.value = infoPageSectionsToEditorText(page.sections);
  if (meta) meta.textContent = page.category + ' · /' + page.slug +
    (page.updatedAt ? ' · Изменено: ' + new Date(page.updatedAt).toLocaleString('ru-RU') : '');
}

async function loadAdminFinance() {
  const status=document.getElementById('adminFinanceStatus');
  if(status)status.textContent='Загружаем финансовые показатели…';
  try {
    const result=await apiRequest('/api/admin/finance');
    adminFinanceSnapshot=result;
    renderAdminFinance(result);
    if(status)status.textContent='Данные обновлены. Уникальные посетители — оценка по дневному сетевому отпечатку; просмотры страниц считаются отдельно.';
  } catch(error) {
    if(status)status.textContent=error.message||'Не удалось загрузить финансовую статистику.';
    showToast(error.message||'Не удалось загрузить финансовую статистику.','error');
  }
}

function renderAdminFinance(data) {
  const root=document.getElementById('adminFinanceMetrics'),chart=document.getElementById('adminFinanceChart');
  const traffic=document.getElementById('adminFinanceTraffic'),body=document.getElementById('adminFinanceEntriesBody');
  if(!root)return;
  const m=data?.metrics||{};
  const money=value=>formatPrice(Number(value)||0)+' ₽';
  const cards=[
    ['Оборот эскроу',money(m.turnoverRub),'Завершённые эскроу-сделки, в RUB'],
    ['Оборот в GRAM',(Number(m.turnoverGram)||0).toLocaleString('ru-RU',{maximumFractionDigits:6})+' GRAM','Завершённые крипто-заказы и операции USDT'],
    ['Объём обмена USDT','$'+(Number(m.turnoverUsd)||0).toLocaleString('en-US'),'Выполненные операции обмена USDT'],
    ['Завершённые сделки',String(Number(m.completedDeals)||0),'Эскроу, выполненные заявки, крипто- и USDT-заказы'],
    ['Комиссии',money(m.commissionRub),'Начислено площадке · 3%'],
    ['Пожертвования',money(m.donationsRub),'Подтверждённые записи'],
    ['Реклама',money(m.advertisingRub),'Подтверждённые оплаты размещений'],
    ['Возвраты',money(m.refundsRub),'Учтённые выплаты покупателям'],
    ['Расходы',money(m.expensesRub),'Серверы, хранение и другие затраты'],
    ['Чистый результат',money(m.netRub),'Доходы минус возвраты и расходы']
  ];
  root.innerHTML=cards.map(([label,value,note])=>'<article class="stat-card glass"><div class="stat-value">'+escapeHtml(value)+'</div><div class="stat-label">'+escapeHtml(label)+'</div><small style="display:block;color:var(--text-muted);margin-top:5px;">'+escapeHtml(note)+'</small></article>').join('');
  if(traffic)traffic.innerHTML=[
    ['Уникальные посетители сегодня',Number(m.visitorsToday)||0],
    ['Сессии сегодня',Number(m.sessionsToday)||0],
    ['Просмотры страниц сегодня',Number(m.pageViewsToday)||0],
    ['Сессии за 30 дней',Number(m.sessions30)||0],
    ['Просмотры страниц за 30 дней',Number(m.pageViews30)||0],
    ['Активные рекламные объявления',Number(m.activeAds)||0]
  ].map(([label,value])=>'<div class="finance-traffic-item"><strong>'+escapeHtml(String(value))+'</strong><span>'+escapeHtml(label)+'</span></div>').join('');
  const trafficChart=document.getElementById('adminFinanceTrafficChart');
  if(trafficChart){
    const rows=Array.isArray(data?.chart)?data.chart:[];
    const maxTraffic=Math.max(1,...rows.map(day=>Math.max(Number(day.pageViews)||0,Number(day.visitors)||0)));
    trafficChart.innerHTML=rows.map(day=>{
      const pageViews=Number(day.pageViews)||0,visitors=Number(day.visitors)||0;
      const h1=Math.max(1,Math.round(pageViews/maxTraffic*116)),h2=Math.max(1,Math.round(visitors/maxTraffic*116));
      const date=String(day.date||'').slice(5).split('-').reverse().join('.');
      return '<div class="finance-chart-day" title="'+escapeHtml(day.date+' · просмотры '+pageViews+' · посетители '+visitors)+'">'+
        '<div class="finance-chart-bars"><span class="finance-chart-pageviews" style="height:'+h1+'px"></span><span class="finance-chart-visitors" style="height:'+h2+'px"></span></div>'+
        '<small>'+escapeHtml(date)+'</small></div>';
    }).join('');
  }
  if(chart){
    const rows=Array.isArray(data?.chart)?data.chart:[];
    const max=Math.max(1,...rows.map(day=>Math.max(Number(day.turnoverRub)||0,(Number(day.commissionRub)||0)+(Number(day.donationsRub)||0)+(Number(day.advertisingRub)||0))));
    chart.innerHTML=rows.map(day=>{
      const turnover=Number(day.turnoverRub)||0,revenue=(Number(day.commissionRub)||0)+(Number(day.donationsRub)||0)+(Number(day.advertisingRub)||0);
      const h1=Math.max(1,Math.round(turnover/max*116)),h2=Math.max(1,Math.round(revenue/max*116));
      const date=String(day.date||'').slice(5).split('-').reverse().join('.');
      return '<div class="finance-chart-day" title="'+escapeHtml(day.date+' · оборот '+money(turnover)+' · доход '+money(revenue)+' · посетители '+Number(day.visitors||0))+'">'+
        '<div class="finance-chart-bars"><span class="finance-chart-turnover" style="height:'+h1+'px"></span><span class="finance-chart-revenue" style="height:'+h2+'px"></span></div>'+
        '<small>'+escapeHtml(date)+'</small></div>';
    }).join('');
  }
  if(body){
    const labels={commission:'Комиссия',donation:'Пожертвование',advertising:'Реклама',refund:'Возврат',expense:'Расход'};
    const rows=Array.isArray(data?.entries)?data.entries:[];
    body.innerHTML=rows.length?rows.map(row=>{
      const negative=['expense','refund'].includes(row.entryType);
      return '<tr><td>'+escapeHtml(new Date(Number(row.createdAt)).toLocaleString('ru-RU'))+'</td><td>'+escapeHtml(labels[row.entryType]||row.entryType)+'</td><td>'+escapeHtml(row.description||'—')+'</td><td><strong>'+(negative?'−':'+')+escapeHtml(money(row.amountRub))+'</strong></td><td><code>'+escapeHtml(row.referenceId||'')+'</code></td></tr>';
    }).join(''):'<tr><td colspan="5">Финансовых записей пока нет.</td></tr>';
  }
}

async function saveAdminFinanceEntry(event) {
  event.preventDefault();
  const form=document.getElementById('adminFinanceEntryForm');
  const button=document.getElementById('adminFinanceEntrySaveBtn');
  const status=document.getElementById('adminFinanceStatus');
  const payload={
    type:document.getElementById('adminFinanceEntryType')?.value||'',
    amount:String(document.getElementById('adminFinanceEntryAmount')?.value||'').trim(),
    description:String(document.getElementById('adminFinanceEntryDescription')?.value||'').trim()
  };
  if(button)button.disabled=true;
  try{
    await apiRequest('/api/admin/finance/entries',{method:'POST',body:JSON.stringify(payload)});
    form?.reset();
    showToast('Финансовая запись добавлена.','success');
    await loadAdminFinance();
  }catch(error){
    if(status)status.textContent=error.message||'Не удалось добавить финансовую запись.';
    showToast(error.message||'Не удалось добавить финансовую запись.','error');
  }finally{if(button)button.disabled=false;}
}

async function loadAdminInfoPages() {
  const status = document.getElementById('adminInfoPagesStatus');
  const select = document.getElementById('adminInfoPageSelect');
  if (status) status.textContent = 'Загрузка справочных страниц…';
  try {
    const result = await apiRequest('/api/admin/info-pages');
    adminInfoPages = Array.isArray(result.pages) ? result.pages : [];
    const selectedSlug = select?.value || '';
    if (select) {
      select.innerHTML = adminInfoPages.map(page =>
        '<option value="' + escapeHtml(page.slug) + '">' +
        escapeHtml(page.category + ' · ' + page.title) + '</option>'
      ).join('');
      const nextSlug = adminInfoPages.some(page => page.slug === selectedSlug)
        ? selectedSlug : (adminInfoPages[0]?.slug || '');
      select.value = nextSlug;
      renderAdminInfoPageEditor(nextSlug);
    }
    if (status) status.textContent = 'Доступно страниц: ' + adminInfoPages.length + '. Изменения сохраняются в базе сайта.';
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось загрузить справочные страницы.';
    showToast(error.message || 'Не удалось загрузить справочные страницы.', 'error');
  }
}

async function saveAdminInfoPage(event) {
  event.preventDefault();
  const select = document.getElementById('adminInfoPageSelect');
  const status = document.getElementById('adminInfoPagesStatus');
  const button = document.getElementById('adminInfoPageSaveBtn');
  const slug = String(select?.value || '');
  if (!slug) {
    showToast('Сначала выберите справочную страницу.', 'error');
    return;
  }
  const payload = {
    title: document.getElementById('adminInfoPageTitle')?.value || '',
    intro: document.getElementById('adminInfoPageIntro')?.value || '',
    sections: infoPageEditorTextToSections(document.getElementById('adminInfoPageContent')?.value || '')
  };
  if (!payload.sections.length) {
    showToast('Добавьте хотя бы один раздел или абзац.', 'error');
    return;
  }
  if (button) button.disabled = true;
  if (status) status.textContent = 'Сохраняем страницу…';
  try {
    const result = await apiRequest('/api/admin/info-pages/' + encodeURIComponent(slug), {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
    const index = adminInfoPages.findIndex(page => page.slug === slug);
    if (index >= 0) adminInfoPages[index] = result.page;
    const option = select.options[select.selectedIndex];
    if (option) option.textContent = result.page.category + ' · ' + result.page.title;
    renderAdminInfoPageEditor(slug);
    if (status) status.textContent = 'Страница сохранена. Изменения уже доступны посетителям.';
    showToast('Справочная страница сохранена.', 'success');
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось сохранить страницу.';
    showToast(error.message || 'Не удалось сохранить страницу.', 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

function setupAdmin() {
  document.getElementById('refreshAdminFinanceBtn')?.addEventListener('click', loadAdminFinance);
  document.getElementById('adminFinanceEntryForm')?.addEventListener('submit', saveAdminFinanceEntry);
  document.getElementById('refreshAdminUsersBtn')?.addEventListener('click', loadAdminUsers);
  document.getElementById('adminUsersTableBody')?.addEventListener('click', handleAdminUserAction);
  document.getElementById('refreshAdminAuditBtn')?.addEventListener('click', () => loadAdminAudit(true));
  document.getElementById('refreshAdminAdsBtn')?.addEventListener('click', loadAdminAds);
  document.getElementById('refreshAdminInfoPagesBtn')?.addEventListener('click', loadAdminInfoPages);
  document.getElementById('adminInfoPageSelect')?.addEventListener('change', event => renderAdminInfoPageEditor(event.target.value));
  document.getElementById('adminInfoPageForm')?.addEventListener('submit', saveAdminInfoPage);
  const adminAdForm = document.getElementById('adminAdForm');
  adminAdForm?.addEventListener('submit', saveAdminAd);
  // Keep clipboard paste working in every text field of the ad editor.
  // Insert plain text at the caret (or replace the selected text), just like a native input.
  adminAdForm?.addEventListener('paste', event => {
    const field = event.target;
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
    if (field.disabled || field.readOnly || ['hidden', 'checkbox', 'radio', 'file', 'button', 'submit', 'reset'].includes(field.type)) return;
    const clipboard = event.clipboardData;
    const pastedText = String(clipboard?.getData('text/plain') || clipboard?.getData('text') || '');
    if (!pastedText) return;
    event.preventDefault();
    const text = field.type === 'url' ? pastedText.trim() : pastedText;
    if (field.type === 'number') {
      field.value = text.trim();
    } else {
      const start = Number.isInteger(field.selectionStart) ? field.selectionStart : field.value.length;
      const end = Number.isInteger(field.selectionEnd) ? field.selectionEnd : field.value.length;
      if (typeof field.setRangeText === 'function') {
        field.setRangeText(text, start, end, 'end');
      } else {
        field.value = field.value.slice(0, start) + text + field.value.slice(end);
      }
    }
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  });
  document.getElementById('adminAdCancelBtn')?.addEventListener('click', resetAdminAdForm);
  document.getElementById('adminAdsTableBody')?.addEventListener('click', handleAdminAdAction);
  document.getElementById('refreshAdminDepositsBtn')?.addEventListener('click', () => loadAdminDeposits(true));
  document.getElementById('adminDepositsMoreBtn')?.addEventListener('click', () => loadAdminDeposits(false));
  ['adminDepositPeriod','adminDepositState','adminDepositNetwork'].forEach(id => document.getElementById(id)?.addEventListener('change', () => loadAdminDeposits(true)));
  document.getElementById('adminAuditMoreBtn')?.addEventListener('click', () => loadAdminAudit(false));
  document.getElementById('adminGoAccountBtn')?.addEventListener('click', () => navigateTo('account'));
  document.getElementById('logoutBtn').addEventListener('click', logout);
  document.getElementById('btnNewProduct').addEventListener('click', () => openForm());
  document.getElementById('cancelFormBtn').addEventListener('click', closeForm);
  document.getElementById('productForm').addEventListener('submit', saveProduct);
  document.getElementById('productForm').addEventListener('paste', event => handleProductImagePaste(event, 'admin'));
  document.getElementById('imagePreview')?.addEventListener('click', handleProductPhotoRemove);
  document.querySelectorAll('[data-admin-premium-rub]').forEach(input => input.addEventListener('input', updateAdminPremiumBasePrice));
  const categorySelect = document.getElementById('productCategory');
  if (categorySelect) categorySelect.addEventListener('change', () => { syncCryptoNetworkVisibility(); syncAiProductFields('admin'); syncAdminTelegramFields(); });
  document.getElementById('productAiTariff')?.addEventListener('change', () => syncAiProductFields('admin'));
  document.getElementById('productAiFile')?.addEventListener('change', () => validateAiFileSelection('productAiFile', 'productAiFileStatus'));
  document.getElementById('btnExport').addEventListener('click', exportJSON);
  document.getElementById('btnImport').addEventListener('click', () => document.getElementById('importFile').click());
  document.getElementById('importFile').addEventListener('change', importJSON);

  // Image upload
  document.getElementById('productImageFile').addEventListener('change', handleImageUpload);
  document.getElementById('clearImageBtn').addEventListener('click', clearImage);
  document.getElementById('productImage').addEventListener('input', handleImageUrlInput);

  const tonInput = document.getElementById('tonPaymentAddress');
  const tonSave = document.getElementById('saveTonAddressBtn');
  if (tonInput) tonInput.value = getTonAddress();
  if (tonSave) {
    tonSave.addEventListener('click', async () => {
      const addr = (document.getElementById('tonPaymentAddress').value || '').trim();
      if (!isValidAddressForNetwork(addr, 'TON')) {
        showToast('Введите GRAM-адрес в формате UQ… / EQ… или 0:…', 'error');
        return;
      }
      settings.tonAddress = addr;
      settings.depositWallets = (settings.depositWallets || []).map(wallet => wallet.network === 'TON' && ['GRAM','TON'].includes(wallet.asset) ? { ...wallet, address: addr } : wallet);
      try { await saveSettings(); } catch (error) { showToast(error.message, 'error'); return; }
      const ok = document.getElementById('tonAddressSaved');
      if (ok) {
        ok.style.display = 'inline';
        setTimeout(() => { ok.style.display = 'none'; }, 2000);
      }
      showToast('Адрес оплаты сохранён', 'success');
    });
  }

  const officialDepositTokens = {
    'TON:USDT': ['EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs', 6],
    'SOL:USDT': ['Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', 6],
    'SOL:USDC': ['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 6],
    'TRX:USDT': ['TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 6],
    'ETH:USDT': ['0xdac17f958d2ee523a2206206994597c13d831ec7', 6],
    'ETH:USDC': ['0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 6],
    'BASE:USDC': ['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 6]
  };
  const syncDepositTokenConfig = () => {
    const network = document.getElementById('depositWalletNetwork')?.value || '';
    const asset = document.getElementById('depositWalletAsset')?.value || '';
    const box = document.getElementById('depositTokenConfig');
    const needsToken = !!officialDepositTokens[network + ':' + asset];
    if (box) box.style.display = needsToken ? 'grid' : 'none';
    const label = document.querySelector('label[for="depositWalletTokenAddress"]');
    const input = document.getElementById('depositWalletTokenAddress');
    if (label) label.textContent = network === 'SOL' ? 'SPL mint (Solana)' : network === 'TON' ? 'Jetton master-контракт USDT' : network === 'TRX' ? 'TRC-20 contract (TRON)' : 'ERC-20 contract (' + (network || 'EVM') + ')';
    const official = officialDepositTokens[network + ':' + asset];
    if (input && official) input.value = official[0];
    const decimalsField = document.getElementById('depositWalletDecimals');
    if (decimalsField && official) decimalsField.value = String(official[1]);
    if (input) input.placeholder = network === 'SOL' ? 'Адрес mint Solana' : network === 'TON' ? 'EQ… / UQ… / 0:…' : network === 'TRX' ? 'T…' : '0x…';
  };
  document.getElementById('depositWalletNetwork')?.addEventListener('change', syncDepositTokenConfig);
  document.getElementById('depositWalletAsset')?.addEventListener('change', syncDepositTokenConfig);
  syncDepositTokenConfig();
  renderDepositWallets();
  document.getElementById('addDepositWalletBtn')?.addEventListener('click', () => {
    const network = document.getElementById('depositWalletNetwork')?.value || '';
    const asset = document.getElementById('depositWalletAsset')?.value || '';
    const address = (document.getElementById('depositWalletAddress')?.value || '').trim();
    const tokenAddress = (document.getElementById('depositWalletTokenAddress')?.value || '').trim();
    const decimalsInput = String(document.getElementById('depositWalletDecimals')?.value ?? '').trim();
    const decimals = decimalsInput === '' ? NaN : Number(decimalsInput);
    if (!isValidAddressForNetwork(address, network)) { showToast('Адрес не соответствует выбранной сети: ' + networkAddressHint(network), 'error'); return; }
    const official = officialDepositTokens[network + ':' + asset];
    if (['USDT','USDC'].includes(asset) && !official) { showToast('Этот токен официально не поддерживается в выбранной сети.', 'error'); return; }
    if (official) {
      if (tokenAddress !== official[0] || decimals !== official[1] || !isValidAddressForNetwork(tokenAddress, network)) {
        showToast('Контракт или decimals не совпадают с официальной конфигурацией этого токена.', 'error');
        return;
      }
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) { showToast('Decimals должны быть целым числом от 0 до 18', 'error'); return; }
    }
    const wallets = settings.depositWallets || [];
    if (wallets.some(item => item.network === network && item.asset === asset)) { showToast('Для этого актива и сети адрес уже добавлен', 'error'); return; }
    if (wallets.length >= 30) { showToast('Можно добавить не более 30 адресов', 'error'); return; }
    wallets.push({ network, asset, address, ...(official ? { tokenAddress, decimals } : {}), enabled: true });
    settings.depositWallets = wallets;
    document.getElementById('depositWalletAddress').value = '';
    if (document.getElementById('depositWalletTokenAddress')) document.getElementById('depositWalletTokenAddress').value = '';
    renderDepositWallets();
  });
  document.getElementById('depositWalletList')?.addEventListener('click', event => {
    const button = event.target.closest('button[data-wallet-remove]');
    if (!button) return;
    const index = Number(button.dataset.walletRemove);
    if (!Number.isInteger(index) || index < 0 || index >= (settings.depositWallets || []).length) return;
    settings.depositWallets.splice(index, 1);
    renderDepositWallets();
  });
  document.getElementById('depositWalletList')?.addEventListener('change', event => {
    const checkbox = event.target.closest('input[data-wallet-enabled]');
    if (!checkbox) return;
    const index = Number(checkbox.dataset.walletEnabled);
    if (!Number.isInteger(index) || !settings.depositWallets?.[index]) return;
    settings.depositWallets[index].enabled = checkbox.checked;
  });
  document.getElementById('saveDepositWalletsBtn')?.addEventListener('click', async () => {
    const button = document.getElementById('saveDepositWalletsBtn');
    button.disabled = true;
    try {
      await saveSettings();
      const saved = document.getElementById('depositWalletSaved');
      if (saved) { saved.style.display = 'inline'; setTimeout(() => { saved.style.display = 'none'; }, 2200); }
      showToast('Адреса кошельков сохранены', 'success');
      renderDepositWallets();
    } catch (error) { showToast(error.message || 'Не удалось сохранить адреса', 'error'); }
    finally { button.disabled = false; }
  });

  const settingsBox = document.getElementById('tonSettingsBox');
  if (settingsBox && !document.getElementById('contactLinksEditor')) {
    const editor = document.createElement('div'); editor.id = 'contactLinksEditor'; editor.style.cssText = 'margin-top:20px;padding-top:16px;border-top:1px solid var(--border);';
    editor.innerHTML = `<h3 style="margin:0 0 8px;font-size:1.05rem;">Ссылки для связи</h3><p style="color:var(--text-muted);font-size:.88rem;margin-bottom:10px;">Каждая строка: название|ссылка. Например: Telegram|https://t.me/username</p><textarea id="contactLinksInput" rows="5" placeholder="Владелец|https://t.me/username&#10;Телеграм-канал|https://t.me/+invite" style="width:100%;padding:10px;background:rgba(255,255,255,.06);border:1px solid var(--border);border-radius:8px;color:#fff;"></textarea><button type="button" class="btn btn-primary" id="saveContactLinksBtn" style="margin-top:10px;">Сохранить ссылки</button>`;
    settingsBox.appendChild(editor);
    document.getElementById('saveContactLinksBtn').addEventListener('click', async () => {
      const lines = document.getElementById('contactLinksInput').value.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
      const contactLinks = lines.map(line => { const i=line.indexOf('|'); return i>0 ? {label:line.slice(0,i).trim(),url:line.slice(i+1).trim()} : null; }).filter(Boolean);
      try { const result = await apiRequest('/api/settings',{method:'PUT',body:JSON.stringify({tonAddress:settings.tonAddress,contactLinks})}); settings.contactLinks=result.contactLinks||[]; renderContactLinks(); showToast('Ссылки для связи сохранены','success'); }
      catch(error){showToast(error.message,'error');}
    });
  }
  const editorInput=document.getElementById('contactLinksInput');
  if(editorInput) editorInput.value=(settings.contactLinks||[]).map(x=>`${x.label}|${x.url}`).join('\n');
}

function renderDepositWallets() {
  const container = document.getElementById('depositWalletList');
  if (!container) return;
  const wallets = Array.isArray(settings.depositWallets) ? settings.depositWallets : [];
  if (!wallets.length) {
    container.innerHTML = '<div style="padding:12px;border:1px dashed var(--border);border-radius:8px;color:var(--text-muted);font-size:.86rem;">Адреса ещё не добавлены. Старый GRAM-адрес продолжает работать для существующих заказов.</div>';
    return;
  }
  const networkNames = { TON: 'TON', SOL: 'Solana', TRX: 'TRON', ETH: 'Ethereum', BNB: 'BNB Smart Chain', BASE: 'Base' };
  container.innerHTML = wallets.map((wallet, index) => '<div style="display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:10px;align-items:center;padding:10px;border:1px solid var(--border);border-radius:8px;">' +
    '<input type="checkbox" data-wallet-enabled="' + index + '"' + (wallet.enabled !== false ? ' checked' : '') + ' aria-label="Включить адрес">' +
    '<div style="min-width:0;"><strong>' + escapeHtml(depositAssetLabel(wallet.asset)) + ' · ' + escapeHtml(networkNames[wallet.network] || wallet.network) + '</strong><div style="font-family:monospace;font-size:.76rem;overflow-wrap:anywhere;color:var(--text-muted);">' + escapeHtml(wallet.address) + '</div>' + (wallet.tokenAddress ? '<div style="font-size:.75rem;color:var(--text-muted);overflow-wrap:anywhere;">Mint / Master: ' + escapeHtml(wallet.tokenAddress) + ' · decimals: ' + escapeHtml(wallet.decimals) + '</div>' : (['TON','SOL','ETH','BNB','BASE','TRX'].includes(wallet.network) && (['USDT','USDC'].includes(wallet.asset) || wallet.asset === 'GRAM') ? '<div style="font-size:.75rem;color:var(--danger);">Не задан token contract / mint</div>' : '')) + '</div>' +
    '<button type="button" class="btn btn-outline" data-wallet-remove="' + index + '" style="padding:5px 9px;">Удалить</button></div>').join('');
}

function checkAdminAuth() {
  if (isOwnerAccount()) {
    isAdmin = true;
    showDashboard();
    return;
  }
  isAdmin = false;
  document.getElementById('adminLogin').style.display = 'none';
  document.getElementById('adminDashboard').style.display = 'none';
  // The only sign-in form is the normal account sign-in page.
  document.querySelectorAll('.page').forEach(section => section.classList.toggle('active', section.id === 'page-account'));
  refreshAccountUI();
}

async function logout() {
  try { await apiRequest('/api/auth/logout', { method: 'POST', body: '{}' }); }
  catch (error) { console.warn('logout', error); }
  currentUser = null;
  isAdmin = false;
  orders = [];
  refreshAccountUI();
  document.getElementById('adminLogin').style.display = 'none';
  document.getElementById('adminDashboard').style.display = 'none';
  closeForm();
  renderMyOrders();
  navigateTo('account');
  showToast('Вы вышли из аккаунта', 'success');
}

async function loadAdminUsers() {
  const status = document.getElementById('adminUsersStatus');
  const body = document.getElementById('adminUsersTableBody');
  if (!status || !body) return;
  status.textContent = 'Загрузка аккаунтов…';
  try {
    const result = await apiRequest('/api/admin/users');
    const users = Array.isArray(result.users) ? result.users : [];
    body.innerHTML = users.map(account => {
      const protectedOwner = Boolean(account.protectedOwner);
      const roleLabel = protectedOwner ? 'Владелец' : 'Покупатель';
      return '<tr><td>#' + Number(account.id) + '<br>' + escapeHtml(account.email) + '</td>' +
        '<td>' + roleLabel + '</td><td>' + (account.twoFactorEnabled ? 'Включена' : 'Нет') + '</td>' +
        '<td>' + (account.emailVerified ? 'Подтверждён' : 'Не подтверждён') + '</td>' +
        '<td>' + (account.loginLocked ? 'Запрещены' : 'Разрешены') + '</td><td>' +
        (protectedOwner ? '<span style="color:var(--text-muted)">Защищённый владелец</span>' :
          '<button class="btn btn-outline" type="button" data-admin-user-action="lock" data-user-id="' + Number(account.id) + '" data-value="' + (!account.loginLocked) + '">' + (account.loginLocked ? 'Разрешить входы' : 'Запретить входы') + '</button>') +
        '</td></tr>';
    }).join('') || '<tr><td colspan="6">Аккаунтов нет.</td></tr>';
    status.textContent = 'Аккаунтов: ' + users.length + (users.length === 500 ? ' (показаны первые 500)' : '');
  } catch (error) {
    status.textContent = 'Не удалось загрузить аккаунты: ' + (error.message || 'ошибка');
    body.innerHTML = '<tr><td colspan="6">Ошибка загрузки.</td></tr>';
  }
}

async function handleAdminUserAction(event) {
  const button = event.target.closest('button[data-admin-user-action]');
  if (!button) return;
  const id = Number(button.dataset.userId);
  const action = button.dataset.adminUserAction;
  const value = button.dataset.value;
  if (action !== 'lock') return;
  const payload = { loginLocked: value === 'true' };
  const confirmation = payload.loginLocked ? 'Запретить этому аккаунту новые входы?' : 'Разрешить этому аккаунту новые входы?';
  if (!window.confirm(confirmation)) return;
  button.disabled = true;
  try {
    await apiRequest('/api/admin/users/' + id, { method: 'PATCH', body: JSON.stringify(payload) });
    showToast('Настройки аккаунта обновлены. Действие записано в журнал.', 'success');
    await loadAdminUsers();
    await loadAdminAudit(true);
  } catch (error) {
    showToast(error.message || 'Не удалось изменить аккаунт', 'error');
    button.disabled = false;
  }
}

let adminAuditBefore = null;
let adminDepositsBefore = null;
function depositHistoryRange(period) {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (period === 'today') return { from: start.getTime() };
  if (period === 'yesterday') { const end = new Date(start); end.setDate(end.getDate() - 1); return { from: end.getTime(), to: start.getTime() }; }
  if (period === 'week') {
    const day = (start.getDay() + 6) % 7;
    start.setDate(start.getDate() - day);
    return { from: start.getTime() };
  }
  if (period === 'month') return { from: new Date(now.getFullYear(), now.getMonth(), 1).getTime() };
  return {};
}
function appendDepositFilters(query, prefix) {
  const period = document.getElementById(prefix + 'Period')?.value || 'all';
  const range = depositHistoryRange(period);
  if (range.from) query.set('from', String(range.from));
  if (range.to) query.set('to', String(range.to));
  document.getElementById(prefix + 'State')?.selectedOptions && [...document.getElementById(prefix + 'State').selectedOptions].forEach(o => query.append('state', o.value));
  document.getElementById(prefix + 'Network')?.selectedOptions && [...document.getElementById(prefix + 'Network').selectedOptions].forEach(o => query.append('network', o.value));
}
async function loadAdminDeposits(reset = true) {
  const status = document.getElementById('adminDepositsStatus');
  const body = document.getElementById('adminDepositsTableBody');
  const more = document.getElementById('adminDepositsMoreBtn');
  if (!status || !body) return;
  if (reset) { adminDepositsBefore = null; body.innerHTML = ''; }
  status.textContent = 'Загрузка истории пополнений…';
  try {
    const query = new URLSearchParams({ limit: '50' });
    appendDepositFilters(query, 'adminDeposit');
    if (adminDepositsBefore) query.set('before', JSON.stringify(adminDepositsBefore));
    const result = await apiRequest('/api/admin/deposits?' + query.toString());
    const deposits = Array.isArray(result.deposits) ? result.deposits : [];
    const rows = deposits.map(d => '<tr><td>' + escapeHtml(formatSecurityDate(d.createdAt)) + '</td><td>#' + Number(d.userId) + (d.email ? '<div style="color:var(--text-muted);font-size:.8rem;">' + escapeHtml(d.email) + '</div>' : '') + '</td><td>' + escapeHtml(depositAssetLabel(d.asset)) + '</td><td>' + escapeHtml(depositNetworkLabel(d.network)) + '</td><td>' + escapeHtml(d.paymentAmount || d.amount) + '</td><td>' + escapeHtml(depositStatusLabel(d.status)) + '</td><td style="max-width:180px;overflow-wrap:anywhere;">' + escapeHtml(d.txHash || '—') + '</td></tr>').join('');
    body.insertAdjacentHTML('beforeend', rows);
    adminDepositsBefore = result.nextBefore || null;
    more.style.display = adminDepositsBefore ? '' : 'none';
    status.textContent = deposits.length ? 'Показано заявок: ' + body.querySelectorAll('tr').length : (reset ? 'Заявок пока нет.' : 'Больше заявок нет.');
  } catch (error) {
    status.textContent = 'Не удалось загрузить историю: ' + (error.message || 'ошибка');
    if (reset) body.innerHTML = '<tr><td colspan="7">Ошибка загрузки.</td></tr>';
    more.style.display = 'none';
  }
}


// ===================== ADVERTISEMENTS =====================
let sidebarAdvertisements = [];
let adminAdvertisements = [];

function renderSidebarAds(containerId, placement) {
  const root = document.getElementById(containerId);
  if (!root) return;
  const ads = sidebarAdvertisements.filter(ad => ad.placement === placement || ad.placement === 'both').slice(0, 4);
  if (!ads.length) {
    root.innerHTML = '<div class="sidebar-ad-empty">Свободное место для рекламы</div>';
    return;
  }
  root.innerHTML = ads.map(ad => {
    const image = ad.imageUrl
      ? '<img class="sidebar-ad-image" loading="lazy" referrerpolicy="no-referrer" src="' + escapeHtml(ad.imageUrl) + '" alt="' + escapeHtml(ad.title) + '">'
      : '<span class="sidebar-ad-image-placeholder">BERSERK MARKET</span>';
    return '<a class="sidebar-ad-card" href="' + escapeHtml(ad.targetUrl) + '" target="_blank" rel="noopener noreferrer sponsored">' +
      image + '<span class="sidebar-ad-copy"><span class="sidebar-ad-tag">РЕКЛАМА</span>' +
      '<strong class="sidebar-ad-title">' + escapeHtml(ad.title) + '</strong>' +
      (ad.description ? '<span class="sidebar-ad-description">' + escapeHtml(ad.description) + '</span>' : '') +
      '</span></a>';
  }).join('');
}

async function loadSidebarAds() {
  try {
    const result = await apiRequest('/api/ads');
    sidebarAdvertisements = Array.isArray(result.ads) ? result.ads : [];
  } catch (error) {
    console.warn('Не удалось загрузить рекламу:', error);
    sidebarAdvertisements = [];
  }
  renderSidebarAds('leftAdsList', 'left');
  renderSidebarAds('rightAdsList', 'right');
}

function adminAdPayloadFromRecord(ad, active = ad.active) {
  return {
    title: ad.title,
    description: ad.description || '',
    imageUrl: ad.imageUrl || '',
    targetUrl: ad.targetUrl,
    placement: ad.placement,
    sortOrder: Number(ad.sortOrder) || 0,
    active: Boolean(active)
  };
}

function renderAdminAds() {
  const body = document.getElementById('adminAdsTableBody');
  const status = document.getElementById('adminAdsStatus');
  if (!body) return;
  if (!adminAdvertisements.length) {
    body.innerHTML = '<tr><td colspan="6">Рекламных объявлений пока нет. Создайте первое выше.</td></tr>';
  } else {
    body.innerHTML = adminAdvertisements.map(ad => {
      const placement = ad.placement === 'both' ? 'Обе панели' : ad.placement === 'left' ? 'Левая' : 'Правая';
      return '<tr><td>#' + Number(ad.id) + '</td><td><strong>' + escapeHtml(ad.title) + '</strong>' +
        (ad.description ? '<div style="color:var(--text-muted);font-size:.78rem;margin-top:3px;">' + escapeHtml(ad.description) + '</div>' : '') +
        '</td><td>' + placement + '</td><td>' + Number(ad.sortOrder) + '</td><td>' +
        (ad.active ? '<span style="color:var(--success);">Активно</span>' : '<span style="color:var(--text-muted);">Выключено</span>') +
        '</td><td><div class="admin-ad-row-actions">' +
        '<button type="button" class="btn btn-outline" data-admin-ad-action="edit" data-ad-id="' + Number(ad.id) + '">Изменить</button>' +
        '<button type="button" class="btn btn-outline" data-admin-ad-action="toggle" data-ad-id="' + Number(ad.id) + '">' + (ad.active ? 'Отключить' : 'Включить') + '</button>' +
        '<button type="button" class="btn btn-outline" data-admin-ad-action="delete" data-ad-id="' + Number(ad.id) + '">Удалить</button>' +
        '</div></td></tr>';
    }).join('');
  }
  if (status) status.textContent = 'Всего объявлений: ' + adminAdvertisements.length + ' · Активных: ' + adminAdvertisements.filter(ad => ad.active).length;
}

async function loadAdminAds() {
  const status = document.getElementById('adminAdsStatus');
  if (status) status.textContent = 'Загрузка объявлений…';
  try {
    const result = await apiRequest('/api/admin/ads');
    adminAdvertisements = Array.isArray(result.ads) ? result.ads : [];
    renderAdminAds();
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось загрузить объявления.';
    showToast(error.message || 'Не удалось загрузить рекламу', 'error');
  }
}

function resetAdminAdForm() {
  const form = document.getElementById('adminAdForm');
  if (form) form.reset();
  const id = document.getElementById('adminAdId');
  if (id) id.value = '';
  const heading = document.querySelector('#adminAdsPanel .admin-ad-form');
  const save = document.getElementById('adminAdSaveBtn');
  const cancel = document.getElementById('adminAdCancelBtn');
  if (heading) heading.dataset.editing = 'false';
  if (save) save.textContent = 'Добавить рекламу';
  if (cancel) cancel.hidden = true;
}

function editAdminAd(ad) {
  document.getElementById('adminAdId').value = String(ad.id);
  document.getElementById('adminAdTitle').value = ad.title || '';
  document.getElementById('adminAdDescription').value = ad.description || '';
  document.getElementById('adminAdImageUrl').value = ad.imageUrl || '';
  document.getElementById('adminAdTargetUrl').value = ad.targetUrl || '';
  document.getElementById('adminAdPlacement').value = ad.placement || 'right';
  document.getElementById('adminAdSortOrder').value = String(Number(ad.sortOrder) || 0);
  document.getElementById('adminAdActive').checked = Boolean(ad.active);
  document.getElementById('adminAdSaveBtn').textContent = 'Сохранить изменения';
  document.getElementById('adminAdCancelBtn').hidden = false;
  document.getElementById('adminAdsPanel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  document.getElementById('adminAdTitle')?.focus();
}

async function saveAdminAd(event) {
  event.preventDefault();
  const save = document.getElementById('adminAdSaveBtn');
  const id = String(document.getElementById('adminAdId')?.value || '').trim();
  const payload = {
    title: document.getElementById('adminAdTitle').value.trim(),
    description: document.getElementById('adminAdDescription').value.trim(),
    imageUrl: document.getElementById('adminAdImageUrl').value.trim(),
    targetUrl: document.getElementById('adminAdTargetUrl').value.trim(),
    placement: document.getElementById('adminAdPlacement').value,
    sortOrder: Number(document.getElementById('adminAdSortOrder').value || 0),
    active: document.getElementById('adminAdActive').checked
  };
  if (save) save.disabled = true;
  try {
    const path = id ? '/api/admin/ads/' + encodeURIComponent(id) : '/api/admin/ads';
    await apiRequest(path, { method: id ? 'PATCH' : 'POST', body: JSON.stringify(payload) });
    resetAdminAdForm();
    await Promise.all([loadAdminAds(), loadSidebarAds()]);
    showToast(id ? 'Рекламное объявление обновлено' : 'Рекламное объявление добавлено', 'success');
  } catch (error) {
    showToast(error.message || 'Не удалось сохранить рекламу', 'error');
  } finally {
    if (save) save.disabled = false;
  }
}

async function handleAdminAdAction(event) {
  const button = event.target.closest('button[data-admin-ad-action]');
  if (!button) return;
  const ad = adminAdvertisements.find(item => Number(item.id) === Number(button.dataset.adId));
  if (!ad) return;
  const action = button.dataset.adminAdAction;
  if (action === 'edit') {
    editAdminAd(ad);
    return;
  }
  if (action === 'delete' && !confirm('Удалить рекламное объявление «' + ad.title + '»?')) return;
  button.disabled = true;
  try {
    if (action === 'delete') {
      await apiRequest('/api/admin/ads/' + encodeURIComponent(ad.id), { method: 'DELETE' });
      if (String(document.getElementById('adminAdId')?.value) === String(ad.id)) resetAdminAdForm();
      showToast('Рекламное объявление удалено', 'success');
    } else if (action === 'toggle') {
      await apiRequest('/api/admin/ads/' + encodeURIComponent(ad.id), {
        method: 'PATCH',
        body: JSON.stringify(adminAdPayloadFromRecord(ad, !ad.active))
      });
      showToast(ad.active ? 'Реклама отключена' : 'Реклама включена', 'success');
    }
    await Promise.all([loadAdminAds(), loadSidebarAds()]);
  } catch (error) {
    showToast(error.message || 'Не удалось изменить объявление', 'error');
  } finally {
    button.disabled = false;
  }
}

async function loadAdminAudit(reset = true) {
  const status = document.getElementById('adminAuditStatus');
  const body = document.getElementById('adminAuditTableBody');
  const more = document.getElementById('adminAuditMoreBtn');
  if (!status || !body) return;
  if (reset) { adminAuditBefore = null; body.innerHTML = ''; }
  status.textContent = 'Загрузка журнала…';
  try {
    const query = new URLSearchParams({ limit: '50' });
    if (adminAuditBefore) query.set('before', String(adminAuditBefore));
    const result = await apiRequest('/api/admin/audit?' + query.toString());
    const events = Array.isArray(result.events) ? result.events : [];
    const rows = events.map(event => {
      const before = event.before || {};
      const after = event.after || {};
      const truncated = Boolean(before._truncated || after._truncated);
      const changes = (truncated
        ? '<div style="color:var(--text-muted)">Часть данных этой записи была обрезана старой версией журнала; само событие сохранено.</div>'
        : Object.keys(after).slice(0, 8).map(key => {
            const oldValue = before[key] == null ? '—' : JSON.stringify(before[key]);
            const newValue = after[key] == null ? '—' : JSON.stringify(after[key]);
            return '<div><strong>' + escapeHtml(key) + ':</strong> ' + escapeHtml(oldValue.slice(0, 100)) + ' → ' + escapeHtml(newValue.slice(0, 100)) + '</div>';
          }).join(''));
      return '<tr><td>' + escapeHtml(formatSecurityDate(event.created_at)) + '</td><td>#' + Number(event.actor_user_id) + '</td><td>' + escapeHtml(event.action) + '</td><td>' + escapeHtml(event.target_type + (event.target_id ? ' #' + event.target_id : '')) + '</td><td>' + (changes || '<span style="color:var(--text-muted)">Запись события</span>') + '</td></tr>';
    }).join('');
    body.insertAdjacentHTML('beforeend', rows);
    adminAuditBefore = result.nextBefore || null;
    more.style.display = adminAuditBefore ? '' : 'none';
    status.textContent = events.length ? 'Показано записей: ' + body.querySelectorAll('tr').length : (reset ? 'Записей пока нет.' : 'Больше записей нет.');
  } catch (error) {
    status.textContent = 'Не удалось загрузить журнал: ' + (error.message || 'ошибка');
    if (reset) body.innerHTML = '<tr><td colspan="5">Ошибка загрузки.</td></tr>';
    more.style.display = 'none';
  }
}

async function showDashboard() {
  document.getElementById('adminLogin').style.display = 'none';
  document.getElementById('adminDashboard').style.display = 'block';
  const tonInput = document.getElementById('tonPaymentAddress');
  if (tonInput) tonInput.value = getTonAddress();
  updateStats();
  renderAdminTable();
  loadAdminAudit(true);
  loadAdminDeposits(true);
  loadAdminUsers();
  loadAdminInfoPages();
  try { await loadOrders(); } catch (error) { showToast(error.message, 'error'); }
}

function updateStats() {
  const total = products.length;
  const active = products.filter(p => p.active).length;
  const value = products.reduce((sum, p) => sum + (p.active ? p.price : 0), 0);
  document.getElementById('statTotal').textContent = total;
  document.getElementById('statActive').textContent = active;
  document.getElementById('statValue').textContent = formatPrice(value) + ' ₽';
}

function renderAdminTable() {
  const tbody = document.getElementById('adminTableBody');
  const empty = document.getElementById('adminEmpty');
  if (products.length === 0) {
    tbody.innerHTML = '';
    empty.style.display = 'block';
    return;
  }
  empty.style.display = 'none';
  tbody.innerHTML = products.map(p => `
    <tr>
      <td>#${p.id}</td>
      <td>${getProductTitleMarkup(p, p.title, 'small')}</td>
      <td>${getCategoryName(p.category)}${p.category === 'crypto' && getProductNetworks(p).length ? `<br><small style="color:var(--text-muted);">${getProductNetworks(p).map(depositNetworkLabel).join(', ')}</small>` : ''}</td>
      <td>${p.special === 'usdt' ? (() => { const x=getUsdtExchangeConfig(p); return 'от ' + formatTon(usdtToTon(x.minUsd,x)) + ' GRAM'; })() : ((p.special === 'premium' || p.special === 'stars') ? escapeHtml(getSpecialListingPriceText(p)) : ((p.price > 0 ? formatPrice(p.price) + ' ₽' : 'Цена по запросу') + (p.priceTon > 0 ? ' / ' + formatListingGram(p.priceTon) + ' TON' : '')))}</td>
      <td><span class="badge ${p.active ? 'badge-active' : 'badge-hidden'}">${p.active ? 'Активен' : 'Скрыт'}</span></td>
      <td><div class="action-btns">
        <button class="btn-icon" title="Редактировать" data-bm-action="editProduct" data-bm-id="${p.id}">✏️</button>
        ${p.special === 'premium' ? '' : '<button class="btn-icon" title="Изменить цену" data-bm-action="quickPrice" data-bm-id="' + p.id + '">💰</button>'}
        <button class="btn-icon" title="${p.active ? 'Скрыть' : 'Показать'}" data-bm-action="toggleActive" data-bm-id="${p.id}">${p.active ? '👁️' : '👁️‍🗨️'}</button>
        <button class="btn-icon delete" title="Удалить" data-bm-action="deleteProduct" data-bm-id="${p.id}">🗑️</button>
      </div></td>
    </tr>`).join('');
}

// Product photo handling (up to three images, shared by admin and sellers).
let currentImageData = '';
let currentProductImages = [];
let sellerProductImages = [];

function productPhotoState(kind) { return kind === 'seller' ? sellerProductImages : currentProductImages; }
function setProductPhotoState(kind, photos) {
  if (kind === 'seller') sellerProductImages = photos;
  else { currentProductImages = photos; currentImageData = photos[0] || ''; }
}
function renderProductImagePreviews(kind = 'admin') {
  const photos = productPhotoState(kind);
  const container = document.getElementById(kind === 'seller' ? 'sellerProductImagePreview' : 'imagePreview');
  const clearBtn = kind === 'admin' ? document.getElementById('clearImageBtn') : null;
  if (!container) return;
  container.innerHTML = photos.length ? photos.map((photo, index) => `
    <div class="product-photo-thumb">
      <img src="${escapeHtml(photo)}" alt="Фото товара ${index + 1}">
      <span class="product-photo-index">${index + 1}</span>
      <button type="button" class="product-photo-remove" data-photo-remove="${index}" data-photo-kind="${kind}" aria-label="Удалить фотографию ${index + 1}">×</button>
    </div>`).join('') : '<span class="preview-placeholder">📷</span>';
  if (clearBtn) clearBtn.style.display = photos.length ? 'inline-flex' : 'none';
}
function updateImagePreview(src) {
  if (typeof src === 'string' && src && !currentProductImages.length) setProductPhotoState('admin', [src]);
  renderProductImagePreviews('admin');
}
function readResizedProductImage(file) {
  return new Promise((resolve, reject) => {
    if (!file || !String(file.type || '').startsWith('image/')) return reject(new Error('Выберите файл изображения.'));
    if (file.size < 1 || file.size > 1.5 * 1024 * 1024) return reject(new Error('Размер одной фотографии должен быть не более 1,5 МБ.'));
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Не удалось прочитать фотографию.'));
    reader.onload = event => resizeImage(event.target.result, 1200, 1200, resolve);
    reader.readAsDataURL(file);
  });
}
async function addProductImageFiles(fileList, kind = 'admin') {
  const files = Array.from(fileList || []).filter(file => file && String(file.type || '').startsWith('image/'));
  if (!files.length) return;
  const photos = [...productPhotoState(kind)];
  if (photos.length + files.length > 3) {
    showToast('На одно объявление можно добавить максимум 3 фотографии.', 'error');
    return;
  }
  try {
    for (const file of files) photos.push(await readResizedProductImage(file));
    setProductPhotoState(kind, photos);
    renderProductImagePreviews(kind);
    showToast('Фотографии добавлены.', 'success');
  } catch (error) {
    showToast(error.message || 'Не удалось добавить фотографию.', 'error');
  }
  const input = document.getElementById(kind === 'seller' ? 'sellerProductImageFiles' : 'productImageFile');
  if (input) input.value = '';
}
function handleImageUpload(event) { addProductImageFiles(event.target.files, 'admin'); }
function handleSellerImageUpload(event) { addProductImageFiles(event.target.files, 'seller'); }
function isAllowedProductImageSource(value) {
  const source = String(value || '').trim();
  if (!source) return true;
  if (/^data:image\/(?:jpeg|png|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/i.test(source)) return true;
  try {
    const parsed = new URL(source);
    return ['http:', 'https:'].includes(parsed.protocol) && source.length <= 2500;
  } catch {
    return false;
  }
}
function handleProductImagePaste(event, kind = 'admin') {
  const clipboard = event.clipboardData;
  const items = Array.from(clipboard?.items || []);
  const imageFiles = items
    .filter(item => item.kind === 'file' && String(item.type || '').startsWith('image/'))
    .map(item => { try { return item.getAsFile(); } catch { return null; } })
    .filter(Boolean);
  if (imageFiles.length) {
    event.preventDefault();
    addProductImageFiles(imageFiles, kind);
    return;
  }

  // Some browsers copy an image from a webpage as HTML with an <img> source,
  // rather than exposing it as an image File in clipboardData.items.
  const html = clipboard?.getData('text/html') || '';
  if (html) {
    const parsedHtml = new DOMParser().parseFromString(html, 'text/html');
    const imageSource = Array.from(parsedHtml.querySelectorAll('img[src]'))
      .map(image => image.getAttribute('src') || '')
      .find(source => isAllowedProductImageSource(source));
    if (imageSource) {
      event.preventDefault();
      const photos = [...productPhotoState(kind)];
      if (photos.length >= 3) {
        showToast('На одно объявление можно добавить максимум 3 фотографии.', 'error');
        return;
      }
      photos.push(imageSource);
      setProductPhotoState(kind, photos);
      renderProductImagePreviews(kind);
      showToast('Фотография добавлена.', 'success');
    }
  }
}
function removeProductImage(index, kind = 'admin') {
  const photos = [...productPhotoState(kind)];
  if (!Number.isInteger(index) || index < 0 || index >= photos.length) return;
  photos.splice(index, 1);
  setProductPhotoState(kind, photos);
  if (kind === 'admin') {
    const url = document.getElementById('productImage');
    if (url && index === 0) url.value = '';
  } else {
    const url = document.getElementById('sellerProductImage');
    if (url && index === 0) url.value = '';
  }
  renderProductImagePreviews(kind);
}
function handleProductPhotoRemove(event) {
  const button = event.target.closest('[data-photo-remove]');
  if (!button) return;
  removeProductImage(Number(button.getAttribute('data-photo-remove')), button.getAttribute('data-photo-kind') || 'admin');
}
function resizeImage(dataUrl, maxWidth, maxHeight, callback) {
  const img = new Image();
  img.onload = () => {
    let { width, height } = img;
    if (width <= maxWidth && height <= maxHeight) { callback(dataUrl); return; }
    const ratio = Math.min(maxWidth / width, maxHeight / height);
    width = Math.round(width * ratio);
    height = Math.round(height * ratio);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, width, height);
    callback(canvas.toDataURL('image/jpeg', 0.82));
  };
  img.onerror = () => callback(dataUrl);
  img.src = dataUrl;
}
function setFirstPhotoFromUrl(kind, rawUrl) {
  const url = String(rawUrl || '').trim();
  const photos = [...productPhotoState(kind)];
  if (url) {
    if (photos.length) photos[0] = url;
    else photos.push(url);
  } else if (photos.length && !photos[0].startsWith('data:')) {
    photos.shift();
  }
  setProductPhotoState(kind, photos.slice(0, 3));
  renderProductImagePreviews(kind);
}
function handleImageUrlInput(event) { setFirstPhotoFromUrl('admin', event.target.value); }
function handleSellerImageUrlInput(event) { setFirstPhotoFromUrl('seller', event.target.value); }
function clearImage() {
  setProductPhotoState('admin', []);
  document.getElementById('productImage').value = '';
  document.getElementById('productImageFile').value = '';
  renderProductImagePreviews('admin');
}

function updateAdminPremiumBasePrice() {
  const values = [3, 6, 12, 24].map(months => Number(document.getElementById('adminPremiumRub' + months)?.value));
  const valid = values.filter(value => Number.isFinite(value) && value > 0);
  const base = document.getElementById('productPrice');
  if (base && valid.length) base.value = String(Math.min(...valid));
}
function syncAdminTelegramFields(product = null) {
  const current = product || (editingId ? products.find(item => Number(item.id) === Number(editingId)) : null);
  const special = current?.special || '';
  const premium = special === 'premium';
  const box = document.getElementById('adminTelegramSpecialFields');
  const premiumBox = document.getElementById('adminPremiumPricesFields');
  const category = document.getElementById('productCategory');
  const priceLabel = document.getElementById('productPriceLabel');
  const gramLabel = document.getElementById('productPriceTonLabel');
  const gramGroup = document.getElementById('productPriceTonGroup');
  const price = document.getElementById('productPrice');
  if (box) box.hidden = !['stars', 'premium'].includes(special);
  if (premiumBox) premiumBox.hidden = !premium;
  if (category) category.disabled = Boolean(special);
  if (priceLabel) priceLabel.textContent = special === 'stars' ? 'Цена за 1 Star (₽) *' : premium ? 'Цена от (₽) *' : 'Цена (₽) *';
  if (gramLabel) gramLabel.textContent = special === 'stars' ? 'Цена за 1 Star (GRAM)' : 'Цена для эскроу (TON)';
  if (gramGroup) gramGroup.hidden = premium;
  if (price) price.readOnly = premium;
  for (const months of [3, 6, 12, 24]) {
    const rubInput = document.getElementById('adminPremiumRub' + months);
    const gramInput = document.getElementById('adminPremiumGram' + months);
    if (rubInput) { rubInput.disabled = !premium; rubInput.required = premium; }
    if (gramInput) gramInput.disabled = !premium;
  }
  if (premium) updateAdminPremiumBasePrice();
}
function openForm(product = null) {
  editingId = product ? Number(product.id) : null;
  document.getElementById('formTitle').textContent = product ? 'Редактировать объявление' : 'Новое объявление';
  document.getElementById('productId').value = product ? product.id : '';
  document.getElementById('productTitle').value = product ? product.title : '';
  document.getElementById('productPrice').value = product ? product.price : '';
  const tonField = document.getElementById('productPriceTon');
  if (tonField) tonField.value = product && product.priceTon != null ? product.priceTon : '';
  document.getElementById('productCategory').value = product ? product.category : 'games';
  const adminServiceBrand = product?.special === 'usdt' ? 'usdt' : ['stars','premium'].includes(product?.special) ? 'telegram' : (product?.serviceBrand || getProductServiceBrand(product) || '');
  document.getElementById('productServiceBrand').value = adminServiceBrand;
  document.getElementById('productAiTariff').value = product?.aiTariff || 'FREE';
  document.getElementById('productAiModel').value = product?.aiModel || '';
  document.getElementById('productAiFile').value = '';
  document.getElementById('productAiFileStatus').textContent = product?.aiHasFile ? 'Загружен файл: ' + (product.aiFileName || 'текстовый файл') + ' · выберите новый файл, чтобы заменить его.' : 'Загрузите файл до 2 МБ. Файл хранится на сервере и выдаётся по тарифу.';
  const premiumRub = product?.premiumPrices || PREMIUM_PRICES;
  const premiumGram = product?.premiumPricesGram || {};
  for (const months of [3, 6, 12, 24]) {
    const rubInput = document.getElementById('adminPremiumRub' + months);
    const gramInput = document.getElementById('adminPremiumGram' + months);
    if (rubInput) rubInput.value = premiumRub[months] ?? PREMIUM_PRICES[months];
    if (gramInput) gramInput.value = premiumGram[months] ?? '';
  }
  syncAiProductFields('admin');
  document.getElementById('productActive').value = product ? String(product.active !== false) : 'true';
  document.getElementById('productDesc').value = product ? (product.description || '') : '';
  const selectedNetworks = product ? getProductNetworks(product) : [];
  document.querySelectorAll('input[name="cryptoNetwork"]').forEach(input => { input.checked = selectedNetworks.includes(input.value); });
  const exchangeConfig = getUsdtExchangeConfig(product);
  const exchangeEnabledInput = document.getElementById('exchangeEnabled');
  const exchangeMinInput = document.getElementById('exchangeMinUsd');
  const exchangeBaseInput = document.getElementById('exchangeBaseTon');
  const exchangeRateInput = document.getElementById('exchangeRateTon');
  if (exchangeEnabledInput) exchangeEnabledInput.checked = exchangeConfig.enabled;
  if (exchangeMinInput) exchangeMinInput.value = String(exchangeConfig.minUsd);
  if (exchangeBaseInput) exchangeBaseInput.value = String(exchangeConfig.baseGram);
  if (exchangeRateInput) exchangeRateInput.value = String(exchangeConfig.rateGram);
  syncCryptoNetworkVisibility();
  syncAdminTelegramFields(product);
  currentProductImages = getProductPhotos(product);
  currentImageData = currentProductImages[0] || '';
  const firstUrl = currentImageData && !currentImageData.startsWith('data:') ? currentImageData : '';
  document.getElementById('productImage').value = firstUrl;
  document.getElementById('productImageFile').value = '';
  renderProductImagePreviews('admin');
  document.getElementById('productFormWrap').style.display = 'block';
  document.getElementById('productFormWrap').scrollIntoView({ behavior: 'smooth' });
}
function syncCryptoNetworkVisibility() {
  const group = document.getElementById('cryptoNetworksGroup');
  const category = document.getElementById('productCategory');
  const exchangeBox = document.getElementById('cryptoExchangeSettings');
  const editedProduct = editingId ? products.find(product => Number(product.id) === Number(editingId)) : null;
  if (group && category) group.style.display = category.value === 'crypto' ? 'block' : 'none';
  if (exchangeBox) exchangeBox.style.display = category?.value === 'crypto' && editedProduct?.special === 'usdt' ? 'block' : 'none';
}
function closeForm() {
  document.getElementById('productFormWrap').style.display = 'none';
  document.getElementById('productForm').reset();
  editingId = null;
  currentProductImages = [];
  currentImageData = '';
  document.getElementById('productAiFileStatus').textContent = 'Загрузите файл до 2 МБ. Файл хранится на сервере и выдаётся по тарифу.';
  syncCryptoNetworkVisibility();
  syncAiProductFields('admin');
  syncAdminTelegramFields(null);
  renderProductImagePreviews('admin');
}
async function saveProduct(e) {
  e.preventDefault();
  const title = document.getElementById('productTitle').value.trim();
  const category = document.getElementById('productCategory').value;
  const existing = editingId ? (products.find(p => Number(p.id) === Number(editingId)) || {}) : {};
  const serviceBrand = existing.special === 'usdt' ? 'usdt' : ['stars','premium'].includes(existing.special) ? 'telegram' : (document.getElementById('productServiceBrand')?.value || '');
  const aiTariff = category === 'ai' ? document.getElementById('productAiTariff').value : '';
  const aiModel = category === 'ai' ? document.getElementById('productAiModel').value.trim() : '';
  const isPremium = existing.special === 'premium';
  let price = category === 'ai' && aiTariff === 'FREE' ? 0 : Number(document.getElementById('productPrice').value);
  const priceTonRaw = document.getElementById('productPriceTon')?.value;
  const priceTon = priceTonRaw !== undefined && priceTonRaw !== '' ? parseFloat(priceTonRaw) : null;
  let premiumPrices = null;
  let premiumPricesGram = null;
  if (isPremium) {
    premiumPrices = {};
    premiumPricesGram = {};
    for (const months of [3, 6, 12, 24]) {
      const rubValue = Number(document.getElementById('adminPremiumRub' + months).value);
      const gramRaw = document.getElementById('adminPremiumGram' + months).value.trim();
      const gramValue = gramRaw === '' ? null : Number(gramRaw);
      if (!Number.isFinite(rubValue) || rubValue <= 0 || rubValue > 1_000_000_000 || !hasAtMostTwoDecimals(rubValue)) {
        showToast('Укажите цену в рублях для каждого срока Premium (до сотых).', 'error');
        return;
      }
      if (gramValue !== null && (!Number.isFinite(gramValue) || gramValue <= 0 || gramValue > 1_000_000_000 || !hasAtMostTwoDecimals(gramValue))) {
        showToast('Цена Premium в GRAM должна быть положительной и указана до сотых.', 'error');
        return;
      }
      premiumPrices[months] = Math.round(rubValue * 100) / 100;
      premiumPricesGram[months] = gramValue === null ? null : Math.round(gramValue * 100) / 100;
    }
    price = Math.min(...Object.values(premiumPrices));
  }
  const active = document.getElementById('productActive').value === 'true';
  const description = document.getElementById('productDesc').value.trim();
  const networks = category === 'crypto'
    ? [...new Set(Array.from(document.querySelectorAll('input[name="cryptoNetwork"]:checked')).map(input => input.value).filter(n => USDT_NETWORKS.includes(n)))]
    : [];
  
  // Preserve up to three uploaded/pasted images and optionally set the first one from URL.
  let images = [...currentProductImages];
  const urlVal = document.getElementById('productImage').value.trim();
  if (urlVal) {
    if (images.length) images[0] = urlVal;
    else images.push(urlVal);
  }
  images = images.slice(0, 3);
  const image = images[0] || '';

  if (category === 'ai' && !aiModel) { showToast('Укажите модель ИИ, для которой предназначен продукт.', 'error'); return; }
  if (category === 'ai' && aiModel.length > 80) { showToast('Название модели должно быть не длиннее 80 символов.', 'error'); return; }
  if (category === 'ai' && !['FREE', 'PRO', 'MAX'].includes(aiTariff)) { showToast('Выберите тариф FREE, PRO или MAX.', 'error'); return; }
  if (category === 'ai' && aiTariff !== 'FREE' && price <= 0) { showToast('Для PRO/MAX укажите цену больше 0 ₽.', 'error'); return; }
  if (!title || !Number.isFinite(price) || price < 0 || price > 1_000_000_000 || !hasAtMostTwoDecimals(price)) {
    showToast('Заполните название и цену корректно (точность — до сотых)', 'error');
    return;
  }
  if (priceTon !== null && (!Number.isFinite(priceTon) || priceTon < 0 || priceTon > 1_000_000_000 || !hasAtMostTwoDecimals(priceTon))) {
    showToast('Цена в GRAM должна быть указана до сотых', 'error');
    return;
  }
  if (category === 'crypto' && networks.length === 0) {
    showToast('Для крипто-объявления выберите хотя бы одну сеть', 'error');
    return;
  }
  if (category === 'crypto' && !(Number(priceTon) > 0)) {
    showToast('Для крипто-объявления укажите цену в GRAM больше нуля', 'error');
    return;
  }

  const payload = {
    ...existing, title, serviceBrand, price, priceTon: isNaN(priceTon) ? null : priceTon, category,
    ...(category === 'ai' ? { aiTariff, aiModel } : {}),
    ...(isPremium ? { premiumPrices, premiumPricesGram } : {}),
    networks, active, description, image, images
  };
  if (existing.special === 'usdt') {
    if (category !== 'crypto') { showToast('Объявление обмена USDT должно оставаться в категории «Крипто».', 'error'); return; }
    const exchangeEnabled = !!document.getElementById('exchangeEnabled')?.checked, exchangeMinUsd = Number(document.getElementById('exchangeMinUsd')?.value), exchangeBaseTon = Number(document.getElementById('exchangeBaseTon')?.value), exchangeRateTon = Number(document.getElementById('exchangeRateTon')?.value);
    const minimumGram = Math.round((exchangeBaseTon + exchangeRateTon * exchangeMinUsd) * 100) / 100;
    if (!Number.isSafeInteger(exchangeMinUsd) || exchangeMinUsd < 1 || exchangeMinUsd > 1_000_000 || !Number.isFinite(exchangeBaseTon) || exchangeBaseTon < 0 || exchangeBaseTon > 1_000_000 || Math.round(exchangeBaseTon * 100) !== exchangeBaseTon * 100 || !Number.isFinite(exchangeRateTon) || exchangeRateTon < 0.000001 || exchangeRateTon > 1000 || Math.round(exchangeRateTon * 1_000_000) !== exchangeRateTon * 1_000_000 || !Number.isFinite(minimumGram) || minimumGram <= 0) { showToast('Проверьте минимум USDT, базовую оплату GRAM и курс обмена.', 'error'); return; }
    Object.assign(payload, { exchangeEnabled, exchangeMinUsd, exchangeBaseTon, exchangeRateTon });
  }
  try {
    const endpoint = editingId ? `/api/products/${editingId}` : '/api/products';
    const method = editingId ? 'PUT' : 'POST';
    const aiFile = category === 'ai' ? await readAiUploadFromInput('productAiFile') : null;
    await apiRequest(endpoint, { method, body: JSON.stringify({ product: payload, ...(aiFile ? { aiFile } : {}) }) });
    await refreshProducts();
    showToast(editingId ? 'Объявление обновлено' : 'Объявление создано', 'success');
  } catch (error) { showToast(error.message, 'error'); return; }

  
  closeForm();
  updateStats();
  renderAdminTable();
  renderProducts();
}

function editProduct(id) {
  const product = products.find(p => p.id === id);
  if (product) openForm(product);
}

async function quickPrice(id) {
  const product = products.find(p => p.id === id);
  if (!product) return;
  const newPrice = prompt(`Новая цена для "${product.title}" (текущая: ${product.price} ₽; до сотых):`, product.price);
  if (newPrice === null) return;
  const price = Number(newPrice);
  if (!Number.isFinite(price) || price < 0 || price > 1_000_000_000 || !hasAtMostTwoDecimals(price)) {
    showToast('Укажите цену с точностью до сотых', 'error');
    return;
  }
  product.price = price;
  try { await apiRequest(`/api/products/${id}`, { method: 'PUT', body: JSON.stringify({ product }) }); await refreshProducts(); }
  catch (error) { showToast(error.message, 'error'); return; }
  updateStats();
  renderAdminTable();
  renderProducts();
  showToast('Цена обновлена', 'success');
}

async function toggleActive(id) {
  const product = products.find(p => p.id === id);
  if (!product) return;
  product.active = !product.active;
  try { await apiRequest(`/api/products/${id}`, { method: 'PUT', body: JSON.stringify({ product }) }); await refreshProducts(); }
  catch (error) { product.active = !product.active; showToast(error.message, 'error'); return; }
  updateStats();
  renderAdminTable();
  renderProducts();
  showToast(product.active ? 'Товар показан' : 'Товар скрыт', 'success');
}

async function deleteProduct(id) {
  if (!confirm('Удалить это объявление безвозвратно?')) return;
  try { await apiRequest(`/api/products/${id}`, { method: 'DELETE' }); await refreshProducts(); }
  catch (error) { showToast(error.message, 'error'); return; }
  updateStats();
  renderAdminTable();
  renderProducts();
  showToast('Объявление удалено', 'success');
}

// Export / Import
function exportJSON() {
  const data = JSON.stringify(products, null, 2);
  const blob = new Blob([data], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `berserk-market-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('Экспорт выполнен', 'success');
}

function importJSON(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    try {
      const data = JSON.parse(ev.target.result);
      if (!Array.isArray(data)) throw new Error('Неверный формат');
      apiRequest('/api/products/import', { method: 'PUT', body: JSON.stringify({ products: data }) }).then(async () => { await refreshProducts(); showToast(`Импортировано ${data.length} товаров`, 'success'); }).catch(error => showToast(error.message, 'error'));
    } catch {
      showToast('Ошибка при импорте файла', 'error');
    }
  };
  reader.readAsText(file);
  e.target.value = '';
}

// ===================== MODAL =====================
let pendingDepositInstructionContinue = null;
let depositInstructionActionInProgress = false;

async function showDepositInstructionsBeforeDeposit(onContinue) {
  if (typeof onContinue !== 'function') throw new Error('Не задано действие после инструкции');
  if (!currentUser) {
    showToast('Войдите в аккаунт перед пополнением баланса', 'error');
    return false;
  }
  try {
    const preference = await apiRequest('/api/auth/deposit-instructions');
    if (preference.dismissed) {
      await onContinue();
      return true;
    }
  } catch (error) {
    showToast(error.message || 'Не удалось загрузить инструкцию', 'error');
    return false;
  }
  pendingDepositInstructionContinue = onContinue;
  document.getElementById('depositInstructionsModal')?.classList.add('open');
  return false;
}

async function continueAfterDepositInstructions(neverShowAgain) {
  if (depositInstructionActionInProgress) return;
  const modal = document.getElementById('depositInstructionsModal');
  const callback = pendingDepositInstructionContinue;
  if (!callback) { modal?.classList.remove('open'); return; }
  depositInstructionActionInProgress = true;
  const buttons = ['depositInstructionsContinue', 'depositInstructionsNever']
    .map(id => document.getElementById(id)).filter(Boolean);
  buttons.forEach(button => { button.disabled = true; });
  try {
    if (neverShowAgain) await apiRequest('/api/auth/deposit-instructions/dismiss', { method: 'POST', body: '{}' });
    pendingDepositInstructionContinue = null;
    modal?.classList.remove('open');
    await callback();
  } catch (error) {
    showToast(error.message || 'Не удалось продолжить пополнение', 'error');
  } finally {
    depositInstructionActionInProgress = false;
    buttons.forEach(button => { button.disabled = false; });
  }
}

function setupModal() {
  document.getElementById('depositInstructionsContinue')?.addEventListener('click', () => continueAfterDepositInstructions(false));
  document.getElementById('depositInstructionsNever')?.addEventListener('click', () => continueAfterDepositInstructions(true));
  document.getElementById('modalClose').addEventListener('click', closeModal);
  document.getElementById('productModal').addEventListener('click', (e) => {
    if (e.target.id === 'productModal') closeModal();
  });
}


function paymentBoxHtml(tonAmountLabel) {
  const addr = getTonAddress();
  return `
    <div class="payment-box" style="margin-top:18px;padding:14px;border:1px solid var(--border);border-radius:10px;background:rgba(0,0,0,0.25);">
      <div style="font-size:0.85rem;color:var(--text-muted);margin-bottom:6px;">Оплата в сети GRAM</div>
      <div style="font-weight:700;margin-bottom:8px;color:var(--accent);">${tonAmountLabel}</div>
      <div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:4px;">Адрес кошелька:</div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <code id="payTonAddr" style="flex:1;min-width:0;word-break:break-all;font-size:0.78rem;background:rgba(255,255,255,0.06);padding:8px 10px;border-radius:6px;">${escapeHtml(addr)}</code>
        <button type="button" class="btn btn-outline" id="copyTonAddrBtn" style="white-space:nowrap;">Копировать</button>
      </div>
    </div>`;
}

function bindCopyTonAddr() {
  const btn = document.getElementById('copyTonAddrBtn');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    const addr = getTonAddress();
    try {
      await navigator.clipboard.writeText(addr);
      showToast('Адрес скопирован', 'success');
    } catch {
      showToast(addr, 'success');
    }
  });
}

// Default prices are kept only as migration/fallback values for older listings.
const STAR_PRICE = 1.5;
const PREMIUM_PRICES = Object.freeze({ 3: 1290, 6: 1790, 12: 2990, 24: 5500 });
function getTelegramPremiumPrices(product) {
  const values = product?.premiumPrices && typeof product.premiumPrices === 'object' ? product.premiumPrices : {};
  return Object.fromEntries([3, 6, 12, 24].map(months => {
    const value = Number(values[months]);
    return [months, Number.isFinite(value) && value > 0 ? value : PREMIUM_PRICES[months]];
  }));
}
function getTelegramPremiumGramPrices(product) {
  const values = product?.premiumPricesGram && typeof product.premiumPricesGram === 'object' ? product.premiumPricesGram : {};
  return Object.fromEntries([3, 6, 12, 24].map(months => {
    const value = Number(values[months]);
    return [months, Number.isFinite(value) && value > 0 ? value : null];
  }));
}
function getSpecialListingPriceMarkup(product) {
  if (product.special === 'stars') {
    const rub = Number(product.price) > 0 ? Number(product.price) : STAR_PRICE;
    const gram = Number(product.priceTon) > 0 ? Number(product.priceTon) : 0;
    return 'от ' + formatPrice(50 * rub) + ' <span>₽</span> за 50 Stars' + (gram ? ' · ' + formatListingGram(50 * gram) + ' <span>GRAM</span>' : '');
  }
  const rubPrices = Object.values(getTelegramPremiumPrices(product));
  const gramPrices = Object.values(getTelegramPremiumGramPrices(product)).filter(value => value > 0);
  return 'от ' + formatPrice(Math.min(...rubPrices)) + ' <span>₽</span>' + (gramPrices.length ? ' · от ' + formatListingGram(Math.min(...gramPrices)) + ' <span>GRAM</span>' : '');
}
function getSpecialListingPriceText(product) {
  if (product.special === 'stars') {
    const rub = Number(product.price) > 0 ? Number(product.price) : STAR_PRICE;
    const gram = Number(product.priceTon) > 0 ? Number(product.priceTon) : 0;
    return formatPrice(rub) + ' ₽ / Star' + (gram ? ' · ' + formatListingGram(gram) + ' GRAM / Star' : '');
  }
  const rubPrices = Object.values(getTelegramPremiumPrices(product));
  const gramPrices = Object.values(getTelegramPremiumGramPrices(product)).filter(value => value > 0);
  return 'от ' + formatPrice(Math.min(...rubPrices)) + ' ₽' + (gramPrices.length ? ' · от ' + formatListingGram(Math.min(...gramPrices)) + ' GRAM' : '');
}
function updateSellerPremiumBasePrice() {
  const values = [3, 6, 12, 24].map(months => Number(document.getElementById('sellerPremiumRub' + months)?.value));
  const valid = values.filter(value => Number.isFinite(value) && value > 0);
  const base = document.getElementById('sellerProductPrice');
  if (base && valid.length) base.value = String(Math.min(...valid));
}
function syncSellerTelegramFields(product = null) {
  const current = product || (editingSellerProductId ? sellerProducts.find(item => Number(item.id) === editingSellerProductId) : null);
  const special = current?.special || '';
  const stars = special === 'stars';
  const premium = special === 'premium';
  const box = document.getElementById('sellerTelegramSpecialFields');
  const premiumBox = document.getElementById('sellerPremiumPricesFields');
  const category = document.getElementById('sellerProductCategory');
  const priceLabel = document.getElementById('sellerProductPriceLabel');
  const gramLabel = document.getElementById('sellerProductPriceTonLabel');
  const gramGroup = document.getElementById('sellerProductPriceTonGroup');
  const price = document.getElementById('sellerProductPrice');
  if (box) box.hidden = !special;
  if (premiumBox) premiumBox.hidden = !premium;
  if (category) category.disabled = Boolean(special);
  if (priceLabel) priceLabel.textContent = stars ? 'Цена за 1 Star (₽) *' : premium ? 'Цена от (₽) *' : 'Цена (₽) *';
  if (gramLabel) gramLabel.textContent = stars ? 'Цена за 1 Star (GRAM)' : 'Цена для эскроу (TON)';
  if (gramGroup) gramGroup.hidden = premium;
  if (price) price.readOnly = premium;
  for (const months of [3, 6, 12, 24]) {
    const rubInput = document.getElementById('sellerPremiumRub' + months);
    const gramInput = document.getElementById('sellerPremiumGram' + months);
    if (rubInput) { rubInput.disabled = !premium; rubInput.required = premium; }
    if (gramInput) gramInput.disabled = !premium;
  }
  if (premium) updateSellerPremiumBasePrice();
}

// Username: 5–32 символа, начинается с буквы, a-z / 0-9 / _
function isValidTelegramUsername(u) {
  return /^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(u);
}


// ===================== WALLET ADDRESS VALIDATION =====================
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58DecodedLength(value) {
  let number = 0n;
  for (const char of value) {
    const digit = BASE58_ALPHABET.indexOf(char);
    if (digit < 0) return 0;
    number = number * 58n + BigInt(digit);
  }
  let byteLength = 0;
  while (number > 0n) {
    byteLength++;
    number >>= 8n;
  }
  for (const char of value) {
    if (char !== '1') break;
    byteLength++;
  }
  return byteLength;
}

/** Format-level rules for destination token networks (not an on-chain ownership/existence check). */
function isValidAddressForNetwork(address, network) {
  const a = (address || '').trim();
  if (!a) return false;
  switch (network) {
    case 'ETH':
    case 'BNB':
    case 'BASE':
      // EVM: 0x + 40 hex
      return /^0x[a-fA-F0-9]{40}$/.test(a);
    case 'SOL':
      // Solana public key: base58 encoding of exactly 32 bytes
      return a.length >= 32 && a.length <= 44 && BASE58.test(a) && base58DecodedLength(a) === 32;
    case 'TRX':
      // Tron: T + 33 base58 = 34 chars
      return a.length === 34 && a.startsWith('T') && BASE58.test(a.slice(1));
    case 'TON':
      // Friendly: EQ… / UQ… ~48 chars base64url, or raw 0:<64 hex>
      if (/^[UE]Q[A-Za-z0-9_-]{46}$/.test(a)) return true;
      if (/^0:[a-fA-F0-9]{64}$/.test(a)) return true;
      return false;
    default:
      return false;
  }
}

function networkAddressHint(network) {
  const hints = {
    ETH: '0x… (42 символа, Ethereum)',
    BNB: '0x… (42 символа, BNB Smart Chain)',
    BASE: '0x… (42 символа, Base)',
    SOL: 'Solana base58, 32–44 символа',
    TRX: 'T… ровно 34 символа (TRON)',
    TON: 'UQ… / EQ… (GRAM) или 0:…'
  };
  return hints[network] || '';
}

function sanitizeUsernameInput(el) {
  const clean = () => {
    let v = el.value;
    // убрать @ если вставили
    v = v.replace(/^@+/, '');
    // только латиница, цифры, _
    v = v.replace(/[^a-zA-Z0-9_]/g, '');
    // не начинать с цифры или _
    if (v && !/^[a-zA-Z]/.test(v)) {
      v = v.replace(/^[^a-zA-Z]+/, '');
    }
    if (v.length > 32) v = v.slice(0, 32);
    if (el.value !== v) el.value = v;
  };

  el.addEventListener('input', clean);
  el.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData).getData('text') || '';
    const start = el.selectionStart || 0;
    const end = el.selectionEnd || 0;
    const before = el.value.slice(0, start);
    const after = el.value.slice(end);
    el.value = before + text + after;
    clean();
  });
  // блок ввода запрещённых клавиш
  el.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const allowed = ['Backspace', 'Delete', 'Tab', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (allowed.includes(e.key)) return;
    if (e.key.length === 1 && !/[a-zA-Z0-9_]/.test(e.key)) {
      e.preventDefault();
    }
  });
}

function sanitizeStarsQty(el) {
  const clean = () => {
    // только цифры, без минуса, точек, букв
    let v = el.value.replace(/\D/g, '');
    // убрать ведущие нули (кроме пустого)
    if (v.length > 1) v = v.replace(/^0+/, '') || '0';
    if (v.length > 5) v = v.slice(0, 5); // max 10000
    if (el.value !== v) el.value = v;
  };

  el.addEventListener('input', clean);
  el.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData).getData('text') || '';
    el.value = text.replace(/\D/g, '').slice(0, 5);
    clean();
    el.dispatchEvent(new Event('input'));
  });
  el.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const allowed = ['Backspace', 'Delete', 'Tab', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (allowed.includes(e.key)) return;
    // запрет e, E, +, -, ., и любых не-цифр
    if (e.key.length === 1 && !/[0-9]/.test(e.key)) {
      e.preventDefault();
    }
  });
  el.addEventListener('blur', () => {
    let n = parseInt(el.value, 10);
    if (isNaN(n) || n < 50) n = 50;
    if (n > 10000) n = 10000;
    el.value = String(n);
    el.dispatchEvent(new Event('input'));
  });
}

function openFixedCryptoProductModal(product, body) {
  const networks = getProductNetworks(product);
  const amountTon = Number(product.priceTon);
  body.innerHTML = `
    <h2 class="product-modal-title" style="margin:0 0 6px;font-family:'Orbitron',sans-serif;text-align:center;">${getProductTitleMarkup(product, product.title, 'modal')}</h2>
    <p style="color:var(--text-muted);text-align:center;margin:0 0 16px;font-size:0.9rem;">Оплата в GRAM · получение токена в выбранной сети</p>
    <div class="form-group" style="margin-bottom:14px;">
      <label>Сеть получения</label>
      <div id="cryptoProductNetworks" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:7px;">
        ${networks.map(network => `<button type="button" class="btn btn-outline crypto-product-net" data-net="${network}" style="padding:8px 12px;">${network}</button>`).join('')}
      </div>
      ${networks.length ? '' : '<p style="color:#e63946;font-size:0.85rem;">Для этого объявления не настроены сети. Свяжитесь с продавцом.</p>'}
    </div>
    <div class="form-group">
      <label>Адрес получателя</label>
      <input type="text" id="cryptoProductWallet" placeholder="Сначала выберите сеть" spellcheck="false" autocomplete="off" style="width:100%;padding:10px 14px;background:rgba(255,255,255,0.06);border:1px solid var(--border);border-radius:8px;color:#fff;font-family:monospace;font-size:0.85rem;">
      <div id="cryptoProductWalletHint" style="margin-top:6px;color:var(--text-muted);font-size:0.82rem;"></div>
    </div>
    <div style="margin:14px 0;padding:12px;border:1px solid var(--border);border-radius:10px;background:rgba(255,255,255,0.04);">
      <div style="color:var(--text-muted);font-size:0.8rem;">К оплате</div>
      <div style="font-size:1.45rem;font-weight:700;">${formatTon(amountTon)} GRAM</div>
    </div>
    <button class="btn btn-primary" style="width:100%;" id="cryptoProductBuyBtn" disabled>Выберите сеть и укажите адрес</button>
  `;
  document.getElementById('productModal').classList.add('open');

  const walletEl = document.getElementById('cryptoProductWallet');
  const hintEl = document.getElementById('cryptoProductWalletHint');
  const buyBtn = document.getElementById('cryptoProductBuyBtn');
  let selectedNetwork = null;

  const refreshValidation = () => {
    const value = (walletEl.value || '').trim();
    if (!selectedNetwork) {
      hintEl.textContent = 'Сначала выберите сеть получения';
      hintEl.style.color = 'var(--text-muted)';
      walletEl.style.borderColor = '';
      buyBtn.disabled = true;
      return false;
    }
    if (!value) {
      hintEl.textContent = networkAddressHint(selectedNetwork);
      hintEl.style.color = 'var(--text-muted)';
      walletEl.style.borderColor = '';
      buyBtn.disabled = true;
      return false;
    }
    const valid = isValidAddressForNetwork(value, selectedNetwork);
    hintEl.textContent = valid
      ? `Формат адреса подходит для ${selectedNetwork}`
      : `Адрес не соответствует формату сети ${selectedNetwork}`;
    hintEl.style.color = valid ? '#2ecc71' : '#e63946';
    walletEl.style.borderColor = valid ? 'rgba(46,204,113,0.7)' : 'rgba(230,57,70,0.8)';
    buyBtn.disabled = !valid;
    buyBtn.textContent = valid ? `Продолжить · ${formatTon(amountTon)} GRAM` : 'Проверьте адрес';
    return valid;
  };

  document.querySelectorAll('.crypto-product-net').forEach(button => {
    button.addEventListener('click', () => {
      document.querySelectorAll('.crypto-product-net').forEach(item => {
        item.classList.remove('btn-primary');
        item.classList.add('btn-outline');
      });
      button.classList.remove('btn-outline');
      button.classList.add('btn-primary');
      selectedNetwork = button.dataset.net;
      walletEl.placeholder = `Адрес ${selectedNetwork}`;
      refreshValidation();
    });
  });
  walletEl.addEventListener('input', refreshValidation);
  walletEl.addEventListener('paste', () => setTimeout(refreshValidation, 0));
  walletEl.addEventListener('blur', refreshValidation);

  buyBtn.addEventListener('click', async () => {
    if (!selectedNetwork || !refreshValidation()) {
      showToast('Проверьте выбранную сеть и адрес', 'error');
      return;
    }
    const wallet = walletEl.value.trim();
    const buyerContact = requestBuyerContact(); if (!buyerContact) return;
    try {
      const order = await createCryptoProductOrder({ product, network: selectedNetwork, wallet, buyerContact });
      renderTonOrderPayment(order, `${product.title} · ${selectedNetwork}`, `Токен будет отправлен на ${wallet}`);
    } catch (error) { showToast(error.message, 'error'); }
  });
}

function renderTonOrderPayment(order, orderTitle, receiveDescription) {
  const body = document.getElementById('modalBody');
  body.innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;">
      <h2 style="margin:0;font-family:'Orbitron',sans-serif;font-size:1.12rem;flex:1;">Оплата заказа <span style="color:var(--text-muted);font-size:0.85rem;">#${escapeHtml(order.id.replace(/^ORD-/, ''))}</span></h2>
    </div>
    <div style="background:rgba(255,255,255,0.04);border:1px solid var(--border);border-radius:14px;padding:14px;margin-bottom:14px;">
      <div style="font-weight:700;margin-bottom:6px;">${escapeHtml(orderTitle)}</div>
      <div style="font-size:1.4rem;font-weight:700;color:var(--accent);">${formatTon(order.tonAmount)} GRAM</div>
      <div style="margin-top:6px;color:var(--text-muted);font-size:0.82rem;word-break:break-word;">${escapeHtml(receiveDescription)}</div>
    </div>
    <div style="margin-bottom:12px;">
      <div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:6px;">Адрес оплаты (сеть GRAM)</div>
      <div style="display:flex;gap:8px;align-items:center;">
        <code id="payTonAddr" style="flex:1;min-width:0;word-break:break-all;font-size:0.8rem;background:rgba(255,255,255,0.06);padding:10px 12px;border-radius:10px;border:1px solid var(--border);">${escapeHtml(getTonAddress())}</code>
        <button type="button" class="btn btn-outline" id="copyTonAddrBtn" style="white-space:nowrap;padding:10px 12px;">Копировать</button>
      </div>
    </div>
    <div style="margin-bottom:12px;">
      <div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:6px;">Обязательный комментарий к переводу (MEMO)</div>
      <div style="display:flex;gap:8px;align-items:center;">
        <code id="payMemoCode" style="flex:1;word-break:break-all;font-size:1rem;font-weight:700;background:rgba(255,255,255,0.06);padding:10px 12px;border-radius:10px;border:1px solid var(--border);">${escapeHtml(order.memo)}</code>
        <button type="button" class="btn btn-outline" id="copyMemoBtn" style="white-space:nowrap;padding:10px 12px;">Копировать</button>
      </div>
    </div>
    <div id="payStatusBlock" style="text-align:center;padding:18px 12px;margin-bottom:12px;">
      <div class="pay-spinner" id="paySpinner" aria-hidden="true"></div>
      <div id="payStatus" style="margin-top:12px;color:var(--text-muted);font-size:0.95rem;">Ожидаем поступление GRAM</div>
      <div id="payStatusSub" style="margin-top:4px;font-size:0.8rem;color:var(--text-muted);">Проверяем транзакцию в блокчейне по точной сумме и уникальному MEMO.</div>
    </div>
    <button type="button" class="btn btn-outline" style="width:100%;" id="cancelPayBtn">Отменить заказ</button>
  `;
  bindCopyTonAddr();

  document.getElementById('copyMemoBtn')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(order.memo);
      showToast('MEMO скопирован', 'success');
    } catch {
      showToast(order.memo, 'success');
    }
  });

  let paymentConfirmed = false;
  document.getElementById('cancelPayBtn')?.addEventListener('click', () => {
    if (paymentConfirmed) {
      closeModal();
      return;
    }
    stopPaymentPoll();
    updateOrder(order.id, { status: 'cancelled' });
    closeModal();
  });

  const statusEl = document.getElementById('payStatus');
  const statusSub = document.getElementById('payStatusSub');
  const spinnerEl = document.getElementById('paySpinner');
  startPaymentPoll(order.id, hit => {
    paymentConfirmed = true;
    if (spinnerEl) {
      spinnerEl.classList.remove('pay-spinner');
      spinnerEl.classList.add('pay-check');
      spinnerEl.textContent = '✓';
    }
    if (statusEl) statusEl.innerHTML = '<span style="color:#2ecc71;font-weight:600;">Платёж подтверждён в GRAM</span>';
    if (statusSub) statusSub.textContent = `Получено ${formatTon(hit.valueTon)} GRAM. Следующий шаг — отправка токена продавцом вручную.`;
    const cancelBtn = document.getElementById('cancelPayBtn');
    if (cancelBtn) {
      cancelBtn.textContent = 'Закрыть';
    }
    showToast('GRAM-платёж найден в блокчейне', 'success');
  }, (tries, error) => {
    if (statusSub) statusSub.textContent = error
      ? `Проверка #${tries}: ${error}`
      : `Проверка #${tries} · обновление примерно раз в 7 секунд`;
  });
}

function openProductModal(id) {
  const p = products.find(x => x.id === id);
  if (!p) return;
  const body = document.getElementById('modalBody');
  loadProductReviews(id);

  // Community listings are inquiry-only; site-owner payment settings never apply to them.
  if (p.category === 'ai') { renderAiProductModal(p, body); return; }
  if (p.isCommunitySeller) {
    body.innerHTML = `
      <div class="product-modal-service-visual">${renderProductGallery(p)}</div>
      <div class="product-category">${escapeHtml(getCategoryName(p.category))}</div>
      <h2 class="product-modal-title" style="margin:8px 0 10px;font-family:'Orbitron',sans-serif;">${getProductTitleMarkup(p, p.title, 'modal')}</h2>
      <div class="product-seller" style="margin-bottom:10px;">Продавец: ${escapeHtml(p.sellerLabel)}</div>
      <div class="product-price" style="margin-bottom:14px;">${p.price > 0 ? formatPrice(p.price) + ' <span>₽</span>' : 'Цена по запросу'}${Number(p.priceTon) > 0 ? ' · ' + formatListingGram(p.priceTon) + ' <span>TON</span>' : ''}</div>
      <p style="color:var(--text-muted);line-height:1.6;margin-bottom:14px;">${escapeHtml(p.description || 'Нет описания')}</p>
      <p style="color:var(--text-muted);font-size:.84rem;margin-bottom:14px;">Это объявление стороннего продавца. Оплату, наличие и доставку необходимо согласовать непосредственно с продавцом. Не переводите средства на общий кошелёк сайта по этому объявлению.</p>
      <button class="btn btn-primary" style="width:100%;" id="communitySellerContactBtn">Отправить заявку продавцу</button>
    `;
    document.getElementById('productModal').classList.add('open');
    bindProductGallery(body, p);
    document.getElementById('communitySellerContactBtn').addEventListener('click', async () => {
      const buyerContact = requestBuyerContact(); if (!buyerContact) return;
      try {
        const order = await createServiceOrder({ product: p, buyerContact, details: 'Покупатель отправил заявку. Свяжитесь для уточнения наличия, оплаты и доставки.' });
        showToast('Заявка ' + order.id + ' отправлена продавцу', 'success');
        closeModal();
      } catch (error) { showToast(error.message || 'Не удалось отправить заявку.', 'error'); }
    });
    return;
  }

  if (p.special === 'stars') {
    const starRub = Number(p.price) > 0 ? Number(p.price) : STAR_PRICE;
    const starGram = Number(p.priceTon) > 0 ? Number(p.priceTon) : null;
    body.innerHTML = `
      <div class="product-modal-service-visual">${renderProductGallery(p, getProductTitleBrandMarkup(p, 'modal') || getCategoryEmoji(p.category))}</div>
      <div class="product-category">Telegram</div>
      <h2 class="product-modal-title" style="margin:8px 0 12px;font-family:'Orbitron',sans-serif;">${getProductTitleMarkup(p, 'Telegram Stars', 'modal')}</h2>
      <p style="color:var(--text-muted);line-height:1.5;margin-bottom:18px;">От 50 до 10 000 Stars. Только цифры и латинский username.</p>
      <div class="form-group">
        <label>Количество Stars (50–10000)</label>
        <input type="text" inputmode="numeric" id="starsQty" value="100" maxlength="5" style="width:100%;padding:10px 14px;background:rgba(255,255,255,0.06);border:1px solid var(--border);border-radius:8px;color:#fff;">
      </div>
      <div class="form-group">
        <label>Username получателя (без @)</label>
        <input type="text" id="starsUser" placeholder="username" maxlength="32" autocomplete="off" style="width:100%;padding:10px 14px;background:rgba(255,255,255,0.06);border:1px solid var(--border);border-radius:8px;color:#fff;">
      </div>
      <div class="product-price" style="margin:12px 0 18px;" id="starsTotal">Итого: ${formatPrice(100 * starRub)} ₽${starGram ? ' · ' + formatListingGram(100 * starGram) + ' GRAM' : ''}</div>
      <button class="btn btn-primary" style="width:100%;" id="starsBuyBtn">Оформить</button>
    `;
    document.getElementById('productModal').classList.add('open');
    bindProductGallery(body, p);
    const qtyInput = document.getElementById('starsQty');
    const userInput = document.getElementById('starsUser');
    const totalEl = document.getElementById('starsTotal');
    sanitizeStarsQty(qtyInput);
    sanitizeUsernameInput(userInput);
    const updateTotal = () => {
      let q = parseInt(qtyInput.value, 10) || 0;
      if (q < 50) q = 50;
      if (q > 10000) q = 10000;
      const rubTotal = Math.round(q * starRub * 100) / 100;
      const gramTotal = starGram ? Math.round(q * starGram * 100) / 100 : null;
      totalEl.textContent = `Итого: ${formatPrice(rubTotal)} ₽${gramTotal ? ' · ' + formatListingGram(gramTotal) + ' GRAM' : ''}`;
    };
    qtyInput.addEventListener('input', updateTotal);
    updateTotal();
    document.getElementById('starsBuyBtn').addEventListener('click', async () => {
      let q = parseInt(qtyInput.value, 10);
      if (isNaN(q) || q < 50 || q > 10000) {
        showToast('Количество Stars: от 50 до 10 000', 'error');
        return;
      }
      const user = (userInput.value || '').trim();
      if (!isValidTelegramUsername(user)) {
        showToast('Username: 5–32 символа, латиница, начинается с буквы', 'error');
        return;
      }
      const buyerContact = requestBuyerContact(); if (!buyerContact) return;
      try {
        const order = await createServiceOrder({ product: p, username: user, quantity: q, buyerContact });
        showToast(`Заявка ${order.id}: ${q} Stars → @${user} отправлена продавцу`, 'success');
        closeModal();
      } catch (error) { showToast(error.message, 'error'); }
    });
    return;
  }

  if (p.special === 'premium') {
    const premiumPrices = getTelegramPremiumPrices(p);
    const premiumGramPrices = getTelegramPremiumGramPrices(p);
    body.innerHTML = `
      <div class="product-modal-service-visual">${renderProductGallery(p, getProductTitleBrandMarkup(p, 'modal') || getCategoryEmoji(p.category))}</div>
      <div class="product-category">Telegram</div>
      <h2 class="product-modal-title" style="margin:8px 0 12px;font-family:'Orbitron',sans-serif;">${getProductTitleMarkup(p, 'Telegram Premium', 'modal')}</h2>
      <p style="color:var(--text-muted);line-height:1.5;margin-bottom:18px;">Выберите срок подписки</p>
      <div class="premium-options" style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:18px;">
        ${[3,6,12,24].map(m => `
          <button class="btn btn-outline premium-opt" data-months="${m}" style="padding:14px;">
            <div style="font-weight:700;font-size:1.1rem;">${m} мес.</div>
            <div style="color:var(--accent);margin-top:4px;">${formatPrice(premiumPrices[m])} ₽${premiumGramPrices[m] ? ' · ' + formatListingGram(premiumGramPrices[m]) + ' GRAM' : ''}</div>
          </button>
        `).join('')}
      </div>
      <div class="form-group">
        <label>Username получателя (без @)</label>
        <input type="text" id="premiumUser" placeholder="username" maxlength="32" autocomplete="off" style="width:100%;padding:10px 14px;background:rgba(255,255,255,0.06);border:1px solid var(--border);border-radius:8px;color:#fff;">
      </div>
      <button class="btn btn-primary" style="width:100%;margin-top:8px;" id="premiumBuyBtn" disabled>Выберите срок</button>
    `;
    document.getElementById('productModal').classList.add('open');
    bindProductGallery(body, p);
    sanitizeUsernameInput(document.getElementById('premiumUser'));
    let selectedMonths = null;
    document.querySelectorAll('.premium-opt').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.premium-opt').forEach(b => {
          b.style.borderColor = '';
          b.style.background = '';
        });
        btn.style.borderColor = 'var(--accent)';
        btn.style.background = 'rgba(230,57,70,0.15)';
        selectedMonths = parseInt(btn.dataset.months, 10);
        const buyBtn = document.getElementById('premiumBuyBtn');
        buyBtn.disabled = false;
        buyBtn.textContent = `Купить на ${selectedMonths} мес. — ${formatPrice(premiumPrices[selectedMonths])} ₽${premiumGramPrices[selectedMonths] ? ' · ' + formatListingGram(premiumGramPrices[selectedMonths]) + ' GRAM' : ''}`;
      });
    });
    document.getElementById('premiumBuyBtn').addEventListener('click', async () => {
      if (!selectedMonths) return;
      const user = (document.getElementById('premiumUser').value || '').trim();
      if (!isValidTelegramUsername(user)) {
        showToast('Username: 5–32 символа, латиница, начинается с буквы', 'error');
        return;
      }
      const buyerContact = requestBuyerContact(); if (!buyerContact) return;
      try {
        const order = await createServiceOrder({ product: p, username: user, months: selectedMonths, buyerContact });
        showToast(`Заявка ${order.id}: Premium ${selectedMonths} мес. → @${user} отправлена продавцу`, 'success');
        closeModal();
      } catch (error) { showToast(error.message, 'error'); }
    });
    return;
  }


  if (p.category === 'crypto' && p.special !== 'usdt') {
    openFixedCryptoProductModal(p, body);
    return;
  }

  if (p.special === 'usdt') {
    const exchange = getUsdtExchangeConfig(p);
    if (!exchange.enabled) {
      body.innerHTML = '<div class="product-modal-service-visual">' + renderProductGallery(p) + '</div><p class="empty-state">Обмен GRAM → USDT временно отключён владельцем сайта.</p>';
      document.getElementById('productModal').classList.add('open');
      bindProductGallery(body, p);
      return;
    }
    const minimumGram = usdtToTon(exchange.minUsd, exchange);
    const enabledNetworks = getProductNetworks(p);
    body.innerHTML = `
      <div class="product-modal-service-visual">${renderProductGallery(p)}</div>
      <h2 class="product-modal-title" style="margin:0 0 4px;font-family:'Orbitron',sans-serif;text-align:center;font-size:1.25rem;">${getProductTitleMarkup(p, 'Обмен GRAM → USDT', 'modal')}</h2>
      <p style="color:var(--text-muted);text-align:center;margin:0 0 14px;font-size:0.9rem;">Оплата только в GRAM · минимум $${exchange.minUsd} USDT · сети: ${enabledNetworks.join(', ')}</p>

      <div class="form-group" style="margin-bottom:12px;">
        <label>Пара (сеть получения USDT)</label>
        <div id="usdtNetworks" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:6px;">
          ${enabledNetworks.map(n => `
            <button type="button" class="btn btn-outline usdt-net" data-net="${n}" style="padding:8px 12px;min-width:56px;font-size:0.85rem;">GRAM → ${n}</button>
          `).join('')}
        </div>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
        <div style="background:rgba(255,255,255,0.05);border:1px solid var(--border);border-radius:12px;padding:12px;">
          <div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:6px;">Вы отправляете</div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <input type="text" inputmode="decimal" id="usdtSendTon" value="${minimumGram}" maxlength="10"
              style="width:100%;background:transparent;border:none;outline:none;color:#fff;font-size:1.35rem;font-weight:700;padding:0;">
            <div style="display:flex;align-items:center;gap:6px;background:rgba(0,136,204,0.2);border:1px solid rgba(0,136,204,0.45);border-radius:20px;padding:4px 10px;font-size:0.85rem;font-weight:600;white-space:nowrap;">
              ◆ GRAM
            </div>
          </div>
          <div id="usdtSendHint" style="font-size:0.75rem;color:var(--text-muted);margin-top:6px;">к оплате в сети GRAM · мин. ${formatTon(minimumGram)}</div>
        </div>
        <div style="background:rgba(255,255,255,0.05);border:1px solid var(--border);border-radius:12px;padding:12px;">
          <div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:6px;">Вы получаете</div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <input type="text" inputmode="numeric" id="usdtAmount" value="${exchange.minUsd}" maxlength="8"
              style="width:100%;background:transparent;border:none;outline:none;color:#fff;font-size:1.35rem;font-weight:700;padding:0;">
            <div id="usdtRecvBadge" style="display:flex;align-items:center;gap:6px;background:rgba(38,161,123,0.2);border:1px solid rgba(38,161,123,0.45);border-radius:20px;padding:4px 10px;font-size:0.8rem;font-weight:600;white-space:nowrap;">
              USDT
            </div>
          </div>
          <div id="usdtRecvHint" style="font-size:0.75rem;color:var(--text-muted);margin-top:6px;">выберите сеть пары</div>
        </div>
      </div>

      <div style="background:rgba(255,255,255,0.04);border-radius:10px;padding:10px 12px;margin-bottom:12px;font-size:0.85rem;color:var(--text-muted);display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <span>Курс по объёму: <span id="usdtRateLine">$${exchange.minUsd} → ${formatTon(minimumGram)} GRAM</span></span>
        <span id="usdtPairLine" style="color:var(--accent);font-weight:600;">Пара не выбрана</span>
      </div>

      <div class="form-group">
        <label>Адрес получателя USDT</label>
        <div style="position:relative;">
          <input type="text" id="usdtWallet" placeholder="Сначала выберите пару, затем вставьте адрес" spellcheck="false" autocomplete="off" style="width:100%;padding:10px 36px 10px 14px;background:rgba(255,255,255,0.06);border:1px solid var(--border);border-radius:8px;color:#fff;font-family:monospace;font-size:0.85rem;">
          <span id="usdtWalletMark" style="position:absolute;right:12px;top:50%;transform:translateY(-50%);font-size:1.1rem;display:none;"></span>
        </div>
        <div id="usdtWalletHint" style="margin-top:6px;font-size:0.85rem;color:var(--text-muted);"></div>
      </div>

      ${paymentBoxHtml('К оплате: <strong id="payBoxTonLabel">' + formatTon(minimumGram) + ' GRAM</strong>')}
      <button class="btn btn-primary" style="width:100%;margin-top:14px;" id="usdtBuyBtn" disabled>Выберите пару</button>
    `;
    document.getElementById('productModal').classList.add('open');
    bindProductGallery(body, p);
    let selectedNet = null;
    const amountEl = document.getElementById('usdtAmount');
    const buyBtn = document.getElementById('usdtBuyBtn');
    const walletEl = document.getElementById('usdtWallet');
    const markEl = document.getElementById('usdtWalletMark');
    const hintEl = document.getElementById('usdtWalletHint');
    const sendTonEl = document.getElementById('usdtSendTon');
    const rateLine = document.getElementById('usdtRateLine');
    const pairLine = document.getElementById('usdtPairLine');
    const recvBadge = document.getElementById('usdtRecvBadge');
    const recvHint = document.getElementById('usdtRecvHint');

    function refreshWalletValidation() {
      const val = (walletEl.value || '').trim();
      if (!selectedNet) {
        markEl.style.display = 'none';
        hintEl.style.color = 'var(--text-muted)';
        hintEl.textContent = 'Сначала выберите пару GRAM → сеть';
        walletEl.style.borderColor = '';
        return false;
      }
      if (!val) {
        markEl.style.display = 'none';
        hintEl.style.color = 'var(--text-muted)';
        hintEl.textContent = networkAddressHint(selectedNet);
        walletEl.style.borderColor = '';
        return false;
      }
      if (isValidAddressForNetwork(val, selectedNet)) {
        markEl.style.display = 'inline';
        markEl.textContent = '✓';
        markEl.style.color = '#2ecc71';
        hintEl.style.color = '#2ecc71';
        hintEl.textContent = 'Адрес подходит для сети ' + selectedNet;
        walletEl.style.borderColor = 'rgba(46,204,113,0.7)';
        return true;
      }
      markEl.style.display = 'inline';
      markEl.textContent = '✕';
      markEl.style.color = '#e63946';
      hintEl.style.color = '#e63946';
      hintEl.textContent = 'Не похоже на адрес сети ' + selectedNet;
      walletEl.style.borderColor = 'rgba(230,57,70,0.8)';
      return false;
    }

    let editingField = null; // 'usd' | 'ton' — чтобы не зацикливать пересчёт

    function getCurrentUsd() {
      let usd = parseInt(String(amountEl.value).replace(/\D/g, ''), 10);
      return isNaN(usd) ? 0 : usd;
    }

    function getCurrentTon() {
      const raw = String(sendTonEl.value || '').replace(',', '.').replace(/[^\d.]/g, '');
      const t = parseFloat(raw);
      return isNaN(t) ? 0 : t;
    }

    function syncFromUsd() {
      const usd = getCurrentUsd();
      const validUsd = Number.isSafeInteger(usd) && usd >= exchange.minUsd && usd <= 1_000_000;
      const ton = validUsd ? usdtToTon(usd, exchange) : minimumGram;
      if (editingField !== 'ton') sendTonEl.value = validUsd ? String(ton) : '';
      updatePayAndBtn(usd >= exchange.minUsd ? usd : 0, ton);
    }

    function syncFromTon() {
      let ton = getCurrentTon();
      if (ton > 0 && ton < minimumGram) ton = minimumGram;
      const usd = ton >= minimumGram ? tonToUsdt(ton, exchange) : exchange.minUsd;
      if (editingField !== 'usd') {
        amountEl.value = ton >= minimumGram ? String(usd) : '';
      }
      updatePayAndBtn(ton >= minimumGram ? usd : 0, ton >= minimumGram ? ton : usdtToTon(exchange.minUsd, exchange));
    }

    function updatePayAndBtn(usd, ton) {
      if (rateLine) rateLine.textContent = `$${exchange.minUsd} → ${formatTon(minimumGram)} GRAM · базовая оплата + курс`;
      const validAmount = Number.isSafeInteger(usd) && usd >= exchange.minUsd && usd <= 1_000_000;
      const payLabel = document.getElementById('payBoxTonLabel');
      const effectiveTon = validAmount ? usdtToTon(usd, exchange) : minimumGram;
      if (payLabel) payLabel.textContent = formatTon(effectiveTon);
      const box = document.getElementById('tonPayAmount');
      if (box) box.textContent = formatTon(effectiveTon);
      if (selectedNet) {
        buyBtn.disabled = !validAmount;
        buyBtn.textContent = validAmount ? `Обменять · ${formatTon(effectiveTon)} → USDT ${selectedNet}` : (usd > 1_000_000 ? 'Максимум $1 000 000' : `Минимум $${exchange.minUsd}`);
        if (pairLine) pairLine.textContent = `GRAM → USDT (${selectedNet})`;
        if (recvBadge) recvBadge.textContent = `USDT · ${selectedNet}`;
        if (recvHint) recvHint.textContent = selectedNet + ' · от $' + exchange.minUsd;
      } else {
        buyBtn.disabled = true;
        buyBtn.textContent = 'Выберите пару';
        if (pairLine) pairLine.textContent = 'Пара не выбрана';
        if (recvBadge) recvBadge.textContent = 'USDT';
        if (recvHint) recvHint.textContent = 'выберите сеть пары';
      }
    }

    function updateUsdtPrice() {
      // legacy name — keep for net buttons etc.
      if (editingField === 'ton') syncFromTon();
      else syncFromUsd();
    }

    walletEl.addEventListener('input', refreshWalletValidation);
    walletEl.addEventListener('paste', () => setTimeout(refreshWalletValidation, 0));
    walletEl.addEventListener('blur', refreshWalletValidation);

    amountEl.addEventListener('input', () => {
      editingField = 'usd';
      amountEl.value = amountEl.value.replace(/\D/g, '');
      syncFromUsd();
    });
    amountEl.addEventListener('blur', () => {
      editingField = null;
      let usd = getCurrentUsd();
      if (usd > 0 && usd < exchange.minUsd) {
        amountEl.value = String(exchange.minUsd);
        syncFromUsd();
      }
    });

    sendTonEl.addEventListener('input', () => {
      editingField = 'ton';
      // разрешаем цифры и одну точку/запятую
      let v = sendTonEl.value.replace(',', '.').replace(/[^\d.]/g, '');
      const parts = v.split('.');
      if (parts.length > 2) v = parts[0] + '.' + parts.slice(1).join('');
      if (parts[1] && parts[1].length > 2) v = parts[0] + '.' + parts[1].slice(0, 2);
      sendTonEl.value = v;
      syncFromTon();
    });
    sendTonEl.addEventListener('blur', () => {
      editingField = null;
      let ton = getCurrentTon();
      if (ton > 0 && ton < minimumGram) {
        sendTonEl.value = String(minimumGram);
        syncFromTon();
      } else if (ton >= minimumGram) {
        // нормализуем до 2 знаков
        const t = Math.round(ton * 100) / 100;
        sendTonEl.value = String(t);
        syncFromTon();
      }
    });

    document.querySelectorAll('.usdt-net').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.usdt-net').forEach(b => {
          b.classList.remove('btn-primary');
          b.classList.add('btn-outline');
        });
        btn.classList.remove('btn-outline');
        btn.classList.add('btn-primary');
        selectedNet = btn.dataset.net;
        updateUsdtPrice();
        refreshWalletValidation();
      });
    });

    bindCopyTonAddr();
    syncFromUsd();
    refreshWalletValidation();

    buyBtn.addEventListener('click', async () => {
      if (!currentUser) { navigateTo('account'); showToast('Войдите или зарегистрируйтесь, чтобы оформить заказ', 'error'); return; }
      if (!selectedNet) {
        showToast('Выберите пару (сеть USDT)', 'error');
        return;
      }
      let usd = getCurrentUsd();
      let ton = getCurrentTon();
      // если пользователь ввёл GRAM — берём USD из формулы, и наоборот
      if (ton >= minimumGram && (usd < exchange.minUsd || Math.abs(usdtToTon(usd, exchange) - ton) > 0.02)) {
        usd = tonToUsdt(ton, exchange);
        amountEl.value = String(usd);
      }
      if (!Number.isSafeInteger(usd) || usd < exchange.minUsd || usd > 1_000_000) {
        showToast(`Минимум от $${exchange.minUsd} (${formatTon(minimumGram)} GRAM)`, 'error');
        return;
      }
      ton = usdtToTon(usd, exchange);
      const wallet = (walletEl.value || '').trim();
      if (!wallet) {
        showToast('Укажите адрес получателя USDT', 'error');
        return;
      }
      if (!isValidAddressForNetwork(wallet, selectedNet)) {
        showToast('Не похоже на адрес сети ' + selectedNet, 'error');
        refreshWalletValidation();
        return;
      }
      const buyerContact = requestBuyerContact(); if (!buyerContact) return;
      let order;
      try { order = await createUsdtOrder({ usd, network: selectedNet, wallet, buyerContact }); }
      catch (error) { showToast(error.message, 'error'); return; }
      const payAddr = getTonAddress();
      const shortRecv = wallet.length > 14 ? wallet.slice(0, 6) + '…' + wallet.slice(-4) : wallet;
      body.innerHTML = `
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;">
          <button type="button" id="payBackBtn" class="btn btn-outline" style="padding:6px 10px;font-size:0.85rem;">← Обмен</button>
          <h2 style="margin:0;font-family:'Orbitron',sans-serif;font-size:1.15rem;flex:1;">Оплата <span style="color:var(--text-muted);font-weight:500;font-size:0.9rem;">#${escapeHtml(order.id.replace(/^ORD-/, ''))}</span></h2>
        </div>

        <div style="background:rgba(255,255,255,0.04);border:1px solid var(--border);border-radius:14px;padding:16px;margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:10px;">
            <div style="font-size:0.8rem;color:var(--text-muted);">Отправьте</div>
            <div style="font-size:0.75rem;color:var(--text-muted);">Курс зафиксирован</div>
          </div>
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;">
            <div style="width:36px;height:36px;border-radius:50%;background:rgba(0,136,204,0.25);display:flex;align-items:center;justify-content:center;font-weight:700;color:#0098ea;">◆</div>
            <div style="font-size:1.45rem;font-weight:700;letter-spacing:0.02em;">${formatTon(ton)} <span style="font-size:0.95rem;font-weight:600;color:var(--text-muted);">GRAM</span></div>
          </div>
          <div style="font-size:0.85rem;color:var(--text-muted);">
            Получите <strong style="color:#fff;">$${formatPrice(usd)} USDT</strong>
            <span style="color:var(--accent);">· ${escapeHtml(selectedNet)}</span>
            на <code style="font-size:0.8rem;">${escapeHtml(shortRecv)}</code>
          </div>
        </div>

        <div style="margin-bottom:12px;">
          <div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:6px;">Кошелёк для оплаты (сеть GRAM)</div>
          <div style="display:flex;gap:8px;align-items:center;">
            <code id="payTonAddr" style="flex:1;min-width:0;word-break:break-all;font-size:0.8rem;background:rgba(255,255,255,0.06);padding:10px 12px;border-radius:10px;border:1px solid var(--border);">${escapeHtml(payAddr)}</code>
            <button type="button" class="btn btn-outline" id="copyTonAddrBtn" style="white-space:nowrap;padding:10px 12px;" title="Копировать">⧉</button>
          </div>
        </div>

        <div style="margin-bottom:12px;">
          <div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:6px;">Комментарий к переводу <span style="color:#f0a020;">(обязательно)</span></div>
          <div style="display:flex;gap:8px;align-items:center;">
            <code id="payMemoCode" style="flex:1;font-size:1rem;font-weight:700;letter-spacing:0.06em;background:rgba(255,255,255,0.06);padding:10px 12px;border-radius:10px;border:1px solid var(--border);color:#fff;">${escapeHtml(order.memo)}</code>
            <button type="button" class="btn btn-outline" id="copyMemoBtn" style="white-space:nowrap;padding:10px 12px;" title="Копировать">⧉</button>
          </div>
        </div>

        <div style="background:rgba(240,160,32,0.12);border:1px solid rgba(240,160,32,0.35);border-radius:12px;padding:12px 14px;margin-bottom:14px;font-size:0.85rem;line-height:1.45;color:#f5d9a0;">
          <strong style="color:#f0a020;">⚠ Комментарий (MEMO) к переводу обязателен.</strong><br>
          Отправляйте GRAM строго с этим комментарием — без него платёж может не зачислиться автоматически.
        </div>

        <div id="payStatusBlock" style="text-align:center;padding:18px 12px;margin-bottom:12px;">
          <div class="pay-spinner" id="paySpinner" aria-hidden="true"></div>
          <div id="payStatus" style="margin-top:12px;color:var(--text-muted);font-size:0.95rem;">
            Ожидаем поступление GRAM
          </div>
          <div id="payStatusSub" style="margin-top:4px;font-size:0.8rem;color:var(--text-muted);opacity:0.85;">
            Как только платёж придёт с этим комментарием, статус обновится
          </div>
        </div>

        <button type="button" class="btn btn-outline" style="width:100%;margin-top:4px;" id="cancelPayBtn">Отменить заказ</button>
        <div style="text-align:center;margin-top:14px;font-size:0.85rem;">
          <a href="https://t.me/kesoidik" target="_blank" rel="noopener noreferrer" style="color:var(--text-muted);text-decoration:none;">
            Вопрос по заявке? <span style="color:var(--accent);text-decoration:underline;">Поддержка</span>
          </a>
        </div>
      `;
      bindCopyTonAddr();
      const copyMemoBtn = document.getElementById('copyMemoBtn');
      if (copyMemoBtn) {
        copyMemoBtn.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(order.memo);
            showToast('Комментарий скопирован', 'success');
          } catch {
            showToast(order.memo, 'success');
          }
        });
      }
      document.getElementById('payBackBtn')?.addEventListener('click', () => {
        stopPaymentPoll();
        updateOrder(order.id, { status: 'cancelled' });
        closeModal();
      });
      const statusEl = document.getElementById('payStatus');
      const statusSub = document.getElementById('payStatusSub');
      const spinnerEl = document.getElementById('paySpinner');
      let paymentConfirmed = false;
      document.getElementById('cancelPayBtn').addEventListener('click', () => {
        if (paymentConfirmed) {
          closeModal();
          return;
        }
        stopPaymentPoll();
        updateOrder(order.id, { status: 'cancelled' });
        closeModal();
        showToast('Заказ отменён', 'error');
      });
      startPaymentPoll(order.id, (hit) => {
        paymentConfirmed = true;
        if (spinnerEl) {
          spinnerEl.classList.remove('pay-spinner');
          spinnerEl.classList.add('pay-check');
          spinnerEl.innerHTML = '✓';
        }
        if (statusEl) {
          statusEl.innerHTML = `<span style="color:#2ecc71;font-weight:600;">Оплата получена</span>`;
        }
        if (statusSub) {
          statusSub.textContent = `Получено ${formatTon(hit.valueTon)} GRAM. Продавцу нужно вручную отправить USDT в сети ${selectedNet} на указанный адрес. Для связи используйте поддержку.`;
        }
        const cancelBtn = document.getElementById('cancelPayBtn');
        if (cancelBtn) {
          cancelBtn.textContent = 'Закрыть';
        }
        showToast('GRAM получен. Нужна ручная отправка токена продавцом.', 'success');
      }, (tries, err) => {
        if (!statusSub) return;
        if (err) {
          statusSub.textContent = `Проверка #${tries}: ${err}`;
        } else {
          statusSub.textContent = `Проверка #${tries} · обновляем каждые 5 сек`;
        }
      });
    });

return;
  }

  // Default product modal
  const tonPay = p.priceTon != null && p.priceTon > 0 ? formatListingGram(p.priceTon) + ' TON' : null;
  body.innerHTML = `
    <div class="product-modal-service-visual">${renderProductGallery(p)}</div>
    <div class="product-category">${getCategoryName(p.category)}</div>
    <h2 class="product-modal-title" style="margin:8px 0 12px;font-family:'Orbitron',sans-serif;">${getProductTitleMarkup(p, p.title, 'modal')}</h2>
    <div class="product-price" style="margin-bottom:16px;">
      ${p.price > 0 ? formatPrice(p.price) + ' <span>₽</span>' : ''}
      ${tonPay ? (p.price > 0 ? ' · ' : '') + tonPay : (p.price > 0 ? '' : 'Цена по запросу')}
    </div>
    <p style="color:var(--text-muted);line-height:1.6;margin-bottom:12px;">${escapeHtml(p.description || 'Нет описания')}</p>
    ${tonPay ? paymentBoxHtml('К оплате: <strong>' + tonPay + '</strong>') : paymentBoxHtml('Оплата в GRAM (сумма по договорённости)')}
    <button class="btn btn-primary" style="width:100%;margin-top:14px;" id="defaultBuyBtn">Я оплатил / связаться</button>
  `;
  document.getElementById('productModal').classList.add('open');
  bindProductGallery(body, p);
  bindCopyTonAddr();
  document.getElementById('defaultBuyBtn').addEventListener('click', async () => {
    const buyerContact = requestBuyerContact(); if (!buyerContact) return;
    try {
      const order = await createServiceOrder({ product: p, buyerContact, details: tonPay ? `Клиент нажал «Я оплатил / связаться». Цена: ${tonPay}` : 'Покупатель просит связаться для уточнения оплаты' });
      showToast(`Заявка ${order.id} отправлена продавцу`, 'success');
      closeModal();
    } catch (error) { showToast(error.message, 'error'); }
  });
}

function closeModal() {
  stopPaymentPoll();
  document.getElementById('productModal').classList.remove('open');
}

// ===================== TOAST =====================
function showToast(msg, type = 'success') {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.className = `toast show ${type}`;
  setTimeout(() => toast.classList.remove('show'), 2800);
}

// Make functions global for onclick
window.editProduct = editProduct;
window.quickPrice = quickPrice;
window.toggleActive = toggleActive;
window.deleteProduct = deleteProduct;
window.showDepositInstructionsBeforeDeposit = showDepositInstructionsBeforeDeposit;

function getCategoryName(cat) {
  const map = { games: 'Игры', accounts: 'Аккаунты', keys: 'Ключи', other: 'Другое', telegram: 'Telegram', crypto: 'Крипто' };
  return map[cat] || cat;
}

function getCategoryEmoji(cat) {
  const map = { games: '🎮', accounts: '👤', keys: '🔑', other: '📦', telegram: '✈️', crypto: '₮' };
  return map[cat] || '📦';
}

function formatPrice(n) {
  return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(Number(n) || 0);
}
function formatTon(n) {
  return new Intl.NumberFormat('ru-RU', {
    maximumFractionDigits: 4
  }).format(Number(n) || 0);
}
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function requestBuyerContact() {
  const previous = localStorage.getItem('bm_buyer_contact') || '';
  const value = window.prompt('Оставьте контакт для связи по заказу (Telegram @username, email или телефон):', previous);
  if (value === null) return '';
  const contact = value.trim().slice(0, 120);
  if (contact.length < 3) { showToast('Укажите корректный контакт для связи', 'error'); return ''; }
  localStorage.setItem('bm_buyer_contact', contact);
  return contact;
}

async function createUsdtOrder({ usd, network, wallet, buyerContact }) {
  const result = await apiRequest('/api/orders', {
    method: 'POST', body: JSON.stringify({ type: 'usdt', usd, network, wallet, buyerContact })
  });
  const order = result.order;
  orders.unshift(order);
  renderMyOrders();
  return order;
}

async function createCryptoProductOrder({ product, network, wallet, buyerContact }) {
  const result = await apiRequest('/api/orders', {
    method: 'POST', body: JSON.stringify({ type: 'crypto_product', productId: product.id, network, wallet, buyerContact })
  });
  const order = result.order;
  orders.unshift(order);
  renderMyOrders();
  return order;
}

async function createServiceOrder({ product, username = '', quantity, months, details, buyerContact }) {
  const result = await apiRequest('/api/orders', {
    method: 'POST', body: JSON.stringify({ type: 'service', productId: product.id, username, quantity, months, details, buyerContact })
  });
  const order = result.order;
  orders.unshift(order);
  renderMyOrders();
  renderSellerOrders();
  if (isAdmin) renderOrdersTable();
  return order;
}

async function updateOrder(id, patch) {
  const result = await apiRequest(`/api/orders/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify(patch)
  });
  const updated = result.order;
  const index = orders.findIndex(order => order.id === id);
  if (index >= 0) orders[index] = updated; else orders.unshift(updated);
  if (isAdmin) renderOrdersTable();
  renderMyOrders();
  return updated;
}

function stopPaymentPoll() {
  if (activePaymentPoll) {
    clearInterval(activePaymentPoll);
    activePaymentPoll = null;
  }
}

function startPaymentPoll(orderId, onPaid, onTick) {
  stopPaymentPoll();
  const order = orders.find(o => o.id === orderId);
  if (!order) return;
  let tries = 0;
  let checking = false;
  const tick = async () => {
    if (checking) return;
    checking = true;
    tries++;
    if (onTick) onTick(tries);
    try {
      const data = await apiRequest(`/api/orders/${encodeURIComponent(orderId)}/check-payment`, { method: 'POST' });
      const updated = data.order;
      const index = orders.findIndex(o => o.id === orderId);
      if (index >= 0) orders[index] = updated;
      else orders.unshift(updated);
      renderMyOrders();
      if (updated.status === 'paid' || updated.status === 'usdt_sent') {
        stopPaymentPoll();
        if (onPaid) onPaid({ hash: updated.txHash, valueTon: updated.tonAmount });
      }
    } catch (e) {
      console.warn('server payment check', e);
      if (onTick) onTick(tries, e.message || 'ошибка сети');
    } finally {
      checking = false;
    }
    if (tries > 120) stopPaymentPoll();
  };
  tick();
  activePaymentPoll = setInterval(tick, 7000);
}

function renderOrdersTable() {
  const tbody = document.getElementById('ordersTableBody');
  const empty = document.getElementById('ordersEmpty');
  if (!tbody) return;
  if (!orders.length) {
    tbody.innerHTML = '';
    if (empty) empty.style.display = 'block';
    return;
  }
  if (empty) empty.style.display = 'none';
  const statusRu = {
    new: 'Новая заявка',
    awaiting_payment: 'Ждёт GRAM',
    paid: 'GRAM получен',
    usdt_sent: 'Токен отправлен',
    completed: 'Выполнено',
    cancelled: 'Отменён'
  };
  tbody.innerHTML = orders.map(o => `
    <tr>
      <td><code>${escapeHtml(o.id)}</code>${o.memo ? `<br><span style="font-size:0.7rem;color:var(--accent);">MEMO ${escapeHtml(o.memo)}</span>` : ''}</td>
      <td>${escapeHtml(o.productTitle || (o.type === 'usdt' ? 'Покупка USDT' : 'Крипто-товар'))}${o.type === 'usdt' ? `<br>$${formatPrice(o.usd)}` : ''}${o.rubAmount ? `<br>${formatPrice(o.rubAmount)} ₽` : ''}${o.details ? `<br><small>${escapeHtml(o.details)}</small>` : ''}<br><small>${escapeHtml(o.buyerEmail || 'Гость')}</small><br><small>Связь: ${escapeHtml(o.buyerContact || '—')}</small></td>
      <td>${escapeHtml(o.network || '—')}</td>
      <td style="max-width:140px;overflow:hidden;text-overflow:ellipsis;" title="${escapeHtml(o.wallet || '—')}"><code style="font-size:0.75rem;">${escapeHtml(o.wallet || '—')}</code></td>
      <td>${o.tonAmount ? `${formatTon(o.tonAmount)} ${o.type === 'escrow' ? 'TON' : 'GRAM'}` : (o.rubAmount ? `${formatPrice(o.rubAmount)} ₽` : '—')}</td>
      <td>${statusRu[o.status] || escapeHtml(o.status)}</td>
      <td style="white-space:nowrap;">
        ${o.status === 'new' && o.type === 'service' ? `<button class="btn btn-primary" style="padding:4px 8px;font-size:0.8rem;" data-bm-action="completeServiceOrder" data-bm-id="${escapeHtml(o.id)}">Выполнено</button>` : ''}
        ${o.status === 'paid' ? `<button class="btn btn-primary" style="padding:4px 8px;font-size:0.8rem;" data-bm-action="markUsdtSent" data-bm-id="${escapeHtml(o.id)}">Токен отправлен</button>` : ''}
        ${o.status === 'awaiting_payment' ? `<button class="btn btn-outline" style="padding:4px 8px;font-size:0.8rem;" data-bm-action="verifyOrderTon" data-bm-id="${escapeHtml(o.id)}">Проверить GRAM</button>` : ''}
        ${o.txHash ? `<span style="font-size:0.7rem;color:var(--text-muted);">tx</span>` : ''}
        <button class="btn btn-outline" style="padding:4px 8px;font-size:0.8rem;" data-bm-action="showOrderHistory" data-bm-id="${escapeHtml(o.id)}">История</button>
      </td>
    </tr>
  `).join('');
}

window.markUsdtSent = async function(id) {
  try { await updateOrder(id, { status: 'usdt_sent' }); showToast('Заказ отмечен: токен отправлен', 'success'); }
  catch (error) { showToast(error.message, 'error'); }
};

window.completeServiceOrder = async function(id) {
  try {
    const result = await apiRequest(`/api/orders/${encodeURIComponent(id)}/complete`, { method: 'POST', body: '{}' });
    const index = orders.findIndex(order => order.id === id);
    if (index >= 0) orders[index] = result.order;
    renderOrdersTable();
    renderMyOrders();
    showToast('Заявка отмечена выполненной', 'success');
  } catch (error) { showToast(error.message, 'error'); }
};

window.verifyOrderTon = async function(id) {
  try {
    const data = await apiRequest(`/api/orders/${encodeURIComponent(id)}/check-payment`, { method: 'POST' });
    const updated = data.order;
    const index = orders.findIndex(item => item.id === id);
    if (index >= 0) orders[index] = updated;
    renderOrdersTable();
    renderMyOrders();
    if (updated.status === 'paid' || updated.status === 'usdt_sent') showToast('GRAM-платёж подтверждён сервером по блокчейну', 'success');
    else showToast('Транзакция с точной суммой и MEMO пока не найдена', 'error');
  } catch (error) {
    showToast('Ошибка проверки GRAM: ' + (error.message || 'неизвестная ошибка'), 'error');
  }
};

function renderContactLinks() {
  const container=document.getElementById('contactLinksList'); if(!container) return;
  const links=settings.contactLinks||[];
  container.innerHTML=links.length ? links.map(item=>`<a class="contact-link-item" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer"><span>${escapeHtml(item.label)}</span><span aria-hidden="true">›</span></a>`).join('') : '<p class="empty-state">Ссылки для связи пока не добавлены.</p>';
}

// ===================== NAVIGATION =====================
function setupNavigation() {
  document.getElementById('contactLinksNav')?.addEventListener('click', (e) => { e.preventDefault(); renderContactLinks(); document.getElementById('contactLinksModal')?.classList.add('open'); });
  document.getElementById('contactLinksClose')?.addEventListener('click', () => document.getElementById('contactLinksModal')?.classList.remove('open'));
  document.querySelectorAll('.nav-link').forEach(link => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      const page = link.dataset.page;
      navigateTo(page);
    });
  });
}

// ===================== FILTERS & SEARCH =====================
function setupFilters() {
  const filterButtons = [...document.querySelectorAll('.filter-btn')];
  const syncFilterButtons = () => {
    filterButtons.forEach(btn => {
      const active = btn.dataset.category === 'all'
        ? selectedCatalogCategories.size === 0 && selectedCatalogBrands.size === 0
        : btn.dataset.brand
          ? selectedCatalogBrands.has(btn.dataset.brand)
          : selectedCatalogCategories.has(btn.dataset.category);
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  };
  filterButtons.forEach(btn => btn.addEventListener('click', () => {
    if (btn.dataset.category === 'all') {
      selectedCatalogCategories.clear();
      selectedCatalogBrands.clear();
    } else if (btn.dataset.brand) {
      const brand = btn.dataset.brand;
      if (selectedCatalogBrands.has(brand)) selectedCatalogBrands.delete(brand);
      else selectedCatalogBrands.add(brand);
    } else if (btn.dataset.category) {
      const category = btn.dataset.category;
      if (selectedCatalogCategories.has(category)) selectedCatalogCategories.delete(category);
      else selectedCatalogCategories.add(category);
    }
    currentCategory = selectedCatalogCategories.size === 1 ? [...selectedCatalogCategories][0] : 'all';
    if (!(selectedCatalogCategories.size === 1 && selectedCatalogCategories.has('ai'))) {
      currentAiTier = 'all';
      document.querySelectorAll('.ai-tariff-filter').forEach(b => b.classList.toggle('active', b.dataset.aiTier === 'all'));
    }
    syncFilterButtons();
    renderProducts();
  }));
  document.querySelectorAll('.ai-tariff-filter').forEach(btn => btn.addEventListener('click', () => {
    currentAiTier = btn.dataset.aiTier || 'all';
    document.querySelectorAll('.ai-tariff-filter').forEach(b => b.classList.toggle('active', b === btn));
    renderProducts();
  }));
  syncFilterButtons();
}

function setupSearch() {
  const input = document.getElementById('searchInput');
  let timeout;
  input.addEventListener('input', () => {
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      searchQuery = input.value.trim();
      renderProducts();
    }, 250);
  });
}



// BERSERK_ESCROW_UI_V1 — escrow checkout, conversations, seller balances and withdrawal moderation.
let bmEscrowChatState={chats:[],activeId:'',messages:[],order:null,storageBytes:0,locked:false,loading:false};
let bmEscrowChatTimer=null;
let bmEscrowChatInitialized=false;
let bmEscrowRecording=null;
let bmEscrowRecordingStream=null;
let bmEscrowMediaUrls=[];
const bmEscrowMediaCache=new Map();
let bmChatDraftPreviewUrls=[];
let bmAdminWithdrawalsLoading=false;

function bmFormatAtomicBalance(value,decimals){
  try{
    const atomic=BigInt(value||'0'),base=10n**18n,whole=atomic/base,fraction=(atomic%base).toString().padStart(18,'0').slice(0,decimals).replace(/0+$/,'');
    return whole.toString()+(fraction?'.'+fraction:'');
  }catch{return '0';}
}
function bmMoneyLabel(asset,amountAtomic){
  const n=Number(bmFormatAtomicBalance(amountAtomic,asset==='RUB'?2:6));
  if(!Number.isFinite(n))return '0 '+asset;
  const formatted=asset==='RUB'?formatPrice(n).replace(/\s*₽\s*$/,''):n.toFixed(6).replace(/0+$/,'').replace(/\.$/,'');
  return formatted+' '+asset;
}
async function loadAccountBalance(){
  const status=document.getElementById('accountBalanceStatus'),cards=document.getElementById('sellerBalanceCards'),history=document.getElementById('sellerWithdrawalsList');
  if(!status||!cards||!history)return;
  status.textContent='Загружаем баланс и историю выплат…';
  try{
    const result=await apiRequest('/api/withdrawals');
    const balanceMap=new Map((result.balances||[]).map(item=>[item.asset,item.amountAtomic]));
    cards.innerHTML=['RUB','USDT'].map(asset=>'<div class="seller-balance-card"><span>'+asset+'</span><strong>'+escapeHtml(bmMoneyLabel(asset,balanceMap.get(asset)||'0'))+'</strong></div>').join('');
    const rows=Array.isArray(result.withdrawals)?result.withdrawals:[];
    history.innerHTML=rows.length?rows.map(item=>'<div class="seller-withdraw-row"><div><strong>'+escapeHtml(item.amount+' '+item.asset)+'</strong><span>'+escapeHtml(item.walletAddress)+'</span></div><div><span class="withdraw-status withdraw-status--'+escapeHtml(item.status)+'">'+escapeHtml(item.status==='pending'?'Ожидает подтверждения':item.status==='paid'?'Выплачено':'Отклонено')+'</span><small>'+escapeHtml(formatSecurityDate(item.createdAt))+'</small>'+(item.txHash?'<small>Хэш: '+escapeHtml(item.txHash)+'</small>':'')+'</div></div>').join(''):'<p class="empty-state">Заявок пока нет.</p>';
    status.textContent='Баланс обновлён. Доступно для вывода: '+bmMoneyLabel('RUB',balanceMap.get('RUB')||'0')+' и '+bmMoneyLabel('USDT',balanceMap.get('USDT')||'0')+'.';
  }catch(error){status.textContent='Не удалось загрузить баланс: '+(error.message||'ошибка');}
}
async function submitSellerWithdrawal(){
  const asset=document.getElementById('sellerWithdrawAsset')?.value||'RUB';
  const amount=String(document.getElementById('sellerWithdrawAmount')?.value||'').trim();
  const walletAddress=String(document.getElementById('sellerWithdrawWallet')?.value||'').trim();
  const button=document.getElementById('sellerWithdrawSubmitBtn');
  if(!amount||!walletAddress){showToast('Укажите сумму и адрес получения.','error');return;}
  if(button)button.disabled=true;
  try{
    const result=await apiRequest('/api/withdrawals',{method:'POST',body:JSON.stringify({asset,amount,walletAddress})});
    document.getElementById('sellerWithdrawAmount').value='';
    showToast('Заявка '+result.withdrawal.id+' отправлена владельцу.','success');
    await loadAccountBalance();
  }catch(error){showToast(error.message||'Не удалось создать заявку.','error');}
  finally{if(button)button.disabled=false;}
}
async function loadAdminWithdrawals(){
  const status=document.getElementById('adminWithdrawalsStatus'),body=document.getElementById('adminWithdrawalsTableBody'),summary=document.getElementById('adminWithdrawalsSummary');
  if(!status||!body||bmAdminWithdrawalsLoading||!isOwnerAccount())return;
  bmAdminWithdrawalsLoading=true;status.textContent='Загружаем заявки на вывод…';
  try{
    const result=await apiRequest('/api/admin/withdrawals'),rows=Array.isArray(result.withdrawals)?result.withdrawals:[];
    if(summary)summary.textContent='Ожидают подтверждения: '+Number(result.pendingCount||0)+'. Средства уже зарезервированы на балансе продавцов.';
    body.innerHTML=rows.length?rows.map(item=>{
      const pending=item.status==='pending';
      return '<tr class="withdraw-admin-row" data-withdrawal-row="'+escapeHtml(item.id)+'"><td>'+escapeHtml(item.displayName)+'<small style="display:block;color:var(--text-muted);">'+escapeHtml(item.email||('#'+item.userId))+' · '+escapeHtml(formatSecurityDate(item.createdAt))+'</small></td>'+
        '<td><strong>'+escapeHtml(item.amount+' '+item.asset)+'</strong><small style="display:block;">'+escapeHtml(item.status==='pending'?'Ожидает':item.status==='paid'?'Выплачено':'Отклонено')+'</small></td>'+
        '<td class="withdraw-wallet-cell">'+escapeHtml(item.walletAddress)+'</td>'+
        '<td>'+(pending?'<input type="text" data-withdrawal-hash placeholder="Хэш транзакции" maxlength="256" style="width:100%;margin-bottom:6px;"><input type="file" data-withdrawal-receipt accept="image/jpeg,image/png,image/webp,image/gif">':(item.txHash?'<code>'+escapeHtml(item.txHash)+'</code>':'—'))+
          (item.receiptName?'<button type="button" class="btn btn-outline" data-withdrawal-view-receipt="'+escapeHtml(item.id)+'">Скачать чек</button>':'')+'</td>'+
        '<td>'+(pending?'<div class="withdraw-admin-actions"><button type="button" class="btn btn-primary" data-withdrawal-complete="'+escapeHtml(item.id)+'">Подтвердить отправку</button><button type="button" class="btn btn-outline" data-withdrawal-reject="'+escapeHtml(item.id)+'">Отклонить</button></div>':'—')+'</td></tr>';
    }).join(''):'<tr><td colspan="5">Заявок на вывод пока нет.</td></tr>';
    status.textContent='Всего заявок: '+rows.length+'.';
    const badge=document.getElementById('adminWithdrawalBadge');
    if(badge){badge.textContent=Number(result.pendingCount||0)>99?'99+':String(result.pendingCount||0);badge.hidden=!(Number(result.pendingCount||0)>0);}
  }catch(error){status.textContent='Не удалось загрузить заявки: '+(error.message||'ошибка');body.innerHTML='<tr><td colspan="5">Ошибка загрузки.</td></tr>';}
  finally{bmAdminWithdrawalsLoading=false;}
}
async function bmFetchPrivateBlob(url){
  const proof=await bmCreateDeviceRequestProof(url,'GET',null,'');
  const headers={};if(proof)headers['X-BM-Device-Proof']=JSON.stringify(proof);
  const response=await fetch(url,{method:'GET',headers,credentials:'same-origin'});
  if(!response.ok){const payload=await response.json().catch(()=>({}));throw new Error(payload.error||'Не удалось загрузить файл.');}
  return response.blob();
}
async function handleAdminWithdrawalAction(event){
  const complete=event.target.closest('[data-withdrawal-complete]'),reject=event.target.closest('[data-withdrawal-reject]'),receiptView=event.target.closest('[data-withdrawal-view-receipt]');
  if(receiptView){
    const id=receiptView.dataset.withdrawalViewReceipt;
    try{const blob=await bmFetchPrivateBlob('/api/admin/withdrawal-receipts/'+encodeURIComponent(id)),url=URL.createObjectURL(blob),extension=blob.type==='image/png'?'png':blob.type==='image/webp'?'webp':blob.type==='image/gif'?'gif':'jpg',link=document.createElement('a');link.href=url;link.download='withdrawal-receipt-'+id+'.'+extension;document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),60000);}
    catch(error){showToast(error.message||'Не удалось открыть чек.','error');}
    return;
  }
  if(!complete&&!reject)return;
  const id=(complete||reject).dataset.withdrawalComplete||(reject&&reject.dataset.withdrawalReject);
  const row=complete?.closest('[data-withdrawal-row]')||reject?.closest('[data-withdrawal-row]');
  if(!id||!row)return;
  if(reject){
    if(!window.confirm('Отклонить заявку и вернуть сумму на баланс продавца?'))return;
    reject.disabled=true;
    try{await apiRequest('/api/admin/withdrawals/'+encodeURIComponent(id)+'/reject',{method:'POST',body:JSON.stringify({})});showToast('Заявка отклонена, средства возвращены продавцу.','success');await loadAdminWithdrawals();}
    catch(error){showToast(error.message||'Не удалось отклонить заявку.','error');reject.disabled=false;}
    return;
  }
  const hash=String(row.querySelector('[data-withdrawal-hash]')?.value||'').trim();
  const receiptFile=row.querySelector('[data-withdrawal-receipt]')?.files?.[0]||null;
  if(!hash){showToast('Сначала укажите хэш отправленной транзакции.','error');return;}
  if(receiptFile&&receiptFile.size>4*1024*1024){showToast('Фото чека должно быть не больше 4 МБ.','error');return;}
  complete.disabled=true;
  try{
    const payload={txHash:hash};
    if(receiptFile)payload.receipt=await fileAsDataUrl(receiptFile);
    await apiRequest('/api/admin/withdrawals/'+encodeURIComponent(id)+'/complete',{method:'POST',body:JSON.stringify(payload)});
    showToast('Выплата отмечена отправленной.','success');await loadAdminWithdrawals();
  }catch(error){showToast(error.message||'Не удалось подтвердить выплату.','error');complete.disabled=false;}
}
function bmUpdateChatPageLabels(){
  const owner=isOwnerAccount();
  const navLabel=document.querySelector('#chatNav .nav-link-label');
  const pageTitle=document.querySelector('#page-chats .chats-page-heading h2');
  const pageDescription=document.querySelector('#page-chats .chats-page-heading p');
  const listHeading=document.querySelector('#page-chats .chats-list-heading');
  if(navLabel)navLabel.textContent='Чаты';
  if(pageTitle)pageTitle.textContent='Чаты';
  if(pageDescription)pageDescription.textContent=owner?'Диалоги по сделкам и входящие обращения пользователей.':'Переписка по заказам и связь с поддержкой.';
  if(listHeading)listHeading.textContent='Диалоги';
}
function bmChatBytes(value){const n=Number(value)||0;return n<1024? n+' Б':n<1024*1024?(n/1024).toFixed(1)+' КБ':(n/1024/1024).toFixed(2)+' МБ';}
function bmChatListItem(chat){
  return '<button type="button" class="chat-list-item'+(chat.id===bmEscrowChatState.activeId?' active':'')+'" data-chat-open="'+escapeHtml(chat.id)+'">'+
    '<span class="chat-list-item-top"><strong>'+escapeHtml(chat.title||'Чат')+'</strong>'+(chat.unreadCount?'<span class="chat-unread-pill">'+(chat.unreadCount>99?'99+':chat.unreadCount)+'</span>':'')+'</span>'+
    '<span class="chat-list-preview">'+escapeHtml(chat.lastMessage|| (chat.locked?'Ожидает оплаты эскроу':chat.kind==='support'?'Напишите в поддержку':'Откройте переписку'))+'</span>'+
    '<span class="chat-list-meta">'+escapeHtml(chat.kind==='support'?(isOwnerAccount()?'Обращение · '+(chat.peerName||'пользователь'):'Поддержка'):chat.escrowStatus==='released'?'Сделка завершена':chat.escrowStatus==='funded'?'Средства заморожены':'Ожидает оплаты')+'</span></button>';
}
function renderChatList(){
  const host=document.getElementById('chatList');if(!host)return;
  const chats=bmEscrowChatState.chats||[];
  host.innerHTML=chats.length?chats.map(bmChatListItem).join(''):'<p class="empty-state">Чатов пока нет.</p>';
}
async function loadChats(refreshActive){
  if(!currentUser)return;
  try{
    const result=await apiRequest('/api/chats'),chats=Array.isArray(result.chats)?result.chats:[];
    bmEscrowChatState.chats=chats;
    const badge=document.getElementById('chatUnreadBadge'),unread=Number(result.unreadTotal||0);
    if(badge){badge.textContent=unread>99?'99+':String(unread);badge.hidden=unread<=0;}
    const adminBadge=document.getElementById('adminWithdrawalBadge');
    if(adminBadge){const pending=Number(result.pendingWithdrawals||0);adminBadge.textContent=pending>99?'99+':String(pending);adminBadge.hidden=pending<=0;}
    renderChatList();
    if(isAdmin&&document.getElementById('page-admin')?.classList.contains('active'))loadAdminWithdrawals();
    if(refreshActive&&bmEscrowChatState.activeId&&document.getElementById('page-chats')?.classList.contains('active'))await openChatThread(bmEscrowChatState.activeId,true);
  }catch(error){
    if(document.getElementById('chatList')&&!bmEscrowChatState.chats.length)document.getElementById('chatList').innerHTML='<p class="empty-state">'+escapeHtml(error.message||'Не удалось загрузить чаты.')+'</p>';
  }
}
function bmStartChatPolling(){
  if(!currentUser){if(bmEscrowChatTimer){clearInterval(bmEscrowChatTimer);bmEscrowChatTimer=null;}return;}
  if(!bmEscrowChatTimer){
    loadChats(false);
    bmEscrowChatTimer=window.setInterval(()=>{if(currentUser)loadChats(document.getElementById('page-chats')?.classList.contains('active'));},10000);
  }
}
function bmRenderChatMessages(messages,scrollState=null){
  const host=document.getElementById('chatMessages');if(!host)return;
  host.innerHTML=(messages||[]).map(message=>{
    const mine=typeof message.isMine==='boolean'?message.isMine:Number(message.senderUserId)===Number(currentUser?.id);
    const media=(message.attachments||[]).map(file=>{
      const name=escapeHtml(file.name||'Вложение'),url=escapeHtml(file.url||''),type=String(file.type||'').toLowerCase();
      if(type.startsWith('image/'))return '<div class="chat-image-wrap"><img class="chat-attachment-image" alt="'+name+'" data-chat-media-url="'+url+'"><button type="button" class="chat-image-save" data-chat-download-url="'+url+'" data-chat-download-name="'+name+'">Сохранить фото</button></div>';
      if(type.startsWith('video/'))return '<video class="chat-attachment-video" controls preload="metadata" data-chat-media-url="'+url+'"></video>';
      if(type.startsWith('audio/'))return '<audio class="chat-attachment-audio" controls preload="metadata" data-chat-media-url="'+url+'"></audio>';
      return '<button type="button" class="chat-file-attachment" data-chat-download-url="'+url+'" data-chat-download-name="'+name+'">⇩ '+name+' · '+bmChatBytes(file.sizeBytes)+'</button>';
    }).join('');
    const canEdit=typeof message.canEdit==='boolean'?message.canEdit:mine,canDelete=typeof message.canDelete==='boolean'?message.canDelete:(mine||isOwnerAccount()),canForward=typeof message.canForward==='boolean'?message.canForward:true;
    const actions='<div class="chat-message-actions">'+(canEdit?'<button type="button" data-chat-edit="'+message.id+'">Изменить</button>':'')+(canDelete?'<button type="button" data-chat-delete="'+message.id+'">Удалить</button>':'')+(canForward?'<button type="button" data-chat-forward="'+message.id+'">Переслать</button>':'')+'</div>';
    return '<article class="chat-message'+(mine?' chat-message--mine':'')+'" data-chat-message-id="'+escapeHtml(String(message.id))+'"><div class="chat-message-sender">'+escapeHtml(message.senderName||'Пользователь')+'</div>'+
      (message.body?'<div class="chat-message-body">'+escapeHtml(message.body).replace(/\n/g,'<br>')+'</div>':'')+
      (media?'<div class="chat-message-attachments">'+media+'</div>':'')+
      (message.editedAt?'<div class="chat-message-edited">изменено</div>':'')+actions+
      '<time>'+escapeHtml(formatSecurityDate(message.createdAt))+'</time></article>';
  }).join('')||'<p class="chat-no-messages">Сообщений пока нет. Напишите первым.</p>';
  if(scrollState&&scrollState.atBottom===false){
    const anchor=scrollState.anchorMessageId?Array.from(host.querySelectorAll('[data-chat-message-id]')).find(node=>node.dataset.chatMessageId===scrollState.anchorMessageId):null;
    if(anchor){
      const hostRect=host.getBoundingClientRect(),newOffset=anchor.getBoundingClientRect().top-hostRect.top;
      host.scrollTop=Math.max(0,Math.min(host.scrollTop+newOffset-scrollState.anchorOffset,Math.max(0,host.scrollHeight-host.clientHeight)));
    }else{
      host.scrollTop=Math.min(scrollState.scrollTop,Math.max(0,host.scrollHeight-host.clientHeight));
    }
  }else{
    host.scrollTop=host.scrollHeight;
  }
  hydrateChatMedia(host);
}
async function hydrateChatMedia(host){
  for(const node of Array.from(host.querySelectorAll('[data-chat-media-url]'))){
    const url=node.dataset.chatMediaUrl;if(!url||node.dataset.loaded==='1'||node.dataset.loading==='1')continue;
    const cached=bmEscrowMediaCache.get(url);
    if(cached){node.src=cached;node.dataset.loaded='1';continue;}
    node.dataset.loading='1';
    try{
      const blob=await bmFetchPrivateBlob(url),objectUrl=URL.createObjectURL(blob);
      bmEscrowMediaCache.set(url,objectUrl);bmEscrowMediaUrls.push(objectUrl);
      if(node.isConnected){node.src=objectUrl;node.dataset.loaded='1';}
    }catch(error){
      if(node.isConnected)node.outerHTML='<span class="chat-file-error">'+escapeHtml(error.message||'Файл недоступен')+'</span>';
    }finally{if(node.isConnected)delete node.dataset.loading;}
  }
}
function renderChatWorkspace(chat,result,scrollState=null){
  const host=document.getElementById('chatWorkspace');if(!host)return;
  const oldInput=scrollState?document.getElementById('chatMessageInput'):null;
  const oldFileInput=scrollState?document.getElementById('chatFileInput'):null;
  const draftText=oldInput?.value||'';
  const draftFiles=Array.from(oldFileInput?.files||[]);
  const locked=Boolean(result.locked),order=result.order||null,readOnly=order?.escrowStatus==='released';
  bmEscrowChatState.messages=result.messages||[];bmEscrowChatState.order=order;bmEscrowChatState.locked=locked;
  const commissionSummary=order&&order.type==='escrow'?'<div class="chat-escrow-summary"><div><span>Цена сделки</span><strong>'+formatPrice(order.rubAmount)+' ₽</strong></div><div><span>Комиссия продавца · 3%</span><strong>'+formatPrice(order.commissionAmount||0)+' ₽</strong></div><div><span>Продавцу после комиссии</span><strong>'+formatPrice(order.sellerNetAmount||0)+' ₽</strong></div><p style="grid-column:1/-1;margin:0;color:var(--text-muted);font-size:.78rem;">Комиссия удерживается из выплаты продавцу и не увеличивает цену для покупателя.</p></div>':'';
  const orderHeader=order?'<div class="chat-escrow-summary"><div><span>Заказ</span><strong>'+escapeHtml(order.id)+'</strong></div><div><span>Статус эскроу</span><strong>'+(order.escrowStatus==='funded'?'Средства заморожены':order.escrowStatus==='released'?'Завершён':'Ожидает оплаты')+'</strong></div></div>'+commissionSummary:'';
  let confirmation='';
  if(order&&order.escrowStatus==='funded'){
    if(order.isSeller){
      confirmation='<div class="chat-buyer-confirm-state '+(order.buyerConfirmed?'is-confirmed':'is-pending')+'">'+
        (order.buyerConfirmed?'Покупатель подтвердил получение товара':'Покупатель не подтвердил получение товара')+'</div>';
    }
    if(order.isBuyer&&!order.buyerConfirmed)confirmation+='<button type="button" class="btn btn-primary chat-confirm-btn" data-chat-confirm="buyer">Подтвердить получение</button>';
    if(order.isSeller&&!order.sellerConfirmed)confirmation+='<button type="button" class="btn btn-outline chat-confirm-btn" data-chat-confirm="seller">Подтвердить передачу товара</button>';
    if(order.buyerConfirmed&&order.sellerConfirmed)confirmation+='<div class="chat-deal-complete">Обе стороны подтвердили сделку. Продавцу зачислена сумма за вычетом комиссии 3%.</div>';
    else if(order.isSeller&&order.sellerConfirmed)confirmation+='<div class="chat-deal-waiting">Вы подтвердили передачу. Ожидается подтверждение покупателя.</div>';
  }else if(order&&order.escrowStatus==='released')confirmation='<div class="chat-deal-complete">Сделка завершена. Продавцу зачислена сумма за вычетом комиссии 3%.</div>';
  let paymentInfo='';
  if(locked&&order&&order.isBuyer){
    paymentInfo='<div class="chat-escrow-payment"><strong>Оплатите эскроу, чтобы открыть переписку</strong><p>Переведите точную сумму нативной монетой TON в сети TON. Обязательно укажите уникальный комментарий.</p><p class="escrow-custody-note">Средства поступают на TON-кошелёк владельца сайта и удерживаются до подтверждения сделки обеими сторонами; это не автоматический смарт-контракт.</p>'+
      '<label>Сумма</label><code>'+escapeHtml(String(order.tonAmount))+' TON</code><label>TON-адрес владельца</label><code>'+escapeHtml(order.walletAddress||'')+'</code>'+
      '<label>Комментарий к переводу</label><code>'+escapeHtml(order.memo||'')+'</code><button type="button" class="btn btn-primary" data-chat-check-payment>Проверить оплату</button></div>';
  }else if(locked){
    paymentInfo='<div class="chat-locked-notice">Покупатель ещё не оплатил заказ. Чат откроется после проверки TON-перевода сервером.</div>';
  }
  const storageText=bmChatBytes(result.storageBytes||chat.storageBytes||0)+' / 10 МБ';
  host.innerHTML='<div class="chat-workspace-header"><div><span class="right-sidebar-eyebrow">'+(chat.kind==='support'?(isOwnerAccount()?'ОБРАЩЕНИЕ В ПОДДЕРЖКУ':'ПОДДЕРЖКА'):'СДЕЛКА С ЭСКРОУ')+'</span><h3>'+escapeHtml(chat.title||'Чат')+'</h3>'+(chat.peerName?'<div class="chat-peer-name">Собеседник: <strong>'+escapeHtml(chat.peerName)+'</strong></div>':'')+'</div><div class="chat-workspace-actions">'+(chat.kind!=='support'?'<button type="button" class="btn btn-outline chat-rename-btn" data-chat-rename>Изменить название</button>':'')+'<span class="chat-storage-caption">Хранилище '+storageText+'</span></div></div>'+
    orderHeader+confirmation+paymentInfo+
    '<div class="chat-messages" id="chatMessages"></div>'+
    (locked?'<div class="chat-composer-locked">Отправка сообщений станет доступна после подтверждения оплаты.</div>':
      readOnly?'<div class="chat-composer-locked">Сделка завершена. История чата доступна только для чтения.</div>':
      '<form class="chat-composer" id="chatComposer"><textarea id="chatMessageInput" rows="2" maxlength="10000" placeholder="Напишите сообщение…" aria-label="Сообщение"></textarea>'+
      '<div id="chatFilePreview" class="chat-file-preview" hidden></div><div class="chat-composer-toolbar"><div class="chat-attach-actions"><label class="chat-attach-label">＋ Файл<input id="chatFileInput" type="file" multiple accept="image/*,video/*,audio/*,.pdf,.txt,.csv,.zip,.rtf,.doc,.docx,.xls,.xlsx,.ppt,.pptx" hidden></label>'+
      '<button type="button" id="chatVoiceBtn" class="btn btn-outline">Записать голосовое</button><span id="chatFileNames" class="chat-file-names"></span></div>'+
      '<button type="submit" class="btn btn-primary" id="chatSendBtn">Отправить</button></div><div id="chatStorageInfo" class="chat-storage-hint">Максимальный размер истории этого чата — 10 МБ.</div></form>');
  if(scrollState){
    const input=document.getElementById('chatMessageInput'),fileInput=document.getElementById('chatFileInput');
    if(input)input.value=draftText;
    if(fileInput&&draftFiles.length){try{const transfer=new DataTransfer();draftFiles.forEach(file=>transfer.items.add(file));fileInput.files=transfer.files;}catch(error){console.warn('Не удалось восстановить вложения черновика',error);}}
    const names=document.getElementById('chatFileNames');
    if(names)names.textContent=draftFiles.map(file=>file.name+' ('+bmChatBytes(file.size)+')').join(', ');
    bmRenderChatFilePreview();
  }
  bmRenderChatMessages(bmEscrowChatState.messages,scrollState);
}
async function openChatThread(chatIdValue,silent){
  if(!chatIdValue||!currentUser)return;
  const shouldPreserveScroll=Boolean(silent&&bmEscrowChatState.activeId===chatIdValue);
  bmEscrowChatState.activeId=chatIdValue;renderChatList();
  const host=document.getElementById('chatWorkspace');if(!silent&&host)host.innerHTML='<div class="chat-empty-state">Загружаем сообщения…</div>';
  const chat=bmEscrowChatState.chats.find(item=>item.id===chatIdValue)||{id:chatIdValue,title:'Чат',storageBytes:0};
  try{
    const result=await apiRequest('/api/chats/'+encodeURIComponent(chatIdValue)+'/messages');
    const messagesHost=shouldPreserveScroll?document.getElementById('chatMessages'):null;
    const nextMessages=Array.isArray(result.messages)?result.messages:[];
    const unchanged=messagesHost&&JSON.stringify(nextMessages)===JSON.stringify(bmEscrowChatState.messages||[])&&JSON.stringify(result.order||null)===JSON.stringify(bmEscrowChatState.order||null);
    if(unchanged){
      const used=Number(result.storageBytes||chat.storageBytes||0),info=document.getElementById('chatStorageInfo');
      if(info)info.textContent='Занято '+bmChatBytes(used)+' из 10 МБ.';
      return;
    }
    const scrollState=messagesHost?(()=>{
      const hostRect=messagesHost.getBoundingClientRect();
      const anchor=Array.from(messagesHost.querySelectorAll('[data-chat-message-id]')).find(node=>node.getBoundingClientRect().bottom>hostRect.top+1);
      return {
        atBottom:messagesHost.scrollHeight-messagesHost.clientHeight-messagesHost.scrollTop<=80,
        scrollTop:messagesHost.scrollTop,
        anchorMessageId:anchor?.dataset.chatMessageId||'',
        anchorOffset:anchor?anchor.getBoundingClientRect().top-hostRect.top:0
      };
    })():null;
    renderChatWorkspace(chat,result,scrollState);
    renderChatList();
    const used=Number(result.storageBytes||chat.storageBytes||0);
    const info=document.getElementById('chatStorageInfo');if(info)info.textContent='Занято '+bmChatBytes(used)+' из 10 МБ.';
    const current=bmEscrowChatState.chats.find(item=>item.id===chatIdValue);if(current)current.unreadCount=0;
    const badge=document.getElementById('chatUnreadBadge');if(badge){const total=bmEscrowChatState.chats.reduce((sum,item)=>sum+Number(item.unreadCount||0),0);badge.textContent=total>99?'99+':String(total);badge.hidden=total===0;}
  }catch(error){if(host)host.innerHTML='<div class="chat-empty-state">'+escapeHtml(error.message||'Не удалось открыть чат.')+'</div>';}
}
function bmRenderChatFilePreview(){
  bmChatDraftPreviewUrls.forEach(url=>URL.revokeObjectURL(url));bmChatDraftPreviewUrls=[];
  const input=document.getElementById('chatFileInput'),host=document.getElementById('chatFilePreview');
  if(!host)return;
  const files=Array.from(input?.files||[]);
  host.hidden=!files.length;
  host.innerHTML=files.map((file,index)=>{
    const isImage=String(file.type||'').startsWith('image/');
    if(isImage){
      const url=URL.createObjectURL(file);bmChatDraftPreviewUrls.push(url);
      return '<div class="chat-file-preview-item is-image"><img src="'+url+'" alt="'+escapeHtml(file.name||'Вставленное изображение')+'"><span>'+escapeHtml(file.name||'Изображение')+'</span><button type="button" data-chat-remove-file="'+index+'" aria-label="Убрать файл">×</button></div>';
    }
    return '<div class="chat-file-preview-item"><span class="chat-file-preview-icon">📎</span><span>'+escapeHtml(file.name)+' · '+bmChatBytes(file.size)+'</span><button type="button" data-chat-remove-file="'+index+'" aria-label="Убрать файл">×</button></div>';
  }).join('');
}
function bmRemoveChatDraftFile(index){
  const input=document.getElementById('chatFileInput');if(!input)return;
  const files=Array.from(input.files||[]);files.splice(index,1);
  try{const transfer=new DataTransfer();files.forEach(file=>transfer.items.add(file));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));}
  catch(error){showToast('Не удалось убрать вложение.','error');}
}
async function bmSendChatMessage(textValue,files){
  const chatIdValue=bmEscrowChatState.activeId;if(!chatIdValue)return;
  const send=document.getElementById('chatSendBtn'),text=String(textValue||'').trim();
  if(!text&&(!files||!files.length))return;
  if(send)send.disabled=true;
  try{
    const attachments=[];
    for(const file of files||[]){
      if(file.size>8*1024*1024)throw new Error('Файл '+file.name+' превышает 8 МБ.');
      const encoded=await fileAsDataUrl(file);
      if(!encoded.type){encoded.type='application/octet-stream';encoded.data=String(encoded.data||'').replace(/^data:;base64,/,'data:application/octet-stream;base64,');}
      attachments.push(encoded);
    }
    const result=await apiRequest('/api/chats/'+encodeURIComponent(chatIdValue)+'/messages',{method:'POST',body:JSON.stringify({text,attachments})});
    const input=document.getElementById('chatMessageInput'),fileInput=document.getElementById('chatFileInput');
    if(input)input.value='';if(fileInput)fileInput.value='';
    const names=document.getElementById('chatFileNames');if(names)names.textContent='';
    const info=document.getElementById('chatStorageInfo');if(info)info.textContent='Занято '+bmChatBytes(result.storageBytes)+' из 10 МБ.';
    await openChatThread(chatIdValue,true);await loadChats(false);
  }catch(error){showToast(error.message||'Сообщение не отправлено.','error');}
  finally{if(send&&document.getElementById('chatSendBtn'))document.getElementById('chatSendBtn').disabled=false;}
}
async function bmConfirmEscrowSide(side){
  const order=bmEscrowChatState.order;if(!order)return;
  try{
    const action=side==='buyer'?'buyer-confirm':'seller-confirm';
    await apiRequest('/api/orders/'+encodeURIComponent(order.id)+'/'+action,{method:'POST',body:'{}'});
    showToast(side==='buyer'?'Получение подтверждено.':'Передача товара подтверждена.','success');
    await openChatThread(bmEscrowChatState.activeId,true);await loadOrders();await loadChats(false);
    await loadAccountBalance();
  }catch(error){showToast(error.message||'Не удалось подтвердить сделку.','error');}
}
async function bmCheckEscrowPayment(){
  const order=bmEscrowChatState.order;if(!order)return;
  try{
    const result=await apiRequest('/api/orders/'+encodeURIComponent(order.id)+'/check-payment',{method:'POST'});
    if(result.order?.status==='paid'){showToast('Оплата найдена и проверена сетью. Переписка разблокирована.','success');}
    else showToast('Платёж пока не найден. Проверьте сумму и комментарий.', 'error');
    await loadChats(false);await openChatThread(bmEscrowChatState.activeId,true);
  }catch(error){showToast(error.message||'Не удалось проверить платёж.','error');}
}
async function bmToggleVoiceRecording(button){
  if(bmEscrowRecording){
    const recorder=bmEscrowRecording;bmEscrowRecording=null;
    try{recorder.stop();}catch{}
    if(button)button.textContent='Записать голосовое';
    return;
  }
  if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined'){showToast('Запись голоса недоступна в этом браузере. Прикрепите аудиофайл.','error');return;}
  try{
    bmEscrowRecordingStream=await navigator.mediaDevices.getUserMedia({audio:true});
    const candidates=['audio/webm;codecs=opus','audio/webm','audio/mp4','audio/ogg;codecs=opus'];
    const preferred=candidates.find(type=>MediaRecorder.isTypeSupported(type))||'';
    const recorder=preferred?new MediaRecorder(bmEscrowRecordingStream,{mimeType:preferred}):new MediaRecorder(bmEscrowRecordingStream),chunks=[];
    bmEscrowRecording=recorder;if(button)button.textContent='Остановить запись';
    recorder.addEventListener('dataavailable',event=>{if(event.data&&event.data.size)chunks.push(event.data);});
    recorder.addEventListener('stop',async()=>{
      if(bmEscrowRecordingStream)bmEscrowRecordingStream.getTracks().forEach(track=>track.stop());
      bmEscrowRecordingStream=null;bmEscrowRecording=null;
      if(chunks.length){const mediaType=String(recorder.mimeType||preferred||'audio/webm').split(';')[0].toLowerCase();const extension=mediaType==='audio/mp4'?'m4a':mediaType==='audio/ogg'?'ogg':'webm';const blob=new Blob(chunks,{type:mediaType}),file=new File([blob],'voice-'+Date.now()+'.'+extension,{type:mediaType});await bmSendChatMessage('',[file]);}
    },{once:true});
    recorder.start();
  }catch(error){if(bmEscrowRecordingStream)bmEscrowRecordingStream.getTracks().forEach(track=>track.stop());bmEscrowRecordingStream=null;bmEscrowRecording=null;if(button)button.textContent='Записать голосовое';showToast(error.message||'Не удалось включить микрофон.','error');}
}
function setupChats(){
  if(bmEscrowChatInitialized)return;bmEscrowChatInitialized=true;
  document.getElementById('refreshChatsBtn')?.addEventListener('click',()=>loadChats(true));
  document.getElementById('chatList')?.addEventListener('click',event=>{
    const button=event.target.closest('[data-chat-open]');if(button)openChatThread(button.dataset.chatOpen,false);
  });
  const workspace=document.getElementById('chatWorkspace');
  workspace?.addEventListener('submit',event=>{
    if(event.target.id!=='chatComposer')return;
    event.preventDefault();
    const input=document.getElementById('chatMessageInput'),fileInput=document.getElementById('chatFileInput');
    bmSendChatMessage(input?.value||'',Array.from(fileInput?.files||[]));
  });
  workspace?.addEventListener('change',event=>{
    if(event.target.id==='chatFileInput'){const files=Array.from(event.target.files||[]);const names=document.getElementById('chatFileNames');if(names)names.textContent=files.map(file=>file.name+' ('+bmChatBytes(file.size)+')').join(', ');bmRenderChatFilePreview();}
  });
  workspace?.addEventListener('keydown',event=>{
    if(event.target.id!=='chatMessageInput'||event.isComposing||event.key!=='Enter'||event.shiftKey)return;
    event.preventDefault();
    const input=event.target,fileInput=document.getElementById('chatFileInput');
    bmSendChatMessage(input.value,Array.from(fileInput?.files||[]));
  });
  workspace?.addEventListener('paste',event=>{
    if(event.target.id!=='chatMessageInput')return;
    const items=Array.from(event.clipboardData?.items||[]),images=items.filter(item=>item.kind==='file'&&item.type.startsWith('image/')).map(item=>item.getAsFile()).filter(Boolean);
    if(!images.length)return;
    const input=document.getElementById('chatFileInput');if(!input)return;
    event.preventDefault();
    try{const transfer=new DataTransfer();Array.from(input.files||[]).forEach(file=>transfer.items.add(file));images.forEach((file,index)=>{const ext=(file.type.split('/')[1]||'png').replace('jpeg','jpg');transfer.items.add(new File([file],'pasted-image-'+Date.now()+'-'+(index+1)+'.'+ext,{type:file.type,lastModified:Date.now()}));});input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));showToast(images.length===1?'Изображение добавлено к сообщению.':'Изображения добавлены к сообщению.','success');}catch(error){showToast('Не удалось вставить изображение. Используйте кнопку «＋ Файл».','error');}
  });
  workspace?.addEventListener('click',async event=>{
    const removeDraft=event.target.closest('[data-chat-remove-file]');if(removeDraft){bmRemoveChatDraftFile(Number(removeDraft.dataset.chatRemoveFile));return;}
    const confirm=event.target.closest('[data-chat-confirm]'),check=event.target.closest('[data-chat-check-payment]'),voice=event.target.closest('#chatVoiceBtn'),download=event.target.closest('[data-chat-download-url]'),edit=event.target.closest('[data-chat-edit]'),remove=event.target.closest('[data-chat-delete]'),forward=event.target.closest('[data-chat-forward]'),rename=event.target.closest('[data-chat-rename]');
    if(confirm){bmConfirmEscrowSide(confirm.dataset.chatConfirm);return;}
    if(check){bmCheckEscrowPayment();return;}
    if(voice){bmToggleVoiceRecording(voice);return;}
    if(rename){const chat=bmEscrowChatState.chats.find(item=>item.id===bmEscrowChatState.activeId);if(!chat||chat.kind==='support')return;const title=window.prompt('Новое название чата:',chat.title||'');if(title===null)return;try{await apiRequest('/api/chats/'+encodeURIComponent(chat.id)+'/title',{method:'PATCH',body:JSON.stringify({title})});await loadChats(false);await openChatThread(chat.id,true);showToast('Название чата изменено.','success');}catch(error){showToast(error.message||'Не удалось переименовать чат.','error');}return;}
    if(edit){const message=bmEscrowChatState.messages.find(item=>Number(item.id)===Number(edit.dataset.chatEdit));if(!message)return;const value=window.prompt('Изменить сообщение:',message.body||'');if(value===null)return;try{await apiRequest('/api/chats/'+encodeURIComponent(bmEscrowChatState.activeId)+'/messages/'+message.id,{method:'PATCH',body:JSON.stringify({text:value})});await openChatThread(bmEscrowChatState.activeId,true);}catch(error){showToast(error.message||'Не удалось изменить сообщение.','error');}return;}
    if(remove){if(!window.confirm('Удалить это сообщение без возможности восстановления?'))return;try{await apiRequest('/api/chats/'+encodeURIComponent(bmEscrowChatState.activeId)+'/messages/'+remove.dataset.chatDelete,{method:'DELETE'});await openChatThread(bmEscrowChatState.activeId,true);await loadChats(false);}catch(error){showToast(error.message||'Не удалось удалить сообщение.','error');}return;}
    if(forward){const targets=(bmEscrowChatState.chats||[]).filter(item=>item.id!==bmEscrowChatState.activeId&&item.canWrite!==false);if(!targets.length){showToast('Нет других доступных чатов для пересылки.','error');return;}const choices=targets.map((item,index)=>(index+1)+'. '+item.title+(item.peerName?' — '+item.peerName:'')).join('\n');const answer=window.prompt('Переслать сообщение в чат. Введите номер:\n'+choices,'1');if(answer===null)return;const target=targets[Number(answer)-1];if(!target){showToast('Неверный номер чата.','error');return;}try{await apiRequest('/api/chats/'+encodeURIComponent(bmEscrowChatState.activeId)+'/messages/'+forward.dataset.chatForward+'/forward',{method:'POST',body:JSON.stringify({targetChatId:target.id})});showToast('Сообщение переслано.','success');}catch(error){showToast(error.message||'Не удалось переслать сообщение.','error');}return;}
    if(download){
      event.preventDefault();
      try{const blob=await bmFetchPrivateBlob(download.dataset.chatDownloadUrl),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=download.dataset.chatDownloadName||'attachment';document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),30000);}
      catch(error){showToast(error.message||'Не удалось скачать файл.','error');}
    }
  });
  document.getElementById('sellerWithdrawSubmitBtn')?.addEventListener('click',submitSellerWithdrawal);
  document.getElementById('refreshAdminWithdrawalsBtn')?.addEventListener('click',loadAdminWithdrawals);
  document.getElementById('adminWithdrawalsTableBody')?.addEventListener('click',handleAdminWithdrawalAction);
}
async function bmCreateEscrowOrder(product){
  if(!currentUser){showToast('Для покупки через эскроу войдите в аккаунт.','error');navigateTo('account');return;}
  const buyerContact=requestBuyerContact();if(!buyerContact)return;
  try{
    const result=await apiRequest('/api/orders',{method:'POST',body:JSON.stringify({type:'escrow',productId:product.id,buyerContact})});
    const order=result.order;orders.unshift(order);renderMyOrders();renderSellerOrders();
    showEscrowPayment(order,result.tonAddress||order.wallet,product);
  }catch(error){showToast(error.message||'Не удалось создать заказ эскроу.','error');}
}
function showEscrowPayment(order,tonAddress,product){
  const body=document.getElementById('modalBody');if(!body)return;
  body.innerHTML='<div class="escrow-payment-screen"><button type="button" class="btn btn-outline" id="escrowPaymentBack">← Назад</button>'+
    '<span class="right-sidebar-eyebrow">BERSERK MARKET · TON ESCROW</span><h2>Оплата с заморозкой</h2>'+
    '<p>После подтверждения TON-транзакции откроется чат. Продавец получит зачисление на баланс только после подтверждения получения с обеих сторон.</p>'+
    '<p class="escrow-custody-note">Важно: платёж поступает на TON-кошелёк владельца Berserk Market и удерживается им до завершения заказа. Это централизованный эскроу сайта, а не смарт-контракт с автоматической блокировкой средств.</p>'+
    '<div class="escrow-payment-field"><label>Сумма к оплате · TON</label><code id="escrowTonAmount">'+escapeHtml(String(order.tonAmount))+' TON</code><button type="button" class="btn btn-outline" id="escrowCopyAmount">Копировать</button></div>'+
    '<div class="escrow-payment-field"><label>Адрес владельца сайта · сеть TON</label><code id="escrowTonWallet">'+escapeHtml(tonAddress)+'</code><button type="button" class="btn btn-outline" id="escrowCopyWallet">Копировать</button></div>'+
    '<div class="escrow-payment-field"><label>Уникальный комментарий · обязателен</label><code id="escrowTonMemo">'+escapeHtml(order.memo)+'</code><button type="button" class="btn btn-outline" id="escrowCopyMemo">Копировать</button></div>'+
    '<div class="escrow-payment-warning">Отправляйте точную сумму нативной монетой TON в сети TON. Не используйте Jetton, другую сеть или иной комментарий. Платёж проверяется сервером через данные сети.</div>'+
    '<div id="escrowPaymentStatus" class="escrow-payment-status">Ожидаем поступление TON. Средства пока не считаются замороженными.</div>'+
    '<button type="button" id="escrowOpenChatBtn" class="btn btn-primary" hidden>Открыть чат заказа</button>'+
    '<button type="button" id="escrowCancelOrderBtn" class="btn btn-outline">Закрыть окно</button></div>';
  document.getElementById('escrowPaymentBack')?.addEventListener('click',()=>closeModal());
  const copy=async value=>{try{await navigator.clipboard.writeText(value);showToast('Скопировано.','success');}catch{showToast(value,'success');}};
  document.getElementById('escrowCopyAmount')?.addEventListener('click',()=>copy(String(order.tonAmount)));
  document.getElementById('escrowCopyWallet')?.addEventListener('click',()=>copy(tonAddress));
  document.getElementById('escrowCopyMemo')?.addEventListener('click',()=>copy(order.memo));
  document.getElementById('escrowCancelOrderBtn')?.addEventListener('click',()=>closeModal());
  document.getElementById('escrowOpenChatBtn')?.addEventListener('click',async()=>{closeModal();navigateTo('chats');await loadChats(false);if(order.chatId)await openChatThread(order.chatId,false);});
  startPaymentPoll(order.id,()=>{
    const status=document.getElementById('escrowPaymentStatus');if(status)status.textContent='Оплата подтверждена сетью TON. Сумма удерживается на кошельке владельца до подтверждения сделки обеими сторонами.';
    const button=document.getElementById('escrowOpenChatBtn');if(button)button.hidden=false;
    const cancel=document.getElementById('escrowCancelOrderBtn');if(cancel)cancel.textContent='Закрыть';
    loadChats(false);
    showToast('TON-платёж проверен. Чат заказа открыт.','success');
  },(tries,error)=>{
    const status=document.getElementById('escrowPaymentStatus');if(status&&error)status.textContent='Проверка '+tries+': '+error;
  });
}
function bmInstallEscrowProductActions(product){
  if(!product)return;
  const sellerId=Number(product.sellerId||0);
  if(currentUser&&sellerId===Number(currentUser.id))return;
  if(product.category==='crypto'||['stars','premium','usdt'].includes(String(product.special||'')))return;
  const hasTon=Number(product.priceTon)>0&&Number(product.price)>0;
  let button=document.getElementById('communitySellerContactBtn')||document.getElementById('aiProductBuyBtn')||document.getElementById('defaultBuyBtn');
  if(!button)return;
  const replacement=button.cloneNode(true);
  button.replaceWith(replacement);
  replacement.disabled=!hasTon;
  replacement.textContent=hasTon?'Купить через эскроу':'Эскроу недоступно: продавец не указал цену TON';
  replacement.title=hasTon?'Оплата через кошелёк владельца с заморозкой до подтверждения сторон':'Попросите продавца указать цену TON для эскроу';
  replacement.addEventListener('click',()=>{if(!hasTon){showToast('Продавец ещё не настроил цену TON для эскроу.','error');return;}bmCreateEscrowOrder(product);});
}
const bmOriginalOpenProductModal=openProductModal;
openProductModal=function(id){
  bmOriginalOpenProductModal(id);
  const product=products.find(item=>Number(item.id)===Number(id));
  if(product)bmInstallEscrowProductActions(product);
};
const bmOriginalNavigateTo=navigateTo;
navigateTo=function(page){
  if(page==='chats'&&!currentUser){showToast('Войдите в аккаунт, чтобы открыть чаты.','error');return bmOriginalNavigateTo('account');}
  const result=bmOriginalNavigateTo(page);
  if(page==='chats'){bmUpdateChatPageLabels();loadChats(false);if(!bmEscrowChatState.activeId&&bmEscrowChatState.chats[0])openChatThread(bmEscrowChatState.chats[0].id,false);}
  if(page==='admin'&&isOwnerAccount())loadAdminWithdrawals();
  return result;
};
const bmOriginalRefreshAccountUI=refreshAccountUI;
refreshAccountUI=function(){
  const result=bmOriginalRefreshAccountUI();
  bmUpdateChatPageLabels();const chatNav=document.getElementById('chatNav');if(chatNav)chatNav.hidden=!currentUser;
  if(currentUser)bmStartChatPolling();else{bmStartChatPolling();bmEscrowChatState={chats:[],activeId:'',messages:[],order:null,storageBytes:0,locked:false,loading:false};}
  return result;
};
const bmOriginalSetAccountTab=setAccountTab;
setAccountTab=function(tab){const result=bmOriginalSetAccountTab(tab);if(tab==='balance')loadAccountBalance();return result;};
const bmOriginalSetupAccount=setupAccount;
setupAccount=function(){bmOriginalSetupAccount();setupChats();};
const bmOriginalSetupAdmin=setupAdmin;
setupAdmin=function(){bmOriginalSetupAdmin();setupChats();if(isOwnerAccount())loadAdminWithdrawals();};
document.addEventListener('DOMContentLoaded',()=>{
  setupChats();
  if(currentUser)bmStartChatPolling();
});


// CSP-safe delegated actions: no inline JavaScript attributes are needed.
document.addEventListener('click', event => {
  const target = event.target instanceof Element ? event.target.closest('[data-bm-action]') : null;
  if (!target) return;
  const action = String(target.dataset.bmAction || '');
  const handler = window[action];
  if (typeof handler !== 'function') return;
  event.preventDefault();
  Promise.resolve(handler(target.dataset.bmId || '')).catch(error => {
    console.error('Berserk Market action failed:', error);
    showToast(error?.message || 'Не удалось выполнить действие.', 'error');
  });
});
document.addEventListener('error', event => {
  const target = event.target;
  if (target && target.matches && target.matches('img[data-bm-hide-on-error]')) target.style.display = 'none';
}, true);
+(Number(m.turnoverUsd)||0).toLocaleString('en-US'),'Выполненные операции обмена USDT'],
    ['Завершённые сделки',String(Number(m.completedDeals)||0),'Эскроу, выполненные заявки, крипто- и USDT-заказы'],
    ['Комиссии',money(m.commissionRub),'Начислено площадке · 3%'],
    ['Пожертвования',money(m.donationsRub),'Подтверждённые записи'],
    ['Реклама',money(m.advertisingRub),'Подтверждённые оплаты размещений'],
    ['Возвраты',money(m.refundsRub),'Учтённые выплаты покупателям'],
    ['Расходы',money(m.expensesRub),'Серверы, хранение и другие затраты'],
    ['Чистый результат',money(m.netRub),'Доходы минус возвраты и расходы']
  ];
  root.innerHTML=cards.map(([label,value,note])=>'<article class="stat-card glass"><div class="stat-value">'+escapeHtml(value)+'</div><div class="stat-label">'+escapeHtml(label)+'</div><small style="display:block;color:var(--text-muted);margin-top:5px;">'+escapeHtml(note)+'</small></article>').join('');
  if(traffic)traffic.innerHTML=[
    ['Уникальные посетители сегодня',Number(m.visitorsToday)||0],
    ['Сессии сегодня',Number(m.sessionsToday)||0],
    ['Просмотры страниц сегодня',Number(m.pageViewsToday)||0],
    ['Сессии за 30 дней',Number(m.sessions30)||0],
    ['Просмотры страниц за 30 дней',Number(m.pageViews30)||0],
    ['Активные рекламные объявления',Number(m.activeAds)||0]
  ].map(([label,value])=>'<div class="finance-traffic-item"><strong>'+escapeHtml(String(value))+'</strong><span>'+escapeHtml(label)+'</span></div>').join('');
  const trafficChart=document.getElementById('adminFinanceTrafficChart');
  if(trafficChart){
    const rows=Array.isArray(data?.chart)?data.chart:[];
    const maxTraffic=Math.max(1,...rows.map(day=>Math.max(Number(day.pageViews)||0,Number(day.visitors)||0)));
    trafficChart.innerHTML=rows.map(day=>{
      const pageViews=Number(day.pageViews)||0,visitors=Number(day.visitors)||0;
      const h1=Math.max(1,Math.round(pageViews/maxTraffic*116)),h2=Math.max(1,Math.round(visitors/maxTraffic*116));
      const date=String(day.date||'').slice(5).split('-').reverse().join('.');
      return '<div class="finance-chart-day" title="'+escapeHtml(day.date+' · просмотры '+pageViews+' · посетители '+visitors)+'">'+
        '<div class="finance-chart-bars"><span class="finance-chart-pageviews" style="height:'+h1+'px"></span><span class="finance-chart-visitors" style="height:'+h2+'px"></span></div>'+
        '<small>'+escapeHtml(date)+'</small></div>';
    }).join('');
  }
  if(chart){
    const rows=Array.isArray(data?.chart)?data.chart:[];
    const max=Math.max(1,...rows.map(day=>Math.max(Number(day.turnoverRub)||0,(Number(day.commissionRub)||0)+(Number(day.donationsRub)||0)+(Number(day.advertisingRub)||0))));
    chart.innerHTML=rows.map(day=>{
      const turnover=Number(day.turnoverRub)||0,revenue=(Number(day.commissionRub)||0)+(Number(day.donationsRub)||0)+(Number(day.advertisingRub)||0);
      const h1=Math.max(1,Math.round(turnover/max*116)),h2=Math.max(1,Math.round(revenue/max*116));
      const date=String(day.date||'').slice(5).split('-').reverse().join('.');
      return '<div class="finance-chart-day" title="'+escapeHtml(day.date+' · оборот '+money(turnover)+' · доход '+money(revenue)+' · посетители '+Number(day.visitors||0))+'">'+
        '<div class="finance-chart-bars"><span class="finance-chart-turnover" style="height:'+h1+'px"></span><span class="finance-chart-revenue" style="height:'+h2+'px"></span></div>'+
        '<small>'+escapeHtml(date)+'</small></div>';
    }).join('');
  }
  if(body){
    const labels={commission:'Комиссия',donation:'Пожертвование',advertising:'Реклама',refund:'Возврат',expense:'Расход'};
    const rows=Array.isArray(data?.entries)?data.entries:[];
    body.innerHTML=rows.length?rows.map(row=>{
      const negative=['expense','refund'].includes(row.entryType);
      return '<tr><td>'+escapeHtml(new Date(Number(row.createdAt)).toLocaleString('ru-RU'))+'</td><td>'+escapeHtml(labels[row.entryType]||row.entryType)+'</td><td>'+escapeHtml(row.description||'—')+'</td><td><strong>'+(negative?'−':'+')+escapeHtml(money(row.amountRub))+'</strong></td><td><code>'+escapeHtml(row.referenceId||'')+'</code></td></tr>';
    }).join(''):'<tr><td colspan="5">Финансовых записей пока нет.</td></tr>';
  }
}

async function saveAdminFinanceEntry(event) {
  event.preventDefault();
  const form=document.getElementById('adminFinanceEntryForm');
  const button=document.getElementById('adminFinanceEntrySaveBtn');
  const status=document.getElementById('adminFinanceStatus');
  const payload={
    type:document.getElementById('adminFinanceEntryType')?.value||'',
    amount:String(document.getElementById('adminFinanceEntryAmount')?.value||'').trim(),
    description:String(document.getElementById('adminFinanceEntryDescription')?.value||'').trim()
  };
  if(button)button.disabled=true;
  try{
    await apiRequest('/api/admin/finance/entries',{method:'POST',body:JSON.stringify(payload)});
    form?.reset();
    showToast('Финансовая запись добавлена.','success');
    await loadAdminFinance();
  }catch(error){
    if(status)status.textContent=error.message||'Не удалось добавить финансовую запись.';
    showToast(error.message||'Не удалось добавить финансовую запись.','error');
  }finally{if(button)button.disabled=false;}
}

async function loadAdminInfoPages() {
  const status = document.getElementById('adminInfoPagesStatus');
  const select = document.getElementById('adminInfoPageSelect');
  if (status) status.textContent = 'Загрузка справочных страниц…';
  try {
    const result = await apiRequest('/api/admin/info-pages');
    adminInfoPages = Array.isArray(result.pages) ? result.pages : [];
    const selectedSlug = select?.value || '';
    if (select) {
      select.innerHTML = adminInfoPages.map(page =>
        '<option value="' + escapeHtml(page.slug) + '">' +
        escapeHtml(page.category + ' · ' + page.title) + '</option>'
      ).join('');
      const nextSlug = adminInfoPages.some(page => page.slug === selectedSlug)
        ? selectedSlug : (adminInfoPages[0]?.slug || '');
      select.value = nextSlug;
      renderAdminInfoPageEditor(nextSlug);
    }
    if (status) status.textContent = 'Доступно страниц: ' + adminInfoPages.length + '. Изменения сохраняются в базе сайта.';
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось загрузить справочные страницы.';
    showToast(error.message || 'Не удалось загрузить справочные страницы.', 'error');
  }
}

async function saveAdminInfoPage(event) {
  event.preventDefault();
  const select = document.getElementById('adminInfoPageSelect');
  const status = document.getElementById('adminInfoPagesStatus');
  const button = document.getElementById('adminInfoPageSaveBtn');
  const slug = String(select?.value || '');
  if (!slug) {
    showToast('Сначала выберите справочную страницу.', 'error');
    return;
  }
  const payload = {
    title: document.getElementById('adminInfoPageTitle')?.value || '',
    intro: document.getElementById('adminInfoPageIntro')?.value || '',
    sections: infoPageEditorTextToSections(document.getElementById('adminInfoPageContent')?.value || '')
  };
  if (!payload.sections.length) {
    showToast('Добавьте хотя бы один раздел или абзац.', 'error');
    return;
  }
  if (button) button.disabled = true;
  if (status) status.textContent = 'Сохраняем страницу…';
  try {
    const result = await apiRequest('/api/admin/info-pages/' + encodeURIComponent(slug), {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
    const index = adminInfoPages.findIndex(page => page.slug === slug);
    if (index >= 0) adminInfoPages[index] = result.page;
    const option = select.options[select.selectedIndex];
    if (option) option.textContent = result.page.category + ' · ' + result.page.title;
    renderAdminInfoPageEditor(slug);
    if (status) status.textContent = 'Страница сохранена. Изменения уже доступны посетителям.';
    showToast('Справочная страница сохранена.', 'success');
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось сохранить страницу.';
    showToast(error.message || 'Не удалось сохранить страницу.', 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

function setupAdmin() {
  document.getElementById('refreshAdminFinanceBtn')?.addEventListener('click', loadAdminFinance);
  document.getElementById('adminFinanceEntryForm')?.addEventListener('submit', saveAdminFinanceEntry);
  document.getElementById('refreshAdminUsersBtn')?.addEventListener('click', loadAdminUsers);
  document.getElementById('adminUsersTableBody')?.addEventListener('click', handleAdminUserAction);
  document.getElementById('refreshAdminAuditBtn')?.addEventListener('click', () => loadAdminAudit(true));
  document.getElementById('refreshAdminAdsBtn')?.addEventListener('click', loadAdminAds);
  document.getElementById('refreshAdminInfoPagesBtn')?.addEventListener('click', loadAdminInfoPages);
  document.getElementById('adminInfoPageSelect')?.addEventListener('change', event => renderAdminInfoPageEditor(event.target.value));
  document.getElementById('adminInfoPageForm')?.addEventListener('submit', saveAdminInfoPage);
  const adminAdForm = document.getElementById('adminAdForm');
  adminAdForm?.addEventListener('submit', saveAdminAd);
  // Keep clipboard paste working in every text field of the ad editor.
  // Insert plain text at the caret (or replace the selected text), just like a native input.
  adminAdForm?.addEventListener('paste', event => {
    const field = event.target;
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
    if (field.disabled || field.readOnly || ['hidden', 'checkbox', 'radio', 'file', 'button', 'submit', 'reset'].includes(field.type)) return;
    const clipboard = event.clipboardData;
    const pastedText = String(clipboard?.getData('text/plain') || clipboard?.getData('text') || '');
    if (!pastedText) return;
    event.preventDefault();
    const text = field.type === 'url' ? pastedText.trim() : pastedText;
    if (field.type === 'number') {
      field.value = text.trim();
    } else {
      const start = Number.isInteger(field.selectionStart) ? field.selectionStart : field.value.length;
      const end = Number.isInteger(field.selectionEnd) ? field.selectionEnd : field.value.length;
      if (typeof field.setRangeText === 'function') {
        field.setRangeText(text, start, end, 'end');
      } else {
        field.value = field.value.slice(0, start) + text + field.value.slice(end);
      }
    }
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  });
  document.getElementById('adminAdCancelBtn')?.addEventListener('click', resetAdminAdForm);
  document.getElementById('adminAdsTableBody')?.addEventListener('click', handleAdminAdAction);
  document.getElementById('refreshAdminDepositsBtn')?.addEventListener('click', () => loadAdminDeposits(true));
  document.getElementById('adminDepositsMoreBtn')?.addEventListener('click', () => loadAdminDeposits(false));
  ['adminDepositPeriod','adminDepositState','adminDepositNetwork'].forEach(id => document.getElementById(id)?.addEventListener('change', () => loadAdminDeposits(true)));
  document.getElementById('adminAuditMoreBtn')?.addEventListener('click', () => loadAdminAudit(false));
  document.getElementById('adminGoAccountBtn')?.addEventListener('click', () => navigateTo('account'));
  document.getElementById('logoutBtn').addEventListener('click', logout);
  document.getElementById('btnNewProduct').addEventListener('click', () => openForm());
  document.getElementById('cancelFormBtn').addEventListener('click', closeForm);
  document.getElementById('productForm').addEventListener('submit', saveProduct);
  document.getElementById('productForm').addEventListener('paste', event => handleProductImagePaste(event, 'admin'));
  document.getElementById('imagePreview')?.addEventListener('click', handleProductPhotoRemove);
  document.querySelectorAll('[data-admin-premium-rub]').forEach(input => input.addEventListener('input', updateAdminPremiumBasePrice));
  const categorySelect = document.getElementById('productCategory');
  if (categorySelect) categorySelect.addEventListener('change', () => { syncCryptoNetworkVisibility(); syncAiProductFields('admin'); syncAdminTelegramFields(); });
  document.getElementById('productAiTariff')?.addEventListener('change', () => syncAiProductFields('admin'));
  document.getElementById('productAiFile')?.addEventListener('change', () => validateAiFileSelection('productAiFile', 'productAiFileStatus'));
  document.getElementById('btnExport').addEventListener('click', exportJSON);
  document.getElementById('btnImport').addEventListener('click', () => document.getElementById('importFile').click());
  document.getElementById('importFile').addEventListener('change', importJSON);

  // Image upload
  document.getElementById('productImageFile').addEventListener('change', handleImageUpload);
  document.getElementById('clearImageBtn').addEventListener('click', clearImage);
  document.getElementById('productImage').addEventListener('input', handleImageUrlInput);

  const tonInput = document.getElementById('tonPaymentAddress');
  const tonSave = document.getElementById('saveTonAddressBtn');
  if (tonInput) tonInput.value = getTonAddress();
  if (tonSave) {
    tonSave.addEventListener('click', async () => {
      const addr = (document.getElementById('tonPaymentAddress').value || '').trim();
      if (!isValidAddressForNetwork(addr, 'TON')) {
        showToast('Введите GRAM-адрес в формате UQ… / EQ… или 0:…', 'error');
        return;
      }
      settings.tonAddress = addr;
      settings.depositWallets = (settings.depositWallets || []).map(wallet => wallet.network === 'TON' && ['GRAM','TON'].includes(wallet.asset) ? { ...wallet, address: addr } : wallet);
      try { await saveSettings(); } catch (error) { showToast(error.message, 'error'); return; }
      const ok = document.getElementById('tonAddressSaved');
      if (ok) {
        ok.style.display = 'inline';
        setTimeout(() => { ok.style.display = 'none'; }, 2000);
      }
      showToast('Адрес оплаты сохранён', 'success');
    });
  }

  const officialDepositTokens = {
    'TON:USDT': ['EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs', 6],
    'SOL:USDT': ['Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', 6],
    'SOL:USDC': ['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 6],
    'TRX:USDT': ['TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 6],
    'ETH:USDT': ['0xdac17f958d2ee523a2206206994597c13d831ec7', 6],
    'ETH:USDC': ['0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 6],
    'BASE:USDC': ['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 6]
  };
  const syncDepositTokenConfig = () => {
    const network = document.getElementById('depositWalletNetwork')?.value || '';
    const asset = document.getElementById('depositWalletAsset')?.value || '';
    const box = document.getElementById('depositTokenConfig');
    const needsToken = !!officialDepositTokens[network + ':' + asset];
    if (box) box.style.display = needsToken ? 'grid' : 'none';
    const label = document.querySelector('label[for="depositWalletTokenAddress"]');
    const input = document.getElementById('depositWalletTokenAddress');
    if (label) label.textContent = network === 'SOL' ? 'SPL mint (Solana)' : network === 'TON' ? 'Jetton master-контракт USDT' : network === 'TRX' ? 'TRC-20 contract (TRON)' : 'ERC-20 contract (' + (network || 'EVM') + ')';
    const official = officialDepositTokens[network + ':' + asset];
    if (input && official) input.value = official[0];
    const decimalsField = document.getElementById('depositWalletDecimals');
    if (decimalsField && official) decimalsField.value = String(official[1]);
    if (input) input.placeholder = network === 'SOL' ? 'Адрес mint Solana' : network === 'TON' ? 'EQ… / UQ… / 0:…' : network === 'TRX' ? 'T…' : '0x…';
  };
  document.getElementById('depositWalletNetwork')?.addEventListener('change', syncDepositTokenConfig);
  document.getElementById('depositWalletAsset')?.addEventListener('change', syncDepositTokenConfig);
  syncDepositTokenConfig();
  renderDepositWallets();
  document.getElementById('addDepositWalletBtn')?.addEventListener('click', () => {
    const network = document.getElementById('depositWalletNetwork')?.value || '';
    const asset = document.getElementById('depositWalletAsset')?.value || '';
    const address = (document.getElementById('depositWalletAddress')?.value || '').trim();
    const tokenAddress = (document.getElementById('depositWalletTokenAddress')?.value || '').trim();
    const decimalsInput = String(document.getElementById('depositWalletDecimals')?.value ?? '').trim();
    const decimals = decimalsInput === '' ? NaN : Number(decimalsInput);
    if (!isValidAddressForNetwork(address, network)) { showToast('Адрес не соответствует выбранной сети: ' + networkAddressHint(network), 'error'); return; }
    const official = officialDepositTokens[network + ':' + asset];
    if (['USDT','USDC'].includes(asset) && !official) { showToast('Этот токен официально не поддерживается в выбранной сети.', 'error'); return; }
    if (official) {
      if (tokenAddress !== official[0] || decimals !== official[1] || !isValidAddressForNetwork(tokenAddress, network)) {
        showToast('Контракт или decimals не совпадают с официальной конфигурацией этого токена.', 'error');
        return;
      }
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) { showToast('Decimals должны быть целым числом от 0 до 18', 'error'); return; }
    }
    const wallets = settings.depositWallets || [];
    if (wallets.some(item => item.network === network && item.asset === asset)) { showToast('Для этого актива и сети адрес уже добавлен', 'error'); return; }
    if (wallets.length >= 30) { showToast('Можно добавить не более 30 адресов', 'error'); return; }
    wallets.push({ network, asset, address, ...(official ? { tokenAddress, decimals } : {}), enabled: true });
    settings.depositWallets = wallets;
    document.getElementById('depositWalletAddress').value = '';
    if (document.getElementById('depositWalletTokenAddress')) document.getElementById('depositWalletTokenAddress').value = '';
    renderDepositWallets();
  });
  document.getElementById('depositWalletList')?.addEventListener('click', event => {
    const button = event.target.closest('button[data-wallet-remove]');
    if (!button) return;
    const index = Number(button.dataset.walletRemove);
    if (!Number.isInteger(index) || index < 0 || index >= (settings.depositWallets || []).length) return;
    settings.depositWallets.splice(index, 1);
    renderDepositWallets();
  });
  document.getElementById('depositWalletList')?.addEventListener('change', event => {
    const checkbox = event.target.closest('input[data-wallet-enabled]');
    if (!checkbox) return;
    const index = Number(checkbox.dataset.walletEnabled);
    if (!Number.isInteger(index) || !settings.depositWallets?.[index]) return;
    settings.depositWallets[index].enabled = checkbox.checked;
  });
  document.getElementById('saveDepositWalletsBtn')?.addEventListener('click', async () => {
    const button = document.getElementById('saveDepositWalletsBtn');
    button.disabled = true;
    try {
      await saveSettings();
      const saved = document.getElementById('depositWalletSaved');
      if (saved) { saved.style.display = 'inline'; setTimeout(() => { saved.style.display = 'none'; }, 2200); }
      showToast('Адреса кошельков сохранены', 'success');
      renderDepositWallets();
    } catch (error) { showToast(error.message || 'Не удалось сохранить адреса', 'error'); }
    finally { button.disabled = false; }
  });

  const settingsBox = document.getElementById('tonSettingsBox');
  if (settingsBox && !document.getElementById('contactLinksEditor')) {
    const editor = document.createElement('div'); editor.id = 'contactLinksEditor'; editor.style.cssText = 'margin-top:20px;padding-top:16px;border-top:1px solid var(--border);';
    editor.innerHTML = `<h3 style="margin:0 0 8px;font-size:1.05rem;">Ссылки для связи</h3><p style="color:var(--text-muted);font-size:.88rem;margin-bottom:10px;">Каждая строка: название|ссылка. Например: Telegram|https://t.me/username</p><textarea id="contactLinksInput" rows="5" placeholder="Владелец|https://t.me/username&#10;Телеграм-канал|https://t.me/+invite" style="width:100%;padding:10px;background:rgba(255,255,255,.06);border:1px solid var(--border);border-radius:8px;color:#fff;"></textarea><button type="button" class="btn btn-primary" id="saveContactLinksBtn" style="margin-top:10px;">Сохранить ссылки</button>`;
    settingsBox.appendChild(editor);
    document.getElementById('saveContactLinksBtn').addEventListener('click', async () => {
      const lines = document.getElementById('contactLinksInput').value.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
      const contactLinks = lines.map(line => { const i=line.indexOf('|'); return i>0 ? {label:line.slice(0,i).trim(),url:line.slice(i+1).trim()} : null; }).filter(Boolean);
      try { const result = await apiRequest('/api/settings',{method:'PUT',body:JSON.stringify({tonAddress:settings.tonAddress,contactLinks})}); settings.contactLinks=result.contactLinks||[]; renderContactLinks(); showToast('Ссылки для связи сохранены','success'); }
      catch(error){showToast(error.message,'error');}
    });
  }
  const editorInput=document.getElementById('contactLinksInput');
  if(editorInput) editorInput.value=(settings.contactLinks||[]).map(x=>`${x.label}|${x.url}`).join('\n');
}

function renderDepositWallets() {
  const container = document.getElementById('depositWalletList');
  if (!container) return;
  const wallets = Array.isArray(settings.depositWallets) ? settings.depositWallets : [];
  if (!wallets.length) {
    container.innerHTML = '<div style="padding:12px;border:1px dashed var(--border);border-radius:8px;color:var(--text-muted);font-size:.86rem;">Адреса ещё не добавлены. Старый GRAM-адрес продолжает работать для существующих заказов.</div>';
    return;
  }
  const networkNames = { TON: 'TON', SOL: 'Solana', TRX: 'TRON', ETH: 'Ethereum', BNB: 'BNB Smart Chain', BASE: 'Base' };
  container.innerHTML = wallets.map((wallet, index) => '<div style="display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:10px;align-items:center;padding:10px;border:1px solid var(--border);border-radius:8px;">' +
    '<input type="checkbox" data-wallet-enabled="' + index + '"' + (wallet.enabled !== false ? ' checked' : '') + ' aria-label="Включить адрес">' +
    '<div style="min-width:0;"><strong>' + escapeHtml(depositAssetLabel(wallet.asset)) + ' · ' + escapeHtml(networkNames[wallet.network] || wallet.network) + '</strong><div style="font-family:monospace;font-size:.76rem;overflow-wrap:anywhere;color:var(--text-muted);">' + escapeHtml(wallet.address) + '</div>' + (wallet.tokenAddress ? '<div style="font-size:.75rem;color:var(--text-muted);overflow-wrap:anywhere;">Mint / Master: ' + escapeHtml(wallet.tokenAddress) + ' · decimals: ' + escapeHtml(wallet.decimals) + '</div>' : (['TON','SOL','ETH','BNB','BASE','TRX'].includes(wallet.network) && (['USDT','USDC'].includes(wallet.asset) || wallet.asset === 'GRAM') ? '<div style="font-size:.75rem;color:var(--danger);">Не задан token contract / mint</div>' : '')) + '</div>' +
    '<button type="button" class="btn btn-outline" data-wallet-remove="' + index + '" style="padding:5px 9px;">Удалить</button></div>').join('');
}

function checkAdminAuth() {
  if (isOwnerAccount()) {
    isAdmin = true;
    showDashboard();
    return;
  }
  isAdmin = false;
  document.getElementById('adminLogin').style.display = 'none';
  document.getElementById('adminDashboard').style.display = 'none';
  // The only sign-in form is the normal account sign-in page.
  document.querySelectorAll('.page').forEach(section => section.classList.toggle('active', section.id === 'page-account'));
  refreshAccountUI();
}

async function logout() {
  try { await apiRequest('/api/auth/logout', { method: 'POST', body: '{}' }); }
  catch (error) { console.warn('logout', error); }
  currentUser = null;
  isAdmin = false;
  orders = [];
  refreshAccountUI();
  document.getElementById('adminLogin').style.display = 'none';
  document.getElementById('adminDashboard').style.display = 'none';
  closeForm();
  renderMyOrders();
  navigateTo('account');
  showToast('Вы вышли из аккаунта', 'success');
}

async function loadAdminUsers() {
  const status = document.getElementById('adminUsersStatus');
  const body = document.getElementById('adminUsersTableBody');
  if (!status || !body) return;
  status.textContent = 'Загрузка аккаунтов…';
  try {
    const result = await apiRequest('/api/admin/users');
    const users = Array.isArray(result.users) ? result.users : [];
    body.innerHTML = users.map(account => {
      const protectedOwner = Boolean(account.protectedOwner);
      const roleLabel = protectedOwner ? 'Владелец' : 'Покупатель';
      return '<tr><td>#' + Number(account.id) + '<br>' + escapeHtml(account.email) + '</td>' +
        '<td>' + roleLabel + '</td><td>' + (account.twoFactorEnabled ? 'Включена' : 'Нет') + '</td>' +
        '<td>' + (account.emailVerified ? 'Подтверждён' : 'Не подтверждён') + '</td>' +
        '<td>' + (account.loginLocked ? 'Запрещены' : 'Разрешены') + '</td><td>' +
        (protectedOwner ? '<span style="color:var(--text-muted)">Защищённый владелец</span>' :
          '<button class="btn btn-outline" type="button" data-admin-user-action="lock" data-user-id="' + Number(account.id) + '" data-value="' + (!account.loginLocked) + '">' + (account.loginLocked ? 'Разрешить входы' : 'Запретить входы') + '</button>') +
        '</td></tr>';
    }).join('') || '<tr><td colspan="6">Аккаунтов нет.</td></tr>';
    status.textContent = 'Аккаунтов: ' + users.length + (users.length === 500 ? ' (показаны первые 500)' : '');
  } catch (error) {
    status.textContent = 'Не удалось загрузить аккаунты: ' + (error.message || 'ошибка');
    body.innerHTML = '<tr><td colspan="6">Ошибка загрузки.</td></tr>';
  }
}

async function handleAdminUserAction(event) {
  const button = event.target.closest('button[data-admin-user-action]');
  if (!button) return;
  const id = Number(button.dataset.userId);
  const action = button.dataset.adminUserAction;
  const value = button.dataset.value;
  if (action !== 'lock') return;
  const payload = { loginLocked: value === 'true' };
  const confirmation = payload.loginLocked ? 'Запретить этому аккаунту новые входы?' : 'Разрешить этому аккаунту новые входы?';
  if (!window.confirm(confirmation)) return;
  button.disabled = true;
  try {
    await apiRequest('/api/admin/users/' + id, { method: 'PATCH', body: JSON.stringify(payload) });
    showToast('Настройки аккаунта обновлены. Действие записано в журнал.', 'success');
    await loadAdminUsers();
    await loadAdminAudit(true);
  } catch (error) {
    showToast(error.message || 'Не удалось изменить аккаунт', 'error');
    button.disabled = false;
  }
}

let adminAuditBefore = null;
let adminDepositsBefore = null;
function depositHistoryRange(period) {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (period === 'today') return { from: start.getTime() };
  if (period === 'yesterday') { const end = new Date(start); end.setDate(end.getDate() - 1); return { from: end.getTime(), to: start.getTime() }; }
  if (period === 'week') {
    const day = (start.getDay() + 6) % 7;
    start.setDate(start.getDate() - day);
    return { from: start.getTime() };
  }
  if (period === 'month') return { from: new Date(now.getFullYear(), now.getMonth(), 1).getTime() };
  return {};
}
function appendDepositFilters(query, prefix) {
  const period = document.getElementById(prefix + 'Period')?.value || 'all';
  const range = depositHistoryRange(period);
  if (range.from) query.set('from', String(range.from));
  if (range.to) query.set('to', String(range.to));
  document.getElementById(prefix + 'State')?.selectedOptions && [...document.getElementById(prefix + 'State').selectedOptions].forEach(o => query.append('state', o.value));
  document.getElementById(prefix + 'Network')?.selectedOptions && [...document.getElementById(prefix + 'Network').selectedOptions].forEach(o => query.append('network', o.value));
}
async function loadAdminDeposits(reset = true) {
  const status = document.getElementById('adminDepositsStatus');
  const body = document.getElementById('adminDepositsTableBody');
  const more = document.getElementById('adminDepositsMoreBtn');
  if (!status || !body) return;
  if (reset) { adminDepositsBefore = null; body.innerHTML = ''; }
  status.textContent = 'Загрузка истории пополнений…';
  try {
    const query = new URLSearchParams({ limit: '50' });
    appendDepositFilters(query, 'adminDeposit');
    if (adminDepositsBefore) query.set('before', JSON.stringify(adminDepositsBefore));
    const result = await apiRequest('/api/admin/deposits?' + query.toString());
    const deposits = Array.isArray(result.deposits) ? result.deposits : [];
    const rows = deposits.map(d => '<tr><td>' + escapeHtml(formatSecurityDate(d.createdAt)) + '</td><td>#' + Number(d.userId) + (d.email ? '<div style="color:var(--text-muted);font-size:.8rem;">' + escapeHtml(d.email) + '</div>' : '') + '</td><td>' + escapeHtml(depositAssetLabel(d.asset)) + '</td><td>' + escapeHtml(depositNetworkLabel(d.network)) + '</td><td>' + escapeHtml(d.paymentAmount || d.amount) + '</td><td>' + escapeHtml(depositStatusLabel(d.status)) + '</td><td style="max-width:180px;overflow-wrap:anywhere;">' + escapeHtml(d.txHash || '—') + '</td></tr>').join('');
    body.insertAdjacentHTML('beforeend', rows);
    adminDepositsBefore = result.nextBefore || null;
    more.style.display = adminDepositsBefore ? '' : 'none';
    status.textContent = deposits.length ? 'Показано заявок: ' + body.querySelectorAll('tr').length : (reset ? 'Заявок пока нет.' : 'Больше заявок нет.');
  } catch (error) {
    status.textContent = 'Не удалось загрузить историю: ' + (error.message || 'ошибка');
    if (reset) body.innerHTML = '<tr><td colspan="7">Ошибка загрузки.</td></tr>';
    more.style.display = 'none';
  }
}


// ===================== ADVERTISEMENTS =====================
let sidebarAdvertisements = [];
let adminAdvertisements = [];

function renderSidebarAds(containerId, placement) {
  const root = document.getElementById(containerId);
  if (!root) return;
  const ads = sidebarAdvertisements.filter(ad => ad.placement === placement || ad.placement === 'both').slice(0, 4);
  if (!ads.length) {
    root.innerHTML = '<div class="sidebar-ad-empty">Свободное место для рекламы</div>';
    return;
  }
  root.innerHTML = ads.map(ad => {
    const image = ad.imageUrl
      ? '<img class="sidebar-ad-image" loading="lazy" referrerpolicy="no-referrer" src="' + escapeHtml(ad.imageUrl) + '" alt="' + escapeHtml(ad.title) + '">'
      : '<span class="sidebar-ad-image-placeholder">BERSERK MARKET</span>';
    return '<a class="sidebar-ad-card" href="' + escapeHtml(ad.targetUrl) + '" target="_blank" rel="noopener noreferrer sponsored">' +
      image + '<span class="sidebar-ad-copy"><span class="sidebar-ad-tag">РЕКЛАМА</span>' +
      '<strong class="sidebar-ad-title">' + escapeHtml(ad.title) + '</strong>' +
      (ad.description ? '<span class="sidebar-ad-description">' + escapeHtml(ad.description) + '</span>' : '') +
      '</span></a>';
  }).join('');
}

async function loadSidebarAds() {
  try {
    const result = await apiRequest('/api/ads');
    sidebarAdvertisements = Array.isArray(result.ads) ? result.ads : [];
  } catch (error) {
    console.warn('Не удалось загрузить рекламу:', error);
    sidebarAdvertisements = [];
  }
  renderSidebarAds('leftAdsList', 'left');
  renderSidebarAds('rightAdsList', 'right');
}

function adminAdPayloadFromRecord(ad, active = ad.active) {
  return {
    title: ad.title,
    description: ad.description || '',
    imageUrl: ad.imageUrl || '',
    targetUrl: ad.targetUrl,
    placement: ad.placement,
    sortOrder: Number(ad.sortOrder) || 0,
    active: Boolean(active)
  };
}

function renderAdminAds() {
  const body = document.getElementById('adminAdsTableBody');
  const status = document.getElementById('adminAdsStatus');
  if (!body) return;
  if (!adminAdvertisements.length) {
    body.innerHTML = '<tr><td colspan="6">Рекламных объявлений пока нет. Создайте первое выше.</td></tr>';
  } else {
    body.innerHTML = adminAdvertisements.map(ad => {
      const placement = ad.placement === 'both' ? 'Обе панели' : ad.placement === 'left' ? 'Левая' : 'Правая';
      return '<tr><td>#' + Number(ad.id) + '</td><td><strong>' + escapeHtml(ad.title) + '</strong>' +
        (ad.description ? '<div style="color:var(--text-muted);font-size:.78rem;margin-top:3px;">' + escapeHtml(ad.description) + '</div>' : '') +
        '</td><td>' + placement + '</td><td>' + Number(ad.sortOrder) + '</td><td>' +
        (ad.active ? '<span style="color:var(--success);">Активно</span>' : '<span style="color:var(--text-muted);">Выключено</span>') +
        '</td><td><div class="admin-ad-row-actions">' +
        '<button type="button" class="btn btn-outline" data-admin-ad-action="edit" data-ad-id="' + Number(ad.id) + '">Изменить</button>' +
        '<button type="button" class="btn btn-outline" data-admin-ad-action="toggle" data-ad-id="' + Number(ad.id) + '">' + (ad.active ? 'Отключить' : 'Включить') + '</button>' +
        '<button type="button" class="btn btn-outline" data-admin-ad-action="delete" data-ad-id="' + Number(ad.id) + '">Удалить</button>' +
        '</div></td></tr>';
    }).join('');
  }
  if (status) status.textContent = 'Всего объявлений: ' + adminAdvertisements.length + ' · Активных: ' + adminAdvertisements.filter(ad => ad.active).length;
}

async function loadAdminAds() {
  const status = document.getElementById('adminAdsStatus');
  if (status) status.textContent = 'Загрузка объявлений…';
  try {
    const result = await apiRequest('/api/admin/ads');
    adminAdvertisements = Array.isArray(result.ads) ? result.ads : [];
    renderAdminAds();
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось загрузить объявления.';
    showToast(error.message || 'Не удалось загрузить рекламу', 'error');
  }
}

function resetAdminAdForm() {
  const form = document.getElementById('adminAdForm');
  if (form) form.reset();
  const id = document.getElementById('adminAdId');
  if (id) id.value = '';
  const heading = document.querySelector('#adminAdsPanel .admin-ad-form');
  const save = document.getElementById('adminAdSaveBtn');
  const cancel = document.getElementById('adminAdCancelBtn');
  if (heading) heading.dataset.editing = 'false';
  if (save) save.textContent = 'Добавить рекламу';
  if (cancel) cancel.hidden = true;
}

function editAdminAd(ad) {
  document.getElementById('adminAdId').value = String(ad.id);
  document.getElementById('adminAdTitle').value = ad.title || '';
  document.getElementById('adminAdDescription').value = ad.description || '';
  document.getElementById('adminAdImageUrl').value = ad.imageUrl || '';
  document.getElementById('adminAdTargetUrl').value = ad.targetUrl || '';
  document.getElementById('adminAdPlacement').value = ad.placement || 'right';
  document.getElementById('adminAdSortOrder').value = String(Number(ad.sortOrder) || 0);
  document.getElementById('adminAdActive').checked = Boolean(ad.active);
  document.getElementById('adminAdSaveBtn').textContent = 'Сохранить изменения';
  document.getElementById('adminAdCancelBtn').hidden = false;
  document.getElementById('adminAdsPanel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  document.getElementById('adminAdTitle')?.focus();
}

async function saveAdminAd(event) {
  event.preventDefault();
  const save = document.getElementById('adminAdSaveBtn');
  const id = String(document.getElementById('adminAdId')?.value || '').trim();
  const payload = {
    title: document.getElementById('adminAdTitle').value.trim(),
    description: document.getElementById('adminAdDescription').value.trim(),
    imageUrl: document.getElementById('adminAdImageUrl').value.trim(),
    targetUrl: document.getElementById('adminAdTargetUrl').value.trim(),
    placement: document.getElementById('adminAdPlacement').value,
    sortOrder: Number(document.getElementById('adminAdSortOrder').value || 0),
    active: document.getElementById('adminAdActive').checked
  };
  if (save) save.disabled = true;
  try {
    const path = id ? '/api/admin/ads/' + encodeURIComponent(id) : '/api/admin/ads';
    await apiRequest(path, { method: id ? 'PATCH' : 'POST', body: JSON.stringify(payload) });
    resetAdminAdForm();
    await Promise.all([loadAdminAds(), loadSidebarAds()]);
    showToast(id ? 'Рекламное объявление обновлено' : 'Рекламное объявление добавлено', 'success');
  } catch (error) {
    showToast(error.message || 'Не удалось сохранить рекламу', 'error');
  } finally {
    if (save) save.disabled = false;
  }
}

async function handleAdminAdAction(event) {
  const button = event.target.closest('button[data-admin-ad-action]');
  if (!button) return;
  const ad = adminAdvertisements.find(item => Number(item.id) === Number(button.dataset.adId));
  if (!ad) return;
  const action = button.dataset.adminAdAction;
  if (action === 'edit') {
    editAdminAd(ad);
    return;
  }
  if (action === 'delete' && !confirm('Удалить рекламное объявление «' + ad.title + '»?')) return;
  button.disabled = true;
  try {
    if (action === 'delete') {
      await apiRequest('/api/admin/ads/' + encodeURIComponent(ad.id), { method: 'DELETE' });
      if (String(document.getElementById('adminAdId')?.value) === String(ad.id)) resetAdminAdForm();
      showToast('Рекламное объявление удалено', 'success');
    } else if (action === 'toggle') {
      await apiRequest('/api/admin/ads/' + encodeURIComponent(ad.id), {
        method: 'PATCH',
        body: JSON.stringify(adminAdPayloadFromRecord(ad, !ad.active))
      });
      showToast(ad.active ? 'Реклама отключена' : 'Реклама включена', 'success');
    }
    await Promise.all([loadAdminAds(), loadSidebarAds()]);
  } catch (error) {
    showToast(error.message || 'Не удалось изменить объявление', 'error');
  } finally {
    button.disabled = false;
  }
}

async function loadAdminAudit(reset = true) {
  const status = document.getElementById('adminAuditStatus');
  const body = document.getElementById('adminAuditTableBody');
  const more = document.getElementById('adminAuditMoreBtn');
  if (!status || !body) return;
  if (reset) { adminAuditBefore = null; body.innerHTML = ''; }
  status.textContent = 'Загрузка журнала…';
  try {
    const query = new URLSearchParams({ limit: '50' });
    if (adminAuditBefore) query.set('before', String(adminAuditBefore));
    const result = await apiRequest('/api/admin/audit?' + query.toString());
    const events = Array.isArray(result.events) ? result.events : [];
    const rows = events.map(event => {
      const before = event.before || {};
      const after = event.after || {};
      const truncated = Boolean(before._truncated || after._truncated);
      const changes = (truncated
        ? '<div style="color:var(--text-muted)">Часть данных этой записи была обрезана старой версией журнала; само событие сохранено.</div>'
        : Object.keys(after).slice(0, 8).map(key => {
            const oldValue = before[key] == null ? '—' : JSON.stringify(before[key]);
            const newValue = after[key] == null ? '—' : JSON.stringify(after[key]);
            return '<div><strong>' + escapeHtml(key) + ':</strong> ' + escapeHtml(oldValue.slice(0, 100)) + ' → ' + escapeHtml(newValue.slice(0, 100)) + '</div>';
          }).join(''));
      return '<tr><td>' + escapeHtml(formatSecurityDate(event.created_at)) + '</td><td>#' + Number(event.actor_user_id) + '</td><td>' + escapeHtml(event.action) + '</td><td>' + escapeHtml(event.target_type + (event.target_id ? ' #' + event.target_id : '')) + '</td><td>' + (changes || '<span style="color:var(--text-muted)">Запись события</span>') + '</td></tr>';
    }).join('');
    body.insertAdjacentHTML('beforeend', rows);
    adminAuditBefore = result.nextBefore || null;
    more.style.display = adminAuditBefore ? '' : 'none';
    status.textContent = events.length ? 'Показано записей: ' + body.querySelectorAll('tr').length : (reset ? 'Записей пока нет.' : 'Больше записей нет.');
  } catch (error) {
    status.textContent = 'Не удалось загрузить журнал: ' + (error.message || 'ошибка');
    if (reset) body.innerHTML = '<tr><td colspan="5">Ошибка загрузки.</td></tr>';
    more.style.display = 'none';
  }
}

async function showDashboard() {
  document.getElementById('adminLogin').style.display = 'none';
  document.getElementById('adminDashboard').style.display = 'block';
  const tonInput = document.getElementById('tonPaymentAddress');
  if (tonInput) tonInput.value = getTonAddress();
  updateStats();
  renderAdminTable();
  loadAdminAudit(true);
  loadAdminDeposits(true);
  loadAdminUsers();
  loadAdminInfoPages();
  try { await loadOrders(); } catch (error) { showToast(error.message, 'error'); }
}

function updateStats() {
  const total = products.length;
  const active = products.filter(p => p.active).length;
  const value = products.reduce((sum, p) => sum + (p.active ? p.price : 0), 0);
  document.getElementById('statTotal').textContent = total;
  document.getElementById('statActive').textContent = active;
  document.getElementById('statValue').textContent = formatPrice(value) + ' ₽';
}

function renderAdminTable() {
  const tbody = document.getElementById('adminTableBody');
  const empty = document.getElementById('adminEmpty');
  if (products.length === 0) {
    tbody.innerHTML = '';
    empty.style.display = 'block';
    return;
  }
  empty.style.display = 'none';
  tbody.innerHTML = products.map(p => `
    <tr>
      <td>#${p.id}</td>
      <td>${getProductTitleMarkup(p, p.title, 'small')}</td>
      <td>${getCategoryName(p.category)}${p.category === 'crypto' && getProductNetworks(p).length ? `<br><small style="color:var(--text-muted);">${getProductNetworks(p).map(depositNetworkLabel).join(', ')}</small>` : ''}</td>
      <td>${p.special === 'usdt' ? (() => { const x=getUsdtExchangeConfig(p); return 'от ' + formatTon(usdtToTon(x.minUsd,x)) + ' GRAM'; })() : ((p.special === 'premium' || p.special === 'stars') ? escapeHtml(getSpecialListingPriceText(p)) : ((p.price > 0 ? formatPrice(p.price) + ' ₽' : 'Цена по запросу') + (p.priceTon > 0 ? ' / ' + formatListingGram(p.priceTon) + ' TON' : '')))}</td>
      <td><span class="badge ${p.active ? 'badge-active' : 'badge-hidden'}">${p.active ? 'Активен' : 'Скрыт'}</span></td>
      <td><div class="action-btns">
        <button class="btn-icon" title="Редактировать" data-bm-action="editProduct" data-bm-id="${p.id}">✏️</button>
        ${p.special === 'premium' ? '' : '<button class="btn-icon" title="Изменить цену" data-bm-action="quickPrice" data-bm-id="' + p.id + '">💰</button>'}
        <button class="btn-icon" title="${p.active ? 'Скрыть' : 'Показать'}" data-bm-action="toggleActive" data-bm-id="${p.id}">${p.active ? '👁️' : '👁️‍🗨️'}</button>
        <button class="btn-icon delete" title="Удалить" data-bm-action="deleteProduct" data-bm-id="${p.id}">🗑️</button>
      </div></td>
    </tr>`).join('');
}

// Product photo handling (up to three images, shared by admin and sellers).
let currentImageData = '';
let currentProductImages = [];
let sellerProductImages = [];

function productPhotoState(kind) { return kind === 'seller' ? sellerProductImages : currentProductImages; }
function setProductPhotoState(kind, photos) {
  if (kind === 'seller') sellerProductImages = photos;
  else { currentProductImages = photos; currentImageData = photos[0] || ''; }
}
function renderProductImagePreviews(kind = 'admin') {
  const photos = productPhotoState(kind);
  const container = document.getElementById(kind === 'seller' ? 'sellerProductImagePreview' : 'imagePreview');
  const clearBtn = kind === 'admin' ? document.getElementById('clearImageBtn') : null;
  if (!container) return;
  container.innerHTML = photos.length ? photos.map((photo, index) => `
    <div class="product-photo-thumb">
      <img src="${escapeHtml(photo)}" alt="Фото товара ${index + 1}">
      <span class="product-photo-index">${index + 1}</span>
      <button type="button" class="product-photo-remove" data-photo-remove="${index}" data-photo-kind="${kind}" aria-label="Удалить фотографию ${index + 1}">×</button>
    </div>`).join('') : '<span class="preview-placeholder">📷</span>';
  if (clearBtn) clearBtn.style.display = photos.length ? 'inline-flex' : 'none';
}
function updateImagePreview(src) {
  if (typeof src === 'string' && src && !currentProductImages.length) setProductPhotoState('admin', [src]);
  renderProductImagePreviews('admin');
}
function readResizedProductImage(file) {
  return new Promise((resolve, reject) => {
    if (!file || !String(file.type || '').startsWith('image/')) return reject(new Error('Выберите файл изображения.'));
    if (file.size < 1 || file.size > 1.5 * 1024 * 1024) return reject(new Error('Размер одной фотографии должен быть не более 1,5 МБ.'));
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Не удалось прочитать фотографию.'));
    reader.onload = event => resizeImage(event.target.result, 1200, 1200, resolve);
    reader.readAsDataURL(file);
  });
}
async function addProductImageFiles(fileList, kind = 'admin') {
  const files = Array.from(fileList || []).filter(file => file && String(file.type || '').startsWith('image/'));
  if (!files.length) return;
  const photos = [...productPhotoState(kind)];
  if (photos.length + files.length > 3) {
    showToast('На одно объявление можно добавить максимум 3 фотографии.', 'error');
    return;
  }
  try {
    for (const file of files) photos.push(await readResizedProductImage(file));
    setProductPhotoState(kind, photos);
    renderProductImagePreviews(kind);
    showToast('Фотографии добавлены.', 'success');
  } catch (error) {
    showToast(error.message || 'Не удалось добавить фотографию.', 'error');
  }
  const input = document.getElementById(kind === 'seller' ? 'sellerProductImageFiles' : 'productImageFile');
  if (input) input.value = '';
}
function handleImageUpload(event) { addProductImageFiles(event.target.files, 'admin'); }
function handleSellerImageUpload(event) { addProductImageFiles(event.target.files, 'seller'); }
function isAllowedProductImageSource(value) {
  const source = String(value || '').trim();
  if (!source) return true;
  if (/^data:image\/(?:jpeg|png|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/i.test(source)) return true;
  try {
    const parsed = new URL(source);
    return ['http:', 'https:'].includes(parsed.protocol) && source.length <= 2500;
  } catch {
    return false;
  }
}
function handleProductImagePaste(event, kind = 'admin') {
  const clipboard = event.clipboardData;
  const items = Array.from(clipboard?.items || []);
  const imageFiles = items
    .filter(item => item.kind === 'file' && String(item.type || '').startsWith('image/'))
    .map(item => { try { return item.getAsFile(); } catch { return null; } })
    .filter(Boolean);
  if (imageFiles.length) {
    event.preventDefault();
    addProductImageFiles(imageFiles, kind);
    return;
  }

  // Some browsers copy an image from a webpage as HTML with an <img> source,
  // rather than exposing it as an image File in clipboardData.items.
  const html = clipboard?.getData('text/html') || '';
  if (html) {
    const parsedHtml = new DOMParser().parseFromString(html, 'text/html');
    const imageSource = Array.from(parsedHtml.querySelectorAll('img[src]'))
      .map(image => image.getAttribute('src') || '')
      .find(source => isAllowedProductImageSource(source));
    if (imageSource) {
      event.preventDefault();
      const photos = [...productPhotoState(kind)];
      if (photos.length >= 3) {
        showToast('На одно объявление можно добавить максимум 3 фотографии.', 'error');
        return;
      }
      photos.push(imageSource);
      setProductPhotoState(kind, photos);
      renderProductImagePreviews(kind);
      showToast('Фотография добавлена.', 'success');
    }
  }
}
function removeProductImage(index, kind = 'admin') {
  const photos = [...productPhotoState(kind)];
  if (!Number.isInteger(index) || index < 0 || index >= photos.length) return;
  photos.splice(index, 1);
  setProductPhotoState(kind, photos);
  if (kind === 'admin') {
    const url = document.getElementById('productImage');
    if (url && index === 0) url.value = '';
  } else {
    const url = document.getElementById('sellerProductImage');
    if (url && index === 0) url.value = '';
  }
  renderProductImagePreviews(kind);
}
function handleProductPhotoRemove(event) {
  const button = event.target.closest('[data-photo-remove]');
  if (!button) return;
  removeProductImage(Number(button.getAttribute('data-photo-remove')), button.getAttribute('data-photo-kind') || 'admin');
}
function resizeImage(dataUrl, maxWidth, maxHeight, callback) {
  const img = new Image();
  img.onload = () => {
    let { width, height } = img;
    if (width <= maxWidth && height <= maxHeight) { callback(dataUrl); return; }
    const ratio = Math.min(maxWidth / width, maxHeight / height);
    width = Math.round(width * ratio);
    height = Math.round(height * ratio);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, width, height);
    callback(canvas.toDataURL('image/jpeg', 0.82));
  };
  img.onerror = () => callback(dataUrl);
  img.src = dataUrl;
}
function setFirstPhotoFromUrl(kind, rawUrl) {
  const url = String(rawUrl || '').trim();
  const photos = [...productPhotoState(kind)];
  if (url) {
    if (photos.length) photos[0] = url;
    else photos.push(url);
  } else if (photos.length && !photos[0].startsWith('data:')) {
    photos.shift();
  }
  setProductPhotoState(kind, photos.slice(0, 3));
  renderProductImagePreviews(kind);
}
function handleImageUrlInput(event) { setFirstPhotoFromUrl('admin', event.target.value); }
function handleSellerImageUrlInput(event) { setFirstPhotoFromUrl('seller', event.target.value); }
function clearImage() {
  setProductPhotoState('admin', []);
  document.getElementById('productImage').value = '';
  document.getElementById('productImageFile').value = '';
  renderProductImagePreviews('admin');
}

function updateAdminPremiumBasePrice() {
  const values = [3, 6, 12, 24].map(months => Number(document.getElementById('adminPremiumRub' + months)?.value));
  const valid = values.filter(value => Number.isFinite(value) && value > 0);
  const base = document.getElementById('productPrice');
  if (base && valid.length) base.value = String(Math.min(...valid));
}
function syncAdminTelegramFields(product = null) {
  const current = product || (editingId ? products.find(item => Number(item.id) === Number(editingId)) : null);
  const special = current?.special || '';
  const premium = special === 'premium';
  const box = document.getElementById('adminTelegramSpecialFields');
  const premiumBox = document.getElementById('adminPremiumPricesFields');
  const category = document.getElementById('productCategory');
  const priceLabel = document.getElementById('productPriceLabel');
  const gramLabel = document.getElementById('productPriceTonLabel');
  const gramGroup = document.getElementById('productPriceTonGroup');
  const price = document.getElementById('productPrice');
  if (box) box.hidden = !['stars', 'premium'].includes(special);
  if (premiumBox) premiumBox.hidden = !premium;
  if (category) category.disabled = Boolean(special);
  if (priceLabel) priceLabel.textContent = special === 'stars' ? 'Цена за 1 Star (₽) *' : premium ? 'Цена от (₽) *' : 'Цена (₽) *';
  if (gramLabel) gramLabel.textContent = special === 'stars' ? 'Цена за 1 Star (GRAM)' : 'Цена для эскроу (TON)';
  if (gramGroup) gramGroup.hidden = premium;
  if (price) price.readOnly = premium;
  for (const months of [3, 6, 12, 24]) {
    const rubInput = document.getElementById('adminPremiumRub' + months);
    const gramInput = document.getElementById('adminPremiumGram' + months);
    if (rubInput) { rubInput.disabled = !premium; rubInput.required = premium; }
    if (gramInput) gramInput.disabled = !premium;
  }
  if (premium) updateAdminPremiumBasePrice();
}
function openForm(product = null) {
  editingId = product ? Number(product.id) : null;
  document.getElementById('formTitle').textContent = product ? 'Редактировать объявление' : 'Новое объявление';
  document.getElementById('productId').value = product ? product.id : '';
  document.getElementById('productTitle').value = product ? product.title : '';
  document.getElementById('productPrice').value = product ? product.price : '';
  const tonField = document.getElementById('productPriceTon');
  if (tonField) tonField.value = product && product.priceTon != null ? product.priceTon : '';
  document.getElementById('productCategory').value = product ? product.category : 'games';
  const adminServiceBrand = product?.special === 'usdt' ? 'usdt' : ['stars','premium'].includes(product?.special) ? 'telegram' : (product?.serviceBrand || getProductServiceBrand(product) || '');
  document.getElementById('productServiceBrand').value = adminServiceBrand;
  document.getElementById('productAiTariff').value = product?.aiTariff || 'FREE';
  document.getElementById('productAiModel').value = product?.aiModel || '';
  document.getElementById('productAiFile').value = '';
  document.getElementById('productAiFileStatus').textContent = product?.aiHasFile ? 'Загружен файл: ' + (product.aiFileName || 'текстовый файл') + ' · выберите новый файл, чтобы заменить его.' : 'Загрузите файл до 2 МБ. Файл хранится на сервере и выдаётся по тарифу.';
  const premiumRub = product?.premiumPrices || PREMIUM_PRICES;
  const premiumGram = product?.premiumPricesGram || {};
  for (const months of [3, 6, 12, 24]) {
    const rubInput = document.getElementById('adminPremiumRub' + months);
    const gramInput = document.getElementById('adminPremiumGram' + months);
    if (rubInput) rubInput.value = premiumRub[months] ?? PREMIUM_PRICES[months];
    if (gramInput) gramInput.value = premiumGram[months] ?? '';
  }
  syncAiProductFields('admin');
  document.getElementById('productActive').value = product ? String(product.active !== false) : 'true';
  document.getElementById('productDesc').value = product ? (product.description || '') : '';
  const selectedNetworks = product ? getProductNetworks(product) : [];
  document.querySelectorAll('input[name="cryptoNetwork"]').forEach(input => { input.checked = selectedNetworks.includes(input.value); });
  const exchangeConfig = getUsdtExchangeConfig(product);
  const exchangeEnabledInput = document.getElementById('exchangeEnabled');
  const exchangeMinInput = document.getElementById('exchangeMinUsd');
  const exchangeBaseInput = document.getElementById('exchangeBaseTon');
  const exchangeRateInput = document.getElementById('exchangeRateTon');
  if (exchangeEnabledInput) exchangeEnabledInput.checked = exchangeConfig.enabled;
  if (exchangeMinInput) exchangeMinInput.value = String(exchangeConfig.minUsd);
  if (exchangeBaseInput) exchangeBaseInput.value = String(exchangeConfig.baseGram);
  if (exchangeRateInput) exchangeRateInput.value = String(exchangeConfig.rateGram);
  syncCryptoNetworkVisibility();
  syncAdminTelegramFields(product);
  currentProductImages = getProductPhotos(product);
  currentImageData = currentProductImages[0] || '';
  const firstUrl = currentImageData && !currentImageData.startsWith('data:') ? currentImageData : '';
  document.getElementById('productImage').value = firstUrl;
  document.getElementById('productImageFile').value = '';
  renderProductImagePreviews('admin');
  document.getElementById('productFormWrap').style.display = 'block';
  document.getElementById('productFormWrap').scrollIntoView({ behavior: 'smooth' });
}
function syncCryptoNetworkVisibility() {
  const group = document.getElementById('cryptoNetworksGroup');
  const category = document.getElementById('productCategory');
  const exchangeBox = document.getElementById('cryptoExchangeSettings');
  const editedProduct = editingId ? products.find(product => Number(product.id) === Number(editingId)) : null;
  if (group && category) group.style.display = category.value === 'crypto' ? 'block' : 'none';
  if (exchangeBox) exchangeBox.style.display = category?.value === 'crypto' && editedProduct?.special === 'usdt' ? 'block' : 'none';
}
function closeForm() {
  document.getElementById('productFormWrap').style.display = 'none';
  document.getElementById('productForm').reset();
  editingId = null;
  currentProductImages = [];
  currentImageData = '';
  document.getElementById('productAiFileStatus').textContent = 'Загрузите файл до 2 МБ. Файл хранится на сервере и выдаётся по тарифу.';
  syncCryptoNetworkVisibility();
  syncAiProductFields('admin');
  syncAdminTelegramFields(null);
  renderProductImagePreviews('admin');
}
async function saveProduct(e) {
  e.preventDefault();
  const title = document.getElementById('productTitle').value.trim();
  const category = document.getElementById('productCategory').value;
  const existing = editingId ? (products.find(p => Number(p.id) === Number(editingId)) || {}) : {};
  const serviceBrand = existing.special === 'usdt' ? 'usdt' : ['stars','premium'].includes(existing.special) ? 'telegram' : (document.getElementById('productServiceBrand')?.value || '');
  const aiTariff = category === 'ai' ? document.getElementById('productAiTariff').value : '';
  const aiModel = category === 'ai' ? document.getElementById('productAiModel').value.trim() : '';
  const isPremium = existing.special === 'premium';
  let price = category === 'ai' && aiTariff === 'FREE' ? 0 : Number(document.getElementById('productPrice').value);
  const priceTonRaw = document.getElementById('productPriceTon')?.value;
  const priceTon = priceTonRaw !== undefined && priceTonRaw !== '' ? parseFloat(priceTonRaw) : null;
  let premiumPrices = null;
  let premiumPricesGram = null;
  if (isPremium) {
    premiumPrices = {};
    premiumPricesGram = {};
    for (const months of [3, 6, 12, 24]) {
      const rubValue = Number(document.getElementById('adminPremiumRub' + months).value);
      const gramRaw = document.getElementById('adminPremiumGram' + months).value.trim();
      const gramValue = gramRaw === '' ? null : Number(gramRaw);
      if (!Number.isFinite(rubValue) || rubValue <= 0 || rubValue > 1_000_000_000 || !hasAtMostTwoDecimals(rubValue)) {
        showToast('Укажите цену в рублях для каждого срока Premium (до сотых).', 'error');
        return;
      }
      if (gramValue !== null && (!Number.isFinite(gramValue) || gramValue <= 0 || gramValue > 1_000_000_000 || !hasAtMostTwoDecimals(gramValue))) {
        showToast('Цена Premium в GRAM должна быть положительной и указана до сотых.', 'error');
        return;
      }
      premiumPrices[months] = Math.round(rubValue * 100) / 100;
      premiumPricesGram[months] = gramValue === null ? null : Math.round(gramValue * 100) / 100;
    }
    price = Math.min(...Object.values(premiumPrices));
  }
  const active = document.getElementById('productActive').value === 'true';
  const description = document.getElementById('productDesc').value.trim();
  const networks = category === 'crypto'
    ? [...new Set(Array.from(document.querySelectorAll('input[name="cryptoNetwork"]:checked')).map(input => input.value).filter(n => USDT_NETWORKS.includes(n)))]
    : [];
  
  // Preserve up to three uploaded/pasted images and optionally set the first one from URL.
  let images = [...currentProductImages];
  const urlVal = document.getElementById('productImage').value.trim();
  if (urlVal) {
    if (images.length) images[0] = urlVal;
    else images.push(urlVal);
  }
  images = images.slice(0, 3);
  const image = images[0] || '';

  if (category === 'ai' && !aiModel) { showToast('Укажите модель ИИ, для которой предназначен продукт.', 'error'); return; }
  if (category === 'ai' && aiModel.length > 80) { showToast('Название модели должно быть не длиннее 80 символов.', 'error'); return; }
  if (category === 'ai' && !['FREE', 'PRO', 'MAX'].includes(aiTariff)) { showToast('Выберите тариф FREE, PRO или MAX.', 'error'); return; }
  if (category === 'ai' && aiTariff !== 'FREE' && price <= 0) { showToast('Для PRO/MAX укажите цену больше 0 ₽.', 'error'); return; }
  if (!title || !Number.isFinite(price) || price < 0 || price > 1_000_000_000 || !hasAtMostTwoDecimals(price)) {
    showToast('Заполните название и цену корректно (точность — до сотых)', 'error');
    return;
  }
  if (priceTon !== null && (!Number.isFinite(priceTon) || priceTon < 0 || priceTon > 1_000_000_000 || !hasAtMostTwoDecimals(priceTon))) {
    showToast('Цена в GRAM должна быть указана до сотых', 'error');
    return;
  }
  if (category === 'crypto' && networks.length === 0) {
    showToast('Для крипто-объявления выберите хотя бы одну сеть', 'error');
    return;
  }
  if (category === 'crypto' && !(Number(priceTon) > 0)) {
    showToast('Для крипто-объявления укажите цену в GRAM больше нуля', 'error');
    return;
  }

  const payload = {
    ...existing, title, serviceBrand, price, priceTon: isNaN(priceTon) ? null : priceTon, category,
    ...(category === 'ai' ? { aiTariff, aiModel } : {}),
    ...(isPremium ? { premiumPrices, premiumPricesGram } : {}),
    networks, active, description, image, images
  };
  if (existing.special === 'usdt') {
    if (category !== 'crypto') { showToast('Объявление обмена USDT должно оставаться в категории «Крипто».', 'error'); return; }
    const exchangeEnabled = !!document.getElementById('exchangeEnabled')?.checked, exchangeMinUsd = Number(document.getElementById('exchangeMinUsd')?.value), exchangeBaseTon = Number(document.getElementById('exchangeBaseTon')?.value), exchangeRateTon = Number(document.getElementById('exchangeRateTon')?.value);
    const minimumGram = Math.round((exchangeBaseTon + exchangeRateTon * exchangeMinUsd) * 100) / 100;
    if (!Number.isSafeInteger(exchangeMinUsd) || exchangeMinUsd < 1 || exchangeMinUsd > 1_000_000 || !Number.isFinite(exchangeBaseTon) || exchangeBaseTon < 0 || exchangeBaseTon > 1_000_000 || Math.round(exchangeBaseTon * 100) !== exchangeBaseTon * 100 || !Number.isFinite(exchangeRateTon) || exchangeRateTon < 0.000001 || exchangeRateTon > 1000 || Math.round(exchangeRateTon * 1_000_000) !== exchangeRateTon * 1_000_000 || !Number.isFinite(minimumGram) || minimumGram <= 0) { showToast('Проверьте минимум USDT, базовую оплату GRAM и курс обмена.', 'error'); return; }
    Object.assign(payload, { exchangeEnabled, exchangeMinUsd, exchangeBaseTon, exchangeRateTon });
  }
  try {
    const endpoint = editingId ? `/api/products/${editingId}` : '/api/products';
    const method = editingId ? 'PUT' : 'POST';
    const aiFile = category === 'ai' ? await readAiUploadFromInput('productAiFile') : null;
    await apiRequest(endpoint, { method, body: JSON.stringify({ product: payload, ...(aiFile ? { aiFile } : {}) }) });
    await refreshProducts();
    showToast(editingId ? 'Объявление обновлено' : 'Объявление создано', 'success');
  } catch (error) { showToast(error.message, 'error'); return; }

  
  closeForm();
  updateStats();
  renderAdminTable();
  renderProducts();
}

function editProduct(id) {
  const product = products.find(p => p.id === id);
  if (product) openForm(product);
}

async function quickPrice(id) {
  const product = products.find(p => p.id === id);
  if (!product) return;
  const newPrice = prompt(`Новая цена для "${product.title}" (текущая: ${product.price} ₽; до сотых):`, product.price);
  if (newPrice === null) return;
  const price = Number(newPrice);
  if (!Number.isFinite(price) || price < 0 || price > 1_000_000_000 || !hasAtMostTwoDecimals(price)) {
    showToast('Укажите цену с точностью до сотых', 'error');
    return;
  }
  product.price = price;
  try { await apiRequest(`/api/products/${id}`, { method: 'PUT', body: JSON.stringify({ product }) }); await refreshProducts(); }
  catch (error) { showToast(error.message, 'error'); return; }
  updateStats();
  renderAdminTable();
  renderProducts();
  showToast('Цена обновлена', 'success');
}

async function toggleActive(id) {
  const product = products.find(p => p.id === id);
  if (!product) return;
  product.active = !product.active;
  try { await apiRequest(`/api/products/${id}`, { method: 'PUT', body: JSON.stringify({ product }) }); await refreshProducts(); }
  catch (error) { product.active = !product.active; showToast(error.message, 'error'); return; }
  updateStats();
  renderAdminTable();
  renderProducts();
  showToast(product.active ? 'Товар показан' : 'Товар скрыт', 'success');
}

async function deleteProduct(id) {
  if (!confirm('Удалить это объявление безвозвратно?')) return;
  try { await apiRequest(`/api/products/${id}`, { method: 'DELETE' }); await refreshProducts(); }
  catch (error) { showToast(error.message, 'error'); return; }
  updateStats();
  renderAdminTable();
  renderProducts();
  showToast('Объявление удалено', 'success');
}

// Export / Import
function exportJSON() {
  const data = JSON.stringify(products, null, 2);
  const blob = new Blob([data], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `berserk-market-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('Экспорт выполнен', 'success');
}

function importJSON(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    try {
      const data = JSON.parse(ev.target.result);
      if (!Array.isArray(data)) throw new Error('Неверный формат');
      apiRequest('/api/products/import', { method: 'PUT', body: JSON.stringify({ products: data }) }).then(async () => { await refreshProducts(); showToast(`Импортировано ${data.length} товаров`, 'success'); }).catch(error => showToast(error.message, 'error'));
    } catch {
      showToast('Ошибка при импорте файла', 'error');
    }
  };
  reader.readAsText(file);
  e.target.value = '';
}

// ===================== MODAL =====================
let pendingDepositInstructionContinue = null;
let depositInstructionActionInProgress = false;

async function showDepositInstructionsBeforeDeposit(onContinue) {
  if (typeof onContinue !== 'function') throw new Error('Не задано действие после инструкции');
  if (!currentUser) {
    showToast('Войдите в аккаунт перед пополнением баланса', 'error');
    return false;
  }
  try {
    const preference = await apiRequest('/api/auth/deposit-instructions');
    if (preference.dismissed) {
      await onContinue();
      return true;
    }
  } catch (error) {
    showToast(error.message || 'Не удалось загрузить инструкцию', 'error');
    return false;
  }
  pendingDepositInstructionContinue = onContinue;
  document.getElementById('depositInstructionsModal')?.classList.add('open');
  return false;
}

async function continueAfterDepositInstructions(neverShowAgain) {
  if (depositInstructionActionInProgress) return;
  const modal = document.getElementById('depositInstructionsModal');
  const callback = pendingDepositInstructionContinue;
  if (!callback) { modal?.classList.remove('open'); return; }
  depositInstructionActionInProgress = true;
  const buttons = ['depositInstructionsContinue', 'depositInstructionsNever']
    .map(id => document.getElementById(id)).filter(Boolean);
  buttons.forEach(button => { button.disabled = true; });
  try {
    if (neverShowAgain) await apiRequest('/api/auth/deposit-instructions/dismiss', { method: 'POST', body: '{}' });
    pendingDepositInstructionContinue = null;
    modal?.classList.remove('open');
    await callback();
  } catch (error) {
    showToast(error.message || 'Не удалось продолжить пополнение', 'error');
  } finally {
    depositInstructionActionInProgress = false;
    buttons.forEach(button => { button.disabled = false; });
  }
}

function setupModal() {
  document.getElementById('depositInstructionsContinue')?.addEventListener('click', () => continueAfterDepositInstructions(false));
  document.getElementById('depositInstructionsNever')?.addEventListener('click', () => continueAfterDepositInstructions(true));
  document.getElementById('modalClose').addEventListener('click', closeModal);
  document.getElementById('productModal').addEventListener('click', (e) => {
    if (e.target.id === 'productModal') closeModal();
  });
}


function paymentBoxHtml(tonAmountLabel) {
  const addr = getTonAddress();
  return `
    <div class="payment-box" style="margin-top:18px;padding:14px;border:1px solid var(--border);border-radius:10px;background:rgba(0,0,0,0.25);">
      <div style="font-size:0.85rem;color:var(--text-muted);margin-bottom:6px;">Оплата в сети GRAM</div>
      <div style="font-weight:700;margin-bottom:8px;color:var(--accent);">${tonAmountLabel}</div>
      <div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:4px;">Адрес кошелька:</div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <code id="payTonAddr" style="flex:1;min-width:0;word-break:break-all;font-size:0.78rem;background:rgba(255,255,255,0.06);padding:8px 10px;border-radius:6px;">${escapeHtml(addr)}</code>
        <button type="button" class="btn btn-outline" id="copyTonAddrBtn" style="white-space:nowrap;">Копировать</button>
      </div>
    </div>`;
}

function bindCopyTonAddr() {
  const btn = document.getElementById('copyTonAddrBtn');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    const addr = getTonAddress();
    try {
      await navigator.clipboard.writeText(addr);
      showToast('Адрес скопирован', 'success');
    } catch {
      showToast(addr, 'success');
    }
  });
}

// Default prices are kept only as migration/fallback values for older listings.
const STAR_PRICE = 1.5;
const PREMIUM_PRICES = Object.freeze({ 3: 1290, 6: 1790, 12: 2990, 24: 5500 });
function getTelegramPremiumPrices(product) {
  const values = product?.premiumPrices && typeof product.premiumPrices === 'object' ? product.premiumPrices : {};
  return Object.fromEntries([3, 6, 12, 24].map(months => {
    const value = Number(values[months]);
    return [months, Number.isFinite(value) && value > 0 ? value : PREMIUM_PRICES[months]];
  }));
}
function getTelegramPremiumGramPrices(product) {
  const values = product?.premiumPricesGram && typeof product.premiumPricesGram === 'object' ? product.premiumPricesGram : {};
  return Object.fromEntries([3, 6, 12, 24].map(months => {
    const value = Number(values[months]);
    return [months, Number.isFinite(value) && value > 0 ? value : null];
  }));
}
function getSpecialListingPriceMarkup(product) {
  if (product.special === 'stars') {
    const rub = Number(product.price) > 0 ? Number(product.price) : STAR_PRICE;
    const gram = Number(product.priceTon) > 0 ? Number(product.priceTon) : 0;
    return 'от ' + formatPrice(50 * rub) + ' <span>₽</span> за 50 Stars' + (gram ? ' · ' + formatListingGram(50 * gram) + ' <span>GRAM</span>' : '');
  }
  const rubPrices = Object.values(getTelegramPremiumPrices(product));
  const gramPrices = Object.values(getTelegramPremiumGramPrices(product)).filter(value => value > 0);
  return 'от ' + formatPrice(Math.min(...rubPrices)) + ' <span>₽</span>' + (gramPrices.length ? ' · от ' + formatListingGram(Math.min(...gramPrices)) + ' <span>GRAM</span>' : '');
}
function getSpecialListingPriceText(product) {
  if (product.special === 'stars') {
    const rub = Number(product.price) > 0 ? Number(product.price) : STAR_PRICE;
    const gram = Number(product.priceTon) > 0 ? Number(product.priceTon) : 0;
    return formatPrice(rub) + ' ₽ / Star' + (gram ? ' · ' + formatListingGram(gram) + ' GRAM / Star' : '');
  }
  const rubPrices = Object.values(getTelegramPremiumPrices(product));
  const gramPrices = Object.values(getTelegramPremiumGramPrices(product)).filter(value => value > 0);
  return 'от ' + formatPrice(Math.min(...rubPrices)) + ' ₽' + (gramPrices.length ? ' · от ' + formatListingGram(Math.min(...gramPrices)) + ' GRAM' : '');
}
function updateSellerPremiumBasePrice() {
  const values = [3, 6, 12, 24].map(months => Number(document.getElementById('sellerPremiumRub' + months)?.value));
  const valid = values.filter(value => Number.isFinite(value) && value > 0);
  const base = document.getElementById('sellerProductPrice');
  if (base && valid.length) base.value = String(Math.min(...valid));
}
function syncSellerTelegramFields(product = null) {
  const current = product || (editingSellerProductId ? sellerProducts.find(item => Number(item.id) === editingSellerProductId) : null);
  const special = current?.special || '';
  const stars = special === 'stars';
  const premium = special === 'premium';
  const box = document.getElementById('sellerTelegramSpecialFields');
  const premiumBox = document.getElementById('sellerPremiumPricesFields');
  const category = document.getElementById('sellerProductCategory');
  const priceLabel = document.getElementById('sellerProductPriceLabel');
  const gramLabel = document.getElementById('sellerProductPriceTonLabel');
  const gramGroup = document.getElementById('sellerProductPriceTonGroup');
  const price = document.getElementById('sellerProductPrice');
  if (box) box.hidden = !special;
  if (premiumBox) premiumBox.hidden = !premium;
  if (category) category.disabled = Boolean(special);
  if (priceLabel) priceLabel.textContent = stars ? 'Цена за 1 Star (₽) *' : premium ? 'Цена от (₽) *' : 'Цена (₽) *';
  if (gramLabel) gramLabel.textContent = stars ? 'Цена за 1 Star (GRAM)' : 'Цена для эскроу (TON)';
  if (gramGroup) gramGroup.hidden = premium;
  if (price) price.readOnly = premium;
  for (const months of [3, 6, 12, 24]) {
    const rubInput = document.getElementById('sellerPremiumRub' + months);
    const gramInput = document.getElementById('sellerPremiumGram' + months);
    if (rubInput) { rubInput.disabled = !premium; rubInput.required = premium; }
    if (gramInput) gramInput.disabled = !premium;
  }
  if (premium) updateSellerPremiumBasePrice();
}

// Username: 5–32 символа, начинается с буквы, a-z / 0-9 / _
function isValidTelegramUsername(u) {
  return /^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(u);
}


// ===================== WALLET ADDRESS VALIDATION =====================
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58DecodedLength(value) {
  let number = 0n;
  for (const char of value) {
    const digit = BASE58_ALPHABET.indexOf(char);
    if (digit < 0) return 0;
    number = number * 58n + BigInt(digit);
  }
  let byteLength = 0;
  while (number > 0n) {
    byteLength++;
    number >>= 8n;
  }
  for (const char of value) {
    if (char !== '1') break;
    byteLength++;
  }
  return byteLength;
}

/** Format-level rules for destination token networks (not an on-chain ownership/existence check). */
function isValidAddressForNetwork(address, network) {
  const a = (address || '').trim();
  if (!a) return false;
  switch (network) {
    case 'ETH':
    case 'BNB':
    case 'BASE':
      // EVM: 0x + 40 hex
      return /^0x[a-fA-F0-9]{40}$/.test(a);
    case 'SOL':
      // Solana public key: base58 encoding of exactly 32 bytes
      return a.length >= 32 && a.length <= 44 && BASE58.test(a) && base58DecodedLength(a) === 32;
    case 'TRX':
      // Tron: T + 33 base58 = 34 chars
      return a.length === 34 && a.startsWith('T') && BASE58.test(a.slice(1));
    case 'TON':
      // Friendly: EQ… / UQ… ~48 chars base64url, or raw 0:<64 hex>
      if (/^[UE]Q[A-Za-z0-9_-]{46}$/.test(a)) return true;
      if (/^0:[a-fA-F0-9]{64}$/.test(a)) return true;
      return false;
    default:
      return false;
  }
}

function networkAddressHint(network) {
  const hints = {
    ETH: '0x… (42 символа, Ethereum)',
    BNB: '0x… (42 символа, BNB Smart Chain)',
    BASE: '0x… (42 символа, Base)',
    SOL: 'Solana base58, 32–44 символа',
    TRX: 'T… ровно 34 символа (TRON)',
    TON: 'UQ… / EQ… (GRAM) или 0:…'
  };
  return hints[network] || '';
}

function sanitizeUsernameInput(el) {
  const clean = () => {
    let v = el.value;
    // убрать @ если вставили
    v = v.replace(/^@+/, '');
    // только латиница, цифры, _
    v = v.replace(/[^a-zA-Z0-9_]/g, '');
    // не начинать с цифры или _
    if (v && !/^[a-zA-Z]/.test(v)) {
      v = v.replace(/^[^a-zA-Z]+/, '');
    }
    if (v.length > 32) v = v.slice(0, 32);
    if (el.value !== v) el.value = v;
  };

  el.addEventListener('input', clean);
  el.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData).getData('text') || '';
    const start = el.selectionStart || 0;
    const end = el.selectionEnd || 0;
    const before = el.value.slice(0, start);
    const after = el.value.slice(end);
    el.value = before + text + after;
    clean();
  });
  // блок ввода запрещённых клавиш
  el.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const allowed = ['Backspace', 'Delete', 'Tab', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (allowed.includes(e.key)) return;
    if (e.key.length === 1 && !/[a-zA-Z0-9_]/.test(e.key)) {
      e.preventDefault();
    }
  });
}

function sanitizeStarsQty(el) {
  const clean = () => {
    // только цифры, без минуса, точек, букв
    let v = el.value.replace(/\D/g, '');
    // убрать ведущие нули (кроме пустого)
    if (v.length > 1) v = v.replace(/^0+/, '') || '0';
    if (v.length > 5) v = v.slice(0, 5); // max 10000
    if (el.value !== v) el.value = v;
  };

  el.addEventListener('input', clean);
  el.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData).getData('text') || '';
    el.value = text.replace(/\D/g, '').slice(0, 5);
    clean();
    el.dispatchEvent(new Event('input'));
  });
  el.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const allowed = ['Backspace', 'Delete', 'Tab', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (allowed.includes(e.key)) return;
    // запрет e, E, +, -, ., и любых не-цифр
    if (e.key.length === 1 && !/[0-9]/.test(e.key)) {
      e.preventDefault();
    }
  });
  el.addEventListener('blur', () => {
    let n = parseInt(el.value, 10);
    if (isNaN(n) || n < 50) n = 50;
    if (n > 10000) n = 10000;
    el.value = String(n);
    el.dispatchEvent(new Event('input'));
  });
}

function openFixedCryptoProductModal(product, body) {
  const networks = getProductNetworks(product);
  const amountTon = Number(product.priceTon);
  body.innerHTML = `
    <h2 class="product-modal-title" style="margin:0 0 6px;font-family:'Orbitron',sans-serif;text-align:center;">${getProductTitleMarkup(product, product.title, 'modal')}</h2>
    <p style="color:var(--text-muted);text-align:center;margin:0 0 16px;font-size:0.9rem;">Оплата в GRAM · получение токена в выбранной сети</p>
    <div class="form-group" style="margin-bottom:14px;">
      <label>Сеть получения</label>
      <div id="cryptoProductNetworks" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:7px;">
        ${networks.map(network => `<button type="button" class="btn btn-outline crypto-product-net" data-net="${network}" style="padding:8px 12px;">${network}</button>`).join('')}
      </div>
      ${networks.length ? '' : '<p style="color:#e63946;font-size:0.85rem;">Для этого объявления не настроены сети. Свяжитесь с продавцом.</p>'}
    </div>
    <div class="form-group">
      <label>Адрес получателя</label>
      <input type="text" id="cryptoProductWallet" placeholder="Сначала выберите сеть" spellcheck="false" autocomplete="off" style="width:100%;padding:10px 14px;background:rgba(255,255,255,0.06);border:1px solid var(--border);border-radius:8px;color:#fff;font-family:monospace;font-size:0.85rem;">
      <div id="cryptoProductWalletHint" style="margin-top:6px;color:var(--text-muted);font-size:0.82rem;"></div>
    </div>
    <div style="margin:14px 0;padding:12px;border:1px solid var(--border);border-radius:10px;background:rgba(255,255,255,0.04);">
      <div style="color:var(--text-muted);font-size:0.8rem;">К оплате</div>
      <div style="font-size:1.45rem;font-weight:700;">${formatTon(amountTon)} GRAM</div>
    </div>
    <button class="btn btn-primary" style="width:100%;" id="cryptoProductBuyBtn" disabled>Выберите сеть и укажите адрес</button>
  `;
  document.getElementById('productModal').classList.add('open');

  const walletEl = document.getElementById('cryptoProductWallet');
  const hintEl = document.getElementById('cryptoProductWalletHint');
  const buyBtn = document.getElementById('cryptoProductBuyBtn');
  let selectedNetwork = null;

  const refreshValidation = () => {
    const value = (walletEl.value || '').trim();
    if (!selectedNetwork) {
      hintEl.textContent = 'Сначала выберите сеть получения';
      hintEl.style.color = 'var(--text-muted)';
      walletEl.style.borderColor = '';
      buyBtn.disabled = true;
      return false;
    }
    if (!value) {
      hintEl.textContent = networkAddressHint(selectedNetwork);
      hintEl.style.color = 'var(--text-muted)';
      walletEl.style.borderColor = '';
      buyBtn.disabled = true;
      return false;
    }
    const valid = isValidAddressForNetwork(value, selectedNetwork);
    hintEl.textContent = valid
      ? `Формат адреса подходит для ${selectedNetwork}`
      : `Адрес не соответствует формату сети ${selectedNetwork}`;
    hintEl.style.color = valid ? '#2ecc71' : '#e63946';
    walletEl.style.borderColor = valid ? 'rgba(46,204,113,0.7)' : 'rgba(230,57,70,0.8)';
    buyBtn.disabled = !valid;
    buyBtn.textContent = valid ? `Продолжить · ${formatTon(amountTon)} GRAM` : 'Проверьте адрес';
    return valid;
  };

  document.querySelectorAll('.crypto-product-net').forEach(button => {
    button.addEventListener('click', () => {
      document.querySelectorAll('.crypto-product-net').forEach(item => {
        item.classList.remove('btn-primary');
        item.classList.add('btn-outline');
      });
      button.classList.remove('btn-outline');
      button.classList.add('btn-primary');
      selectedNetwork = button.dataset.net;
      walletEl.placeholder = `Адрес ${selectedNetwork}`;
      refreshValidation();
    });
  });
  walletEl.addEventListener('input', refreshValidation);
  walletEl.addEventListener('paste', () => setTimeout(refreshValidation, 0));
  walletEl.addEventListener('blur', refreshValidation);

  buyBtn.addEventListener('click', async () => {
    if (!selectedNetwork || !refreshValidation()) {
      showToast('Проверьте выбранную сеть и адрес', 'error');
      return;
    }
    const wallet = walletEl.value.trim();
    const buyerContact = requestBuyerContact(); if (!buyerContact) return;
    try {
      const order = await createCryptoProductOrder({ product, network: selectedNetwork, wallet, buyerContact });
      renderTonOrderPayment(order, `${product.title} · ${selectedNetwork}`, `Токен будет отправлен на ${wallet}`);
    } catch (error) { showToast(error.message, 'error'); }
  });
}

function renderTonOrderPayment(order, orderTitle, receiveDescription) {
  const body = document.getElementById('modalBody');
  body.innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;">
      <h2 style="margin:0;font-family:'Orbitron',sans-serif;font-size:1.12rem;flex:1;">Оплата заказа <span style="color:var(--text-muted);font-size:0.85rem;">#${escapeHtml(order.id.replace(/^ORD-/, ''))}</span></h2>
    </div>
    <div style="background:rgba(255,255,255,0.04);border:1px solid var(--border);border-radius:14px;padding:14px;margin-bottom:14px;">
      <div style="font-weight:700;margin-bottom:6px;">${escapeHtml(orderTitle)}</div>
      <div style="font-size:1.4rem;font-weight:700;color:var(--accent);">${formatTon(order.tonAmount)} GRAM</div>
      <div style="margin-top:6px;color:var(--text-muted);font-size:0.82rem;word-break:break-word;">${escapeHtml(receiveDescription)}</div>
    </div>
    <div style="margin-bottom:12px;">
      <div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:6px;">Адрес оплаты (сеть GRAM)</div>
      <div style="display:flex;gap:8px;align-items:center;">
        <code id="payTonAddr" style="flex:1;min-width:0;word-break:break-all;font-size:0.8rem;background:rgba(255,255,255,0.06);padding:10px 12px;border-radius:10px;border:1px solid var(--border);">${escapeHtml(getTonAddress())}</code>
        <button type="button" class="btn btn-outline" id="copyTonAddrBtn" style="white-space:nowrap;padding:10px 12px;">Копировать</button>
      </div>
    </div>
    <div style="margin-bottom:12px;">
      <div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:6px;">Обязательный комментарий к переводу (MEMO)</div>
      <div style="display:flex;gap:8px;align-items:center;">
        <code id="payMemoCode" style="flex:1;word-break:break-all;font-size:1rem;font-weight:700;background:rgba(255,255,255,0.06);padding:10px 12px;border-radius:10px;border:1px solid var(--border);">${escapeHtml(order.memo)}</code>
        <button type="button" class="btn btn-outline" id="copyMemoBtn" style="white-space:nowrap;padding:10px 12px;">Копировать</button>
      </div>
    </div>
    <div id="payStatusBlock" style="text-align:center;padding:18px 12px;margin-bottom:12px;">
      <div class="pay-spinner" id="paySpinner" aria-hidden="true"></div>
      <div id="payStatus" style="margin-top:12px;color:var(--text-muted);font-size:0.95rem;">Ожидаем поступление GRAM</div>
      <div id="payStatusSub" style="margin-top:4px;font-size:0.8rem;color:var(--text-muted);">Проверяем транзакцию в блокчейне по точной сумме и уникальному MEMO.</div>
    </div>
    <button type="button" class="btn btn-outline" style="width:100%;" id="cancelPayBtn">Отменить заказ</button>
  `;
  bindCopyTonAddr();

  document.getElementById('copyMemoBtn')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(order.memo);
      showToast('MEMO скопирован', 'success');
    } catch {
      showToast(order.memo, 'success');
    }
  });

  let paymentConfirmed = false;
  document.getElementById('cancelPayBtn')?.addEventListener('click', () => {
    if (paymentConfirmed) {
      closeModal();
      return;
    }
    stopPaymentPoll();
    updateOrder(order.id, { status: 'cancelled' });
    closeModal();
  });

  const statusEl = document.getElementById('payStatus');
  const statusSub = document.getElementById('payStatusSub');
  const spinnerEl = document.getElementById('paySpinner');
  startPaymentPoll(order.id, hit => {
    paymentConfirmed = true;
    if (spinnerEl) {
      spinnerEl.classList.remove('pay-spinner');
      spinnerEl.classList.add('pay-check');
      spinnerEl.textContent = '✓';
    }
    if (statusEl) statusEl.innerHTML = '<span style="color:#2ecc71;font-weight:600;">Платёж подтверждён в GRAM</span>';
    if (statusSub) statusSub.textContent = `Получено ${formatTon(hit.valueTon)} GRAM. Следующий шаг — отправка токена продавцом вручную.`;
    const cancelBtn = document.getElementById('cancelPayBtn');
    if (cancelBtn) {
      cancelBtn.textContent = 'Закрыть';
    }
    showToast('GRAM-платёж найден в блокчейне', 'success');
  }, (tries, error) => {
    if (statusSub) statusSub.textContent = error
      ? `Проверка #${tries}: ${error}`
      : `Проверка #${tries} · обновление примерно раз в 7 секунд`;
  });
}

function openProductModal(id) {
  const p = products.find(x => x.id === id);
  if (!p) return;
  const body = document.getElementById('modalBody');
  loadProductReviews(id);

  // Community listings are inquiry-only; site-owner payment settings never apply to them.
  if (p.category === 'ai') { renderAiProductModal(p, body); return; }
  if (p.isCommunitySeller) {
    body.innerHTML = `
      <div class="product-modal-service-visual">${renderProductGallery(p)}</div>
      <div class="product-category">${escapeHtml(getCategoryName(p.category))}</div>
      <h2 class="product-modal-title" style="margin:8px 0 10px;font-family:'Orbitron',sans-serif;">${getProductTitleMarkup(p, p.title, 'modal')}</h2>
      <div class="product-seller" style="margin-bottom:10px;">Продавец: ${escapeHtml(p.sellerLabel)}</div>
      <div class="product-price" style="margin-bottom:14px;">${p.price > 0 ? formatPrice(p.price) + ' <span>₽</span>' : 'Цена по запросу'}${Number(p.priceTon) > 0 ? ' · ' + formatListingGram(p.priceTon) + ' <span>TON</span>' : ''}</div>
      <p style="color:var(--text-muted);line-height:1.6;margin-bottom:14px;">${escapeHtml(p.description || 'Нет описания')}</p>
      <p style="color:var(--text-muted);font-size:.84rem;margin-bottom:14px;">Это объявление стороннего продавца. Оплату, наличие и доставку необходимо согласовать непосредственно с продавцом. Не переводите средства на общий кошелёк сайта по этому объявлению.</p>
      <button class="btn btn-primary" style="width:100%;" id="communitySellerContactBtn">Отправить заявку продавцу</button>
    `;
    document.getElementById('productModal').classList.add('open');
    bindProductGallery(body, p);
    document.getElementById('communitySellerContactBtn').addEventListener('click', async () => {
      const buyerContact = requestBuyerContact(); if (!buyerContact) return;
      try {
        const order = await createServiceOrder({ product: p, buyerContact, details: 'Покупатель отправил заявку. Свяжитесь для уточнения наличия, оплаты и доставки.' });
        showToast('Заявка ' + order.id + ' отправлена продавцу', 'success');
        closeModal();
      } catch (error) { showToast(error.message || 'Не удалось отправить заявку.', 'error'); }
    });
    return;
  }

  if (p.special === 'stars') {
    const starRub = Number(p.price) > 0 ? Number(p.price) : STAR_PRICE;
    const starGram = Number(p.priceTon) > 0 ? Number(p.priceTon) : null;
    body.innerHTML = `
      <div class="product-modal-service-visual">${renderProductGallery(p, getProductTitleBrandMarkup(p, 'modal') || getCategoryEmoji(p.category))}</div>
      <div class="product-category">Telegram</div>
      <h2 class="product-modal-title" style="margin:8px 0 12px;font-family:'Orbitron',sans-serif;">${getProductTitleMarkup(p, 'Telegram Stars', 'modal')}</h2>
      <p style="color:var(--text-muted);line-height:1.5;margin-bottom:18px;">От 50 до 10 000 Stars. Только цифры и латинский username.</p>
      <div class="form-group">
        <label>Количество Stars (50–10000)</label>
        <input type="text" inputmode="numeric" id="starsQty" value="100" maxlength="5" style="width:100%;padding:10px 14px;background:rgba(255,255,255,0.06);border:1px solid var(--border);border-radius:8px;color:#fff;">
      </div>
      <div class="form-group">
        <label>Username получателя (без @)</label>
        <input type="text" id="starsUser" placeholder="username" maxlength="32" autocomplete="off" style="width:100%;padding:10px 14px;background:rgba(255,255,255,0.06);border:1px solid var(--border);border-radius:8px;color:#fff;">
      </div>
      <div class="product-price" style="margin:12px 0 18px;" id="starsTotal">Итого: ${formatPrice(100 * starRub)} ₽${starGram ? ' · ' + formatListingGram(100 * starGram) + ' GRAM' : ''}</div>
      <button class="btn btn-primary" style="width:100%;" id="starsBuyBtn">Оформить</button>
    `;
    document.getElementById('productModal').classList.add('open');
    bindProductGallery(body, p);
    const qtyInput = document.getElementById('starsQty');
    const userInput = document.getElementById('starsUser');
    const totalEl = document.getElementById('starsTotal');
    sanitizeStarsQty(qtyInput);
    sanitizeUsernameInput(userInput);
    const updateTotal = () => {
      let q = parseInt(qtyInput.value, 10) || 0;
      if (q < 50) q = 50;
      if (q > 10000) q = 10000;
      const rubTotal = Math.round(q * starRub * 100) / 100;
      const gramTotal = starGram ? Math.round(q * starGram * 100) / 100 : null;
      totalEl.textContent = `Итого: ${formatPrice(rubTotal)} ₽${gramTotal ? ' · ' + formatListingGram(gramTotal) + ' GRAM' : ''}`;
    };
    qtyInput.addEventListener('input', updateTotal);
    updateTotal();
    document.getElementById('starsBuyBtn').addEventListener('click', async () => {
      let q = parseInt(qtyInput.value, 10);
      if (isNaN(q) || q < 50 || q > 10000) {
        showToast('Количество Stars: от 50 до 10 000', 'error');
        return;
      }
      const user = (userInput.value || '').trim();
      if (!isValidTelegramUsername(user)) {
        showToast('Username: 5–32 символа, латиница, начинается с буквы', 'error');
        return;
      }
      const buyerContact = requestBuyerContact(); if (!buyerContact) return;
      try {
        const order = await createServiceOrder({ product: p, username: user, quantity: q, buyerContact });
        showToast(`Заявка ${order.id}: ${q} Stars → @${user} отправлена продавцу`, 'success');
        closeModal();
      } catch (error) { showToast(error.message, 'error'); }
    });
    return;
  }

  if (p.special === 'premium') {
    const premiumPrices = getTelegramPremiumPrices(p);
    const premiumGramPrices = getTelegramPremiumGramPrices(p);
    body.innerHTML = `
      <div class="product-modal-service-visual">${renderProductGallery(p, getProductTitleBrandMarkup(p, 'modal') || getCategoryEmoji(p.category))}</div>
      <div class="product-category">Telegram</div>
      <h2 class="product-modal-title" style="margin:8px 0 12px;font-family:'Orbitron',sans-serif;">${getProductTitleMarkup(p, 'Telegram Premium', 'modal')}</h2>
      <p style="color:var(--text-muted);line-height:1.5;margin-bottom:18px;">Выберите срок подписки</p>
      <div class="premium-options" style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:18px;">
        ${[3,6,12,24].map(m => `
          <button class="btn btn-outline premium-opt" data-months="${m}" style="padding:14px;">
            <div style="font-weight:700;font-size:1.1rem;">${m} мес.</div>
            <div style="color:var(--accent);margin-top:4px;">${formatPrice(premiumPrices[m])} ₽${premiumGramPrices[m] ? ' · ' + formatListingGram(premiumGramPrices[m]) + ' GRAM' : ''}</div>
          </button>
        `).join('')}
      </div>
      <div class="form-group">
        <label>Username получателя (без @)</label>
        <input type="text" id="premiumUser" placeholder="username" maxlength="32" autocomplete="off" style="width:100%;padding:10px 14px;background:rgba(255,255,255,0.06);border:1px solid var(--border);border-radius:8px;color:#fff;">
      </div>
      <button class="btn btn-primary" style="width:100%;margin-top:8px;" id="premiumBuyBtn" disabled>Выберите срок</button>
    `;
    document.getElementById('productModal').classList.add('open');
    bindProductGallery(body, p);
    sanitizeUsernameInput(document.getElementById('premiumUser'));
    let selectedMonths = null;
    document.querySelectorAll('.premium-opt').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.premium-opt').forEach(b => {
          b.style.borderColor = '';
          b.style.background = '';
        });
        btn.style.borderColor = 'var(--accent)';
        btn.style.background = 'rgba(230,57,70,0.15)';
        selectedMonths = parseInt(btn.dataset.months, 10);
        const buyBtn = document.getElementById('premiumBuyBtn');
        buyBtn.disabled = false;
        buyBtn.textContent = `Купить на ${selectedMonths} мес. — ${formatPrice(premiumPrices[selectedMonths])} ₽${premiumGramPrices[selectedMonths] ? ' · ' + formatListingGram(premiumGramPrices[selectedMonths]) + ' GRAM' : ''}`;
      });
    });
    document.getElementById('premiumBuyBtn').addEventListener('click', async () => {
      if (!selectedMonths) return;
      const user = (document.getElementById('premiumUser').value || '').trim();
      if (!isValidTelegramUsername(user)) {
        showToast('Username: 5–32 символа, латиница, начинается с буквы', 'error');
        return;
      }
      const buyerContact = requestBuyerContact(); if (!buyerContact) return;
      try {
        const order = await createServiceOrder({ product: p, username: user, months: selectedMonths, buyerContact });
        showToast(`Заявка ${order.id}: Premium ${selectedMonths} мес. → @${user} отправлена продавцу`, 'success');
        closeModal();
      } catch (error) { showToast(error.message, 'error'); }
    });
    return;
  }


  if (p.category === 'crypto' && p.special !== 'usdt') {
    openFixedCryptoProductModal(p, body);
    return;
  }

  if (p.special === 'usdt') {
    const exchange = getUsdtExchangeConfig(p);
    if (!exchange.enabled) {
      body.innerHTML = '<div class="product-modal-service-visual">' + renderProductGallery(p) + '</div><p class="empty-state">Обмен GRAM → USDT временно отключён владельцем сайта.</p>';
      document.getElementById('productModal').classList.add('open');
      bindProductGallery(body, p);
      return;
    }
    const minimumGram = usdtToTon(exchange.minUsd, exchange);
    const enabledNetworks = getProductNetworks(p);
    body.innerHTML = `
      <div class="product-modal-service-visual">${renderProductGallery(p)}</div>
      <h2 class="product-modal-title" style="margin:0 0 4px;font-family:'Orbitron',sans-serif;text-align:center;font-size:1.25rem;">${getProductTitleMarkup(p, 'Обмен GRAM → USDT', 'modal')}</h2>
      <p style="color:var(--text-muted);text-align:center;margin:0 0 14px;font-size:0.9rem;">Оплата только в GRAM · минимум $${exchange.minUsd} USDT · сети: ${enabledNetworks.join(', ')}</p>

      <div class="form-group" style="margin-bottom:12px;">
        <label>Пара (сеть получения USDT)</label>
        <div id="usdtNetworks" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:6px;">
          ${enabledNetworks.map(n => `
            <button type="button" class="btn btn-outline usdt-net" data-net="${n}" style="padding:8px 12px;min-width:56px;font-size:0.85rem;">GRAM → ${n}</button>
          `).join('')}
        </div>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
        <div style="background:rgba(255,255,255,0.05);border:1px solid var(--border);border-radius:12px;padding:12px;">
          <div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:6px;">Вы отправляете</div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <input type="text" inputmode="decimal" id="usdtSendTon" value="${minimumGram}" maxlength="10"
              style="width:100%;background:transparent;border:none;outline:none;color:#fff;font-size:1.35rem;font-weight:700;padding:0;">
            <div style="display:flex;align-items:center;gap:6px;background:rgba(0,136,204,0.2);border:1px solid rgba(0,136,204,0.45);border-radius:20px;padding:4px 10px;font-size:0.85rem;font-weight:600;white-space:nowrap;">
              ◆ GRAM
            </div>
          </div>
          <div id="usdtSendHint" style="font-size:0.75rem;color:var(--text-muted);margin-top:6px;">к оплате в сети GRAM · мин. ${formatTon(minimumGram)}</div>
        </div>
        <div style="background:rgba(255,255,255,0.05);border:1px solid var(--border);border-radius:12px;padding:12px;">
          <div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:6px;">Вы получаете</div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <input type="text" inputmode="numeric" id="usdtAmount" value="${exchange.minUsd}" maxlength="8"
              style="width:100%;background:transparent;border:none;outline:none;color:#fff;font-size:1.35rem;font-weight:700;padding:0;">
            <div id="usdtRecvBadge" style="display:flex;align-items:center;gap:6px;background:rgba(38,161,123,0.2);border:1px solid rgba(38,161,123,0.45);border-radius:20px;padding:4px 10px;font-size:0.8rem;font-weight:600;white-space:nowrap;">
              USDT
            </div>
          </div>
          <div id="usdtRecvHint" style="font-size:0.75rem;color:var(--text-muted);margin-top:6px;">выберите сеть пары</div>
        </div>
      </div>

      <div style="background:rgba(255,255,255,0.04);border-radius:10px;padding:10px 12px;margin-bottom:12px;font-size:0.85rem;color:var(--text-muted);display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <span>Курс по объёму: <span id="usdtRateLine">$${exchange.minUsd} → ${formatTon(minimumGram)} GRAM</span></span>
        <span id="usdtPairLine" style="color:var(--accent);font-weight:600;">Пара не выбрана</span>
      </div>

      <div class="form-group">
        <label>Адрес получателя USDT</label>
        <div style="position:relative;">
          <input type="text" id="usdtWallet" placeholder="Сначала выберите пару, затем вставьте адрес" spellcheck="false" autocomplete="off" style="width:100%;padding:10px 36px 10px 14px;background:rgba(255,255,255,0.06);border:1px solid var(--border);border-radius:8px;color:#fff;font-family:monospace;font-size:0.85rem;">
          <span id="usdtWalletMark" style="position:absolute;right:12px;top:50%;transform:translateY(-50%);font-size:1.1rem;display:none;"></span>
        </div>
        <div id="usdtWalletHint" style="margin-top:6px;font-size:0.85rem;color:var(--text-muted);"></div>
      </div>

      ${paymentBoxHtml('К оплате: <strong id="payBoxTonLabel">' + formatTon(minimumGram) + ' GRAM</strong>')}
      <button class="btn btn-primary" style="width:100%;margin-top:14px;" id="usdtBuyBtn" disabled>Выберите пару</button>
    `;
    document.getElementById('productModal').classList.add('open');
    bindProductGallery(body, p);
    let selectedNet = null;
    const amountEl = document.getElementById('usdtAmount');
    const buyBtn = document.getElementById('usdtBuyBtn');
    const walletEl = document.getElementById('usdtWallet');
    const markEl = document.getElementById('usdtWalletMark');
    const hintEl = document.getElementById('usdtWalletHint');
    const sendTonEl = document.getElementById('usdtSendTon');
    const rateLine = document.getElementById('usdtRateLine');
    const pairLine = document.getElementById('usdtPairLine');
    const recvBadge = document.getElementById('usdtRecvBadge');
    const recvHint = document.getElementById('usdtRecvHint');

    function refreshWalletValidation() {
      const val = (walletEl.value || '').trim();
      if (!selectedNet) {
        markEl.style.display = 'none';
        hintEl.style.color = 'var(--text-muted)';
        hintEl.textContent = 'Сначала выберите пару GRAM → сеть';
        walletEl.style.borderColor = '';
        return false;
      }
      if (!val) {
        markEl.style.display = 'none';
        hintEl.style.color = 'var(--text-muted)';
        hintEl.textContent = networkAddressHint(selectedNet);
        walletEl.style.borderColor = '';
        return false;
      }
      if (isValidAddressForNetwork(val, selectedNet)) {
        markEl.style.display = 'inline';
        markEl.textContent = '✓';
        markEl.style.color = '#2ecc71';
        hintEl.style.color = '#2ecc71';
        hintEl.textContent = 'Адрес подходит для сети ' + selectedNet;
        walletEl.style.borderColor = 'rgba(46,204,113,0.7)';
        return true;
      }
      markEl.style.display = 'inline';
      markEl.textContent = '✕';
      markEl.style.color = '#e63946';
      hintEl.style.color = '#e63946';
      hintEl.textContent = 'Не похоже на адрес сети ' + selectedNet;
      walletEl.style.borderColor = 'rgba(230,57,70,0.8)';
      return false;
    }

    let editingField = null; // 'usd' | 'ton' — чтобы не зацикливать пересчёт

    function getCurrentUsd() {
      let usd = parseInt(String(amountEl.value).replace(/\D/g, ''), 10);
      return isNaN(usd) ? 0 : usd;
    }

    function getCurrentTon() {
      const raw = String(sendTonEl.value || '').replace(',', '.').replace(/[^\d.]/g, '');
      const t = parseFloat(raw);
      return isNaN(t) ? 0 : t;
    }

    function syncFromUsd() {
      const usd = getCurrentUsd();
      const validUsd = Number.isSafeInteger(usd) && usd >= exchange.minUsd && usd <= 1_000_000;
      const ton = validUsd ? usdtToTon(usd, exchange) : minimumGram;
      if (editingField !== 'ton') sendTonEl.value = validUsd ? String(ton) : '';
      updatePayAndBtn(usd >= exchange.minUsd ? usd : 0, ton);
    }

    function syncFromTon() {
      let ton = getCurrentTon();
      if (ton > 0 && ton < minimumGram) ton = minimumGram;
      const usd = ton >= minimumGram ? tonToUsdt(ton, exchange) : exchange.minUsd;
      if (editingField !== 'usd') {
        amountEl.value = ton >= minimumGram ? String(usd) : '';
      }
      updatePayAndBtn(ton >= minimumGram ? usd : 0, ton >= minimumGram ? ton : usdtToTon(exchange.minUsd, exchange));
    }

    function updatePayAndBtn(usd, ton) {
      if (rateLine) rateLine.textContent = `$${exchange.minUsd} → ${formatTon(minimumGram)} GRAM · базовая оплата + курс`;
      const validAmount = Number.isSafeInteger(usd) && usd >= exchange.minUsd && usd <= 1_000_000;
      const payLabel = document.getElementById('payBoxTonLabel');
      const effectiveTon = validAmount ? usdtToTon(usd, exchange) : minimumGram;
      if (payLabel) payLabel.textContent = formatTon(effectiveTon);
      const box = document.getElementById('tonPayAmount');
      if (box) box.textContent = formatTon(effectiveTon);
      if (selectedNet) {
        buyBtn.disabled = !validAmount;
        buyBtn.textContent = validAmount ? `Обменять · ${formatTon(effectiveTon)} → USDT ${selectedNet}` : (usd > 1_000_000 ? 'Максимум $1 000 000' : `Минимум $${exchange.minUsd}`);
        if (pairLine) pairLine.textContent = `GRAM → USDT (${selectedNet})`;
        if (recvBadge) recvBadge.textContent = `USDT · ${selectedNet}`;
        if (recvHint) recvHint.textContent = selectedNet + ' · от $' + exchange.minUsd;
      } else {
        buyBtn.disabled = true;
        buyBtn.textContent = 'Выберите пару';
        if (pairLine) pairLine.textContent = 'Пара не выбрана';
        if (recvBadge) recvBadge.textContent = 'USDT';
        if (recvHint) recvHint.textContent = 'выберите сеть пары';
      }
    }

    function updateUsdtPrice() {
      // legacy name — keep for net buttons etc.
      if (editingField === 'ton') syncFromTon();
      else syncFromUsd();
    }

    walletEl.addEventListener('input', refreshWalletValidation);
    walletEl.addEventListener('paste', () => setTimeout(refreshWalletValidation, 0));
    walletEl.addEventListener('blur', refreshWalletValidation);

    amountEl.addEventListener('input', () => {
      editingField = 'usd';
      amountEl.value = amountEl.value.replace(/\D/g, '');
      syncFromUsd();
    });
    amountEl.addEventListener('blur', () => {
      editingField = null;
      let usd = getCurrentUsd();
      if (usd > 0 && usd < exchange.minUsd) {
        amountEl.value = String(exchange.minUsd);
        syncFromUsd();
      }
    });

    sendTonEl.addEventListener('input', () => {
      editingField = 'ton';
      // разрешаем цифры и одну точку/запятую
      let v = sendTonEl.value.replace(',', '.').replace(/[^\d.]/g, '');
      const parts = v.split('.');
      if (parts.length > 2) v = parts[0] + '.' + parts.slice(1).join('');
      if (parts[1] && parts[1].length > 2) v = parts[0] + '.' + parts[1].slice(0, 2);
      sendTonEl.value = v;
      syncFromTon();
    });
    sendTonEl.addEventListener('blur', () => {
      editingField = null;
      let ton = getCurrentTon();
      if (ton > 0 && ton < minimumGram) {
        sendTonEl.value = String(minimumGram);
        syncFromTon();
      } else if (ton >= minimumGram) {
        // нормализуем до 2 знаков
        const t = Math.round(ton * 100) / 100;
        sendTonEl.value = String(t);
        syncFromTon();
      }
    });

    document.querySelectorAll('.usdt-net').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.usdt-net').forEach(b => {
          b.classList.remove('btn-primary');
          b.classList.add('btn-outline');
        });
        btn.classList.remove('btn-outline');
        btn.classList.add('btn-primary');
        selectedNet = btn.dataset.net;
        updateUsdtPrice();
        refreshWalletValidation();
      });
    });

    bindCopyTonAddr();
    syncFromUsd();
    refreshWalletValidation();

    buyBtn.addEventListener('click', async () => {
      if (!currentUser) { navigateTo('account'); showToast('Войдите или зарегистрируйтесь, чтобы оформить заказ', 'error'); return; }
      if (!selectedNet) {
        showToast('Выберите пару (сеть USDT)', 'error');
        return;
      }
      let usd = getCurrentUsd();
      let ton = getCurrentTon();
      // если пользователь ввёл GRAM — берём USD из формулы, и наоборот
      if (ton >= minimumGram && (usd < exchange.minUsd || Math.abs(usdtToTon(usd, exchange) - ton) > 0.02)) {
        usd = tonToUsdt(ton, exchange);
        amountEl.value = String(usd);
      }
      if (!Number.isSafeInteger(usd) || usd < exchange.minUsd || usd > 1_000_000) {
        showToast(`Минимум от $${exchange.minUsd} (${formatTon(minimumGram)} GRAM)`, 'error');
        return;
      }
      ton = usdtToTon(usd, exchange);
      const wallet = (walletEl.value || '').trim();
      if (!wallet) {
        showToast('Укажите адрес получателя USDT', 'error');
        return;
      }
      if (!isValidAddressForNetwork(wallet, selectedNet)) {
        showToast('Не похоже на адрес сети ' + selectedNet, 'error');
        refreshWalletValidation();
        return;
      }
      const buyerContact = requestBuyerContact(); if (!buyerContact) return;
      let order;
      try { order = await createUsdtOrder({ usd, network: selectedNet, wallet, buyerContact }); }
      catch (error) { showToast(error.message, 'error'); return; }
      const payAddr = getTonAddress();
      const shortRecv = wallet.length > 14 ? wallet.slice(0, 6) + '…' + wallet.slice(-4) : wallet;
      body.innerHTML = `
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;">
          <button type="button" id="payBackBtn" class="btn btn-outline" style="padding:6px 10px;font-size:0.85rem;">← Обмен</button>
          <h2 style="margin:0;font-family:'Orbitron',sans-serif;font-size:1.15rem;flex:1;">Оплата <span style="color:var(--text-muted);font-weight:500;font-size:0.9rem;">#${escapeHtml(order.id.replace(/^ORD-/, ''))}</span></h2>
        </div>

        <div style="background:rgba(255,255,255,0.04);border:1px solid var(--border);border-radius:14px;padding:16px;margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:10px;">
            <div style="font-size:0.8rem;color:var(--text-muted);">Отправьте</div>
            <div style="font-size:0.75rem;color:var(--text-muted);">Курс зафиксирован</div>
          </div>
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;">
            <div style="width:36px;height:36px;border-radius:50%;background:rgba(0,136,204,0.25);display:flex;align-items:center;justify-content:center;font-weight:700;color:#0098ea;">◆</div>
            <div style="font-size:1.45rem;font-weight:700;letter-spacing:0.02em;">${formatTon(ton)} <span style="font-size:0.95rem;font-weight:600;color:var(--text-muted);">GRAM</span></div>
          </div>
          <div style="font-size:0.85rem;color:var(--text-muted);">
            Получите <strong style="color:#fff;">$${formatPrice(usd)} USDT</strong>
            <span style="color:var(--accent);">· ${escapeHtml(selectedNet)}</span>
            на <code style="font-size:0.8rem;">${escapeHtml(shortRecv)}</code>
          </div>
        </div>

        <div style="margin-bottom:12px;">
          <div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:6px;">Кошелёк для оплаты (сеть GRAM)</div>
          <div style="display:flex;gap:8px;align-items:center;">
            <code id="payTonAddr" style="flex:1;min-width:0;word-break:break-all;font-size:0.8rem;background:rgba(255,255,255,0.06);padding:10px 12px;border-radius:10px;border:1px solid var(--border);">${escapeHtml(payAddr)}</code>
            <button type="button" class="btn btn-outline" id="copyTonAddrBtn" style="white-space:nowrap;padding:10px 12px;" title="Копировать">⧉</button>
          </div>
        </div>

        <div style="margin-bottom:12px;">
          <div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:6px;">Комментарий к переводу <span style="color:#f0a020;">(обязательно)</span></div>
          <div style="display:flex;gap:8px;align-items:center;">
            <code id="payMemoCode" style="flex:1;font-size:1rem;font-weight:700;letter-spacing:0.06em;background:rgba(255,255,255,0.06);padding:10px 12px;border-radius:10px;border:1px solid var(--border);color:#fff;">${escapeHtml(order.memo)}</code>
            <button type="button" class="btn btn-outline" id="copyMemoBtn" style="white-space:nowrap;padding:10px 12px;" title="Копировать">⧉</button>
          </div>
        </div>

        <div style="background:rgba(240,160,32,0.12);border:1px solid rgba(240,160,32,0.35);border-radius:12px;padding:12px 14px;margin-bottom:14px;font-size:0.85rem;line-height:1.45;color:#f5d9a0;">
          <strong style="color:#f0a020;">⚠ Комментарий (MEMO) к переводу обязателен.</strong><br>
          Отправляйте GRAM строго с этим комментарием — без него платёж может не зачислиться автоматически.
        </div>

        <div id="payStatusBlock" style="text-align:center;padding:18px 12px;margin-bottom:12px;">
          <div class="pay-spinner" id="paySpinner" aria-hidden="true"></div>
          <div id="payStatus" style="margin-top:12px;color:var(--text-muted);font-size:0.95rem;">
            Ожидаем поступление GRAM
          </div>
          <div id="payStatusSub" style="margin-top:4px;font-size:0.8rem;color:var(--text-muted);opacity:0.85;">
            Как только платёж придёт с этим комментарием, статус обновится
          </div>
        </div>

        <button type="button" class="btn btn-outline" style="width:100%;margin-top:4px;" id="cancelPayBtn">Отменить заказ</button>
        <div style="text-align:center;margin-top:14px;font-size:0.85rem;">
          <a href="https://t.me/kesoidik" target="_blank" rel="noopener noreferrer" style="color:var(--text-muted);text-decoration:none;">
            Вопрос по заявке? <span style="color:var(--accent);text-decoration:underline;">Поддержка</span>
          </a>
        </div>
      `;
      bindCopyTonAddr();
      const copyMemoBtn = document.getElementById('copyMemoBtn');
      if (copyMemoBtn) {
        copyMemoBtn.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(order.memo);
            showToast('Комментарий скопирован', 'success');
          } catch {
            showToast(order.memo, 'success');
          }
        });
      }
      document.getElementById('payBackBtn')?.addEventListener('click', () => {
        stopPaymentPoll();
        updateOrder(order.id, { status: 'cancelled' });
        closeModal();
      });
      const statusEl = document.getElementById('payStatus');
      const statusSub = document.getElementById('payStatusSub');
      const spinnerEl = document.getElementById('paySpinner');
      let paymentConfirmed = false;
      document.getElementById('cancelPayBtn').addEventListener('click', () => {
        if (paymentConfirmed) {
          closeModal();
          return;
        }
        stopPaymentPoll();
        updateOrder(order.id, { status: 'cancelled' });
        closeModal();
        showToast('Заказ отменён', 'error');
      });
      startPaymentPoll(order.id, (hit) => {
        paymentConfirmed = true;
        if (spinnerEl) {
          spinnerEl.classList.remove('pay-spinner');
          spinnerEl.classList.add('pay-check');
          spinnerEl.innerHTML = '✓';
        }
        if (statusEl) {
          statusEl.innerHTML = `<span style="color:#2ecc71;font-weight:600;">Оплата получена</span>`;
        }
        if (statusSub) {
          statusSub.textContent = `Получено ${formatTon(hit.valueTon)} GRAM. Продавцу нужно вручную отправить USDT в сети ${selectedNet} на указанный адрес. Для связи используйте поддержку.`;
        }
        const cancelBtn = document.getElementById('cancelPayBtn');
        if (cancelBtn) {
          cancelBtn.textContent = 'Закрыть';
        }
        showToast('GRAM получен. Нужна ручная отправка токена продавцом.', 'success');
      }, (tries, err) => {
        if (!statusSub) return;
        if (err) {
          statusSub.textContent = `Проверка #${tries}: ${err}`;
        } else {
          statusSub.textContent = `Проверка #${tries} · обновляем каждые 5 сек`;
        }
      });
    });

return;
  }

  // Default product modal
  const tonPay = p.priceTon != null && p.priceTon > 0 ? formatListingGram(p.priceTon) + ' TON' : null;
  body.innerHTML = `
    <div class="product-modal-service-visual">${renderProductGallery(p)}</div>
    <div class="product-category">${getCategoryName(p.category)}</div>
    <h2 class="product-modal-title" style="margin:8px 0 12px;font-family:'Orbitron',sans-serif;">${getProductTitleMarkup(p, p.title, 'modal')}</h2>
    <div class="product-price" style="margin-bottom:16px;">
      ${p.price > 0 ? formatPrice(p.price) + ' <span>₽</span>' : ''}
      ${tonPay ? (p.price > 0 ? ' · ' : '') + tonPay : (p.price > 0 ? '' : 'Цена по запросу')}
    </div>
    <p style="color:var(--text-muted);line-height:1.6;margin-bottom:12px;">${escapeHtml(p.description || 'Нет описания')}</p>
    ${tonPay ? paymentBoxHtml('К оплате: <strong>' + tonPay + '</strong>') : paymentBoxHtml('Оплата в GRAM (сумма по договорённости)')}
    <button class="btn btn-primary" style="width:100%;margin-top:14px;" id="defaultBuyBtn">Я оплатил / связаться</button>
  `;
  document.getElementById('productModal').classList.add('open');
  bindProductGallery(body, p);
  bindCopyTonAddr();
  document.getElementById('defaultBuyBtn').addEventListener('click', async () => {
    const buyerContact = requestBuyerContact(); if (!buyerContact) return;
    try {
      const order = await createServiceOrder({ product: p, buyerContact, details: tonPay ? `Клиент нажал «Я оплатил / связаться». Цена: ${tonPay}` : 'Покупатель просит связаться для уточнения оплаты' });
      showToast(`Заявка ${order.id} отправлена продавцу`, 'success');
      closeModal();
    } catch (error) { showToast(error.message, 'error'); }
  });
}

function closeModal() {
  stopPaymentPoll();
  document.getElementById('productModal').classList.remove('open');
}

// ===================== TOAST =====================
function showToast(msg, type = 'success') {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.className = `toast show ${type}`;
  setTimeout(() => toast.classList.remove('show'), 2800);
}

// Make functions global for onclick
window.editProduct = editProduct;
window.quickPrice = quickPrice;
window.toggleActive = toggleActive;
window.deleteProduct = deleteProduct;
window.showDepositInstructionsBeforeDeposit = showDepositInstructionsBeforeDeposit;

function getCategoryName(cat) {
  const map = { games: 'Игры', accounts: 'Аккаунты', keys: 'Ключи', other: 'Другое', telegram: 'Telegram', crypto: 'Крипто' };
  return map[cat] || cat;
}

function getCategoryEmoji(cat) {
  const map = { games: '🎮', accounts: '👤', keys: '🔑', other: '📦', telegram: '✈️', crypto: '₮' };
  return map[cat] || '📦';
}

function formatPrice(n) {
  return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(Number(n) || 0);
}
function formatTon(n) {
  return new Intl.NumberFormat('ru-RU', {
    maximumFractionDigits: 4
  }).format(Number(n) || 0);
}
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function requestBuyerContact() {
  const previous = localStorage.getItem('bm_buyer_contact') || '';
  const value = window.prompt('Оставьте контакт для связи по заказу (Telegram @username, email или телефон):', previous);
  if (value === null) return '';
  const contact = value.trim().slice(0, 120);
  if (contact.length < 3) { showToast('Укажите корректный контакт для связи', 'error'); return ''; }
  localStorage.setItem('bm_buyer_contact', contact);
  return contact;
}

async function createUsdtOrder({ usd, network, wallet, buyerContact }) {
  const result = await apiRequest('/api/orders', {
    method: 'POST', body: JSON.stringify({ type: 'usdt', usd, network, wallet, buyerContact })
  });
  const order = result.order;
  orders.unshift(order);
  renderMyOrders();
  return order;
}

async function createCryptoProductOrder({ product, network, wallet, buyerContact }) {
  const result = await apiRequest('/api/orders', {
    method: 'POST', body: JSON.stringify({ type: 'crypto_product', productId: product.id, network, wallet, buyerContact })
  });
  const order = result.order;
  orders.unshift(order);
  renderMyOrders();
  return order;
}

async function createServiceOrder({ product, username = '', quantity, months, details, buyerContact }) {
  const result = await apiRequest('/api/orders', {
    method: 'POST', body: JSON.stringify({ type: 'service', productId: product.id, username, quantity, months, details, buyerContact })
  });
  const order = result.order;
  orders.unshift(order);
  renderMyOrders();
  renderSellerOrders();
  if (isAdmin) renderOrdersTable();
  return order;
}

async function updateOrder(id, patch) {
  const result = await apiRequest(`/api/orders/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify(patch)
  });
  const updated = result.order;
  const index = orders.findIndex(order => order.id === id);
  if (index >= 0) orders[index] = updated; else orders.unshift(updated);
  if (isAdmin) renderOrdersTable();
  renderMyOrders();
  return updated;
}

function stopPaymentPoll() {
  if (activePaymentPoll) {
    clearInterval(activePaymentPoll);
    activePaymentPoll = null;
  }
}

function startPaymentPoll(orderId, onPaid, onTick) {
  stopPaymentPoll();
  const order = orders.find(o => o.id === orderId);
  if (!order) return;
  let tries = 0;
  let checking = false;
  const tick = async () => {
    if (checking) return;
    checking = true;
    tries++;
    if (onTick) onTick(tries);
    try {
      const data = await apiRequest(`/api/orders/${encodeURIComponent(orderId)}/check-payment`, { method: 'POST' });
      const updated = data.order;
      const index = orders.findIndex(o => o.id === orderId);
      if (index >= 0) orders[index] = updated;
      else orders.unshift(updated);
      renderMyOrders();
      if (updated.status === 'paid' || updated.status === 'usdt_sent') {
        stopPaymentPoll();
        if (onPaid) onPaid({ hash: updated.txHash, valueTon: updated.tonAmount });
      }
    } catch (e) {
      console.warn('server payment check', e);
      if (onTick) onTick(tries, e.message || 'ошибка сети');
    } finally {
      checking = false;
    }
    if (tries > 120) stopPaymentPoll();
  };
  tick();
  activePaymentPoll = setInterval(tick, 7000);
}

function renderOrdersTable() {
  const tbody = document.getElementById('ordersTableBody');
  const empty = document.getElementById('ordersEmpty');
  if (!tbody) return;
  if (!orders.length) {
    tbody.innerHTML = '';
    if (empty) empty.style.display = 'block';
    return;
  }
  if (empty) empty.style.display = 'none';
  const statusRu = {
    new: 'Новая заявка',
    awaiting_payment: 'Ждёт GRAM',
    paid: 'GRAM получен',
    usdt_sent: 'Токен отправлен',
    completed: 'Выполнено',
    cancelled: 'Отменён'
  };
  tbody.innerHTML = orders.map(o => `
    <tr>
      <td><code>${escapeHtml(o.id)}</code>${o.memo ? `<br><span style="font-size:0.7rem;color:var(--accent);">MEMO ${escapeHtml(o.memo)}</span>` : ''}</td>
      <td>${escapeHtml(o.productTitle || (o.type === 'usdt' ? 'Покупка USDT' : 'Крипто-товар'))}${o.type === 'usdt' ? `<br>$${formatPrice(o.usd)}` : ''}${o.rubAmount ? `<br>${formatPrice(o.rubAmount)} ₽` : ''}${o.details ? `<br><small>${escapeHtml(o.details)}</small>` : ''}<br><small>${escapeHtml(o.buyerEmail || 'Гость')}</small><br><small>Связь: ${escapeHtml(o.buyerContact || '—')}</small></td>
      <td>${escapeHtml(o.network || '—')}</td>
      <td style="max-width:140px;overflow:hidden;text-overflow:ellipsis;" title="${escapeHtml(o.wallet || '—')}"><code style="font-size:0.75rem;">${escapeHtml(o.wallet || '—')}</code></td>
      <td>${o.tonAmount ? `${formatTon(o.tonAmount)} ${o.type === 'escrow' ? 'TON' : 'GRAM'}` : (o.rubAmount ? `${formatPrice(o.rubAmount)} ₽` : '—')}</td>
      <td>${statusRu[o.status] || escapeHtml(o.status)}</td>
      <td style="white-space:nowrap;">
        ${o.status === 'new' && o.type === 'service' ? `<button class="btn btn-primary" style="padding:4px 8px;font-size:0.8rem;" data-bm-action="completeServiceOrder" data-bm-id="${escapeHtml(o.id)}">Выполнено</button>` : ''}
        ${o.status === 'paid' ? `<button class="btn btn-primary" style="padding:4px 8px;font-size:0.8rem;" data-bm-action="markUsdtSent" data-bm-id="${escapeHtml(o.id)}">Токен отправлен</button>` : ''}
        ${o.status === 'awaiting_payment' ? `<button class="btn btn-outline" style="padding:4px 8px;font-size:0.8rem;" data-bm-action="verifyOrderTon" data-bm-id="${escapeHtml(o.id)}">Проверить GRAM</button>` : ''}
        ${o.txHash ? `<span style="font-size:0.7rem;color:var(--text-muted);">tx</span>` : ''}
        <button class="btn btn-outline" style="padding:4px 8px;font-size:0.8rem;" data-bm-action="showOrderHistory" data-bm-id="${escapeHtml(o.id)}">История</button>
      </td>
    </tr>
  `).join('');
}

window.markUsdtSent = async function(id) {
  try { await updateOrder(id, { status: 'usdt_sent' }); showToast('Заказ отмечен: токен отправлен', 'success'); }
  catch (error) { showToast(error.message, 'error'); }
};

window.completeServiceOrder = async function(id) {
  try {
    const result = await apiRequest(`/api/orders/${encodeURIComponent(id)}/complete`, { method: 'POST', body: '{}' });
    const index = orders.findIndex(order => order.id === id);
    if (index >= 0) orders[index] = result.order;
    renderOrdersTable();
    renderMyOrders();
    showToast('Заявка отмечена выполненной', 'success');
  } catch (error) { showToast(error.message, 'error'); }
};

window.verifyOrderTon = async function(id) {
  try {
    const data = await apiRequest(`/api/orders/${encodeURIComponent(id)}/check-payment`, { method: 'POST' });
    const updated = data.order;
    const index = orders.findIndex(item => item.id === id);
    if (index >= 0) orders[index] = updated;
    renderOrdersTable();
    renderMyOrders();
    if (updated.status === 'paid' || updated.status === 'usdt_sent') showToast('GRAM-платёж подтверждён сервером по блокчейну', 'success');
    else showToast('Транзакция с точной суммой и MEMO пока не найдена', 'error');
  } catch (error) {
    showToast('Ошибка проверки GRAM: ' + (error.message || 'неизвестная ошибка'), 'error');
  }
};

function renderContactLinks() {
  const container=document.getElementById('contactLinksList'); if(!container) return;
  const links=settings.contactLinks||[];
  container.innerHTML=links.length ? links.map(item=>`<a class="contact-link-item" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer"><span>${escapeHtml(item.label)}</span><span aria-hidden="true">›</span></a>`).join('') : '<p class="empty-state">Ссылки для связи пока не добавлены.</p>';
}

// ===================== NAVIGATION =====================
function setupNavigation() {
  document.getElementById('contactLinksNav')?.addEventListener('click', (e) => { e.preventDefault(); renderContactLinks(); document.getElementById('contactLinksModal')?.classList.add('open'); });
  document.getElementById('contactLinksClose')?.addEventListener('click', () => document.getElementById('contactLinksModal')?.classList.remove('open'));
  document.querySelectorAll('.nav-link').forEach(link => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      const page = link.dataset.page;
      navigateTo(page);
    });
  });
}

// ===================== FILTERS & SEARCH =====================
function setupFilters() {
  const filterButtons = [...document.querySelectorAll('.filter-btn')];
  const syncFilterButtons = () => {
    filterButtons.forEach(btn => {
      const active = btn.dataset.category === 'all'
        ? selectedCatalogCategories.size === 0 && selectedCatalogBrands.size === 0
        : btn.dataset.brand
          ? selectedCatalogBrands.has(btn.dataset.brand)
          : selectedCatalogCategories.has(btn.dataset.category);
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  };
  filterButtons.forEach(btn => btn.addEventListener('click', () => {
    if (btn.dataset.category === 'all') {
      selectedCatalogCategories.clear();
      selectedCatalogBrands.clear();
    } else if (btn.dataset.brand) {
      const brand = btn.dataset.brand;
      if (selectedCatalogBrands.has(brand)) selectedCatalogBrands.delete(brand);
      else selectedCatalogBrands.add(brand);
    } else if (btn.dataset.category) {
      const category = btn.dataset.category;
      if (selectedCatalogCategories.has(category)) selectedCatalogCategories.delete(category);
      else selectedCatalogCategories.add(category);
    }
    currentCategory = selectedCatalogCategories.size === 1 ? [...selectedCatalogCategories][0] : 'all';
    if (!(selectedCatalogCategories.size === 1 && selectedCatalogCategories.has('ai'))) {
      currentAiTier = 'all';
      document.querySelectorAll('.ai-tariff-filter').forEach(b => b.classList.toggle('active', b.dataset.aiTier === 'all'));
    }
    syncFilterButtons();
    renderProducts();
  }));
  document.querySelectorAll('.ai-tariff-filter').forEach(btn => btn.addEventListener('click', () => {
    currentAiTier = btn.dataset.aiTier || 'all';
    document.querySelectorAll('.ai-tariff-filter').forEach(b => b.classList.toggle('active', b === btn));
    renderProducts();
  }));
  syncFilterButtons();
}

function setupSearch() {
  const input = document.getElementById('searchInput');
  let timeout;
  input.addEventListener('input', () => {
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      searchQuery = input.value.trim();
      renderProducts();
    }, 250);
  });
}



// BERSERK_ESCROW_UI_V1 — escrow checkout, conversations, seller balances and withdrawal moderation.
let bmEscrowChatState={chats:[],activeId:'',messages:[],order:null,storageBytes:0,locked:false,loading:false};
let bmEscrowChatTimer=null;
let bmEscrowChatInitialized=false;
let bmEscrowRecording=null;
let bmEscrowRecordingStream=null;
let bmEscrowMediaUrls=[];
const bmEscrowMediaCache=new Map();
let bmChatDraftPreviewUrls=[];
let bmAdminWithdrawalsLoading=false;

function bmFormatAtomicBalance(value,decimals){
  try{
    const atomic=BigInt(value||'0'),base=10n**18n,whole=atomic/base,fraction=(atomic%base).toString().padStart(18,'0').slice(0,decimals).replace(/0+$/,'');
    return whole.toString()+(fraction?'.'+fraction:'');
  }catch{return '0';}
}
function bmMoneyLabel(asset,amountAtomic){
  const n=Number(bmFormatAtomicBalance(amountAtomic,asset==='RUB'?2:6));
  if(!Number.isFinite(n))return '0 '+asset;
  const formatted=asset==='RUB'?formatPrice(n).replace(/\s*₽\s*$/,''):n.toFixed(6).replace(/0+$/,'').replace(/\.$/,'');
  return formatted+' '+asset;
}
async function loadAccountBalance(){
  const status=document.getElementById('accountBalanceStatus'),cards=document.getElementById('sellerBalanceCards'),history=document.getElementById('sellerWithdrawalsList');
  if(!status||!cards||!history)return;
  status.textContent='Загружаем баланс и историю выплат…';
  try{
    const result=await apiRequest('/api/withdrawals');
    const balanceMap=new Map((result.balances||[]).map(item=>[item.asset,item.amountAtomic]));
    cards.innerHTML=['RUB','USDT'].map(asset=>'<div class="seller-balance-card"><span>'+asset+'</span><strong>'+escapeHtml(bmMoneyLabel(asset,balanceMap.get(asset)||'0'))+'</strong></div>').join('');
    const rows=Array.isArray(result.withdrawals)?result.withdrawals:[];
    history.innerHTML=rows.length?rows.map(item=>'<div class="seller-withdraw-row"><div><strong>'+escapeHtml(item.amount+' '+item.asset)+'</strong><span>'+escapeHtml(item.walletAddress)+'</span></div><div><span class="withdraw-status withdraw-status--'+escapeHtml(item.status)+'">'+escapeHtml(item.status==='pending'?'Ожидает подтверждения':item.status==='paid'?'Выплачено':'Отклонено')+'</span><small>'+escapeHtml(formatSecurityDate(item.createdAt))+'</small>'+(item.txHash?'<small>Хэш: '+escapeHtml(item.txHash)+'</small>':'')+'</div></div>').join(''):'<p class="empty-state">Заявок пока нет.</p>';
    status.textContent='Баланс обновлён. Доступно для вывода: '+bmMoneyLabel('RUB',balanceMap.get('RUB')||'0')+' и '+bmMoneyLabel('USDT',balanceMap.get('USDT')||'0')+'.';
  }catch(error){status.textContent='Не удалось загрузить баланс: '+(error.message||'ошибка');}
}
async function submitSellerWithdrawal(){
  const asset=document.getElementById('sellerWithdrawAsset')?.value||'RUB';
  const amount=String(document.getElementById('sellerWithdrawAmount')?.value||'').trim();
  const walletAddress=String(document.getElementById('sellerWithdrawWallet')?.value||'').trim();
  const button=document.getElementById('sellerWithdrawSubmitBtn');
  if(!amount||!walletAddress){showToast('Укажите сумму и адрес получения.','error');return;}
  if(button)button.disabled=true;
  try{
    const result=await apiRequest('/api/withdrawals',{method:'POST',body:JSON.stringify({asset,amount,walletAddress})});
    document.getElementById('sellerWithdrawAmount').value='';
    showToast('Заявка '+result.withdrawal.id+' отправлена владельцу.','success');
    await loadAccountBalance();
  }catch(error){showToast(error.message||'Не удалось создать заявку.','error');}
  finally{if(button)button.disabled=false;}
}
async function loadAdminWithdrawals(){
  const status=document.getElementById('adminWithdrawalsStatus'),body=document.getElementById('adminWithdrawalsTableBody'),summary=document.getElementById('adminWithdrawalsSummary');
  if(!status||!body||bmAdminWithdrawalsLoading||!isOwnerAccount())return;
  bmAdminWithdrawalsLoading=true;status.textContent='Загружаем заявки на вывод…';
  try{
    const result=await apiRequest('/api/admin/withdrawals'),rows=Array.isArray(result.withdrawals)?result.withdrawals:[];
    if(summary)summary.textContent='Ожидают подтверждения: '+Number(result.pendingCount||0)+'. Средства уже зарезервированы на балансе продавцов.';
    body.innerHTML=rows.length?rows.map(item=>{
      const pending=item.status==='pending';
      return '<tr class="withdraw-admin-row" data-withdrawal-row="'+escapeHtml(item.id)+'"><td>'+escapeHtml(item.displayName)+'<small style="display:block;color:var(--text-muted);">'+escapeHtml(item.email||('#'+item.userId))+' · '+escapeHtml(formatSecurityDate(item.createdAt))+'</small></td>'+
        '<td><strong>'+escapeHtml(item.amount+' '+item.asset)+'</strong><small style="display:block;">'+escapeHtml(item.status==='pending'?'Ожидает':item.status==='paid'?'Выплачено':'Отклонено')+'</small></td>'+
        '<td class="withdraw-wallet-cell">'+escapeHtml(item.walletAddress)+'</td>'+
        '<td>'+(pending?'<input type="text" data-withdrawal-hash placeholder="Хэш транзакции" maxlength="256" style="width:100%;margin-bottom:6px;"><input type="file" data-withdrawal-receipt accept="image/jpeg,image/png,image/webp,image/gif">':(item.txHash?'<code>'+escapeHtml(item.txHash)+'</code>':'—'))+
          (item.receiptName?'<button type="button" class="btn btn-outline" data-withdrawal-view-receipt="'+escapeHtml(item.id)+'">Скачать чек</button>':'')+'</td>'+
        '<td>'+(pending?'<div class="withdraw-admin-actions"><button type="button" class="btn btn-primary" data-withdrawal-complete="'+escapeHtml(item.id)+'">Подтвердить отправку</button><button type="button" class="btn btn-outline" data-withdrawal-reject="'+escapeHtml(item.id)+'">Отклонить</button></div>':'—')+'</td></tr>';
    }).join(''):'<tr><td colspan="5">Заявок на вывод пока нет.</td></tr>';
    status.textContent='Всего заявок: '+rows.length+'.';
    const badge=document.getElementById('adminWithdrawalBadge');
    if(badge){badge.textContent=Number(result.pendingCount||0)>99?'99+':String(result.pendingCount||0);badge.hidden=!(Number(result.pendingCount||0)>0);}
  }catch(error){status.textContent='Не удалось загрузить заявки: '+(error.message||'ошибка');body.innerHTML='<tr><td colspan="5">Ошибка загрузки.</td></tr>';}
  finally{bmAdminWithdrawalsLoading=false;}
}
async function bmFetchPrivateBlob(url){
  const proof=await bmCreateDeviceRequestProof(url,'GET',null,'');
  const headers={};if(proof)headers['X-BM-Device-Proof']=JSON.stringify(proof);
  const response=await fetch(url,{method:'GET',headers,credentials:'same-origin'});
  if(!response.ok){const payload=await response.json().catch(()=>({}));throw new Error(payload.error||'Не удалось загрузить файл.');}
  return response.blob();
}
async function handleAdminWithdrawalAction(event){
  const complete=event.target.closest('[data-withdrawal-complete]'),reject=event.target.closest('[data-withdrawal-reject]'),receiptView=event.target.closest('[data-withdrawal-view-receipt]');
  if(receiptView){
    const id=receiptView.dataset.withdrawalViewReceipt;
    try{const blob=await bmFetchPrivateBlob('/api/admin/withdrawal-receipts/'+encodeURIComponent(id)),url=URL.createObjectURL(blob),extension=blob.type==='image/png'?'png':blob.type==='image/webp'?'webp':blob.type==='image/gif'?'gif':'jpg',link=document.createElement('a');link.href=url;link.download='withdrawal-receipt-'+id+'.'+extension;document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),60000);}
    catch(error){showToast(error.message||'Не удалось открыть чек.','error');}
    return;
  }
  if(!complete&&!reject)return;
  const id=(complete||reject).dataset.withdrawalComplete||(reject&&reject.dataset.withdrawalReject);
  const row=complete?.closest('[data-withdrawal-row]')||reject?.closest('[data-withdrawal-row]');
  if(!id||!row)return;
  if(reject){
    if(!window.confirm('Отклонить заявку и вернуть сумму на баланс продавца?'))return;
    reject.disabled=true;
    try{await apiRequest('/api/admin/withdrawals/'+encodeURIComponent(id)+'/reject',{method:'POST',body:JSON.stringify({})});showToast('Заявка отклонена, средства возвращены продавцу.','success');await loadAdminWithdrawals();}
    catch(error){showToast(error.message||'Не удалось отклонить заявку.','error');reject.disabled=false;}
    return;
  }
  const hash=String(row.querySelector('[data-withdrawal-hash]')?.value||'').trim();
  const receiptFile=row.querySelector('[data-withdrawal-receipt]')?.files?.[0]||null;
  if(!hash){showToast('Сначала укажите хэш отправленной транзакции.','error');return;}
  if(receiptFile&&receiptFile.size>4*1024*1024){showToast('Фото чека должно быть не больше 4 МБ.','error');return;}
  complete.disabled=true;
  try{
    const payload={txHash:hash};
    if(receiptFile)payload.receipt=await fileAsDataUrl(receiptFile);
    await apiRequest('/api/admin/withdrawals/'+encodeURIComponent(id)+'/complete',{method:'POST',body:JSON.stringify(payload)});
    showToast('Выплата отмечена отправленной.','success');await loadAdminWithdrawals();
  }catch(error){showToast(error.message||'Не удалось подтвердить выплату.','error');complete.disabled=false;}
}
function bmUpdateChatPageLabels(){
  const owner=isOwnerAccount();
  const navLabel=document.querySelector('#chatNav .nav-link-label');
  const pageTitle=document.querySelector('#page-chats .chats-page-heading h2');
  const pageDescription=document.querySelector('#page-chats .chats-page-heading p');
  const listHeading=document.querySelector('#page-chats .chats-list-heading');
  if(navLabel)navLabel.textContent='Чаты';
  if(pageTitle)pageTitle.textContent='Чаты';
  if(pageDescription)pageDescription.textContent=owner?'Диалоги по сделкам и входящие обращения пользователей.':'Переписка по заказам и связь с поддержкой.';
  if(listHeading)listHeading.textContent='Диалоги';
}
function bmChatBytes(value){const n=Number(value)||0;return n<1024? n+' Б':n<1024*1024?(n/1024).toFixed(1)+' КБ':(n/1024/1024).toFixed(2)+' МБ';}
function bmChatListItem(chat){
  return '<button type="button" class="chat-list-item'+(chat.id===bmEscrowChatState.activeId?' active':'')+'" data-chat-open="'+escapeHtml(chat.id)+'">'+
    '<span class="chat-list-item-top"><strong>'+escapeHtml(chat.title||'Чат')+'</strong>'+(chat.unreadCount?'<span class="chat-unread-pill">'+(chat.unreadCount>99?'99+':chat.unreadCount)+'</span>':'')+'</span>'+
    '<span class="chat-list-preview">'+escapeHtml(chat.lastMessage|| (chat.locked?'Ожидает оплаты эскроу':chat.kind==='support'?'Напишите в поддержку':'Откройте переписку'))+'</span>'+
    '<span class="chat-list-meta">'+escapeHtml(chat.kind==='support'?(isOwnerAccount()?'Обращение · '+(chat.peerName||'пользователь'):'Поддержка'):chat.escrowStatus==='released'?'Сделка завершена':chat.escrowStatus==='funded'?'Средства заморожены':'Ожидает оплаты')+'</span></button>';
}
function renderChatList(){
  const host=document.getElementById('chatList');if(!host)return;
  const chats=bmEscrowChatState.chats||[];
  host.innerHTML=chats.length?chats.map(bmChatListItem).join(''):'<p class="empty-state">Чатов пока нет.</p>';
}
async function loadChats(refreshActive){
  if(!currentUser)return;
  try{
    const result=await apiRequest('/api/chats'),chats=Array.isArray(result.chats)?result.chats:[];
    bmEscrowChatState.chats=chats;
    const badge=document.getElementById('chatUnreadBadge'),unread=Number(result.unreadTotal||0);
    if(badge){badge.textContent=unread>99?'99+':String(unread);badge.hidden=unread<=0;}
    const adminBadge=document.getElementById('adminWithdrawalBadge');
    if(adminBadge){const pending=Number(result.pendingWithdrawals||0);adminBadge.textContent=pending>99?'99+':String(pending);adminBadge.hidden=pending<=0;}
    renderChatList();
    if(isAdmin&&document.getElementById('page-admin')?.classList.contains('active'))loadAdminWithdrawals();
    if(refreshActive&&bmEscrowChatState.activeId&&document.getElementById('page-chats')?.classList.contains('active'))await openChatThread(bmEscrowChatState.activeId,true);
  }catch(error){
    if(document.getElementById('chatList')&&!bmEscrowChatState.chats.length)document.getElementById('chatList').innerHTML='<p class="empty-state">'+escapeHtml(error.message||'Не удалось загрузить чаты.')+'</p>';
  }
}
function bmStartChatPolling(){
  if(!currentUser){if(bmEscrowChatTimer){clearInterval(bmEscrowChatTimer);bmEscrowChatTimer=null;}return;}
  if(!bmEscrowChatTimer){
    loadChats(false);
    bmEscrowChatTimer=window.setInterval(()=>{if(currentUser)loadChats(document.getElementById('page-chats')?.classList.contains('active'));},10000);
  }
}
function bmRenderChatMessages(messages,scrollState=null){
  const host=document.getElementById('chatMessages');if(!host)return;
  host.innerHTML=(messages||[]).map(message=>{
    const mine=typeof message.isMine==='boolean'?message.isMine:Number(message.senderUserId)===Number(currentUser?.id);
    const media=(message.attachments||[]).map(file=>{
      const name=escapeHtml(file.name||'Вложение'),url=escapeHtml(file.url||''),type=String(file.type||'').toLowerCase();
      if(type.startsWith('image/'))return '<div class="chat-image-wrap"><img class="chat-attachment-image" alt="'+name+'" data-chat-media-url="'+url+'"><button type="button" class="chat-image-save" data-chat-download-url="'+url+'" data-chat-download-name="'+name+'">Сохранить фото</button></div>';
      if(type.startsWith('video/'))return '<video class="chat-attachment-video" controls preload="metadata" data-chat-media-url="'+url+'"></video>';
      if(type.startsWith('audio/'))return '<audio class="chat-attachment-audio" controls preload="metadata" data-chat-media-url="'+url+'"></audio>';
      return '<button type="button" class="chat-file-attachment" data-chat-download-url="'+url+'" data-chat-download-name="'+name+'">⇩ '+name+' · '+bmChatBytes(file.sizeBytes)+'</button>';
    }).join('');
    const canEdit=typeof message.canEdit==='boolean'?message.canEdit:mine,canDelete=typeof message.canDelete==='boolean'?message.canDelete:(mine||isOwnerAccount()),canForward=typeof message.canForward==='boolean'?message.canForward:true;
    const actions='<div class="chat-message-actions">'+(canEdit?'<button type="button" data-chat-edit="'+message.id+'">Изменить</button>':'')+(canDelete?'<button type="button" data-chat-delete="'+message.id+'">Удалить</button>':'')+(canForward?'<button type="button" data-chat-forward="'+message.id+'">Переслать</button>':'')+'</div>';
    return '<article class="chat-message'+(mine?' chat-message--mine':'')+'" data-chat-message-id="'+escapeHtml(String(message.id))+'"><div class="chat-message-sender">'+escapeHtml(message.senderName||'Пользователь')+'</div>'+
      (message.body?'<div class="chat-message-body">'+escapeHtml(message.body).replace(/\n/g,'<br>')+'</div>':'')+
      (media?'<div class="chat-message-attachments">'+media+'</div>':'')+
      (message.editedAt?'<div class="chat-message-edited">изменено</div>':'')+actions+
      '<time>'+escapeHtml(formatSecurityDate(message.createdAt))+'</time></article>';
  }).join('')||'<p class="chat-no-messages">Сообщений пока нет. Напишите первым.</p>';
  if(scrollState&&scrollState.atBottom===false){
    const anchor=scrollState.anchorMessageId?Array.from(host.querySelectorAll('[data-chat-message-id]')).find(node=>node.dataset.chatMessageId===scrollState.anchorMessageId):null;
    if(anchor){
      const hostRect=host.getBoundingClientRect(),newOffset=anchor.getBoundingClientRect().top-hostRect.top;
      host.scrollTop=Math.max(0,Math.min(host.scrollTop+newOffset-scrollState.anchorOffset,Math.max(0,host.scrollHeight-host.clientHeight)));
    }else{
      host.scrollTop=Math.min(scrollState.scrollTop,Math.max(0,host.scrollHeight-host.clientHeight));
    }
  }else{
    host.scrollTop=host.scrollHeight;
  }
  hydrateChatMedia(host);
}
async function hydrateChatMedia(host){
  for(const node of Array.from(host.querySelectorAll('[data-chat-media-url]'))){
    const url=node.dataset.chatMediaUrl;if(!url||node.dataset.loaded==='1'||node.dataset.loading==='1')continue;
    const cached=bmEscrowMediaCache.get(url);
    if(cached){node.src=cached;node.dataset.loaded='1';continue;}
    node.dataset.loading='1';
    try{
      const blob=await bmFetchPrivateBlob(url),objectUrl=URL.createObjectURL(blob);
      bmEscrowMediaCache.set(url,objectUrl);bmEscrowMediaUrls.push(objectUrl);
      if(node.isConnected){node.src=objectUrl;node.dataset.loaded='1';}
    }catch(error){
      if(node.isConnected)node.outerHTML='<span class="chat-file-error">'+escapeHtml(error.message||'Файл недоступен')+'</span>';
    }finally{if(node.isConnected)delete node.dataset.loading;}
  }
}
function renderChatWorkspace(chat,result,scrollState=null){
  const host=document.getElementById('chatWorkspace');if(!host)return;
  const oldInput=scrollState?document.getElementById('chatMessageInput'):null;
  const oldFileInput=scrollState?document.getElementById('chatFileInput'):null;
  const draftText=oldInput?.value||'';
  const draftFiles=Array.from(oldFileInput?.files||[]);
  const locked=Boolean(result.locked),order=result.order||null,readOnly=order?.escrowStatus==='released';
  bmEscrowChatState.messages=result.messages||[];bmEscrowChatState.order=order;bmEscrowChatState.locked=locked;
  const commissionSummary=order&&order.type==='escrow'?'<div class="chat-escrow-summary"><div><span>Цена сделки</span><strong>'+formatPrice(order.rubAmount)+' ₽</strong></div><div><span>Комиссия продавца · 3%</span><strong>'+formatPrice(order.commissionAmount||0)+' ₽</strong></div><div><span>Продавцу после комиссии</span><strong>'+formatPrice(order.sellerNetAmount||0)+' ₽</strong></div><p style="grid-column:1/-1;margin:0;color:var(--text-muted);font-size:.78rem;">Комиссия удерживается из выплаты продавцу и не увеличивает цену для покупателя.</p></div>':'';
  const orderHeader=order?'<div class="chat-escrow-summary"><div><span>Заказ</span><strong>'+escapeHtml(order.id)+'</strong></div><div><span>Статус эскроу</span><strong>'+(order.escrowStatus==='funded'?'Средства заморожены':order.escrowStatus==='released'?'Завершён':'Ожидает оплаты')+'</strong></div></div>'+commissionSummary:'';
  let confirmation='';
  if(order&&order.escrowStatus==='funded'){
    if(order.isSeller){
      confirmation='<div class="chat-buyer-confirm-state '+(order.buyerConfirmed?'is-confirmed':'is-pending')+'">'+
        (order.buyerConfirmed?'Покупатель подтвердил получение товара':'Покупатель не подтвердил получение товара')+'</div>';
    }
    if(order.isBuyer&&!order.buyerConfirmed)confirmation+='<button type="button" class="btn btn-primary chat-confirm-btn" data-chat-confirm="buyer">Подтвердить получение</button>';
    if(order.isSeller&&!order.sellerConfirmed)confirmation+='<button type="button" class="btn btn-outline chat-confirm-btn" data-chat-confirm="seller">Подтвердить передачу товара</button>';
    if(order.buyerConfirmed&&order.sellerConfirmed)confirmation+='<div class="chat-deal-complete">Обе стороны подтвердили сделку. Продавцу зачислена сумма за вычетом комиссии 3%.</div>';
    else if(order.isSeller&&order.sellerConfirmed)confirmation+='<div class="chat-deal-waiting">Вы подтвердили передачу. Ожидается подтверждение покупателя.</div>';
  }else if(order&&order.escrowStatus==='released')confirmation='<div class="chat-deal-complete">Сделка завершена. Продавцу зачислена сумма за вычетом комиссии 3%.</div>';
  let paymentInfo='';
  if(locked&&order&&order.isBuyer){
    paymentInfo='<div class="chat-escrow-payment"><strong>Оплатите эскроу, чтобы открыть переписку</strong><p>Переведите точную сумму нативной монетой TON в сети TON. Обязательно укажите уникальный комментарий.</p><p class="escrow-custody-note">Средства поступают на TON-кошелёк владельца сайта и удерживаются до подтверждения сделки обеими сторонами; это не автоматический смарт-контракт.</p>'+
      '<label>Сумма</label><code>'+escapeHtml(String(order.tonAmount))+' TON</code><label>TON-адрес владельца</label><code>'+escapeHtml(order.walletAddress||'')+'</code>'+
      '<label>Комментарий к переводу</label><code>'+escapeHtml(order.memo||'')+'</code><button type="button" class="btn btn-primary" data-chat-check-payment>Проверить оплату</button></div>';
  }else if(locked){
    paymentInfo='<div class="chat-locked-notice">Покупатель ещё не оплатил заказ. Чат откроется после проверки TON-перевода сервером.</div>';
  }
  const storageText=bmChatBytes(result.storageBytes||chat.storageBytes||0)+' / 10 МБ';
  host.innerHTML='<div class="chat-workspace-header"><div><span class="right-sidebar-eyebrow">'+(chat.kind==='support'?(isOwnerAccount()?'ОБРАЩЕНИЕ В ПОДДЕРЖКУ':'ПОДДЕРЖКА'):'СДЕЛКА С ЭСКРОУ')+'</span><h3>'+escapeHtml(chat.title||'Чат')+'</h3>'+(chat.peerName?'<div class="chat-peer-name">Собеседник: <strong>'+escapeHtml(chat.peerName)+'</strong></div>':'')+'</div><div class="chat-workspace-actions">'+(chat.kind!=='support'?'<button type="button" class="btn btn-outline chat-rename-btn" data-chat-rename>Изменить название</button>':'')+'<span class="chat-storage-caption">Хранилище '+storageText+'</span></div></div>'+
    orderHeader+confirmation+paymentInfo+
    '<div class="chat-messages" id="chatMessages"></div>'+
    (locked?'<div class="chat-composer-locked">Отправка сообщений станет доступна после подтверждения оплаты.</div>':
      readOnly?'<div class="chat-composer-locked">Сделка завершена. История чата доступна только для чтения.</div>':
      '<form class="chat-composer" id="chatComposer"><textarea id="chatMessageInput" rows="2" maxlength="10000" placeholder="Напишите сообщение…" aria-label="Сообщение"></textarea>'+
      '<div id="chatFilePreview" class="chat-file-preview" hidden></div><div class="chat-composer-toolbar"><div class="chat-attach-actions"><label class="chat-attach-label">＋ Файл<input id="chatFileInput" type="file" multiple accept="image/*,video/*,audio/*,.pdf,.txt,.csv,.zip,.rtf,.doc,.docx,.xls,.xlsx,.ppt,.pptx" hidden></label>'+
      '<button type="button" id="chatVoiceBtn" class="btn btn-outline">Записать голосовое</button><span id="chatFileNames" class="chat-file-names"></span></div>'+
      '<button type="submit" class="btn btn-primary" id="chatSendBtn">Отправить</button></div><div id="chatStorageInfo" class="chat-storage-hint">Максимальный размер истории этого чата — 10 МБ.</div></form>');
  if(scrollState){
    const input=document.getElementById('chatMessageInput'),fileInput=document.getElementById('chatFileInput');
    if(input)input.value=draftText;
    if(fileInput&&draftFiles.length){try{const transfer=new DataTransfer();draftFiles.forEach(file=>transfer.items.add(file));fileInput.files=transfer.files;}catch(error){console.warn('Не удалось восстановить вложения черновика',error);}}
    const names=document.getElementById('chatFileNames');
    if(names)names.textContent=draftFiles.map(file=>file.name+' ('+bmChatBytes(file.size)+')').join(', ');
    bmRenderChatFilePreview();
  }
  bmRenderChatMessages(bmEscrowChatState.messages,scrollState);
}
async function openChatThread(chatIdValue,silent){
  if(!chatIdValue||!currentUser)return;
  const shouldPreserveScroll=Boolean(silent&&bmEscrowChatState.activeId===chatIdValue);
  bmEscrowChatState.activeId=chatIdValue;renderChatList();
  const host=document.getElementById('chatWorkspace');if(!silent&&host)host.innerHTML='<div class="chat-empty-state">Загружаем сообщения…</div>';
  const chat=bmEscrowChatState.chats.find(item=>item.id===chatIdValue)||{id:chatIdValue,title:'Чат',storageBytes:0};
  try{
    const result=await apiRequest('/api/chats/'+encodeURIComponent(chatIdValue)+'/messages');
    const messagesHost=shouldPreserveScroll?document.getElementById('chatMessages'):null;
    const nextMessages=Array.isArray(result.messages)?result.messages:[];
    const unchanged=messagesHost&&JSON.stringify(nextMessages)===JSON.stringify(bmEscrowChatState.messages||[])&&JSON.stringify(result.order||null)===JSON.stringify(bmEscrowChatState.order||null);
    if(unchanged){
      const used=Number(result.storageBytes||chat.storageBytes||0),info=document.getElementById('chatStorageInfo');
      if(info)info.textContent='Занято '+bmChatBytes(used)+' из 10 МБ.';
      return;
    }
    const scrollState=messagesHost?(()=>{
      const hostRect=messagesHost.getBoundingClientRect();
      const anchor=Array.from(messagesHost.querySelectorAll('[data-chat-message-id]')).find(node=>node.getBoundingClientRect().bottom>hostRect.top+1);
      return {
        atBottom:messagesHost.scrollHeight-messagesHost.clientHeight-messagesHost.scrollTop<=80,
        scrollTop:messagesHost.scrollTop,
        anchorMessageId:anchor?.dataset.chatMessageId||'',
        anchorOffset:anchor?anchor.getBoundingClientRect().top-hostRect.top:0
      };
    })():null;
    renderChatWorkspace(chat,result,scrollState);
    renderChatList();
    const used=Number(result.storageBytes||chat.storageBytes||0);
    const info=document.getElementById('chatStorageInfo');if(info)info.textContent='Занято '+bmChatBytes(used)+' из 10 МБ.';
    const current=bmEscrowChatState.chats.find(item=>item.id===chatIdValue);if(current)current.unreadCount=0;
    const badge=document.getElementById('chatUnreadBadge');if(badge){const total=bmEscrowChatState.chats.reduce((sum,item)=>sum+Number(item.unreadCount||0),0);badge.textContent=total>99?'99+':String(total);badge.hidden=total===0;}
  }catch(error){if(host)host.innerHTML='<div class="chat-empty-state">'+escapeHtml(error.message||'Не удалось открыть чат.')+'</div>';}
}
function bmRenderChatFilePreview(){
  bmChatDraftPreviewUrls.forEach(url=>URL.revokeObjectURL(url));bmChatDraftPreviewUrls=[];
  const input=document.getElementById('chatFileInput'),host=document.getElementById('chatFilePreview');
  if(!host)return;
  const files=Array.from(input?.files||[]);
  host.hidden=!files.length;
  host.innerHTML=files.map((file,index)=>{
    const isImage=String(file.type||'').startsWith('image/');
    if(isImage){
      const url=URL.createObjectURL(file);bmChatDraftPreviewUrls.push(url);
      return '<div class="chat-file-preview-item is-image"><img src="'+url+'" alt="'+escapeHtml(file.name||'Вставленное изображение')+'"><span>'+escapeHtml(file.name||'Изображение')+'</span><button type="button" data-chat-remove-file="'+index+'" aria-label="Убрать файл">×</button></div>';
    }
    return '<div class="chat-file-preview-item"><span class="chat-file-preview-icon">📎</span><span>'+escapeHtml(file.name)+' · '+bmChatBytes(file.size)+'</span><button type="button" data-chat-remove-file="'+index+'" aria-label="Убрать файл">×</button></div>';
  }).join('');
}
function bmRemoveChatDraftFile(index){
  const input=document.getElementById('chatFileInput');if(!input)return;
  const files=Array.from(input.files||[]);files.splice(index,1);
  try{const transfer=new DataTransfer();files.forEach(file=>transfer.items.add(file));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));}
  catch(error){showToast('Не удалось убрать вложение.','error');}
}
async function bmSendChatMessage(textValue,files){
  const chatIdValue=bmEscrowChatState.activeId;if(!chatIdValue)return;
  const send=document.getElementById('chatSendBtn'),text=String(textValue||'').trim();
  if(!text&&(!files||!files.length))return;
  if(send)send.disabled=true;
  try{
    const attachments=[];
    for(const file of files||[]){
      if(file.size>8*1024*1024)throw new Error('Файл '+file.name+' превышает 8 МБ.');
      const encoded=await fileAsDataUrl(file);
      if(!encoded.type){encoded.type='application/octet-stream';encoded.data=String(encoded.data||'').replace(/^data:;base64,/,'data:application/octet-stream;base64,');}
      attachments.push(encoded);
    }
    const result=await apiRequest('/api/chats/'+encodeURIComponent(chatIdValue)+'/messages',{method:'POST',body:JSON.stringify({text,attachments})});
    const input=document.getElementById('chatMessageInput'),fileInput=document.getElementById('chatFileInput');
    if(input)input.value='';if(fileInput)fileInput.value='';
    const names=document.getElementById('chatFileNames');if(names)names.textContent='';
    const info=document.getElementById('chatStorageInfo');if(info)info.textContent='Занято '+bmChatBytes(result.storageBytes)+' из 10 МБ.';
    await openChatThread(chatIdValue,true);await loadChats(false);
  }catch(error){showToast(error.message||'Сообщение не отправлено.','error');}
  finally{if(send&&document.getElementById('chatSendBtn'))document.getElementById('chatSendBtn').disabled=false;}
}
async function bmConfirmEscrowSide(side){
  const order=bmEscrowChatState.order;if(!order)return;
  try{
    const action=side==='buyer'?'buyer-confirm':'seller-confirm';
    await apiRequest('/api/orders/'+encodeURIComponent(order.id)+'/'+action,{method:'POST',body:'{}'});
    showToast(side==='buyer'?'Получение подтверждено.':'Передача товара подтверждена.','success');
    await openChatThread(bmEscrowChatState.activeId,true);await loadOrders();await loadChats(false);
    await loadAccountBalance();
  }catch(error){showToast(error.message||'Не удалось подтвердить сделку.','error');}
}
async function bmCheckEscrowPayment(){
  const order=bmEscrowChatState.order;if(!order)return;
  try{
    const result=await apiRequest('/api/orders/'+encodeURIComponent(order.id)+'/check-payment',{method:'POST'});
    if(result.order?.status==='paid'){showToast('Оплата найдена и проверена сетью. Переписка разблокирована.','success');}
    else showToast('Платёж пока не найден. Проверьте сумму и комментарий.', 'error');
    await loadChats(false);await openChatThread(bmEscrowChatState.activeId,true);
  }catch(error){showToast(error.message||'Не удалось проверить платёж.','error');}
}
async function bmToggleVoiceRecording(button){
  if(bmEscrowRecording){
    const recorder=bmEscrowRecording;bmEscrowRecording=null;
    try{recorder.stop();}catch{}
    if(button)button.textContent='Записать голосовое';
    return;
  }
  if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined'){showToast('Запись голоса недоступна в этом браузере. Прикрепите аудиофайл.','error');return;}
  try{
    bmEscrowRecordingStream=await navigator.mediaDevices.getUserMedia({audio:true});
    const candidates=['audio/webm;codecs=opus','audio/webm','audio/mp4','audio/ogg;codecs=opus'];
    const preferred=candidates.find(type=>MediaRecorder.isTypeSupported(type))||'';
    const recorder=preferred?new MediaRecorder(bmEscrowRecordingStream,{mimeType:preferred}):new MediaRecorder(bmEscrowRecordingStream),chunks=[];
    bmEscrowRecording=recorder;if(button)button.textContent='Остановить запись';
    recorder.addEventListener('dataavailable',event=>{if(event.data&&event.data.size)chunks.push(event.data);});
    recorder.addEventListener('stop',async()=>{
      if(bmEscrowRecordingStream)bmEscrowRecordingStream.getTracks().forEach(track=>track.stop());
      bmEscrowRecordingStream=null;bmEscrowRecording=null;
      if(chunks.length){const mediaType=String(recorder.mimeType||preferred||'audio/webm').split(';')[0].toLowerCase();const extension=mediaType==='audio/mp4'?'m4a':mediaType==='audio/ogg'?'ogg':'webm';const blob=new Blob(chunks,{type:mediaType}),file=new File([blob],'voice-'+Date.now()+'.'+extension,{type:mediaType});await bmSendChatMessage('',[file]);}
    },{once:true});
    recorder.start();
  }catch(error){if(bmEscrowRecordingStream)bmEscrowRecordingStream.getTracks().forEach(track=>track.stop());bmEscrowRecordingStream=null;bmEscrowRecording=null;if(button)button.textContent='Записать голосовое';showToast(error.message||'Не удалось включить микрофон.','error');}
}
function setupChats(){
  if(bmEscrowChatInitialized)return;bmEscrowChatInitialized=true;
  document.getElementById('refreshChatsBtn')?.addEventListener('click',()=>loadChats(true));
  document.getElementById('chatList')?.addEventListener('click',event=>{
    const button=event.target.closest('[data-chat-open]');if(button)openChatThread(button.dataset.chatOpen,false);
  });
  const workspace=document.getElementById('chatWorkspace');
  workspace?.addEventListener('submit',event=>{
    if(event.target.id!=='chatComposer')return;
    event.preventDefault();
    const input=document.getElementById('chatMessageInput'),fileInput=document.getElementById('chatFileInput');
    bmSendChatMessage(input?.value||'',Array.from(fileInput?.files||[]));
  });
  workspace?.addEventListener('change',event=>{
    if(event.target.id==='chatFileInput'){const files=Array.from(event.target.files||[]);const names=document.getElementById('chatFileNames');if(names)names.textContent=files.map(file=>file.name+' ('+bmChatBytes(file.size)+')').join(', ');bmRenderChatFilePreview();}
  });
  workspace?.addEventListener('keydown',event=>{
    if(event.target.id!=='chatMessageInput'||event.isComposing||event.key!=='Enter'||event.shiftKey)return;
    event.preventDefault();
    const input=event.target,fileInput=document.getElementById('chatFileInput');
    bmSendChatMessage(input.value,Array.from(fileInput?.files||[]));
  });
  workspace?.addEventListener('paste',event=>{
    if(event.target.id!=='chatMessageInput')return;
    const items=Array.from(event.clipboardData?.items||[]),images=items.filter(item=>item.kind==='file'&&item.type.startsWith('image/')).map(item=>item.getAsFile()).filter(Boolean);
    if(!images.length)return;
    const input=document.getElementById('chatFileInput');if(!input)return;
    event.preventDefault();
    try{const transfer=new DataTransfer();Array.from(input.files||[]).forEach(file=>transfer.items.add(file));images.forEach((file,index)=>{const ext=(file.type.split('/')[1]||'png').replace('jpeg','jpg');transfer.items.add(new File([file],'pasted-image-'+Date.now()+'-'+(index+1)+'.'+ext,{type:file.type,lastModified:Date.now()}));});input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));showToast(images.length===1?'Изображение добавлено к сообщению.':'Изображения добавлены к сообщению.','success');}catch(error){showToast('Не удалось вставить изображение. Используйте кнопку «＋ Файл».','error');}
  });
  workspace?.addEventListener('click',async event=>{
    const removeDraft=event.target.closest('[data-chat-remove-file]');if(removeDraft){bmRemoveChatDraftFile(Number(removeDraft.dataset.chatRemoveFile));return;}
    const confirm=event.target.closest('[data-chat-confirm]'),check=event.target.closest('[data-chat-check-payment]'),voice=event.target.closest('#chatVoiceBtn'),download=event.target.closest('[data-chat-download-url]'),edit=event.target.closest('[data-chat-edit]'),remove=event.target.closest('[data-chat-delete]'),forward=event.target.closest('[data-chat-forward]'),rename=event.target.closest('[data-chat-rename]');
    if(confirm){bmConfirmEscrowSide(confirm.dataset.chatConfirm);return;}
    if(check){bmCheckEscrowPayment();return;}
    if(voice){bmToggleVoiceRecording(voice);return;}
    if(rename){const chat=bmEscrowChatState.chats.find(item=>item.id===bmEscrowChatState.activeId);if(!chat||chat.kind==='support')return;const title=window.prompt('Новое название чата:',chat.title||'');if(title===null)return;try{await apiRequest('/api/chats/'+encodeURIComponent(chat.id)+'/title',{method:'PATCH',body:JSON.stringify({title})});await loadChats(false);await openChatThread(chat.id,true);showToast('Название чата изменено.','success');}catch(error){showToast(error.message||'Не удалось переименовать чат.','error');}return;}
    if(edit){const message=bmEscrowChatState.messages.find(item=>Number(item.id)===Number(edit.dataset.chatEdit));if(!message)return;const value=window.prompt('Изменить сообщение:',message.body||'');if(value===null)return;try{await apiRequest('/api/chats/'+encodeURIComponent(bmEscrowChatState.activeId)+'/messages/'+message.id,{method:'PATCH',body:JSON.stringify({text:value})});await openChatThread(bmEscrowChatState.activeId,true);}catch(error){showToast(error.message||'Не удалось изменить сообщение.','error');}return;}
    if(remove){if(!window.confirm('Удалить это сообщение без возможности восстановления?'))return;try{await apiRequest('/api/chats/'+encodeURIComponent(bmEscrowChatState.activeId)+'/messages/'+remove.dataset.chatDelete,{method:'DELETE'});await openChatThread(bmEscrowChatState.activeId,true);await loadChats(false);}catch(error){showToast(error.message||'Не удалось удалить сообщение.','error');}return;}
    if(forward){const targets=(bmEscrowChatState.chats||[]).filter(item=>item.id!==bmEscrowChatState.activeId&&item.canWrite!==false);if(!targets.length){showToast('Нет других доступных чатов для пересылки.','error');return;}const choices=targets.map((item,index)=>(index+1)+'. '+item.title+(item.peerName?' — '+item.peerName:'')).join('\n');const answer=window.prompt('Переслать сообщение в чат. Введите номер:\n'+choices,'1');if(answer===null)return;const target=targets[Number(answer)-1];if(!target){showToast('Неверный номер чата.','error');return;}try{await apiRequest('/api/chats/'+encodeURIComponent(bmEscrowChatState.activeId)+'/messages/'+forward.dataset.chatForward+'/forward',{method:'POST',body:JSON.stringify({targetChatId:target.id})});showToast('Сообщение переслано.','success');}catch(error){showToast(error.message||'Не удалось переслать сообщение.','error');}return;}
    if(download){
      event.preventDefault();
      try{const blob=await bmFetchPrivateBlob(download.dataset.chatDownloadUrl),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=download.dataset.chatDownloadName||'attachment';document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),30000);}
      catch(error){showToast(error.message||'Не удалось скачать файл.','error');}
    }
  });
  document.getElementById('sellerWithdrawSubmitBtn')?.addEventListener('click',submitSellerWithdrawal);
  document.getElementById('refreshAdminWithdrawalsBtn')?.addEventListener('click',loadAdminWithdrawals);
  document.getElementById('adminWithdrawalsTableBody')?.addEventListener('click',handleAdminWithdrawalAction);
}
async function bmCreateEscrowOrder(product){
  if(!currentUser){showToast('Для покупки через эскроу войдите в аккаунт.','error');navigateTo('account');return;}
  const buyerContact=requestBuyerContact();if(!buyerContact)return;
  try{
    const result=await apiRequest('/api/orders',{method:'POST',body:JSON.stringify({type:'escrow',productId:product.id,buyerContact})});
    const order=result.order;orders.unshift(order);renderMyOrders();renderSellerOrders();
    showEscrowPayment(order,result.tonAddress||order.wallet,product);
  }catch(error){showToast(error.message||'Не удалось создать заказ эскроу.','error');}
}
function showEscrowPayment(order,tonAddress,product){
  const body=document.getElementById('modalBody');if(!body)return;
  body.innerHTML='<div class="escrow-payment-screen"><button type="button" class="btn btn-outline" id="escrowPaymentBack">← Назад</button>'+
    '<span class="right-sidebar-eyebrow">BERSERK MARKET · TON ESCROW</span><h2>Оплата с заморозкой</h2>'+
    '<p>После подтверждения TON-транзакции откроется чат. Продавец получит зачисление на баланс только после подтверждения получения с обеих сторон.</p>'+
    '<p class="escrow-custody-note">Важно: платёж поступает на TON-кошелёк владельца Berserk Market и удерживается им до завершения заказа. Это централизованный эскроу сайта, а не смарт-контракт с автоматической блокировкой средств.</p>'+
    '<div class="escrow-payment-field"><label>Сумма к оплате · TON</label><code id="escrowTonAmount">'+escapeHtml(String(order.tonAmount))+' TON</code><button type="button" class="btn btn-outline" id="escrowCopyAmount">Копировать</button></div>'+
    '<div class="escrow-payment-field"><label>Адрес владельца сайта · сеть TON</label><code id="escrowTonWallet">'+escapeHtml(tonAddress)+'</code><button type="button" class="btn btn-outline" id="escrowCopyWallet">Копировать</button></div>'+
    '<div class="escrow-payment-field"><label>Уникальный комментарий · обязателен</label><code id="escrowTonMemo">'+escapeHtml(order.memo)+'</code><button type="button" class="btn btn-outline" id="escrowCopyMemo">Копировать</button></div>'+
    '<div class="escrow-payment-warning">Отправляйте точную сумму нативной монетой TON в сети TON. Не используйте Jetton, другую сеть или иной комментарий. Платёж проверяется сервером через данные сети.</div>'+
    '<div id="escrowPaymentStatus" class="escrow-payment-status">Ожидаем поступление TON. Средства пока не считаются замороженными.</div>'+
    '<button type="button" id="escrowOpenChatBtn" class="btn btn-primary" hidden>Открыть чат заказа</button>'+
    '<button type="button" id="escrowCancelOrderBtn" class="btn btn-outline">Закрыть окно</button></div>';
  document.getElementById('escrowPaymentBack')?.addEventListener('click',()=>closeModal());
  const copy=async value=>{try{await navigator.clipboard.writeText(value);showToast('Скопировано.','success');}catch{showToast(value,'success');}};
  document.getElementById('escrowCopyAmount')?.addEventListener('click',()=>copy(String(order.tonAmount)));
  document.getElementById('escrowCopyWallet')?.addEventListener('click',()=>copy(tonAddress));
  document.getElementById('escrowCopyMemo')?.addEventListener('click',()=>copy(order.memo));
  document.getElementById('escrowCancelOrderBtn')?.addEventListener('click',()=>closeModal());
  document.getElementById('escrowOpenChatBtn')?.addEventListener('click',async()=>{closeModal();navigateTo('chats');await loadChats(false);if(order.chatId)await openChatThread(order.chatId,false);});
  startPaymentPoll(order.id,()=>{
    const status=document.getElementById('escrowPaymentStatus');if(status)status.textContent='Оплата подтверждена сетью TON. Сумма удерживается на кошельке владельца до подтверждения сделки обеими сторонами.';
    const button=document.getElementById('escrowOpenChatBtn');if(button)button.hidden=false;
    const cancel=document.getElementById('escrowCancelOrderBtn');if(cancel)cancel.textContent='Закрыть';
    loadChats(false);
    showToast('TON-платёж проверен. Чат заказа открыт.','success');
  },(tries,error)=>{
    const status=document.getElementById('escrowPaymentStatus');if(status&&error)status.textContent='Проверка '+tries+': '+error;
  });
}
function bmInstallEscrowProductActions(product){
  if(!product)return;
  const sellerId=Number(product.sellerId||0);
  if(currentUser&&sellerId===Number(currentUser.id))return;
  if(product.category==='crypto'||['stars','premium','usdt'].includes(String(product.special||'')))return;
  const hasTon=Number(product.priceTon)>0&&Number(product.price)>0;
  let button=document.getElementById('communitySellerContactBtn')||document.getElementById('aiProductBuyBtn')||document.getElementById('defaultBuyBtn');
  if(!button)return;
  const replacement=button.cloneNode(true);
  button.replaceWith(replacement);
  replacement.disabled=!hasTon;
  replacement.textContent=hasTon?'Купить через эскроу':'Эскроу недоступно: продавец не указал цену TON';
  replacement.title=hasTon?'Оплата через кошелёк владельца с заморозкой до подтверждения сторон':'Попросите продавца указать цену TON для эскроу';
  replacement.addEventListener('click',()=>{if(!hasTon){showToast('Продавец ещё не настроил цену TON для эскроу.','error');return;}bmCreateEscrowOrder(product);});
}
const bmOriginalOpenProductModal=openProductModal;
openProductModal=function(id){
  bmOriginalOpenProductModal(id);
  const product=products.find(item=>Number(item.id)===Number(id));
  if(product)bmInstallEscrowProductActions(product);
};
const bmOriginalNavigateTo=navigateTo;
navigateTo=function(page){
  if(page==='chats'&&!currentUser){showToast('Войдите в аккаунт, чтобы открыть чаты.','error');return bmOriginalNavigateTo('account');}
  const result=bmOriginalNavigateTo(page);
  if(page==='chats'){bmUpdateChatPageLabels();loadChats(false);if(!bmEscrowChatState.activeId&&bmEscrowChatState.chats[0])openChatThread(bmEscrowChatState.chats[0].id,false);}
  if(page==='admin'&&isOwnerAccount())loadAdminWithdrawals();
  return result;
};
const bmOriginalRefreshAccountUI=refreshAccountUI;
refreshAccountUI=function(){
  const result=bmOriginalRefreshAccountUI();
  bmUpdateChatPageLabels();const chatNav=document.getElementById('chatNav');if(chatNav)chatNav.hidden=!currentUser;
  if(currentUser)bmStartChatPolling();else{bmStartChatPolling();bmEscrowChatState={chats:[],activeId:'',messages:[],order:null,storageBytes:0,locked:false,loading:false};}
  return result;
};
const bmOriginalSetAccountTab=setAccountTab;
setAccountTab=function(tab){const result=bmOriginalSetAccountTab(tab);if(tab==='balance')loadAccountBalance();return result;};
const bmOriginalSetupAccount=setupAccount;
setupAccount=function(){bmOriginalSetupAccount();setupChats();};
const bmOriginalSetupAdmin=setupAdmin;
setupAdmin=function(){bmOriginalSetupAdmin();setupChats();if(isOwnerAccount())loadAdminWithdrawals();};
document.addEventListener('DOMContentLoaded',()=>{
  setupChats();
  if(currentUser)bmStartChatPolling();
});


// CSP-safe delegated actions: no inline JavaScript attributes are needed.
document.addEventListener('click', event => {
  const target = event.target instanceof Element ? event.target.closest('[data-bm-action]') : null;
  if (!target) return;
  const action = String(target.dataset.bmAction || '');
  const handler = window[action];
  if (typeof handler !== 'function') return;
  event.preventDefault();
  Promise.resolve(handler(target.dataset.bmId || '')).catch(error => {
    console.error('Berserk Market action failed:', error);
    showToast(error?.message || 'Не удалось выполнить действие.', 'error');
  });
});
document.addEventListener('error', event => {
  const target = event.target;
  if (target && target.matches && target.matches('img[data-bm-hide-on-error]')) target.style.display = 'none';
}, true);
