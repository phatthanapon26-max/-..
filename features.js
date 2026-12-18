(function(root){'use strict';
const bangkokFormatter=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function bangkokParts(now=new Date()){const p=Object.fromEntries(bangkokFormatter.formatToParts(now).filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));return {date:p.year+'-'+p.month+'-'+p.day,time:p.hour+':'+p.minute,year:+p.year,month:+p.month,day:+p.day};}
function accessHours(value){if(value==null)return {enabled:false,start:'06:30',end:'19:00',timeZone:'Asia/Bangkok'};if(typeof value!=='object'||Array.isArray(value)||typeof value.enabled!=='boolean'||typeof value.start!=='string'||typeof value.end!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value.start||'')||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value.end||'')||value.start===value.end||value.timeZone!=='Asia/Bangkok')throw Error('กรุณากำหนดเวลาเริ่มและสิ้นสุดให้ถูกต้องและไม่เป็นเวลาเดียวกัน');return {enabled:value.enabled,start:value.start,end:value.end,timeZone:'Asia/Bangkok'};}
function accessWindow(value,role,now=new Date()){if(role==='admin')return {allowed:true,nextChangeMs:null};let policy;try{policy=accessHours(value);}catch{return {allowed:false,nextChangeMs:null};}if(!policy.enabled)return {allowed:true,nextChangeMs:null,policy};const minutes=s=>Number(s.slice(0,2))*60+Number(s.slice(3)),current=minutes(bangkokParts(now).time),start=minutes(policy.start),end=minutes(policy.end);const allowed=start<end?current>=start&&current<end:current>=start||current<end;const target=allowed?end:start,delta=(target-current+1440)%1440;return {allowed,policy,nextChangeMs:delta*60000-(now.getUTCSeconds()*1000+now.getUTCMilliseconds())};}
function latestBackupDate(now=new Date()){const p=bangkokParts(now),c=[];for(let back=0;back<2;back++){const d=new Date(Date.UTC(p.year,p.month-1-back,1)),y=d.getUTCFullYear(),m=d.getUTCMonth()+1,last=new Date(Date.UTC(y,m,0)).getUTCDate();for(const day of [1,15,31]){if(day>last)continue;const s=y+'-'+String(m).padStart(2,'0')+'-'+String(day).padStart(2,'0');if(s<=p.date)c.push(s);}}return c.sort().pop();}
function csvCell(v){let s=String(v??'');if(/^[\s]*[=+@-]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}
function csv(headers,rows){return '\uFEFF'+[headers,...rows].map(r=>r.map(csvCell).join(',')).join('\r\n');}
function villageCode(villages,name){const used=new Set(villages.map(x=>x.code).filter(Boolean));const codes=new Map();let next=1;for(const v of villages){if(v.code){codes.set(v.id,v.code);continue;}while(used.has('V'+String(next).padStart(3,'0')))next++;const code='V'+String(next++).padStart(3,'0');used.add(code);codes.set(v.id,code);}const found=villages.find(x=>String(x.name).trim()===String(name).trim());if(found)return codes.get(found.id);let max=0;for(const code of used){const m=String(code).match(/^V(\d+)$/);if(m)max=Math.max(max,+m[1]);}return 'V'+String(max+1).padStart(3,'0');}
function scheduleTimes(value){const list=(Array.isArray(value)?value:String(value||'').split(',')).map(x=>String(x).trim());if(!list.length||list.length>4||list.some(x=>!/^([01]\d|2[0-3]):[0-5]\d$/.test(x)))throw Error('กำหนดเวลาในรูปแบบ HH:mm ได้ 1–4 รอบ');return [...new Set(list)].sort();}
function shortDocumentNumber(prefix,cryptoApi=root.crypto){const bytes=cryptoApi.getRandomValues(new Uint8Array(8));let value=0n;for(const b of bytes)value=(value<<8n)|BigInt(b);const p=String(prefix||'DOC').trim().replace(/[^A-Za-z0-9]/g,'').slice(0,6).toUpperCase()||'DOC';return p+'-'+value.toString(36).toUpperCase().padStart(13,'0');}
function documentSnapshot(html,docNo,business,author,doc){const el=doc.createElement('div');el.innerHTML=html;const tables=[...el.querySelectorAll('.doc-table')].map(t=>({title:t.querySelector('caption')?.textContent.trim()||'',widths:[...t.querySelectorAll('colgroup col')].map(c=>parseFloat(c.style.width)),alignments:[...t.querySelectorAll('thead tr:last-child th')].map((h,i)=>{const td=t.querySelector('tbody tr')?.children[i];return td?.classList.contains('r')?'right':td?.classList.contains('l')?'left':/ชื่อ|ที่อยู่|รายละเอียด|เหตุการณ์|กิจกรรม/.test(h.textContent)?'left':'center';}),headers:[...t.querySelectorAll('thead tr:last-child th')].map(x=>x.textContent.trim()),rows:[...t.querySelectorAll('tbody tr')].map(r=>[...r.querySelectorAll('td')].flatMap(x=>[x.textContent.trim(),...Array(Math.max(1,Number(x.colSpan)||1)-1).fill('')]))}));const invoiceElement=el.querySelector('[data-invoice]');let invoice;if(invoiceElement){try{invoice=JSON.parse(invoiceElement.dataset.invoice);}catch{}}if(invoice?.version===2){const I=root.FreshyInvoice||(typeof require==='function'?require('./invoice'):null);if(!I)throw Error('โหลดแบบฟอร์มใบแจ้งหนี้ไม่สำเร็จ');const model=I.normalize(invoice);return {schema:1,invoice:model,docNo,title:'ใบแจ้งหนี้',issuedAt:model.issuedAt,business:{...model.issuer},author:{name:author.name,role:author.role},tables:[I.tableData(model)],metadata:'',summaries:['จำนวนเงินที่ต้องชำระ '+I.money(model.total)+' บาท',I.bahtText(model.total)],signatures:[{name:model.template.signerName,role:model.template.signerRole},{name:model.template.receiverName,role:model.template.receiverRole}]};}return {schema:1,invoice,docNo,title:el.querySelector('.report-name')?.textContent.trim()||'รายงานข้อมูล',issuedAt:new Date().toISOString(),business:{name:business.name,address:business.address,phone:business.phone,taxId:business.taxId},author:{name:author.name,role:author.role},tables,metadata:[...el.querySelectorAll('.doc-meta > span')].map(x=>x.textContent.trim()).join(' · ')||el.querySelector('.doc-meta')?.textContent.trim()||'',summaries:[...el.querySelectorAll('.doc-summary')].map(x=>{const copy=x.cloneNode(true);copy.querySelectorAll('br').forEach(br=>br.replaceWith('\n'));return copy.textContent.trim();}),signatures:[...el.querySelectorAll('.sign-box')].map(x=>({name:(x.querySelector('.line')?.textContent.trim()||'').replace(/^\(|\)$/g,'').replace(/^\.+$/,''),role:x.querySelector('.role')?.textContent.trim()||''}))};}
function customerNameCore(name){
 return String(name||'').normalize('NFC').trim().toLowerCase()
  .replace(/^(?:นางสาว|นาง|นาย|คุณ|แม่|พ่อ|ป้า|ลุง|ครู|ด\.ญ\.|ด\.ช\.)\s*/u,'')
  .split(/(?:ข้างบ้าน|ตรงข้าม|หลังบ้าน|หน้าบ้าน|ข้างร้าน|ท้ายซอย)/u)[0]
  .replace(/[\u0e47-\u0e4e]/gu,'').replace(/[^\p{L}\p{N}\p{M}]/gu,'').slice(0,80);
}
function closeCustomerNames(left,right){
 if(!left||!right)return false;
 if(left===right)return true;
 const length=Math.max(left.length,right.length),limit=length>=7?2:1;
 if(Math.min(left.length,right.length)<3||Math.abs(left.length-right.length)>limit)return false;
 let start=0,leftEnd=left.length,rightEnd=right.length;
 while(start<leftEnd&&start<rightEnd&&left[start]===right[start])start++;
 while(leftEnd>start&&rightEnd>start&&left[leftEnd-1]===right[rightEnd-1]){
  leftEnd--;rightEnd--;
 }
 left=left.slice(start,leftEnd);right=right.slice(start,rightEnd);
 if(!left.length||!right.length)return Math.max(left.length,right.length)<=limit;
 if(Math.max(left.length,right.length)<=limit)return true;
 let previous=Array.from({length:right.length+1},(_,i)=>i);
 for(let i=0;i<left.length;i++){
  const row=[i+1];
  for(let j=0;j<right.length;j++)row.push(Math.min(row[j]+1,previous[j+1]+1,previous[j]+(left[i]===right[j]?0:1)));
  if(Math.min(...row)>limit)return false;
  previous=row;
 }
 return previous[right.length]<=limit;
}
function similarNamedCustomers(name,customers){
 const core=customerNameCore(name);
 if(core.length<3)return [];
 return customers.filter(c=>!c.duplicateArchive&&closeCustomerNames(core,customerNameCore(c.name)));
}
function duplicateCustomerMatches(customers,reviews){
 const active=customers.filter(c=>!c.duplicateArchive);
 const byId=new Map(active.map(c=>[c.id,c]));
 const different=new Set(),pairKey=(a,b)=>JSON.stringify([a,b].sort());
 for(const pair of Object.values(reviews||{})){
  if(byId.get(pair.leftId)?.name===pair.leftName&&byId.get(pair.rightId)?.name===pair.rightName)different.add(pairKey(pair.leftId,pair.rightId));
 }
 const names=active.map(c=>customerNameCore(c.name)),matches=new Map();
 const add=(a,b)=>{if(!matches.has(a))matches.set(a,[]);matches.get(a).push(b);};
 for(let i=0;i<active.length;i++)for(let j=i+1;j<active.length;j++){
  if(!closeCustomerNames(names[i],names[j]))continue;
  const a=active[i].id,b=active[j].id;
  if(different.has(pairKey(a,b)))continue;
  add(a,b);add(b,a);
 }
 return matches;
}
const mailbox=/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
function mailRecipients(value){
 const list=[...new Set((Array.isArray(value)?value.join(','):String(value||'')).split(/[,;\n\r\uFF0C\uFF1B]+/).map(x=>x.trim().toLowerCase()).filter(Boolean))];
 if(!list.length||list.length>10||list.some(x=>!mailbox.test(x)))throw Error('กรอกอีเมลผู้รับให้ถูกต้อง สูงสุด 10 ที่อยู่ คั่นด้วยจุลภาค อัฒภาค หรือขึ้นบรรทัดใหม่');
 return list;
}
// Used by the settings form and the authenticated mail service.
function mailProfile(input){
 const provider=input?.provider;
 if(!['gmail','resend','smtp'].includes(provider))throw Error('กรุณาเลือกผู้ให้บริการอีเมล');
 const field=(name,max=254)=>{
  const v=input[name]??'';
  if(typeof v!=='string'||v.length>max||/[\x00-\x1f\x7f]/.test(v))throw Error('ตรวจสอบข้อมูลบัญชีอีเมลผู้ส่ง');
  return v.trim();
 };
 const fromEmail=field('fromEmail');
 if(!mailbox.test(fromEmail))throw Error('กรอกอีเมลผู้ส่งให้ถูกต้อง');
 const smtp=provider==='smtp';
 const smtpHost=smtp?field('smtpHost').toLowerCase():'';
 const smtpPort=smtp?String(input.smtpPort||'587'):'587';
 const smtpUser=smtp?(field('smtpUser')||fromEmail):'';
 if(smtp&&!/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,63}$/.test(smtpHost))throw Error('กรอกชื่อเซิร์ฟเวอร์ SMTP จากผู้ให้บริการ');
 if(smtp&&!['465','587'].includes(smtpPort))throw Error('เลือกพอร์ต 465 หรือ 587');
 return {provider,fromEmail,smtpHost,smtpPort,smtpUser};
}
function mailPassword(provider,raw){
 if(typeof raw!=='string'||!raw.trim()||raw.length>1024||/[\x00-\x1f\x7f]/.test(raw))throw Error('กรอกรหัสส่งอีเมลจากผู้ให้บริการ');
 const key=provider==='gmail'?raw.replace(/\s/g,''):raw.trim();
 if(provider==='gmail'&&!/^[a-zA-Z0-9]{16}$/.test(key))throw Error('Gmail ต้องใช้รหัสผ่านสำหรับแอป 16 ตัวจากบัญชีผู้ส่ง');
 if(provider==='resend'&&!/^re_[A-Za-z0-9_-]+$/.test(key))throw Error('คีย์ Resend ต้องขึ้นต้นด้วย re_ กรุณาตรวจสอบที่มาของคีย์');
 if(provider==='smtp'&&/^re_/.test(key))throw Error('หากเป็นคีย์ Resend ให้เลือกผู้ให้บริการ Resend API');
 return key;
}
const api={bangkokParts,accessHours,accessWindow,latestBackupDate,csv,villageCode,scheduleTimes,shortDocumentNumber,documentSnapshot,duplicateCustomerMatches,similarNamedCustomers,mailProfile,mailPassword,mailRecipients};if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.FreshyFeatures=api;
})(typeof window!=='undefined'?window:globalThis);

