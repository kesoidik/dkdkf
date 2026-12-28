'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  extractPakMention,
  redactSensitiveText,
  safeCatalogContext,
  getPakDisplayName,
  normalizePakResponse,
  PAK_PERSONA_RULES,
  extractPakAttachmentText,
  transcribePakAudio,
  createProviderRoutes,
  buildProviderRequest,
  extractResponseText,
  parseDurationMs,
  parseResetAt,
  nextUtcMidnight,
  calculateCooldownUntil,
  runProviderCascade
} = require('./pak-ai');

test('Pak receives the current user nickname without exposing account details', () => {
  assert.equal(getPakDisplayName({ id: 2, display_name: 'Major' }), 'Major');
  assert.equal(getPakDisplayName({ id: 1, display_name: '' }), 'Major');
  assert.equal(getPakDisplayName({ id: 4, display_name: ' Алекс   ' }), 'Алекс');
  assert.equal(getPakDisplayName({ id: 4, display_name: 'Алекс' + String.fromCharCode(10) }), 'Алекс');
  assert.equal(getPakDisplayName({ id: 5, display_name: '' }), '');
});

test('Pak persona continues the conversation without repetitive greetings', () => {
  const prompt = PAK_PERSONA_RULES.join(' ');
  assert.match(prompt, /Не начинай каждый ответ с «Привет»/);
  assert.match(prompt, /Используй историю текущего личного чата/);
  assert.match(prompt, /Обращайся к пользователю по переданному нику/);
  assert.match(prompt, /вопрос не о маркете/);
  assert.match(prompt, /не выдавай устаревшие сведения за актуальные/);
  assert.match(prompt, /Ты не продавец и не рекламный бот/);
  assert.match(prompt, /не добавляй рекламный хвост/);
  assert.match(prompt, /сложные вопросы раскрывай достаточно подробно/);
});



test('removes repetitive greetings only in an ongoing chat when the user did not greet', () => {
  assert.equal(normalizePakResponse('Привет, Major! 😊 Рад тебя видеть.', {
    continuing: true,
    userMessage: 'Спасибо тебе, бро.'
  }), '😊 Рад тебя видеть.');
  assert.equal(normalizePakResponse('Привет! Как дела?', {
    continuing: true,
    userMessage: 'Привет, Пак!'
  }), 'Привет! Как дела?');
  assert.equal(normalizePakResponse('Привет! Чем помочь?', {
    continuing: false,
    userMessage: 'Привет!'
  }), 'Привет! Чем помочь?');
});

test('extracts readable text from common text attachments', () => {
  const text = extractPakAttachmentText({
    file_name: 'notes.txt',
    mime_type: 'text/plain',
    data: Buffer.from('Hello Pak\nThis is a test.')
  });
  assert.match(text, /Hello Pak/);
  assert.match(text, /This is a test/);
  const html = extractPakAttachmentText({
    file_name: 'page.html',
    mime_type: 'text/html',
    data: Buffer.from('<h1>Title</h1><script>do not include</script><p>Body</p>')
  });
  assert.match(html, /Title/);
  assert.match(html, /Body/);
  assert.doesNotMatch(html, /do not include/);
});


test('transcribes voice attachments through Groq Whisper and returns recognized text', async () => {
  const previousKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = 'test-groq-key';
  let requestUrl = '';
  let requestOptions;
  try {
    const transcript = await transcribePakAudio({
      file_name: 'voice.webm',
      mime_type: 'audio/webm',
      data: Buffer.from('fake-audio-data')
    }, async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return { ok: true, json: async () => ({ text: 'Привет, Пак!' }) };
    });
    assert.equal(transcript, 'Привет, Пак!');
    assert.match(requestUrl, /audio\/transcriptions$/);
    assert.equal(requestOptions.headers.Authorization, 'Bearer test-groq-key');
    assert.ok(requestOptions.body instanceof FormData);
  } finally {
    if (previousKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previousKey;
  }
});

test('rejects unsupported binary documents without pretending to parse them', () => {
  assert.equal(extractPakAttachmentText({
    file_name: 'scan.pdf',
    mime_type: 'application/pdf',
    data: Buffer.from('%PDF-1.7')
  }), '');
});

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

