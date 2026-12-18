'use strict';
// Run entirely against fixtures. Block all requests, including provider traffic.
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const {loadAppScripts,seedPreviewSession}=require('./test-support/app-scripts');
const F=require('./features');
const mail=require('./api/_lib/mail');
const api=require('./api/email');
const smtp=require('nodemailer');
const sender='sender@example.test',to='admin@example.test';
const gmail=F.mailProfile({provider:'gmail',fromEmail:sender});
const zoho=F.mailProfile({provider:'smtp',fromEmail:sender,smtpHost:'smtp.zoho.com',smtpPort:'587'});
const message={to,subject:'Fixture',html:'<p>Fixture</p>'};
const makePassword=()=>crypto.randomBytes(8).toString('hex');
function stub(t){
 const log={checks:[],sent:[],closed:0};
 t.mock.method(global,'fetch',async()=>{throw Error('Unexpected external request')});
 t.mock.method(smtp,'createTransport',options=>({
  async verify(){log.checks.push(options);if(log.failure)throw log.failure;return true;},
  async sendMail(data){log.sent.push({data,options});return {accepted:data.to,rejected:[],messageId:'mock-id'};},
  close(){log.closed++;}
 }));
 process.env.FRESHY_MAIL_ENCRYPTION_KEY=crypto.randomBytes(32).toString('hex');
 delete process.env.SMTP_HOST;
 delete process.env.SMTP_PASSWORD;
 return log;
}
test('reject incorrect provider keys and arbitrary SMTP destinations before connecting',async t=>{
 const log=stub(t),key=crypto.randomBytes(22).toString('base64url');
 await assert.rejects(mail.verifySettings({},gmail,key),/16/);
 await assert.rejects(mail.verifySettings({},{...gmail,provider:'resend'},key),/re_/);
 await assert.rejects(mail.verifySettings({},{...zoho,smtpHost:'outside.example.test'},key),/SMTP_HOST/);
 await assert.rejects(mail.verifySettings({},{...zoho,smtpPort:'25'},key),/465/);
 await assert.rejects(mail.verifySettings({...gmail,smtpPass:makePassword()},zoho),/กรอกรหัสใหม่/);
 await assert.rejects(mail.verifySettings({},{...zoho,fromEmail:'bad address'},key),/อีเมลผู้ส่ง/);
 await assert.rejects(mail.verifySettings({},{...gmail,provider:'bad'},key),/ผู้ให้บริการ/);
 delete process.env.FRESHY_MAIL_ENCRYPTION_KEY;
 await assert.rejects(mail.verifySettings({},zoho,key),/เซิร์ฟเวอร์/);
 assert.equal(log.checks.length+log.sent.length,0);
});
test('verification only authenticates, binds encrypted password to sender and destination, and keeps old settings usable',async t=>{
 const log=stub(t),password=makePassword();
 const r=await mail.verifySettings({},gmail,password);
 assert(r.verified);assert(!JSON.stringify(r).includes(password));assert.match(r.sealed,/^fwmail:v1:/);
 assert.equal(log.checks[0].host,'smtp.gmail.com');assert.equal(log.checks[0].port,465);
 assert.equal(log.checks[0].secure,true);assert.equal(log.checks[0].forceAuth,true);
 assert.equal(log.sent.length,0);assert.equal(log.closed,1);
 const stored={...gmail,smtpPass:r.sealed};
 assert.deepEqual(await mail.verifySettings(stored,gmail),{verified:true});
 await assert.rejects(mail.send({...stored,fromEmail:'changed@example.test'},message),/รหัสเดิม/);
 await assert.rejects(mail.send({...zoho,smtpPass:r.sealed},message),/รหัสเดิม/);
 await assert.rejects(mail.send({...stored,smtpPass:r.sealed+'XX'},message),/รหัสเดิม/);
 assert.equal(log.sent.length,0);
 await mail.send(stored,message);
 assert.equal(log.sent[0].options.auth.pass,password);
 delete process.env.FRESHY_MAIL_ENCRYPTION_KEY;
 await assert.rejects(mail.send(stored,message),/เซิร์ฟเวอร์/);
 await mail.send({...gmail,smtpPass:password},message);
 assert.equal(log.sent.length,2);
});
test('Zoho and configured SMTP accept provider-issued SMTP keys over TLS, reject reuse with a different server',async t=>{
 const log=stub(t),key=crypto.randomBytes(22).toString('base64url');
 const r=await mail.verifySettings({},zoho,key);
 assert.equal(log.checks[0].requireTLS,true);assert.equal(log.checks[0].auth.user,sender);
 assert.equal(log.checks[0].auth.pass,key);assert.equal(log.checks[0].secure,false);
 assert.equal(log.sent.length,0);
 await mail.send({...zoho,smtpPass:r.sealed},message);
 assert.equal(log.sent[0].options.auth.pass,key);
 await assert.rejects(mail.send({...zoho,smtpPass:r.sealed,smtpHost:'smtppro.zoho.com'},message),/รหัสเดิม/);
 process.env.SMTP_HOST='relay.example.test';
 await mail.verifySettings({},{...zoho,smtpHost:process.env.SMTP_HOST},key);
 assert.equal(log.checks[1].host,process.env.SMTP_HOST);
});
test('Resend verification uses only Resend SMTP, then sending keeps HTTPS and report identity',async t=>{
 const log=stub(t),key='re_'+crypto.randomBytes(20).toString('base64url');
 const profile=F.mailProfile({provider:'resend',fromEmail:sender});
 const r=await mail.verifySettings({},profile,key);
 assert.equal(log.checks[0].host,'smtp.resend.com');assert.equal(log.checks[0].auth.user,'resend');
 assert.equal(log.sent.length,0);assert.equal(global.fetch.mock.callCount(),0);
 global.fetch.mock.mockImplementation(async (url,options)=>{
  assert.equal(url,'https://api.resend.com/emails');assert.equal(options.redirect,'error');
  assert.equal(options.headers.Authorization,'Bearer '+key);assert.equal(options.headers['Idempotency-Key'],'fixture-number');
  assert(!options.body.includes(key));assert.deepEqual(JSON.parse(options.body).to,[to]);
  return Response.json({id:'fixture-id'});
 });
 await mail.send({...profile,apiKey:r.sealed},{...message,idempotencyKey:'fixture-number'});
 assert.equal(global.fetch.mock.callCount(),1);
});
test('only authenticated admins can check the account, including while disabled, without sending or returning provider errors',async t=>{
 const log=stub(t),pw=makePassword();
 const original={enabled:false,...gmail,smtpPass:pw};
 let role='staff';
 global.fetch.mock.mockImplementation(async (url,options)=>{
  assert.match(url,/rpc\/freshy_read$/);
  return Response.json({actor:{role,id:'person-fixture'},data:{settings:{email:original}}});
 });
 async function check(authorization='Bearer fixture'){
  const res={code:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(n){this.code=n;return this;},json(body){this.body=body;return this;}};
  await api({method:'POST',headers:{authorization},body:{type:'verifySettings',profile:gmail,...message}},res);
  assert.equal(res.headers['Cache-Control'],'no-store');
  assert(!JSON.stringify(res.body).includes(pw));
  return res;
 }
 assert.equal((await check('')).code,401);
 assert.equal((await check()).code,403);
 assert.equal(log.checks.length,0);role='admin';
 log.failure=Object.assign(Error('Private error '+pw),{code:'EAUTH'});
 assert.equal((await check()).code,422);
 log.failure=null;
 for(let i=0;i<4;i++)assert.deepEqual((await check()).body,{ok:true,verified:true});
 assert.equal((await check()).code,429);assert.equal(log.checks.length,5);
 assert.equal(log.sent.length,0);assert.equal(log.closed,5);
 assert.equal(original.smtpPass,pw);assert(!original.enabled);
});
test('admin form preserves old settings, isolates providers and persists only an encrypted credential after verification',async t=>{
 const log=stub(t);
 const dom=new JSDOM(fs.readFileSync('index.html','utf8'),{url:'https://fixture.test/',runScripts:'outside-only'});
 const w=dom.window,$=s=>w.document.querySelector(s);
 t.after(()=>w.close());
 w.FRESHY_CONFIG={mode:'demo'};w.FRESHY_PREVIEW=true;w.structuredClone=structuredClone;
 w.setInterval=()=>0;w.scrollTo=()=>{};w.matchMedia=()=>({matches:false,addEventListener(){}});
 seedPreviewSession(w);
 loadAppScripts(w,{loadMain:false});
 let source=fs.readFileSync('app.js','utf8'),end=source.lastIndexOf('})();');
 w.eval(source.slice(0,end)+`
  window.mailFixture=(em,call,write)=>{
   const actor=me(),data=FreshySync.shared(DB);
   data.settings.email={...data.settings.email,...em};
   window.FRESHY_PREVIEW=false;authIdentity={id:'online-admin'};
   DB.settings.db={mode:'supabase',supabaseUrl:'https://fixture.supabase.co',supabaseKey:'fixture'};
   installRemote({actor,data},[]);setWriteState('ready');
   apiRequest=call;
   rpc=async(name,body)=>{const settings=write(name,body);return {actor,data:{...data,settings}}};
   settingTab='email';navigate('settings');
   return ()=>DB.settings.email;
  };
 `+source.slice(end));
 const previous=makePassword(),next=crypto.randomBytes(22).toString('base64url');
 const changes=[];
 const current=w.mailFixture({...gmail,enabled:true,smtpPass:previous,adminEmail:to},async(path,options)=>{
  if(path==='/api/config-status')return {documentStorage:true};
  assert.equal(path,'/api/email');
  const body=JSON.parse(options.body);assert.equal(body.type,'verifySettings');
  return {ok:true,...await mail.verifySettings(current(),body.profile,body.password)};
 },(name,body)=>{
  assert.equal(name,'freshy_apply');assert.equal(body.changes.length,1);
  changes.push(body.changes[0].value);return changes.at(-1);
 });
 const click=async el=>{await $(el).onclick();};
 const fill=(sel,v)=>{$(sel).value=v;$(sel).dispatchEvent(new w.Event('input',{bubbles:true}));};
 const select=v=>{$('#em_prov').value=v;$('#em_prov').dispatchEvent(new w.Event('change'));};
 assert.equal($('#em_key').value,'');assert(!$('.acc-mail').outerHTML.includes(previous));
 fill('#em_key',next);await click('#saveEmail');assert.equal(changes.length,0);assert.equal(log.checks.length,0);
 select('zoho');assert.equal($('#em_key').value,'');await click('#saveEmail');
 assert.equal(changes.length,0);assert.equal(current().smtpPass,previous);
 fill('#em_key',next);log.failure=Object.assign(Error('fixture'),{code:'EAUTH'});
 await click('#saveEmail');assert.equal(changes.length,0);assert.equal(current().smtpPass,previous);
 log.failure=null;
 await click('#verifyEmail');assert.equal(changes.length,0);assert.equal(log.sent.length,0);
 assert.equal($('#em_key').value,'');assert.equal($('#mailCheckStatus').dataset.state,'success');
 fill('#em_to','bad');await click('#saveEmail');assert.equal(changes.length,0);
 fill('#em_to',to);await click('#saveEmail');
 assert.equal(changes.length,1,$('#mailSaveStatus').textContent);
 assert.equal(current().provider,'smtp');assert.equal(current().smtpHost,'smtp.zoho.com');
 assert.equal(current().apiKey,'');assert.match(current().smtpPass,/^fwmail:v1:/);
 assert.equal($('#mailSaveStatus').dataset.state,'success',$('#mailSaveStatus').textContent);
 assert(!JSON.stringify(changes).includes(next));assert(!JSON.stringify(w.localStorage).includes(next));
 assert.equal(log.checks.length,2);assert.equal(log.sent.length,0);
 const packed=current().smtpPass;
 fill('#em_to','another@example.test');await click('#saveEmail');
 assert.equal(changes.length,2);assert.equal(current().smtpPass,packed);
 assert.equal(log.checks.length,2);assert.equal(log.sent.length,0);
});
test('missing service credentials do not mark the database as offline or start scheduled email',async t=>{
 const log=stub(t);
 delete process.env.SUPABASE_SERVICE_ROLE_KEY;delete process.env.CRON_SECRET;
 const status=require('./api/config-status'),daily=require('./api/daily-report');
 const current={enabled:true,reportsEnabled:true,reportTimes:['08:00'],adminEmail:to};
 let role='admin';
 global.fetch.mock.mockImplementation(async url=>{
  assert.match(url,/rpc\/freshy_read$/);
  return Response.json({actor:{role,id:'status-fixture'},data:{settings:{email:current}}});
 });
 async function call(fn){
  const res={code:200,setHeader(){},status(n){this.code=n;return this;},json(body){this.body=body;return this;}};
  await fn({method:fn===status?'GET':'POST',headers:{authorization:'Bearer fixture'},body:{...message,type:'login'}},res);
  return res;
 }
 const state=await call(status);
 assert.equal(state.body.backgroundSchedule,false);assert.equal(state.body.staffMail,false);
 assert.equal(state.body.mailStorage,true);
 t.mock.method(F,'bangkokParts',()=>({time:'08:00',date:'2026-01-10'}));
 assert.equal((await call(daily)).code,409);
 role='staff';assert.equal((await call(status)).code,403);assert.equal((await call(api)).code,409);
 assert.equal(log.checks.length+log.sent.length,0);
});
