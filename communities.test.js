'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const createCommunitiesApi=require('./communities-server');

function fixture(){
  const db=new DatabaseSync(':memory:');
  db.exec("CREATE TABLE users(id INTEGER PRIMARY KEY,display_name TEXT NOT NULL); CREATE TABLE user_avatars(user_id INTEGER PRIMARY KEY,updated_at INTEGER);");
  db.prepare('INSERT INTO users(id,display_name) VALUES(1,?),(2,?),(3,?)').run('Owner','Member Two','Member Three');
  const api=createCommunitiesApi({
    db,
    sendJson(res,status,payload){res.statusCode=status;res.payload=payload;return payload;},
    async readBody(req){return req.body||{};},
    checkRateLimit(){},
    async scanBufferIfConfigured(){},
    validateChatAttachment(){throw new Error('Attachments are not part of this test');}
  });
  const users={owner:{id:1},two:{id:2},three:{id:3}};
  async function call(path,method,user,body={}){
    const req={method,body};
    const res={statusCode:200,payload:null,headers:{},writeHead(status,headers){this.statusCode=status;this.headers=headers;},end(value){this.data=value;}};
    const handled=await api.handle(req,res,new URL('https://example.test'+path),user);
    return {handled,status:res.statusCode,payload:res.payload,res};
  }
  return {db,call,users};
}

test('public group creation, joining, messages, reactions and topics work',async()=>{
  const {call,users}=fixture();
  const created=await call('/api/communities','POST',users.owner,{kind:'group',title:'Berserk community',visibility:'public',createDiscussionGroup:false});
  assert.equal(created.status,201);
  const id=created.payload.community.id;
  assert.equal(created.payload.community.role,'owner');
  const discover=await call('/api/communities?scope=discover&kind=group','GET',users.two);
  assert.equal(discover.payload.communities.length,1);
  const joined=await call('/api/communities/'+id+'/join','POST',users.two,{});
  assert.equal(joined.payload.joined,true);
  const sent=await call('/api/communities/'+id+'/messages','POST',users.two,{text:'Hello group'});
  assert.equal(sent.status,201);
  const list=await call('/api/communities/'+id+'/messages','GET',users.owner);
  assert.equal(list.payload.messages[0].body,'Hello group');
  assert.equal(list.payload.messages[0].authorName,'Member Two');
  const reaction=await call('/api/communities/'+id+'/messages/'+sent.payload.messageId+'/reactions','POST',users.owner,{reaction:'🔥'});
  assert.equal(reaction.payload.selected,true);
  const reacted=await call('/api/communities/'+id+'/messages','GET',users.two);
  assert.equal(reacted.payload.messages[0].reactions[0].reaction,'🔥');
  const topic=await call('/api/communities/'+id+'/topics','POST',users.owner,{title:'Support'});
  assert.equal(topic.status,201);
  assert.equal(topic.payload.topics.length,2);
});

test('private group join requests require owner approval',async()=>{
  const {call,users}=fixture();
  const created=await call('/api/communities','POST',users.owner,{kind:'group',title:'Private room',visibility:'private',joinPolicy:'request'});
  const id=created.payload.community.id;
  const request=await call('/api/communities/'+id+'/join','POST',users.two,{});
  assert.equal(request.payload.requested,true);
  const requests=await call('/api/communities/'+id+'/join-requests','GET',users.owner);
  assert.equal(requests.payload.requests.length,1);
  const requestId=requests.payload.requests[0].id;
  const approved=await call('/api/communities/'+id+'/join-requests/'+requestId+'/approve','POST',users.owner,{});
  assert.equal(approved.payload.ok,true);
  const details=await call('/api/communities/'+id,'GET',users.two);
  assert.equal(details.payload.community.isMember,true);
});

test('channels create a discussion group and only publishers can post',async()=>{
  const {call,users}=fixture();
  const created=await call('/api/communities','POST',users.owner,{kind:'channel',title:'Market news',visibility:'public'});
  assert.equal(created.status,201);
  const id=created.payload.community.id;
  assert.match(created.payload.community.discussionGroupId,/^COM-[A-F0-9]{24}$/);
  await call('/api/communities/'+id+'/join','POST',users.two,{});
  const denied=await call('/api/communities/'+id+'/messages','POST',users.two,{text:'I should not be able to publish'});
  assert.equal(denied.status,403);
  const published=await call('/api/communities/'+id+'/messages','POST',users.owner,{text:'Official news'});
  assert.equal(published.status,201);
  const feed=await call('/api/communities/'+id+'/messages','GET',users.two);
  assert.equal(feed.payload.messages[0].body,'Official news');
});

test('polls store votes and expose per-user selection',async()=>{
  const {call,users}=fixture();
  const created=await call('/api/communities','POST',users.owner,{kind:'group',title:'Poll room',visibility:'public',createDiscussionGroup:false});
  const id=created.payload.community.id;
  await call('/api/communities/'+id+'/join','POST',users.two,{});
  const poll=await call('/api/communities/'+id+'/polls','POST',users.owner,{question:'Choose one',options:['A','B']});
  assert.equal(poll.status,201);
  const vote=await call('/api/communities/'+id+'/polls/'+poll.payload.pollId+'/vote','POST',users.two,{optionIndex:1});
  assert.equal(vote.payload.ok,true);
  const messages=await call('/api/communities/'+id+'/messages','GET',users.two);
  assert.equal(messages.payload.messages[0].poll.options[1].selected,true);
  assert.equal(messages.payload.messages[0].poll.options[1].votes,1);
});
