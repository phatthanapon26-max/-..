'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{PGlite}=require('@electric-sql/pglite');
test('ACC duplicate archive/restore: isolated PostgreSQL integration',async t=>{
 const pg=new PGlite();
 try{
  const uid='00000000-0000-0000-0000-000000000001';
  await pg.exec(`create role anon;create role authenticated;create role service_role bypassrls;create schema auth;
   create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
   create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
   insert into auth.users values('${uid}','admin@fixture.invalid',now());`);
  // Use repository schema, but substitute a strictly imaginary identity.
  await pg.exec(fs.readFileSync(__dirname+'/database.sql','utf8').replaceAll('phatthanapon26@gmail.com','admin@fixture.invalid'));
  await pg.exec('grant select,insert,update on public.freshy_store to service_role');
  await pg.query("select set_config('test.uid',$1,false)",[uid]);
  const admin=(await pg.query('select freshy_actor() as actor')).rows[0].actor;
  const staff={id:'fixture-staff',role:'staff',status:'active',name:'Fixture Staff'};
  const put=async(k,v,db=pg)=>db.query('insert into freshy_store(key,value) values($1,$2::jsonb) on conflict(key) do update set value=excluded.value',[k,JSON.stringify(v)]);
  const get=async(k)=>(await pg.query('select value from freshy_store where key=$1',[k])).rows[0]?.value;
  const cust=(id,code,name='ชื่อทดสอบ',area='nai')=>({id,code,name,area,moo:'7',createdBy:admin.id});
  const rows=[cust('fixture-historical','C901'),cust('fixture-main','C902','ชื่อหลัก'),cust('fixture-unused','C903'),cust('fixture-reissue','C904'),cust('fixture-paid-only','C905'),cust('fixture-reserved','C906'),cust('fixture-legacy-cash','C907'),cust('fixture-archived-debt','C908')];
  const debt=(id,cid,status,total)=>({id,customerId:cid,customerName:'Fixture',area:'nai',status,total,jugs:1,packs:0,jugAmount:total,packAmount:0,createdBy:admin.id,debtDate:'2026-01-01'});
  const debts=[debt('fixture-unpaid','fixture-historical','unpaid',150),debt('fixture-paid','fixture-historical','paid',100),debt('fixture-paid-other','fixture-paid-only','paid',75)];
  const cash=[{id:'fixture-cash-id',customerId:'fixture-historical',customerCode:'C901',jugAmount:15,packAmount:0},{id:'fixture-legacy-sale',customerCode:'C907',jugAmount:30,packAmount:0}];
  await put('employees',[admin,staff]);await put('customers',rows);await put('debtors',debts);await put('cashsales',cash);await put('customer_sequence',{next:900});
  const fingerprint=async()=>JSON.stringify(await Promise.all(['customers','debtors','cashsales','customer_sequence','customer_duplicate_code_pool','audit'].map(get)));
  const records=async()=>({debts:await get('debtors'),cash:await get('cashsales')});
  const initial=await fingerprint();
  await pg.exec(fs.readFileSync(__dirname+'/migrations/customer_duplicate_review.sql','utf8'));
  assert.equal(await fingerprint(),initial,'migration must not mutate existing business rows');
  const find=async id=>(await get('customers')).find(c=>c.id===id);
  async function action(type,source,keep='fixture-main',opts={}){
   const from=opts.from??await find(source),to=type==='restore'?null:await find(keep);
   return pg.transaction(async tx=>{
    await tx.exec('set local role '+(opts.role||'service_role'));
    return (await tx.query('select freshy_review_customer_duplicate($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7) as result',
      [opts.actor||admin.id,type,source,type==='restore'?null:keep,JSON.stringify(from),JSON.stringify(to),opts.revision||''])).rows[0].result;
   });
  }
  const reserve=()=>pg.transaction(async tx=>{await tx.exec('set local role authenticated');return (await tx.query('select freshy_customer_code_v2() as code')).rows[0].code;});
  await t.test('migration preserves records; no public or ordinary authenticated review privilege',async()=>{
   for(const role of ['anon','authenticated'])assert.equal((await pg.query("select has_function_privilege($1,'freshy_review_customer_duplicate(text,text,text,text,jsonb,jsonb,text)','execute') as allowed",[role])).rows[0].allowed,false);
   const prev=await fingerprint();await assert.rejects(()=>action('archive','fixture-historical','fixture-main',{role:'authenticated'}),/permission denied/);await assert.rejects(()=>action('archive','fixture-historical','fixture-main',{actor:staff.id}),/ADMIN_ONLY/);assert.equal(await fingerprint(),prev);
  });
  await t.test('different person decision does not change any financial row',async()=>{
   assert.equal((await action('different','fixture-historical')).action,'different');assert.deepEqual((await find('fixture-historical')).duplicateDistinct,['fixture-main']);assert.deepEqual(await records(),{debts,cash});
  });
  await t.test('archive with paid and unpaid history retains exact customer ID, code, balance and rows',async()=>{
   const result=await action('archive','fixture-historical');assert.equal(result.recycled,false);
   const c=await find('fixture-historical');assert.equal(c.code,'C901');assert.equal(c.id,'fixture-historical');assert.equal(c.duplicateArchive.historyRetained,true);assert.deepEqual(await records(),{debts,cash});
  });
  await t.test('stale archive/recovery, direct deletion and forged archive blocked without modification',async()=>{
   const prev=await fingerprint(),arch=await find('fixture-historical');
   await assert.rejects(()=>action('restore','fixture-historical',null,{from:{...arch,name:'stale'}}),/CONFLICT/);
   await assert.rejects(()=>action('restore','fixture-historical',null,{revision:'old'}),/RESET_STALE/);
   await assert.rejects(()=>pg.query("update freshy_store set value='[]'::jsonb where key='customers'"),/CUSTOMER_DELETE_FORBIDDEN/);
   await assert.rejects(()=>pg.query("select freshy_apply($1::jsonb)",[JSON.stringify([{collection:'customers',id:arch.id,expected:arch,value:{...arch,duplicateArchive:null}}])]),/CUSTOMER_ARCHIVE_IMMUTABLE/);
   assert.equal(await fingerprint(),prev);
  });
  await t.test('new delivery to archived ID rejected; normal payment on archived debt still works',async()=>{
   const before=await records();
   await assert.rejects(()=>put('cashsales',[...cash,{id:'fixture-bad',customerId:'fixture-historical',customerCode:'C901'}]),/ACTIVE_CUSTOMER_REQUIRED/);
   assert.deepEqual(await records(),before);
   const target=before.debts.find(d=>d.id==='fixture-unpaid');
   await pg.query('select freshy_payment($1::jsonb,$2,$3,$4::jsonb,$5,$6)',[JSON.stringify([target.id]),'receive','fixture-receive-123',JSON.stringify({[target.id]:target}),'','']);
   const after=await records();assert.equal(after.debts.find(d=>d.id===target.id).status,'paid');
   assert.equal(after.debts.reduce((sum,d)=>sum+d.total,0),325);assert.deepEqual(after.cash,cash);
  });
  await t.test('restore historical customer retains original code, identity and both history collections',async()=>{
   const previous=await records();const res=await action('restore','fixture-historical');assert.equal(res.restoredCode,'C901');
   const c=await find('fixture-historical');assert.equal(c.id,'fixture-historical');assert.equal(c.duplicateArchive,undefined);assert.equal(c.duplicateReviewHistory.length,1);assert.deepEqual(await records(),previous);
   const fp=await fingerprint();await assert.rejects(()=>action('restore','fixture-historical'),/CUSTOMER_NOT_ARCHIVED/);assert.equal(await fingerprint(),fp);
  });
  await t.test('paid-only and cash code-only references prohibit recycle',async()=>{
   assert.equal((await action('archive','fixture-paid-only')).recycled,false);
   assert.equal((await action('archive','fixture-legacy-cash')).recycled,false);
   assert.equal((await action('restore','fixture-legacy-cash')).restoredCode,'C907');
  });
  await t.test('unused code returned and reclaimed if still free',async()=>{
   assert.equal((await action('archive','fixture-unused')).recycled,true);assert((await get('customer_duplicate_code_pool')).includes('C903'));
   const res=await action('restore','fixture-unused');assert.equal(res.restoredCode,'C903');assert(!(await get('customer_duplicate_code_pool')).includes('C903'));
  });
  await t.test('reissued code belongs to new owner; restored customer receives unique fresh code',async()=>{
   assert.equal((await action('archive','fixture-reissue')).recycled,true);assert.equal(await reserve(),'C904');
   await pg.query('select freshy_apply($1::jsonb)',[JSON.stringify([{collection:'customers',id:'fixture-new-owner',expected:null,value:cust('fixture-new-owner','C904')}])]);
   const before=await records();const res=await action('restore','fixture-reissue');assert.notEqual(res.restoredCode,'C904');assert.equal((await find('fixture-new-owner')).code,'C904');assert.equal((await find('fixture-reissue')).id,'fixture-reissue');assert.deepEqual(await records(),before);
  });
  await t.test('reserved but unassigned old code never reclaimed; allocation remains unique',async()=>{
   assert.equal((await action('archive','fixture-reserved')).recycled,true);assert.equal(await reserve(),'C906');
   const res=await action('restore','fixture-reserved');assert.notEqual(res.restoredCode,'C906');
   const codes=(await get('customers')).map(c=>c.code).filter(Boolean);assert.equal(codes.length,new Set(codes).size);
   const allocations=await Promise.all([reserve(),reserve(),reserve()]);assert.equal(new Set(allocations).size,3);assert(allocations.every(c=>!codes.includes(c)));
  });
  await t.test('encrypted deleted-debt reference uncertainty blocks code recycling',async()=>{
   await put('sentEmails',[{id:'fixture-encrypted',type:'deleted-debt',encrypted:'fixture'}]);
   assert.equal((await action('archive','fixture-archived-debt')).recycled,false);assert.equal((await action('restore','fixture-archived-debt')).restoredCode,'C908');
  });
  await t.test('verified encrypted references permit unused codes but never reuse historical numbers',async()=>{
   const record=debt('old-encrypted-debt','fixture-archived-debt','paid',90);
   const archive={id:'archived-encrypted-debt',type:'deleted-debt',status:'deleted',originalId:record.id,encrypted:{v:1,data:'synthetic cipher'}};
   await put('sentEmails',[archive]);const newer=cust('fixture-new-unused','C999');
   await pg.query("update freshy_store set value=$1::jsonb where key='customers'",[JSON.stringify([...await get('customers'),newer])]);
   const proof=[{archiveId:archive.id,encrypted:archive.encrypted,record}];
   const index=()=>pg.transaction(async tx=>{await tx.exec('set local role service_role');await tx.query('select freshy_refresh_customer_history_proof($1::jsonb)',[JSON.stringify(proof)]);});
   for(const role of ['anon','authenticated']){
    assert.equal((await pg.query("select has_function_privilege($1,'freshy_refresh_customer_history_proof(jsonb)','execute') as allowed",[role])).rows[0].allowed,false);
    assert.equal((await pg.query("select has_schema_privilege($1,'freshy_duplicate_private','usage') as allowed",[role])).rows[0].allowed,false);
   }
   const before=await records();await index();
   assert.equal((await action('archive','fixture-new-unused')).recycled,true);
   assert.equal((await action('archive','fixture-archived-debt')).recycled,false);
   assert.equal((await find('fixture-archived-debt')).code,'C908');
   assert.deepEqual(await records(),before);assert.deepEqual(await get('sentEmails'),[archive]);
   // Only the exact validated historical row may be restored; a modified amount cannot.
   const verifyRestore=row=>pg.query('select freshy_apply($1::jsonb)',[JSON.stringify([{collection:'debtors',id:row.id,expected:null,value:row}])]);
   await assert.rejects(()=>verifyRestore({...record,total:91,jugAmount:91}),/ACTIVE_CUSTOMER_REQUIRED/);
   await verifyRestore(record);
   assert.deepEqual((await get('debtors')).find(r=>r.id===record.id),record);
   assert.deepEqual(await get('sentEmails'),[archive]);
   // Changed ciphertext invalidates the index and keeps an otherwise free code safe.
   await put('sentEmails',[{...archive,encrypted:{v:1,data:'changed'}}]);
   assert.equal(await reserve()==='C999',false);
  });
 }finally{await pg.close();}
});
