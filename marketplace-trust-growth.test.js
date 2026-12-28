'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const createMarketplaceApi=require('./marketplace-server');

function fixture(){
 const db=new DatabaseSync(':memory:');
 db.exec("CREATE TABLE users(id INTEGER PRIMARY KEY,display_name TEXT,created_at INTEGER,email_verified_at INTEGER);"+
 "CREATE TABLE products(id INTEGER PRIMARY KEY,data TEXT NOT NULL,updated_at INTEGER NOT NULL);"+
 "CREATE TABLE orders(id TEXT PRIMARY KEY,user_id INTEGER,data TEXT NOT NULL,created_at INTEGER NOT NULL);"+
 "CREATE TABLE product_reviews(id INTEGER PRIMARY KEY,product_id INTEGER,user_id INTEGER,rating INTEGER,created_at INTEGER);"+
 "CREATE TABLE chats(id INTEGER PRIMARY KEY,order_id TEXT);"+
 "CREATE TABLE chat_messages(id INTEGER PRIMARY KEY,chat_id INTEGER,sender_user_id INTEGER,created_at INTEGER,body TEXT);"+
 "CREATE TABLE user_notifications(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER,notification_type TEXT,title TEXT,message TEXT,details TEXT,created_at INTEGER);"+
 "CREATE TABLE account_balances(user_id INTEGER,asset TEXT,amount_atomic TEXT,PRIMARY KEY(user_id,asset));");
 const putUser=db.prepare('INSERT INTO users(id,display_name,created_at,email_verified_at) VALUES(?,?,?,?)');
 putUser.run(1,'Seller One',1000,1100);putUser.run(2,'Buyer Two',2000,null);putUser.run(3,'Site Admin',3000,3100);
 const product={id:11,title:'Elden Ring account',serviceTitle:'Elden Ring account',description:'Game account listing',category:'games',price:100,priceTon:1,active:true,sellerId:1,sellerLabel:'Seller One'};
 db.prepare('INSERT INTO products(id,data,updated_at) VALUES(?,?,?)').run(11,JSON.stringify(product),4000);
 const put=(id,data)=>db.prepare('INSERT INTO orders(id,user_id,data,created_at) VALUES(?,2,?,5000)').run(id,JSON.stringify(data));
 put('ORD-DONE',{type:'service',productId:11,sellerId:1,status:'completed',rubAmount:100,commissionAmount:3});
 put('ORD-CANCEL',{type:'service',productId:11,sellerId:1,status:'cancelled',rubAmount:100});
 put('ORD-TIMELINE',{type:'service',productId:11,sellerId:1,status:'new',rubAmount:100});
 put('ORD-DISPUTE',{type:'service',productId:11,sellerId:1,status:'new',rubAmount:100});
 put('ORD-ESCROW',{type:'escrow',productId:11,sellerId:1,status:'paid',escrowStatus:'funded',rubAmount:100,tonAmount:1});
 db.prepare('INSERT INTO product_reviews(product_id,user_id,rating,created_at) VALUES(11,2,5,6000),(11,2,1,7000)').run();
 db.prepare('INSERT INTO chats(id,order_id) VALUES(1,?)').run('ORD-DONE');
 db.prepare('INSERT INTO chat_messages(chat_id,sender_user_id,created_at,body) VALUES(1,2,8000,?),(1,1,98000,?)').run('Hello','Reply');
 db.prepare("INSERT INTO account_balances(user_id,asset,amount_atomic) VALUES(1,'RUB',?)").run((100000n*10n**18n).toString());
 const events=[],finance=[],ledger=[],users={seller:{id:1,role:'seller'},buyer:{id:2,role:'user'},admin:{id:3,role:'admin'}};
 const getProduct=id=>{const r=db.prepare('SELECT data FROM products WHERE id=?').get(Number(id));return r?JSON.parse(r.data):null;};
 const listProducts=()=>db.prepare('SELECT data FROM products').all().map(r=>JSON.parse(r.data));
 const api=createMarketplaceApi({db,sendJson(res,status,payload,headers){res.statusCode=status;res.payload=payload;if(headers)res.headers=headers;return payload;},
 async readBody(req){return req.body||{};},requireAuth(user){if(!user)throw Object.assign(new Error('Authentication required'),{status:401});},
 requireAdmin(user){if(!user||user.role!=='admin')throw Object.assign(new Error('Admin required'),{status:403});},async scanBufferIfConfigured(){},
 getProduct,listProducts,resolveProductSellerId:id=>Number(id)||1,appendOrderEvent(...args){events.push(args);},
 createBalanceLedgerEntry(userId,asset,delta,type,reference){const old=db.prepare('SELECT amount_atomic FROM account_balances WHERE user_id=? AND asset=?').get(userId,asset);db.prepare('UPDATE account_balances SET amount_atomic=? WHERE user_id=? AND asset=?').run((BigInt(old?.amount_atomic||'0')+BigInt(delta)).toString(),userId,asset);ledger.push({userId,asset,delta,type,reference});},
 recordPlatformFinanceEntry(...args){finance.push(args);},checkRateLimit(){}});
 async function call(path,method,user,body={}){const req={method,body},res={statusCode:200,payload:null,headers:{},writeHead(status,headers){this.statusCode=status;this.headers=headers;},end(value){this.data=value;}};const handled=await api.handle(req,res,new URL('https://market.test'+path),user);return{handled,status:res.statusCode,payload:res.payload,res};}
 return{db,api,call,users,events,finance,ledger,product};
}

