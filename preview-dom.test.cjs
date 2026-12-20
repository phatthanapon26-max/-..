'use strict';
const {JSDOM}=require('jsdom'),fs=require('node:fs'),assert=require('node:assert/strict'),{test}=require('node:test'),path=require('node:path');
test('built desktop and mobile demo assets cannot use injected live-looking database settings',async()=>{
 for(const width of [1440,390]){
  const dom=new JSDOM(fs.readFileSync('dist/index.html','utf8'),{url:'https://preview.invalid/',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window; w.matchMedia=query=>({matches:width<600&&/max-width/.test(query),media:query,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){},dispatchEvent(){return true;}});
  try{
   Object.defineProperty(w,'innerWidth',{value:width,configurable:true});
   w.localStorage.setItem('freshy_acc_original_preview_session_v1',JSON.stringify({empId:'emp_admin',loginAt:new Date().toISOString()}));
   w.localStorage.setItem('freshywater_dbconfig_v1',JSON.stringify({mode:'supabase',supabaseUrl:'https://fake.supabase.co',supabaseKey:'not-real'}));
   let requests=0;w.fetch=async()=>{requests++;throw Error('network forbidden')};
   for(const tag of w.document.querySelectorAll('script[src]')){
    const source=tag.getAttribute('src').split('?')[0].replace(/^\//,'');
    if(source==='vendor/supabase.js'||source==='freshy-app/install.js')continue;
    w.eval(fs.readFileSync(path.join('dist',source),'utf8'));
   }
   assert.equal(w.FRESHY_PREVIEW,true);
   assert.equal(w.FRESHY_CONFIG.mode,'demo');
   assert.equal(w.document.querySelector('#appShell').classList.contains('hidden'),false);
   w.document.querySelector('[data-page="settings"]').click();
   w.document.querySelector('[data-t="system"]').click();
   const resetButton=w.document.querySelector('#resetBtn');assert(resetButton?.disabled);resetButton.click();
   assert.equal(w.document.querySelector('#confirmReset'),null);
   assert.equal(w.document.querySelector('#resetCode'),null);
   assert.equal(requests,0);
   console.log('Built DOM width '+width+': demo loads and reset is blocked; zero fetches.');
  } finally {w.close();}
 }
});
