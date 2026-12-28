'use strict';
const cryptoDefault = require('node:crypto');

const COMMUNITY_ID_RE = /^COM-[A-F0-9]{24}$/;
const PERMISSION_KEYS = ['manageInfo','manageMembers','deleteMessages','pinMessages','manageInvites','publish','manageAdmins','manageTopics','moderate'];
const REACTIONS = new Set(['👍','❤️','🔥','😂','🎉','😮','😢','👎']);

function createCommunitiesApi(options) {
  const db=options.db, crypto=options.crypto||cryptoDefault, sendJson=options.sendJson, readBody=options.readBody;
  const checkRateLimit=options.checkRateLimit, scan=options.scanBufferIfConfigured|| (async()=>{});
  const validateAttachment=options.validateChatAttachment;
  db.exec([
    "CREATE TABLE IF NOT EXISTS communities (id TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('group','channel')),visibility TEXT NOT NULL DEFAULT 'public' CHECK(visibility IN ('public','private')),title TEXT NOT NULL,slug TEXT UNIQUE,description TEXT NOT NULL DEFAULT '',avatar_mime TEXT,avatar_data BLOB,owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,join_policy TEXT NOT NULL DEFAULT 'open' CHECK(join_policy IN ('open','request')),allow_history INTEGER NOT NULL DEFAULT 1,slow_mode_seconds INTEGER NOT NULL DEFAULT 0,members_can_send INTEGER NOT NULL DEFAULT 1,member_visibility TEXT NOT NULL DEFAULT 'members' CHECK(member_visibility IN ('hidden','members','everyone')),admin_visibility TEXT NOT NULL DEFAULT 'members' CHECK(admin_visibility IN ('hidden','members','everyone')),discussion_group_id TEXT REFERENCES communities(id) ON DELETE SET NULL,linked_channel_id TEXT REFERENCES communities(id) ON DELETE SET NULL,storage_bytes INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_communities_discovery ON communities(visibility,kind,updated_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_communities_owner ON communities(owner_user_id,updated_at DESC)",
    "CREATE TABLE IF NOT EXISTS community_members (community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('owner','admin','member')),permissions TEXT NOT NULL DEFAULT '{}',muted_until INTEGER,joined_at INTEGER NOT NULL,PRIMARY KEY(community_id,user_id))",
    "CREATE INDEX IF NOT EXISTS idx_community_members_user ON community_members(user_id,joined_at DESC)",
    "CREATE TABLE IF NOT EXISTS community_bans (community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,banned_by INTEGER NOT NULL REFERENCES users(id),reason TEXT NOT NULL DEFAULT '',created_at INTEGER NOT NULL,PRIMARY KEY(community_id,user_id))",
    "CREATE TABLE IF NOT EXISTS community_join_requests (id INTEGER PRIMARY KEY AUTOINCREMENT,community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,UNIQUE(community_id,user_id))",
    "CREATE TABLE IF NOT EXISTS community_invites (id INTEGER PRIMARY KEY AUTOINCREMENT,community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,token_hash TEXT NOT NULL UNIQUE,created_by INTEGER NOT NULL REFERENCES users(id),expires_at INTEGER,max_uses INTEGER NOT NULL DEFAULT 0,uses_count INTEGER NOT NULL DEFAULT 0,revoked_at INTEGER,created_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS community_topics (id INTEGER PRIMARY KEY AUTOINCREMENT,community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,title TEXT NOT NULL,created_by INTEGER NOT NULL REFERENCES users(id),created_at INTEGER NOT NULL,source_channel_message_id INTEGER,UNIQUE(community_id,title))",
    "CREATE TABLE IF NOT EXISTS community_messages (id INTEGER PRIMARY KEY AUTOINCREMENT,community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,author_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,topic_id INTEGER REFERENCES community_topics(id) ON DELETE SET NULL,reply_to_id INTEGER REFERENCES community_messages(id) ON DELETE SET NULL,body TEXT NOT NULL DEFAULT '',pinned_at INTEGER,edited_at INTEGER,publish_at INTEGER,created_at INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_community_messages_space ON community_messages(community_id,id DESC)",
    "CREATE TABLE IF NOT EXISTS community_attachments (id TEXT PRIMARY KEY,community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,message_id INTEGER NOT NULL REFERENCES community_messages(id) ON DELETE CASCADE,file_name TEXT NOT NULL,mime_type TEXT NOT NULL,data BLOB NOT NULL,size_bytes INTEGER NOT NULL,created_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS community_reactions (message_id INTEGER NOT NULL REFERENCES community_messages(id) ON DELETE CASCADE,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,reaction TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(message_id,user_id,reaction))",
    "CREATE TABLE IF NOT EXISTS community_message_views (message_id INTEGER NOT NULL REFERENCES community_messages(id) ON DELETE CASCADE,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,viewed_at INTEGER NOT NULL,PRIMARY KEY(message_id,user_id))",
    "CREATE TABLE IF NOT EXISTS community_reports (id INTEGER PRIMARY KEY AUTOINCREMENT,community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,message_id INTEGER NOT NULL REFERENCES community_messages(id) ON DELETE CASCADE,reporter_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,reason TEXT NOT NULL,details TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved','dismissed')),handled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,UNIQUE(message_id,reporter_user_id))",
    "CREATE TABLE IF NOT EXISTS community_polls (id INTEGER PRIMARY KEY AUTOINCREMENT,message_id INTEGER NOT NULL UNIQUE REFERENCES community_messages(id) ON DELETE CASCADE,community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,question TEXT NOT NULL,options_json TEXT NOT NULL,multiple_answers INTEGER NOT NULL DEFAULT 0,anonymous INTEGER NOT NULL DEFAULT 0,closes_at INTEGER,created_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS community_poll_votes (poll_id INTEGER NOT NULL REFERENCES community_polls(id) ON DELETE CASCADE,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,option_index INTEGER NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(poll_id,user_id,option_index))",
    "CREATE TABLE IF NOT EXISTS community_reads (community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,last_read_message_id INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL,PRIMARY KEY(community_id,user_id))",
    "CREATE TABLE IF NOT EXISTS community_audit (id INTEGER PRIMARY KEY AUTOINCREMENT,community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,action TEXT NOT NULL,target_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,details_json TEXT NOT NULL DEFAULT '{}',created_at INTEGER NOT NULL)"
  ].join(';'));
  const topicColumns=new Set(db.prepare('PRAGMA table_info(community_topics)').all().map(row=>row.name));
  if(!topicColumns.has('source_channel_message_id'))db.exec('ALTER TABLE community_topics ADD COLUMN source_channel_message_id INTEGER');
  const messageColumns=new Set(db.prepare('PRAGMA table_info(community_messages)').all().map(row=>row.name));
  if(!messageColumns.has('publish_at'))db.exec('ALTER TABLE community_messages ADD COLUMN publish_at INTEGER');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_community_topics_source_post ON community_topics(community_id,source_channel_message_id) WHERE source_channel_message_id IS NOT NULL');

  const now=()=>Date.now(), makeId=()=>'COM-'+crypto.randomBytes(12).toString('hex').toUpperCase();
  const hashToken=value=>crypto.createHash('sha256').update(String(value)).digest('hex');
  const clean=(value,max)=>String(value==null?'':value).replace(/\u0000/g,'').replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,' ').normalize('NFC').trim().slice(0,max);
  const getSpace=id=>db.prepare('SELECT * FROM communities WHERE id=?').get(id)||null;
  const getMember=(spaceId,userId)=>db.prepare('SELECT * FROM community_members WHERE community_id=? AND user_id=?').get(spaceId,userId)||null;
  const banned=(spaceId,userId)=>Boolean(db.prepare('SELECT 1 FROM community_bans WHERE community_id=? AND user_id=?').get(spaceId,userId));
  const parsePerms=value=>{try{const raw=JSON.parse(String(value||'{}')),out={};for(const key of PERMISSION_KEYS)out[key]=raw[key]===true;return out;}catch{return {};}};
  const permission=(space,user,key)=>{if(!user)return false;const m=getMember(space.id,user.id);if(!m)return false;if(m.role==='owner'||Number(space.owner_user_id)===Number(user.id))return true;return m.role==='admin'&&parsePerms(m.permissions)[key]===true;};
  const auth=(user,res)=>{if(user)return true;sendJson(res,401,{error:'Войдите в аккаунт, чтобы пользоваться сообществами.'});return false;};
  const audit=(spaceId,actor,action,target=null,details={})=>db.prepare('INSERT INTO community_audit(community_id,actor_user_id,action,target_user_id,details_json,created_at) VALUES(?,?,?,?,?,?)').run(spaceId,actor||null,action,target||null,JSON.stringify(details),now());
  const profile=(userId)=>{const row=db.prepare('SELECT u.id,u.display_name,(SELECT a.updated_at FROM user_avatars a WHERE a.user_id=u.id) AS avatar_updated FROM users u WHERE u.id=?').get(userId);return row?{userId:Number(row.id),displayName:String(row.display_name||'Пользователь #'+row.id),avatarUrl:row.avatar_updated?'/api/profiles/'+Number(row.id)+'/avatar?v='+Number(row.avatar_updated):''}:null;};
  const team=(space,user)=>{const member=Boolean(getMember(space.id,user.id));const may=space.admin_visibility==='everyone'||(space.admin_visibility==='members'&&member);if(!may)return [];return db.prepare("SELECT user_id AS userId,role,permissions,joined_at AS joinedAt FROM community_members WHERE community_id=? AND role IN ('owner','admin') ORDER BY CASE role WHEN 'owner' THEN 0 ELSE 1 END,joined_at").all(space.id).map(row=>({...profile(row.userId),role:row.role,joinedAt:Number(row.joinedAt),permissions:row.role==='admin'&&member?parsePerms(row.permissions):undefined}));};
  const canPost=(space,user,member)=>Boolean(member&&!banned(space.id,user.id)&&(!member.muted_until||Number(member.muted_until)<=now())&&(space.kind==='channel'?permission(space,user,'publish'):(Boolean(space.members_can_send)||permission(space,user,'publish'))));
  const serialize=(space,user,withTeam=false)=>{
    const m=getMember(space.id,user.id),isMember=Boolean(m),role=m?.role||'',count=Number(db.prepare('SELECT COUNT(*) AS n FROM community_members WHERE community_id=?').get(space.id).n);
    const out={id:space.id,kind:space.kind,visibility:space.visibility,title:space.title,slug:space.slug||'',description:space.description||'',avatarUrl:space.avatar_data?'/api/communities/'+space.id+'/avatar?v='+Number(space.updated_at):'',ownerUserId:Number(space.owner_user_id),memberCount:count,joinPolicy:space.join_policy,allowHistory:Boolean(space.allow_history),membersCanSend:Boolean(space.members_can_send),memberVisibility:space.member_visibility,adminVisibility:space.admin_visibility,slowModeSeconds:Number(space.slow_mode_seconds||0),discussionGroupId:space.discussion_group_id||'',linkedChannelId:space.linked_channel_id||'',isMember,role,permissions:m?parsePerms(m.permissions):{},canManageInfo:permission(space,user,'manageInfo'),canManageMembers:permission(space,user,'manageMembers'),canManageAdmins:permission(space,user,'manageAdmins'),canModerate:permission(space,user,'moderate'),canManageInvites:permission(space,user,'manageInvites'),canManageTopics:permission(space,user,'manageTopics'),canPinMessages:permission(space,user,'pinMessages'),canDeleteMessages:permission(space,user,'deleteMessages'),canPublish:permission(space,user,'publish'),canPost:canPost(space,user,m),canRead:isMember||(space.visibility==='public'&&Boolean(space.allow_history)),pendingRequests:permission(space,user,'manageMembers')?Number(db.prepare("SELECT COUNT(*) AS n FROM community_join_requests WHERE community_id=? AND status='pending'").get(space.id).n):0,unreadCount:isMember?Number(db.prepare('SELECT COUNT(*) AS n FROM community_messages m LEFT JOIN community_reads r ON r.community_id=m.community_id AND r.user_id=? WHERE m.community_id=? AND m.id>COALESCE(r.last_read_message_id,0) AND m.author_user_id<>? AND (m.publish_at IS NULL OR m.publish_at<=?)').get(user.id,space.id,user.id,now()).n):0,createdAt:Number(space.created_at),updatedAt:Number(space.updated_at)};
    if(withTeam)out.team=team(space,user);
    return out;
  };
  const requireSpace=(id,user,res)=>{const space=getSpace(id);if(!space||(space.visibility==='private'&&!getMember(id,user.id))) {sendJson(res,404,{error:'Сообщество не найдено.'});return null;}if(banned(id,user.id)){sendJson(res,403,{error:'Вы заблокированы в этом сообществе.'});return null;}return {space,member:getMember(id,user.id)};};
  const addMember=(space,userId)=>{db.prepare("INSERT OR IGNORE INTO community_members(community_id,user_id,role,permissions,joined_at) VALUES(?,?,'member','{}',?)").run(space.id,userId,now());};
  const joinLinkedDiscussion=(space,userId)=>{if(space.kind==='channel'&&space.discussion_group_id){const linked=getSpace(space.discussion_group_id);if(linked&&!banned(linked.id,userId))addMember(linked,userId);}};
  const join=(space,user,viaInvite=false)=>{
    if(banned(space.id,user.id))return {error:'Вы заблокированы в этом сообществе.',status:403};
    if(getMember(space.id,user.id))return {joined:true,alreadyMember:true};
    if(space.visibility==='private'&&!viaInvite){
      if(space.join_policy!=='request')return {error:'В приватное сообщество можно вступить только по приглашению.',status:403};
      const t=now();db.prepare("INSERT INTO community_join_requests(community_id,user_id,status,created_at,updated_at) VALUES(?,?,'pending',?,?) ON CONFLICT(community_id,user_id) DO UPDATE SET status='pending',updated_at=excluded.updated_at").run(space.id,user.id,t,t);
      audit(space.id,user.id,'join_request_created');return {requested:true};
    }
    addMember(space,user.id);joinLinkedDiscussion(space,user.id);audit(space.id,user.id,'member_joined');return {joined:true};
  };
  const serializeMessage=(row,userId)=>{
    const files=db.prepare('SELECT id,file_name AS name,mime_type AS type,size_bytes AS sizeBytes FROM community_attachments WHERE message_id=? ORDER BY created_at,id').all(row.id).map(f=>({...f,url:'/api/community-attachments/'+f.id}));
    const reactions=db.prepare('SELECT reaction,COUNT(*) AS count,MAX(CASE WHEN user_id=? THEN 1 ELSE 0 END) AS mine FROM community_reactions WHERE message_id=? GROUP BY reaction').all(userId,row.id).map(r=>({reaction:r.reaction,count:Number(r.count),mine:Boolean(r.mine)}));
    const pollRow=db.prepare('SELECT * FROM community_polls WHERE message_id=?').get(row.id);let poll=null;
    const sourceSpace=row.community_id?getSpace(row.community_id):null;
    const discussionTopic=sourceSpace?.kind==='channel'&&sourceSpace.discussion_group_id?db.prepare('SELECT id FROM community_topics WHERE community_id=? AND source_channel_message_id=?').get(sourceSpace.discussion_group_id,row.id):null;
    const discussionTopicId=discussionTopic?Number(discussionTopic.id):null;
    const discussionCount=discussionTopicId?Number(db.prepare('SELECT COUNT(*) AS n FROM community_messages WHERE topic_id=?').get(discussionTopicId).n):0;
    const publishAt=row.publish_at?Number(row.publish_at):null;
    if(pollRow){const opts=JSON.parse(pollRow.options_json),counts=db.prepare('SELECT option_index,COUNT(*) AS n FROM community_poll_votes WHERE poll_id=? GROUP BY option_index').all(pollRow.id),mine=db.prepare('SELECT option_index FROM community_poll_votes WHERE poll_id=? AND user_id=?').all(pollRow.id,userId).map(v=>Number(v.option_index));poll={id:Number(pollRow.id),question:pollRow.question,options:opts.map((label,index)=>({index,label,votes:Number(counts.find(v=>Number(v.option_index)===index)?.n||0),selected:mine.includes(index)})),multipleAnswers:Boolean(pollRow.multiple_answers),anonymous:Boolean(pollRow.anonymous),closesAt:pollRow.closes_at?Number(pollRow.closes_at):null,closed:Boolean(pollRow.closes_at&&Number(pollRow.closes_at)<=now())};}
    return {id:Number(row.id),body:row.body,authorUserId:Number(row.author_user_id),authorName:String(row.display_name||'Пользователь #'+row.author_user_id),authorAvatarUrl:row.avatar_updated?'/api/profiles/'+Number(row.author_user_id)+'/avatar?v='+Number(row.avatar_updated):'',topicId:row.topic_id==null?null:Number(row.topic_id),replyToId:row.reply_to_id==null?null:Number(row.reply_to_id),pinnedAt:row.pinned_at?Number(row.pinned_at):null,editedAt:row.edited_at?Number(row.edited_at):null,createdAt:Number(row.created_at),publishAt,isScheduled:Boolean(publishAt&&publishAt>now()),viewCount:Number(db.prepare('SELECT COUNT(*) AS n FROM community_message_views WHERE message_id=?').get(row.id).n),discussionTopicId,discussionCount,attachments:files,reactions,poll};
  };
  const getMessages=(space,user,topicId,query='')=>{const params=[space.id];let where='';if(topicId){where=' AND m.topic_id=?';params.push(topicId);}if(query){where+=' AND instr(lower(m.body),?)>0';params.push(query.toLowerCase());}if(space.kind==='channel'){where+=' AND (m.publish_at IS NULL OR m.publish_at<=? OR (m.author_user_id=? AND ?=1))';params.push(now(),user.id,canPost(space,user,getMember(space.id,user.id))?1:0);}const rows=db.prepare('SELECT m.*,u.display_name,(SELECT a.updated_at FROM user_avatars a WHERE a.user_id=u.id) AS avatar_updated FROM community_messages m JOIN users u ON u.id=m.author_user_id WHERE m.community_id=?'+where+' ORDER BY CASE WHEN m.pinned_at IS NULL THEN 1 ELSE 0 END,m.id DESC LIMIT 100').all(...params).reverse();if(space.kind==='channel'&&space.discussion_group_id){for(const row of rows){if(row.publish_at&&Number(row.publish_at)>now())continue;const exists=db.prepare('SELECT id FROM community_topics WHERE community_id=? AND source_channel_message_id=?').get(space.discussion_group_id,row.id);if(!exists)db.prepare('INSERT OR IGNORE INTO community_topics(community_id,title,created_by,created_at,source_channel_message_id) VALUES(?,?,?,?,?)').run(space.discussion_group_id,'Публикация #'+row.id,row.author_user_id,row.created_at,row.id);}}return rows.map(r=>serializeMessage(r,user.id));};

  async function handle(req,res,url,user){
    const path=url.pathname,method=req.method||'GET';
    if(path==='/api/communities'&&method==='GET'){
      if(!auth(user,res))return true;checkRateLimit(req,'communities-list',60,60000);
      const discover=url.searchParams.get('scope')==='discover',kind=url.searchParams.get('kind')||'',q=clean(url.searchParams.get('q'),80).toLowerCase();
      const rows=discover?db.prepare("SELECT * FROM communities WHERE visibility='public' AND linked_channel_id IS NULL AND (?='' OR kind=?) AND (?='' OR instr(lower(title||' '||description),?)>0) ORDER BY updated_at DESC LIMIT 100").all(kind,kind,q,q):db.prepare("SELECT c.* FROM communities c JOIN community_members m ON m.community_id=c.id WHERE m.user_id=? AND c.linked_channel_id IS NULL AND (?='' OR c.kind=?) ORDER BY c.updated_at DESC LIMIT 100").all(user.id,kind,kind);
      return sendJson(res,200,{communities:rows.map(r=>serialize(r,user,false))});
    }
    if(path==='/api/communities'&&method==='POST'){
      if(!auth(user,res))return true;checkRateLimit(req,'communities-create',5,3600000);
      if(Number(db.prepare('SELECT COUNT(*) AS n FROM communities WHERE owner_user_id=? AND linked_channel_id IS NULL').get(user.id).n)>=10)return sendJson(res,429,{error:'Можно создать не более 10 сообществ.'});
      const body=await readBody(req,2*1024*1024),kind=['group','channel'].includes(body.kind)?body.kind:'',title=clean(body.title,60),description=clean(body.description,1000),visibility=body.visibility==='private'?'private':'public';
      if(!kind||title.length<3)return sendJson(res,400,{error:'Укажите тип и название от 3 до 60 символов.'});
      const slug=clean(body.slug,40).toLowerCase();if(slug&&!/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$/.test(slug))return sendJson(res,400,{error:'Ссылка должна содержать 3–40 латинских букв, цифр или дефисов.'});
      if(slug&&db.prepare('SELECT id FROM communities WHERE slug=?').get(slug))return sendJson(res,409,{error:'Эта ссылка уже занята.'});
      let avatar=null;if(body.avatar){avatar=validateAttachment({name:body.avatar.name||'avatar',type:body.avatar.type,data:body.avatar.data});if(!avatar.mime.startsWith('image/')||avatar.buffer.length>1024*1024)return sendJson(res,413,{error:'Аватар должен быть изображением до 1 МБ.'});await scan(avatar.buffer);}
      const t=now(),spaceId=makeId();db.exec('BEGIN IMMEDIATE');
      try{
        db.prepare('INSERT INTO communities(id,kind,visibility,title,slug,description,avatar_mime,avatar_data,owner_user_id,join_policy,allow_history,members_can_send,member_visibility,admin_visibility,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(spaceId,kind,visibility,title,slug||null,description,avatar?.mime||null,avatar?.buffer||null,user.id,body.joinPolicy==='request'?'request':'open',body.allowHistory===false?0:1,body.membersCanSend===false?0:1,['hidden','members','everyone'].includes(body.memberVisibility)?body.memberVisibility:'members',['hidden','members','everyone'].includes(body.adminVisibility)?body.adminVisibility:'members',t,t);
        db.prepare("INSERT INTO community_members(community_id,user_id,role,permissions,joined_at) VALUES(?,?,'owner','{}',?)").run(spaceId,user.id,t);
        if(kind==='group')db.prepare("INSERT INTO community_topics(community_id,title,created_by,created_at) VALUES(?,'Общее',?,?)").run(spaceId,user.id,t);
        if(kind==='channel'&&body.createDiscussionGroup!==false){
          const groupId=makeId();db.prepare("INSERT INTO communities(id,kind,visibility,title,description,owner_user_id,join_policy,allow_history,members_can_send,member_visibility,admin_visibility,linked_channel_id,created_at,updated_at) VALUES(?,'group',?,?,?,?,'open',1,1,'members','members',?,?,?)").run(groupId,visibility,title+' · обсуждение','Обсуждение публикаций канала «'+title+'»',user.id,spaceId,t,t);
          db.prepare("INSERT INTO community_members(community_id,user_id,role,permissions,joined_at) VALUES(?,?,'owner','{}',?)").run(groupId,user.id,t);
          db.prepare("INSERT INTO community_topics(community_id,title,created_by,created_at) VALUES(?,'Комментарии',?,?)").run(groupId,user.id,t);
          db.prepare('UPDATE communities SET discussion_group_id=? WHERE id=?').run(groupId,spaceId);
        }
        audit(spaceId,user.id,'community_created',null,{kind,visibility});db.exec('COMMIT');
      }catch(error){try{db.exec('ROLLBACK');}catch{};if(String(error.message||'').includes('UNIQUE'))return sendJson(res,409,{error:'Эта ссылка уже занята.'});throw error;}
      const created=getSpace(spaceId);return sendJson(res,201,{community:serialize(created,user,true)});
    }

    const avatarMatch=path.match(/^\/api\/communities\/(COM-[A-F0-9]{24})\/avatar$/i);
    if(avatarMatch&&method==='GET'){
      const space=getSpace(avatarMatch[1].toUpperCase());if(!space||!space.avatar_data||(space.visibility==='private'&&(!user||!getMember(space.id,user.id))))return sendJson(res,404,{error:'Аватар не найден.'});
      res.writeHead(200,{'Content-Type':space.avatar_mime||'application/octet-stream','Content-Length':space.avatar_data.length,'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store'});res.end(space.avatar_data);return true;
    }

    const redeem=path.match(/^\/api\/communities\/invites\/([a-f0-9]{48})\/redeem$/i);
    if(redeem&&method==='POST'){
      if(!auth(user,res))return true;
      db.exec('BEGIN IMMEDIATE');
      try{
        const invite=db.prepare('SELECT id,community_id,expires_at,max_uses,uses_count FROM community_invites WHERE token_hash=? AND revoked_at IS NULL').get(hashToken(redeem[1].toLowerCase()));
        if(!invite||(invite.expires_at&&invite.expires_at<=now())||(invite.max_uses&&invite.uses_count>=invite.max_uses)){db.exec('ROLLBACK');return sendJson(res,404,{error:'Приглашение недействительно или истекло.'});}
        const space=getSpace(invite.community_id);if(!space){db.exec('ROLLBACK');return sendJson(res,404,{error:'Сообщество не найдено.'});}
        const result=join(space,user,true);if(result.error){db.exec('ROLLBACK');return sendJson(res,result.status,{error:result.error});}
        if(result.joined&&!result.alreadyMember){const claimed=db.prepare('UPDATE community_invites SET uses_count=uses_count+1 WHERE id=? AND revoked_at IS NULL AND (max_uses=0 OR uses_count<max_uses) AND (expires_at IS NULL OR expires_at>?)').run(invite.id,now());if(claimed.changes!==1){db.exec('ROLLBACK');return sendJson(res,409,{error:'Лимит приглашения уже исчерпан.'});}}
        db.exec('COMMIT');return sendJson(res,200,{...result,community:serialize(space,user,true)});
      }catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}
    }
    const attachment=path.match(/^\/api\/community-attachments\/(ATT-[A-F0-9]{24})$/i);
    if(attachment&&method==='GET'){
      if(!auth(user,res))return true;const file=db.prepare('SELECT * FROM community_attachments WHERE id=?').get(attachment[1].toUpperCase());
      if(!file||!getMember(file.community_id,user.id)||banned(file.community_id,user.id))return sendJson(res,404,{error:'Вложение не найдено.'});
      const mime=String(file.mime_type||'');
      const disposition=(mime.startsWith('image/')||mime.startsWith('video/')||mime.startsWith('audio/'))?'inline':'attachment';
      res.writeHead(200,{'Content-Type':file.mime_type,'Content-Length':file.data.length,'Content-Disposition':`${disposition}; filename*=UTF-8''${encodeURIComponent(file.file_name)}`,'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store'});
      res.end(file.data);return true;
    }

    const slugMatch=path.match(/^\/api\/communities\/by-slug\/([a-z0-9-]{3,40})$/i);
    if(slugMatch&&method==='GET'){
      if(!auth(user,res))return true;const space=db.prepare("SELECT * FROM communities WHERE slug=? AND visibility='public'").get(slugMatch[1].toLowerCase());
      if(!space||banned(space.id,user.id))return sendJson(res,404,{error:'Сообщество не найдено.'});
      return sendJson(res,200,{community:serialize(space,user,true)});
    }
    const detail=path.match(/^\/api\/communities\/(COM-[A-F0-9]{24})$/i);
    if(detail&&method==='GET'){
      if(!auth(user,res))return true;const space=getSpace(detail[1].toUpperCase());if(!space||(space.visibility==='private'&&!getMember(space.id,user.id))||banned(space.id,user.id))return sendJson(res,404,{error:'Сообщество не найдено.'});
      return sendJson(res,200,{community:serialize(space,user,true)});
    }
    const joinMatch=path.match(/^\/api\/communities\/(COM-[A-F0-9]{24})\/(join|leave)$/i);
    if(joinMatch&&method==='POST'){
      if(!auth(user,res))return true;const space=getSpace(joinMatch[1].toUpperCase());if(!space)return sendJson(res,404,{error:'Сообщество не найдено.'});
      if(joinMatch[2]==='join'){const result=join(space,user,false);if(result.error)return sendJson(res,result.status,{error:result.error});return sendJson(res,200,{...result,community:serialize(space,user,true)});}
      const m=getMember(space.id,user.id);if(!m)return sendJson(res,200,{ok:true});if(m.role==='owner')return sendJson(res,403,{error:'Передайте владение другому участнику перед выходом.'});
      db.prepare('DELETE FROM community_members WHERE community_id=? AND user_id=?').run(space.id,user.id);if(space.kind==='channel'&&space.discussion_group_id)db.prepare('DELETE FROM community_members WHERE community_id=? AND user_id=?').run(space.discussion_group_id,user.id);audit(space.id,user.id,'member_left');return sendJson(res,200,{ok:true});
    }
    const settings=path.match(/^\/api\/communities\/(COM-[A-F0-9]{24})$/i);
    if(settings&&method==='PATCH'){
      if(!auth(user,res))return true;const access=requireSpace(settings[1].toUpperCase(),user,res);if(!access)return true;if(!permission(access.space,user,'manageInfo'))return sendJson(res,403,{error:'Недостаточно прав для изменения сообщества.'});
      const body=await readBody(req,2*1024*1024),updates=[],values=[];const add=(col,val)=>{updates.push(col+'=?');values.push(val);};
      if(Object.hasOwn(body,'title')){const v=clean(body.title,60);if(v.length<3)return sendJson(res,400,{error:'Название должно содержать от 3 до 60 символов.'});add('title',v);}
      if(Object.hasOwn(body,'description'))add('description',clean(body.description,1000));
      if(Object.hasOwn(body,'visibility')){if(!['public','private'].includes(body.visibility))return sendJson(res,400,{error:'Некорректный тип доступа.'});add('visibility',body.visibility);}
      if(Object.hasOwn(body,'slug')){const v=clean(body.slug,40).toLowerCase();if(v&&!/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$/.test(v))return sendJson(res,400,{error:'Некорректная публичная ссылка.'});if(v&&db.prepare('SELECT id FROM communities WHERE slug=? AND id<>?').get(v,access.space.id))return sendJson(res,409,{error:'Ссылка уже занята.'});add('slug',v||null);}
      if(Object.hasOwn(body,'joinPolicy')){if(!['open','request'].includes(body.joinPolicy))return sendJson(res,400,{error:'Некорректная политика вступления.'});add('join_policy',body.joinPolicy);}
      if(Object.hasOwn(body,'allowHistory'))add('allow_history',body.allowHistory===false?0:1);
      if(Object.hasOwn(body,'slowModeSeconds')){const value=Number(body.slowModeSeconds);if(!Number.isSafeInteger(value)||value<0||value>3600)return sendJson(res,400,{error:'Медленный режим должен быть от 0 до 3600 секунд.'});add('slow_mode_seconds',value);}
      if(Object.hasOwn(body,'membersCanSend'))add('members_can_send',body.membersCanSend===false?0:1);
      for(const [key,col] of [['memberVisibility','member_visibility'],['adminVisibility','admin_visibility']])if(Object.hasOwn(body,key)){if(!['hidden','members','everyone'].includes(body[key]))return sendJson(res,400,{error:'Некорректная видимость участников/команды.'});add(col,body[key]);}
      if(Object.hasOwn(body,'avatar')){let a=null;if(body.avatar){a=validateAttachment({name:body.avatar.name||'avatar',type:body.avatar.type,data:body.avatar.data});if(!a.mime.startsWith('image/')||a.buffer.length>1024*1024)return sendJson(res,413,{error:'Аватар должен быть изображением до 1 МБ.'});await scan(a.buffer);}add('avatar_mime',a?.mime||null);add('avatar_data',a?.buffer||null);}
      if(!updates.length)return sendJson(res,400,{error:'Нет изменений для сохранения.'});add('updated_at',now());values.push(access.space.id);db.prepare('UPDATE communities SET '+updates.join(',')+' WHERE id=?').run(...values);audit(access.space.id,user.id,'settings_updated',null,{fields:updates.map(x=>x.split('=')[0])});return sendJson(res,200,{community:serialize(getSpace(access.space.id),user,true)});
    }

    const invite=path.match(/^\/api\/communities\/(COM-[A-F0-9]{24})\/invites$/i);
    if(invite&&method==='POST'){
      if(!auth(user,res))return true;const access=requireSpace(invite[1].toUpperCase(),user,res);if(!access)return true;if(!permission(access.space,user,'manageInvites'))return sendJson(res,403,{error:'Недостаточно прав для приглашений.'});
      const body=await readBody(req,3000),maxUses=Number(body.maxUses||0),hours=Number(body.expiresInHours||168);if(!Number.isSafeInteger(maxUses)||maxUses<0||maxUses>10000||!Number.isFinite(hours)||hours<1||hours>8760)return sendJson(res,400,{error:'Некорректный срок или лимит приглашения.'});
      const token=crypto.randomBytes(24).toString('hex'),expiresAt=now()+hours*3600000;db.prepare('INSERT INTO community_invites(community_id,token_hash,created_by,expires_at,max_uses,created_at) VALUES(?,?,?,?,?,?)').run(access.space.id,hashToken(token),user.id,expiresAt,maxUses,now());audit(access.space.id,user.id,'invite_created');return sendJson(res,201,{token,expiresAt,maxUses,usesCount:0});
    }
    if(invite&&method==='GET'){
      if(!auth(user,res))return true;const access=requireSpace(invite[1].toUpperCase(),user,res);if(!access)return true;if(!permission(access.space,user,'manageInvites'))return sendJson(res,403,{error:'Недостаточно прав.'});
      return sendJson(res,200,{invites:db.prepare('SELECT id,expires_at AS expiresAt,max_uses AS maxUses,uses_count AS usesCount,revoked_at AS revokedAt,created_at AS createdAt FROM community_invites WHERE community_id=? ORDER BY id DESC LIMIT 50').all(access.space.id)});
    }
    const inviteRevoke=path.match(/^\/api\/communities\/(COM-[A-F0-9]{24})\/invites\/(\d+)$/i);
    if(inviteRevoke&&method==='DELETE'){
      if(!auth(user,res))return true;const access=requireSpace(inviteRevoke[1].toUpperCase(),user,res);if(!access)return true;
      if(!permission(access.space,user,'manageInvites'))return sendJson(res,403,{error:'Недостаточно прав для управления приглашениями.'});
      const result=db.prepare('UPDATE community_invites SET revoked_at=? WHERE id=? AND community_id=? AND revoked_at IS NULL').run(now(),Number(inviteRevoke[2]),access.space.id);
      if(result.changes!==1)return sendJson(res,404,{error:'Активное приглашение не найдено.'});
      audit(access.space.id,user.id,'invite_revoked',null,{inviteId:Number(inviteRevoke[2])});return sendJson(res,200,{ok:true});
    }
    const memberList=path.match(/^\/api\/communities\/(COM-[A-F0-9]{24})\/members$/i);
    if(memberList&&method==='GET'){
      if(!auth(user,res))return true;const access=requireSpace(memberList[1].toUpperCase(),user,res);if(!access)return true;
      const visible=access.space.member_visibility==='everyone'||Boolean(access.member),teamVisible=access.space.admin_visibility==='everyone'||(access.space.admin_visibility==='members'&&Boolean(access.member));if(!visible&&!teamVisible)return sendJson(res,403,{error:'Список участников скрыт настройками.'});
      const roles=visible?['owner','admin','member']:['owner','admin'];
      const list=db.prepare(`SELECT user_id AS userId,role,joined_at AS joinedAt,permissions FROM community_members WHERE community_id=? AND role IN (${roles.map(()=>'?').join(',')}) ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,joined_at`)
        .all(access.space.id,...roles)
        .map(m=>({...profile(m.userId),role:m.role,joinedAt:Number(m.joinedAt),permissions:m.role==='admin'&&Boolean(access.member)?parsePerms(m.permissions):undefined}));
      return sendJson(res,200,{members:list,visible,canManage:permission(access.space,user,'manageMembers')});
    }
    const memberAction=path.match(/^\/api\/communities\/(COM-[A-F0-9]{24})\/members\/(\d+)$/i);
    if(memberAction&&method==='PATCH'){
      if(!auth(user,res))return true;const access=requireSpace(memberAction[1].toUpperCase(),user,res);if(!access)return true;if(!permission(access.space,user,'manageMembers'))return sendJson(res,403,{error:'Недостаточно прав.'});
      const targetId=Number(memberAction[2]),target=getMember(access.space.id,targetId);if(!target||target.role==='owner')return sendJson(res,404,{error:'Участник не найден.'});if(target.role==='admin'&&!permission(access.space,user,'manageAdmins'))return sendJson(res,403,{error:'Нет права управлять администраторами.'});
      const body=await readBody(req,8000),role=body.role==='admin'?'admin':'member';if(role==='admin'&&!permission(access.space,user,'manageAdmins'))return sendJson(res,403,{error:'Нет права назначать администраторов.'});
      const perms={};for(const key of PERMISSION_KEYS)perms[key]=role==='admin'&&body.permissions?.[key]===true;const mute=Number(body.muteMinutes||0);if(!Number.isSafeInteger(mute)||mute<0||mute>525600)return sendJson(res,400,{error:'Некорректный срок ограничения.'});
      db.prepare('UPDATE community_members SET role=?,permissions=?,muted_until=? WHERE community_id=? AND user_id=?').run(role,JSON.stringify(perms),mute?now()+mute*60000:null,access.space.id,targetId);audit(access.space.id,user.id,'member_permissions_updated',targetId,{role,perms,mute});return sendJson(res,200,{ok:true});
    }
    if(memberAction&&method==='DELETE'){
      if(!auth(user,res))return true;const access=requireSpace(memberAction[1].toUpperCase(),user,res);if(!access)return true;if(!permission(access.space,user,'manageMembers'))return sendJson(res,403,{error:'Недостаточно прав.'});
      const targetId=Number(memberAction[2]),target=getMember(access.space.id,targetId);if(!target||target.role==='owner')return sendJson(res,404,{error:'Участник не найден.'});if(target.role==='admin'&&!permission(access.space,user,'manageAdmins'))return sendJson(res,403,{error:'Нет права управлять администраторами.'});const body=await readBody(req,3000);
      db.prepare('DELETE FROM community_members WHERE community_id=? AND user_id=?').run(access.space.id,targetId);if(access.space.kind==='channel'&&access.space.discussion_group_id)db.prepare('DELETE FROM community_members WHERE community_id=? AND user_id=?').run(access.space.discussion_group_id,targetId);if(body.ban===true){db.prepare('INSERT OR REPLACE INTO community_bans(community_id,user_id,banned_by,reason,created_at) VALUES(?,?,?,?,?)').run(access.space.id,targetId,user.id,clean(body.reason,240),now());if(access.space.kind==='channel'&&access.space.discussion_group_id)db.prepare('INSERT OR REPLACE INTO community_bans(community_id,user_id,banned_by,reason,created_at) VALUES(?,?,?,?,?)').run(access.space.discussion_group_id,targetId,user.id,clean(body.reason,240),now());}audit(access.space.id,user.id,body.ban===true?'member_banned':'member_removed',targetId);return sendJson(res,200,{ok:true});
    }
    const requests=path.match(/^\/api\/communities\/(COM-[A-F0-9]{24})\/join-requests(?:\/(\d+)\/(approve|reject))?$/i);
    if(requests){
      if(!auth(user,res))return true;const access=requireSpace(requests[1].toUpperCase(),user,res);if(!access)return true;if(!permission(access.space,user,'manageMembers'))return sendJson(res,403,{error:'Недостаточно прав.'});
      if(method==='GET'&&!requests[2]){const rows=db.prepare("SELECT r.id,r.user_id AS userId,r.created_at AS createdAt FROM community_join_requests r WHERE r.community_id=? AND r.status='pending' ORDER BY r.created_at").all(access.space.id);return sendJson(res,200,{requests:rows.map(r=>({...r,...profile(r.userId)}))});}
      if(method==='POST'&&requests[2]){const request=db.prepare("SELECT * FROM community_join_requests WHERE id=? AND community_id=? AND status='pending'").get(Number(requests[2]),access.space.id);if(!request)return sendJson(res,404,{error:'Заявка не найдена.'});if(requests[3]==='approve'){addMember(access.space,request.user_id);joinLinkedDiscussion(access.space,request.user_id);}db.prepare('UPDATE community_join_requests SET status=?,updated_at=? WHERE id=?').run(requests[3]==='approve'?'approved':'rejected',now(),request.id);audit(access.space.id,user.id,'join_request_'+requests[3],request.user_id);return sendJson(res,200,{ok:true});}
    }

    const topics=path.match(/^\/api\/communities\/(COM-[A-F0-9]{24})\/topics(?:\/(\d+))?$/i);
    if(topics){
      if(!auth(user,res))return true;const access=requireSpace(topics[1].toUpperCase(),user,res);if(!access)return true;if(access.space.kind!=='group')return sendJson(res,409,{error:'Темы доступны только в группах.'});
      if(method==='GET'){if(!access.member)return sendJson(res,403,{error:'Вступите в группу.'});return sendJson(res,200,{topics:db.prepare('SELECT id,title FROM community_topics WHERE community_id=? ORDER BY id').all(access.space.id)});}
      if(method==='POST'&&!topics[2]){if(!permission(access.space,user,'manageTopics'))return sendJson(res,403,{error:'Недостаточно прав.'});const body=await readBody(req,4000),title=clean(body.title,60);if(title.length<2)return sendJson(res,400,{error:'Название темы слишком короткое.'});try{db.prepare('INSERT INTO community_topics(community_id,title,created_by,created_at) VALUES(?,?,?,?)').run(access.space.id,title,user.id,now());}catch(error){if(String(error.message||'').includes('UNIQUE'))return sendJson(res,409,{error:'Такая тема уже существует.'});throw error;}return sendJson(res,201,{topics:db.prepare('SELECT id,title FROM community_topics WHERE community_id=? ORDER BY id').all(access.space.id)});}
      if(method==='DELETE'&&topics[2]){if(!permission(access.space,user,'manageTopics'))return sendJson(res,403,{error:'Недостаточно прав.'});if(Number(db.prepare('SELECT COUNT(*) AS n FROM community_topics WHERE community_id=?').get(access.space.id).n)<=1)return sendJson(res,409,{error:'В группе должна остаться хотя бы одна тема.'});db.prepare('DELETE FROM community_topics WHERE id=? AND community_id=?').run(Number(topics[2]),access.space.id);return sendJson(res,200,{ok:true});}
    }

    const messages=path.match(/^\/api\/communities\/(COM-[A-F0-9]{24})\/messages(?:\/(\d+)(?:\/(pin|reactions|report))?)?$/i);
    if(messages){
      if(!auth(user,res))return true;const access=requireSpace(messages[1].toUpperCase(),user,res);if(!access)return true;
      if(method==='GET'&&!messages[2]){
        if(!access.member&&!(access.space.visibility==='public'&&access.space.allow_history))return sendJson(res,403,{error:'Вступите в сообщество, чтобы читать сообщения.'});
        const topicId=Number(url.searchParams.get('topicId')||0)||null,query=clean(url.searchParams.get('q')||'',80).toLowerCase();let rows=getMessages(access.space,user,topicId,query);if(access.space.kind==='channel'){for(const message of rows){if(!message.isScheduled)db.prepare('INSERT OR IGNORE INTO community_message_views(message_id,user_id,viewed_at) VALUES(?,?,?)').run(message.id,user.id,now());}rows=getMessages(access.space,user,topicId,query);}if(!query&&rows.length)db.prepare('INSERT INTO community_reads(community_id,user_id,last_read_message_id,updated_at) VALUES(?,?,?,?) ON CONFLICT(community_id,user_id) DO UPDATE SET last_read_message_id=excluded.last_read_message_id,updated_at=excluded.updated_at').run(access.space.id,user.id,rows[rows.length-1].id,now());
        return sendJson(res,200,{messages:rows,query,topics:access.member&&access.space.kind==='group'?db.prepare('SELECT id,title FROM community_topics WHERE community_id=? ORDER BY id').all(access.space.id):[]});
      }
      if(method==='POST'&&!messages[2]){
        if(!access.member)return sendJson(res,403,{error:'Сначала вступите в сообщество.'});if(!canPost(access.space,user,access.member))return sendJson(res,403,{error:'У вас нет права отправлять сообщения в этом пространстве.'});
        const slowMode=Number(access.space.slow_mode_seconds||0),lastMessage=db.prepare('SELECT created_at FROM community_messages WHERE community_id=? AND author_user_id=? ORDER BY id DESC LIMIT 1').get(access.space.id,user.id);
        if(slowMode&&!permission(access.space,user,'moderate')&&lastMessage&&now()-Number(lastMessage.created_at)<slowMode*1000)return sendJson(res,429,{error:'Медленный режим: подождите '+Math.ceil((slowMode*1000-(now()-Number(lastMessage.created_at)))/1000)+' сек.'});
        checkRateLimit(req,'community-message-'+access.space.id,60,60000);const body=await readBody(req,14*1024*1024),text=clean(body.text,10000),raw=Array.isArray(body.attachments)?body.attachments:[];if(!text&&!raw.length)return sendJson(res,400,{error:'Напишите сообщение или прикрепите файл.'});if(raw.length>8)return sendJson(res,400,{error:'Не более 8 вложений за сообщение.'});
        const files=raw.map((f,i)=>validateAttachment(f,i));for(const f of files)await scan(f.buffer);const bytes=Buffer.byteLength(text,'utf8')+files.reduce((s,f)=>s+f.buffer.length,0);if(bytes>9*1024*1024)return sendJson(res,413,{error:'Сообщение не должно превышать 9 МБ.'});
        const topicId=Number(body.topicId||0)||null,replyId=Number(body.replyToId||0)||null;const scheduleAt=body.scheduleAt==null||body.scheduleAt===''?null:Number(body.scheduleAt);if(scheduleAt!==null){if(access.space.kind!=='channel')return sendJson(res,400,{error:'Отложенная публикация доступна только в каналах.'});if(!Number.isSafeInteger(scheduleAt)||scheduleAt<now()+60000||scheduleAt>now()+30*24*60*60*1000)return sendJson(res,400,{error:'Укажите время публикации от 1 минуты до 30 дней вперёд.'});}if(topicId&&!db.prepare('SELECT id FROM community_topics WHERE id=? AND community_id=?').get(topicId,access.space.id))return sendJson(res,400,{error:'Тема не найдена.'});if(replyId&&!db.prepare('SELECT id FROM community_messages WHERE id=? AND community_id=?').get(replyId,access.space.id))return sendJson(res,400,{error:'Сообщение для ответа не найдено.'});
        const t=now();db.exec('BEGIN IMMEDIATE');try{const current=getMember(access.space.id,user.id);if(!canPost(access.space,user,current)){db.exec('ROLLBACK');return sendJson(res,403,{error:'Ваши права изменились. Обновите страницу.'});}const stored=db.prepare('SELECT storage_bytes FROM communities WHERE id=?').get(access.space.id);if(!stored||Number(stored.storage_bytes)+bytes>100*1024*1024){db.exec('ROLLBACK');return sendJson(res,413,{error:'Лимит хранения сообщества — 100 МБ.'});}const result=db.prepare('INSERT INTO community_messages(community_id,author_user_id,topic_id,reply_to_id,body,publish_at,created_at) VALUES(?,?,?,?,?,?,?)').run(access.space.id,user.id,topicId,replyId,text,scheduleAt,t),messageId=Number(result.lastInsertRowid),add=db.prepare('INSERT INTO community_attachments(id,community_id,message_id,file_name,mime_type,data,size_bytes,created_at) VALUES(?,?,?,?,?,?,?,?)');for(const f of files)add.run('ATT-'+crypto.randomBytes(12).toString('hex').toUpperCase(),access.space.id,messageId,f.name,f.mime,f.buffer,f.buffer.length,t);if(access.space.kind==='channel'&&access.space.discussion_group_id&&!scheduleAt){const topicTitle='Публикация #'+messageId;db.prepare('INSERT INTO community_topics(community_id,title,created_by,created_at,source_channel_message_id) VALUES(?,?,?,?,?)').run(access.space.discussion_group_id,topicTitle,user.id,t,messageId);}db.prepare('UPDATE communities SET storage_bytes=storage_bytes+?,updated_at=? WHERE id=?').run(bytes,t,access.space.id);db.exec('COMMIT');return sendJson(res,201,{ok:true,messageId});}catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}
      }
      if(messages[2]&&method==='PATCH'&&!messages[3]){const msg=db.prepare('SELECT * FROM community_messages WHERE id=? AND community_id=?').get(Number(messages[2]),access.space.id);if(!msg)return sendJson(res,404,{error:'Сообщение не найдено.'});if(Number(msg.author_user_id)!==Number(user.id)&&!permission(access.space,user,'deleteMessages'))return sendJson(res,403,{error:'Недостаточно прав.'});const body=await readBody(req,12000),text=clean(body.text,10000);if(!text)return sendJson(res,400,{error:'Сообщение не может быть пустым.'});db.prepare('UPDATE community_messages SET body=?,edited_at=? WHERE id=?').run(text,now(),msg.id);return sendJson(res,200,{ok:true});}
      if(messages[2]&&method==='DELETE'&&!messages[3]){const msg=db.prepare('SELECT * FROM community_messages WHERE id=? AND community_id=?').get(Number(messages[2]),access.space.id);if(!msg)return sendJson(res,404,{error:'Сообщение не найдено.'});if(Number(msg.author_user_id)!==Number(user.id)&&!permission(access.space,user,'deleteMessages'))return sendJson(res,403,{error:'Недостаточно прав.'});const bytes=Number(db.prepare('SELECT COALESCE(SUM(size_bytes),0) AS n FROM community_attachments WHERE message_id=?').get(msg.id).n||0)+Buffer.byteLength(msg.body||'','utf8');db.prepare('DELETE FROM community_messages WHERE id=?').run(msg.id);db.prepare('UPDATE communities SET storage_bytes=MAX(0,storage_bytes-?),updated_at=? WHERE id=?').run(bytes,now(),access.space.id);return sendJson(res,200,{ok:true});}
      if(messages[2]&&messages[3]==='pin'&&method==='POST'){if(!permission(access.space,user,'pinMessages'))return sendJson(res,403,{error:'Недостаточно прав для закрепления.'});const msg=db.prepare('SELECT pinned_at FROM community_messages WHERE id=? AND community_id=?').get(Number(messages[2]),access.space.id);if(!msg)return sendJson(res,404,{error:'Сообщение не найдено.'});const pinned=msg.pinned_at?null:now();db.prepare('UPDATE community_messages SET pinned_at=? WHERE id=?').run(pinned,Number(messages[2]));audit(access.space.id,user.id,pinned?'message_pinned':'message_unpinned',null,{messageId:Number(messages[2])});return sendJson(res,200,{ok:true,pinned:Boolean(pinned)});}
      if(messages[2]&&messages[3]==='reactions'&&method==='POST'){if(!access.member)return sendJson(res,403,{error:'Вступите в сообщество.'});const body=await readBody(req,2000),emoji=String(body.reaction||'');if(!REACTIONS.has(emoji))return sendJson(res,400,{error:'Реакция не поддерживается.'});const msgId=Number(messages[2]);if(!db.prepare('SELECT id FROM community_messages WHERE id=? AND community_id=?').get(msgId,access.space.id))return sendJson(res,404,{error:'Сообщение не найдено.'});const exists=db.prepare('SELECT 1 FROM community_reactions WHERE message_id=? AND user_id=? AND reaction=?').get(msgId,user.id,emoji);if(exists)db.prepare('DELETE FROM community_reactions WHERE message_id=? AND user_id=? AND reaction=?').run(msgId,user.id,emoji);else db.prepare('INSERT INTO community_reactions(message_id,user_id,reaction,created_at) VALUES(?,?,?,?)').run(msgId,user.id,emoji,now());return sendJson(res,200,{ok:true,selected:!exists});}
      if(messages[2]&&messages[3]==='report'&&method==='POST'){
        const messageId=Number(messages[2]);if(!db.prepare('SELECT id FROM community_messages WHERE id=? AND community_id=?').get(messageId,access.space.id))return sendJson(res,404,{error:'Сообщение не найдено.'});
        const body=await readBody(req,4000),reason=String(body.reason||'other');if(!['spam','scam','abuse','other'].includes(reason))return sendJson(res,400,{error:'Выберите причину жалобы.'});
        try{db.prepare("INSERT INTO community_reports(community_id,message_id,reporter_user_id,reason,details,status,created_at,updated_at) VALUES(?,?,?,?,?,'open',?,?)").run(access.space.id,messageId,user.id,reason,clean(body.details,300),now(),now());}
        catch(error){if(String(error.message||'').includes('UNIQUE'))return sendJson(res,409,{error:'Вы уже отправили жалобу на это сообщение.'});throw error;}
        return sendJson(res,201,{ok:true});
      }
    }

    const polls=path.match(/^\/api\/communities\/(COM-[A-F0-9]{24})\/polls(?:\/(\d+)\/vote)?$/i);
    if(polls){
      if(!auth(user,res))return true;const access=requireSpace(polls[1].toUpperCase(),user,res);if(!access)return true;if(!access.member)return sendJson(res,403,{error:'Вступите в сообщество.'});
      if(method==='POST'&&!polls[2]){if(!canPost(access.space,user,access.member))return sendJson(res,403,{error:'Нет права создавать опросы.'});const body=await readBody(req,10000),question=clean(body.question,240),opts=Array.isArray(body.options)?body.options.map(v=>clean(v,80)).filter(Boolean):[];if(question.length<4||opts.length<2||opts.length>10||new Set(opts.map(v=>v.toLowerCase())).size!==opts.length)return sendJson(res,400,{error:'Укажите вопрос и от 2 до 10 разных вариантов.'});const t=now(),msg=db.prepare('INSERT INTO community_messages(community_id,author_user_id,body,created_at) VALUES(?,?,?,?)').run(access.space.id,user.id,question,t),poll=db.prepare('INSERT INTO community_polls(message_id,community_id,question,options_json,multiple_answers,anonymous,closes_at,created_at) VALUES(?,?,?,?,?,?,?,?)').run(Number(msg.lastInsertRowid),access.space.id,question,JSON.stringify(opts),body.multipleAnswers===true?1:0,body.anonymous===true?1:0,Number(body.closesInHours)>0&&Number(body.closesInHours)<=8760?t+Number(body.closesInHours)*3600000:null,t);return sendJson(res,201,{ok:true,messageId:Number(msg.lastInsertRowid),pollId:Number(poll.lastInsertRowid)});}
      if(method==='POST'&&polls[2]){const poll=db.prepare('SELECT * FROM community_polls WHERE id=? AND community_id=?').get(Number(polls[2]),access.space.id);if(!poll)return sendJson(res,404,{error:'Опрос не найден.'});if(poll.closes_at&&poll.closes_at<=now())return sendJson(res,409,{error:'Опрос завершён.'});const body=await readBody(req,2000),option=Number(body.optionIndex),opts=JSON.parse(poll.options_json);if(!Number.isSafeInteger(option)||option<0||option>=opts.length)return sendJson(res,400,{error:'Выберите вариант.'});db.exec('BEGIN IMMEDIATE');try{if(!poll.multiple_answers)db.prepare('DELETE FROM community_poll_votes WHERE poll_id=? AND user_id=?').run(poll.id,user.id);const exists=db.prepare('SELECT 1 FROM community_poll_votes WHERE poll_id=? AND user_id=? AND option_index=?').get(poll.id,user.id,option);if(exists)db.prepare('DELETE FROM community_poll_votes WHERE poll_id=? AND user_id=? AND option_index=?').run(poll.id,user.id,option);else db.prepare('INSERT INTO community_poll_votes(poll_id,user_id,option_index,created_at) VALUES(?,?,?,?)').run(poll.id,user.id,option,now());db.exec('COMMIT');}catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}return sendJson(res,200,{ok:true});}
    }

    const reportsMatch=path.match(/^\/api\/communities\/(COM-[A-F0-9]{24})\/reports(?:\/(\d+))?$/i);
    if(reportsMatch){
      if(!auth(user,res))return true;const access=requireSpace(reportsMatch[1].toUpperCase(),user,res);if(!access)return true;
      if(!permission(access.space,user,'moderate')&&!permission(access.space,user,'manageMembers'))return sendJson(res,403,{error:'Недостаточно прав для просмотра жалоб.'});
      if(method==='GET'&&!reportsMatch[2]){
        const rows=db.prepare("SELECT r.id,r.message_id AS messageId,r.reporter_user_id AS reporterUserId,r.reason,r.details,r.status,r.created_at AS createdAt,m.body AS messageText,m.author_user_id AS messageAuthorId FROM community_reports r JOIN community_messages m ON m.id=r.message_id WHERE r.community_id=? ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END,r.created_at DESC LIMIT 100").all(access.space.id);
        return sendJson(res,200,{reports:rows.map(row=>({...row,reporter:profile(row.reporterUserId),messageAuthor:profile(row.messageAuthorId)}))});
      }
      if(method==='PATCH'&&reportsMatch[2]){
        const body=await readBody(req,2000),status=String(body.status||'');if(!['resolved','dismissed'].includes(status))return sendJson(res,400,{error:'Некорректный статус жалобы.'});
        const result=db.prepare('UPDATE community_reports SET status=?,handled_by=?,updated_at=? WHERE id=? AND community_id=?').run(status,user.id,now(),Number(reportsMatch[2]),access.space.id);
        if(result.changes!==1)return sendJson(res,404,{error:'Жалоба не найдена.'});audit(access.space.id,user.id,'report_'+status,null,{reportId:Number(reportsMatch[2])});return sendJson(res,200,{ok:true});
      }
    }

    const auditMatch=path.match(/^\/api\/communities\/(COM-[A-F0-9]{24})\/audit$/i);
    if(auditMatch&&method==='GET'){if(!auth(user,res))return true;const access=requireSpace(auditMatch[1].toUpperCase(),user,res);if(!access)return true;if(!permission(access.space,user,'manageMembers'))return sendJson(res,403,{error:'Недостаточно прав.'});const rows=db.prepare('SELECT id,actor_user_id AS actorUserId,action,target_user_id AS targetUserId,details_json AS detailsJson,created_at AS createdAt FROM community_audit WHERE community_id=? ORDER BY id DESC LIMIT 100').all(access.space.id).map(r=>({...r,details:JSON.parse(r.detailsJson||'{}')}));return sendJson(res,200,{events:rows});}
    const deleteSpace=path.match(/^\/api\/communities\/(COM-[A-F0-9]{24})$/i);
    if(deleteSpace&&method==='DELETE'){
      if(!auth(user,res))return true;const access=requireSpace(deleteSpace[1].toUpperCase(),user,res);if(!access)return true;
      if(Number(access.space.owner_user_id)!==Number(user.id))return sendJson(res,403,{error:'Удалить сообщество может только владелец.'});
      const linkedId=access.space.discussion_group_id;
      db.exec('BEGIN IMMEDIATE');
      try{
        audit(access.space.id,user.id,'community_deleted',null,{title:access.space.title});
        if(linkedId)db.prepare('DELETE FROM communities WHERE id=? AND linked_channel_id=?').run(linkedId,access.space.id);
        db.prepare('DELETE FROM communities WHERE id=?').run(access.space.id);
        db.exec('COMMIT');
      }catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}
      return sendJson(res,200,{ok:true,deleted:true});
    }
    const transfer=path.match(/^\/api\/communities\/(COM-[A-F0-9]{24})\/transfer-owner$/i);
    if(transfer&&method==='POST'){
      if(!auth(user,res))return true;const access=requireSpace(transfer[1].toUpperCase(),user,res);if(!access)return true;
      if(Number(access.space.owner_user_id)!==Number(user.id))return sendJson(res,403,{error:'Передать владение может только владелец.'});
      const body=await readBody(req,3000),target=Number(body.userId);
      if(!Number.isSafeInteger(target)||target<1||target===Number(user.id)||!getMember(access.space.id,target))return sendJson(res,404,{error:'Новый владелец должен быть другим участником сообщества.'});
      db.exec('BEGIN IMMEDIATE');
      try{
        const full=JSON.stringify(Object.fromEntries(PERMISSION_KEYS.map(k=>[k,true])));
        db.prepare("UPDATE community_members SET role='admin',permissions=? WHERE community_id=? AND user_id=?").run(full,access.space.id,user.id);
        db.prepare("UPDATE community_members SET role='owner',permissions='{}' WHERE community_id=? AND user_id=?").run(access.space.id,target);
        db.prepare('UPDATE communities SET owner_user_id=?,updated_at=? WHERE id=?').run(target,now(),access.space.id);
        if(access.space.discussion_group_id){
          const linked=getSpace(access.space.discussion_group_id);
          if(linked){
            addMember(linked,target);
            db.prepare("UPDATE community_members SET role='admin',permissions=? WHERE community_id=? AND user_id=?").run(full,linked.id,user.id);
            db.prepare("UPDATE community_members SET role='owner',permissions='{}' WHERE community_id=? AND user_id=?").run(linked.id,target);
            db.prepare('UPDATE communities SET owner_user_id=?,updated_at=? WHERE id=?').run(target,now(),linked.id);
          }
        }
        audit(access.space.id,user.id,'ownership_transferred',target);db.exec('COMMIT');
      }catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}
      return sendJson(res,200,{ok:true});
    }
    return false;
  }
  return {handle};
}
module.exports=createCommunitiesApi;