test('seller trust metrics',async()=>{const{call}=fixture(),r=await call('/api/marketplace/trust?id=1','GET',null),t=r.payload.trust;
 assert.equal(r.status,200);assert.equal(t.successPercent,50);assert.equal(t.salesCount,1);assert.equal(t.positiveReviews,1);assert.equal(t.negativeReviews,1);
 assert.equal(t.averageResponseMinutes,1.5);assert.equal(t.registeredAt,1000);assert.equal(t.emailVerified,true);assert.equal(t.identityVerified,false);});

test('favorites, seller-rating search and saved-search notifications',async()=>{const{call,api,db,product,users}=fixture();
 assert.equal((await call('/api/marketplace/favorites/11','POST',users.buyer,{})).status,200);
 assert.equal((await call('/api/marketplace/favorites','GET',users.buyer)).payload.favorites[0].productId,11);
 assert.equal((await call('/api/marketplace/saved-searches','POST',users.buyer,{title:'Elden Ring under 150',query:'Elden',filters:{maxPrice:150,category:'games',minRating:3,sort:'popular'}})).status,201);
 const found=await call('/api/marketplace/search?q=Elden&maxPrice=150&minRating=3','GET',users.buyer);assert.equal(found.payload.products.length,1);
 api.notifyProductChange({...product,price:100},{...product,price:75});
 assert.ok(db.prepare('SELECT COUNT(*) n FROM user_notifications WHERE user_id=2').get().n>0);});

test('public product questions and seller answers',async()=>{const{call,users}=fixture();
 const q=await call('/api/marketplace/products/11/questions','POST',users.buyer,{text:'Is this listing still available?'});assert.equal(q.status,201);
 assert.equal((await call('/api/marketplace/questions/'+q.payload.id+'/answer','POST',users.seller,{answer:'Yes, it is available.'})).status,200);
 const list=await call('/api/marketplace/products/11/questions','GET',null);assert.equal(list.payload.questions[0].answer,'Yes, it is available.');});

