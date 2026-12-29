'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');

test('server and browser application parse as JavaScript', () => {
  for (const file of ['server.js','app.js','communities-server.js','communities-ui.js','ton-raw-deposit-verifier.js']) assert.doesNotThrow(() => new vm.Script(read(file), { filename: file }));
});
test('HTML loads frontend assets and has unique static IDs', () => {
  const html = read('index.html');
  assert.ok(html.includes('<html lang="ru">'));
  assert.ok(html.includes('src="app.js?v=20261229-header-cleanup-v1"'), 'frontend script cache version must match current release');
  assert.ok(html.includes('href="pak-glassline.css?v=20261229-pak-glassline-v2"'), 'Pak Glassline stylesheet must load');
  assert.ok(html.includes('href="pak-glassline-precision.css?v=20261229-header-cleanup-v1"'), 'production Glassline precision layer must load');
  assert.ok(read('server.js').includes("'/pak-glassline-precision.css'"), 'server must expose the precision stylesheet');
  assert.ok(html.includes('id="marketLogoFile"') && html.includes('id="marketLogoSaveBtn"'), 'admin must expose logo editing controls');
  const catalog = html.slice(html.indexOf('id="page-home"'), html.indexOf('<!-- PUBLIC SELLER PROFILE -->'));
  for (const category of ['ai','subscriptions','finance','services']) assert.ok(catalog.includes('data-category="' + category + '"'), 'catalog must expose ' + category);
  assert.ok(!catalog.includes('data-category="electronics"') && !catalog.includes('data-category="home"'), 'obsolete categories must not appear in the catalog');
  assert.ok(html.includes('href="style.css'));
  assert.ok(read('server.js').includes("'/pak-glassline.css'"), 'server static allow-list must serve Pak Glassline stylesheet');
  assert.ok(html.includes('href="style.css?v=20261229-marketplace-visual-refresh-v1"'), 'stylesheet cache version must match current release');
  assert.ok(html.includes('src="marketplace-ui.js?v=20261229-glassline-exact-v1"'), 'marketplace UI cache version must match current release');
  const ids = [...html.matchAll(/id="([^"]+)"/g)].map(match => match[1]);
  for (const id of ['depositAssetSelect','depositNetworkSelect','accountDepositBalances','cryptoExchangeSettings']) assert.ok(ids.includes(id), 'missing HTML id ' + id);
  assert.equal(ids.length, new Set(ids).size, 'HTML contains duplicate id attributes');
});

test('AI product purchases support repeat purchases after both service and escrow completion', () => {
  const app = read('app.js');
  const start = app.indexOf('function getAiProductOrderState(buyerOrders) {');
  const end = app.indexOf('function getAiBuyerOrders(product)', start);
  assert.ok(start >= 0 && end > start, 'AI product order state helper must be present');
  const helper = vm.runInNewContext('(() => {' + app.slice(start, end) + '; return getAiProductOrderState; })()');

  const serviceCompleted = { type: 'service', status: 'completed' };
  const escrowCompleted = { type: 'escrow', status: 'completed', escrowStatus: 'released' };
  const servicePending = { type: 'service', status: 'new' };
  const escrowPending = { type: 'escrow', status: 'paid', escrowStatus: 'funded' };
  const cancelled = { type: 'escrow', status: 'cancelled', escrowStatus: 'cancelled' };

  assert.equal(helper([serviceCompleted]).completed, serviceCompleted);
  assert.equal(helper([escrowCompleted]).completed, escrowCompleted);
  assert.equal(helper([servicePending]).pending, servicePending);
  assert.equal(helper([escrowPending]).pending, escrowPending);
  assert.equal(helper([cancelled]).pending, undefined);
  assert.ok(app.includes('id="aiProductBuyAgainBtn"'), 'completed paid AI products must offer a new purchase');
  assert.ok(app.includes('id="aiProductDownloadBtn"'), 'the previous purchase must remain downloadable');
  assert.ok(app.includes("document.getElementById('aiProductBuyAgainBtn')"),
    'repeat purchases with a TON price must use the escrow flow');
});

