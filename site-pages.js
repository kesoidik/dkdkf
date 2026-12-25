'use strict';

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function readText(value, label, maxLength, required = true) {
  if (value === undefined || value === null) {
    if (!required) return '';
    invalid(label + ': поле обязательно.');
  }
  if (typeof value !== 'string') invalid(label + ': ожидается текст.');
  const normalized = value.normalize('NFC').replace(/\r\n?/g, '\n').trim();
  if (required && !normalized) invalid(label + ': поле обязательно.');
  if (normalized.length > maxLength) invalid(label + ': превышена максимальная длина (' + maxLength + ' символов).');
  return normalized;
}

function readTextList(value, label, maxItems, maxLength) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) invalid(label + ': ожидается список.');
  if (value.length > maxItems) invalid(label + ': слишком много элементов.');
  return value.map((item, index) => readText(item, label + ' #' + (index + 1), maxLength, false)).filter(Boolean);
}

function normalizeInfoPagePayload(body, fallbackPage) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('Некорректные данные страницы.');
  if (!fallbackPage || typeof fallbackPage !== 'object') invalid('Неизвестная справочная страница.');

  const title = readText(body.title, 'Заголовок', 120);
  const intro = readText(body.intro, 'Краткое описание', 800);
  if (!Array.isArray(body.sections) || body.sections.length < 1 || body.sections.length > 40) {
    invalid('Добавьте от 1 до 40 разделов страницы.');
  }

  let totalLength = title.length + intro.length;
  const sections = [];
  for (let index = 0; index < body.sections.length; index++) {
    const raw = body.sections[index];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid('Раздел #' + (index + 1) + ': некорректный формат.');
    const heading = readText(raw.heading, 'Заголовок раздела #' + (index + 1), 160, false);
    const paragraphs = readTextList(raw.paragraphs, 'Текст раздела #' + (index + 1), 20, 4000);
    const bullets = readTextList(raw.bullets, 'Список раздела #' + (index + 1), 40, 500);
    totalLength += heading.length + paragraphs.reduce((sum, item) => sum + item.length, 0) + bullets.reduce((sum, item) => sum + item.length, 0);
    if (heading || paragraphs.length || bullets.length) sections.push({ heading, paragraphs, bullets });
  }
  if (!sections.length) invalid('Страница не может быть полностью пустой.');
  if (totalLength > 60000) invalid('Общий объём текста страницы не должен превышать 60 000 символов.');

  return {
    category: String(fallbackPage.category || 'Справочный центр'),
    title,
    intro,
    sections
  };
}

module.exports = { normalizeInfoPagePayload };
