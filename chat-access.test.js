'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { canAccessPrivateChat } = require('./chat-access');

const OWNER = { id: 1, role: 'admin' };
const CUSTOMER_A = { id: 41, role: 'customer' };
const CUSTOMER_B = { id: 42, role: 'customer' };

test('support and Pak chats are private to the account that owns them, including against site owner', () => {
  const support = { chat_type: 'support', owner_user_id: 41 };
  const pak = { chat_type: 'pak', owner_user_id: 41 };

  assert.equal(canAccessPrivateChat(support, CUSTOMER_A), true);
  assert.equal(canAccessPrivateChat(support, OWNER), false);
  assert.equal(canAccessPrivateChat(pak, CUSTOMER_A), true);
  assert.equal(canAccessPrivateChat(pak, OWNER), false);

  const ownerSupport = { chat_type: 'support', owner_user_id: 1 };
  const ownerPak = { chat_type: 'pak', owner_user_id: 1 };
  assert.equal(canAccessPrivateChat(ownerSupport, OWNER), true);
  assert.equal(canAccessPrivateChat(ownerPak, OWNER), true);
});

test('direct chats are visible only to their two participants', () => {
  const direct = {
    chat_type: 'direct',
    owner_user_id: 41,
    participant_a_id: 41,
    participant_b_id: 42,
    requester_user_id: 41
  };

  assert.equal(canAccessPrivateChat(direct, CUSTOMER_A), true);
  assert.equal(canAccessPrivateChat(direct, CUSTOMER_B), true);
  assert.equal(canAccessPrivateChat(direct, OWNER), false);
});

test('order chats are visible only to the buyer and seller, not an unrelated administrator', () => {
  const orderChat = { chat_type: 'order', owner_user_id: 41, buyer_id: 41 };
  const order = { userId: 41, sellerId: 42 };

  assert.equal(canAccessPrivateChat(orderChat, CUSTOMER_A, order), true);
  assert.equal(canAccessPrivateChat(orderChat, CUSTOMER_B, order), true);
  assert.equal(canAccessPrivateChat(orderChat, OWNER, order), false);
});

test('chat API enforces the same membership policy for listing and direct chat access', () => {
  const server = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  assert.match(server, /require\(['"]\.\/chat-access['"]\)/);

  const accessStart = server.indexOf('function getChatAccess(chatIdValue,user){');
  const accessEnd = server.indexOf('function createBalanceLedgerEntry', accessStart);
  assert.ok(accessStart >= 0 && accessEnd > accessStart, 'getChatAccess must be present');
  assert.match(server.slice(accessStart, accessEnd), /canAccessPrivateChat\(row,user,order\)/);

  const listStart = server.indexOf("if(pathname==='/api/chats'&&method==='GET'){");
  const listEnd = server.indexOf('const chatMessagesMatch=', listStart);
  assert.ok(listStart >= 0 && listEnd > listStart, 'chat list route must be present');
  const listRoute = server.slice(listStart, listEnd);
  assert.match(listRoute, /ensureSupportChat\(user\.id\)/);
  assert.match(listRoute, /c\.chat_type='support' AND c\.owner_user_id=\?/);
  assert.match(listRoute, /c\.chat_type='order' AND \(o\.user_id=\? OR json_extract\(o\.data,'\$\.sellerId'\)=\?\)/);
  assert.doesNotMatch(listRoute, /if\s*\(\s*user\.role\s*===\s*'admin'/,
    'administrator role must not create a wider chat listing');
  assert.doesNotMatch(listRoute, /OR c\.chat_type='order' OR EXISTS/,
    'the owner-only support inbox query must not return');
});
