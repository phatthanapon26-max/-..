'use strict';
const C=require('./_lib/core'),F=require('../sync');
const keys={
 customers:['id','code','name','area','moo','village','address','phone','createdAt'],
 debtors:['id','customerId','customerName','area','moo','village','debtDate','jugs','packs','jugAmount','packAmount','total','status','paidAt','paymentReviewStatus','createdAt'],
 cashsales:['id','customerId','customerName','customerCode','deliveryDate','jugs','packs','jugAmount','packAmount','village','moo'],
 approvals:['id','debtorName','type','status','amount','ts','decidedAt','reason','decisionReason'],
 audit:['id','ts','userName','action','detail']
};
function pick(row,fields){return Object.fromEntries(fields.filter(k=>row[k]!==undefined).map(k=>[k,row[k]]));}
function archiveData(data){
 const out={};for(const [key,fields] of Object.entries(keys))out[key]=(Array.isArray(data[key])?data[key]:[]).filter(r=>r&&typeof r==='object').map(r=>pick(r,fields));
 out.documents=(Array.isArray(data.sentEmails)?data.sentEmails:[]).filter(r=>r&&(r.document||r.invoice||r.type==='document'||r.type==='invoice-draft')).map(r=>({docNo:String(r.document?.docNo||r.invoice?.docNo||r.docNo||''),title:String(r.document?.title||r.subject||r.type||''),issuedAt:String(r.document?.issuedAt||r.ts||r.createdAt||''),status:String(r.status||'')}));
 return out;
}
module.exports=async(req,res)=>{C.noStore(res);try{if(req.method!=='GET')throw new C.HttpError(423,'ปิดบัญชีปี 2569 แล้ว · ระบบอ่านอย่างเดียว');const p=await C.authenticate(req,true);if(req.query?.export==='1'){const data={};for(const key of F.collections){const value=p.data[key];if(key==='settings'?(!value||typeof value!=='object'||Array.isArray(value)):!Array.isArray(value))throw new C.HttpError(502,'ข้อมูลไม่ครบในหมวด '+key+' · โปรดลองอีกครั้ง');data[key]=value;}const counts=Object.fromEntries(F.collections.filter(k=>k!=='settings').map(k=>[k,data[k].length]));return res.json({ok:true,schema:2,exportedAt:new Date().toISOString(),data,counts});}return res.json({ok:true,actor:{name:p.actor.name,role:p.actor.role},data:archiveData(p.data)});}catch(e){return C.fail(res,e);}};
module.exports.archiveData=archiveData;
