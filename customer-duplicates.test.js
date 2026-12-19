'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');
const { JSDOM } = require('jsdom');
const { loadAppScripts } = require('./test-support/app-scripts');
const { duplicateCustomerMatches, similarNamedCustomers } = require('./features');

const adminUid = '00000000-0000-0000-0000-000000000001';
const staffUid = '00000000-0000-0000-0000-000000000002';
const baseCustomer = { createdAt: '2026-12-01', responsibleBy: 'employee' };
const a = { ...baseCustomer, id: 'nai-copy', code: 'C041', name: 'แม่ลำพิงค์', area: 'nai', moo: '7' };
const b = { ...baseCustomer, id: 'other-kept', code: 'C042', name: 'แม่รำพิงค์ ข้างบ้านครูจ้อย', area: 'other', village: 'บ้านตลาด' };
const c = { ...baseCustomer, id: 'other-copy', code: 'C043', name: 'นางสาว ลำพิงค์', area: 'other', village: 'บ้านตลาด' };
const harmless = { ...baseCustomer, id: 'unrelated', code: 'C044', name: 'สมบัติ รักงาน', area: 'nai', moo: '16' };
const debtBase = { customerId: a.id, customerName: a.name, area: 'nai', moo: '7', jugs: 1, packs: 0,
  jugAmount: 115, packAmount: 0, total: 115, debtDate: '2026-12-02', createdAt: '2026-12-02T01:00:00Z' };
const outstanding = { ...debtBase, id: 'unpaid', status: 'unpaid' };
const receipt = { ...debtBase, id: 'approved', status: 'paid', total: 20, jugAmount: 20,
  paidAt: '2026-12-03T01:00:00Z', paymentReviewStatus: 'approved' };
const approval = { id: 'review', debtorId: receipt.id, type: 'payment', status: 'approved', amount: 20, ts: '2026-12-03T01:00:00Z' };
const legacySale = { id: 'legacy-sale', customerCode: 'C041', customerName: a.name,
  deliveryDate: '2026-12-01', jugs: 2, packs: 0, jugAmount: 48, packAmount: 0 };
const directSale = { id: 'direct-sale', customerId: a.id, customerCode: 'C041', customerName: a.name,
  deliveryDate: '2026-12-04', jugs: 3, packs: 0, jugAmount: 72, packAmount: 0 };
const keptSale = { id: 'kept-sale', customerId: b.id, customerCode: b.code, customerName: b.name,
  deliveryDate: '2026-12-05', jugs: 9, packs: 0, jugAmount: 900, packAmount: 0 };
const otherRecord = { id: 'unrelated-legacy', customerCode: 'C041', customerName: 'ลูกค้ารายอื่น',
  deliveryDate: '2026-12-06', jugs: 10, packs: 0, jugAmount: 800, packAmount: 0 };

async function waitFor(check){
  for(let i=0;i<60;i++){
    const value=check();
    if(value)return value;
    await new Promise(resolve=>setTimeout(resolve,25));
  }
  throw Error('The expected UI state did not appear');
}