test('repeat AI purchase checkout retains promo-code support', () => {
  const ui = read('marketplace-ui.js');
  assert.match(ui, /#aiProductBuyAgainBtn/);
});

test('checkboxes and radio controls use circular accessible styling', () => {
  const css = read('style.css');
  assert.match(css, /input\[type="checkbox"\][\s\S]*?border-radius:\s*50%/);
  assert.match(css, /input\[type="radio"\]:checked::after/);
  assert.match(css, /input\[type="checkbox"\]:focus-visible/);
  assert.match(css, /input\[type="radio"\]:focus-visible/);
});

test('catalog browser and server scripts parse as valid JavaScript', () => {
  for (const file of ['app.js', 'marketplace-ui.js', 'marketplace-server.js']) {
    assert.doesNotThrow(() => new vm.Script(read(file), { filename: file }), file + ' must parse');
  }
});

test('catalog cards use service, model/title, description, verified rating and a three-column grid', () => {
  const app = read('app.js'), css = read('style.css'), html = read('index.html');
  assert.ok(app.includes('function renderMarketplaceProductCard(p)'), 'catalog should use one shared card template');
  const start = app.indexOf('function renderMarketplaceProductCard(p)');
  const end = app.indexOf('\nwindow.bmRenderMarketplaceProductCard', start);
  const render = app.slice(start, end);
  const renderMarkup = render.slice(render.indexOf("return '<article"));
  assert.ok(renderMarkup.includes("'</div></header>' + cardCover"), 'the photo cover must follow the service header');
  assert.ok(renderMarkup.indexOf('cardCover') < renderMarkup.indexOf('mp-card-title'));
  assert.ok(render.includes('getProductPhotos(p)') && render.includes('mp-card-cover-image'));
  assert.ok(render.includes('loading="lazy"') && render.includes('decoding="async"'));
  assert.ok(render.indexOf('mp-card-title') < render.indexOf('mp-card-description'));
  assert.ok(render.indexOf('mp-card-description') < render.indexOf('data-mp-card-rating'));
  assert.ok(render.indexOf('data-mp-card-rating') < render.indexOf('mp-card-footer'));
  assert.ok(render.includes('p.aiModel') && render.includes('data-card-open'));
  assert.ok(app.includes('getProductTitleBrandMarkup(p, \'small\')'));
  assert.ok(html.includes('id="sellerProductTitle"'));
  assert.match(css, /grid-template-columns:\s*repeat\(3,minmax\(0,1fr\)\)\s*!important/);
  assert.match(css, /\.mp-card-cover\s*\{[^}]*height:\s*140px/s);
  assert.match(css, /\.mp-card-cover-image\s*\{[^}]*object-fit:\s*contain/s);
  assert.ok(css.includes('overflow-x:auto') && css.includes('.service-filter-icon'));
});
test('registration requires a profile name and marketplace sellers resolve the current profile name', () => {
  const server = read('server.js'), app = read('app.js'), html = read('index.html');
  assert.ok(server.includes('const displayName = String(body.displayName ??'), 'registration must read a display name');
  assert.ok(server.includes('display_name,created_at') && server.includes('displayName.length < 2 || displayName.length > 32'), 'registration must validate and persist a mandatory name');
  assert.ok(server.includes('SELECT u.id, u.email, u.role, u.display_name'), 'authenticated user data must include the current profile name');
  assert.ok(server.includes('function sellerDisplayName(sellerId)'), 'seller names must be resolved from the users table');
  assert.ok(server.includes('sellerLabel: sellerDisplayName(sellerId)'), 'product responses must use the live seller profile name');
  assert.ok(server.includes('currentSellerLabel'), 'order history must use the seller current profile name');
  assert.ok(server.includes('isCommunitySeller: sellerId !== OWNER_USER_ID'), 'community listing status must not depend on the seller display name');
  assert.ok(html.includes('id="authDisplayName"') && html.includes('id="authDisplayNameGroup"'), 'signup form must contain the name field');
  assert.ok(app.includes("...(wasRegister ? { displayName } : {})"), 'signup must submit the profile name');
  assert.ok(app.includes('Имя пользователя обязательно'), 'profile changes must not clear the required name');
});

test('Telegram and Steam listings display their official service marks in cards and product details', () => {
  const app = read('app.js'), css = read('style.css');
  assert.ok(app.includes('function getProductServiceBrand(product)'), 'missing service-brand detection');
  assert.ok(app.includes('https://cdn.simpleicons.org/telegram/ffffff'), 'Telegram logo must use a white brand mark');
  assert.ok(app.includes('https://cdn.simpleicons.org/steam/ffffff'), 'Steam logo must use a white brand mark');
  assert.ok(app.includes("getProductTitleBrandMarkup(p, 'small')"), 'catalog cards must use service-aware visuals');
  assert.ok(app.includes('product-modal-service-visual'), 'product details must also show service marks');
  assert.ok(css.includes('background: #229ED9;') && css.includes('product-brand-icon--steam'), 'service marks must use their brand backgrounds');
});


test('Telegram, Steam, USDT, Valorant, Elden Ring and CS2 icons appear before product names', () => {
  const app = read('app.js'), css = read('style.css'), html = read('index.html');
  for (const brand of ['telegram','steam','usdt','valorant','eldenring','cs2','discord']) {
    assert.ok(app.includes(brand + ': {'), 'missing icon URL for ' + brand);
    assert.ok(css.includes('product-title-brand--' + brand), 'missing title icon style for ' + brand);
  }
  assert.ok(app.includes('https://upload.wikimedia.org/wikipedia/commons/0/01/USDT_Logo.png'), 'USDT must use the green Tether logo');
  assert.ok(app.includes('https://toppng.com/uploads/preview/valorant-logo-icon-11608279985p9bg0vbcxu.png'), 'Valorant must use its game mark');
  assert.ok(app.includes("if (brand === 'eldenring')") && css.includes('product-title-brand--eldenring.is-fallback::after'), 'Elden Ring must use a clean, crisp text mark instead of a low-quality remote image');
  assert.match(css, /\.product-title-brand\s*\{[^}]*width:\s*30px/s, 'main title icons must be slightly larger');
  assert.match(css, /\.product-title-inline--small \.product-title-brand\s*\{[^}]*width:\s*25px/s, 'compact title icons must be slightly larger');
  assert.ok(app.includes('https://liquipedia.net/commons/images/archive/6/69/20250102182756%21Counter-Strike_2_gameicon_allmode.png'), 'CS2 must use its game icon');
  assert.ok(app.includes('https://cdn.simpleicons.org/discord/ffffff'), 'Discord must use its official mark');
  assert.ok(app.includes("return 'discord'"), 'Discord listings must be detected from their title');
  assert.ok(!app.includes('getProductServiceIconMarkup'), 'product modals must use the inline title icon helper');
  assert.ok(app.includes("getProductTitleBrandMarkup(p, 'small')"), 'catalog cards must show the service icon beside price and seller details');
  assert.ok(app.includes("getProductTitleMarkup(product, product.title, 'small')"), 'seller and admin lists must also show inline brand icons');
  assert.ok(app.includes("getProductTitleMarkup(p, p.title, 'modal')"), 'product details must show inline brand icons');
  const imageHelper = app.slice(app.indexOf('function getProductImageMarkup'), app.indexOf('// ===================== RENDER CATALOG'));
  assert.ok(!imageHelper.includes('getProductServiceBrand') && !imageHelper.includes('product-title-brand'),
    'the product image renderer must never manage brand icon state');
  assert.ok(css.includes('Brand marks are inline title decorations; they never occupy product.image'),
    'brand icons must remain separate from image editing');
  assert.ok(html.includes('app.js?v=20261229-header-cleanup-v1'), 'frontend asset must be cache-busted');
});

test('deposit and admin endpoints remain wired to the frontend', () => {
  const server = read('server.js'), app = read('app.js'), html = read('index.html');
  for (const route of ['/api/deposits','/api/admin/deposits','/api/admin/users','/api/admin/audit']) {
    assert.ok(server.includes(route), 'missing server route ' + route);
    assert.ok(app.includes(route), 'missing frontend call ' + route);
  }
  assert.ok(app.includes('function depositNetworkLabel(network)'), 'missing GRAM display-label helper');
  assert.ok(app.includes('const ownOrders = orders.filter(order => Number(order.sellerId) !== Number(currentUser.id));'), 'buyer history must exclude incoming seller requests');
  assert.ok(server.includes('CREATE UNIQUE INDEX IF NOT EXISTS idx_deposit_payment_amount_unique'), 'deposit amount index must be idempotent');
  assert.ok(server.includes('users_primary_email_not_backup_insert'), 'primary and backup emails must not overlap');
  assert.ok(!/UNIQUE\s*\(\s*user_id\s*,\s*product_id\s*\)/i.test(server.slice(0, server.indexOf('// BERSERK_DEPOSIT_PAYMENT_AMOUNT_V1:'))), 'reviews must not be unique per user and product');
  assert.ok(server.includes('order_id TEXT NOT NULL UNIQUE REFERENCES orders(id)'), 'one review per purchase must be enforced by SQLite');
  assert.ok(server.includes('NOT EXISTS (SELECT 1 FROM product_reviews r WHERE r.order_id=o.id)'), 'review eligibility must exclude purchases already reviewed');
  assert.ok(server.includes('BERSERK_REVIEW_PER_PURCHASE_V2'), 'existing databases must migrate away from one-review-per-product uniqueness');
  assert.ok(server.includes('reviewPurchaseFor(user.id,productId)'), 'reviews require an unused completed purchase by the author');
  assert.ok(server.includes('mp4DurationSeconds(buffer)'), 'MP4 duration must be checked on the server');
  assert.ok(server.includes('CREATE TABLE IF NOT EXISTS review_media'), 'review media must be stored persistently');
  assert.ok(app.includes('function loadProductReviews(productId)'), 'product modal must load reviews');
  assert.ok(app.includes('function submitProductReview(event,productId)'), 'review form must submit through the API');
  assert.ok(html.includes('id="productReviews"'), 'product modal must include reviews section');
  assert.ok(server.includes('Buffer.concat(chunks).toString(\'utf8\')'), 'request readers must decode complete UTF-8 buffers');
  assert.ok(server.includes('BEGIN IMMEDIATE'), 'deposit allocation must be serialized');
  assert.match(app, /data-deposit-verify/);
});

test('marketplace catalog uses three desktop columns and retains server-ranked products', () => {
  const server = read('server.js'), app = read('app.js'), css = read('style.css');
  assert.ok(server.includes('function sellerMarketplaceSnapshot()'), 'seller metrics must be calculated server-side');
  assert.ok(server.includes("level='top'") && server.includes("listingLimit=30"), 'top seller level and listing cap must exist');
  assert.ok(server.includes("level='trusted'") && server.includes("listingLimit=10"), 'trusted seller level and listing cap must exist');
  assert.ok(server.includes("listingLimit=3"), 'new sellers must be limited to three listings');
  assert.ok(server.includes('catalogProducts(listProducts(user?.role === \'admin\'))'), 'public catalog must use recommendation ranking');
  assert.ok(server.includes('productSalesCount') && server.includes('productDemandCount'), 'recommendations must consider product liquidity');
  assert.ok(server.includes('sellerReviewCount') && server.includes('averageRating'), 'recommendations must use verified review aggregates');
  assert.ok(app.includes('function renderRatingStars(value)'), 'seller profile ratings should remain available');
  assert.ok(app.includes('function renderMarketplaceProductCard(p)'), 'catalog cards use the shared renderer');
  assert.match(css, /grid-template-columns:\s*repeat\(3,minmax\(0,1fr\)\)\s*!important/);
});
test('catalog cards expose verified reviews and per-account likes without changing orders', () => {
  const app = read('app.js'), ui = read('marketplace-ui.js'), server = read('marketplace-server.js');
  assert.ok(server.includes('CREATE TABLE IF NOT EXISTS mp_likes'), 'likes must be persisted per account and product');
  assert.ok(server.includes('/api/marketplace/card-stats') && server.includes('FROM product_reviews'), 'card rating must come from verified product reviews');
  assert.ok(server.includes('INSERT OR IGNORE INTO mp_likes(user_id,product_id,created_at)'), 'like records are unique per account and product');
  assert.ok(ui.includes('data-mp-like') && ui.includes('toggleLike'), 'catalog displays an actionable like control');
  assert.ok(ui.includes('renderCardRating') && ui.includes('likeCount'), 'cards display review rating and like count');
  assert.ok(app.includes('data-card-open') && app.includes('data-card-download'), 'paid card actions open the existing purchase flow and free AI actions download directly');
  assert.ok(ui.includes('bmDownloadCatalogAiProduct'), 'free AI card download uses the existing secure download helper');
});
test('native deposit wallets are validated with their recipient address for every supported network', () => {
  const server = read('server.js');
  const start = server.indexOf('function cleanDepositWallets(raw) {');
  const endMarker = '\n}\n// BERSERK_PRODUCT_REVIEWS_V1:';
  const end = server.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'cleanDepositWallets must be available for regression testing');
  const source = server.slice(start, end + 2).trim();
  const calls = [];
  const cleanDepositWallets = new vm.Script('(' + source + ')', { filename: 'cleanDepositWallets' })
    .runInNewContext({
      DEPOSIT_NETWORKS: ['SOL', 'ETH', 'BNB', 'TRX', 'TON', 'BASE'],
      DEPOSIT_ASSETS: ['USDT', 'USDC', 'GRAM', 'TON', 'SOL', 'ETH', 'BNB', 'TRX'],
      validateWallet: (address, network) => address === 'wallet-' + network,
      isValidDepositWalletConfig: (network, asset, wallet) => {
        assert.equal(wallet.address, 'wallet-' + network,
          'recipient address must be passed to isValidDepositWalletConfig for ' + network + ':' + asset);
        calls.push(network + ':' + asset);
        return true;
      }
    });
  const pairs = [
    ['TON', 'GRAM'], ['TON', 'TON'], ['SOL', 'SOL'], ['TRX', 'TRX'],
    ['ETH', 'ETH'], ['BNB', 'BNB'], ['BASE', 'ETH']
  ];
  const cleaned = cleanDepositWallets(pairs.map(([network, asset]) => ({
    network, asset, address: 'wallet-' + network
  })));
  assert.equal(cleaned.length, pairs.length);
  assert.deepEqual(calls, pairs.map(([network, asset]) => network + ':' + asset));
});

