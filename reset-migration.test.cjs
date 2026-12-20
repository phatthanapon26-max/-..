'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
test('reset RPC migration on an isolated PostgreSQL database preserves all fixture records and rejects every role',async()=>{
 const pg=new PGlite();
 try{
  await pg.exec("create role anon;create role authenticated;create role service_role;create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;");
  // Emulate the legacy SECURITY DEFINER privilege state without its destructive implementation.
  const setup=fs.readFileSync('database.sql','utf8').replace(/(admin_email text := ')[^']+(')/,"$1admin@test.invalid$2");
  await pg.query('insert into auth.users values($1,$2,now())',['00000000-0000-0000-0000-000000000001','admin@test.invalid']);
  await pg.exec("select set_config('freshy.bootstrap_admin_code','fixture-admin-code',false)");
  await pg.exec(setup);
  await pg.exec("create or replace function public.freshy_reset(categories jsonb, confirmation_code text, expected_revision text, full_reset boolean default false) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$ begin return jsonb_build_object('legacy-fixture',true); end $$;");
  await pg.exec("grant execute on function public.freshy_reset(jsonb,text,text,boolean) to public,anon,authenticated,service_role;");
  const rows=[['customers',[{id:'c-test',name:'Synthetic'}]],['debtors',[{id:'d-test',total:123,status:'unpaid'},{id:'paid-test',total:27,status:'paid'}]],['audit',[{id:'a-test',action:'synthetic'}]],['sentEmails',[{id:'doc-test',type:'document'}]],['document:synthetic',{id:'document-fixture'}]];
  for(const [key,value] of rows)await pg.query('insert into public.freshy_store(key,value) values($1,$2::jsonb) on conflict(key) do update set value=excluded.value',[key,JSON.stringify(value)]);
  const snap=async()=>JSON.stringify((await pg.query('select key,value,updated_at from public.freshy_store order by key')).rows);
  const before=await snap();
  assert.equal((await pg.query("select has_function_privilege('anon','public.freshy_reset(jsonb,text,text,boolean)','EXECUTE') as allowed")).rows[0].allowed,true);
  const migration=fs.readFileSync('review/acc-disable-data-reset.sql','utf8');
  await pg.exec(migration);assert.equal(await snap(),before);
  for(const role of ['anon','authenticated']){
    const r=await pg.query("select has_function_privilege($1,'public.freshy_reset(jsonb,text,text,boolean)','EXECUTE') as allowed",[role]);assert.equal(r.rows[0].allowed,false);
    await pg.exec('set role '+role);
    await assert.rejects(()=>pg.query("select public.freshy_reset('[]',null,'',true)"),/permission denied/i);
    await pg.exec('reset role');
  }
  const sec=(await pg.query("select prosecdef from pg_proc where oid='public.freshy_reset(jsonb,text,text,boolean)'::regprocedure")).rows[0];assert.equal(sec.prosecdef,false);
  await pg.exec('set role service_role');await assert.rejects(()=>pg.query("select public.freshy_reset('[]',null,'',true)"),/ACC_DATA_RESET_DISABLED/);await pg.exec('reset role');
  for(const args of [[[],null,'',true],[['debtors','audit'],'synthetic','',false]])await assert.rejects(()=>pg.query('select public.freshy_reset($1::jsonb,$2,$3,$4)',[JSON.stringify(args[0]),...args.slice(1)]),/ACC_DATA_RESET_DISABLED/);
  await pg.exec(migration);assert.equal(await snap(),before);
  console.log('Isolated DB: all synthetic rows/values/timestamps unchanged; anonymous, authenticated, service and owner reset denied; migration idempotent.');
 }finally{await pg.close();}
});