(async()=>{
  assert.deepEqual(similarNamedCustomers(a.name,[b,c,harmless]).map(row=>row.id),[b.id,c.id]);
  assert(duplicateCustomerMatches([a,b,c,harmless]).get(a.id).includes(b.id));
  assert(!duplicateCustomerMatches([a,b],{pair:{leftId:a.id,leftName:a.name,rightId:b.id,rightName:b.name}}).has(a.id));

  const pg=new PGlite();
  let w;
  try{
    await pg.exec(`create role anon; create role authenticated; create schema auth;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
      insert into auth.users values ('${adminUid}','phatthanapon26@gmail.com',now()),('${staffUid}','staff@example.test',now());`);
    await pg.exec(fs.readFileSync('database.sql','utf8'));
    const admin=async()=>pg.query("select set_config('test.uid',$1,false)",[adminUid]);
    await admin();
    const read=async()=> (await pg.query('select public.freshy_read() as result')).rows[0].result;
    const actor=(await read()).actor;
    const staff={id:'staff-test',email:'staff@example.test',role:'staff',name:'พนักงาน',code:'STAFF',permissions:{pages:{}}};
    await pg.query("update freshy_store set value=value||$1::jsonb where key='employees'",[JSON.stringify([staff])]);
    for(const [key,value] of Object.entries({customers:[a,b,c,harmless],debtors:[outstanding,receipt],
      approvals:[approval],cashsales:[legacySale,directSale,keptSale,otherRecord]})){
      await pg.query('insert into freshy_store(key,value) values($1,$2::jsonb)',[key,JSON.stringify(value)]);
    }
    const store=async key=> (await pg.query('select value from freshy_store where key=$1',[key])).rows[0]?.value;
    const financial=async()=>Promise.all(['debtors','approvals','cashsales'].map(store));
    const baseline=await financial();
    const migration=fs.readFileSync('supabase/migrations/20261216160000_customer_duplicate_register.sql','utf8');
    await pg.exec(migration);
    await pg.exec(migration);
    assert.deepEqual(await financial(),baseline);
    const run=async({action,customer_id,other_id,expected_customer,expected_other,expected_revision})=>
      (await pg.query('select public.freshy_customer_duplicates($1,$2,$3,$4::jsonb,$5::jsonb,$6) as result',
        [action,customer_id??null,other_id??null,expected_customer?JSON.stringify(expected_customer):null,
          expected_other?JSON.stringify(expected_other):null,expected_revision??''])).rows[0].result;
    const archive=(customer,other)=>run({action:'archive',customer_id:customer.id,expected_customer:customer,
      other_id:other.id,expected_other:other});
    const restore=customer=>run({action:'restore',customer_id:customer.id,expected_customer:customer});
    const find=async id=>(await store('customers')).find(row=>row.id===id);
    const apply=async change=>(await pg.query('select public.freshy_apply($1::jsonb)',[JSON.stringify([change])])).rows[0];
    await pg.query("select set_config('test.uid',$1,false)",[staffUid]);
    await assert.rejects(()=>archive(a,b),/CUSTOMER_ARCHIVE_ADMIN_ONLY/);
    await assert.rejects(()=>run({action:'list'}),/CUSTOMER_ARCHIVE_ADMIN_ONLY/);
    assert.equal((await pg.query("select has_function_privilege('anon','public.freshy_customer_duplicates(text,text,text,jsonb,jsonb,text)','execute') as allowed")).rows[0].allowed,false);
    await admin();
    await assert.rejects(()=>archive({...a,name:'ชื่อที่เปลี่ยนแล้ว'},b),/CUSTOMER_REGISTER_CHANGED/);
    await assert.rejects(()=>run({action:'archive',customer_id:a.id,other_id:b.id,expected_customer:a,expected_other:b,expected_revision:'stale'}),/RESET_STALE/);

    w=new JSDOM(fs.readFileSync('index.html','utf8'),{url:'https://fixture.test',runScripts:'outside-only'}).window;
    w.FRESHY_CONFIG={mode:'supabase',supabaseUrl:'https://fixture.supabase.co',supabaseKey:'fixture'};
    w.setInterval=()=>0;
    w.scrollTo=()=>{};
    w.matchMedia=()=>({matches:false,addEventListener(){}});
    let installed=false,mutations=0;
    const deviceNotices=[];
    w.Notification=class {
      static permission='granted';
      constructor(title,options){deviceNotices.push({title,...options});}
    };
    const user={id:adminUid,email:actor.email};
    w.supabase={createClient:()=>({
      auth:{getSession:async()=>({data:{session:{user}}}),getUser:async()=>({data:{user}})},
      channel:()=>({on(){return this;},subscribe(){return this;},send(){}}),
      rpc:async(name,body)=>{
        try{
          assert(['freshy_read','freshy_customer_duplicates'].includes(name),name);
          if(name==='freshy_customer_duplicates'){
            if(body.action!=='list')mutations++;
            if(!installed)return {error:{code:'PGRST202',message:'function not installed'}};
          }
          return {data:name==='freshy_read'?await read():await run(body)};
        }catch(error){return {error:{message:error.message,code:error.code}};}
      }
    })};
    loadAppScripts(w);
    const q=selector=>w.document.querySelector(selector);
    (await waitFor(()=>q('[data-page="customersNai"]'))).click();
    await waitFor(()=>q('#retryCustomerReviews'));
    assert.match(q('.duplicateReview[data-cid="nai-copy"]').textContent,/ชื่อคล้าย/);
    q('.duplicateReview[data-cid="nai-copy"]').click();
    q('#duplicatePeer').value=b.id;
    q('#duplicatePeer').dispatchEvent(new w.Event('change'));
    assert(q('#confirmDuplicateCustomer').disabled && q('#saveDifferentCustomer').disabled);
    assert.match(q('#duplicateReviewStatus').textContent,/เปรียบเทียบได้เท่านั้น/);
    q('#confirmDuplicateCustomer').click();
    assert.equal(mutations,0);
    assert.deepEqual(await financial(),baseline);
    w.closeModal();
    installed=true;
    q('#retryCustomerReviews').click();
    await waitFor(()=>!q('#retryCustomerReviews'));
    await waitFor(()=>deviceNotices.length===1);
    assert.match(deviceNotices[0].body,/พบชื่อซ้ำหรือคล้ายกัน/);
    assert.doesNotMatch(deviceNotices[0].body,/แม่ลำพิงค์|แม่รำพิงค์/);
    q('#notificationsBtn').click();
    assert(q('[data-review-area="nai"]'));
    q('[data-review-area="nai"]').click();
    assert(!q('.duplicateReview[data-cid="unrelated"]'), 'The bell opens the pending names filter');
    q('#toggleDuplicateCustomers').click();
    assert(q('.duplicateReview[data-cid="unrelated"]'));
    assert.match(q('.duplicateReview[data-cid="nai-copy"]').textContent,/ชื่อคล้าย/);
    q('.duplicateReview[data-cid="nai-copy"]').click();
    q('#duplicatePeer').value=b.id;
    q('#duplicatePeer').dispatchEvent(new w.Event('change'));
    q('#saveDifferentCustomer').click();
    await waitFor(()=>q('#modalBackdrop').classList.contains('hidden'));
    assert.equal(Object.values((await run({action:'list'})).reviews).length,1);
    assert.deepEqual(await financial(),baseline);

    q('[data-page="customersOther"]').click();
    assert(q('.duplicateReview[data-cid="other-copy"]'));
    q('[data-page="customersNai"]').click();
    q('.duplicateReview[data-cid="nai-copy"]').click();
    q('#duplicatePeer').value=b.id;
    q('#duplicatePeer').dispatchEvent(new w.Event('change'));
    await waitFor(()=>!q('#confirmDuplicateCustomer').disabled);
    q('#confirmDuplicateCustomer').click();
    await waitFor(()=>!q('.duplicateReview[data-cid="nai-copy"]'));
    const archived=await find(a.id);
    assert.equal(archived.duplicateArchive.originalCode,a.code);
    assert.equal(archived.duplicateArchive.keptId,b.id);
    assert.deepEqual(archived.legacyCashIds,[legacySale.id]);
    assert.equal(archived.code,'');
    assert.equal((await store('customers')).length,4);
    assert.deepEqual(await financial(),baseline);
    q('#openArchivedCustomers').click();
    assert.match(q('#pageContent').textContent,/115 บาท/);
    assert.equal(q('#pageContent tbody td').dataset.mobileLabel,'เลขทะเบียนเดิม');
    q('.showArchivedCustomer').click();
    const history=q('#modalBox').textContent;
    assert.match(history,/115 บาท/);
    assert.match(history,/48 บาท/);
    assert.match(history,/72 บาท/);
    assert.match(history,/อนุมัติแล้ว/);
    assert.doesNotMatch(history,/900 บาท|800 บาท/);
    w.closeModal();

    const rejectedDebt={...outstanding,id:'stale-new-debt'};
    await assert.rejects(()=>apply({collection:'debtors',id:rejectedDebt.id,expected:null,value:rejectedDebt}),/CUSTOMER_ARCHIVED/);
    await assert.rejects(()=>apply({collection:'customers',id:a.id,expected:archived,value:a}),/CUSTOMER_ARCHIVE_ADMIN_ONLY/);
    await assert.rejects(()=>apply({collection:'customers',id:b.id,expected:b,value:{...b,duplicateArchive:{}}}),/CUSTOMER_ARCHIVE_ADMIN_ONLY/);
    await assert.rejects(()=>apply({collection:'customers',id:a.id,expected:archived,value:null}),/CUSTOMER_ARCHIVE_ADMIN_ONLY/);
    await pg.exec('begin');
    try{
      const payment=(await pg.query("select public.freshy_payment($1::jsonb,'receive','receive-archive-fixture',$2::jsonb,'','') as result",
        [JSON.stringify([outstanding.id]),JSON.stringify({[outstanding.id]:outstanding})])).rows[0].result;
      const paid=payment.data.debtors.find(row=>row.id===outstanding.id);
      assert.equal(paid.status,'paid');
      assert.equal(paid.customerId,a.id);
      assert.equal(paid.total,outstanding.total);
    }finally{await pg.exec('rollback');}
    assert.deepEqual(await financial(),baseline);

    q('[data-page="debtorsNai"]').click();
    assert.match(q('.debtor-card[data-cid="nai-copy"]').textContent,/115 บาท/);
    q('#addDebtorBtn').click();
    q('#f_name').value=a.name;
    q('#f_name').dispatchEvent(new w.Event('input'));
    assert(!q('#f_nameSug [data-id="nai-copy"]'));
    w.closeModal();

    q('[data-page="duplicateCustomers"]').click();
    q('.restoreCustomer[data-cid="nai-copy"]').click();
    await waitFor(()=>!q('#confirmRestoreCustomer').disabled);
    q('#confirmRestoreCustomer').click();
    await waitFor(()=>!q('.restoreCustomer[data-cid="nai-copy"]'));
    assert.equal((await find(a.id)).code,a.code,'Undo restores an unclaimed number');
    assert.deepEqual(await financial(),baseline);

    await archive(await find(a.id),b);
    const reserve=async()=> (await pg.query('select public.freshy_customer_code() as code')).rows[0].code;
    const [releasedCode,nextCode]=await Promise.all([reserve(),reserve()]);
    assert.equal(releasedCode,a.code);
    assert.notEqual(nextCode,releasedCode);
    const newOwner={...harmless,id:'new-owner',name:'เจ้าของเลขทะเบียนรายใหม่',code:releasedCode};
    await apply({collection:'customers',id:newOwner.id,expected:null,value:newOwner});
    const result=await restore(await find(a.id));
    assert.notEqual(result.code,a.code,'Undo allocates a new number when the old one was issued');
    assert.equal((await find(newOwner.id)).code,a.code);
    assert.deepEqual((await find(a.id)).legacyCashIds,[legacySale.id]);
    assert.deepEqual(await financial(),baseline,'Debt, delivery and approval JSON are unchanged by every register operation');

    assert.equal(deviceNotices.length,1,'Polling and resolving old pairs do not repeat a device alert');
    await archive(await find(c.id),b);
    const archiveOther=await find(c.id);
    assert.equal(archiveOther.area,'other');
    assert.equal((await restore(archiveOther)).code,c.code);
    assert.deepEqual(await financial(),baseline);
    console.log('Passed duplicate matching and review in both registries, admin-only archive/restore, number reuse, stale edits, historic sales, approval records, and exact ledger preservation.');
  }finally{
    w?.close();
    await pg.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
