/* Berserk Market per-chat E2EE controls.
 * Private keys remain in browser IndexedDB; only public keys are registered server-side.
 * This rollout supports encrypted text only. Attachments and voice stay disabled in E2EE
 * until there is a separate safe strategy for scanning before encryption.
 */
(function () {
  'use strict';
  const E2EE = window.BerserkChatE2EE;
  if (!E2EE || typeof apiRequest !== 'function') return;
  const DB_NAME = 'berserk-market-e2ee';
  const DB_VERSION = 1;
  const STORE_NAME = 'identities';
  const TRUST_PREFIX = 'bm-chat-e2ee-peer-v1:';
  let activeView = null;
  let messageRenderToken = 0;
  const originalRenderWorkspace = window.renderChatWorkspace;
  const originalRenderMessages = window.bmRenderChatMessages;
  const originalSendMessage = window.bmSendChatMessage;
  const originalChatListItem = window.bmChatListItem;

  function userId() {
    return typeof currentUser !== 'undefined' && currentUser ? Number(currentUser.id) : 0;
  }
  function activeChatId() {
    return typeof bmEscrowChatState !== 'undefined' && bmEscrowChatState ? String(bmEscrowChatState.activeId || '') : '';
  }
  function activeMode(status) { return status === 'on' || status === 'pending_off'; }
  function esc(value) {
    return typeof escapeHtml === 'function'
      ? escapeHtml(String(value == null ? '' : value))
      : String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  }
  function trustKey(id) { return TRUST_PREFIX + String(id); }
  function isPeerTrusted(participant) {
    return Boolean(participant && participant.fingerprint &&
      localStorage.getItem(trustKey(participant.userId)) === participant.fingerprint);
  }
  function allPeerKeysTrusted(config) {
    const peers = (config.e2eeParticipants || []).filter(p => Number(p.userId) !== userId());
    return peers.length === 1 && peers.every(isPeerTrusted);
  }
  function getIdentityDb() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('Этот браузер не поддерживает локальное защищённое хранилище ключей.'));
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Не удалось открыть хранилище E2EE.'));
      request.onblocked = () => reject(new Error('Закройте другие вкладки Berserk Market и повторите попытку.'));
    });
  }
  async function getLocalIdentity(id) {
    const db = await getIdentityDb();
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(String(id));
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error || new Error('Не удалось прочитать локальный ключ E2EE.'));
      });
    } finally { db.close(); }
  }
  async function saveLocalIdentity(id, identity) {
    const db = await getIdentityDb();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(identity, String(id));
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error || new Error('Не удалось сохранить приватный ключ E2EE.'));
        tx.onabort = () => reject(tx.error || new Error('Сохранение ключа E2EE отменено.'));
      });
    } finally { db.close(); }
  }
  async function publicBundle(identity) {
    return E2EE.exportIdentityPublicBundle(identity);
  }
  async function registerIdentity(identity) {
    const bundle = await publicBundle(identity);
    const result = await apiRequest('/api/e2ee/identity', { method: 'PUT', body: JSON.stringify({ bundle }) });
    const fingerprint = await E2EE.fingerprintIdentityBundle(bundle);
    if (result.fingerprint && result.fingerprint !== fingerprint) throw new Error('Отпечаток ключа не совпал с ответом сервера. Не включайте E2EE.');
    return { bundle, fingerprint };
  }
  async function ensureLocalIdentityReady(config) {
    const id = userId();
    const mine = (config.e2eeParticipants || []).find(p => Number(p.userId) === id);
    if (!mine || !mine.hasKey) throw new Error('Сначала подготовьте ключ E2EE и зарегистрируйте его.');
    const identity = await getLocalIdentity(id);
    if (!identity) throw new Error('На этом устройстве нет приватного ключа. Сначала восстановите его из файла, затем принимайте или запрашивайте включение E2EE.');
    const fingerprint = await E2EE.fingerprintIdentityBundle(await publicBundle(identity));
    if (fingerprint !== mine.fingerprint) throw new Error('Локальный ключ не совпадает с зарегистрированным. Восстановите правильный файл, не создавайте новый ключ.');
    return identity;
  }
  function downloadRecoveryPackage(recovery, id) {
    const blob = new Blob([JSON.stringify({ format: 'BERSERK-MARKET-E2EE-RECOVERY', ...recovery }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'berserk-market-e2ee-recovery-user-' + String(id) + '.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  function askRecoveryPassphrase() {
    const first = window.prompt('Придумайте фразу восстановления E2EE (не менее 12 символов). Сохраните её отдельно от файла.');
    if (first === null) return null;
    if (first.length < 12 || first.length > 512) throw new Error('Фраза восстановления должна содержать от 12 до 512 символов.');
    const second = window.prompt('Повторите фразу восстановления.');
    if (second === null) return null;
    if (first !== second) throw new Error('Фразы не совпадают.');
    return first;
  }
  async function prepareNewIdentity(config) {
    const id = userId();
    if (!id) throw new Error('Сначала войдите в аккаунт.');
    const local = await getLocalIdentity(id);
    if (local) {
      await registerIdentity(local);
      showToast('Локальный E2EE-ключ подтверждён сервером.', 'success');
      return;
    }
    const mine = (config.e2eeParticipants || []).find(p => Number(p.userId) === id);
    if (mine && mine.hasKey) {
      throw new Error('Ключ уже зарегистрирован для аккаунта. На этом устройстве используйте «Восстановить ключ из файла». Создавать новый ключ нельзя — старая история станет недоступна.');
    }
    const passphrase = askRecoveryPassphrase();
    if (passphrase === null) return;
    const identity = await E2EE.generateIdentityKeyPair();
    const recovery = await E2EE.createRecoveryPackage(identity, passphrase);
    await registerIdentity(identity);
    downloadRecoveryPackage(recovery, id);
    await saveLocalIdentity(id, identity);
    showToast('E2EE-ключ подготовлен. Файл восстановления скачан — сохраните его и фразу отдельно.', 'success');
  }
  async function exportRecovery() {
    const id = userId();
    const identity = await getLocalIdentity(id);
    if (!identity) throw new Error('На этом устройстве нет ключа. Восстановите его из файла.');
    await registerIdentity(identity);
    const passphrase = askRecoveryPassphrase();
    if (passphrase === null) return;
    const recovery = await E2EE.createRecoveryPackage(identity, passphrase);
    downloadRecoveryPackage(recovery, id);
    showToast('Новый файл восстановления скачан.', 'success');
  }
  async function restoreIdentity(file) {
    const id = userId();
    if (!id) throw new Error('Сначала войдите в аккаунт.');
    if (file.size > 100000) throw new Error('Файл восстановления неожиданно большой.');
    let recovery;
    try { recovery = JSON.parse(await file.text()); }
    catch { throw new Error('Файл восстановления имеет неверный формат JSON.'); }
    if (recovery.format !== 'BERSERK-MARKET-E2EE-RECOVERY') throw new Error('Это не файл восстановления E2EE Berserk Market.');
    delete recovery.format;
    const passphrase = window.prompt('Введите фразу восстановления для этого файла.');
    if (passphrase === null) return;
    const identity = await E2EE.restoreIdentityKeyPair(recovery, passphrase);
    await registerIdentity(identity);
    await saveLocalIdentity(id, identity);
    showToast('Ключ восстановлен на этом устройстве.', 'success');
  }
  async function refreshCurrentChat() {
    const id = activeView && activeView.chatId || activeChatId();
    if (!id) return;
    if (typeof loadChats === 'function') await loadChats(false);
    if (typeof openChatThread === 'function') await openChatThread(id, true);
  }
  function trustButton(p) {
    if (Number(p.userId) === userId() || !p.hasKey) return '';
    const previous = localStorage.getItem(trustKey(p.userId));
    const changed = Boolean(previous && previous !== p.fingerprint);
    const label = isPeerTrusted(p) ? 'Отпечаток подтверждён' : changed ? 'Отпечаток ИЗМЕНИЛСЯ — сверить' : 'Сверить и подтвердить';
    return '<button type="button" class="btn btn-outline bm-e2ee-trust" data-e2ee-trust="' + Number(p.userId) + '">' + esc(label) + '</button>';
  }
  function participantRows(config) {
    return (config.e2eeParticipants || []).map(p => {
      const own = Number(p.userId) === userId();
      const previous = !own ? localStorage.getItem(trustKey(p.userId)) : '';
      const changed = Boolean(previous && previous !== p.fingerprint);
      const state = !p.hasKey ? 'Ключ не подготовлен'
        : own ? 'Ваш публичный ключ зарегистрирован'
        : changed ? 'ОТПЕЧАТОК ИЗМЕНИЛСЯ — требуется повторная проверка'
        : isPeerTrusted(p) ? 'Отпечаток подтверждён на этом устройстве'
        : 'Отпечаток ещё не проверен';
      return '<div class="bm-e2ee-participant"><div class="bm-e2ee-participant-head"><strong>' + esc(p.displayName || ('Пользователь #' + p.userId)) + '</strong><span>' + esc(state) + '</span></div>' +
        (p.fingerprint ? '<code>' + esc(p.fingerprint) + '</code>' : '<small>Публичный ключ ещё не опубликован</small>') + trustButton(p) + '</div>';
    }).join('');
  }
  function panelMarkup(config, chatId) {
    const mine = (config.e2eeParticipants || []).find(p => Number(p.userId) === userId());
    const hasTwo = (config.e2eeParticipants || []).length === 2;
    const allKeys = hasTwo && config.e2eeParticipants.every(p => p.hasKey);
    const trusted = allPeerKeysTrusted(config);
    const status = String(config.e2eeStatus || 'off');
    const secureDescription = activeMode(status)
      ? 'Новые текстовые сообщения шифруются в браузере до отправки. Сервер хранит шифротекст и метаданные (участники, время, размер). Приватный ключ остаётся на устройстве: без recovery-файла и фразы потерянную историю восстановить нельзя. Это первая версия без Double Ratchet и независимого аудита.'
      : 'Пока E2EE выключено, обычные сообщения и вложения хранятся на сервере. Включение произойдёт только после подготовки ключей и согласия обоих участников.';
    const requester = Number(config.e2eeRequestedBy || 0);
    const statusText = status === 'on' ? 'Включено'
      : status === 'pending_on' ? 'Ожидает согласия собеседника'
      : status === 'pending_off' ? 'Запрошено отключение — пока шифруем'
      : 'Выключено';
    let actions = '';
    if (!config.e2eeIsParticipant) {
      actions = '<p>Этот аккаунт не является участником E2EE. Сервер хранит только шифротекст и не может прочитать переписку.</p>';
    } else {
      if (!mine || !mine.hasKey) {
        actions += '<button type="button" class="btn btn-outline" data-e2ee-action="prepare">Подготовить ключ и файл восстановления</button>';
      } else {
        actions += '<button type="button" class="btn btn-outline" data-e2ee-action="restore">Восстановить ключ из файла</button>' +
          '<button type="button" class="btn btn-outline" data-e2ee-action="export">Скачать файл восстановления</button>';
      }
      actions += '<input type="file" id="bmE2EERecoveryFile" accept=".json,application/json" hidden>';
      if (status === 'off') {
        actions += '<button type="button" class="btn btn-primary" data-e2ee-action="request-enable" ' + (!allKeys || !trusted ? 'disabled' : '') + '>Запросить включение E2EE</button>';
        if (!allKeys) actions += '<p class="bm-e2ee-hint">Сначала оба участника должны подготовить ключи. Ключи можно создать в этом чате.</p>';
        else if (!trusted) actions += '<p class="bm-e2ee-hint">Перед включением сверьте отпечаток ключа собеседника по независимому каналу и подтвердите его выше.</p>';
      } else if (status === 'pending_on') {
        actions += requester === userId()
          ? '<button type="button" class="btn btn-outline" data-e2ee-action="cancel-enable">Отменить запрос</button>'
          : '<button type="button" class="btn btn-primary" data-e2ee-action="accept-enable" ' + (!mine || !mine.hasKey || !trusted ? 'disabled' : '') + '>Согласиться и включить E2EE</button>';
      } else if (status === 'on') {
        actions += '<button type="button" class="btn btn-outline" data-e2ee-action="request-disable">Запросить отключение E2EE</button>';
      } else if (status === 'pending_off') {
        actions += requester === userId()
          ? '<button type="button" class="btn btn-outline" data-e2ee-action="cancel-disable">Отменить запрос отключения</button>'
          : '<button type="button" class="btn btn-outline" data-e2ee-action="accept-disable">Подтвердить отключение</button>';
      }
    }
    return '<section class="bm-chat-e2ee-panel" data-e2ee-chat="' + esc(chatId) + '">' +
      '<div class="bm-e2ee-top"><div><strong>Сквозное шифрование (E2EE · тестовая версия)</strong><span class="bm-e2ee-state">' + esc(statusText) + '</span></div><span class="bm-e2ee-lock">🔐</span></div>' +
      '<p class="bm-e2ee-description">' + esc(secureDescription) + '</p>' +
      (config.e2eeIsParticipant && hasTwo ? '<div class="bm-e2ee-participants">' + participantRows(config) + '</div>' : '') +
      actions +
      (activeMode(status) ? '<p class="bm-e2ee-warning">Тестовая версия: не используйте для сверхчувствительных данных до независимого аудита. Double Ratchet отсутствует. Новые файлы и голосовые отключены, старые сообщения и вложения остаются без E2EE.</p>' : '') +
      (status === 'off' && (typeof bmEscrowChatState !== 'undefined' && bmEscrowChatState.messages || []).some(m => m.encrypted) ? '<p class="bm-e2ee-hint">E2EE сейчас выключено, но в истории есть сообщения, зашифрованные ранее. Для чтения им по-прежнему нужен ключ восстановления.</p>' : '') +
      '</section>';
  }
  function installPanel(config, chatId) {
    const host = document.getElementById('chatWorkspace');
    const header = host && host.querySelector('.chat-workspace-header');
    if (!header || host.querySelector('.bm-chat-e2ee-panel')) return;
    header.insertAdjacentHTML('afterend', panelMarkup(config, chatId));
    if (activeMode(config.e2eeStatus)) {
      const attach = host.querySelector('.chat-attach-actions');
      if (attach) attach.hidden = true;
      const preview = host.querySelector('#chatFilePreview');
      if (preview) preview.hidden = true;
      const input = host.querySelector('#chatMessageInput');
      if (input) input.placeholder = 'Сообщение будет зашифровано на этом устройстве…';
      const storageHint = host.querySelector('#chatStorageInfo');
      if (storageHint) storageHint.textContent = 'E2EE включено. Вложения и голосовые сообщения временно недоступны.';
    }
  }

  window.renderChatWorkspace = function (chat, result, scrollState) {
    const config = { ...(chat || {}), ...((result && result.chat) || {}) };
    const chatId = String(chat && chat.id || activeChatId());
    activeView = { ...config, chatId };
    if (typeof originalRenderWorkspace === 'function') originalRenderWorkspace(chat, result, scrollState);
    installPanel(config, chatId);
  };

  window.bmRenderChatMessages = function (messages, scrollState) {
    const source = Array.isArray(messages) ? messages : [];
    const config = activeView || {};
    const hasEncryptedHistory = source.some(m => m.encrypted);
    if (!activeMode(config.e2eeStatus) && !hasEncryptedHistory) return originalRenderMessages.call(this, source, scrollState);
    const token = ++messageRenderToken;
    const placeholders = source.map(m => m.encrypted
      ? { ...m, body: '🔒 Зашифрованное сообщение — проверяем ключ…', canEdit: false, canForward: false, attachments: [] }
      : { ...m, body: (hasEncryptedHistory || activeMode(config.e2eeStatus)) && m.body ? '🔓 Старое сообщение без E2EE:\n' + m.body : m.body, canEdit: false, canForward: false });
    originalRenderMessages.call(this, placeholders, scrollState);
    (async () => {
      const id = userId();
      const participants = config.e2eeParticipants || [];
      let identity = null, localFingerprint = '';
      try {
        identity = await getLocalIdentity(id);
        if (identity) localFingerprint = await E2EE.fingerprintIdentityBundle(await publicBundle(identity));
      } catch (error) { console.warn('E2EE local key access failed:', error); }
      const me = participants.find(p => Number(p.userId) === id);
      const decoded = await Promise.all(source.map(async m => {
        if (!m.encrypted) return {
          ...m,
          body: (hasEncryptedHistory || activeMode(config.e2eeStatus)) && m.body ? '🔓 Старое сообщение без E2EE:\n' + m.body : m.body,
          canEdit: false, canForward: false
        };
        try {
          if (!config.e2eeIsParticipant || !me) throw new Error('Этот аккаунт не является участником E2EE.');
          if (!identity) throw new Error('На этом устройстве нет ключа. Восстановите его из файла.');
          if (!me.fingerprint || localFingerprint !== me.fingerprint) throw new Error('Локальный ключ не совпадает с публичным ключом аккаунта. Восстановите правильный файл.');
          const sender = participants.find(p => Number(p.userId) === Number(m.senderUserId));
          if (!sender || !sender.bundle) throw new Error('Не найден публичный ключ отправителя.');
          if (Number(sender.userId) !== id) {
            if (await E2EE.fingerprintIdentityBundle(sender.bundle) !== sender.fingerprint) throw new Error('Публичный ключ собеседника не совпадает с опубликованным отпечатком.');
            if (!isPeerTrusted(sender)) throw new Error('Отпечаток собеседника ещё не подтверждён или изменился.');
          }
          const packet = JSON.parse(m.body);
          const payload = await E2EE.decryptMessage({
            chatId: config.chatId,
            senderId: String(m.senderUserId),
            recipientId: String(id),
            encryptedMessage: packet,
            identity,
            senderSigningPublicKey: sender.bundle.signingKey
          });
          return { ...m, body: String(payload && payload.text || ''), encrypted: true, canEdit: false, canForward: false, attachments: [] };
        } catch (error) {
          return { ...m, body: '🔒 Не удалось расшифровать: ' + String(error && error.message || 'неизвестная ошибка'), encrypted: true, canEdit: false, canForward: false, attachments: [] };
        }
      }));
      if (token === messageRenderToken && activeChatId() === String(config.chatId)) originalRenderMessages.call(this, decoded, scrollState);
    })();
  };

  window.bmSendChatMessage = async function (textValue, files) {
    const config = activeView || {};
    if (!activeMode(config.e2eeStatus)) return originalSendMessage.call(this, textValue, files);
    const chatId = config.chatId;
    const plainText = String(textValue || '').trim();
    if (!plainText && !(files && files.length)) return;
    const sendButton = document.getElementById('chatSendBtn');
    if (sendButton) sendButton.disabled = true;
    try {
      if (files && files.length) throw new Error('В режиме E2EE вложения и голосовые отключены. Отправьте текстовое сообщение.');
      const id = userId();
      const identity = await getLocalIdentity(id);
      if (!identity) throw new Error('Для E2EE на этом устройстве нужен ключ. Восстановите его из файла.');
      const participants = config.e2eeParticipants || [];
      const own = participants.find(p => Number(p.userId) === id);
      const peer = participants.find(p => Number(p.userId) !== id);
      if (!own || !peer || !peer.bundle || !own.bundle) throw new Error('Не найдены публичные ключи обоих участников. Обновите чат.');
      const fingerprint = await E2EE.fingerprintIdentityBundle(await publicBundle(identity));
      if (fingerprint !== own.fingerprint) throw new Error('Локальный ключ не совпадает с зарегистрированным. Восстановите исходный файл ключа.');
      if (await E2EE.fingerprintIdentityBundle(peer.bundle) !== peer.fingerprint) throw new Error('Публичный ключ собеседника не совпадает с отпечатком. Отправка остановлена.');
      if (!isPeerTrusted(peer)) throw new Error('Сначала сверьте и подтвердите отпечаток ключа собеседника.');
      const encryptedPayload = await E2EE.encryptMessage({
        chatId,
        senderId: String(id),
        identity,
        recipients: [{ userId: String(peer.userId), publicKey: peer.bundle.encryptionKey }],
        payload: { text: plainText }
      });
      await apiRequest('/api/chats/' + encodeURIComponent(chatId) + '/messages', {
        method: 'POST',
        body: JSON.stringify({ encryptedPayload })
      });
      const input = document.getElementById('chatMessageInput');
      if (input) input.value = '';
      await refreshCurrentChat();
    } catch (error) {
      showToast(error.message || 'Сообщение не отправлено.', 'error');
    } finally {
      if (sendButton && document.getElementById('chatSendBtn')) sendButton.disabled = false;
    }
  };

  document.addEventListener('click', async event => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const trust = target.closest('[data-e2ee-trust]');
    if (trust) {
      event.preventDefault();
      const participant = (activeView && activeView.e2eeParticipants || []).find(p => Number(p.userId) === Number(trust.dataset.e2eeTrust));
      if (!participant || !participant.fingerprint || !participant.bundle) return;
      const computedFingerprint = await E2EE.fingerprintIdentityBundle(participant.bundle);
      if (computedFingerprint !== participant.fingerprint) {
        showToast('Публичный ключ собеседника не совпадает с опубликованным отпечатком. Не включайте E2EE.', 'error');
        return;
      }
      const previous = localStorage.getItem(trustKey(participant.userId));
      const warning = previous && previous !== participant.fingerprint
        ? 'Отпечаток изменился. Это может означать смену ключа собеседника или попытку подмены. Подтверждайте только после независимой сверки с собеседником.'
        : 'Сверьте этот отпечаток с собеседником по независимому каналу связи (не в этом чате). Продолжайте только если все группы совпадают.';
      if (!window.confirm(warning + '\n\n' + participant.displayName + '\n' + participant.fingerprint + '\n\nПодтвердить именно этот отпечаток?')) return;
      localStorage.setItem(trustKey(participant.userId), participant.fingerprint);
      await refreshCurrentChat();
      return;
    }
    const actionButton = target.closest('[data-e2ee-action]');
    if (!actionButton) return;
    event.preventDefault();
    const action = actionButton.dataset.e2eeAction;
    const config = activeView || {};
    const input = document.getElementById('bmE2EERecoveryFile');
    try {
      actionButton.disabled = true;
      if (action === 'prepare') {
        await prepareNewIdentity(config);
      } else if (action === 'restore') {
        if (input) input.click();
        return;
      } else if (action === 'export') {
        await exportRecovery();
      } else {
        if (['request-enable','accept-enable'].includes(action)) {
          await ensureLocalIdentityReady(config);
          if (!allPeerKeysTrusted(config)) throw new Error('Сначала сверьте и подтвердите отпечаток ключа собеседника.');
          for (const participant of (config.e2eeParticipants || []).filter(p => Number(p.userId) !== userId())) {
            if (await E2EE.fingerprintIdentityBundle(participant.bundle) !== participant.fingerprint) {
              throw new Error('Публичный ключ собеседника не совпадает с отпечатком. E2EE не включён.');
            }
          }
        }
        await apiRequest('/api/chats/' + encodeURIComponent(config.chatId) + '/e2ee', {
          method: 'POST', body: JSON.stringify({ action })
        });
        showToast(action.includes('enable') ? 'Запрос E2EE обработан.' : 'Настройка E2EE обновлена.', 'success');
      }
      await refreshCurrentChat();
    } catch (error) {
      showToast(error.message || 'Не удалось изменить настройку E2EE.', 'error');
    } finally {
      if (actionButton.isConnected) actionButton.disabled = false;
    }
  });

  document.addEventListener('change', async event => {
    if (event.target && event.target.id === 'bmE2EERecoveryFile') {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (!file) return;
      try {
        await restoreIdentity(file);
        await refreshCurrentChat();
      } catch (error) {
        showToast(error.message || 'Не удалось восстановить ключ E2EE.', 'error');
      }
    }
  });

  if (typeof originalChatListItem === 'function') {
    window.bmChatListItem = function (chat) {
      const copy = { ...chat };
      if (activeMode(copy.e2eeStatus)) copy.lastMessage = '🔒 Зашифрованное сообщение';
      return originalChatListItem(copy);
    };
  }

  const style = document.createElement('style');
  style.id = 'bm-chat-e2ee-styles';
  style.textContent =
    '.bm-chat-e2ee-panel{margin:0 0 14px;padding:14px 16px;border:1px solid var(--border);border-radius:12px;background:rgba(35,42,61,.38);display:flex;flex-direction:column;gap:10px}' +
    '.bm-e2ee-top{display:flex;align-items:center;justify-content:space-between;gap:12px}' +
    '.bm-e2ee-top>div{display:flex;align-items:center;gap:10px;flex-wrap:wrap}' +
    '.bm-e2ee-top strong{font-size:.92rem;color:var(--text)}' +
    '.bm-e2ee-state{font-size:.78rem;color:var(--text-muted);border:1px solid var(--border);border-radius:999px;padding:3px 9px}' +
    '.bm-e2ee-lock{font-size:1.2rem}' +
    '.bm-e2ee-description,.bm-e2ee-hint,.bm-e2ee-warning{font-size:.8rem;line-height:1.5;margin:0;color:var(--text-muted)}' +
    '.bm-e2ee-warning{color:#e8c98c}' +
    '.bm-e2ee-participants{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:8px}' +
    '.bm-e2ee-participant{min-width:0;padding:9px 10px;border:1px solid var(--border);border-radius:9px;background:rgba(0,0,0,.12);display:flex;flex-direction:column;gap:6px}' +
    '.bm-e2ee-participant-head{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:.78rem}' +
    '.bm-e2ee-participant-head span{color:var(--text-muted)}' +
    '.bm-e2ee-participant code{font-size:.68rem;line-height:1.5;overflow-wrap:anywhere;white-space:normal;color:var(--text-muted)}' +
    '.bm-chat-e2ee-panel button{align-self:flex-start;max-width:100%}' +
    '.bm-chat-e2ee-panel .btn:disabled{opacity:.45;cursor:not-allowed}' +
    '.bm-chat-e2ee-panel .bm-e2ee-trust{font-size:.72rem;padding:5px 9px}' +
    '.bm-chat-e2ee-panel .chat-attach-actions[hidden]{display:none!important}' +
    '@media(max-width:640px){.bm-e2ee-top>div{align-items:flex-start;flex-direction:column;gap:5px}.bm-e2ee-participants{grid-template-columns:1fr}}';
  document.head.appendChild(style);
})();
