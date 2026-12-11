'use strict';
const { loadAppScripts, seedPreviewSession } = require('./test-support/app-scripts');
const assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom');
function open(employeeId, compact=false){const dom=new JSDOM(fs.readFileSync('index.html','utf8'),{url:'https://fixture.test/design-preview',runScripts:'outside-only'}),w=dom.window;Object.assign(w,{FRESHY_PREVIEW:true,FRESHY_CONFIG:{mode:'demo'},structuredClone,setInterval:()=>0,scrollTo(){},matchMedia:query=>({matches:compact&&query.includes("pointer: coarse"),addEventListener(){}})});if(employeeId==='emp_s2'){w.FRESHY_PREVIEW=false;w.localStorage.setItem('freshywater_session_v1',JSON.stringify({empId:employeeId}));}else seedPreviewSession(w,employeeId);loadAppScripts(w, { loadMain: false });let source=fs.readFileSync('app.js','utf8'),end=source.lastIndexOf('})();');w.eval(source.slice(0,end)+'window.adminUITest={db:()=>DB,edit:openEditAdminDebt,remove:openDeleteAdminDebt,options:openDebtRowOptions,phone:openCustomerPhone};'+source.slice(end));return dom;}
const a=open('emp_admin',true),q=s=>a.window.document.querySelector(s);
q('[data-page="debtorsNai"]').click();
const rowOptions=q('.debt-row-option');
assert(rowOptions&&q('.payOne'));
assert(!q('#pageContent .editAdminDebt')&&!q('#pageContent .deleteAdminDebt'));
assert.equal(q('#exportCsv').closest('details'),q('#debtorReportActions').closest('details'));
assert(!q('.debtor-card details').open);
assert(q('.debtorDocument').closest('details'));
rowOptions.click();
assert(q('#modalBox .editAdminDebt')&&q('#modalBox .deleteAdminDebt'));
q('#modalBox .editAdminDebt').click();
assert(q('#adminDebtDate'));
assert(q('#adminDebt_jugs'));
assert(q('#adminDebtCustomer'));
a.window.closeModal();
assert.equal(a.window.document.activeElement,rowOptions);
rowOptions.click();
q('#modalBox .deleteAdminDebt').click();
assert(q('#adminDeleteReason'));
assert(q('#modalBox').textContent.includes('ไม่กดรับชำระ'));
a.window.closeModal();
q('[data-page="deletedRecovery"]').click();
assert.equal(q('#recoveryPassword').type,'password');
assert(!q('.restoreDeletedDebt'));
q('[data-page="dashboard"]').click();
q('[data-page="deletedRecovery"]').click();
assert(q('#recoveryPassword'));
assert(!q('.restoreDeletedDebt'));
a.window.close();

const desktop=open('emp_admin');
const desktopQuery=selector=>desktop.window.document.querySelector(selector);
for(const page of ['debtorsNai','debtorsOther','debtorsPhu','debtorsDistricts']){
 const menu=desktopQuery('[data-page="'+page+'"]');
 if(!menu)continue;
 menu.click();
 assert(desktopQuery('#pageContent .debt-desktop'));
 assert(!desktopQuery('.debt-secondary-menu'));
 assert(!desktopQuery('.debt-row-option'));
 assert(desktopQuery('#printReportBtn')&&desktopQuery('#emailReportBtn'));
 assert.equal(desktopQuery('#exportCsv').parentElement,desktopQuery('.debt-desktop .page-head .actions'));
}
desktopQuery('[data-page="debtorsNai"]').click();
assert(desktopQuery('.desktopDebtActions .payOne'));
assert(desktopQuery('.dc-head .customerPhoneEdit')&&desktopQuery('.dc-head .debtorDocument'));
desktopQuery('.editAdminDebt').click();
assert(desktopQuery('#adminDebtDate'));
desktop.window.close();
for(const employeeId of ['emp_s1','emp_s2']){
 const staff=open(employeeId),w=staff.window,r=s=>w.document.querySelector(s),db=w.adminUITest.db(),before=JSON.stringify({customers:db.customers,debtors:db.debtors});
 assert(!r('[data-page="deletedRecovery"]'));
 for(const area of ['Nai','Other']){r('[data-page="debtors'+area+'"]').click();assert(!r('.editAdminDebt'));assert(!r('.deleteAdminDebt'));assert(!r('.debt-row-option'));assert(!r('.customerPhoneEdit'));assert(r('.payOne.staffDebtPayment'));assert(r('.payOne').textContent.includes('ชำระแล้ว'));assert(!r('#pageContent').textContent.includes('แก้ไขรายการ'));assert(!r('#pageContent').textContent.includes('ลบรายการ'));
 const id=r('.payOne').dataset.id;w.adminUITest.edit(id);assert(!r('#adminDebtDate'));w.adminUITest.remove(id);assert(!r('#adminDeleteReason'));w.adminUITest.options(id);assert(!r('#modalBox .editAdminDebt'));assert(!r('#modalBox .deleteAdminDebt'));
 // Even injected controls cannot open a correction or deletion form.
 for(const cls of ['debt-row-option','editAdminDebt','deleteAdminDebt']){const button=w.document.createElement('button');button.className=cls;button.dataset.id=id;r('.debtor-cards').append(button);button.click();assert(!r('#adminDebtDate'));assert(!r('#adminDeleteReason'));button.remove();}
 r('[data-page="payments'+area+'"]').click();assert(!r('.editAdminDebt'));assert(!r('.deleteAdminDebt'));
 }
 w.adminUITest.phone(db.customers[0].id);assert(!r('#customerPhoneInput'));assert.equal(JSON.stringify({customers:db.customers,debtors:db.debtors}),before,'Checking staff permissions must not change balances or customers');
 staff.window.close();
}
console.log('Passed: admin-only correction/delete/recovery, staff direct payment on both areas and screen layouts, no edit/delete markup, forged control denial, and unchanged source data.');
