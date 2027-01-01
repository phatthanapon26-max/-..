'use strict';
(()=>{
const $=id=>document.getElementById(id),newYear='https://acc2570.freshywater.in.th/';
const config=window.FRESHY_CONFIG;let client=null,ledger=null,page=0,token='',documentsLoaded=false,docSequence=0;
const pageSize=40,money=n=>Number(n||0).toLocaleString('th-TH',{maximumFractionDigits:2,minimumFractionDigits:2}),date=v=>{const t=new Date(v);return v&&!isNaN(t)?new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeZone:'Asia/Bangkok'}).format(t):String(v||'–')};
function element(tag,text,cls){const e=document.createElement(tag);e.textContent=text;if(cls)e.className=cls;return e;}
const definitions={
 unpaid:{title:'ลูกหนี้ค้างชำระ',source:'debtors',filter:r=>r.status==='unpaid',cols:[['ชื่อลูกค้า','customerName'],['หมู่บ้าน','village'],['หมู่ที่','moo'],['วันที่ค้าง','debtDate','date'],['ถัง','jugs','num'],['แพ็ค','packs','num'],['ยอดค้าง (บาท)','total','red']]},
 paid:{title:'ประวัติรับชำระ',source:'debtors',filter:r=>r.status==='paid',cols:[['ลูกค้า','customerName'],['หมู่บ้าน','village'],['วันที่ค้าง','debtDate','date'],['วันที่รับ','paidAt','date'],['ยอด (บาท)','total','num'],['สถานะตรวจสอบ','paymentReviewStatus']]},
 customers:{title:'ทะเบียนลูกค้า',source:'customers',cols:[['รหัส','code'],['ชื่อ','name'],['หมู่บ้าน','village'],['หมู่ที่','moo'],['ที่อยู่','address'],['โทรศัพท์','phone']]},
 cashsales:{title:'รายงานขายสด',source:'cashsales',cols:[['ลูกค้า','customerName'],['วันที่','deliveryDate','date'],['ถัง','jugs','num'],['แพ็ค','packs','num'],['เงินถัง','jugAmount','num'],['เงินแพ็ค','packAmount','num']]},
 approvals:{title:'ประวัติอนุมัติ',source:'approvals',cols:[['ลูกค้า','debtorName'],['ประเภท','type'],['สถานะ','status'],['ยอด','amount','num'],['วันที่','ts','date'],['เหตุผล','reason'],['เหตุผลตัดสิน','decisionReason']]},
 documents:{title:'ประวัติเอกสาร',source:'documents',cols:[['เลขเอกสาร','docNo'],['ชื่อเอกสาร','title'],['วันที่ออก','issuedAt','date'],['สถานะ','status']]},
 audit:{title:'ประวัติการแก้ไข',source:'audit',cols:[['วันที่','ts','date'],['ผู้ดำเนินการ','userName'],['รายการ','action'],['รายละเอียด','detail']]}
};
function metric(title,value,red){const box=element('div','','metric'+(red?' red':''));box.append(element('span',title),element('strong',value));return box}
function render(){if(!ledger)return;const def=definitions[$('category').value],q=$('query').value.trim().toLocaleLowerCase('th'),rows=(ledger[def.source]||[]).filter(r=>(!def.filter||def.filter(r))&&(!q||def.cols.some(c=>String(r[c[1]]||'').toLocaleLowerCase('th').includes(q))));page=Math.min(page,Math.max(0,Math.ceil(rows.length/pageSize)-1));$('thead').replaceChildren();const h=element('tr','');for(const c of def.cols)h.append(element('th',c[0]));if(def.source==='documents')h.append(element('th','เอกสาร'));$('thead').append(h);$('tbody').replaceChildren();for(const r of rows.slice(page*pageSize,(page+1)*pageSize)){const tr=element('tr','');for(const [,key,kind] of def.cols){const v=r[key];const label=kind==='date'?date(v):kind==='num'||kind==='red'?money(v):String(v??'–');tr.append(element('td',label,kind==='red'?'num red':kind==='num'?'num':''));}if(def.source==='documents'&&r.id){const td=element('td','');const b=element('button','เปิดอ่าน','secondary');b.onclick=()=>openDocument(r.id);td.append(b);tr.append(td);}$('tbody').append(tr);}$('listState').textContent=def.title+' · '+rows.length.toLocaleString('th-TH')+' รายการ';$('pagination').textContent='หน้า '+(page+1)+' / '+Math.max(1,Math.ceil(rows.length/pageSize));$('prev').disabled=page===0;$('next').disabled=(page+1)*pageSize>=rows.length;}
function show(data,actor){ledger=data;const debts=data.debtors||[],unpaid=debts.filter(r=>r.status==='unpaid'),paid=debts.filter(r=>r.status==='paid');$('summary').replaceChildren(metric('ยอดค้างชำระปี 2569',money(unpaid.reduce((a,r)=>a+Number(r.total||0),0))+' บาท',true),metric('ยอดรับชำระปี 2569',money(paid.reduce((a,r)=>a+Number(r.total||0),0))+' บาท'),metric('จำนวนลูกค้า',(data.customers||[]).length.toLocaleString('th-TH')+' คน'));$('userName').textContent='ผู้ดูแล: '+String(actor.name||'Admin');$('auth').hidden=true;$('viewer').hidden=false;page=0;render();}
async function api(path,options){const r=await fetch(path,{...options,cache:'no-store',headers:{'Content-Type':'application/json',...(options?.headers||{})}}),d=await r.json();if(!r.ok||!d.ok)throw Error(d.error||'ไม่สามารถอ่านข้อมูลได้');return d;}
async function read(t){const d=await api('/api/config-status',{headers:{Authorization:'Bearer '+t}});if(d.actor?.role!=='admin')throw Error('เฉพาะผู้ดูแลระบบเท่านั้น');token=t;show(d.data,d.actor)}
function reset(){if($('backupStatus'))$('backupStatus').textContent='';ledger=null;token='';documentsLoaded=false;docSequence++;$('docViewer').hidden=true;$('docBody').replaceChildren();$('viewer').hidden=true;$('auth').hidden=false;$('summary').replaceChildren();$('thead').replaceChildren();$('tbody').replaceChildren();$('userName').textContent='';}
$('loginForm').addEventListener('submit',async e=>{e.preventDefault();const b=$('loginBtn'),password=$('password').value; $('password').value='';b.disabled=true;$('loginState').textContent='กำลังตรวจสอบสิทธิ์...';try{const d=await api('/api/login',{method:'POST',body:JSON.stringify({identifier:$('identifier').value.trim(),password})});await read(d.access_token);$('loginState').textContent='';}catch(e){reset();$('loginState').textContent=e.message||'เข้าสู่ระบบไม่สำเร็จ';}finally{b.disabled=false;}});
$('logout').onclick=async()=>{reset();if(client)await client.auth.signOut({scope:'local'}).catch(()=>{});$('loginState').textContent='ออกจากคลังบัญชีแล้ว';};$('category').onchange=()=>{page=0;render();if($('category').value==='documents')loadDocuments();};$('query').oninput=()=>{page=0;render()};$('prev').onclick=()=>{page--;render()};$('next').onclick=()=>{page++;render()};$('print').onclick=()=>window.print();
async function loadDocuments(){if(documentsLoaded||!token)return;documentsLoaded=true;const seq=docSequence,auth=token;try{let cursor='',records=[];do{const d=await api('/api/document-history'+(cursor?'?cursor='+encodeURIComponent(cursor):''),{headers:{Authorization:'Bearer '+auth}});if(seq!==docSequence)return;records.push(...(d.records||[]));cursor=d.nextCursor||'';}while(cursor&&records.length<10000);ledger.documents=records;render();}catch(e){if(seq!==docSequence)return;documentsLoaded=false;$('listState').textContent='ไม่สามารถโหลดประวัติเอกสารทั้งหมด: '+e.message;}}
async function openDocument(id){const seq=docSequence;try{const d=await api('/api/document?id='+encodeURIComponent(id),{headers:{Authorization:'Bearer '+token}});if(seq!==docSequence)return;const doc=d.document||{};const body=$('docBody');body.replaceChildren();$('docHeading').textContent=doc.title||'เอกสารเดิม';body.append(element('p','เลขที่ '+(doc.docNo||'–')+' · '+date(doc.issuedAt)));for(const info of (doc.summaries||[]))body.append(element('p',String(info)));for(const t of (doc.tables||[])){const wrap=element('div','','tablewrap'),table=element('table','');const cols=Array.isArray(t.headers)?t.headers:Array.isArray(t.columns)?t.columns:[];if(cols.length){const row=element('tr','');cols.forEach(c=>row.append(element('th',String(c?.label||c))));table.append(row)}for(const r of (t.rows||[])){const row=element('tr','');(Array.isArray(r)?r:Object.values(r||{})).forEach(c=>row.append(element('td',String(c?.text??c??''))));table.append(row)}wrap.append(table);body.append(wrap)}$('docViewer').hidden=false;$('docViewer').scrollIntoView({behavior:'smooth'});}catch(e){$('listState').textContent=e.message;}}
$('closeDoc').onclick=()=>{$('docViewer').hidden=true;$('docBody').replaceChildren();};$('printDoc').onclick=()=>window.print();