test('catalog context keeps the exact active count separate from matching products', () => {
  const products = [
    { id: 1, title: 'ChatGPT Plus', category: 'ai', price: 500, active: true, description: 'Подписка' },
    { id: 2, title: 'Steam key', category: 'games', price: 100, active: true },
    { id: 3, title: 'ChatGPT account hidden', category: 'ai', price: 1, active: false, sellerId: 99 }
  ];
  const context = safeCatalogContext('Нужен ChatGPT', () => products);
  assert.equal(context.activeProductCount, 2);
  assert.equal(context.products.length, 1);
  assert.equal(context.products[0].title, 'ChatGPT Plus');
  assert.equal(context.productsAreQueryMatches, true);
  assert.equal(context.productsAreComplete, false);
  assert.equal(Object.hasOwn(context.products[0], 'sellerId'), false);
});

test('catalog count remains available when the question has no product-name matches', () => {
  const products = [
    { id: 1, title: 'CS2 Prime account', category: 'accounts', active: true },
    { id: 2, title: 'Steam gift', category: 'games', active: true },
    { id: 3, title: 'Hidden product', category: 'other', active: false }
  ];
  const context = safeCatalogContext('Сколько сейчас всего товаров в маркете?', () => products);
  assert.equal(context.activeProductCount, 2);
  assert.equal(context.productsAreQueryMatches, false);
  assert.equal(context.productsAreComplete, true);
  assert.deepEqual(context.products.map((item) => item.title), ['CS2 Prime account', 'Steam gift']);
});

test('catalog lookup failures are marked unavailable rather than an empty catalog', () => {
  const context = safeCatalogContext('Сколько товаров?', () => {
    throw new Error('database unavailable');
  });
  assert.equal(context.activeProductCount, null);
  assert.deepEqual(context.products, []);
});

test('keeps OpenRouter passive and adds ten guarded model routes', () => {
  assert.deepEqual(createProviderRoutes({}), []);

  const existingProviders = {
    CLOUDFLARE_ACCOUNT_ID: 'account-id',
    CLOUDFLARE_API_TOKEN: 'cloudflare-secret',
    GROQ_API_KEY: 'groq-secret'
  };
  const existingRoutes = createProviderRoutes({
    ...existingProviders,
    OPENROUTER_API_KEY: 'openrouter-secret'
  });
  assert.equal(existingRoutes.length, 7);
  assert.equal(existingRoutes.filter((route) => route.provider === 'cloudflare').length, 4);
  assert.equal(existingRoutes.filter((route) => route.provider === 'groq').length, 3);
  assert.equal(existingRoutes.some((route) => route.provider === 'openrouter'), false,
    'OpenRouter must remain passive even when a key is present unless explicitly enabled');

  const routes = createProviderRoutes({
    ...existingProviders,
    NVIDIA_API_KEY: 'nvidia-secret',
    NVIDIA_NIM_PRODUCTION_ENTITLED: 'true',
    DASHSCOPE_API_KEY: 'dashscope-secret',
    DASHSCOPE_FREE_QUOTA_ONLY_CONFIRMED: 'true',
    OPENROUTER_API_KEY: 'openrouter-secret',
    OPENROUTER_ENABLED: 'true'
  });
  assert.equal(routes.length, 18);
  assert.equal(routes.filter((route) => route.provider === 'cloudflare').length, 4);
  assert.equal(routes.filter((route) => route.provider === 'groq').length, 3);
  assert.equal(routes.filter((route) => route.provider === 'nvidia').length, 7);
  assert.equal(routes.filter((route) => route.provider === 'alibaba').length, 3);
  assert.equal(routes.filter((route) => route.provider === 'openrouter').length, 1);
  assert.deepEqual(routes.filter((route) => route.provider === 'nvidia').map((route) => route.modelId), [
    'stepfun-ai/step-5-preview',
    'minimaxai/minimax-m3.1-flash',
    'z-ai/glm-5.3-flash',
    'nvidia/nemotron-3.5-super-vl-120b-a12b',
    'poolside/laguna-xs-2.1',
    'thinkingmachines/inkling-2-small',
    'nvidia/nemotron-3.5-bolt-e4b'
  ]);
  assert.deepEqual(routes.filter((route) => route.provider === 'alibaba').map((route) => route.modelId), [
    'qwen3.8-2.4t-a95b', 'qwen3.8-27b', 'qwen3.8-flash'
  ]);
  assert.deepEqual(routes.slice(0, 3).map((route) => route.routeId), [
    'groq-gptoss-120b', 'alibaba-qwen3.8-2.4t-a95b', 'nvidia-step-5-preview'
  ]);
  assert.equal(routes.find((route) => route.provider === 'cloudflare').quotaKey, 'cloudflare-workers-ai-daily');

  const nvidiaWithoutProductionEntitlement = createProviderRoutes({
    NVIDIA_API_KEY: 'nvidia-secret',
    NODE_ENV: 'production',
    NVIDIA_NIM_EVALUATION_ENABLED: 'true'
  });
  assert.equal(nvidiaWithoutProductionEntitlement.some((route) => route.provider === 'nvidia'), false);

  const alibabaWithoutFreeQuotaSafeguard = createProviderRoutes({
    DASHSCOPE_API_KEY: 'dashscope-secret'
  });
  assert.equal(alibabaWithoutFreeQuotaSafeguard.some((route) => route.provider === 'alibaba'), false);
});

