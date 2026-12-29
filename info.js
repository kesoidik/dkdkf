'use strict';

let slug = window.location.pathname;
if (slug.startsWith('/')) slug = slug.slice(1);
if (slug.endsWith('/')) slug = slug.slice(0, -1);
slug = slug || 'faq';

const titleNode = document.getElementById('infoTitle');
const kickerNode = document.getElementById('infoKicker');
const introNode = document.getElementById('infoIntro');
const contentNode = document.getElementById('infoContent');
function loadPakMarketLogo() {
  document.querySelectorAll('[data-market-logo]').forEach(image => {
    const fallback = image.parentElement?.querySelector('[data-market-logo-fallback]');
    image.addEventListener('load', () => {
      image.hidden = false;
      if (fallback) fallback.hidden = true;
    }, { once: true });
    image.addEventListener('error', () => {
      image.hidden = true;
      if (fallback) fallback.hidden = false;
    }, { once: true });
    image.src = '/api/market-logo?v=' + Date.now();
  });
}
loadPakMarketLogo();


function renderInfoPage(page) {
  page = pakBrandText(page);
  document.title = page.title + ' — Pak Market';
  if (titleNode) titleNode.textContent = page.title;
  if (kickerNode) kickerNode.textContent = 'PAK MARKET · ' + String(page.category || 'Справочный центр').toUpperCase();
  if (introNode) introNode.textContent = page.intro || '';

  const description = document.querySelector('meta[name="description"]');
  if (description) description.setAttribute('content', page.intro || '');
  let canonical = document.querySelector('link[rel="canonical"]');
  if (!canonical) {
    canonical = document.createElement('link');
    canonical.rel = 'canonical';
    document.head.appendChild(canonical);
  }
  canonical.href = window.location.origin + '/' + slug;

  if (!contentNode) return;
  contentNode.replaceChildren();
  for (const section of Array.isArray(page.sections) ? page.sections : []) {
    const article = document.createElement('section');
    article.className = 'info-section';
    if (section.heading) {
      const heading = document.createElement('h2');
      heading.textContent = section.heading;
      article.appendChild(heading);
    }
    for (const paragraph of Array.isArray(section.paragraphs) ? section.paragraphs : []) {
      const p = document.createElement('p');
      p.textContent = paragraph;
      article.appendChild(p);
    }
    if (Array.isArray(section.bullets) && section.bullets.length) {
      const list = document.createElement('ul');
      for (const item of section.bullets) {
        const li = document.createElement('li');
        li.textContent = item;
        list.appendChild(li);
      }
      article.appendChild(list);
    }
    contentNode.appendChild(article);
  }
}

async function loadInfoPage() {
  const response = await fetch('/api/info-pages/' + encodeURIComponent(slug), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    cache: 'no-store'
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.page) {
    throw new Error(payload.error || 'Не удалось загрузить справочную страницу.');
  }
  renderInfoPage(payload.page);
}

loadInfoPage().catch(error => {
  document.title = 'Справка — Pak Market';
  if (titleNode) titleNode.textContent = 'Не удалось загрузить раздел';
  if (kickerNode) kickerNode.textContent = 'PAK MARKET · СПРАВКА';
  if (introNode) introNode.textContent = error.message || 'Попробуйте обновить страницу.';
  if (contentNode) contentNode.replaceChildren();
});
