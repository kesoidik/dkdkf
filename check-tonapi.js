
'use strict';

const fs = require('node:fs');
const https = require('node:https');

const env = fs.readFileSync('.env', 'utf8');
const line = env.split(/\r?\n/).find(x => x.trim().startsWith('TONAPI_TOKEN='));
const token = line ? line.slice(line.indexOf('=') + 1).trim().replace(/^['"]|['"]$/g, '') : '';

if (!token) {
  console.log('TONAPI_TOKEN пустой или отсутствует');
  process.exit(1);
}

const hash = '7bd9b864577779f3ed31dd2a5c26868671d69691dec3d39b2a3542979a539d10';

const req = https.get(
  `https://tonapi.io/v2/traces/${hash}`,
  { headers: { Accept: 'application/json', Authorization: `Bearer ${token}` } },
  res => {
    let body = '';
    res.on('data', chunk => body += chunk);
    res.on('end', () => {
      console.log('HTTP:', res.statusCode);
      try {
        const data = JSON.parse(body);
console.log('Поля transaction:', Object.keys(data.transaction || {}).join(', ') || 'нет');
console.log('Количество children:', Array.isArray(data.children) ? data.children.length : 'нет');
console.log('Поля первого child:', Object.keys(data.children?.[0] || {}).join(', ') || 'нет');
console.log('Поля transaction первого child:', Object.keys(data.children?.[0]?.transaction || {}).join(', ') || 'нет');
console.log('Количество out_msgs:', Array.isArray(data.transaction?.out_msgs) ? data.transaction.out_msgs.length : 'нет');
console.log('Успешна основная транзакция:', data.transaction?.success);
console.log('Тип основной транзакции:', data.transaction?.transaction_type);
console.log('emulated:', data.emulated);
        console.log('Поля ответа:', Object.keys(data).join(', ') || 'пусто');
console.log('Поля trace:', Object.keys(data.trace || {}).join(', ') || 'нет');
console.log('Поля trace_info:', Object.keys(data.trace_info || {}).join(', ') || 'нет');
console.log('trace_state:', data.trace_state || data.trace_info?.trace_state || 'нет');
console.log('transactions:', data.transactions ? Object.keys(data.transactions).length : 'нет');
console.log('is_incomplete:', data.is_incomplete ?? 'нет');
console.log('message:', data.message || data.error || 'нет');
      } catch {
        console.log('Ответ не JSON:', body.slice(0, 200));
      }
    });
  }
);

req.setTimeout(30000, () => {
  console.log('TonAPI не ответил за 30 секунд');
  req.destroy();
});
req.on('error', error => console.log('Ошибка запроса:', error.message));