test('keeps the same full conversation context for every provider adapter', () => {
  const routes = createProviderRoutes({
    CLOUDFLARE_ACCOUNT_ID: 'account-id',
    CLOUDFLARE_API_TOKEN: 'cloudflare-secret',
    GROQ_API_KEY: 'groq-secret',
    NVIDIA_API_KEY: 'nvidia-secret',
    NVIDIA_NIM_PRODUCTION_ENTITLED: 'true',
    DASHSCOPE_API_KEY: 'dashscope-secret',
    DASHSCOPE_FREE_QUOTA_ONLY_CONFIRMED: 'true',
    OPENROUTER_API_KEY: 'openrouter-secret',
    OPENROUTER_ENABLED: 'true'
  });
  const messages = [
    { role: 'system', content: 'You are Pak.' },
    { role: 'user', content: 'Find me a product.' },
    { role: 'assistant', content: 'What budget do you have?' },
    { role: 'user', content: 'Up to 500 rubles.' }
  ];
  for (const route of routes) {
    const request = buildProviderRequest(route, messages, 42);
    assert.deepEqual(request.body.messages, messages);
    assert.equal(request.body.user, '42');
    assert.equal(request.body.temperature, 0.6);
    if (['openrouter', 'nvidia', 'alibaba'].includes(route.provider)) assert.equal(request.body.max_tokens, 1800);
    else assert.equal(request.body.max_completion_tokens, 1800);
  }
  const openRouterRoute = routes.find((route) => route.provider === 'openrouter');
  const openRouterRequest = buildProviderRequest(openRouterRoute, messages, 42);
  assert.deepEqual(openRouterRequest.body.provider, { data_collection: 'deny', zdr: true });
});

test('polls asynchronous NVIDIA NIM requests until the chat completion is ready', async () => {
  const db = {
    exec() {},
    prepare(sql) {
      return {
        get() {
          if (sql.includes('SELECT COALESCE(MAX(cooldown_until)')) return { until: 0 };
          if (sql.includes('SELECT failure_count FROM pak_ai_provider_state')) return { failure_count: 0 };
          return null;
        },
        run() { return { changes: 1 }; }
      };
    }
  };
  const headers = { get: () => null };
  const makeResponse = (status, payload) => ({
    ok: status >= 200 && status < 300,
    status,
    headers,
    json: async () => payload
  });
  const calls = [];
  const requestId = '123e4567-e89b-12d3-a456-426614174000';
  const fetchImpl = async (url, options) => {
    calls.push({ url, method: options.method });
    if (options.method === 'POST') return makeResponse(202, { requestId });
    if (calls.filter((call) => call.method === 'GET').length === 1) {
      return makeResponse(202, { requestId });
    }
    return makeResponse(200, {
      choices: [{ message: { content: 'NVIDIA job completed.' } }]
    });
  };
  const result = await runProviderCascade({
    db,
    routes: [{
      routeId: 'nvidia-async-test',
      quotaKey: 'nvidia-async-test',
      provider: 'nvidia',
      modelId: 'stepfun-ai/step-5-preview',
      url: 'https://integrate.api.nvidia.com/v1/chat/completions',
      headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' }
    }],
    messages: [{ role: 'user', content: 'Test' }],
    userId: 7,
    fetchImpl
  });
  assert.equal(result.answer, 'NVIDIA job completed.');
  assert.equal(result.provider, 'nvidia');
  assert.equal(calls.length, 3);
  assert.ok(calls[1].url.endsWith('/v1/status/' + requestId));
});

