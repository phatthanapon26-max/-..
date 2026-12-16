'use strict';
const crypto=require('node:crypto');
/* The plaintext is used only by the trusted server to prove the existing
 * encrypted archive's exact identity to PostgreSQL. No proof is returned
 * to the client; unknown or corrupt archives must remain fail-closed. */
function historyProof(archives,secret=process.env.FRESHY_RECOVERY_SECRET){
 if(!secret||!Array.isArray(archives))return [];
 const key=crypto.createHash('sha256').update(secret).digest();
 return archives.flatMap(row=>{
  if(row?.type!=='deleted-debt'||typeof row.id!=='string'||!row.encrypted)return [];
  try{
   const e=row.encrypted;if(e.v!==1)throw Error();
   const cipher=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(e.iv,'base64'));
   cipher.setAAD(Buffer.from(row.id));cipher.setAuthTag(Buffer.from(e.tag,'base64'));
   const {record}=JSON.parse(Buffer.concat([cipher.update(Buffer.from(e.data,'base64')),cipher.final()]).toString('utf8'));
   if(!record||typeof record.id!=='string'||record.id!==row.originalId||
      !(typeof record.customerId==='string'&&record.customerId||typeof record.customerCode==='string'&&record.customerCode))return [];
   return [{archiveId:row.id,encrypted:e,record}];
  }catch{return [];}
 });
}
module.exports={historyProof};
