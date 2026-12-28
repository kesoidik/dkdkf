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
  const discussionMember = await call('/api/communities/'+created.payload.community.discussionGroupId,'GET',users.owner);
  assert.equal(discussionMember.payload.community.isMember,true);
  await call('/api/communities/'+id+'/join','POST',users.two,{});
  const denied=await call('/api/communities/'+id+'/messages','POST',users.two,{text:'I should not be able to publish'});
  assert.equal(denied.status,403);
  const published=await call('/api/communities/'+id+'/messages','POST',users.owner,{text:'Official news'});
  assert.equal(published.status,201);
  const feed=await call('/api/communities/'+id+'/messages','GET',users.two);
  assert.equal(feed.payload.messages[0].body,'Official news');
  const post=feed.payload.messages[0];
  assert.ok(post.discussionTopicId,'channel publication must have its own discussion topic');
  assert.equal(post.discussionCount,0);
  const comment=await call('/api/communities/'+created.payload.community.discussionGroupId+'/messages','POST',users.two,{text:'Comment on this post',topicId:post.discussionTopicId});
  assert.equal(comment.status,201);
  const thread=await call('/api/communities/'+created.payload.community.discussionGroupId+'/messages?topicId='+post.discussionTopicId,'GET',users.owner);
  assert.equal(thread.payload.messages[0].body,'Comment on this post');
  const refreshed=await call('/api/communities/'+id+'/messages','GET',users.two);
  assert.equal(refreshed.payload.messages[0].discussionCount,1);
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


test('group membership and channel publisher permissions are enforced server-side',async()=>{
  const {call,users}=fixture();
  const group=await call('/api/communities','POST',users.owner,{kind:'group',title:'Moderated room',visibility:'public',membersCanSend:false,createDiscussionGroup:false});
  const groupId=group.payload.community.id;
  await call('/api/communities/'+groupId+'/join','POST',users.two,{});
  const denied=await call('/api/communities/'+groupId+'/messages','POST',users.two,{text:'Not allowed'});
  assert.equal(denied.status,403);
  const channel=await call('/api/communities','POST',users.owner,{kind:'channel',title:'Private news',visibility:'public'});
  const channelId=channel.payload.community.id;
  const outsider=await call('/api/communities/'+channelId+'/messages','POST',users.two,{text:'Not a member'});
  assert.equal(outsider.status,403);
});

test('public slug opens only public communities and message reports are single-submission',async()=>{
  const {call,users}=fixture();
  const created=await call('/api/communities','POST',users.owner,{kind:'group',title:'Report room',visibility:'public',slug:'report-room',createDiscussionGroup:false});
  const id=created.payload.community.id;
  await call('/api/communities/'+id+'/join','POST',users.two,{});
  const sent=await call('/api/communities/'+id+'/messages','POST',users.two,{text:'Suspicious message'});
  const opened=await call('/api/communities/by-slug/report-room','GET',users.three);
  assert.equal(opened.payload.community.id,id);
  const report=await call('/api/communities/'+id+'/messages/'+sent.payload.messageId+'/report','POST',users.three,{reason:'scam',details:'Looks suspicious'});
  assert.equal(report.status,201);
  const duplicate=await call('/api/communities/'+id+'/messages/'+sent.payload.messageId+'/report','POST',users.three,{reason:'scam'});
  assert.equal(duplicate.status,409);
  const reports=await call('/api/communities/'+id+'/reports','GET',users.owner);
  assert.equal(reports.payload.reports.length,1);
});


test('owners can revoke invitation links and delete a community with its discussion group',async()=>{
  const {call,db,users}=fixture();
  const channel=await call('/api/communities','POST',users.owner,{kind:'channel',title:'Channel to remove',visibility:'public'});
  const id=channel.payload.community.id,discussionId=channel.payload.community.discussionGroupId;
  const invite=await call('/api/communities/'+id+'/invites','POST',users.owner,{maxUses:2,expiresInHours:24});
  assert.equal(invite.status,201);
  const links=await call('/api/communities/'+id+'/invites','GET',users.owner);
  assert.equal(links.payload.invites.length,1);
  const revoke=await call('/api/communities/'+id+'/invites/'+links.payload.invites[0].id,'DELETE',users.owner,{});
  assert.equal(revoke.payload.ok,true);
  const token=invite.payload.token;
  const redeemed=await call('/api/communities/invites/'+token+'/redeem','POST',users.two,{});
  assert.equal(redeemed.status,404);
  const deleted=await call('/api/communities/'+id,'DELETE',users.owner,{});
  assert.equal(deleted.payload.deleted,true);
  assert.equal(db.prepare('SELECT id FROM communities WHERE id=?').get(id),undefined);
  assert.equal(db.prepare('SELECT id FROM communities WHERE id=?').get(discussionId),undefined);
});


