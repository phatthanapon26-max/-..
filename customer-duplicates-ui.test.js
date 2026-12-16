'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom');
const {loadAppScripts,seedPreviewSession}=require('./test-support/app-scripts');
function setup(employee='emp_admin'){
 const d=new JSDOM(fs.readFileSync('index.html','utf8'),{url:'https://fixture.test/design-preview',runScripts:'outside-only'}),w=d.window;
 Object.assign(w,{FRESHY_PREVIEW:true,FRESHY_CONFIG:{mode:'demo'},structuredClone,scrollTo(){},setInterval:()=>0,matchMedia:()=>({matches:false,addEventListener(){}})});
 seedPreviewSession(w,employee);loadAppScripts(w,{loadMain:false});
 const source=fs.readFileSync('app.js','utf8'),end=source.lastIndexOf('})();');
 w.eval(source.slice(0,end)+'window.duplicateUiTest={db:()=>DB,render:renderCustomers};'+source.slice(end));
 return {d,w,$:s=>w.document.querySelector(s),db:w.duplicateUiTest.db(),render:w.duplicateUiTest.render};
}
test('both registry views expose archive and restore buttons for admin; archive retains history and offline fails safe',async()=>{
 const {d,w,$,db,render}=setup();
 try{
  const archived=db.customers.find(c=>c.area==='nai'&&db.debtors.some(x=>x.customerId===c.id));assert(archived);
  const history=JSON.stringify(db.debtors),cash=JSON.stringify(db.cashsales);
  archived.duplicateArchive={originalCode:archived.code,keptName:'Fixture',archivedAt:new Date().toISOString(),codeReleased:false};
  render('nai');assert($('#duplicateArchiveTab'));assert(!w.document.querySelector('.customerDuplicateReview[data-cid="'+archived.id+'"]'));
  $('#duplicateArchiveTab').click();const restore=w.document.querySelector('.restoreDuplicateCustomer[data-cid="'+archived.id+'"]');assert(restore);
  assert($('#pageContent').textContent.includes('ดูประวัติการจัดส่งและหนี้'));
  restore.click();assert($('#restoreDuplicatePassword'));assert.equal($('#restoreDuplicatePassword').type,'password');
  $('#restoreDuplicateConfirm').click();assert($('#restoreDuplicateStatus').textContent.includes('รหัสผ่าน'));
  $('#restoreDuplicatePassword').value='fixture';$('#restoreDuplicateConfirm').click();await new Promise(r=>setTimeout(r,30));
  assert($('#restoreDuplicateStatus').textContent.includes('ต้องเชื่อมต่อฐานข้อมูล'));assert(archived.duplicateArchive);
  assert.equal(JSON.stringify(db.debtors),history);assert.equal(JSON.stringify(db.cashsales),cash);
  w.closeModal();$('#duplicateBack').click();
  render('other');assert($('#duplicateArchiveTab'));assert($('.customerDuplicateReview'));
 }finally{d.window.close();}
});
test('staff cannot see archive, restore or duplicate-review buttons in either registry',()=>{
 const {d,$,render}=setup('emp_s1');try{for(const area of ['nai','other']){render(area);assert.equal($('#duplicateArchiveTab'),null);assert.equal($('.restoreDuplicateCustomer'),null);assert.equal($('.customerDuplicateReview'),null);}}finally{d.window.close();}
});
