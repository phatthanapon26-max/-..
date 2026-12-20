'use strict';
const C=require('./_lib/core'),mail=require('./_lib/mail');const attempts=new Map();const types=new Set(['login','logout','addDebtor','undo','newcustomer','profile','report','payment','cash']);
const checks=new Map();
module.exports=async(req,res)=>{if(require('../preview-isolation')||process.env.VERCEL_ENV==='preview'){res.setHeader('Cache-Control','no-store');return res.status(503).json({ok:false,error:'Review Preview: external services disabled'});}C.noStore(res);try{
 if(req.method!=='POST')throw new C.HttpError(405,'ใช้ POST');
 const {type,to,subject,html}=req.body||{};
 const checking=type==='verifySettings';
 const payload=await C.authenticate(req,checking),actor=payload.actor;
 let em=payload.data.settings?.email||{};
 if(checking){
  const now=Date.now();
  for(const [id,entry] of checks)if(now-entry.start>=60000)checks.delete(id);
  const entry=checks.get(actor.id)||{start:now,count:0};
  checks.set(actor.id,entry);
  if(++entry.count>5)throw new C.HttpError(429,'ตรวจการเชื่อมต่อถี่เกินไป กรุณารอ 1 นาที');
  const result=await mail.verifySettings(em,req.body.profile,req.body.password);
  return res.json({ok:true,...result});
 }
 if(!em.enabled)throw new C.HttpError(403,'ยังไม่เปิดส่งอีเมล');
 if(!types.has(type)||typeof subject!=='string'||subject.length>250||typeof html!=='string'||html.length>1800000)throw new C.HttpError(400,'ข้อมูลอีเมลไม่ถูกต้อง');const recipients=mail.recipientList(to);const alertKey={undo:'undoRequest'}[type]||type;if(type!=='report'&&em.alerts?.[alertKey]===false)throw new C.HttpError(403,'ปิดแจ้งเตือนประเภทนี้อยู่');
 if(actor.role!=='admin'){if(type==='report'&&!actor.permissions?.canEmail)throw new C.HttpError(403,'ไม่มีสิทธิ์ส่งรายงาน');if(type!=='report'&&recipients.map(x=>x.toLowerCase()).join(',')!==mail.recipientList(em.adminEmail).map(x=>x.toLowerCase()).join(','))throw new C.HttpError(403,'แจ้งเตือนได้เฉพาะอีเมลแอดมิน');if(!process.env.SUPABASE_SERVICE_ROLE_KEY)throw new C.HttpError(409,'ยังส่งจากบัญชีพนักงานไม่ได้ โปรดแจ้งผู้ดูแลระบบ');
  em=(await C.storeRead('settings'))?.value?.email||em;}
 const now=Date.now();for(const [key,v]of attempts)if(now-v.start>60000)attempts.delete(key);const limit=attempts.get(actor.id)||{start:now,count:0};attempts.set(actor.id,limit);if(++limit.count>30)throw new C.HttpError(429,'ส่งถี่เกินไป กรุณารอสักครู่');let body=html,attachments=[];
 if(req.body.format==='formal'){
  if(type!=='report')throw new C.HttpError(400,'รูปแบบ PDF ใช้กับรายงานเท่านั้น');
  let input=req.body.snapshot;if(input?.invoice?.version===2){try{input={...input,invoice:require('../invoice').lockedFromData(input.invoice,payload.data)};}catch(e){throw new C.HttpError(409,e.message);}}const d=require('./document').validate(input);if(d.invoice?.version!==2)d.business={...payload.data.settings.business};d.author={name:actor.name,role:actor.role};if(d.invoice?.version!==2&&d.signatures.length)d.signatures[0].name=actor.name;
  const report=require('./_lib/document-report');const pdf=await report.pdfDocument(d);if(pdf.length>15000000)throw new C.HttpError(413,'ไฟล์รายงานใหญ่เกินไป กรุณาแยกส่งเป็นรายงานย่อย');body=report.notificationHtml(d);attachments=[{filename:d.docNo.replace(/[^A-Za-z0-9_-]/g,'_')+'.pdf',content:pdf,contentType:'application/pdf'}];
 }
 const sent=await mail.send(em,{to:recipients,subject,html:body,attachments});return res.json({ok:true,id:sent.id,attachedPdf:attachments.length>0});
 }catch(e){return C.fail(res,e);}};