test('extracts answers from both Cloudflare and OpenAI-compatible responses', () => {
  assert.equal(extractResponseText({ result: { response: 'Ответ Cloudflare' } }), 'Ответ Cloudflare');
  assert.equal(extractResponseText({ choices: [{ message: { content: 'Ответ Groq' } }] }), 'Ответ Groq');
  assert.equal(extractResponseText({ result: { choices: [{ message: { content: 'Ответ модели' } }] } }), 'Ответ модели');
  assert.equal(extractResponseText({ choices: [{ message: { content: [{ text: 'Часть 1' }, { text: 'Часть 2' }] } }] }), 'Часть 1\nЧасть 2');
});

test('parses retry durations returned by providers', () => {
  const now = Date.UTC(2026, 11, 28, 12, 0, 0);
  assert.equal(parseDurationMs('2m30s'), 150000);
  assert.equal(parseResetAt('12', now), now + 12000);
  assert.equal(parseResetAt('2m30s', now), now + 150000);
});

test('pauses Cloudflare models together when the shared daily Neurons quota is exhausted', () => {
  const now = Date.UTC(2026, 11, 28, 12, 0, 0);
  const until = calculateCooldownUntil({
    route: { provider: 'cloudflare' },
    status: 429,
    message: 'Daily Neurons quota exceeded',
    now
  });
  assert.equal(until, nextUtcMidnight(now));
});

test('uses the provider retry-after header for temporary rate limits', () => {
  const now = Date.UTC(2026, 11, 28, 12, 0, 0);
  const until = calculateCooldownUntil({
    route: { provider: 'groq' },
    status: 429,
    message: 'Rate limit reached',
    headers: { get: (name) => name === 'retry-after' ? '12' : null },
    now
  });
  assert.equal(until, now + 12000);
});

test('falls back to Groq with the identical full conversation after Cloudflare daily quota exhaustion', async () => {
  const db = {
    exec() {},
    prepare(sql) {
      return {
        get() {
          if (sql.includes('SELECT COALESCE(MAX(cooldown_until)')) return { until: 0 };
          return null;
        },
        run() { return { changes: 1 }; }
      };
    }
  };
  const routes = [
    {
      routeId: 'cloudflare-primary',
      quotaKey: 'cloudflare-shared-daily-quota',
      provider: 'cloudflare',
      modelId: '@cf/zai-org/glm-4.7-flash',
      url: 'https://api.cloudflare.com/client/v4/accounts/test/ai/run/test-model',
      headers: { Authorization: 'Bearer test' }
    },
    {
      routeId: 'groq-primary',
      quotaKey: 'groq-primary',
      provider: 'groq',
      modelId: 'openai/gpt-oss-120b',
      url: 'https://api.groq.com/openai/v1/chat/completions',
      headers: { Authorization: 'Bearer test' }
    }
  ];
  const messages = [
    { role: 'system', content: 'Ты Пак. Отвечай в одном и том же стиле.' },
    { role: 'user', content: 'Подбери товар до 500 рублей.' },
    { role: 'assistant', content: 'Какой раздел каталога интересует?' },
    { role: 'user', content: 'Подписки и игровые услуги. Каталог: [...]' }
  ];
  const calls = [];
  const emptyHeaders = { get: () => null };
  const fetchImpl = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    if (url.includes('api.cloudflare.com')) {
      return {
        ok: false,
        status: 429,
        headers: emptyHeaders,
        json: async () => ({ success: false, errors: [{ message: 'Daily Neurons quota exceeded' }] })
      };
    }
    return {
      ok: true,
      status: 200,
      headers: emptyHeaders,
      json: async () => ({ choices: [{ message: { content: 'Нашёл подходящий товар.' } }] })
    };
  };

  const result = await runProviderCascade({ db, routes, messages, userId: 7, fetchImpl });
  assert.equal(result.answer, 'Нашёл подходящий товар.');
  assert.equal(result.provider, 'groq');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].body.messages, messages);
  assert.deepEqual(calls[1].body.messages, messages);
  assert.equal(calls[1].body.model, 'openai/gpt-oss-120b');
});
));
});