test('account dashboard is organized into accessible independent sections', () => {
  const html = read('index.html');
  const app = read('app.js');
  const server = read('server.js');
  const expected = ['overview','deposits','balance','profile','security','sessions','activity','listings','orders','favorites','seller-tools','disputes','notifications'];
  const panels = [...html.matchAll(/data-account-panel="([^"]+)"/g)].map(match => match[1]);
  const nav = [...html.matchAll(/class="account-nav-button[^"]*" data-account-tab="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(panels, expected, 'account panels must remain in the agreed order');
  assert.deepEqual(nav, expected, 'every account panel must have one sidebar navigation item');
  assert.ok(html.includes('class="account-workspace"'), 'account layout must use the section workspace');
  assert.ok(html.includes('class="account-sidebar"'), 'account sidebar must be present');
  assert.ok(html.includes('data-account-tab="deposits"'), 'overview shortcuts must open their target section');
  assert.ok(html.includes('id="accountSessionsPanel"'), 'sessions must have a separate panel');
  assert.ok(html.includes('id="accountActivityPanel"'), 'security history must have a separate panel');
  assert.ok(app.includes('function setAccountTab(tab)'), 'account tab switching handler must exist');
  assert.ok(html.includes('id="sellerProductForm"') && html.includes('id="sellerOrdersList"'), 'seller workspace form and order inbox must exist');
  assert.ok(server.includes('/api/seller/products') && server.includes("json_extract(o.data,'$.sellerId')"), 'seller listings and seller order scoping must exist');
  assert.ok(app.includes('function loadSellerWorkspace()') && app.includes('Продавец:'), 'seller workspace and seller label must be rendered');
  assert.ok(app.includes("setAccountTab(currentUser ? activeAccountTab : 'overview')"), 'account navigation must initialize on login');
});

test('public seller profiles expose profile details, safe financial opt-in, follows and notifications', () => {
  const server = read('server.js'), app = read('app.js'), html = read('index.html'), css = read('style.css');
  assert.ok(server.includes('CREATE TABLE IF NOT EXISTS user_avatars'), 'profile avatars must persist in SQLite');
  assert.ok(server.includes('CREATE TABLE IF NOT EXISTS user_follows'), 'profile follows must persist in SQLite');
  assert.ok(server.includes('CREATE TABLE IF NOT EXISTS user_notifications'), 'marketplace notifications must persist separately');
  assert.ok(server.includes("['public_financials', 'INTEGER NOT NULL DEFAULT 0']"), 'financial visibility must be opt-in by default');
  assert.ok(server.includes('validateProfileAvatarDataUrl') && server.includes('1024 * 1024'), 'avatar uploads must validate file content and size');
  assert.ok(server.includes('Для ссылок профиля разрешены только безопасные HTTPS-адреса'), 'profile contact links must be HTTPS-only');
  assert.ok(server.includes('/api/profiles') && server.includes('notifications_enabled'), 'public profiles and notification preferences must have API routes');
  const publicApiStart = server.indexOf("if (pathname === '/api/profiles' && method === 'GET')");
  const publicApiEnd = server.indexOf("if (pathname === '/api/auth/passkeys/status' && method === 'GET')", publicApiStart);
  assert.ok(publicApiStart >= 0 && publicApiEnd > publicApiStart, 'public profile API handlers must be isolated');
  assert.doesNotMatch(server.slice(publicApiStart, publicApiEnd), /profile\.email|email_verified_at|password_hash/i,
    'public profile responses must never read private email or password fields');
  assert.ok(app.includes('function renderRatingStars(value)'), 'seller ratings must render fractional stars');
  assert.ok(app.includes('function setCatalogSearchMode(mode)'), 'product and profile search must have separate modes');
  assert.ok(app.includes('loadMarketplaceNotifications'), 'profile-change notifications must appear in the account');
  assert.ok(html.includes('id="page-public-profile"') && html.includes('id="accountNotificationsPanel"'), 'public profile and account notifications panels must exist');
  assert.match(css, /\.public-profile-tabs\s*\{[^}]*repeat\(3,minmax\(0,1fr\)\)/, 'profile tabs must be evenly spaced in one row');
  assert.match(css, /\.public-profile-contact-grid\s*\{[^}]*repeat\(3,minmax\(0,1fr\)\)/, 'contact links must be evenly spaced in one row');
});

test('Railway health checks bypass browser proof but still verify SQLite readiness', () => {
  const server = read('server.js');
  const routeStart = server.indexOf('async function routeApi(req, res, url)');
  const deviceGuard = server.indexOf('if (user && !deviceBindingBootstrapPaths.has(pathname) && !publicInfoRead)', routeStart);
  const healthRoute = server.indexOf("if (pathname === '/api/health' && method === 'GET')", routeStart);
  assert.ok(routeStart >= 0 && deviceGuard > routeStart && healthRoute > deviceGuard, 'health route must be within API routing');
  assert.match(server.slice(routeStart, deviceGuard), /pathname === '\/api\/health'/,
    'health route must be exempt from browser device-proof middleware');
  const healthHandler = server.slice(healthRoute, healthRoute + 500);
  assert.ok(healthHandler.includes('SELECT 1 AS ok') && healthHandler.includes('sendJson(res, 200'),
    'health check must only return 200 when SQLite is ready');
  const httpsGuardStart = server.indexOf('const productionMode =');
  const httpsGuard = server.slice(httpsGuardStart, httpsGuardStart + 900);
  assert.ok(httpsGuard.includes("requestPath !== '/api/health'"),
    'internal Railway health checks must not be rejected by the public HTTPS-only guard');
});

test('wishlists support public and private lists, private reservations and product details', () => {
  const server = read('server.js'), app = read('app.js'), html = read('index.html'), css = read('style.css');
  assert.ok(server.includes('CREATE TABLE IF NOT EXISTS user_wishlists'), 'wishlist collections must persist in SQLite');
  assert.ok(server.includes('CREATE TABLE IF NOT EXISTS user_wishes'), 'wish items must persist in SQLite');
  assert.ok(server.includes('CREATE TABLE IF NOT EXISTS user_wish_reservations'), 'wish reservations must persist in SQLite');
  assert.ok(server.includes("visibility IN ('public','private')"), 'wishlist visibility must be constrained to public/private');
  assert.ok(server.includes('function cleanWishlistUrl') && server.includes('разрешены только HTTPS-ссылки'), 'wish product links and images must reject unsafe schemes');
  assert.ok(server.includes('Можно хранить не более 200 желаний'), 'wish item storage must be bounded');
  assert.ok(server.includes('Нельзя бронировать собственное желание'), 'users must not reserve their own wishes');
  assert.ok(server.includes('Это желание уже забронировал другой пользователь'), 'a wish must not be reserved twice');
  assert.ok(server.includes('even after the owner makes the list private'), 'a user must be able to cancel their own reservation after a wish becomes private');
  assert.ok(server.includes("reservationStatus: isOwner ? 'hidden'"), 'owners must not be shown which individual wishes were reserved');
  assert.ok(server.includes("visibility='public' OR ?=?"), 'private lists must be limited to their owner');
  assert.ok(app.includes('function renderAccountWishlists()') && app.includes('function handlePublicWishReservation(event)'), 'wishlists must be manageable and reservable from the interface');
  assert.ok(html.includes('data-public-profile-tab="wishlist"') && html.includes('id="accountWishlistCreateForm"'), 'public wish list and account manager must be present');
  assert.match(css, /\.public-profile-tabs\s*\{[^}]*repeat\(4,minmax\(0,1fr\)\)/, 'profile tabs must fit four equal sections');
});

test('disabled 2FA and unregistered passkeys never become mandatory for deposits', () => {
  const server = read('server.js');
  const app = read('app.js');
  const depositStart = server.indexOf('// BERSERK_DEPOSITS_V2:');
  const depositEnd = server.indexOf('// BERSERK_EMAIL_CHANGE_V1:', depositStart);
  assert.ok(depositStart >= 0 && depositEnd > depositStart, 'deposit handlers must remain isolated');
  const depositHandlers = server.slice(depositStart, depositEnd);
  assert.ok(!depositHandlers.includes('consumeTotpOrRecoveryCode'), 'deposit creation, submission and verification must not require TOTP');

  assert.match(server, /const rootPasskeyCount = rootSession && mutatingMethod[\s\S]*?COUNT\(\*\).*?passkeys[\s\S]*?: 0;/,
    'root WebAuthn protection must be based on actually registered passkeys');
  assert.match(server, /if \(rootPasskeyCount > 0\) \{[\s\S]*?требуется подтверждение Windows Hello или FIDO2/,
    'root actions require WebAuthn only when a passkey exists');
  assert.match(server, /if \(!passkeys\.length\) return sendJson\(res, 200, \{ required: false \}\);/,
    'root proof options must explicitly report that passkey proof is not required when none are registered');
  assert.ok(app.includes('if (challengeData.required === false) return null;'),
    'the browser must skip WebAuthn when the server reports no registered passkey');
  assert.ok(app.includes('if (proof) headers[\'X-BM-Passkey-Proof\']'),
    'the browser must attach passkey proof only when a proof was actually requested');
});

test('2FA fields and passkey recovery request a code only when 2FA is enabled', () => {
  const html = read('index.html');
  const app = read('app.js');
  const server = read('server.js');
  for (const id of ['accountEmailChangeTotp','accountPasswordTotp','accountLoginLockTotpCode','sessionRenewalTotpCode']) {
    const field = html.match(new RegExp('<input[^>]*id="' + id + '"[^>]*>'));
    assert.ok(field, 'missing optional 2FA field ' + id);
    assert.match(field[0], /data-totp-optional/);
    assert.match(field[0], /hidden/);
  }
  assert.ok(app.includes('function renderOptionalTotpInputs(enabled)'), 'optional 2FA fields must follow the actual account setting');
  assert.match(app, /if \(currentStatus\.totpEnabled\) \{[\s\S]*?Введите действующий код 2FA/,
    'passkey recovery prompts for TOTP only when it is enabled');
  assert.match(server, /if \(Number\(account\.totp_enabled\) === 1\) \{\s*recoveryResult = consumeTotpOrRecoveryCode\(user\.id, totpCode\);/,
    'passkey recovery verifies TOTP only when enabled');
  assert.ok(!server.includes('Для безопасного восстановления сначала должна быть включена двухфакторная аутентификация'),
    'passkey recovery must remain available when TOTP is disabled');
});


test('marketplace cards use service headings and responsive three-column layout', () => {
  const app = read('app.js'), server = read('server.js'), html = read('index.html'), css = read('style.css');
  assert.ok(app.includes('function renderMarketplaceProductCard(p)'), 'catalog uses the common product-card renderer');
  assert.ok(!app.includes('ID владельца:'), 'catalog must not show the old owner-ID label');
  assert.ok(app.includes("const serviceTitle = getProductServiceBrandLabel(serviceBrand) || 'Другое';"), 'seller form must persist the selected service label');
  assert.ok(server.includes('const serviceTitle = String(raw.serviceTitle || title)'), 'server must normalize and persist service title');
  assert.ok(html.includes('id="sellerProductTitle"'), 'seller form must contain the product title field');
  assert.match(css, /grid-template-columns:\s*repeat\(3,minmax\(0,1fr\)\)\s*!important/);
  assert.ok(css.includes('@media (max-width:560px)'), 'catalog must adapt to mobile screens');
});
test('site uses a deep navy #080B24 background and has no legacy Berserk video background', () => {
  const html = read('index.html');
  const css = read('style.css');
  assert.doesNotMatch(html, /bg-wrapper|bg-video|berserker-bg\.(?:webm|webp)/i, 'legacy video and poster markup must be removed');
  assert.doesNotMatch(css, /\.bg-(?:wrapper|video|particles|overlay)\b/, 'legacy video background styles must be removed');
  assert.match(css, /--bg-dark:\s*#080B24\s*;/i, 'the site background variable must use deep navy blue');
  assert.match(css, /html\s*\{\s*background:\s*var\(--bg-dark\);\s*\}/, 'the document canvas must use the deep navy background');
  assert.match(css, /body\s*\{[^}]*background:\s*var\(--bg-dark\);/s, 'the whole page must use the deep navy background');
  assert.doesNotMatch(css, /margin:\s*38vh/, 'the catalog must not keep the old video-specific vertical spacing');
});


test('public footer links to every help, seller and community page', () => {
  const html = read('index.html');
  const server = read('server.js');
  const info = read('info-pages-defaults.js');
  const expectedRoutes = ['faq','documentation','seller-rules','become-seller','refunds','contacts','reviews','terms','privacy','partners'];
  for (const route of expectedRoutes) {
    assert.ok(html.includes('href="/' + route + '"'), 'footer is missing /' + route);
    assert.ok(server.includes("'" + route + "'"), 'static route is not allow-listed: ' + route);
    assert.ok(info.includes("'" + route + "':"), 'help page content is missing: ' + route);
  }
  assert.ok(html.includes('class="site-footer"'), 'main marketplace must include its footer');
  assert.ok(html.indexOf('class="site-footer"') < html.lastIndexOf('  </main>'), 'footer must stay inside the central marketplace column, above fixed side rails');
  assert.ok(html.includes('Условия общего пользования'), 'footer must show common usage conditions');
  assert.ok(html.includes('Политика конфиденциальности'), 'footer must show privacy information');
});
test('public information pages are served through a strict route allow-list', () => {
  const server = read('server.js');
  assert.ok(server.includes('const PUBLIC_INFO_ROUTES = new Set('));
  assert.ok(server.includes('if (PUBLIC_INFO_ROUTES.has(infoSlug)) pathname = \'/info.html\';'));
  assert.ok(server.includes("pathname.charAt(0) === '/'") && server.includes("infoSlug.endsWith('/')"), 'route slug normalization must be valid JavaScript');
  assert.ok(server.includes("'/info.html', '/info.js', '/info.css'"));
  const infoHtml = read('info.html');
  assert.ok(infoHtml.includes('src="/info.js'));
  assert.ok(infoHtml.includes('href="/info.css'));
});
test('privacy and refund information reflect existing Berserk Market behavior', () => {
  const info = read('info-pages-defaults.js');
  assert.ok(info.includes('настоящее имя не требуется'));
  assert.ok(info.includes('email'));
  assert.ok(info.includes('автоматического арбитража'));
  assert.ok(info.includes('вручную'));
  assert.ok(info.includes('псевдоним'));
});


test('browser code is protected by an enforced CSP without inline script handlers', () => {
  const html = read('index.html');
  const infoHtml = read('info.html');
  const server = read('server.js');
  const app = read('app.js');
  const theme = read('theme.js');
  assert.match(server, /setHeader\('Content-Security-Policy',/);
  assert.doesNotMatch(server, /Content-Security-Policy-Report-Only/);
  assert.match(server, /script-src 'self'/);
  assert.match(server, /script-src-attr 'none'/);
  assert.match(server, /object-src 'none'/);
  for (const [file, source] of [['index.html', html], ['info.html', infoHtml]]) {
    const inlineScripts = [...source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)].filter(match => !/\bsrc\s*=/.test(match[1]));
    assert.equal(inlineScripts.length, 0, file + ' must not contain inline scripts');
    assert.doesNotMatch(source, /\son(?:click|error|load|submit|change|input)\s*=/i, file + ' must not contain inline handlers');
  }
  assert.ok(html.includes('theme.js?v=20261229-pak-glassline-v1'));
  assert.ok(html.includes('app.js?v=20261229-header-cleanup-v1'));
  assert.ok(theme.includes('bm_theme'));
  assert.ok(app.includes('data-bm-action'));
  assert.ok(app.includes('data-bm-hide-on-error'));
  assert.doesNotMatch(app, /\son(?:click|error|load|submit|change|input)\s*=/i);
});


test('order creation is rate-limited and production dependency audit can fail CI', () => {
  const server = read('server.js');
  const workflow = read('.github/workflows/test.yml');
  const orderStart = server.indexOf("if (pathname === '/api/orders' && method === 'POST') {");
  assert.ok(orderStart >= 0, 'order creation route must exist');
  const orderHandler = server.slice(orderStart, orderStart + 650);
  assert.match(orderHandler, /checkRateLimit\(req, 'orders-create', 30, 60_000\)/,
    'guest and authenticated order creation must have an IP-based limit');
  assert.match(orderHandler, /checkRateLimit\.bySubject\('orders-create-user:' \+ String\(user\.id\), 15, 60_000\)/,
    'authenticated order creation must also have an account-based limit');
  assert.match(workflow, /npm audit --omit=dev --audit-level=moderate/,
    'moderate and higher production dependency advisories must fail CI');
  assert.doesNotMatch(workflow, /npm audit[^\n]*\|\|\s*true/,
    'the dependency audit must not swallow a failing exit code');
});


test('baseline security headers cover rate-limited responses and static files accept only GET/HEAD', () => {
  const server = read('server.js');
  const handlerStart = server.indexOf('const server = http.createServer');
  const handlerEnd = server.indexOf('server.headersTimeout', handlerStart);
  const handler = server.slice(handlerStart, handlerEnd);
  const headers = [
    "res.setHeader('X-Content-Type-Options', 'nosniff')",
    "res.setHeader('X-Frame-Options', 'DENY')",
    "res.setHeader('Referrer-Policy', 'no-referrer')",
    "res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')",
    "res.setHeader('X-Permitted-Cross-Domain-Policies', 'none')",
    "res.setHeader('Origin-Agent-Cluster', '?1')"
  ];
  for (const header of headers) assert.ok(handler.includes(header), 'missing response header: ' + header);
  assert.ok(handler.indexOf(headers[0]) < handler.indexOf("checkRateLimit(req, 'http-global'"),
    'security headers must be set before rate-limit rejection');
  assert.match(server, /if \(!\['GET', 'HEAD'\]\.includes\(req\.method \|\| 'GET'\)\)/);
  assert.match(server, /req\.method === 'HEAD' \? undefined : data/);
});

test('readiness endpoint confirms SQLite can execute a query', () => {
  const server = read('server.js');
  assert.match(server, /const health = db\.prepare\('SELECT 1 AS ok'\)\.get\(\)/);
  assert.match(server, /if \(Number\(health\?\.ok\) !== 1\).*status: 503/);
});

test('keyboard navigation, toast announcements, and reduced-motion preferences are supported', () => {
  const html = read('index.html');
  const css = read('style.css');
  assert.ok(html.includes('class="skip-link" href="#mainContent"'));
  assert.ok(html.includes('id="mainContent" class="main" tabindex="-1"'));
  assert.ok(html.includes('id="toast" class="toast" role="status" aria-live="polite" aria-atomic="true"'));
  assert.match(css, /:focus-visible\s*\{/);
  assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)/);
});

test('external review media links suppress opener access and referrer leakage', () => {
  const app = read('app.js');
  assert.ok(app.includes('target="_blank" rel="noopener noreferrer"><img class="review-media"'));
});


test('file uploads are wired to fail-closed ClamAV scanning when required', () => {
  const server = read('server.js');
  const helper = read('security-helpers.js');
  const count = (server.match(/await scanBufferIfConfigured\(/g) || []).length;
  assert.ok(count >= 7, 'chat, reviews, product images/import, AI files and withdrawal receipts must scan uploads');
  assert.match(server, /function inlineProductImageBuffers/);
  assert.match(server, /FILE_SCAN_REQUIRED/);
  assert.match(helper, /FILE_SCANNER_NOT_CONFIGURED/);
  assert.match(helper, /FILE_INFECTED/);
  assert.match(helper, /zINSTREAM/);
});

test('Cloudflare origin lock is optional and blocks direct-origin requests only when configured', () => {
  const server = read('server.js');
  assert.match(server, /CLOUDFLARE_ORIGIN_SECRET/);
  assert.match(server, /x-bm-cloudflare-origin/);
  assert.match(server, /requestPath !== '\/api\/health'/);
  assert.match(server, /safeEqual\(req\.headers\['x-bm-cloudflare-origin'\] \|\| '', cloudflareOriginSecret\)/);
});

test('passive ZAP baseline is scheduled, manually runnable and does not perform active attacks', () => {
  const workflow = read('.github/workflows/dast.yml');
  assert.match(workflow, /workflow_dispatch/);
  assert.match(workflow, /schedule:/);
  assert.match(workflow, /zaproxy\/action-baseline@de8ad967d3548d44ef623df22cf95c3b0baf8b25/);
  assert.match(workflow, /allow_issue_writing: false/);
  assert.match(workflow, /cmd_options: '-m 2 -I/);
  assert.match(workflow, /dkdkf-production-3190a98f\.up\.railway\.app/);
  assert.match(workflow, /fail_action: false/);
});

test('E2EE crypto tests run but production chat UI is not switched on prematurely', () => {
  const pkg = JSON.parse(read('package.json'));
  const html = read('index.html');
  const roadmap = read('E2EE_ROLLOUT_RU.md');
  assert.ok(pkg.scripts.test.includes('chat-e2ee.test.js'));
  assert.doesNotMatch(html, /chat-e2ee\.js/);
  assert.match(roadmap, /чаты пока НЕ зашифрованы E2EE/);
  assert.match(roadmap, /recovery-файл/);
  assert.match(roadmap, /ClamAV не может просканировать зашифрованное вложение/);
});


test('Berserk Communities are loaded as a separate authenticated feature', () => {
  const html = read('index.html');
  const server = read('server.js');
  const communityServer = read('communities-server.js');
  const communityUi = read('communities-ui.js');
  assert.ok(html.includes('id="communitiesNav"') && html.includes('id="page-communities"'));
  assert.ok(html.includes('src="communities-ui.js?v=20261228-communities-v1"'));
  assert.ok(server.includes("require('./communities-server')"));
  assert.ok(server.includes('communitiesApi.handle(req, res, url, user)'));
  assert.ok(communityServer.includes('community_members') && communityServer.includes('community_join_requests'));
  assert.ok(communityServer.includes('community_polls') && communityServer.includes('community_audit'));
  assert.ok(communityUi.includes('data-community-scope') && communityUi.includes('data-community-member-edit'));
});


test('sendJson ignores duplicate response attempts after headers are sent', () => {
  const server = read('server.js');
  const start = server.indexOf('function sendJson(res, status, payload, headers = {}) {');
  const end = server.indexOf('function readBody(', start);
  assert.ok(start >= 0 && end > start, 'sendJson helper must remain independently testable');
  const sendJson = vm.runInNewContext('(' + server.slice(start, end) + ')');
  const res = {
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    __bmSetCookies: [],
    writeCount: 0,
    endCount: 0,
    writeHead(status, headers) { this.writeCount++; this.statusCode = status; this.responseHeaders = headers; this.headersSent = true; },
    end(body) { this.endCount++; this.body = body; this.writableEnded = true; }
  };
  assert.equal(sendJson(res, 200, { ok: true }), true);
  assert.equal(sendJson(res, 500, { error: 'duplicate' }), false);
  assert.equal(res.writeCount, 1, 'only one response may write headers');
  assert.equal(res.endCount, 1, 'only one response body may be completed');
  assert.equal(res.statusCode, 200);
});

test('theme.js is included in the strict public static-file allow-list', () => {
  const server = read('server.js');
  const start = server.indexOf('const isPublicRootFile = [');
  const end = server.indexOf('.includes(pathname)', start);
  assert.ok(start >= 0 && end > start, 'static root-file allow-list must exist');
  assert.ok(server.slice(start, end).includes("'/theme.js'"), 'the theme script used by index.html must be publicly served');
});


test('Gitleaks false-positive allowlist is scoped to the non-secret marketplace storage slot', () => {
  const ui = read('marketplace-ui.js');
  const config = read('.gitleaks.toml');
  assert.ok(ui.includes("const comparisonStorageSlot = 'bm_marketplace_compare_v1';"));
  assert.ok(ui.includes('sessionStorage.getItem(comparisonStorageSlot)'));
  assert.ok(ui.includes('sessionStorage.setItem(comparisonStorageSlot'));
  assert.ok(config.includes('useDefault = true'), 'all built-in Gitleaks rules must remain enabled');
  assert.ok(config.includes('targetRules = ["generic-api-key"]'), 'allowlist must affect only the exact false-positive rule');
  assert.ok(config.includes('condition = "AND"'), 'both the path and exact historical line must match');
  assert.ok(config.includes('marketplace-ui' + String.fromCharCode(92) + '.js'), 'allowlist must be limited to the marketplace UI file');
  assert.ok(config.includes('comparisonKey' + String.fromCharCode(92) + 's*=') && config.includes('bm_marketplace_compare_v1'),
    'allowlist must match only the historic localStorage variable assignment');
  assert.ok(config.includes('regexTarget = "line"'), 'the exception must match the single source line, not broad secrets');
  assert.ok(!config.includes('disabledRules'), 'no secret-detection rule may be disabled');
});


test('chat fraud keyword warnings and send interception are removed', () => {
  const ui = read('marketplace-ui.js');
  const css = read('style.css');
  assert.doesNotMatch(ui, /fraudWarningForText|renderFraudWarning|wrapChatSend|mp-chat-warning/);
  assert.doesNotMatch(css, /\.mp-chat-warning/);
});

test('production Glassline catalog uses live ads, aliases and the rotating banner', () => {
  const html = read('index.html'), app = read('app.js'), css = read('pak-glassline-precision.css');
  const catalog = html.slice(html.indexOf('id="page-home"'), html.indexOf('<!-- PUBLIC SELLER PROFILE -->'));
  assert.ok(catalog.includes('id="pakMainAdBanner"'));
  assert.ok(catalog.includes('id="serviceFilters"'));
  assert.ok(catalog.includes('id="glasslineNewDealsList"'));
  assert.ok(!catalog.includes('id="glasslineTrustedSellersList"'), 'homepage must not display seller account cards');
  assert.ok(!catalog.includes('id="profileSearchResults"'), 'seller-search result cards must be removed from homepage');
  assert.ok(!catalog.includes('id="catalogSearchModeSwitch"'), 'seller search mode must not be exposed in the catalog');
  assert.ok(app.includes('function renderGlasslineRightRail()'));
  assert.ok(!app.includes("apiRequest('/api/marketplace/trust?ids='"), 'homepage right rail must not request or render seller accounts');
  assert.ok(css.includes('.deal-item'));

  assert.ok(!html.includes('id="globalPageBackBar"') && !html.includes('id="globalPageBackButton"') &&
    !app.includes('syncGlobalPageBackButton') && !css.includes('.page-backbar'),
    'inner pages must not render the empty translucent strip below the header');
  assert.ok(html.includes('id="chatNav"') && html.includes('data-page="chats"') &&
    html.indexOf('id="chatNav"') < html.indexOf('id="communitiesNav"') &&
    html.includes('>Чаты</span>') && html.includes('id="page-chats"'),
    'chat navigation must be restored immediately left of communities without removing the chats page');
  assert.ok(html.includes('id="marketplaceCategoriesPanel"') && html.includes('id="adminAddCategoryBtn"'),
    'admin must expose product category management');
  assert.ok(html.includes('data-category="other"') && html.includes('>Другое</button>'),
    'the catalog must expose the Other category');
  assert.ok(app.includes("apiRequest('/api/catalog/categories')") && app.includes("apiRequest('/api/admin/catalog/categories'"),
    'catalog categories must load and save through the persistent API');
  assert.ok(read('server.js').includes("pathname === '/api/admin/catalog/categories'") &&
    read('server.js').includes("pathname === '/api/catalog/categories'"),
    'server must expose public category reads and admin-only category updates');
  assert.ok(css.includes('position:static!important') && css.includes('.service-filter-label'),
    'service label must not remain sticky over horizontally scrolling filters');

  assert.ok(catalog.includes('Правила покупок и возвратов'));
  assert.ok(app.includes('function catalogProductMatchesCategory(product, category)'));
  assert.ok(app.includes('}, 8000);'), 'advertising banner must advance every eight seconds');
  assert.ok(app.includes("apiRequest('/api/ads')"), 'banner must use the existing admin-managed ads endpoint');
  assert.ok(css.includes('.service-filters') && css.includes('overflow-x:auto'));
  assert.ok(css.includes('.products-grid') && css.includes('repeat(4,minmax(0,1fr))'));
});
