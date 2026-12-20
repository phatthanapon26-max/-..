'use strict';
const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const crypto=require('node:crypto');
const DATE='2026-12-20', SECRET='synthetic-cron-credential', AUTH='Bearer '+SECRET;
const sample={settings:{email:{enabled:true,reportsEnabled:true,reportTimes:['08:00','18:00'],adminEmail:'fake@example.invalid'},business:{name:'Mock only'}},cashsales:[{deliveryDate:DATE,total:120,jugs:8}],debtors:[{status:'unpaid',debtDate:DATE,customerId:'synthetic-1',total:90,jugs:6}]};
function rig(file='api/daily-report.js',opts={}){
 const data=structuredClone(sample);if(opts.disabled)data.settings.email.enabled=false;
 let time='09:00',calls=[],mail=[],jobs=new Map(),version=0,failed=false;
 const C={HttpError:class extends Error{constructor(status,message){super(message);this.status=status}}, noStore:r=>r.setHeader('Cache-Control','no-store'),serviceHeaders:()=>({mock:true}),
 json:async(path)=>{calls.push(path);const keys=path.match(/key=in\.\(([^)]+)\)/)[1].split(',');if(opts.failHeavy&&!failed&&keys.includes('debtors')){failed=true;throw new Error('simulated read failure');}return keys.map(key=>({key,value:structuredClone(data[key])}));},
 authenticate:async(req,admin)=>{calls.push('authenticate:'+admin);if(req.headers.authorization!=='Bearer mock-admin')throw new C.HttpError(403,'forbidden');return {data:structuredClone(data)};},
 storeRead:async key=>{calls.push('read-job');return jobs.has(key)?structuredClone(jobs.get(key)):null;},
 storeInsert:async(key,value)=>{calls.push('insert-job');if(jobs.has(key))throw new C.HttpError(409,'collision');jobs.set(key,{key,value:structuredClone(value),updated_at:String(++version)});},
 storeCAS:async(row,value)=>{calls.push('cas-job');if(jobs.get(row.key)?.updated_at!==row.updated_at)return false;jobs.set(row.key,{key:row.key,value:structuredClone(value),updated_at:String(++version)});return true;},
 fail:(res,e)=>res.status(e.status||502).json({ok:false,error:e.message})};
 const modules={'../preview-isolation':false,'./_lib/document-report':{notificationHtml:()=>'<p>จึงเรียนมา</p>',pdfDocument:async d=>Buffer.from(JSON.stringify(d))},'./_lib/core':C,'./_lib/mail':{send:async(em,msg)=>{mail.push(structuredClone(msg));return {id:'mock-id'}}},'../features':{bangkokParts:()=>({date:DATE,time}),scheduleTimes:x=>[...new Set(x)].sort()},'../payments':{confirmed:()=>false,review:()=>''},'node:crypto':crypto};
 const m={exports:{}};vm.runInNewContext(fs.readFileSync(file,'utf8'),{module:m,require:id=>{if(!(id in modules))throw Error('unexpected require');return modules[id];},process:{env:{CRON_SECRET:opts.noSecret?'':SECRET,SUPABASE_SERVICE_ROLE_KEY:'synthetic-only'}},Buffer,Date,AbortSignal,fetch:()=>{throw Error('network forbidden');}});
 return {calls,mail,jobs,setTime:t=>time=t,run:async(method='GET',authorization=AUTH)=>{const res={statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(s){this.statusCode=s;return this;},json(j){this.body=j;return this;}};await m.exports({method,headers:{authorization}},res);return res;},heavy:()=>calls.filter(x=>x.includes('key=in.')&&x.includes('debtors')).length};
}
test('unauthorized cron rejects before any database access',async()=>{const r=rig();assert.equal((await r.run('GET','Bearer wrong')).statusCode,401);assert.equal(r.calls.length,0);});
test('empty cron secret always rejects',async()=>{const r=rig(undefined,{noSecret:true});assert.equal((await r.run('GET','Bearer ')).statusCode,401);assert.equal(r.calls.length,0);});
test('not due reads settings only, no heavy read or writes',async()=>{const r=rig();r.setTime('12:00');const res=await r.run();assert.equal(res.body.skipped,'not-due');assert.equal(r.heavy(),0);assert.equal(r.calls.length,1);assert.equal(r.mail.length,0);});
test('disabled reports reads settings only',async()=>{const r=rig(undefined,{disabled:true});assert.equal((await r.run()).body.skipped,'disabled');assert.equal(r.heavy(),0);assert.equal(r.calls.length,1);});
test('due report sends exactly once and contains expected totals',async()=>{const r=rig();const res=await r.run();assert.equal(res.body.sentCount,1);assert.equal(r.mail.length,1);const d=JSON.parse(Buffer.from(r.mail[0].attachments[0].content).toString());assert.equal(d.tables[0].rows[0][1],'120.00 บาท');assert.equal(d.tables[0].rows[1][1],'90.00 บาท');assert.equal(d.tables[0].rows[4][1],'90.00 บาท');assert.ok(Number.isFinite(Date.parse(d.issuedAt)));});
test('already-sent retry never reads heavy payload again or sends twice',async()=>{const r=rig();await r.run();const a=r.heavy();assert.equal((await r.run()).body.sentCount,0);assert.equal(r.heavy(),a);assert.equal(r.mail.length,1);});
test('manual admin path still authenticates and sends',async()=>{const r=rig();assert.equal((await r.run('POST','Bearer mock-admin')).body.sentCount,1);assert.equal(r.calls[0],'authenticate:true');assert.equal(r.heavy(),0);});
test('non-admin manual POST denied before writes',async()=>{const r=rig();assert.equal((await r.run('POST','Bearer mock-staff')).statusCode,403);assert.equal(r.jobs.size,0);assert.equal(r.mail.length,0);});
test('failed heavy read marks retryable job, then retries once',async()=>{const r=rig(undefined,{failHeavy:true});assert.equal((await r.run()).statusCode,502); // preserve original lease semantics: failed lease will expire, then retry
 const job=[...r.jobs.values()][0];assert.equal(job.value.status,'failed');job.value.leaseUntil=0;assert.equal((await r.run()).body.sentCount,1);assert.equal(r.mail.length,1);});
test('24 hourly invocations preserve two reports and limit heavy reads to 2',async()=>{const r=rig();for(let h=0;h<24;h++){r.setTime(String(h).padStart(2,'0')+':00');await r.run();}assert.equal(r.mail.length,2);assert.equal(r.heavy(),2);console.log('MOCK: two heavy reads per 24 invocations.');});