test('extracts answers from both Cloudflare and OpenAI-compatible responses', () => {
  assert.equal(extractResponseText({ result: { response: 'Ответ Cloudflare' } }), 'Ответ Cloudflare');
  assert.equal(extractResponseText({ choices: [{ message: { content: 'Ответ Groq' } }] }), 'Ответ Groq');
  assert.equal(extractResponseText({ result: { choices: [{ message: { content: 'Ответ модели' } }] } }), 'Ответ модели');
  assert.equal(extractResponseText({ choices: [{ message: { content: [{ text: 'Часть 1' }, { text: 'Часть 2' }] } }] }), 'Часть 1\nЧасть 2');
});

test('parses retry durations returned by providers', () => {
  const now = Date.UTC(2026, 11, 28, 12, 0, 0);
  assert.equal(parseDurationMs('2m30s'), 150000);
  assert.equal(parseResetAt('12', now), now + 12000);
  assert.equal(parseResetAt('2m30s', now), now + 150000);
});

test('pauses Cloudflare models together when the shared daily Neurons quota is exhausted', () => {
  const now = Date.UTC(2026, 11, 28, 12, 0, 0);
  const until = calculateCooldownUntil({
    route: { provider: 'cloudflare' },
    status: 429,
    message: 'Daily Neurons quota exceeded',
    now
  });
  assert.equal(until, nextUtcMidnight(now));
});

test('uses the provider retry-after header for temporary rate limits', () => {
  const now = Date.UTC(2026, 11, 28, 12, 0, 0);
  const until = calculateCooldownUntil({
    route: { provider: 'groq' },
    status: 429,
    message: 'Rate limit reached',
    headers: { get: (name) => name === 'retry-after' ? '12' : null },
    now
  });
  assert.equal(until, now + 12000);
});

test('falls back to Groq with the identical full conversation after Cloudflare daily quota exhaustion', async () => {
  const db = {
    exec() {},
    prepare(sql) {
      return {
        get() {
          if (sql.includes('SELECT COALESCE(MAX(cooldown_until)')) return { until: 0 };
          return null;
        },
        run() { return { changes: 1 }; }
      };
    }
  };
  const routes = [
    {
      routeId: 'cloudflare-primary',
      quotaKey: 'cloudflare-shared-daily-quota',
      provider: 'cloudflare',
      modelId: '@cf/zai-org/glm-4.7-flash',
      url: 'https://api.cloudflare.com/client/v4/accounts/test/ai/run/test-model',
      headers: { Authorization: 'Bearer test' }
    },
    {
      routeId: 'groq-primary',
      quotaKey: 'groq-primary',
      provider: 'groq',
      modelId: 'openai/gpt-oss-120b',
      url: 'https://api.groq.com/openai/v1/chat/completions',
      headers: { Authorization: 'Bearer test' }
    }
  ];
  const messages = [
    { role: 'system', content: 'Ты Пак. Отвечай в одном и том же стиле.' },
    { role: 'user', content: 'Подбери товар до 500 рублей.' },
    { role: 'assistant', content: 'Какой раздел каталога интересует?' },
    { role: 'user', content: 'Подписки и игровые услуги. Каталог: [...]' }
  ];
  const calls = [];
  const emptyHeaders = { get: () => null };
  const fetchImpl = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    if (url.includes('api.cloudflare.com')) {
      return {
        ok: false,
        status: 429,
        headers: emptyHeaders,
        json: async () => ({ success: false, errors: [{ message: 'Daily Neurons quota exceeded' }] })
      };
    }
    return {
      ok: true,
      status: 200,
      headers: emptyHeaders,
      json: async () => ({ choices: [{ message: { content: 'Нашёл подходящий товар.' } }] })
    };
  };

  const result = await runProviderCascade({ db, routes, messages, userId: 7, fetchImpl });
  assert.equal(result.answer, 'Нашёл подходящий товар.');
  assert.equal(result.provider, 'groq');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].body.messages, messages);
  assert.deepEqual(calls[1].body.messages, messages);
  assert.equal(calls[1].body.model, 'openai/gpt-oss-120b');
});
