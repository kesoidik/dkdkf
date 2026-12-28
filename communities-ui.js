(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const esc = value => typeof window.escapeHtml === 'function' ? window.escapeHtml(String(value == null ? '' : value)) : String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const state = { scope:'mine', kind:'', query:'', items:[], activeId:'', space:null, messages:[], members:[], topics:[], requests:[], tab:'messages', topicId:'', messageQuery:'', replyToId:'', polling:null, editorMode:'create', editorFile:null, selectedMember:null, inviteToken:'' };
  const page = () => $('#page-communities');
  const notify = (message,type='info') => { if(typeof window.showToast==='function')window.showToast(message,type); };
  const api = (path,options={}) => window.apiRequest(path,{...options,body:options.body===undefined?undefined:(typeof options.body==='string'?options.body:JSON.stringify(options.body))});
  const base = id => '/api/communities/'+encodeURIComponent(id);
  const messagesUrl = id => {const params=new URLSearchParams();if(state.topicId)params.set('topicId',state.topicId);if(state.messageQuery)params.set('q',state.messageQuery);return base(id)+'/messages'+(params.toString()?'?'+params.toString():'');};
  const date = value => new Date(Number(value)||Date.now()).toLocaleString('ru-RU',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'});
  const avatar = (url,name,size='') => url ? '<img class="community-avatar '+size+'" src="'+esc(url)+'" alt="" data-bm-hide-on-error>' : '<span class="community-avatar community-avatar--empty '+size+'" aria-hidden="true">👥</span>';
  const typeLabel = kind => kind==='channel'?'Канал':'Группа';
  const canUse = () => typeof currentUser !== 'undefined' && Boolean(currentUser);
  function syncNav(){const nav=$('#communitiesNav');if(nav)nav.hidden=!canUse();}
  async function loadList(){
    if(!canUse())return;
    const params=new URLSearchParams({scope:state.scope});
    if(state.kind)params.set('kind',state.kind);
    if(state.query)params.set('q',state.query);
    const host=$('#communityList');if(host)host.innerHTML='<p class="empty-state">Загружаем…</p>';
    try{
      const result=await api('/api/communities?'+params.toString());
      state.items=Array.isArray(result.communities)?result.communities:[];
      renderList();
    }catch(error){if(host)host.innerHTML='<p class="empty-state">'+esc(error.message||'Не удалось загрузить сообщества.')+'</p>';}
  }
  function renderList(){
    const host=$('#communityList');if(!host)return;
    if(!state.items.length){host.innerHTML='<div class="community-list-empty"><strong>'+ (state.scope==='discover'?'Ничего не найдено':'У вас пока нет сообществ') +'</strong><p>'+(state.scope==='discover'?'Попробуйте изменить запрос.':'Создайте группу или найдите публичное сообщество.')+'</p></div>';return;}
    host.innerHTML=state.items.map(item=>'<button type="button" class="community-list-item'+(state.activeId===item.id?' active':'')+'" data-community-open="'+esc(item.id)+'">'+
      avatar(item.avatarUrl,item.title)+
      '<span class="community-list-copy"><strong>'+esc(item.title)+'</strong><small>'+esc(typeLabel(item.kind))+' · '+esc(item.memberCount)+' участников</small><span>'+esc(item.description|| (item.visibility==='private'?'Приватное сообщество':'Публичное сообщество'))+'</span></span>'+
      '<span class="community-visibility" title="'+(item.visibility==='private'?'Приватное':'Публичное')+'">'+(item.unreadCount?'<span class="chat-unread-pill">'+(Number(item.unreadCount)>99?'99+':Number(item.unreadCount))+'</span>':'')+(item.visibility==='private'?'🔒':'🌐')+'</span></button>').join('');
  }
  async function openSpace(id,keepTab=false){
    state.activeId=id;state.replyToId='';
    const host=$('#communityWorkspace');if(host)host.innerHTML='<div class="community-empty"><strong>Открываем сообщество…</strong></div>';
    try{
      const result=await api(base(id));state.space=result.community;
      if(!keepTab)state.tab='messages';
      const [messageResult,memberResult,topicResult]=await Promise.all([
        state.space.canRead?api(messagesUrl(id)).catch(()=>({messages:[]})):Promise.resolve({messages:[]}),
        api(base(id)+'/members').catch(()=>({members:[],visible:false})),
        state.space.isMember&&state.space.kind==='group'?api(base(id)+'/topics').catch(()=>({topics:[]})):Promise.resolve({topics:[]})
      ]);
      state.messages=messageResult.messages||[];state.members=memberResult.members||[];state.memberListVisible=memberResult.visible!==false;state.topics=topicResult.topics||[];
      renderWorkspace();renderList();
    }catch(error){state.space=null;if(host)host.innerHTML='<div class="community-empty"><strong>Не удалось открыть сообщество</strong><p>'+esc(error.message||'Попробуйте ещё раз.')+'</p></div>';notify(error.message||'Не удалось открыть сообщество.','error');}
  }
  function renderWorkspace(){
    const host=$('#communityWorkspace'),s=state.space;if(!host||!s)return;
    const team=(s.team||[]).length?'<div class="community-team">'+s.team.map(person=>'<div class="community-team-person">'+avatar(person.avatarUrl,person.displayName,'community-avatar--small')+'<span><strong>'+esc(person.displayName)+'</strong><small>'+(person.role==='owner'?'Владелец':'Администратор')+'</small></span><a href="#" data-bm-profile="'+Number(person.userId)+'">Профиль</a></div>').join('')+'</div>':'';
    const canJoin=!s.isMember&&s.visibility==='public'||(!s.isMember&&s.joinPolicy==='request');
    const actions='<div class="community-head-actions">'+
      (s.isMember&&s.canManageInvites?'<button type="button" class="btn btn-outline" data-community-invite>Пригласить</button>':'')+
      (s.visibility==='public'&&s.slug?'<button type="button" class="btn btn-outline" data-community-share>Поделиться</button>':'')+
      (s.isMember&&s.canManageInfo?'<button type="button" class="btn btn-outline" data-community-edit>Настройки</button>':'')+
      (s.isMember&&s.canManageMembers?'<button type="button" class="btn btn-outline" data-community-join-requests>Заявки '+(s.pendingRequests?'('+s.pendingRequests+')':'')+'</button>':'')+
      (s.isMember&&s.role!=='owner'?'<button type="button" class="btn btn-outline" data-community-leave>Покинуть</button>':'')+
      (canJoin?'<button type="button" class="btn btn-primary" data-community-join>'+(s.joinPolicy==='request'&&s.visibility==='private'?'Подать заявку':'Вступить')+'</button>':'')+
      '</div>';
    const tabButtons='<nav class="community-tabs" aria-label="Разделы сообщества">'+
      '<button type="button" data-community-tab="messages" class="'+(state.tab==='messages'?'active':'')+'">Публикации и чат</button>'+
      '<button type="button" data-community-tab="members" class="'+(state.tab==='members'?'active':'')+'">Участники</button>'+
      (s.canManageInfo?'<button type="button" data-community-tab="settings" class="'+(state.tab==='settings'?'active':'')+'">Управление</button>':'')+
      '</nav>';
    host.innerHTML='<header class="community-workspace-header">'+
      avatar(s.avatarUrl,s.title,'community-avatar--large')+
      '<div class="community-header-copy"><span class="right-sidebar-eyebrow">'+esc(typeLabel(s.kind))+' · '+(s.visibility==='private'?'ПРИВАТНОЕ':'ПУБЛИЧНОЕ')+'</span><h2>'+esc(s.title)+'</h2><p>'+esc(s.description||'Описание не добавлено.')+'</p><small>'+Number(s.memberCount||0)+' участников · '+(s.isMember?'Вы состоите в сообществе':'Вы не участник')+'</small></div>'+actions+'</header>'+
      (team||'')+tabButtons+'<div class="community-tab-body" id="communityTabBody">'+renderTabBody()+'</div>';
    hydrateAttachments(host);
  }
  function renderTabBody(){
    const s=state.space;if(!s)return '';
    if(state.tab==='members')return renderMembers();
    if(state.tab==='settings')return renderManagement();
    return renderMessages();
  }
  function renderMembers(){
    const s=state.space;
    if(!state.memberListVisible)return '<div class="community-empty"><strong>Список участников скрыт</strong><p>Владелец ограничил просмотр списка.</p></div>';
    return '<div class="community-members-toolbar"><strong>Участники · '+Number(s.memberCount||0)+'</strong><span>Владелец и администраторы отображаются согласно настройкам приватности.</span></div>'+
      (state.members.length?'<div class="community-member-list">'+state.members.map(member=>'<div class="community-member-row">'+avatar(member.avatarUrl,member.displayName,'community-avatar--small')+'<div class="community-member-copy"><strong>'+esc(member.displayName)+'</strong><small>'+(member.role==='owner'?'Владелец':member.role==='admin'?'Администратор':'Участник')+'</small></div><a href="#" data-bm-profile="'+Number(member.userId)+'">Профиль</a>'+
        (s.canManageMembers&&member.role!=='owner'&&(member.role!=='admin'||s.canManageAdmins)?'<button type="button" class="btn btn-outline" data-community-member-edit="'+Number(member.userId)+'">Права</button><button type="button" class="btn btn-outline" data-community-member-remove="'+Number(member.userId)+'">Удалить</button>':'')+'</div>').join('')+'</div>':'<p class="empty-state">Список участников недоступен.</p>');
  }
  function renderManagement(){
    const s=state.space;
    return '<div class="community-management-grid">'+
      '<div class="community-setting-card"><strong>Основная информация</strong><p>Название, описание, аватарка, тип доступа и ссылки.</p><button class="btn btn-outline" data-community-edit>Изменить информацию</button></div>'+
      '<div class="community-setting-card"><strong>Приглашения</strong><p>Создавайте ссылки с ограничением срока и числа вступлений, отзывайте старые ссылки.</p><button class="btn btn-outline" data-community-invite>Создать ссылку</button><button class="btn btn-outline" data-community-invites>Управление ссылками</button></div>'+
      '<div class="community-setting-card"><strong>Модерация</strong><p>Выдавайте роли, ограничивайте участников, удаляйте сообщения и смотрите историю действий.</p><button class="btn btn-outline" data-community-audit>Журнал действий</button></div>'+
      (s.kind==='group'&&s.canManageTopics?'<div class="community-setting-card"><strong>Темы группы</strong><p>Разделите большую переписку на тематические разделы.</p><button class="btn btn-outline" data-community-topic-add>Добавить тему</button></div>':'')+
      (s.canManageMembers?'<div class="community-setting-card"><strong>Заявки на вступление</strong><p>Рассмотрите запросы пользователей на вступление.</p><button class="btn btn-outline" data-community-join-requests>Открыть заявки</button></div>':'')+
      (s.kind==='channel'?'<div class="community-setting-card"><strong>Статистика канала</strong><p>Просмотры публикаций отображаются рядом с каждым сообщением.</p></div>':'')+
      (s.canManageMembers||s.canModerate?'<div class="community-setting-card"><strong>Жалобы</strong><p>Проверяйте сообщения, на которые пожаловались участники.</p><button class="btn btn-outline" data-community-reports>Открыть жалобы</button></div>':'')+
      (s.kind==='channel'&&s.discussionGroupId?'<div class="community-setting-card"><strong>Обсуждения публикаций</strong><p>Комментарии открываются в связанной группе.</p><button class="btn btn-outline" data-community-discussion="'+esc(s.discussionGroupId)+'">Открыть обсуждение</button></div>':'')+
      (s.role==='owner'?'<div class="community-setting-card"><strong>Передача владения</strong><p>Передать управление другому участнику. После подтверждения действие сразу изменит владельца.</p><button class="btn btn-outline" data-community-transfer>Передать владельца</button></div><div class="community-setting-card community-setting-card--danger"><strong>Удалить сообщество</strong><p>Удалятся история сообщений, вложения, подписчики и связанная группа обсуждений. Это действие нельзя отменить.</p><button class="btn btn-outline" data-community-delete>Удалить сообщество</button></div>':'')+'</div>';
  }
  function renderMessages(){
    const s=state.space;
    if(!s.canRead&&!s.isMember)return '<div class="community-empty"><strong>Вступите, чтобы читать сообщения</strong><p>Публичная история скрыта настройками этого сообщества.</p></div>';
    const topicSelector=s.kind==='group'&&state.topics.length?'<label class="community-topic-filter"><span>Тема</span><select id="communityTopicSelect"><option value="">Все темы</option>'+state.topics.map(t=>'<option value="'+Number(t.id)+'" '+(String(state.topicId)===String(t.id)?'selected':'')+'>'+esc(t.title)+'</option>').join('')+'</select></label>':'';
    const historySearch='<form id="communityHistorySearchForm" class="community-history-search"><input id="communityHistorySearch" type="search" maxlength="80" value="'+esc(state.messageQuery)+'" placeholder="Поиск по истории сообщений"><button type="submit" class="btn btn-outline">Найти</button>'+(state.messageQuery?'<button type="button" class="btn btn-outline" data-community-history-reset>Сброс</button>':'')+'</form>';
    const messages=state.messages.map(message=>{
      const poll=message.poll?'<div class="community-poll"><strong>'+esc(message.poll.question)+'</strong>'+message.poll.options.map(option=>'<button type="button" class="community-poll-option '+(option.selected?'selected':'')+'" data-poll-vote="'+message.poll.id+'" data-poll-option="'+option.index+'" '+(message.poll.closed?'disabled':'')+'><span>'+esc(option.label)+'</span><b>'+option.votes+'</b></button>').join('')+'<small>'+(message.poll.multipleAnswers?'Можно выбрать несколько вариантов':'Один вариант ответа')+(message.poll.closed?' · Опрос завершён':'')+'</small></div>':'';
      const files=(message.attachments||[]).map(file=>'<button type="button" class="community-file" data-community-download="'+esc(file.url)+'" data-community-name="'+esc(file.name)+'">⇩ '+esc(file.name)+' · '+formatBytes(file.sizeBytes)+'</button>').join('');
      const media=(message.attachments||[]).filter(file=>String(file.type).startsWith('image/')).map(file=>'<img class="community-message-image" alt="'+esc(file.name)+'" data-community-media="'+esc(file.url)+'">').join('');
      const reactions=(message.reactions||[]).map(reaction=>'<button type="button" class="community-reaction '+(reaction.mine?'selected':'')+'" data-community-react="'+Number(message.id)+'" data-reaction="'+esc(reaction.reaction)+'">'+esc(reaction.reaction)+' '+reaction.count+'</button>').join('');
      const canPin=s.canPinMessages===true,canDeleteOthers=s.canDeleteMessages===true;
      const reply=message.replyToId?'<small class="community-reply-ref">Ответ на сообщение #'+message.replyToId+'</small>':'';
      const discussionButton=s.kind==='channel'&&s.discussionGroupId&&message.discussionTopicId?'<button type="button" class="community-post-comments" data-community-discussion-topic="'+Number(message.discussionTopicId)+'" data-community-discussion-group="'+esc(s.discussionGroupId)+'">Комментарии · '+Number(message.discussionCount||0)+'</button>':'';
      return '<article class="community-message" data-community-message="'+Number(message.id)+'">'+
        '<div class="community-message-author">'+avatar(message.authorAvatarUrl,message.authorName,'community-avatar--tiny')+'<strong>'+esc(message.authorName)+'</strong><time>'+date(message.createdAt)+'</time>'+(message.pinnedAt?'<span class="community-pin-label">Закреплено</span>':'')+(message.isScheduled?'<span class="community-scheduled-label">Запланировано · '+date(message.publishAt)+'</span>':'')+(s.kind==='channel'?'<span class="community-view-count">◉ '+Number(message.viewCount||0)+'</span>':'')+'</div>'+
        (message.body?'<div class="community-message-text">'+esc(message.body).replace(/\n/g,'<br>')+'</div>':'')+reply+poll+media+files+
        '<div class="community-message-footer">'+discussionButton+reactions+(s.isMember?'<button type="button" data-community-reply="'+Number(message.id)+'">Ответить</button><button type="button" data-community-report="'+Number(message.id)+'">Пожаловаться</button>':'')+
        (canPin?'<button type="button" data-community-pin="'+Number(message.id)+'">'+(message.pinnedAt?'Открепить':'Закрепить')+'</button>':'')+
        (Number(message.authorUserId)===Number((typeof currentUser !== 'undefined' ? currentUser : null)?.id)||canDeleteOthers?'<button type="button" data-community-edit-message="'+Number(message.id)+'">Изменить</button><button type="button" data-community-delete-message="'+Number(message.id)+'">Удалить</button>':'')+
        '</div></article>';
    }).join('');
    const composer=s.canPost?'<form id="communityComposer" class="community-composer">'+
      (state.replyToId?'<div class="community-replying">Ответ на сообщение #'+Number(state.replyToId)+' <button type="button" data-community-cancel-reply>Отмена</button></div>':'')+
      '<textarea id="communityMessageText" rows="2" maxlength="10000" placeholder="'+(s.kind==='channel'?'Новая публикация…':'Сообщение в группу…')+'"></textarea>'+(s.kind==='channel'?'<label class="community-schedule-field">Отложенная публикация (необязательно)<input id="communityScheduleAt" type="datetime-local"><small>Можно запланировать на срок до 30 дней.</small></label>':'')+
      '<div class="community-composer-toolbar"><label class="btn btn-outline community-attach">＋ Файлы<input id="communityFiles" type="file" multiple hidden></label><span id="communityFileNames"></span><div><button type="button" class="btn btn-outline" data-community-poll>Опрос</button><button type="submit" class="btn btn-primary">Опубликовать</button></div></div></form>':
      (s.isMember?'<div class="community-readonly-note">Отправка сообщений для вас отключена настройками или правами администратора.</div>':'');
    const discussion=s.kind==='channel'&&s.discussionGroupId?'<div class="community-discussion-bar"><span>Обсуждения публикаций находятся в связанной группе.</span><button type="button" class="btn btn-outline" data-community-discussion="'+esc(s.discussionGroupId)+'">Открыть комментарии</button></div>':'';
    return '<div class="community-messages-toolbar">'+(s.kind==='group'?'Групповая переписка':'Публикации канала')+topicSelector+historySearch+'</div>'+
      '<div class="community-message-list" id="communityMessageList">'+(messages||(state.messageQuery?'<p class="community-no-messages">Ничего не найдено по этому запросу.</p>':'<p class="community-no-messages">Пока нет сообщений.</p>'))+'</div>'+discussion+composer;
  }
  function formatBytes(value){const n=Number(value)||0;return n<1024?n+' Б':n<1024*1024?(n/1024).toFixed(1)+' КБ':(n/1024/1024).toFixed(1)+' МБ';}
  function hydrateAttachments(host){
    host.querySelectorAll('[data-community-media]').forEach(async node=>{if(node.dataset.loading)return;node.dataset.loading='1';try{const blob=await window.bmFetchPrivateBlob(node.dataset.communityMedia),url=URL.createObjectURL(blob);node.src=url;node.dataset.objectUrl=url;}catch{node.remove();}});
  }
  function openEditor(mode,space=null){
    state.editorMode=mode;state.editorFile=null;
    const modal=$('#communityEditorModal');if(!modal)return;
    const form=$('#communityEditorForm');form.reset();
    $('#communityEditorHeading').textContent=mode==='create'?'Создать сообщество':'Настройки сообщества';
    $('#communityEditorKind').disabled=mode==='edit';
    if(space){
      $('#communityEditorKind').value=space.kind;$('#communityEditorName').value=space.title;$('#communityEditorDescription').value=space.description||'';
      $('#communityEditorVisibility').value=space.visibility;$('#communityEditorSlug').value=space.slug||'';
      $('#communityEditorJoinPolicy').value=space.joinPolicy||'open';$('#communityEditorHistory').checked=space.allowHistory;
      $('#communityEditorMemberSend').checked=space.membersCanSend;$('#communityEditorMembersVisibility').value=space.memberVisibility||'members';
      $('#communityEditorAdminsVisibility').value=space.adminVisibility||'members';$('#communityEditorSlowMode').value=Number(space.slowModeSeconds||0);
      $('#communityEditorDiscussion').checked=Boolean(space.discussionGroupId);
    }else{
      $('#communityEditorKind').value='group';$('#communityEditorVisibility').value='public';$('#communityEditorJoinPolicy').value='open';
      $('#communityEditorHistory').checked=true;$('#communityEditorMemberSend').checked=true;
      $('#communityEditorMembersVisibility').value='members';$('#communityEditorAdminsVisibility').value='members';$('#communityEditorDiscussion').checked=true;$('#communityEditorSlowMode').value='0';
    }
    $('#communityEditorDiscussionWrap').hidden=$('#communityEditorKind').value!=='channel';
    modal.hidden=false;modal.classList.add('open');
  }
  function closeEditor(){const modal=$('#communityEditorModal');if(modal){modal.hidden=true;modal.classList.remove('open');}}
  function fileData(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve({name:file.name,type:file.type,data:String(reader.result)});reader.onerror=()=>reject(new Error('Не удалось прочитать файл.'));reader.readAsDataURL(file);});}
  async function saveEditor(event){
    event.preventDefault();const button=$('#communityEditorSave');button.disabled=true;
    try{
      const data={kind:$('#communityEditorKind').value,title:$('#communityEditorName').value,description:$('#communityEditorDescription').value,visibility:$('#communityEditorVisibility').value,slug:$('#communityEditorSlug').value,joinPolicy:$('#communityEditorJoinPolicy').value,allowHistory:$('#communityEditorHistory').checked,membersCanSend:$('#communityEditorMemberSend').checked,memberVisibility:$('#communityEditorMembersVisibility').value,adminVisibility:$('#communityEditorAdminsVisibility').value,slowModeSeconds:Number($('#communityEditorSlowMode').value||0),createDiscussionGroup:$('#communityEditorDiscussion').checked};
      const file=$('#communityEditorAvatar').files?.[0];if(file){if(file.size>1024*1024)throw new Error('Аватар должен быть не больше 1 МБ.');data.avatar=await fileData(file);}
      if(state.editorMode==='create'){
        const result=await api('/api/communities',{method:'POST',body:data});state.activeId=result.community.id;notify('Сообщество создано.','success');
      }else{
        await api(base(state.activeId),{method:'PATCH',body:data});notify('Настройки сообщества сохранены.','success');
      }
      closeEditor();await loadList();if(state.activeId)await openSpace(state.activeId,true);
    }catch(error){notify(error.message||'Не удалось сохранить сообщество.','error');}
    finally{button.disabled=false;}
  }
  async function createInvite(){
    const maxUses=Number(window.prompt('Максимум использований ссылки (0 — без ограничения):','0'));if(!Number.isSafeInteger(maxUses)||maxUses<0){notify('Некорректный лимит ссылки.','error');return;}
    const hours=Number(window.prompt('Срок действия ссылки в часах:','168'));if(!Number.isFinite(hours)||hours<1||hours>8760){notify('Некорректный срок.','error');return;}
    try{const result=await api(base(state.activeId)+'/invites',{method:'POST',body:{maxUses,expiresInHours:hours}});const link=window.location.origin+'/?communityInvite='+result.token;try{await navigator.clipboard.writeText(link);notify('Приглашение создано и скопировано.','success');}catch{window.prompt('Скопируйте ссылку:',link);}}
    catch(error){notify(error.message||'Не удалось создать приглашение.','error');}
  }
  async function showJoinRequests(){
    try{const result=await api(base(state.activeId)+'/join-requests');state.requests=result.requests||[];const host=$('#communityRequestsModal'),list=$('#communityRequestsList');list.innerHTML=state.requests.length?state.requests.map(r=>'<div class="community-member-row">'+avatar(r.avatarUrl,r.displayName,'community-avatar--small')+'<strong>'+esc(r.displayName)+'</strong><button class="btn btn-primary" data-community-request-approve="'+Number(r.id)+'">Принять</button><button class="btn btn-outline" data-community-request-reject="'+Number(r.id)+'">Отклонить</button></div>').join(''):'<p class="empty-state">Новых заявок нет.</p>';host.hidden=false;host.classList.add('open');}
    catch(error){notify(error.message||'Не удалось загрузить заявки.','error');}
  }
  function closeRequests(){const el=$('#communityRequestsModal');if(el){el.hidden=true;el.classList.remove('open');}}
  function openMemberEditor(userId){
    const member=state.members.find(m=>Number(m.userId)===Number(userId));if(!member)return;
    state.selectedMember=member;const modal=$('#communityMemberModal');$('#communityMemberHeading').textContent='Права участника: '+member.displayName;
    $('#communityMemberRole').value=member.role==='admin'?'admin':'member';
    const perms=member.permissions||{};document.querySelectorAll('[data-community-permission]').forEach(input=>{input.checked=perms[input.dataset.communityPermission]===true;input.disabled=state.space.canManageAdmins===false;});
    $('#communityMemberMute').value='0';modal.hidden=false;modal.classList.add('open');
  }
  async function saveMember(event){
    event.preventDefault();if(!state.selectedMember)return;const userId=state.selectedMember.userId;
    const permissions={};document.querySelectorAll('[data-community-permission]').forEach(input=>{permissions[input.dataset.communityPermission]=input.checked;});
    try{await api(base(state.activeId)+'/members/'+userId,{method:'PATCH',body:{role:$('#communityMemberRole').value,permissions,muteMinutes:Number($('#communityMemberMute').value||0)}});$('#communityMemberModal').hidden=true;$('#communityMemberModal').classList.remove('open');await openSpace(state.activeId,true);notify('Права участника обновлены.','success');}
    catch(error){notify(error.message||'Не удалось изменить права.','error');}
  }
  async function sendMessage(event){
    event.preventDefault();const text=$('#communityMessageText')?.value||'',files=Array.from($('#communityFiles')?.files||[]);
    if(!text.trim()&&!files.length)return;
    const button=$('#communityComposer button[type=submit]');button.disabled=true;
    try{const attachments=[];for(const file of files){if(file.size>8*1024*1024)throw new Error('Файл больше 8 МБ: '+file.name);attachments.push(await fileData(file));}
      const topicId=Number($('#communityTopicSelect')?.value||state.topicId||0)||null;
      const scheduleValue=$('#communityScheduleAt')?.value||'',scheduleAt=scheduleValue?new Date(scheduleValue).getTime():null;
      if(scheduleAt!==null&&(!Number.isFinite(scheduleAt)||scheduleAt<Date.now()+60000))throw new Error('Выберите время публикации минимум через минуту.');
      await api(base(state.activeId)+'/messages',{method:'POST',body:{text,attachments,topicId,replyToId:state.replyToId||null,scheduleAt}});
      state.replyToId='';await openSpace(state.activeId,true);notify(scheduleAt?'Публикация запланирована.':'Сообщение опубликовано.','success');
    }catch(error){notify(error.message||'Не удалось отправить сообщение.','error');}
    finally{if(button)button.disabled=false;}
  }
  async function createPoll(){
    const question=window.prompt('Вопрос опроса:');if(!question)return;
    const options=window.prompt('Варианты ответа через | (от 2 до 10):','Вариант 1 | Вариант 2');if(!options)return;
    const items=options.split('|').map(v=>v.trim()).filter(Boolean);
    try{await api(base(state.activeId)+'/polls',{method:'POST',body:{question,options:items}});await openSpace(state.activeId,true);notify('Опрос опубликован.','success');}
    catch(error){notify(error.message||'Не удалось создать опрос.','error');}
  }
  async function redeemInvite(){
    const params=new URLSearchParams(window.location.search),token=params.get('communityInvite'),slug=params.get('communitySlug');if((!token&&!slug)||!canUse())return;
    params.delete('communityInvite');params.delete('communitySlug');const query=params.toString();window.history.replaceState({},'',window.location.pathname+(query?'?'+query:'')+window.location.hash);
    try{const result=token?await api('/api/communities/invites/'+encodeURIComponent(token)+'/redeem',{method:'POST',body:{}}):await api('/api/communities/by-slug/'+encodeURIComponent(slug));state.activeId=result.community.id;state.scope='mine';navigateTo('communities');await loadList();await openSpace(state.activeId);notify(token?'Вы вступили в сообщество.':'Сообщество открыто.','success');}
    catch(error){notify(error.message||'Не удалось открыть сообщество.','error');}
  }
  async function showInvites(){
    try{const result=await api(base(state.activeId)+'/invites'),rows=result.invites||[],modal=$('#communityRequestsModal');$('#communityRequestsHeading').textContent='Ссылки-приглашения';$('#communityRequestsList').innerHTML=rows.length?rows.map(invite=>'<div class="community-report-row"><strong>Приглашение #'+Number(invite.id)+'</strong><small>Использовано: '+Number(invite.usesCount)+' / '+(Number(invite.maxUses)||'∞')+' · действует до: '+(invite.expiresAt?date(invite.expiresAt):'без срока')+'</small><small>Статус: '+(invite.revokedAt?'Отозвана':invite.expiresAt&&Number(invite.expiresAt)<=Date.now()?'Истекла':invite.maxUses&&Number(invite.usesCount)>=Number(invite.maxUses)?'Лимит исчерпан':'Активна')+'</small>'+(!invite.revokedAt&&(!invite.expiresAt||Number(invite.expiresAt)>Date.now())&&(!invite.maxUses||Number(invite.usesCount)<Number(invite.maxUses))?'<button class="btn btn-outline" data-community-invite-revoke="'+Number(invite.id)+'">Отозвать</button>':'')+'</div>').join(''):'<p class="empty-state">Ссылок-приглашений пока нет.</p>';modal.hidden=false;modal.classList.add('open');}
    catch(error){notify(error.message||'Не удалось загрузить приглашения.','error');}
  }
  async function showReports(){
    try{const result=await api(base(state.activeId)+'/reports'),rows=result.reports||[],modal=$('#communityRequestsModal');$('#communityRequestsHeading').textContent='Жалобы на сообщения';$('#communityRequestsList').innerHTML=rows.length?rows.map(r=>'<div class="community-report-row"><strong>#'+Number(r.id)+' · '+esc(({spam:'Спам',scam:'Мошенничество',abuse:'Оскорбления',other:'Другое'})[r.reason]||r.reason)+'</strong><p>'+esc(r.messageText||'Сообщение без текста')+'</p><small>Автор: '+esc(r.messageAuthor?.displayName||'Пользователь')+' · пожаловался: '+esc(r.reporter?.displayName||'Пользователь')+' · '+esc(r.status)+'</small>'+(r.status==='open'?'<div><button class="btn btn-primary" data-community-report-status="resolved" data-community-report-id="'+Number(r.id)+'">Решено</button><button class="btn btn-outline" data-community-report-status="dismissed" data-community-report-id="'+Number(r.id)+'">Отклонить</button></div>':'')+'</div>').join(''):'<p class="empty-state">Новых жалоб нет.</p>';modal.hidden=false;modal.classList.add('open');}
    catch(error){notify(error.message||'Не удалось загрузить жалобы.','error');}
  }
  async function openAudit(){
    try{const result=await api(base(state.activeId)+'/audit');const text=result.events.map(e=>date(e.createdAt)+' · '+e.action).join('\n')||'Записей пока нет.';window.alert('Журнал действий\n\n'+text);}
    catch(error){notify(error.message||'Не удалось загрузить журнал.','error');}
  }
  async function handleClick(event){
    const open=event.target.closest('[data-community-open]');if(open){state.topicId='';state.messageQuery='';await openSpace(open.dataset.communityOpen);return;}
    const filter=event.target.closest('[data-community-scope]');if(filter){state.scope=filter.dataset.communityScope;document.querySelectorAll('[data-community-scope]').forEach(b=>b.classList.toggle('active',b===filter));await loadList();return;}
    const kind=event.target.closest('[data-community-kind]');if(kind){state.kind=kind.dataset.communityKind;document.querySelectorAll('[data-community-kind]').forEach(b=>b.classList.toggle('active',b===kind));await loadList();return;}
    const tab=event.target.closest('[data-community-tab]');if(tab){state.tab=tab.dataset.communityTab;renderWorkspace();return;}
    if(event.target.closest('[data-community-search]')){state.query=$('#communitySearchInput').value.trim();state.scope='discover';document.querySelectorAll('[data-community-scope]').forEach(b=>b.classList.toggle('active',b.dataset.communityScope==='discover'));await loadList();return;}
    if(event.target.closest('[data-community-create]')){openEditor('create');return;}
    if(event.target.closest('[data-community-edit]')){openEditor('edit',state.space);return;}
    if(event.target.closest('[data-community-editor-close]')){closeEditor();return;}
    if(event.target.closest('[data-community-join]')){try{const result=await api(base(state.activeId)+'/join',{method:'POST',body:{}});notify(result.requested?'Заявка на вступление отправлена.':'Вы вступили в сообщество.', 'success');await loadList();await openSpace(state.activeId,true);}catch(error){notify(error.message||'Не удалось вступить.','error');}return;}
    if(event.target.closest('[data-community-leave]')){if(!confirm('Покинуть это сообщество?'))return;try{await api(base(state.activeId)+'/leave',{method:'POST',body:{}});state.scope='mine';await loadList();state.space=null;$('#communityWorkspace').innerHTML='<div class="community-empty"><strong>Вы покинули сообщество</strong></div>';notify('Вы покинули сообщество.','success');}catch(error){notify(error.message||'Не удалось покинуть сообщество.','error');}return;}
    if(event.target.closest('[data-community-history-reset]')){state.messageQuery='';await openSpace(state.activeId,true);return;}
    if(event.target.closest('[data-community-invite]')){await createInvite();return;}
    if(event.target.closest('[data-community-share]')){const link=window.location.origin+'/?communitySlug='+encodeURIComponent(state.space.slug);try{await navigator.clipboard.writeText(link);notify('Ссылка на сообщество скопирована.','success');}catch{window.prompt('Скопируйте публичную ссылку:',link);}return;}
    if(event.target.closest('[data-community-reports]')){await showReports();return;}
    if(event.target.closest('[data-community-invites]')){await showInvites();return;}
    const revokeInvite=event.target.closest('[data-community-invite-revoke]');if(revokeInvite){if(!confirm('Отозвать эту ссылку-приглашение?'))return;try{await api(base(state.activeId)+'/invites/'+revokeInvite.dataset.communityInviteRevoke,{method:'DELETE',body:{}});await showInvites();notify('Ссылка отозвана.','success');}catch(error){notify(error.message||'Не удалось отозвать ссылку.','error');}return;}
    if(event.target.closest('[data-community-delete]')){const title=state.space?.title||'это сообщество';if(!confirm('Удалить «'+title+'» вместе со всей историей и вложениями? Это действие необратимо.'))return;try{await api(base(state.activeId),{method:'DELETE',body:{}});state.activeId='';state.space=null;state.messages=[];await loadList();$('#communityWorkspace').innerHTML='<div class="community-empty"><strong>Сообщество удалено</strong><p>Все его сообщения и вложения удалены.</p></div>';notify('Сообщество удалено.','success');}catch(error){notify(error.message||'Не удалось удалить сообщество.','error');}return;}
    const memberRemove=event.target.closest('[data-community-member-remove]');if(memberRemove){const userId=Number(memberRemove.dataset.communityMemberRemove),member=state.members.find(m=>Number(m.userId)===userId);if(!member)return;const ban=confirm('Заблокировать '+member.displayName+'? Нажмите «Отмена», чтобы просто удалить участника.');const confirmed=ban||confirm('Удалить '+member.displayName+' из сообщества?');if(!confirmed)return;try{await api(base(state.activeId)+'/members/'+userId,{method:'DELETE',body:{ban,reason:ban?'Модерация сообщества':''}});await openSpace(state.activeId,true);notify(ban?'Участник заблокирован.':'Участник удалён.','success');}catch(error){notify(error.message||'Не удалось удалить участника.','error');}return;}
    if(event.target.closest('[data-community-join-requests]')){await showJoinRequests();return;}
    if(event.target.closest('[data-community-requests-close]')){closeRequests();return;}
    if(event.target.closest('[data-community-member-edit]')){openMemberEditor(Number(event.target.closest('[data-community-member-edit]').dataset.communityMemberEdit));return;}
    if(event.target.closest('[data-community-member-close]')){$('#communityMemberModal').hidden=true;$('#communityMemberModal').classList.remove('open');return;}
    if(event.target.closest('[data-community-topic-add]')){const title=prompt('Название новой темы:');if(!title)return;try{await api(base(state.activeId)+'/topics',{method:'POST',body:{title}});await openSpace(state.activeId,true);notify('Тема добавлена.','success');}catch(error){notify(error.message||'Не удалось создать тему.','error');}return;}
    if(event.target.closest('[data-community-discussion]')){state.topicId='';state.messageQuery='';await openSpace(event.target.closest('[data-community-discussion]').dataset.communityDiscussion);return;}
    const postComments=event.target.closest('[data-community-discussion-topic]');if(postComments){state.topicId=String(postComments.dataset.communityDiscussionTopic||'');state.messageQuery='';await openSpace(postComments.dataset.communityDiscussionGroup);return;}
    if(event.target.closest('[data-community-audit]')){await openAudit();return;}
    if(event.target.closest('[data-community-transfer]')){const id=Number(prompt('ID участника, которому передать владение:'));if(!id)return;if(!confirm('Передать владение участнику #'+id+'?'))return;try{await api(base(state.activeId)+'/transfer-owner',{method:'POST',body:{userId:id}});await openSpace(state.activeId,true);notify('Владелец сообщества изменён.','success');}catch(error){notify(error.message||'Не удалось передать владение.','error');}return;}
    const reportAction=event.target.closest('[data-community-report-status]');if(reportAction){try{await api(base(state.activeId)+'/reports/'+reportAction.dataset.communityReportId,{method:'PATCH',body:{status:reportAction.dataset.communityReportStatus}});await showReports();notify('Статус жалобы обновлён.','success');}catch(error){notify(error.message||'Не удалось обновить жалобу.','error');}return;}
    const approve=event.target.closest('[data-community-request-approve],[data-community-request-reject]');if(approve){const accept=approve.hasAttribute('data-community-request-approve'),id=approve.dataset.communityRequestApprove||approve.dataset.communityRequestReject;try{await api(base(state.activeId)+'/join-requests/'+id+'/'+(accept?'approve':'reject'),{method:'POST',body:{}});await showJoinRequests();await openSpace(state.activeId,true);}catch(error){notify(error.message||'Не удалось обработать заявку.','error');}return;}
    if(event.target.closest('[data-community-poll]')){await createPoll();return;}
    if(event.target.closest('[data-community-cancel-reply]')){state.replyToId='';renderWorkspace();return;}
    const reply=event.target.closest('[data-community-reply]');if(reply){state.replyToId=Number(reply.dataset.communityReply);renderWorkspace();$('#communityMessageText')?.focus();return;}
    const pin=event.target.closest('[data-community-pin]');if(pin){try{await api(base(state.activeId)+'/messages/'+pin.dataset.communityPin+'/pin',{method:'POST',body:{}});await openSpace(state.activeId,true);}catch(error){notify(error.message||'Не удалось закрепить сообщение.','error');}return;}
    const report=event.target.closest('[data-community-report]');if(report){const reason=prompt('Причина: spam — спам, scam — мошенничество, abuse — оскорбления, other — другое','other');if(!reason)return;const details=prompt('Дополнительные сведения (необязательно):','')||'';try{await api(base(state.activeId)+'/messages/'+report.dataset.communityReport+'/report',{method:'POST',body:{reason:reason.trim().toLowerCase(),details}});notify('Жалоба отправлена модераторам.','success');}catch(error){notify(error.message||'Не удалось отправить жалобу.','error');}return;}
    const react=event.target.closest('[data-community-react]');if(react){try{await api(base(state.activeId)+'/messages/'+react.dataset.communityReact+'/reactions',{method:'POST',body:{reaction:react.dataset.reaction}});await openSpace(state.activeId,true);}catch(error){notify(error.message||'Не удалось поставить реакцию.','error');}return;}
    const edit=event.target.closest('[data-community-edit-message]');if(edit){const msg=state.messages.find(m=>m.id===Number(edit.dataset.communityEditMessage));const value=prompt('Изменить сообщение:',msg?.body||'');if(value===null)return;try{await api(base(state.activeId)+'/messages/'+edit.dataset.communityEditMessage,{method:'PATCH',body:{text:value}});await openSpace(state.activeId,true);}catch(error){notify(error.message||'Не удалось изменить сообщение.','error');}return;}
    const del=event.target.closest('[data-community-delete-message]');if(del){if(!confirm('Удалить сообщение?'))return;try{await api(base(state.activeId)+'/messages/'+del.dataset.communityDeleteMessage,{method:'DELETE',body:{}});await openSpace(state.activeId,true);}catch(error){notify(error.message||'Не удалось удалить сообщение.','error');}return;}
    const vote=event.target.closest('[data-poll-vote]');if(vote){try{await api(base(state.activeId)+'/polls/'+vote.dataset.pollVote+'/vote',{method:'POST',body:{optionIndex:Number(vote.dataset.pollOption)}});await openSpace(state.activeId,true);}catch(error){notify(error.message||'Не удалось проголосовать.','error');}return;}
    const download=event.target.closest('[data-community-download]');if(download){try{const blob=await window.bmFetchPrivateBlob(download.dataset.communityDownload),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=download.dataset.communityName||'file';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}catch(error){notify(error.message||'Не удалось скачать файл.','error');}return;}
  }
  const originalNavigateTo=navigateTo;
  navigateTo=function(target){
    const result=originalNavigateTo(target);
    if(target==='communities'&&canUse()){
      loadList();
      if(state.activeId)openSpace(state.activeId,true);
    }
    return result;
  };
  function init(){
    if(!page())return;
    syncNav();
    $('#communityEditorForm')?.addEventListener('submit',saveEditor);
    $('#communityMemberForm')?.addEventListener('submit',saveMember);
    page().addEventListener('submit',event=>{if(event.target.id==='communityComposer')sendMessage(event);else if(event.target.id==='communityHistorySearchForm'){event.preventDefault();state.messageQuery=$('#communityHistorySearch').value.trim().slice(0,80);openSpace(state.activeId,true);}});
    page().addEventListener('click',handleClick);
    page().addEventListener('change',async event=>{if(event.target.id==='communityTopicSelect'){state.topicId=event.target.value;await openSpace(state.activeId,true);}else if(event.target.id==='communityFiles'){$('#communityFileNames').textContent=Array.from(event.target.files||[]).map(f=>f.name).join(', ');}});
    $('#communitySearchInput')?.addEventListener('input',()=>{
      clearTimeout(state.searchTimer);state.searchTimer=setTimeout(()=>{state.query=$('#communitySearchInput').value.trim();state.scope='discover';document.querySelectorAll('[data-community-scope]').forEach(b=>b.classList.toggle('active',b.dataset.communityScope==='discover'));loadList();},250);
    });
    $('#communityEditorKind')?.addEventListener('change',event=>{$('#communityEditorDiscussionWrap').hidden=event.target.value!=='channel';});
    if(typeof window.refreshAccountUI==='function'){
      const original=window.refreshAccountUI;
      window.refreshAccountUI=function(){const result=original.apply(this,arguments);syncNav();redeemInvite();return result;};
    }
    if(canUse())loadList();
    redeemInvite();
    state.polling=setInterval(()=>{if(canUse()&&page().classList.contains('active')){loadList();if(state.activeId)openSpace(state.activeId,true);}},20000);
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
  window.BerserkCommunities={openSpace,loadList};
})();