'use strict';
const C=require('./_lib/core');
const {historyProof}=require('./_lib/customer-history');
module.exports=async(req,res)=>{
 C.noStore(res);
 try{
  if(req.method!=='POST')throw new C.HttpError(405,'ใช้ POST เท่านั้น');
  if(req.headers.origin&&new URL(req.headers.origin).host!==(req.headers['x-forwarded-host']||req.headers.host))throw new C.HttpError(403,'คำขอข้ามเว็บไซต์ถูกปฏิเสธ');
  const current=await C.authenticate(req,true),b=req.body||{};
  if(!['different','archive','restore'].includes(b.action)||typeof b.sourceId!=='string'||!b.sourceId||b.sourceId.length>160)throw new C.HttpError(400,'กรุณาเลือกรายการลูกค้า');
  if(b.action!=='restore'&&(typeof b.keepId!=='string'||!b.keepId||b.sourceId===b.keepId||b.keepId.length>160))throw new C.HttpError(400,'กรุณาเลือกลูกค้าสองรายการ');
  if(typeof b.password!=='string'||!b.password||b.password.length>1024)throw new C.HttpError(400,'กรุณายืนยันรหัสผ่านแอดมิน');
  if(!b.expectedSource||(b.action!=='restore'&&!b.expectedKeep))throw new C.HttpError(400,'กรุณาโหลดข้อมูลลูกค้าอีกครั้ง');
  let token;
  try{
   token=await C.json('/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:C.anon,'Content-Type':'application/json'},body:JSON.stringify({email:current.actor.email,password:b.password})});
   const verified=await C.authenticate({headers:{authorization:'Bearer '+token.access_token}},true);
   if(verified.actor.id!==current.actor.id)throw Error('identity mismatch');
  }catch{throw new C.HttpError(422,'ยืนยันรหัสผ่านแอดมินไม่สำเร็จ');}
  finally{
   if(token?.access_token)try{await C.json('/auth/v1/logout?scope=local',{method:'POST',headers:{apikey:C.anon,Authorization:'Bearer '+token.access_token}});}catch{/* The temporary token is never returned to the browser. */}
  }
  const proof=historyProof(current.data.sentEmails);
  if(proof.length)await C.json('/rest/v1/rpc/freshy_refresh_customer_history_proof',{method:'POST',headers:C.serviceHeaders(),body:JSON.stringify({proof})});
  const result=await C.json('/rest/v1/rpc/freshy_review_customer_duplicate',{method:'POST',headers:C.serviceHeaders(),body:JSON.stringify({
   actor_id:current.actor.id,review_action:b.action,source_id:b.sourceId,keep_id:b.action==='restore'?null:b.keepId,
   expected_source:b.expectedSource,expected_keep:b.action==='restore'?null:b.expectedKeep,expected_revision:String(b.expectedRevision||'')
  })});
  const payload=await C.authenticate(req,true);
  return res.json({ok:true,result,payload});
 }catch(e){return C.fail(res,e);}
};
