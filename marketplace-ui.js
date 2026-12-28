(() => {
  'use strict';
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const esc = value => String(value == null ? '' : value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  const api = (path, options) => {
    if (typeof window.apiRequest !== 'function') throw new Error('Серверный интерфейс ещё не готов.');
    return window.apiRequest(path, options || {});
  };
  const toast = (message, type) => { if (typeof window.showToast === 'function') window.showToast(message, type || 'info'); else window.alert(message); };
  const money = n => new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2}).format(Number(n)||0) + ' ₽';
  const date = n => n ? new Date(Number(n)).toLocaleDateString('ru-RU') : '—';
  let meCache = null, meAt = 0, searchTimer = null, searchSequence = 0, favoriteIds = new Set(), compareIds = new Set();
  let activeDisputeId = '', activeSearch = false, productsCache = [], ordersCache = [];
  const comparisonStorageSlot = 'bm_marketplace_compare_v1';
  try { compareIds = new Set(JSON.parse(sessionStorage.getItem(comparisonStorageSlot) || '[]').map(Number).filter(n => n > 0).slice(0,4)); } catch {}
  async function me(force = false) {
    if (!force && meCache && Date.now() - meAt < 20000) return meCache;
    try { const r = await api('/api/auth/me'); meCache = r.user || null; meAt = Date.now(); return meCache; }
    catch { meCache = null; meAt = Date.now(); return null; }
  }
  async function readFiles(files) {
    const list = Array.from(files || []);
    return Promise.all(list.map(file => new Promise((resolve,reject) => {
      if (file.size > 6 * 1024 * 1024) return reject(new Error(file.name + ': максимум 6 МБ.'));
      const reader = new FileReader();
      reader.onload = () => resolve({name:file.name,type:file.type,data:String(reader.result || '')});
      reader.onerror = () => reject(new Error('Не удалось прочитать файл ' + file.name));
      reader.readAsDataURL(file);
    })));
  }

  function searchFilters() {
    const value = id => String($('#'+id)?.value || '').trim();
    return {
      minPrice:value('mpMinPrice'), maxPrice:value('mpMaxPrice'), minRating:value('mpMinRating'),
      minSales:value('mpMinSales'), category:value('mpCategory'), sort:value('mpSort') || 'newest', tariff:value('mpTariff')
    };
  }
  function hasAdvancedSearch() {
    const f = searchFilters();
    return Boolean(String($('#searchInput')?.value || '').trim() || f.minPrice || f.maxPrice || f.minRating || f.minSales || f.category || f.tariff || f.sort !== 'newest');
  }
  function saveCompareState() {
    try { sessionStorage.setItem(comparisonStorageSlot, JSON.stringify(Array.from(compareIds))); } catch {}
    const bar = $('#mpCompareBar');
    if (bar) { bar.hidden = compareIds.size === 0; $('#mpCompareCount').textContent = 'Выбрано ' + compareIds.size + ' из 4 товаров'; }
  }
  async function loadFavorites() {
    const user = await me();
    if (!user) { favoriteIds = new Set(); renderFavoritesList([]); return; }
    try { const data = await api('/api/marketplace/favorites'); favoriteIds = new Set((data.favorites || []).map(x => Number(x.productId))); }
    catch (error) { favoriteIds = new Set(); }
    decorateProductCards(); loadFavoritesList();
  }
  function renderFavoritesList(products) {
    const host=$('#mpFavoritesList');if(!host)return;
    host.innerHTML=products.map(p=>'<article class="mp-favorite-card" data-mp-favorite-product="'+Number(p.id)+'"><strong>'+esc(p.serviceTitle||p.title||'Объявление')+'</strong><span>'+(Number(p.price)>0?money(p.price):'Цена по запросу')+'</span><span>Продавец: '+esc(p.sellerLabel||'Продавец')+'</span><button type="button" class="mp-remove-link" data-mp-favorite-remove="'+Number(p.id)+'">Убрать из избранного</button></article>').join('')||'<p class="empty-state">В избранном пока нет объявлений.</p>';
  }
  async function loadFavoritesList() {
    const host=$('#mpFavoritesList');if(!host)return;
    try {const [favorites,products]=await Promise.all([api('/api/marketplace/favorites'),api('/api/products')]);favoriteIds=new Set((favorites.favorites||[]).map(x=>Number(x.productId)));renderFavoritesList((products.products||[]).filter(p=>favoriteIds.has(Number(p.id))));}
    catch(error){host.innerHTML='<p class="empty-state">'+esc(error.message||'Не удалось загрузить избранное.')+'</p>';}
  }
  function favoriteButton(id) {
    const selected = favoriteIds.has(Number(id));
    return '<button type="button" class="mp-card-action'+(selected?' is-active':'')+'" data-mp-favorite="'+Number(id)+'" aria-pressed="'+selected+'" title="'+(selected?'Убрать из избранного':'В избранное')+'">'+(selected?'♥':'♡')+'</button>';
  }
  function compareButton(id) {
    const selected = compareIds.has(Number(id));
    return '<button type="button" class="mp-card-action'+(selected?' is-active':'')+'" data-mp-compare="'+Number(id)+'" aria-pressed="'+selected+'" title="'+(selected?'Убрать из сравнения':'Добавить в сравнение')+'">⇄</button>';
  }
  function decorateProductCards() {
    const grid = $('#productsGrid'); if (!grid) return;
    $$('.product-card',grid).forEach(card => {
      const id = Number(card.dataset.id || card.dataset.marketplaceId);
      if (!id || $('.mp-card-controls',card)) return;
      const controls = document.createElement('div'); controls.className='mp-card-controls';
      controls.innerHTML = favoriteButton(id)+compareButton(id);
      card.appendChild(controls);
    });
    $$('[data-mp-favorite]',grid).forEach(button=>{const on=favoriteIds.has(Number(button.dataset.mpFavorite));button.classList.toggle('is-active',on);button.setAttribute('aria-pressed',String(on));button.textContent=on?'♥':'♡';});
    $$('[data-mp-compare]',grid).forEach(button=>{const on=compareIds.has(Number(button.dataset.mpCompare));button.classList.toggle('is-active',on);button.setAttribute('aria-pressed',String(on));button.textContent='⇄';});
    saveCompareState();
  }
  function renderSearchResults(products) {
    productsCache = Array.isArray(products) ? products : [];
    const grid=$('#productsGrid'),empty=$('#emptyState');
    if (!grid) return;
    if (!productsCache.length) { grid.innerHTML=''; if(empty){empty.style.display='block';const p=$('p',empty);if(p)p.textContent='По заданным условиям ничего не найдено.';} return; }
    if(empty)empty.style.display='none';
    grid.innerHTML=productsCache.map(p=>{
      const title=esc(p.serviceTitle||p.title||'Объявление'),seller=esc(p.sellerLabel||'Продавец'),price=p.category==='ai'&&String(p.aiTariff||'').toUpperCase()==='FREE'?'Бесплатно':(Number(p.price)>0?money(p.price):'Цена по запросу');
      const promo=p.promotion?'<span class="mp-promoted-label">Продвижение · '+(p.promotion.kind==='highlight'?'Выделено':p.promotion.kind==='recommendation'?'Рекомендации':'Поднято')+'</span>':'';
      const desc=esc(String(p.description||'').slice(0,150));
      return '<article class="product-card mp-search-card" data-marketplace-id="'+Number(p.id)+'" data-id="'+Number(p.id)+'">'+
        '<div class="product-service-title"><span class="product-title-text">'+title+'</span></div>'+
        '<div class="product-image">'+(p.image?'<img src="'+esc(p.image)+'" alt="'+title+'" loading="lazy">':'<div class="mp-product-placeholder">BERSERK</div>')+'</div>'+
        '<div class="product-body">'+promo+(p.category==='ai'?'<div class="ai-product-card-tag"><span class="ai-product-tier ai-tier--'+esc(String(p.aiTariff||'FREE').toLowerCase())+'">'+esc(String(p.aiTariff||'FREE').toUpperCase())+'</span></div>':'')+
        '<div class="product-meta-row"><div class="product-meta-info"><div class="product-price">'+price+'</div><div class="product-seller">Продавец: <button type="button" class="product-seller-profile-link" data-open-public-profile="'+Number(p.sellerId||0)+'">'+seller+'</button></div></div></div>'+
        '<p class="mp-card-description">'+desc+'</p></div><div class="mp-card-controls">'+favoriteButton(p.id)+compareButton(p.id)+'</div></article>';
    }).join('');
    saveCompareState();
    loadSellerTrustForCards();
  }
  async function runAdvancedSearch(force = false) {
    const request=++searchSequence, input=$('#searchInput'), status=$('#mpSearchStatus');
    if (!force && !hasAdvancedSearch()) { activeSearch=false; if(status)status.textContent=''; return; }
    const switcher=$('#catalogSearchModeSwitch');
    if (switcher && $('[data-search-mode="profiles"]',switcher)?.classList.contains('active')) return;
    activeSearch=true; if(status)status.textContent='Ищем…';
    const params=new URLSearchParams(),f=searchFilters(),q=String(input?.value||'').trim();
    if(q)params.set('q',q);
    Object.entries(f).forEach(([k,v])=>{if(v!==''&&v!==null)params.set(k,String(v));});
    try {
      const data=await api('/api/marketplace/search?'+params.toString());
      if(request!==searchSequence)return;
      renderSearchResults(data.products||[]);
      if(status)status.textContent='Найдено: '+(data.products||[]).length;
    } catch(error) { if(status)status.textContent=error.message||'Поиск не выполнен.'; }
  }
  function applySavedSearch(search) {
    const f=search.filters||{};
    const set=(id,v)=>{const node=$('#'+id);if(node)node.value=v==null?'':String(v);};
    set('searchInput',search.query||'');set('mpMinPrice',f.minPrice);set('mpMaxPrice',f.maxPrice);set('mpMinRating',f.minRating);set('mpMinSales',f.minSales);set('mpCategory',f.category);set('mpSort',f.sort||'newest');set('mpTariff',f.tariff);
    runAdvancedSearch();
  }
  async function loadSavedSearches() {
    const host=$('#mpSavedSearches');if(!host)return;
    const user=await me();if(!user){host.innerHTML='<span class="mp-muted">Войдите, чтобы сохранять поиски и получать уведомления.</span>';return;}
    try {
      const data=await api('/api/marketplace/saved-searches');
      host.innerHTML=(data.searches||[]).map(s=>'<div class="mp-saved-search"><button type="button" data-mp-load-search="'+Number(s.id)+'">'+esc(s.title)+'</button><button type="button" class="mp-remove-link" data-mp-delete-search="'+Number(s.id)+'" aria-label="Удалить поиск">×</button></div>').join('')||'<span class="mp-muted">Сохранённых поисков пока нет.</span>';
      host._items=data.searches||[];
    } catch(error) { host.textContent=error.message||'Не удалось загрузить поиски.'; }
  }

  async function loadSellerTrustForCards() {
    const cards=$$('.product-card'),ids=Array.from(new Set(cards.map(c=>Number(c.querySelector('[data-open-public-profile]')?.getAttribute('data-open-public-profile')||productsCache.find(p=>Number(p.id)===Number(c.dataset.id))?.sellerId||0)).filter(x=>x>0))).slice(0,30);
    if(!ids.length)return;
    try {
      const data=await api('/api/marketplace/trust?ids='+ids.join(','));
      cards.forEach(card=>{
        const sid=Number(card.querySelector('[data-open-public-profile]')?.getAttribute('data-open-public-profile')||productsCache.find(p=>Number(p.id)===Number(card.dataset.id))?.sellerId||0),trust=data.trust&&data.trust[sid];
        if(!trust||$('.mp-trust-mini',card))return;
        const host=$('.product-body',card)||card,el=document.createElement('div');el.className='mp-trust-mini';
        const response=trust.averageResponseMinutes==null?'ответ —':trust.averageResponseMinutes<60?Math.round(trust.averageResponseMinutes)+' мин ответ':(trust.averageResponseMinutes/60).toFixed(1)+' ч ответ';
        el.innerHTML='<span>'+(trust.successPercent==null?'Новая статистика':esc(trust.successPercent+'% успешных сделок'))+' · '+trust.salesCount+' продаж · '+esc(response)+'</span><span>Отзывы: +'+trust.positiveReviews+' / −'+trust.negativeReviews+' · с '+esc(date(trust.registeredAt))+' · '+esc(trust.verificationLabel)+'</span>';
        host.appendChild(el);
      });
    } catch {}
  }

  function addProductView(id) {
    let visitor='';
    try { visitor=localStorage.getItem('bm_marketplace_visitor')||''; if(!visitor){visitor='v_'+Array.from(crypto.getRandomValues(new Uint8Array(24))).map(x=>x.toString(16).padStart(2,'0')).join('');localStorage.setItem('bm_marketplace_visitor',visitor);} } catch {}
    if(!visitor)visitor='v_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2);
    api('/api/marketplace/products/'+Number(id)+'/view',{method:'POST',body:JSON.stringify({visitorKey:visitor})}).catch(()=>{});
  }
  function toggleCompare(id) {
    id=Number(id);if(compareIds.has(id))compareIds.delete(id);else {if(compareIds.size>=4){toast('Можно сравнить не более четырёх объявлений.','error');return;}compareIds.add(id);}
    saveCompareState();decorateProductCards();
  }
  async function toggleFavorite(id) {
    const user=await me();if(!user){toast('Войдите в аккаунт, чтобы добавить товар в избранное.','error');return;}
    id=Number(id);const add=!favoriteIds.has(id);
    try {await api('/api/marketplace/favorites/'+id,{method:add?'POST':'DELETE',body:'{}'});if(add)favoriteIds.add(id);else favoriteIds.delete(id);decorateProductCards();loadFavoritesList();toast(add?'Добавлено в избранное.':'Удалено из избранного.','success');}
    catch(error){toast(error.message||'Не удалось изменить избранное.','error');}
  }
  async function openCompare() {
    if(compareIds.size<2){toast('Выберите минимум два объявления для сравнения.','error');return;}
    try {
      const data=await api('/api/products'),selected=(data.products||[]).filter(p=>compareIds.has(Number(p.id)));
      const trustEntries=await Promise.all(selected.map(async p=>{try{const result=await api('/api/marketplace/trust?id='+Number(p.sellerId));return [Number(p.sellerId),result.trust];}catch{return [Number(p.sellerId),null];}}));
      const trustBySeller=Object.fromEntries(trustEntries);
      const modal=$('#mpCompareModal')||document.createElement('div');
      modal.id='mpCompareModal';modal.className='mp-compare-modal';
      modal.innerHTML='<div class="mp-compare-dialog"><div class="mp-compare-head"><h3>Сравнение объявлений</h3><button type="button" data-mp-compare-close>×</button></div><div class="mp-compare-table-wrap"><table class="mp-compare-table"><thead><tr><th>Параметр</th>'+selected.map(p=>'<th>'+esc(p.serviceTitle||p.title||'Объявление')+'</th>').join('')+'</tr></thead><tbody>'+
        [['Цена',p=>Number(p.price)>0?money(p.price):'По запросу'],['Категория',p=>p.category||'—'],['ИИ-тариф',p=>p.category==='ai'?String(p.aiTariff||'—'):'—'],['Модель',p=>p.aiModel||'—'],['Описание',p=>p.description||'—'],['Продавец',p=>p.sellerLabel||('ID '+p.sellerId)],['Рейтинг продавца',p=>trustBySeller[p.sellerId]?.averageRating==null?'Нет оценок':trustBySeller[p.sellerId].averageRating+' / 5'],['Успешные сделки',p=>trustBySeller[p.sellerId]?.successPercent==null?'Нет данных':trustBySeller[p.sellerId].successPercent+'%'],['Продаж',p=>trustBySeller[p.sellerId]?.salesCount??'—'],['Положительные / отрицательные отзывы',p=>(trustBySeller[p.sellerId]?.positiveReviews??0)+' / '+(trustBySeller[p.sellerId]?.negativeReviews??0)],['Условия поставки',p=>p.deliveryTerms||p.delivery||'Уточнить у продавца']].map(([label,fn])=>'<tr><th>'+label+'</th>'+selected.map(p=>'<td>'+esc(fn(p))+'</td>').join('')+'</tr>').join('')+
        '</tbody></table></div></div>';
      if(!modal.isConnected)document.body.appendChild(modal);modal.hidden=false;modal.classList.add('is-open');
      modal.querySelector('[data-mp-compare-close]').addEventListener('click',()=>{modal.classList.remove('is-open');modal.hidden=true;});
      modal.addEventListener('click',e=>{if(e.target===modal){modal.classList.remove('is-open');modal.hidden=true;}},{once:true});
    } catch(error){toast(error.message||'Не удалось загрузить товары для сравнения.','error');}
  }

  async function loadQuestions(productId) {
    const host=$('#productQuestions');if(!host)return;
    host.innerHTML='<h3>Вопросы и ответы</h3><p class="mp-muted">Загружаем вопросы…</p>';
    try {
      const [data,user]=await Promise.all([api('/api/marketplace/products/'+Number(productId)+'/questions'),me()]);
      let product=(productsCache||[]).find(p=>Number(p.id)===Number(productId));
      if(!product){try{const all=await api('/api/products');product=(all.products||[]).find(p=>Number(p.id)===Number(productId));if(product)productsCache.push(product);}catch{}}
      const isSeller=Boolean(user&&product&&Number(product.sellerId)===Number(user.id));
      const questions=(data.questions||[]).map(q=>'<article class="mp-question"><div class="mp-question-meta"><strong>'+esc(q.displayName||'Пользователь')+'</strong><time>'+date(q.createdAt)+'</time></div><p>'+esc(q.body)+'</p>'+(q.answer?'<div class="mp-question-answer"><strong>Ответ продавца</strong><p>'+esc(q.answer)+'</p></div>':(isSeller?'<form class="mp-answer-form" data-mp-answer-form="'+Number(q.id)+'"><input name="answer" maxlength="1800" placeholder="Ответить на вопрос" required><button type="submit" class="btn btn-outline">Ответить</button></form>':'<span class="mp-muted">Ожидает ответа продавца</span>'))+'</article>').join('');
      host.innerHTML='<h3>Вопросы и ответы</h3><div class="mp-questions-list">'+(questions||'<p class="mp-muted">Пока никто не задал вопрос.</p>')+'</div>'+(user&&product&&Number(product.sellerId)===Number(user.id)?'':'<form id="mpQuestionForm" class="mp-question-form"><input name="question" maxlength="1200" placeholder="'+(user?'Задайте вопрос продавцу':'Войдите, чтобы задать вопрос')+'" '+(user?'':'disabled')+' required><button class="btn btn-primary" type="submit" '+(user?'':'disabled')+'>Отправить</button></form>');
      host.dataset.productId=String(productId);
    } catch(error){host.innerHTML='<h3>Вопросы и ответы</h3><p class="mp-muted">'+esc(error.message||'Не удалось загрузить вопросы.')+'</p>';}
  }
  async function addQuestionsHandlers(e) {
    const form=e.target.closest('#mpQuestionForm');
    if(form){e.preventDefault();const input=form.elements.question;try{await api('/api/marketplace/products/'+Number($('#productQuestions').dataset.productId)+'/questions',{method:'POST',body:JSON.stringify({text:input.value})});toast('Вопрос отправлен.','success');loadQuestions(Number($('#productQuestions').dataset.productId));}catch(error){toast(error.message||'Не удалось отправить вопрос.','error');}return;}
    const answer=e.target.closest('[data-mp-answer-form]');
    if(answer){e.preventDefault();const value=answer.elements.answer.value;try{await api('/api/marketplace/questions/'+Number(answer.dataset.mpAnswerForm)+'/answer',{method:'POST',body:JSON.stringify({answer:value})});toast('Ответ опубликован.','success');loadQuestions(Number($('#productQuestions').dataset.productId));}catch(error){toast(error.message||'Не удалось ответить.','error');}}
  }
  function wrapProductModal() {
    if(typeof window.openProductModal!=='function'||window.openProductModal.__mpWrapped)return;
    const original=window.openProductModal;
    const wrapped=function(id){const result=original.apply(this,arguments);addProductView(id);window.setTimeout(()=>{loadQuestions(id);installPromoBox(id);},180);return result;};
    wrapped.__mpWrapped=true;window.openProductModal=wrapped;
  }
  async function installPromoBox(productId) {
    const body=$('#modalBody');if(!body||$('#mpCheckoutPromo'))return;
    let p=productsCache.find(x=>Number(x.id)===Number(productId));
    if(!p){try{const d=await api('/api/products');p=(d.products||[]).find(x=>Number(x.id)===Number(productId));if(p)productsCache.push(p);}catch{}}
    if(!p||!(Number(p.price)>0))return;
    const target=body.querySelector('#aiProductBuyBtn,#communitySellerContactBtn,#defaultBuyBtn,#starsBuyBtn,#premiumBuyBtn');
    if(!target)return;
    const box=document.createElement('div');box.id='mpCheckoutPromo';box.className='mp-checkout-promo';
    box.innerHTML='<label for="mpCheckoutPromoCode">Промокод продавца</label><div><input id="mpCheckoutPromoCode" maxlength="24" placeholder="Введите промокод"><button type="button" class="btn btn-outline" id="mpCheckPromo">Проверить</button></div><small id="mpPromoPreview">Скидка будет учтена в сумме заказа после повторной проверки сервером.</small>';
    target.parentNode.insertBefore(box,target);
    $('#mpCheckPromo',box).addEventListener('click',async()=>{
      const code=$('#mpCheckoutPromoCode',box).value.trim(),preview=$('#mpPromoPreview',box);if(!code){preview.textContent='Введите код.';return;}
      if(['stars','premium'].includes(String(p.special||''))){preview.textContent='Скидка будет рассчитана по фактической сумме выбранной услуги при оформлении.';return;}
      const button=$('#mpCheckPromo',box);button.disabled=true;
      try{const r=await api('/api/marketplace/promos/check',{method:'POST',body:JSON.stringify({productId:Number(p.id),code,amount:Number(p.price)})});preview.textContent='Скидка '+money(r.promo.discountAmount)+'. К оплате '+money(r.promo.finalAmount)+'.';}
      catch(error){preview.textContent=error.message||'Промокод не подходит.';}
      finally{button.disabled=false;}
    });
  }
  function wrapCheckoutPromo() {
    if(typeof window.apiRequest!=='function'||window.apiRequest.__mpPromoWrapped)return;
    const original=window.apiRequest;
    const wrapped=async function(path,options={}){
      if(String(path).split('?')[0]==='/api/orders'&&String(options.method||'GET').toUpperCase()==='POST'){
        const code=$('#mpCheckoutPromoCode')?.value?.trim();
        if(code){let body={};try{body=JSON.parse(String(options.body||'{}'));}catch{};options={...options,body:JSON.stringify({...body,promoCode:code})};}
      }
      return original.call(this,path,options);
    };
    wrapped.__mpPromoWrapped=true;window.apiRequest=wrapped;
  }

  async function appendProfileTrust(userId) {
    const host=$('#publicProfileStats');if(!host)return;
    try {
      const r=await api('/api/marketplace/trust?id='+Number(userId)),t=r.trust;
      let block=$('#mpPublicTrust');if(!block){block=document.createElement('div');block.id='mpPublicTrust';block.className='mp-public-trust';host.insertAdjacentElement('afterend',block);}
      block.innerHTML='<div><span>Успешные сделки</span><strong>'+(t.successPercent==null?'Нет данных':t.successPercent+'%')+'</strong></div><div><span>Продажи</span><strong>'+t.salesCount+'</strong></div><div><span>Среднее время ответа</span><strong>'+(t.averageResponseMinutes==null?'Недостаточно данных':(t.averageResponseMinutes<60?Math.round(t.averageResponseMinutes)+' мин':(t.averageResponseMinutes/60).toFixed(1)+' ч'))+'</strong></div><div><span>Отзывы</span><strong>+'+t.positiveReviews+' / −'+t.negativeReviews+'</strong></div><div><span>Средняя оценка</span><strong>'+(t.averageRating==null?'—':t.averageRating+' / 5')+'</strong></div><div><span>Регистрация</span><strong>'+date(t.registeredAt)+'</strong></div><div><span>Проверка</span><strong>'+esc(t.verificationLabel)+'</strong></div>';
    } catch {}
  }
  function wrapPublicProfile() {
    if(typeof window.openPublicProfile!=='function'||window.openPublicProfile.__mpWrapped)return;
    const original=window.openPublicProfile;
    const wrapped=function(id){const result=original.apply(this,arguments);window.setTimeout(()=>appendProfileTrust(id),250);return result;};
    wrapped.__mpWrapped=true;window.openPublicProfile=wrapped;
  }

  async function loadSellerTools() {
    const panel=$('#accountSellerToolsPanel');if(!panel)return;
    const user=await me();if(!user){$('#mpSellerAnalytics').innerHTML='<p class="empty-state">Войдите в аккаунт продавца.</p>';return;}
    try {
      const [analytics,products,promos,promotions]=await Promise.all([
        api('/api/seller/analytics'),api('/api/seller/products'),api('/api/seller/promo-codes'),api('/api/seller/promotions')
      ]);
      const a=analytics.analytics||{},items=products.products||[];
      $('#mpSellerAnalytics').innerHTML=[['Просмотры',a.views||0],['Избранное',a.favorites||0],['Заказы',a.orders||0],['Продажи',a.sales||0],['Конверсия',a.conversionPercent==null?'—':a.conversionPercent+'%'],['Доход',money(a.revenue)],['Комиссии',money(a.commission)],['Чистый доход',money(a.netRevenue)]].map(x=>'<div class="mp-analytics-card"><span>'+esc(x[0])+'</span><strong>'+esc(x[1])+'</strong></div>').join('');
      const options=items.map(p=>'<option value="'+Number(p.id)+'">#'+Number(p.id)+' · '+esc(p.title||'Объявление')+'</option>').join('');
      $('#mpPromotionProduct').innerHTML=options||'<option value="">Нет объявлений</option>';
      $('#mpPromoProduct').innerHTML='<option value="">Все мои объявления</option>'+options;
      $('#mpBulkProducts').innerHTML=items.map(p=>'<label class="mp-bulk-row"><input type="checkbox" value="'+Number(p.id)+'"><span>#'+Number(p.id)+' · '+esc(p.title||'Объявление')+'</span><small>'+money(p.price)+'</small></label>').join('')||'<p class="mp-muted">Нет объявлений для редактирования.</p>';
      $('#mpPromoList').innerHTML=(promos.promoCodes||[]).map(p=>'<div class="mp-list-row"><span><strong>'+esc(p.code)+'</strong> · '+(p.discountType==='percent'?p.discountValue+'%':money(p.discountValue))+' · использовано '+p.usageCount+(p.maxUses?' / '+p.maxUses:'')+'</span><button type="button" class="mp-remove-link" data-mp-delete-promo="'+p.id+'">Отключить</button></div>').join('')||'<p class="mp-muted">Промокодов пока нет.</p>';
      $('#mpPromotionList').innerHTML=(promotions.promotions||[]).map(p=>'<div class="mp-list-row"><span>#'+p.productId+' · '+esc(p.kind==='boost'?'Поднято':p.kind==='highlight'?'Выделено':'Рекомендации')+' · '+money(p.feeRub)+' · до '+new Date(p.endsAt).toLocaleString('ru-RU')+'</span><span class="mp-promoted-label">Реклама</span></div>').join('')||'<p class="mp-muted">Продвижение не запускалось.</p>';
      const top=$('#mpSellerAnalytics');
      if(a.topProducts&&a.topProducts.length){const table=document.createElement('div');table.className='mp-top-products';table.innerHTML='<h4>Популярные объявления</h4>'+a.topProducts.map(p=>'<div class="mp-list-row"><span>'+esc(p.title)+'</span><small>'+p.views+' просмотров · '+p.favorites+' избранное · '+p.sales+' продаж</small></div>').join('');top.appendChild(table);}
    } catch(error) { $('#mpSellerAnalytics').innerHTML='<p class="empty-state">'+esc(error.message||'Не удалось загрузить статистику.')+'</p>'; }
  }
  async function loadDisputes() {
    const list=$('#mpDisputeList'),select=$('#mpDisputeOrder');if(!list)return;
    const user=await me();if(!user){list.innerHTML='<p class="empty-state">Войдите в аккаунт, чтобы открыть центр споров.</p>';return;}
    try {
      const [data,orders]=await Promise.all([api('/api/disputes'),api('/api/orders')]);
      ordersCache=orders.orders||[];
      const relevant=ordersCache.filter(o=>Number(o.buyerUserId)===Number(user.id)||Number(o.sellerId)===Number(user.id));
      if(select)select.innerHTML='<option value="">Выберите заказ</option>'+relevant.map(o=>'<option value="'+esc(o.id)+'">'+esc(o.id)+' · '+esc(o.productTitle||'Заказ')+'</option>').join('');
      list.innerHTML=(data.disputes||[]).map(d=>'<button type="button" class="mp-dispute-item'+(d.id===activeDisputeId?' is-active':'')+'" data-mp-dispute="'+esc(d.id)+'"><strong>'+esc(d.orderId)+'</strong><span>'+esc(d.reason)+'</span><small>'+esc(d.status)+' · '+date(d.updatedAt)+'</small></button>').join('')||'<p class="empty-state">Открытых споров пока нет.</p>';
      list.dataset.items=JSON.stringify(data.disputes||[]);
    } catch(error){list.innerHTML='<p class="empty-state">'+esc(error.message||'Не удалось загрузить споры.')+'</p>';}
  }
  async function openDispute(id) {
    const host=$('#mpDisputeDetail');if(!host)return;activeDisputeId=id;host.innerHTML='<p class="mp-muted">Загружаем спор…</p>';
    try {
      const [data,user]=await Promise.all([api('/api/disputes/'+encodeURIComponent(id)),me()]);
      const d=data.dispute;
      const messages=d.messages.map(m=>'<article class="mp-dispute-message"><strong>'+esc(m.displayName)+'</strong><time>'+new Date(m.createdAt).toLocaleString('ru-RU')+'</time><p>'+esc(m.body)+'</p><div class="mp-dispute-files">'+(m.attachments||[]).map(f=>'<button type="button" data-mp-download="'+esc(f.url)+'" data-mp-filename="'+esc(f.name)+'">'+esc(f.name)+'</button>').join('')+'</div></article>').join('');
      const adminActions=user&&user.isAdmin?'<div class="mp-admin-dispute-actions"><select id="mpDisputeStatusChange"><option value="under_review">Взято в работу</option><option value="resolved_buyer">Решение в пользу покупателя</option><option value="resolved_seller">Решение в пользу продавца</option><option value="closed">Закрыть спор</option></select><textarea id="mpDisputeResolution" rows="2" placeholder="Обоснование решения (не менее 10 символов)"></textarea><button type="button" class="btn btn-primary" id="mpDisputeResolve">Сохранить решение</button></div>':'';
      host.innerHTML='<div class="mp-dispute-detail-head"><div><strong>'+esc(d.orderId)+'</strong><span class="mp-dispute-status">'+esc(d.status)+'</span></div><p>'+esc(d.reason)+'</p><p>'+esc(d.description)+'</p></div><div class="mp-dispute-messages">'+messages+'</div>'+
        (d.resolution?'<div class="mp-dispute-resolution"><strong>Решение администратора</strong><p>'+esc(d.resolution)+'</p></div>':'')+
        (['resolved_buyer','resolved_seller','closed'].includes(d.status)?'<p class="mp-muted">Спор закрыт.</p>':'<form id="mpDisputeMessageForm" class="mp-dispute-reply"><textarea name="text" rows="2" maxlength="3000" placeholder="Сообщение по спору"></textarea><input type="file" name="files" accept="image/jpeg,image/png,image/webp,application/pdf" multiple><button type="submit" class="btn btn-primary">Отправить</button></form>')+
        adminActions+'<details class="mp-dispute-history"><summary>История действий</summary>'+(d.events||[]).map(e=>'<p>'+new Date(e.createdAt).toLocaleString('ru-RU')+' · '+esc(e.eventType)+' · '+esc(e.fromStatus||'—')+' → '+esc(e.toStatus||'—')+'</p>').join('')+'</details>';
      $$$('.mp-dispute-item').forEach(x=>x.classList.toggle('is-active',x.dataset.mpDispute===id));
    } catch(error){host.innerHTML='<p class="empty-state">'+esc(error.message||'Не удалось открыть спор.')+'</p>';}
  }
  async function openDisputeFromOrder(orderId) {
    const button=$('[data-account-tab="disputes"]');
    if(button)button.click();
    window.setTimeout(()=>{if($('#mpDisputeOrder'))$('#mpDisputeOrder').value=orderId;$('#mpDisputeDescription')?.focus();},100);
  }

  function timelineButtons(order,stage,user) {
    const seller=Number(order.sellerId)===Number(user&&user.id),buyer=Number(order.buyerUserId)===Number(user&&user.id);
    if(order.aiProduct)return '<span class="mp-muted">Выдача ИИ-файла проходит через подтверждение оплаты продавцом.</span>';
    let next='';
    if(seller&&stage==='created'&&['new','paid'].includes(order.status))next='<button data-mp-step="accept" data-order="'+esc(order.id)+'">Принять заказ</button>';
    else if(seller&&stage==='accepted')next='<button data-mp-step="waiting" data-order="'+esc(order.id)+'">Начать выполнение</button>';
    else if(seller&&stage==='waiting_item')next='<button data-mp-step="delivered" data-order="'+esc(order.id)+'">Передать товар</button>';
    else if(buyer&&stage==='buyer_review')next='<button data-mp-step="confirm" data-order="'+esc(order.id)+'">Подтвердить получение</button>';
    const dispute=['completed','disputed'].includes(stage)?'':'<button class="mp-dispute-open" data-mp-open-dispute="'+esc(order.id)+'">Открыть спор</button>';
    return next+dispute;
  }
  async function addTimelineWidget(host,order,user) {
    if(!host||host.querySelector('[data-mp-timeline-for="'+CSS.escape(order.id)+'"]'))return;
    const wrap=document.createElement('div');wrap.className='mp-order-timeline';wrap.dataset.mpTimelineFor=order.id;wrap.innerHTML='<span class="mp-muted">Загружаем этапы сделки…</span>';host.appendChild(wrap);
    try {
      const d=await api('/api/marketplace/orders/'+encodeURIComponent(order.id)+'/timeline'),t=d.timeline,steps=t.steps||[];
      wrap.innerHTML='<div class="mp-timeline-steps">'+steps.map(s=>'<div class="mp-timeline-step'+(s.done?' is-done':'')+(s.key===t.stage?' is-current':'')+'"><i></i><span>'+esc(s.label)+'</span></div>').join('')+'</div><div class="mp-timeline-actions">'+timelineButtons(order,t.stage,user)+'</div>';
    } catch(error){wrap.innerHTML='<span class="mp-muted">'+esc(error.message||'Этапы сделки недоступны.')+'</span>';}
  }
  async function decorateOrders() {
    const user=await me();if(!user)return;
    try {const d=await api('/api/orders');ordersCache=d.orders||[];
      const mine=$('#myOrdersList');
      if(mine){$$$('tbody tr',mine).forEach(row=>{const orderId=$('code',row)?.textContent?.trim();const order=ordersCache.find(o=>o.id===orderId);if(order)addTimelineWidget(row,order,user);});}
      const seller=$('#sellerOrdersList');
      if(seller){$$('.seller-order',seller).forEach(card=>{const match=card.textContent.match(/Заказ\s+(ORD-[A-F0-9]+)/i);const order=match&&ordersCache.find(o=>o.id.toUpperCase()===match[1].toUpperCase());if(order&&!order.aiProduct)$$('[data-seller-order-complete]',card).forEach(button=>button.remove());if(order)addTimelineWidget(card,order,user);});}
    } catch {}
  }
  async function submitDisputeCreate() {
    const orderId=$('#mpDisputeOrder')?.value,reason=$('#mpDisputeReason')?.value,description=$('#mpDisputeDescription')?.value||'';
    if(!orderId){toast('Выберите заказ.','error');return;}
    const button=$('#mpDisputeCreate');if(button)button.disabled=true;
    try {const files=await readFiles($('#mpDisputeFiles')?.files);const result=await api('/api/disputes',{method:'POST',body:JSON.stringify({orderId,reason,description,attachments:files})});$('#mpDisputeDescription').value='';if($('#mpDisputeFiles'))$('#mpDisputeFiles').value='';activeDisputeId=result.disputeId;await loadDisputes();await openDispute(result.disputeId);toast('Спор открыт.','success');}
    catch(error){toast(error.message||'Не удалось открыть спор.','error');}
    finally{if(button)button.disabled=false;}
  }
  async function submitDisputeMessage(form) {
    const text=form.elements.text.value,files=await readFiles(form.elements.files.files);
    const result=await api('/api/disputes/'+encodeURIComponent(activeDisputeId)+'/messages',{method:'POST',body:JSON.stringify({text,attachments:files})});
    await openDispute(activeDisputeId);toast('Сообщение отправлено.','success');
  }
  async function downloadDisputeFile(button) {
    const url=button.dataset.mpDownload,name=button.dataset.mpFilename||'evidence';
    try {
      const proof=typeof window.bmCreateDeviceRequestProof==='function'?await window.bmCreateDeviceRequestProof(url,'GET',undefined,''):null;
      const response=await fetch(url,{credentials:'same-origin',headers:proof?{'X-BM-Device-Proof':JSON.stringify(proof)}:{}});
      if(!response.ok)throw new Error('Не удалось получить вложение.');
      const blob=await response.blob(),link=document.createElement('a'),objectUrl=URL.createObjectURL(blob);link.href=objectUrl;link.download=name;document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(objectUrl);
    } catch(error){toast(error.message||'Не удалось скачать файл.','error');}
  }

  async function fraudWarningForText(text) {
    const value=String(text||''),reasons=[];
    if(/(?:парол\w*|password|2fa|totp|двухфактор\w*|одноразов\w*\s+код|код\s*(?:из|для)\s*(?:смс|sms|аутентификатор|authenticator)|резервн\w*\s+код)/i.test(value)&&/(?:пришл\w*|отправ\w*|сообщ\w*|назов\w*|введ\w*|перешл\w*|скин\w*|share|send|tell|enter)/i.test(value))reasons.push('Собеседник просит пароль или секретный код.');
    const urls=value.match(/https?:\/\/[^\s<>"']+/ig)||[];
    if(urls.length){
      for(const item of urls){
        try {
          const u=new URL(item),host=u.hostname.toLowerCase();
          if(['bit.ly','tinyurl.com','t.co','is.gd','cutt.ly','rb.gy','cutt.us','goo.su'].includes(host)||host.startsWith('xn--')||/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host))reasons.push('В сообщении есть сокращённая или необычная ссылка.');
          else if(u.protocol!=='https:')reasons.push('Ссылка использует небезопасное соединение.');
          else if(!/(?:berserk|telegram|discord|steam|google|microsoft|apple|github)\./i.test(host))reasons.push('Ссылка ведёт на внешний сайт — проверьте домен вручную.');
        } catch { reasons.push('Обнаружена некорректная ссылка.'); }
      }
    }
    return Array.from(new Set(reasons));
  }
  function renderFraudWarning(body) {
    $$$('.chat-message',body||document).forEach(message=>{
      if($('.mp-chat-warning',message))return;
      const text=$('.chat-message-body',message)?.textContent||'';
      fraudWarningForText(text).then(reasons=>{
        if(!reasons.length||!message.isConnected||$('.mp-chat-warning',message))return;
        const warning=document.createElement('div');warning.className='mp-chat-warning';
        warning.innerHTML='<strong>Осторожно: возможный риск мошенничества</strong><span>'+reasons.map(esc).join(' ')+' Никогда не сообщайте пароль, код 2FA или резервные коды. Не открывайте неожиданные ссылки.</span>';
        message.appendChild(warning);
      });
    });
  }
  function wrapChatSend() {
    if(typeof window.bmSendChatMessage!=='function'||window.bmSendChatMessage.__mpWrapped)return;
    const original=window.bmSendChatMessage;
    const wrapped=async function(textValue,files){const reasons=await fraudWarningForText(textValue);if(reasons.length&&!window.confirm('ПРЕДУПРЕЖДЕНИЕ БЕЗОПАСНОСТИ\n\n'+reasons.join('\n')+'\n\nНе отправляйте пароль, код 2FA или резервный код. Продолжить отправку сообщения?'))return;return original.apply(this,arguments);};
    wrapped.__mpWrapped=true;window.bmSendChatMessage=wrapped;
  }

  function bindEvents() {
    $('#mpApplyFilters')?.addEventListener('click',runAdvancedSearch);
    $('#mpResetFilters')?.addEventListener('click',()=>{
      ['mpMinPrice','mpMaxPrice','mpMinRating','mpMinSales','mpCategory','mpTariff'].forEach(id=>{if($('#'+id))$('#'+id).value='';});
      if($('#mpSort'))$('#mpSort').value='newest';if($('#searchInput'))$('#searchInput').value='';
      activeSearch=false;searchSequence++;if(typeof window.renderProducts==='function')window.renderProducts();
    });
    ['mpMinPrice','mpMaxPrice','mpMinRating','mpMinSales','mpCategory','mpSort','mpTariff'].forEach(id=>$('#'+id)?.addEventListener('change',()=>{clearTimeout(searchTimer);searchTimer=setTimeout(runAdvancedSearch,80);}));
    $('#searchInput')?.addEventListener('input',()=>{clearTimeout(searchTimer);searchTimer=setTimeout(runAdvancedSearch,350);});
    $('#mpSaveSearch')?.addEventListener('click',async()=>{
      const user=await me();if(!user){toast('Войдите, чтобы сохранить поиск.','error');return;}
      const title=window.prompt('Название сохранённого поиска:');if(!title||!title.trim())return;
      try{await api('/api/marketplace/saved-searches',{method:'POST',body:JSON.stringify({title:title.trim(),query:$('#searchInput')?.value||'',filters:searchFilters(),notifyNew:true,notifyPriceDrop:true})});await loadSavedSearches();toast('Поиск сохранён.','success');}
      catch(error){toast(error.message||'Не удалось сохранить поиск.','error');}
    });
    $('#mpSavedSearches')?.addEventListener('click',async e=>{
      const load=e.target.closest('[data-mp-load-search]'),del=e.target.closest('[data-mp-delete-search]');
      if(load){const item=($('#mpSavedSearches')._items||[]).find(x=>Number(x.id)===Number(load.dataset.mpLoadSearch));if(item)applySavedSearch(item);}
      if(del){try{await api('/api/marketplace/saved-searches/'+Number(del.dataset.mpDeleteSearch),{method:'DELETE',body:'{}'});loadSavedSearches();}catch(error){toast(error.message,'error');}}
    });
    $('#productsGrid')?.addEventListener('click',e=>{
      const fav=e.target.closest('[data-mp-favorite]'),compare=e.target.closest('[data-mp-compare]');
      if(fav){e.preventDefault();e.stopPropagation();toggleFavorite(fav.dataset.mpFavorite);return;}
      if(compare){e.preventDefault();e.stopPropagation();toggleCompare(compare.dataset.mpCompare);return;}
      const card=e.target.closest('.product-card');
      if(card&&!e.target.closest('[data-open-public-profile]')){const id=Number(card.dataset.marketplaceId||card.dataset.id);if(id&&typeof window.openProductModal==='function'){window.openProductModal(id);}}
    },true);
    $('#mpCompareOpen')?.addEventListener('click',openCompare);
    $('#mpCompareClear')?.addEventListener('click',()=>{compareIds.clear();saveCompareState();decorateProductCards();});
    $('#mpFavoritesList')?.addEventListener('click',e=>{const remove=e.target.closest('[data-mp-favorite-remove]');if(remove){toggleFavorite(Number(remove.dataset.mpFavoriteRemove));return;}const card=e.target.closest('[data-mp-favorite-product]');if(card&&typeof window.openProductModal==='function')window.openProductModal(Number(card.dataset.mpFavoriteProduct));});
    $('#productQuestions')?.addEventListener('submit',addQuestionsHandlers);
    $('#productModal')?.addEventListener('click',addQuestionsHandlers);
    $('#mpDisputeCreate')?.addEventListener('click',submitDisputeCreate);
    $('#mpDisputeList')?.addEventListener('click',e=>{const button=e.target.closest('[data-mp-dispute]');if(button)openDispute(button.dataset.mpDispute);});
    $('#mpDisputeDetail')?.addEventListener('submit',async e=>{if(e.target.id!=='mpDisputeMessageForm')return;e.preventDefault();try{await submitDisputeMessage(e.target);}catch(error){toast(error.message||'Не удалось отправить сообщение.','error');}});
    $('#mpDisputeDetail')?.addEventListener('click',async e=>{
      const download=e.target.closest('[data-mp-download]');if(download){downloadDisputeFile(download);return;}
      if(e.target.closest('#mpDisputeResolve')){const status=$('#mpDisputeStatusChange')?.value,resolution=$('#mpDisputeResolution')?.value||'';try{await api('/api/disputes/'+encodeURIComponent(activeDisputeId)+'/status',{method:'PATCH',body:JSON.stringify({status,resolution})});await loadDisputes();await openDispute(activeDisputeId);toast('Решение сохранено.','success');}catch(error){toast(error.message||'Не удалось сохранить решение.','error');}}
    });
    $('#mpSellerAnalytics')?.addEventListener('click',()=>{});
    $('#mpPromoCreate')?.addEventListener('click',async()=>{
      const b=$('#mpPromoCreate');b.disabled=true;try{await api('/api/seller/promo-codes',{method:'POST',body:JSON.stringify({code:$('#mpPromoCode').value,discountType:$('#mpPromoType').value,discountValue:Number($('#mpPromoValue').value),productId:$('#mpPromoProduct').value||null,startsAt:$('#mpPromoStarts').value?new Date($('#mpPromoStarts').value).getTime():null,expiresAt:$('#mpPromoExpires').value?new Date($('#mpPromoExpires').value).getTime():null,maxUses:Number($('#mpPromoMaxUses').value||0)})});$('#mpPromoCode').value='';await loadSellerTools();toast('Промокод создан.','success');}catch(error){toast(error.message||'Не удалось создать промокод.','error');}finally{b.disabled=false;}
    });
    $('#mpPromoList')?.addEventListener('click',async e=>{const b=e.target.closest('[data-mp-delete-promo]');if(!b)return;try{await api('/api/seller/promo-codes/'+Number(b.dataset.mpDeletePromo),{method:'DELETE',body:'{}'});loadSellerTools();}catch(error){toast(error.message,'error');}});
    $('#mpPromotionCreate')?.addEventListener('click',async()=>{
      const b=$('#mpPromotionCreate');b.disabled=true;try{const r=await api('/api/seller/promotions',{method:'POST',body:JSON.stringify({productId:Number($('#mpPromotionProduct').value),kind:$('#mpPromotionKind').value,days:Number($('#mpPromotionDays').value)})});toast('Продвижение включено за '+money(r.promotion.feeRub)+'. В каталоге оно будет явно отмечено.','success');loadSellerTools();}catch(error){toast(error.message||'Не удалось включить продвижение.','error');}finally{b.disabled=false;}
    });
    $('#mpBulkApply')?.addEventListener('click',async()=>{
      const ids=$$('#mpBulkProducts input[type=checkbox]:checked').map(x=>Number(x.value)),patch={};
      if($('#mpBulkPrice').value!=='')patch.price=Number($('#mpBulkPrice').value);
      if($('#mpBulkDescription').value.trim())patch.description=$('#mpBulkDescription').value;
      if($('#mpBulkActive').value!=='')patch.active=$('#mpBulkActive').value==='true';
      if(!ids.length){toast('Выберите объявления.','error');return;}if(!Object.keys(patch).length){toast('Укажите, что изменить.','error');return;}
      try{const r=await api('/api/seller/products/bulk',{method:'PATCH',body:JSON.stringify({ids,patch})});toast('Изменено объявлений: '+r.updated,'success');loadSellerTools();if(typeof window.refreshProducts==='function')window.refreshProducts();if(typeof window.loadSellerWorkspace==='function')window.loadSellerWorkspace();}catch(error){toast(error.message||'Не удалось изменить объявления.','error');}
    });
    document.querySelectorAll('[data-account-tab="seller-tools"]').forEach(b=>b.addEventListener('click',()=>loadSellerTools()));
    document.querySelectorAll('[data-account-tab="disputes"]').forEach(b=>b.addEventListener('click',()=>{loadDisputes();}));
    document.querySelectorAll('[data-account-tab="orders"],[data-account-tab="listings"]').forEach(b=>b.addEventListener('click',()=>window.setTimeout(decorateOrders,100)));
    document.addEventListener('click',e=>{
      const step=e.target.closest('[data-mp-step]'),open=e.target.closest('[data-mp-open-dispute]');
      if(step){step.disabled=true;api('/api/marketplace/orders/'+encodeURIComponent(step.dataset.order)+'/step',{method:'POST',body:JSON.stringify({step:step.dataset.mpStep})}).then(()=>{toast('Этап сделки обновлён.','success');decorateOrders();}).catch(error=>{toast(error.message||'Не удалось обновить этап.','error');step.disabled=false;});}
      if(open)openDisputeFromOrder(open.dataset.mpOpenDispute);
    });
  }

  function init() {
    bindEvents();wrapProductModal();wrapPublicProfile();wrapChatSend();wrapCheckoutPromo();
    loadFavorites();loadSavedSearches();saveCompareState();
    const grid=$('#productsGrid');
    if(grid)new MutationObserver(()=>{if(!activeSearch)decorateProductCards();renderFraudWarning(document);}).observe(grid,{childList:true});
    const myOrders=$('#myOrdersList'),sellerOrders=$('#sellerOrdersList');
    [myOrders,sellerOrders].filter(Boolean).forEach(node=>new MutationObserver(()=>window.setTimeout(decorateOrders,80)).observe(node,{childList:true,subtree:true}));
    const chat=$('#chatMessages');if(chat)new MutationObserver(()=>renderFraudWarning(chat)).observe(chat,{childList:true,subtree:true});
    window.addEventListener('focus',()=>{me(true).then(()=>{loadFavorites();});});
    window.setTimeout(()=>{if($('#page-account')?.classList.contains('active')){decorateOrders();}},800);
    window.setTimeout(()=>runAdvancedSearch(true),900);
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();