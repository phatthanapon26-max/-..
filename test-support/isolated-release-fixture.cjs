'use strict';
// This preload is for local mock-only test processes, never deployed code.
// Guarantee the candidate can be regression tested independently from the
// deliberately fail-closed review flag. No real network fetch is permitted.
if(process.env.VERCEL||process.env.VERCEL_ENV)throw Error('Local fixture forbidden in Vercel deployments');
const id=require.resolve('../preview-isolation');
require.cache[id]={id,filename:id,loaded:true,exports:false};
global.fetch=async()=>{throw Error('isolated local test: outbound fetch blocked')};

// The production setup intentionally requires a configured admin address.
// Use only the first synthetic Auth fixture inside disposable local PostgreSQL.
const fs=require('node:fs'),path=require('node:path'),realRead=fs.readFileSync;
process.env.ACC_ADMIN_EMAIL='admin@example.invalid';
process.env.ACC_ADMIN_EMPLOYEE_CODE='fixture-admin-code';
process.env.SUPABASE_URL='https://fixture.supabase.co';
process.env.SUPABASE_ANON_KEY='fixture-anon';
const sqlPath=path.resolve(__dirname,'../database.sql');
const configPath=path.resolve(__dirname,'../database-config.js');
const syntheticSql=realRead.call(fs,sqlPath,'utf8')
 .replace(/admin_email text := '[^']+'/,"admin_email text := (select email from auth.users order by id limit 1)")
 .replace("admin_code text := nullif(current_setting('freshy.bootstrap_admin_code',true),'')","admin_code text := 'fixture-admin-code'");
fs.readFileSync=function(file,...args){
 if(!process.argv.some(a=>a.endsWith('reset-migration.test.cjs'))&&typeof file==='string'&&typeof args[0]==='string'){
  if(path.resolve(file)===sqlPath)return syntheticSql;
  if(path.resolve(file)===configPath)return 'window.FRESHY_SQL='+JSON.stringify(syntheticSql)+';\n';
 }
 return realRead.call(this,file,...args);
};
