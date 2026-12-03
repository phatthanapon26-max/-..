'use strict';
const { loadAppScripts } = require('./test-support/app-scripts');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{JSDOM}=require('jsdom');
(async()=>{
 const d=new JSDOM(fs.readFileSync('index.html','utf8'),{url:'https://fixture.test/design-preview',runScripts:'outside-only'}),w=d.window;
 w.FRESHY_PREVIEW=true;w.localStorage.setItem('freshy_acc_original_preview_session_v1',JSON.stringify({empId:'emp_admin'}));w.FRESHY_CONFIG={mode:'demo'};w.structuredClone=structuredClone;w.setInterval=()=>0;w.scrollTo=()=>{};w.print=()=>{};w.matchMedia=()=>({matches:false,addEventListener(){}});
 loadAppScripts(w, { loadMain: false });
 let src=fs.readFileSync('app.js','utf8'),end=src.lastIndexOf('})();');src=src.slice(0,end)+'window.reportTest={db:()=>DB,build:buildDebtorReportHtml,invoice:buildDebtorInvoiceHtml,options:openPrintOptions};'+src.slice(end);w.eval(src);
 const db=w.reportTest.db();db.customers=[];db.debtors=[];db.settings.business={name:'โรงน้ำดื่ม เฟรชชี่ วอเตอร์',address:'เอกสารตัวอย่าง ข้อมูลจำลองสำหรับตรวจรูปแบบ',phone:'-',taxId:''};
 for(let i=0;i<90;i++){db.debtors.push({id:'r'+i,customerId:'long',customerName:'ลูกค้าทดสอบรายการครบ',area:'nai',moo:'7',status:'unpaid',debtDate:'2026-10-01',jugs:1,packs:0,jugAmount:20,packAmount:0,total:20});}db.customers.push({id:'long',code:'TEST001'});
 const report=w.reportTest.build('nai','all','combined'),snapshot=w.FreshyFeatures.documentSnapshot(report.html,report.docNo,db.settings.business,{name:'ผู้จัดทำตัวอย่าง',role:'admin'},w.document);
 assert.equal(snapshot.tables.length,1);assert.equal(snapshot.tables[0].headers.length,7,'Repeating customer heading must not enter the stored columns');assert.equal(snapshot.tables[0].rows.length,91);assert.equal(snapshot.tables[0].rows[90][6],'1,800');assert(snapshot.tables[0].title.includes('ลูกค้าทดสอบรายการครบ'));assert.deepEqual(Array.from(snapshot.signatures,s=>s.role),['ผู้จัดทำข้อมูล','พนักงานส่งน้ำ']);
 const originalCustomers=db.customers,originalDebtors=db.debtors;
 db.customers=[{id:'invoice-customer',code:'C001',address:'99 หมู่ที่ 7 บ้านตัวอย่าง',phone:'0812345678'},{id:'different',code:'C002'}];
 db.debtors=[{id:'i1',customerId:'invoice-customer',customerName:'ลูกค้าทดสอบใบแจ้งหนี้',area:'other',village:'บ้านตัวอย่าง',status:'unpaid',debtDate:'2026-10-01',jugs:2,packs:1,jugAmount:30,packAmount:25,total:55},{id:'i2',customerId:'invoice-customer',customerName:'ลูกค้าทดสอบใบแจ้งหนี้',area:'other',village:'บ้านตัวอย่าง',status:'unpaid',debtDate:'2026-10-08',jugs:1,packs:0,jugAmount:15,packAmount:0,total:20},{id:'paid',customerId:'invoice-customer',area:'other',status:'paid',total:999},{id:'other',customerId:'different',area:'other',status:'unpaid',total:888}];
 const before=JSON.stringify({customers:db.customers,debtors:db.debtors}),invoice=w.reportTest.invoice('other','invoice-customer',{dueDate:'2026-11-01',note:'ติดต่อก่อนชำระ <script>alert(1)</script>'});
 const invoiceSnapshot=w.FreshyFeatures.documentSnapshot(invoice.html,invoice.docNo,db.settings.business,{name:'ผู้จัดทำตัวอย่าง',role:'admin'},w.document),validated=require('./api/document').validate(invoiceSnapshot);
 assert.equal(validated.title,'ใบแจ้งหนี้');assert.match(validated.docNo,/^INV-\d{8}$/);assert.equal(validated.invoice.customerTaxId,'-');assert(!invoice.html.includes('รหัสลูกค้า C001')); assert.equal(validated.invoice.phone,'0812345678');assert.equal(validated.invoice.dueDate,'2026-11-01');assert(invoice.html.includes('01/11/2569')); assert.equal(validated.tables[0].headers.length,6);assert.equal(validated.tables[0].rows.length,4);assert(validated.summaries[0].includes('75.00'));assert(validated.tables[0].rows.some(r=>r[1].startsWith('ส่วนต่างตามยอดที่บันทึก')&&r[5]==='5.00'));assert.equal(validated.signatures.length,2);assert(!invoice.html.includes('<script>'));assert.equal(JSON.stringify({customers:db.customers,debtors:db.debtors}),before,'Issuing an invoice must not mutate source records');assert.throws(()=>w.reportTest.invoice('other',''),/เลือกลูกค้า/);assert.throws(()=>w.reportTest.invoice('nai','invoice-customer'),/ไม่พบ/);
 w.reportTest.options('other','invoice-customer');assert.equal(w.document.querySelector('#po_customer').value,'invoice-customer');w.document.querySelector('#po_type').value='invoice';w.document.querySelector('#po_type').dispatchEvent(new w.Event('change'));assert(w.document.querySelector('#po_report_fields').hidden);assert(!w.document.querySelector('#po_invoice_fields').hidden);
 db.customers=originalCustomers;db.debtors=originalDebtors;
 const out=process.env.REPORT_LAYOUT_OUTPUT_DIR;if(out){fs.mkdirSync(out,{recursive:true});const css=[...w.document.querySelectorAll('style')].map(e=>e.textContent).join('\n')+'\n'+['ui.css','modern.css','report.css'].map(f=>fs.readFileSync(f,'utf8')).join('\n');
 const full=html=>'<!doctype html><html lang="th"><head><meta charset="utf-8"><style>'+css+'</style></head><body><div id="appShell"><p>APP CHROME MUST NOT PRINT</p></div><main id="printArea" class="print-area"><div class="doc-page">'+html+'</div></main></body></html>';
 fs.writeFileSync(path.join(out,'long-customer.html'),full(report.html));
 fs.writeFileSync(path.join(out,'invoice.html'),full(invoice.html));fs.writeFileSync(path.join(out,'invoice-server.pdf'),await require('./api/_lib/document-report').pdfDocument(validated));
 db.customers=[];db.debtors=[];for(let c=1;c<=12;c++){db.customers.push({id:'c'+c,code:'TEST'+String(c).padStart(3,'0')});for(let i=0;i<5;i++)db.debtors.push({id:c+'-'+i,customerId:'c'+c,customerName:'ลูกค้าตัวอย่าง '+String(c).padStart(2,'0'),area:'nai',moo:c<=6?'7':'16',status:'unpaid',debtDate:'2026-10-01',jugs:1,packs:0,jugAmount:20,packAmount:0,total:20});}
 const grouped=w.reportTest.build('nai','all','combined');fs.writeFileSync(path.join(out,'grouped-customers.html'),full(grouped.html));
 fs.writeFileSync(path.join(out,'server-customer.pdf'),await require('./api/_lib/document-report').pdfDocument(snapshot));
 }
 d.window.close();console.log('Passed: full 90-row customer report, repeated heading, exact stored columns/subtotal, two signature roles, individual invoices, exact original balances, safe stored buyer fields, and document selector.');
})().catch(e=>{console.error(e);process.exitCode=1;});


