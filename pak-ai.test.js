'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { extractPakMention, redactSensitiveText, safeCatalogContext } = require('./pak-ai');

test('detects the Pak inline mention and removes it from the prompt', () => {
  const result = extractPakMention('Подскажи, @Пак, как купить этот товар?');
  assert.equal(result.mentioned, true);
  assert.equal(result.prompt, 'Подскажи, как купить этот товар?');
});

test('does not treat a longer username as the Pak command', () => {
  assert.equal(extractPakMention('Мне написал @Пакет').mentioned, false);
});

test('redacts passwords, bearer tokens and six-digit codes', () => {
  const safe = redactSensitiveText('пароль: sword123 Bearer abcdef123456 123456');
  assert.match(safe, /\[скрыто\]/);
  assert.match(safe, /Bearer \[скрыто\]/);
  assert.match(safe, /\[шестизначный код скрыт\]/);
  assert.doesNotMatch(safe, /sword123|abcdef123456/);
});

test('catalog context contains matching active listings only and no seller identifiers', () => {
  const products = [
    { id: 1, title: 'ChatGPT Plus', category: 'ai', price: 500, active: true, description: 'Подписка' },
    { id: 2, title: 'Steam key', category: 'games', price: 100, active: true },
    { id: 3, title: 'ChatGPT account hidden', category: 'ai', price: 1, active: false, sellerId: 99 }
  ];
  const context = safeCatalogContext('Нужен ChatGPT', () => products);
  assert.equal(context.length, 1);
  assert.equal(context[0].title, 'ChatGPT Plus');
  assert.equal(Object.hasOwn(context[0], 'sellerId'), false);
});
