'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/app.js','utf8');
const helper=source.slice(source.indexOf('/* Duplicate customer review.'),source.indexOf('function renderCustomers(area){'));
const activeFn=source.match(/function activeCustomers\(\)\{[^\n]*\}/)[0];
const c={DB:{customers:[],debtors:[],cashsales:[]}};
vm.createContext(c);vm.runInContext(helper+'\n'+activeFn+'\nthis.logic={normalizeDuplicateName,duplicateNameMatch,duplicateIndex,customerHistory,activeCustomers};',c);
const f=c.logic;
test('Thai duplicate suggestions: exact, honorific, spelling, descriptive suffix',()=>{
 for(const [a,b] of [['แม่ลำพิงค์','แม่ลำพิงค์'],['แม่ลำพิงค์','ลำพิงค์'],['แม่ลำพิงค์','แม่รำพิงค์ข้างบ้านครูจ้อย'],['นางลำพิงค์','ลำพิงค์']])assert.equal(f.duplicateNameMatch(a,b),true,a+' / '+b);
 assert.equal(f.duplicateNameMatch('สมชาย','จันทร์เพ็ญ'),false);
 assert.equal(f.duplicateNameMatch('กา','ขา'),false);
});
test('duplicate index finds across village and ignores explicitly different people',()=>{
 const a={id:'a',name:'แม่ลำพิงค์',area:'nai'},b={id:'b',name:'แม่รำพิงค์ข้างบ้านครูจ้อย',area:'other'};
 assert.equal(f.duplicateIndex([a,b]).get('a')[0],'b');
 a.duplicateDistinct=['b'];assert.equal(f.duplicateIndex([a,b]).size,0);
});
test('archive excluded from selection, existing debt and delivery history retained by ID',()=>{
 c.DB={customers:[{id:'a',name:'ลำพิงค์',code:'C001',duplicateArchive:{originalCode:'C001',codeReleased:false}},{id:'b',name:'ลำพิงค์',code:'C002'}],debtors:[{customerId:'a',status:'unpaid',total:150},{customerId:'a',status:'paid',total:10},{customerId:'b',status:'unpaid',total:20}],cashsales:[{customerCode:'C001'},{customerId:'a',customerCode:'C001'},{customerId:'b',customerCode:'C002'}]};
 assert.deepEqual(Array.from(f.activeCustomers(),x=>x.id),['b']);
 const hist=f.customerHistory(c.DB.customers[0]);assert.equal(hist.debts.length,2);assert.equal(hist.cash.length,2);assert.equal(hist.unpaid,150);
 assert.equal(c.DB.debtors.length,3);assert.equal(c.DB.cashsales.length,3);
});
test('released code never attributes new owner legacy sale to old archived customer',()=>{
 const old={id:'old',code:'',duplicateArchive:{originalCode:'C005',codeReleased:true}};
 c.DB={customers:[old,{id:'new',code:'C005'}],debtors:[],cashsales:[{customerId:'new',customerCode:'C005'},{customerCode:'C005'}]};
 assert.equal(f.customerHistory(old).cash.length,0);
});
function apiMock({admin=true,valid=true,action='archive'}={}){
 let calls=[],response={};
 const fake={noStore(){},HttpError:class extends Error{constructor(status,message){super(message);this.status=status;}},authenticate:async(req,needAdmin)=>{calls.push('auth');if(!admin)throw new fake.HttpError(403,'forbidden');return {actor:{id:'admin-1',email:'test@example.invalid',role:'admin'},data:{}};},anon:'fake-public',serviceHeaders:()=>({Authorization:'test-service'}),json:async(path,options)=>{calls.push(path);if(path.includes('/token?')){if(!valid)throw Error('bad password');return {access_token:'mock-token'};}if(path.includes('/logout'))return {};if(path.includes('freshy_review_customer_duplicate')){assert.equal(options.headers.Authorization,'test-service');const payload=JSON.parse(options.body);assert.equal(payload.actor_id,'admin-1');assert.equal(payload.review_action,action);assert.equal('password' in payload,false);return {action,recycled:false};}throw Error('unexpected');},fail:(res,e)=>res.status(e.status||502).json({ok:false})};
 const sandbox={module:{exports:{}},require:(name)=>name==='./_lib/customer-history'?require(name.replace('./_lib','./api/_lib')):fake,URL};vm.runInNewContext(fs.readFileSync(__dirname+'/api/customer-duplicates.js','utf8'),sandbox);
 const req={method:'POST',headers:{host:'test.example.invalid',authorization:'Bearer current'},body:{action,sourceId:'a',keepId:'b',password:'mock',expectedSource:{id:'a'},expectedKeep:{id:'b'},expectedRevision:''}};
 const res={status(n){response.status=n;return this;},json(v){response.body=v;return this;}};
 return {run:async()=>{await sandbox.module.exports(req,res);return {calls,response};},req};
}
test('staff cannot execute duplicate review',async()=>{const {calls,response}=await apiMock({admin:false}).run();assert.equal(response.status,403);assert.equal(calls.some(x=>x.includes('freshy_review')),false);});
test('wrong password cannot reach write RPC',async()=>{const {calls,response}=await apiMock({valid:false}).run();assert.equal(response.status,422);assert.equal(calls.some(x=>x.includes('freshy_review')),false);});
test('verified admin invokes service-only write, returns updated payload',async()=>{const {calls,response}=await apiMock().run();assert.equal(response.body.ok,true);assert.equal(calls.filter(x=>x.includes('freshy_review')).length,1);});
test('different decision reaches only explicit review request',async()=>{const {calls,response}=await apiMock({action:'different'}).run();assert.equal(response.body.result.action,'different');assert.equal(calls.filter(x=>x.includes('freshy_review')).length,1);});
test('same source and target rejected without password check or write',async()=>{const m=apiMock();m.req.body.keepId='a';const {calls,response}=await m.run();assert.equal(response.status,400);assert.equal(calls.some(x=>x.includes('/token')||x.includes('freshy_review')),false);});
test('restore accepts archived source alone and does not require a second customer',async()=>{
 const m=apiMock({action:'restore'});delete m.req.body.keepId;delete m.req.body.expectedKeep;
 const {calls,response}=await m.run();assert.equal(response.body.result.action,'restore');assert.equal(calls.filter(x=>x.includes('freshy_review')).length,1);
});
test('wrong password rejects restore without write',async()=>{
 const m=apiMock({action:'restore',valid:false});delete m.req.body.keepId;delete m.req.body.expectedKeep;
 const {calls,response}=await m.run();assert.equal(response.status,422);assert.equal(calls.some(x=>x.includes('freshy_review')),false);
});

test('encrypted archive proof checks GCM integrity, row identity and customer linkage',()=>{
 const crypto=require('node:crypto'),{historyProof}=require('./api/_lib/customer-history');
 const secret='fixture-not-production',id='fixture-archive',record={id:'fixture-debt',customerId:'fixture-customer',customerCode:'C123',total:50};
 const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',crypto.createHash('sha256').update(secret).digest(),iv);
 cipher.setAAD(Buffer.from(id));
 const data=Buffer.concat([cipher.update(JSON.stringify({record}),'utf8'),cipher.final()]);
 const row={id,originalId:record.id,type:'deleted-debt',encrypted:{v:1,iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:data.toString('base64')}};
 assert.deepEqual(historyProof([row],secret),[{archiveId:id,encrypted:row.encrypted,record}]);
 assert.deepEqual(historyProof([row],'incorrect'),[]);
 assert.deepEqual(historyProof([{...row,originalId:'another'}],secret),[]);
 assert.deepEqual(historyProof([{...row,id:'tampered'}],secret),[]);
 assert.deepEqual(historyProof([row],''),[]);
});