let backupBusy=false;
$('downloadBackup').onclick=async()=>{
 if(backupBusy||!token)return;
 const button=$('downloadBackup'),status=$('backupStatus'),auth=token,sequence=docSequence;
 backupBusy=true;button.disabled=true;status.textContent='กำลังอ่านข้อมูลหลักล่าสุดจากฐานข้อมูลเดิม...';
 try{
  const main=await api('/api/config-status?export=1',{headers:{Authorization:'Bearer '+auth}});
  if(sequence!==docSequence)return;
  if(main.schema!==2||!main.data||!Array.isArray(main.data.debtors)||!Array.isArray(main.data.customers))throw Error('ข้อมูลหลักไม่ครบ ไม่ได้สร้างไฟล์สำรอง');
  const snapshot={schema:2,exportedAt:main.exportedAt,data:main.data,rows:[],backupPeriod:'2027-01-01',pending:[],verification:{source:'ACC ปี 2569 — ฐานข้อมูลเดิม ณ เวลาสำรอง',counts:main.counts,scope:'main database; additional rows checked separately',pending:'ไม่ได้ตรวจรายการที่ยังไม่ซิงก์ในอุปกรณ์อื่น'}};
  try{
   const cursors=new Set();let cursor=0;
   do{
    if(cursors.has(cursor)||!Number.isSafeInteger(cursor)||cursor<0)throw Error('ลำดับหน้าสำรองไม่ถูกต้อง');
    cursors.add(cursor);
    status.textContent='กำลังตรวจเอกสารและข้อมูลแยก · '+snapshot.rows.length+' รายการ';
    const pg=await api('/api/backup?cursor='+cursor,{headers:{Authorization:'Bearer '+auth}});
    if(sequence!==docSequence)return;
    if(pg.schema!==2||!Array.isArray(pg.rows))throw Error('ไม่สามารถยืนยันข้อมูลส่วนเพิ่มเติม');
    snapshot.rows.push(...pg.rows);cursor=pg.nextCursor;
   }while(cursor!==null);
   snapshot.scope='ข้อมูลหลักและแถวเสริมที่เซิร์ฟเวอร์อ่านได้ครบทุกหน้า';
   snapshot.verification.additionalRows='complete';
  }catch(e){
   snapshot.scope='ข้อมูลหลัก และเอกสาร QR ที่อ่านได้ก่อนเกิดข้อผิดพลาด';
   snapshot.warning=e.message||'ไม่สามารถอ่านข้อมูลส่วนเพิ่มเติม';
   snapshot.verification.additionalRows='incomplete';
  }
  if(sequence!==docSequence)return;
  const txt=JSON.stringify(snapshot,null,2),filename='freshy-full-backup-2569-'+Date.now()+'.json';
  const url=URL.createObjectURL(new Blob([txt],{type:'application/json'})),a=element('a','');a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),3000);
  status.textContent='เริ่มดาวน์โหลด '+filename+' · ลูกค้า '+main.counts.customers+' คน · ลูกหนี้ '+main.counts.debtors+' รายการ · ข้อมูลแยก '+snapshot.rows.length+' รายการ'+(snapshot.warning?' · คำเตือน: '+snapshot.warning:' · ตรวจครบทุกหน้าที่เซิร์ฟเวอร์อนุญาตให้อ่าน');
 }catch(e){if(sequence===docSequence)status.textContent='ดาวน์โหลดไม่สำเร็จ: '+e.message;}
 finally{backupBusy=false;button.disabled=false;}
};

if(config?.supabaseUrl&&config?.supabaseKey&&window.supabase){try{client=window.supabase.createClient(config.supabaseUrl,config.supabaseKey);client.auth.getSession().then(async({data})=>{if(data.session?.access_token){try{await read(data.session.access_token)}catch{reset();}}}).catch(()=>{});}catch{}}
})();
