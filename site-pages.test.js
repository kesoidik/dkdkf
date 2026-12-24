'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const pages = require('./info-pages-defaults');
const { normalizeInfoPagePayload } = require('./site-pages');

const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');

test('all public information pages have valid initial content', () => {
  const expected = ['faq','documentation','seller-rules','become-seller','refunds','contacts','reviews','terms','privacy','partners'];
  assert.deepEqual(Object.keys(pages).sort(), expected.sort());
  for (const [slug, page] of Object.entries(pages)) {
    assert.ok(page.title && page.intro && Array.isArray(page.sections), 'invalid page ' + slug);
    assert.ok(page.sections.length > 0, 'page has no sections: ' + slug);
  }
});

test('information page updates preserve fixed category and accept structured text', () => {
  const result = normalizeInfoPagePayload({
    title: 'Новый заголовок',
    intro: 'Краткое описание',
    sections: [{ heading: 'Раздел', paragraphs: ['Абзац'], bullets: ['Пункт'] }]
  }, pages.faq);
  assert.equal(result.category, pages.faq.category);
  assert.equal(result.title, 'Новый заголовок');
  assert.deepEqual(result.sections, [{ heading: 'Раздел', paragraphs: ['Абзац'], bullets: ['Пункт'] }]);
});

test('information page updates reject oversized or empty content', () => {
  assert.throws(() => normalizeInfoPagePayload({
    title: 'x'.repeat(121), intro: 'Описание', sections: [{ heading: 'Раздел', paragraphs: ['Текст'] }]
  }, pages.faq), /максимальная длина/);
  assert.throws(() => normalizeInfoPagePayload({
    title: 'Заголовок', intro: 'Описание', sections: [{ heading: '', paragraphs: [], bullets: [] }]
  }, pages.faq), /полностью пустой/);
  assert.throws(() => normalizeInfoPagePayload({
    title: 'Заголовок', intro: 'Описание', sections: []
  }, pages.faq), /от 1 до 40/);
});

test('public information pages are served from SQLite and editable only via the owner API', () => {
  const server = read('server.js');
  assert.ok(server.includes('CREATE TABLE IF NOT EXISTS site_pages'));
  assert.ok(server.includes("pathname.match(/^\\\\/api\\\\/info-pages\\\\/([a-z0-9-]+)$/)"));
  assert.ok(server.includes("pathname === '/api/admin/info-pages'"));
  assert.ok(server.includes("method === 'PUT'"));
  assert.ok(server.includes('requireAdmin(user)'));
  assert.ok(server.includes('recordAdminAudit(user.id, \\'info_page_updated\\''));
  assert.ok(server.includes('!publicInfoRead'), 'public read-only help endpoint must not require a private device proof');
});

test('the public renderer treats edited page content as text, not executable HTML', () => {
  const info = read('info.js');
  assert.ok(info.includes('fetch('));
  assert.ok(info.includes('textContent'));
  assert.ok(!info.includes('innerHTML'));
});

test('the admin editor and role-specific catalogue empty state are wired', () => {
  const html = read('index.html');
  const app = read('app.js');
  for (const id of ['adminInfoPageSelect','adminInfoPageTitle','adminInfoPageIntro','adminInfoPageContent','adminInfoPageForm']) {
    assert.ok(html.includes('id="' + id + '"'), 'missing editor control ' + id);
  }
  assert.ok(app.includes('loadAdminInfoPages'));
  assert.ok(app.includes('infoPageEditorTextToSections'));
  assert.ok(app.includes('isAdmin ?'));
  assert.ok(app.includes('Товаров пока нет.'));
  assert.ok(app.includes('Добавьте объявление через админ-панель.'));
  assert.ok(html.includes('<p>Товаров пока нет.</p>'));
});
