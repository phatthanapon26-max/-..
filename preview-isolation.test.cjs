'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
test('review preview freezes every database request and ignores injected real-looking credentials',async()=>{
 process.env.SUPABASE_URL='https://must-not-connect.invalid';process.env.SUPABASE_ANON_KEY='synthetic-anon';process.env.SUPABASE_SERVICE_ROLE_KEY='synthetic-service';
 let requests=0;global.fetch=async()=>{requests++;throw Error('no networking permitted')};
 const core=require('./api/_lib/core');assert.equal(core.config.mode,'demo');assert.equal(core.anon,'');assert.equal(core.url,'https://isolated-preview.invalid');
 await assert.rejects(()=>core.json('/rest/v1/freshy_store'),e=>e.status===503);
 assert.throws(()=>core.serviceHeaders(),e=>e.status===503);
 await assert.rejects(()=>core.authenticate({headers:{authorization:'Bearer synthetic-token'}}),e=>e.status===503);
 assert.equal(requests,0);
});
test('draft is not deployable to production, preview build is demo only',()=>{
 const prod=spawnSync(process.execPath,['build-assets.js'],{env:{...process.env,VERCEL_ENV:'production'},encoding:'utf8'});assert.notEqual(prod.status,0);assert.match(prod.stderr,/production build forbidden/);
 const demo=spawnSync(process.execPath,['build-assets.js'],{env:{...process.env,VERCEL_ENV:'preview'},encoding:'utf8'});assert.equal(demo.status,0,demo.stderr);
 const config=fs.readFileSync(path.join('dist','deploy-config.js'),'utf8');assert.match(config,/FRESHY_PREVIEW=true/);assert.match(config,/mode:"demo"/);assert.doesNotMatch(config,/supabase\.co|supabaseKey|adminEmail/);
 assert.match(fs.readFileSync(path.join('dist','freshy-water-standalone.html'),'utf8'),/FRESHY_PREVIEW=true;window.FRESHY_CONFIG=\{mode:"demo"\}/);
 // Preview serves no setup SQL and exposes no destructive UI handler.
 assert.match(fs.readFileSync(path.join('dist','database.sql'),'utf8'),/no database setup/);
 assert.equal(fs.readFileSync(path.join('dist','database-config.js'),'utf8').trim(),'window.FRESHY_SQL="";');
 const app=fs.readFileSync(path.join('dist','app.js'),'utf8');
 const handler=app.slice(app.indexOf('function openRealReset(){'),app.indexOf('async function exportSettingsCsv()'));
 assert.match(handler,/toast\(/);assert.doesNotMatch(handler,/rpc\(|confirmReset|resetCode/);assert.match(app,/id="resetBtn" type="button" disabled/);
});