test('community admin actions enforce each separately granted permission',async()=>{
  const {call,users}=fixture();
  const created=await call('/api/communities','POST',users.owner,{kind:'group',title:'Limited admin room',visibility:'public',createDiscussionGroup:false});
  const id=created.payload.community.id;
  await call('/api/communities/'+id+'/join','POST',users.two,{});
  const permissions={manageInfo:false,manageMembers:true,deleteMessages:false,pinMessages:false,manageInvites:false,publish:false,manageAdmins:false,manageTopics:false,moderate:false};
  const promoted=await call('/api/communities/'+id+'/members/2','PATCH',users.owner,{role:'admin',permissions});
  assert.equal(promoted.status,200);
  const post=await call('/api/communities/'+id+'/messages','POST',users.owner,{text:'Owner post'});
  const pin=await call('/api/communities/'+id+'/messages/'+post.payload.messageId+'/pin','POST',users.two,{});
  assert.equal(pin.status,403);
  const edit=await call('/api/communities/'+id+'/messages/'+post.payload.messageId,'PATCH',users.two,{text:'Unauthorized edit'});
  assert.equal(edit.status,403);
  const topic=await call('/api/communities/'+id+'/topics','POST',users.two,{title:'Unauthorized topic'});
  assert.equal(topic.status,403);
  const detail=await call('/api/communities/'+id,'GET',users.two);
  assert.equal(detail.payload.community.canPinMessages,false);
  assert.equal(detail.payload.community.canDeleteMessages,false);
  assert.equal(detail.payload.community.canManageTopics,false);
});


test('scheduled channel posts stay private until publication time and then gain a discussion thread',async()=>{
  const {call,db,users}=fixture();
  const created=await call('/api/communities','POST',users.owner,{kind:'channel',title:'Scheduled news',visibility:'public'});
  const channelId=created.payload.community.id,discussionId=created.payload.community.discussionGroupId;
  await call('/api/communities/'+channelId+'/join','POST',users.two,{});
  const scheduledAt=Date.now()+60*60*1000;
  const post=await call('/api/communities/'+channelId+'/messages','POST',users.owner,{text:'Not published yet',scheduleAt:scheduledAt});
  assert.equal(post.status,201);
  const ownerFeed=await call('/api/communities/'+channelId+'/messages','GET',users.owner);
  assert.equal(ownerFeed.payload.messages.length,1);
  assert.equal(ownerFeed.payload.messages[0].isScheduled,true);
  assert.equal(ownerFeed.payload.messages[0].discussionTopicId,null);
  const publicFeed=await call('/api/communities/'+channelId+'/messages','GET',users.two);
  assert.equal(publicFeed.payload.messages.length,0);
  db.prepare('UPDATE community_messages SET publish_at=? WHERE id=?').run(Date.now()-1000,post.payload.messageId);
  const published=await call('/api/communities/'+channelId+'/messages','GET',users.two);
  assert.equal(published.payload.messages.length,1);
  assert.equal(published.payload.messages[0].isScheduled,false);
  assert.ok(published.payload.messages[0].discussionTopicId);
  const invalid=await call('/api/communities/'+channelId+'/messages','POST',users.owner,{text:'Too soon',scheduleAt:Date.now()+1000});
  assert.equal(invalid.status,400);
});


test('community message history search is case-insensitive and does not mark search results as read',async()=>{
  const {call,db,users}=fixture();
  const created=await call('/api/communities','POST',users.owner,{kind:'group',title:'Searchable room',visibility:'public',createDiscussionGroup:false});
  const id=created.payload.community.id;
  await call('/api/communities/'+id+'/join','POST',users.two,{});
  await call('/api/communities/'+id+'/messages','POST',users.owner,{text:'The Purple Berserk Sword'});
  await call('/api/communities/'+id+'/messages','POST',users.owner,{text:'Another unrelated note'});
  const results=await call('/api/communities/'+id+'/messages?q=purple','GET',users.two);
  assert.equal(results.payload.messages.length,1);
  assert.equal(results.payload.messages[0].body,'The Purple Berserk Sword');
  const none=await call('/api/communities/'+id+'/messages?q=missing','GET',users.two);
  assert.equal(none.payload.messages.length,0);
  assert.equal(db.prepare('SELECT community_id FROM community_reads WHERE community_id=? AND user_id=?').get(id,users.two.id),undefined);
});
