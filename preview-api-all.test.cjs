'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
test('all ACC API entrypoints fail closed before using any live credential',async()=>{
 process.env.SUPABASE_URL='https://example.invalid';process.env.SUPABASE_ANON_KEY='synthetic';process.env.SUPABASE_SERVICE_ROLE_KEY='synthetic';process.env.CRON_SECRET='synthetic';process.env.ACC_ADMIN_EMAIL='admin@example.invalid';process.env.FRESHY_MAIL_ENCRYPTION_KEY='synthetic';
 let requests=0;global.fetch=async()=>{requests++;throw Error('External network forbidden')};
 const names=fs.readdirSync('api').filter(f=>f.endsWith('.js')).sort();
 assert.equal(names.length,12);
 for(const name of names){const handler=require('./api/'+name);
   for(const method of ['GET','POST','DELETE']){
    const res={statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v},status(n){this.statusCode=n;return this},json(body){this.body=body;return this}};
    await handler({method,headers:{authorization:'Bearer synthetic','x-cron-secret':'synthetic'},query:{signatures:'1',action:'invoice-draft'},body:{}},res);
    assert.equal(res.statusCode,503,name+' '+method);
    assert.equal(res.headers['Cache-Control'],'no-store');
    assert.equal(res.body.ok,false);
   }
 }
 assert.equal(requests,0);console.log('12 routes × 3 HTTP methods refused; 0 requests to external services.');
});
test('Preview has no cron and only same-origin browser connections',()=>{
 const config=require('./vercel.json'); assert.deepEqual(config.crons,[]);
 const csp=config.headers.flatMap(x=>x.headers).find(x=>x.key==='Content-Security-Policy').value;assert.match(csp,/connect-src 'self'/);
});
