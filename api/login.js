'use strict';
const {createHash}=require('node:crypto');
const C=require('./_lib/core');

const jsonHeaders=()=>({apikey:C.anon,Authorization:'Bearer '+C.anon,'Content-Type':'application/json'});
const invalidCredentials=()=>new C.HttpError(401,'ข้อมูลเข้าสู่ระบบหรือรหัสผ่านไม่ถูกต้อง');

async function signInWithEmail(email,password){
 let session;
 try{
  session=await C.json('/auth/v1/token?grant_type=password',{
   method:'POST',headers:jsonHeaders(),body:JSON.stringify({email,password})
  });
 }catch(error){
  if([400,401,403,422].includes(error.status))throw invalidCredentials();
  throw error;
 }
 if(!session?.access_token||!session.refresh_token)throw new C.HttpError(502,'ระบบเข้าสู่ระบบยังไม่พร้อม');
 return session;
}

async function verifyMember(session,employeeId){
 const path=employeeId?'/rest/v1/rpc/freshy_read':'/rest/v1/rpc/freshy_access_status';
 try{
  const result=await C.json(path,{
   method:'POST',headers:{...jsonHeaders(),Authorization:'Bearer '+session.access_token},body:'{}'
  });
  if(employeeId?result?.actor?.id!==employeeId:typeof result?.allowed!=='boolean')throw invalidCredentials();
 }catch(error){
  if([401,403].includes(error.status))throw invalidCredentials();
  throw error;
 }
 return session;
}

async function signInWithIdentifier(identifier,password){
 if(identifier.includes('@')){
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier))throw invalidCredentials();
  return verifyMember(await signInWithEmail(identifier.toLowerCase(),password));
 }
 if(identifier.length<=80){
  try{
   return await C.json('/functions/v1/freshy-access',{
    method:'POST',headers:jsonHeaders(),body:JSON.stringify({action:'login',code:identifier,password})
   });
  }catch(error){if(error.status!==401)throw error;}
 }
 const adminEmail=C.config.adminEmail;
 const adminCode=process.env.ACC_ADMIN_EMPLOYEE_CODE;
 const matchesAdminCode=Boolean(adminCode&&identifier===adminCode);
 if(adminEmail&&(matchesAdminCode||/^emp_[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(identifier))){
  const session=await signInWithEmail(adminEmail,password);
  return verifyMember(session,matchesAdminCode?null:identifier);
 }
 // Account creation in freshy-access derives the managed Auth address from the registry ID.
 const hash=createHash('sha256').update(identifier).digest('hex');
 return verifyMember(await signInWithEmail('employee.'+hash+'@employees.freshywater.in.th',password));
}

module.exports=async(req,res)=>{if(require('../preview-isolation')||process.env.VERCEL_ENV==='preview'){res.setHeader('Cache-Control','no-store');return res.status(503).json({ok:false,error:'Review Preview: external services disabled'});}
 C.noStore(res);
 try{
  if(req.method!=='POST')throw new C.HttpError(405,'ใช้ POST');
  const {identifier:provided,code,password}=req.body||{};
  const identifier=typeof (provided??code)==='string'?(provided??code).trim():'';
  if(!identifier||identifier.length>254||typeof password!=='string'||!password||password.length>1024){
   throw new C.HttpError(400,'กรอกข้อมูลเข้าสู่ระบบและรหัสผ่าน');
  }
  const session=await signInWithIdentifier(identifier,password);
  if(!session?.access_token||!session.refresh_token)throw new C.HttpError(502,'ระบบเข้าสู่ระบบยังไม่พร้อม');
  return res.json({ok:true,access_token:session.access_token,refresh_token:session.refresh_token});
 }catch(error){return C.fail(res,error);}
};