test('disputes, attachments, immutable history and restore prior timeline stage',async()=>{const{call,users,db}=fixture(),image={name:'evidence.png',type:'image/png',data:'data:image/png;base64,iVBORw0KGgo='};
 const opened=await call('/api/disputes','POST',users.buyer,{orderId:'ORD-DISPUTE',reason:'Товар не получен',description:'The seller did not deliver the purchased item.',attachments:[image]});
 assert.equal(opened.status,201);const id=opened.payload.disputeId;assert.match(id,/^DSP-[A-F0-9]{20}$/);
 assert.equal((await call('/api/disputes','GET',users.seller)).payload.disputes.length,1);
 assert.equal((await call('/api/disputes/'+id,'GET',users.buyer)).payload.dispute.messages[0].attachments.length,1);
 assert.equal((await call('/api/disputes/'+id+'/messages','POST',users.seller,{text:'We are checking delivery.'})).status,201);
 assert.equal((await call('/api/admin/disputes','GET',users.admin)).payload.disputes.length,1);
 assert.equal((await call('/api/disputes/'+id+'/status','PATCH',users.admin,{status:'under_review'})).status,200);
 assert.equal((await call('/api/disputes/'+id+'/status','PATCH',users.admin,{status:'resolved_buyer',resolution:'Refund is approved after checking the evidence.'})).status,200);
 assert.equal(db.prepare("SELECT stage FROM mp_fulfillment WHERE order_id='ORD-DISPUTE'").get().stage,'created');
 assert.throws(()=>db.prepare('UPDATE mp_dispute_events SET event_type=?').run('tampered'),/immutable/);
 const file=await call('/api/disputes/'+id+'/attachments/1','GET',users.buyer);assert.equal(file.status,200);assert.equal(file.res.data.length,8);});

test('five-stage timeline applies role checks and completes a normal service order',async()=>{const{call,users,db,events}=fixture(),path='/api/marketplace/orders/ORD-TIMELINE/';
 assert.equal((await call(path+'timeline','GET',users.buyer)).payload.timeline.stage,'created');
 assert.equal((await call(path+'step','POST',users.buyer,{step:'accept'})).status,403);
 for(const step of ['accept','waiting','delivered'])assert.equal((await call(path+'step','POST',users.seller,{step})).status,200);
 const done=await call(path+'step','POST',users.buyer,{step:'confirm'});assert.equal(done.status,200);assert.equal(done.payload.timeline.stage,'completed');
 assert.equal(JSON.parse(db.prepare("SELECT data FROM orders WHERE id='ORD-TIMELINE'").get().data).status,'completed');assert.equal(events.length,4);
 assert.equal((await call('/api/marketplace/orders/ORD-ESCROW/timeline','GET',users.buyer)).payload.timeline.stage,'accepted');});

test('promo code reservation and separate paid promotion accounting',async()=>{const{call,api,users,db,finance,ledger}=fixture();
 const created=await call('/api/seller/promo-codes','POST',users.seller,{code:'SAVE10',discountType:'percent',discountValue:10,maxUses:2});assert.equal(created.status,201);
 const quote=api.quotePromo(2,11,'SAVE10',100);assert.equal(quote.finalAmount,90);api.reservePromo(quote,'ORD-PROMO',2);
 assert.equal(db.prepare('SELECT usage_count FROM mp_promocodes WHERE id=?').get(created.payload.id).usage_count,1);api.finishPromo('ORD-PROMO',true);
 assert.equal(db.prepare("SELECT status FROM mp_promo_uses WHERE order_id='ORD-PROMO'").get().status,'applied');
 assert.throws(()=>api.quotePromo(2,11,'SAVE10',100),/already used|использовали/i);
 const promotion=await call('/api/seller/promotions','POST',users.seller,{productId:11,kind:'boost',days:3});
 assert.equal(promotion.status,201);assert.equal(promotion.payload.promotion.kind,'boost');assert.equal(ledger.length,1);assert.equal(finance.length,1);});

test('seller analytics and bulk listing updates',async()=>{const{call,users,db}=fixture();
 const a=await call('/api/seller/analytics','GET',users.seller);assert.equal(a.status,200);assert.equal(a.payload.analytics.sales,1);
 assert.equal((await call('/api/seller/products/bulk','PATCH',users.seller,{ids:[11],patch:{price:125,description:'Updated item description',active:false}})).status,200);
 const p=JSON.parse(db.prepare('SELECT data FROM products WHERE id=11').get().data);assert.equal(p.price,125);assert.equal(p.active,false);});
