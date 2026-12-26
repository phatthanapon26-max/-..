/* ============================================================
   ระบบจัดการลูกหนี้ โรงน้ำดื่ม เฟรชชี่ วอเตอร์ — app.js
   - ฐานข้อมูล: Supabase Auth + protected RPC หรือโหมดสาธิต localStorage
   - realtime broadcast, แยกจ่ายแล้ว/ค้างชำระ, แยกบ้านนาไฮ/บ้านอื่น
   ============================================================ */
(function(){
'use strict';
const legacyQrCustomer=!window.FRESHY_PREVIEW&&new URLSearchParams(location.search).get('qr');

/* New workflows deliberately keep the original database and pending queue. */
let dashboardDays=7,notificationHistory=[],adminScheduleTimer=null,backupBusy=false,backupFolder=null,backupFolderLoaded=false,lastScheduledAttempt=0;
// Lucide retains its source attribute on generated SVGs; render only new placeholders.
function renderIcons(){
 labelMobileTables();
 markWriteControls();
 if(!window.lucide||!document.querySelector('i[data-lucide]'))return;
 document.querySelectorAll('svg[data-lucide]').forEach(icon=>icon.removeAttribute('data-lucide'));
 lucide.createIcons();
}
function labelMobileTables() {
  document.querySelectorAll('#pageContent .tbl-wrap table.tbl:not([data-mobile-table])').forEach(table => {
    if (table.closest('.doc-page') || table.tHead?.rows.length !== 1) return;
    const headers = [...table.tHead.rows[0].cells];
    const bodyRows = [...table.tBodies].flatMap(body => [...body.rows]);
    if (!headers.length || headers.some(cell => cell.colSpan !== 1) || bodyRows.some(row =>
      row.cells.length !== headers.length || [...row.cells].some(cell => cell.colSpan !== 1)
    )) return;
    bodyRows.forEach(row => [...row.cells].forEach((cell,index) => cell.dataset.mobileLabel = headers[index].textContent.trim()));
    table.dataset.mobileTable = '';
  });
}
function bindSearch(input,onValue,render){
 let timer,composing=false;
 const queueSearch=()=>{
  onValue(input.value.trim());clearTimeout(timer);
  timer=setTimeout(()=>{
   if(!input.isConnected)return;
   const focus=document.activeElement===input,start=input.selectionStart,end=input.selectionEnd;
   render();
   const next=document.getElementById(input.id);
   if(focus&&next&&next!==input){next.focus({preventScroll:true});if(Number.isInteger(start))next.setSelectionRange(start,end);}
  },65);
 };
 input.addEventListener('compositionstart',()=>{
  composing=true;
  clearTimeout(timer);
 });
 input.addEventListener('compositionend',()=>{
  composing=false;
  queueSearch();
 });
 input.addEventListener('input',event=>{
  if(!composing&&!event.isComposing)queueSearch();
 });
}
function localQr(url){const qr=qrcode(0,'M');qr.addData(url);qr.make();return 'data:image/svg+xml;base64,'+btoa(qr.createSvgTag({cellSize:3,margin:12,scalable:true}));}
async function apiRequest(path,options={}){
 if(!authIdentity)throw Error('กรุณาเข้าสู่ระบบออนไลน์');
 const writes=!['GET','HEAD'].includes((options.method||'GET').toUpperCase());
 if(writes)requireWritable();
 try{
  const {data,error}=await authFor(supaCfg()).auth.getSession();
  if(error)throw error;
  if(!data.session)throw Object.assign(Error('เซสชันหมดอายุ'),{status:401});
  if(writes)requireWritable();
  const response=await fetch(path,{...options,headers:{'Content-Type':'application/json',Authorization:'Bearer '+data.session.access_token,...options.headers},signal:AbortSignal.timeout(28000)});
  const result=await response.json().catch(()=>null);
  if(!response.ok||!result?.ok)throw Object.assign(Error(result?.error||'ดำเนินการไม่สำเร็จ'),{status:response.status});
  return result;
 }catch(error){observeWriteFailure(error);throw error;}
}
async function persistDocument(html,docNo,privateOnly=false){
 if(authIdentity&&!(await flushOnline()))throw Error('ยังมีข้อมูลรอส่ง กรุณาซิงก์ให้สำเร็จก่อนออก QR');
 const snapshot=FreshyFeatures.documentSnapshot(html,docNo,DB.settings.business,me(),document);if(!authIdentity){if(DB.settings.db.mode!=='demo')throw Error('กรุณาเข้าสู่ระบบก่อนออกเอกสาร');const id=crypto.randomUUID().replaceAll('-','').padEnd(64,'0');DB.sentEmails.unshift({id:'document:'+id,type:'document',createdBy:me().id,ts:snapshot.issuedAt,document:snapshot});dbSave();if(snapshot.invoice?.version===2)invoiceIssued.loaded=false;return null;}const result=await apiRequest('/api/document',{method:'POST',body:JSON.stringify({snapshot,private:privateOnly})});
 if(snapshot.invoice?.version===2)invoiceIssued.loaded=false;
 return location.origin+'/document?id='+result.id+(result.access==='private'?'&access=private':'');
}
async function preparePrint(html,docNo,showQr){
 if(html.includes('data-invoice='))showQr=false;
 if(showQr===undefined){openModal('<div class="modal-head"><h3>ตัวเลือกเอกสาร A4</h3><button class="x" onclick="closeModal()">×</button></div><div class="modal-body"><p>เอกสารพื้นขาว ตัวอักษรดำ พร้อมเลขอ้างอิงและช่องลงนาม</p><label class="perm-item"><input id="printDocumentQr" type="checkbox" checked> แสดง QR เอกสารตรงมุมบนขวา</label><p class="help-text">QR เปิดเอกสารฉบับนี้ตามสิทธิ์บัญชี ผู้สแกนต้องเข้าสู่ระบบ</p></div><div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button><button id="confirmDocumentPrint" class="btn btn-primary">พิมพ์ / บันทึก PDF</button></div>');$('#confirmDocumentPrint').onclick=()=>preparePrint(html,docNo,$('#printDocumentQr').checked);return;}
 const button=$('#confirmDocumentPrint')||$('#doPrint');if(button){button.disabled=true;button.textContent='กำลังเตรียมเอกสาร…';}
 try{const qrUrl=await persistDocument(html,docNo,!showQr);$('#printArea').innerHTML='<div class="doc-page">'+html+'</div>';
 if(showQr&&qrUrl){const control=$('#printArea .doc-control');const img=document.createElement('img');img.src=localQr(qrUrl);img.className='document-qr';img.alt='QR เอกสาร '+docNo;control.prepend(img);}
 closeModal();const previousTitle=document.title;document.title=docNo+' '+DB.settings.business.name;window.addEventListener('afterprint',()=>{document.title=previousTitle;},{once:true});if(document.fonts)await document.fonts.ready;await Promise.all([...$('#printArea').querySelectorAll('img')].map(img=>img.complete?Promise.resolve():new Promise(resolve=>{img.onload=resolve;img.onerror=resolve;setTimeout(resolve,5000);})));window.print();
 }catch(e){if(button&&button.isConnected){button.disabled=false;button.textContent='ลองเตรียมเอกสารอีกครั้ง';}toast(e.message,'error');}
}
async function ensureVillage(name, district = '') {
  const existing = FreshyDistricts.findVillage(DB.villages, name);
  const code = existing?.code || FreshyFeatures.villageCode(DB.villages, existing?.name || name);
  if (existing) {
    const patch = {};
    if (!existing.code && isAdmin()) patch.code = code;
    if (district && !districtOf(existing.name)) {
      if (authIdentity && !isAdmin()) {
        const result = await apiRequest('/api/village', { method:'POST', body:JSON.stringify({ name:existing.name, district }) });
        await supabaseFetch();
        return result.village;
      }
      patch.district = district;
    }
    if (Object.keys(patch).length) {
      dbUpdate('villages', existing.id, patch);
      if (authIdentity && !(await flushOnline())) throw Error('ข้อมูลหมู่บ้านยังรอส่ง กรุณาตรวจสถานะฐานข้อมูล');
    }
    return { ...existing, ...patch, code };
  }
  if (isAdmin() || !authIdentity) {
    const row = dbAdd('villages', { name, code, ...(district ? { district } : {}), createdBy: me().id });
    if (authIdentity && !(await flushOnline())) throw Error('ข้อมูลหมู่บ้านยังรอส่ง กรุณาตรวจฐานข้อมูลก่อนบันทึกลูกหนี้');
    return row;
  }
  const result = await apiRequest('/api/village', { method:'POST', body:JSON.stringify({ name, district }) });
  await supabaseFetch();
  return result.village;
}
function attachCsv(){
 const pages=[...Object.keys(DEBT_REGIONS),'customersNai','customersOther',...Object.keys(PAYMENT_REGIONS),'cashsales'];if(!pages.includes(currentPage)||$('#exportCsv'))return;
 const target=$('#debtorReportActions')||$('#pageContent .actions')||$('#pageContent .page-head');if(!target)return;const button=document.createElement('button');button.type='button';button.id='exportCsv';button.className='btn btn-ghost btn-sm csv-btn';button.textContent='ส่งออก CSV';target.append(button);
 button.onclick=()=>{const area=currentPage.endsWith('Nai')?'nai':'other',region=DEBT_REGIONS[currentPage];let headers,rows;
 if(currentPage.startsWith('customers')){const data=visibleCustomers(area,customerCreditLookup());headers=['รหัสลูกค้า','ชื่อลูกค้า','หมู่ที่','หมู่บ้าน','รหัสหมู่บ้าน','ที่อยู่','วันที่บันทึก'];rows=data.map(x=>[x.code,x.name,x.moo,x.village,x.villageCode,x.address,x.createdAt]);}
 else if(currentPage==='cashsales'){const data=scopeRows(DB.cashsales).filter(x=>x.deliveryDate===cashDateFilter);headers=['รหัสลูกค้า','ชื่อลูกค้า','วันที่ส่ง','หมู่ที่','หมู่บ้าน','ถัง','แพ็ค','เงินถัง','เงินแพ็ค','ยอดรวม'];rows=data.map(x=>[x.customerCode,x.customerName,x.deliveryDate,x.moo,x.village,x.jugs,x.packs,x.jugAmount,x.packAmount,Number(x.jugAmount||0)+Number(x.packAmount||0)]);}
 else{const paid=currentPage.startsWith('payments');let data=paid?visiblePayments(PAYMENT_REGIONS[currentPage]):scopeRows(DB.debtors).filter(x=>inDebtRegion(x,region)&&x.status==='unpaid');if(!paid&&debtorSearch)data=data.filter(x=>matchesDebtSearch(x,debtorSearch));if(region&&debtorFilter[region]!=='all')data=data.filter(x=>villageFilterMatches(x,region,debtorFilter[region]));const customers=new Map(DB.customers.map(x=>[x.id,x]));headers=['รหัสลูกค้า','ชื่อลูกหนี้','วันที่ค้าง','หมู่ที่','หมู่บ้าน','รหัสหมู่บ้าน','ถัง','แพ็ค','เงินถัง','เงินแพ็ค','ยอดรวม','สถานะ','วันที่รับชำระ'];rows=data.map(x=>[customerRegistrationCode(customers.get(x.customerId)),x.customerName,x.debtDate,x.moo,x.village,x.villageCode,x.jugs,x.packs,x.jugAmount,x.packAmount,x.total,paid?FreshyPayments.label(x):'ค้างชำระ',x.paidAt||'']);}
 const blob=new Blob([FreshyFeatures.csv(headers,rows)],{type:'text/csv;charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='freshy-'+currentPage+'-'+todayStr()+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast('เริ่มดาวน์โหลด CSV '+rows.length+' รายการ','info');};
}
function useDeviceLogin() {
  return Boolean(window.FRESHY_CONFIG?.employeeDeviceBinding || window.FRESHY_PREVIEW);
}
async function loginByIdentifier(){
 const identifier=$('#legacyEmployeeCode').value.trim(),password=$('#legacyPassword').value;
 if(!identifier)throw Error('กรุณากรอกรหัสพนักงาน ID หรืออีเมล');
 if(!password)throw Error('กรุณากรอกรหัสผ่าน');
 const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identifier,password}),signal:AbortSignal.timeout(45000)});
 if(r.status===429)throw Error('มีการลองเข้าสู่ระบบหลายครั้ง กรุณารอสักครู่แล้วลองใหม่');
 const j=await r.json().catch(()=>null);
 if(!r.ok||!j?.ok)throw Error(j?.error||'ระบบเข้าสู่ระบบยังไม่พร้อม กรุณาลองอีกครั้ง');
 const {error}=await authFor(supaCfg()).auth.setSession({access_token:j.access_token,refresh_token:j.refresh_token});if(error)throw error;await resumeOnline();
}
const PREVIEW_AUTH_RETENTION = 30 * 24 * 60 * 60 * 1000;
const PREVIEW_PASSWORD_VERIFIER = 'b8a825b7071fa22af3d86a8e4f4df0d6375303e02f0dbf2d0e16dcf34fce0915';
let boundLoginReady = false;
let loginAccountRequest = 0;

function previewLoginAccount() {
  const role = new URLSearchParams(location.search).get('preview');
  const id = role === 'staff' ? 'emp_s1' : 'emp_admin';
  return DB.employees.find(employee => employee.id === id && !['disabled','suspended','pending'].includes(employee.status));
}

async function checkPreviewPassword(password) {
  const bytes = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', bytes.encode(password), 'PBKDF2', false, ['deriveBits']);
  const hash = await crypto.subtle.deriveBits({
    name:'PBKDF2', hash:'SHA-256', salt:bytes.encode('freshy-acc-preview-v2'), iterations:600000
  }, base, 256);
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2,'0')).join('') === PREVIEW_PASSWORD_VERIFIER;
}

function prunePreviewAuthAudit() {
  if (!window.FRESHY_PREVIEW) return;
  const cutoff = Date.now() - PREVIEW_AUTH_RETENTION;
  DB.audit = DB.audit.filter(event => event.kind !== 'preview-sign-in' || Date.parse(event.ts) >= cutoff);
}

function previewAuthAudit(action, account) {
  if (!window.FRESHY_PREVIEW) return;
  prunePreviewAuthAudit();
  dbAdd('audit', { kind:'preview-sign-in', ts:new Date().toISOString(), userId:account?.id || '', action });
}

function showBoundLoginAccount(name, message = '') {
  boundLoginReady = Boolean(name);
  $('#loginAccountName').value = name || '';
  $('#loginAccountName').placeholder = name ? '' : 'ยังไม่พบบัญชีบนอุปกรณ์นี้';
  $('#loginAccountStatus').textContent = message;
  $('#loginPassword').disabled = !boundLoginReady;
  $('#revealDemoCode').disabled = !boundLoginReady;
  $('#loginBtn').disabled = !boundLoginReady;
}

async function loadBoundLoginAccount() {
  const request = ++loginAccountRequest;
  showBoundLoginAccount('', 'กำลังตรวจสอบบัญชีบนอุปกรณ์นี้…');
  try {
    const response = await fetch('/api/auth/device', {
      credentials:'same-origin', cache:'no-store', redirect:'error', signal:AbortSignal.timeout(8000)
    });
    if (request !== loginAccountRequest) return;
    if (response.status === 401 || response.status === 404) {
      showBoundLoginAccount('', 'ติดต่อผู้ดูแลเพื่อผูกบัญชีกับอุปกรณ์นี้');
      return;
    }
    if (!response.ok) throw Error('ตรวจสอบบัญชีไม่สำเร็จ');
    const { displayName } = await response.json();
    if (request !== loginAccountRequest) return;
    if (typeof displayName !== 'string' || !displayName.trim()) throw Error('ไม่พบชื่อบัญชี');
    showBoundLoginAccount(displayName.trim().slice(0,120));
  } catch {
    if (request === loginAccountRequest) showBoundLoginAccount('', 'ตรวจสอบบัญชีไม่สำเร็จ กรุณาโหลดหน้าใหม่');
  }
}

async function loginWithBoundAccount(password) {
  const response = await fetch('/api/auth/device/login', {
    method:'POST', headers:{'Content-Type':'application/json'}, credentials:'same-origin', cache:'no-store',
    redirect:'error', body:JSON.stringify({ password }), signal:AbortSignal.timeout(25000)
  });
  if (response.status === 429) throw Error('ลองเข้าสู่ระบบหลายครั้ง กรุณารอสักครู่แล้วลองใหม่');
  if (response.status === 401 || response.status === 403) throw Error('เข้าสู่ระบบไม่สำเร็จ กรุณาตรวจสอบรหัสผ่าน');
  if (!response.ok) throw Error('ระบบเข้าสู่ระบบยังไม่พร้อม กรุณาลองอีกครั้ง');
  const { access_token, refresh_token } = await response.json();
  const { error } = await authFor(supaCfg()).auth.setSession({ access_token, refresh_token });
  if (error) throw Error('ยืนยันบัญชีไม่สำเร็จ กรุณาลองอีกครั้ง');
  await resumeOnline();
}
function attachSettingsFeatures(){
 if(isAdmin()&&authIdentity&&['email','system'].includes(settingTab)){const note=document.createElement('p');note.className='help-text';note.id='serverFeaturesStatus';$('#pageContent .panel-body')?.append(note);note.textContent='กำลังตรวจความพร้อมของเซิร์ฟเวอร์…';apiRequest('/api/config-status').then(s=>{if(!note.isConnected)return;if(settingTab==='email'){
   note.textContent=[
    s.mailStorage?'พร้อมเก็บรหัสใหม่แบบเข้ารหัส':'ยังตั้งรหัสใหม่ไม่ได้ โปรดแจ้งผู้ดูแลเซิร์ฟเวอร์',
    s.staffMail?'พร้อมส่งการแจ้งเตือนจากบัญชีพนักงาน':'ยังส่งแจ้งเตือนจากบัญชีพนักงานไม่ได้',
    s.backgroundSchedule?'ตั้งเวลาส่งได้แม้ปิดเว็บ':s.staffMail?'รายงานตามเวลาต้องเปิดเว็บด้วยบัญชีแอดมิน':'ยังส่งรายงานตามเวลาไม่ได้ แอดมินกดส่งรายงานเองได้'
   ].join(' · ');
   const schedule=$('#em_reports');
   if(schedule&&!s.staffMail){
    const hint=document.createElement('p');
    hint.className='help-text full';
    hint.textContent='การตั้งเวลายังไม่ทำงานจนกว่าผู้ดูแลจะเชื่อมต่อบริการฝั่งเซิร์ฟเวอร์';
    schedule.closest('.form-grid')?.append(hint);
   }
   return;
  }
  note.textContent=(s.documentStorage?'QR เอกสารพร้อมใช้งานผ่านฐานข้อมูลเดิม':'กำลังรออัปเดตส่วนเก็บเอกสาร QR')+' · '+(s.backgroundSchedule?'รายงานเบื้องหลังพร้อมใช้งาน':'รายงานขณะปิดเว็บยังรอการเชื่อมต่อฝั่งเซิร์ฟเวอร์');}).catch(e=>{if(note.isConnected)note.textContent=e.message;});}
 const file=$('#profileFile');if(file)file.onchange=async()=>{const selected=file.files[0];if(!selected)return;if(!['image/jpeg','image/png','image/webp'].includes(selected.type)||selected.size>5*1024*1024){toast('เลือกรูป JPG / PNG / WebP ไม่เกิน 5 MB','error');file.value='';return;}const save=$('#saveProfile');save.disabled=true;try{const image=await createImageBitmap(selected);const canvas=document.createElement('canvas');canvas.width=canvas.height=256;const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,256,256);const size=Math.min(image.width,image.height);ctx.drawImage(image,(image.width-size)/2,(image.height-size)/2,size,size,0,0,256,256);image.close();$('#s_avatar').value=canvas.toDataURL('image/jpeg',.85);$('#profilePreview').src=$('#s_avatar').value;$('#profilePreview').hidden=false;}catch{toast('อ่านรูปไม่ได้ กรุณาเลือกรูปใหม่','error');}finally{save.disabled=false;}};
 if(settingTab==='system'){
  const panel=$('#pageContent .panel-body'),section=document.createElement('div');section.className='backup-settings';section.innerHTML='<h3>สำรองข้อมูลวันที่ 1 / 15 / 31</h3><p class="help-text">ทำงานบนเครื่องแอดมินเมื่อเปิดระบบ โดยใช้เวลาประเทศไทย หากพลาดรอบ ระบบจะทำรอบล่าสุดเมื่อเปิดใช้งานอีกครั้ง เดือนที่ไม่มีวันที่ 31 จะข้ามวันนั้น</p><label class="perm-item"><input id="autoBackupEnabled" type="checkbox" '+(DB.settings.backup?.enabled!==false?'checked':'')+'> เปิดการสำรองตามรอบ</label><div class="actions"><button id="chooseBackupFolder" class="btn btn-ghost">เลือกโฟลเดอร์สำรองในเครื่อง</button><button id="fullBackupNow" class="btn btn-primary">สำรองทั้งหมดตอนนี้</button></div><p id="backupStatus" class="help-text"></p>';panel.prepend(section);
  $('#autoBackupEnabled').onchange=()=>{DB.settings.backup={...(DB.settings.backup||{}),enabled:$('#autoBackupEnabled').checked,days:[1,15,31]};dbSave();};$('#chooseBackupFolder').onclick=async()=>{if(!window.showDirectoryPicker){toast('เบราว์เซอร์นี้ใช้โฟลเดอร์ดาวน์โหลดตามปกติ','info');return;}try{backupFolder=await window.showDirectoryPicker({id:'freshy-backups',mode:'readwrite'});await folderStore('write',backupFolder);$('#backupStatus').textContent='เลือกโฟลเดอร์แล้ว: '+backupFolder.name;toast('เลือกโฟลเดอร์สำรองแล้ว','success');}catch(e){if(e.name!=='AbortError')toast('เลือกโฟลเดอร์ไม่สำเร็จ','error');}};$('#fullBackupNow').onclick=()=>performBackup(true);
 }
}
function folderStore(action,value){return new Promise((resolve,reject)=>{const request=indexedDB.open('freshy-backup-preferences',1);request.onupgradeneeded=()=>request.result.createObjectStore('preferences');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result,tx=db.transaction('preferences',action==='write'?'readwrite':'readonly'),store=tx.objectStore('preferences'),result=action==='write'?store.put(value,'folder'):store.get('folder');result.onsuccess=()=>resolve(result.result);result.onerror=()=>reject(result.error);tx.oncomplete=()=>db.close();};});}
async function performBackup(manual=false){
 if(backupBusy||!isAdmin()||!authIdentity)return;const due=FreshyFeatures.latestBackupDate(),key='freshy_backup_'+authIdentity.id+'_'+supaCfg().url+'_'+due;
 if(!manual&&localStorage.getItem(key))return;backupBusy=true;
 try{if(!(await flushOnline())||!(await supabaseFetch()))throw Error('ยังมีข้อมูลรอส่ง ไม่สามารถยืนยันสำรองฐานข้อมูลล่าสุดได้');
 let snapshot={schema:2,exportedAt:new Date().toISOString(),data:FreshySync.clone(FreshySync.shared(DB)),rows:[]};try{let cursor=0;do{const page=await apiRequest('/api/backup?cursor='+cursor);snapshot.rows.push(...page.rows);cursor=page.nextCursor;}while(cursor!==null);}catch(e){snapshot.scope='ข้อมูลหลัก และเอกสาร QR ที่อ่านได้ก่อนเกิดข้อผิดพลาด';snapshot.warning=e.message;toast('สำรองข้อมูลหลักได้ แต่เอกสาร QR ยังอ่านไม่ครบ โปรดตรวจการตั้งค่าเซิร์ฟเวอร์','info');}
 snapshot.backupPeriod=due;snapshot.pending=FreshySync.diff(remoteBase,FreshySync.shared(DB));const text=JSON.stringify(snapshot,null,2),filename='freshy-full-backup-'+due+'-'+Date.now()+'.json';
 if(!backupFolderLoaded){backupFolderLoaded=true;try{backupFolder=await folderStore('read');}catch{}}
 let verified=false;if(backupFolder){let permission=await backupFolder.queryPermission({mode:'readwrite'});if(permission!=='granted'&&manual)permission=await backupFolder.requestPermission({mode:'readwrite'});if(permission==='granted'){const handle=await backupFolder.getFileHandle(filename,{create:true}),stream=await handle.createWritable();await stream.write(text);await stream.close();const file=await handle.getFile();if(await file.text()!==text)throw Error('ตรวจสอบไฟล์สำรองไม่สำเร็จ');verified=true;}}
 if(!verified){const blob=new Blob([text],{type:'application/json'}),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=filename;link.click();setTimeout(()=>URL.revokeObjectURL(url),1500);}
 localStorage.setItem(key,JSON.stringify({time:new Date().toISOString(),verified,complete:!snapshot.warning}));const message=verified?'บันทึกไฟล์สำรองและตรวจอ่านไฟล์แล้ว':'เริ่มดาวน์โหลดสำรองแล้ว โปรดตรวจไฟล์ในโฟลเดอร์ดาวน์โหลด';if($('#backupStatus'))$('#backupStatus').textContent=message;toast(message,'info');
 }catch(e){if(manual)toast(e.message,'error');}finally{backupBusy=false;}
}
function startAdminSchedule(){
 if(adminScheduleTimer)clearInterval(adminScheduleTimer);if(!isAdmin()||!authIdentity)return;
 const tick=async()=>{if(!session||!authIdentity||!isAdmin()||document.hidden||modalIsOpen())return;if(DB.settings.backup?.enabled!==false)await performBackup();if(DB.settings.email.enabled&&DB.settings.email.reportsEnabled&&Date.now()-lastScheduledAttempt>60000){lastScheduledAttempt=Date.now();try{await apiRequest('/api/daily-report',{method:'POST',body:'{}'});}catch(e){console.warn('งานรายงานยังไม่พร้อม:',e.message);}}};adminScheduleTimer=setInterval(tick,60000);setTimeout(tick,1500);
}

/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s==null?'':s).replace(/[&<>"']/g, m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
const numberFormatter=new Intl.NumberFormat('th-TH');
const fmtN = n => numberFormatter.format(Number(n||0));
const uid = () => Math.random().toString(36).slice(2,10)+Date.now().toString(36);
const pad2 = n => String(n).padStart(2,'0');
function todayStr(){const second=Math.floor(Date.now()/1000);if(todayStr.second!==second){todayStr.second=second;todayStr.value=FreshyFeatures.bangkokParts().date;}return todayStr.value;}
function fmtDate(d){return d.getFullYear()+'-'+pad2(d.getMonth()+1)+'-'+pad2(d.getDate());}
function daysAgo(n){const d=new Date();d.setDate(d.getDate()-n);return fmtDate(d);}
function thDate(iso){if(!iso)return'-';const p=String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);if(!p)return String(iso);const year=Number(p[1]);return p[3]+'/'+p[2]+'/'+(year<2400?year+543:year);}
function thDateTime(iso){if(!iso)return'-';const d=new Date(iso);return pad2(d.getDate())+'/'+pad2(d.getMonth()+1)+'/'+d.getFullYear()+' '+pad2(d.getHours())+':'+pad2(d.getMinutes());}
function thDateTimeSec(iso){if(!iso)return'-';const d=new Date(iso);return pad2(d.getDate())+'/'+pad2(d.getMonth()+1)+'/'+d.getFullYear()+' '+pad2(d.getHours())+':'+pad2(d.getMinutes())+':'+pad2(d.getSeconds())+' น.';}
function nextCustomerCode(){let max=0;DB.customers.forEach(c=>{const m=String(c.code||'').match(/^C(\d+)$/);if(m)max=Math.max(max,+m[1]);});return 'C'+String(max+1).padStart(3,'0');}
async function reserveCustomerCode(){if(!authIdentity)return nextCustomerCode();try{return await rpc('freshy_customer_code');}catch(error){if(/PAGE_FORBIDDEN|MEMBER_NOT_FOUND|AUTH_REQUIRED/.test(error.message||''))throw error;return 'C-'+String(me()?.code||'LOCAL').replace(/[^A-Za-z0-9]/g,'').slice(0,16)+'-'+uid().toUpperCase();}}

const GS_CODE=`function createFreshyWaterSheets(){
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tabs = {
    customers:['id','code','name','area','moo','village','address','createdAt','createdBy','managedBy','responsibleBy'],
    debtors_nai:['id','customerId','customerName','moo','debtDate','jugs','packs','jugAmount','packAmount','total','status','createdAt','createdBy','paidAt','paidByName'],
    debtors_other:['id','customerId','customerName','village','debtDate','jugs','packs','jugAmount','packAmount','total','status','createdAt','createdBy','paidAt','paidByName'],
    payments_nai:['id','customerId','customerName','moo','debtDate','total','paidAt','paidByName'],
    payments_other:['id','customerId','customerName','village','debtDate','total','paidAt','paidByName'],
    cashsales:['id','customerCode','customerName','village','moo','deliveryDate','createdBy','createdByName','responsibleBy','jugs','packs','jugAmount','packAmount','createdAt'],
    products:['id','code','name','price','returnable'],
    employees:['id','code','name','email','role','permissions'],
    villages:['id','name'],
    audit:['ts','userId','userName','action','detail'],
    approvals:['ts','employeeId','employeeName','area','debtorId','debtorName','amount','reason','status','token'],
    settings:['key','value']
  };
  for(var name in tabs){
    var sh = ss.getSheetByName(name);
    if(!sh){ sh = ss.insertSheet(name); sh.appendRow(tabs[name]); }
    else if(sh.getLastRow()===0){ sh.appendRow(tabs[name]); }
  }
  SpreadsheetApp.getUi().alert('สร้างโครงสร้างฐานข้อมูล เฟรชชี่ วอเตอร์ เรียบร้อยแล้ว');
}`;
function dayDiff(iso){const a=new Date(iso+'T00:00:00');const b=new Date(todayStr()+'T00:00:00');return Math.round((b-a)/86400000);}

/* ---------- toast ---------- */
function toast(msg, type){
  notificationHistory.unshift({message:String(msg),type:type||'info',at:Date.now()});notificationHistory=notificationHistory.slice(0,30);const bell=$('#notificationsBtn');if(bell)bell.dataset.unread='true';
  const w=$('#toastWrap');
  // Keep repeated network errors readable: update the existing notice instead
  // of filling the screen when a user taps the sync badge more than once.
  const existing=[...w.children].find(x=>x.dataset.message===String(msg));
  if(existing){existing.dataset.repeated=String((+existing.dataset.repeated||1)+1);return;}
  const t=document.createElement('div');
  t.className='toast '+(type||'');
  t.dataset.message=String(msg);t.dataset.repeated='1';
  t.setAttribute('role',type==='error'?'alert':'status');
  t.innerHTML='<i data-lucide="'+(type==='error'?'circle-alert':type==='success'?'check-circle-2':'info')+'"></i><span>'+esc(msg)+'</span><button class="toast-dismiss" type="button" aria-label="ปิดการแจ้งเตือน">×</button>';t.querySelector('button').onclick=()=>t.remove();
  w.appendChild(t); renderIcons();
  setTimeout(()=>{t.style.opacity='0';t.style.transition='opacity .3s';setTimeout(()=>t.remove(),300);},3200);
}

/* ---------- modal ---------- */
let modalReturnFocus;
function openModal(html,returnFocus){
  if(returnFocus||!modalIsOpen())modalReturnFocus=returnFocus;
  const modal=$('#modalBox');
  modal.className='modal';modal.onkeydown=null;modal.removeAttribute('tabindex');modal.innerHTML=html;
  modal.setAttribute('aria-label',modal.querySelector('.modal-head h3')?.textContent||'รายละเอียด');
  $('#modalBackdrop').classList.remove('hidden');
  renderIcons();
}
function closeModal(){$('#modalBackdrop').classList.add('hidden');$('#modalBox').className='modal';$('#modalBox').onkeydown=null;$('#modalBox').removeAttribute('tabindex');$('#modalBox').innerHTML='';if(modalReturnFocus?.isConnected)modalReturnFocus.focus({preventScroll:true});modalReturnFocus=null;if(syncViewDirty)setTimeout(refreshSyncedView,0);}
function modalIsOpen(){return !$('#modalBackdrop').classList.contains('hidden');}
$('#modalBackdrop').addEventListener('click',e=>{if(e.target.id==='modalBackdrop')closeModal();});

/* ============================================================
   ฐานข้อมูล (DB) — สาธิตในเครื่อง; ออนไลน์ใช้ Supabase Auth และ RPC
   ============================================================ */
const DBKEY=window.FRESHY_PREVIEW?'freshy_acc_original_preview_v1':'freshywater_db_v1';
const SESSKEY=window.FRESHY_PREVIEW?'freshy_acc_original_preview_session_v1':'freshywater_session_v1';
let DB=null; let session=null;

function defaultSettings(){
  return {
    business:{name:'โรงน้ำดื่ม เฟรชชี่ วอเตอร์',address:'',taxId:'',commercialId:'',phone:'',email:'',menuName:'ระบบจัดการลูกหนี้'},
    header:{showLogo:true,showName:true,logoDataUrl:''},
    db:Object.assign({mode:'demo',sheetUrl:'',sheetId:'',apiKey:'',serviceEmail:'',serviceKey:'',supabaseUrl:'',supabaseKey:'',adminEmail:''},window.FRESHY_CONFIG||{}),
    email:{enabled:false,adminEmail:'',provider:'gmail',apiKey:'',smtpHost:'',smtpPort:'587',smtpUser:'',smtpPass:'',reportTimes:['08:00','18:00'],reportsEnabled:false,alerts:{login:true,logout:true,addDebtor:true,undoRequest:true,newcustomer:true,profile:true,payment:true,cash:true}},
    docPrefix:{debtor:'FWD',cash:'CSH',customer:'CUS'},
    doccounters:{},backup:{enabled:true,days:[1,15,31]},accessHours:{enabled:false,start:'06:30',end:'19:00',timeZone:'Asia/Bangkok'}
  };
}
function seed(){
  const s={settings:defaultSettings(),employees:[],products:[],villages:[],customers:[],debtors:[],cashsales:[],audit:[],approvals:[],sentEmails:[]};
  s.employees=[
    {id:'emp_admin',code:'admin-demo',name:'ผู้ดูแลตัวอย่าง',role:'admin',email:'admin@example.invalid',permissions:{pages:{},canPrint:true,canEmail:true}},
    {id:'emp_s1',code:'staff-demo',name:'พนักงานตัวอย่าง 1',role:'staff',email:'staff1@example.invalid',permissions:{pages:{dashboard:true,debtorsNai:true,debtorsOther:true,paymentsNai:true,paymentsOther:true,customersNai:true,customersOther:true,cashsales:true},canPrint:false,canEmail:false}},
    {id:'emp_s2',code:'staff2-demo',name:'พนักงานตัวอย่าง 2',role:'staff',email:'staff2@example.invalid',permissions:{pages:{dashboard:true,debtorsNai:true,debtorsOther:true,paymentsNai:true,paymentsOther:true,customersNai:true,customersOther:true,cashsales:true},canPrint:false,canEmail:false}}
  ];
  s.products=[
    {id:'p_jug',code:'JUG01',name:'น้ำดื่มถัง 18.9 ลิตร',price:20,returnable:true},
    {id:'p_pack',code:'PCK01',name:'น้ำดื่มแพ็ค 6 ขวด',price:30,returnable:false}
  ];
  s.villages=[{id:'v1',name:'บ้านดอนนกเอี้ยงเก่า'},{id:'v2',name:'บ้านตลาด'},{id:'v3',name:'บ้านโนนเสลา'}];
  const custs=[
    ['c001','C001','นายสมศรี ใจดี','nai','7','','บ้านนาไฮ หมู่ 7'],
    ['c002','C002','นางสาวพิมพ์ใจ รักน้ำ','nai','7','','บ้านนาไฮ หมู่ 7'],
    ['c003','C003','นายวิชาญ แก้วกุหลาบ','nai','16','','บ้านนาไฮ หมู่ 16'],
    ['c004','C004','นางสมใจ ดีงาม','nai','16','','บ้านนาไฮ หมู่ 16'],
    ['c005','C005','นายกิตติ ทองสุข','other','','บ้านดอนนกเอี้ยงเก่า','บ้านดอนนกเอี้ยงเก่า'],
    ['c006','C006','นางมะลิ ไพลิน','other','','บ้านตลาด','บ้านตลาด'],
    ['c007','C007','นายธนู รักษ์โลก','other','','บ้านโนนเสลา','บ้านโนนเสลา']
  ];
  custs.forEach((c,i)=>s.customers.push({id:c[0],code:c[1],name:c[2],area:c[3],moo:c[4],village:c[5],address:c[6],createdAt:daysAgo(30+i),createdBy:'emp_admin',managedBy:'emp_admin',responsibleBy:i%2?'emp_s1':'emp_s2'}));
  function debt(cid,area,moo,vill,ago,jugs,packs,by,status){
    const c=s.customers.find(x=>x.id===cid); const jp=20,pp=30;
    const ja=jugs*jp, pa=packs*pp;
    const d={id:uid(),customerId:cid,customerName:c.name,area,moo,village:vill,debtDate:daysAgo(ago),jugs,packs,jugAmount:ja,packAmount:pa,total:ja+pa,status:status||'unpaid',createdAt:daysAgo(ago)+'T08:00:00',createdBy:by};
    if(status==='paid'){d.paidAt=daysAgo(Math.max(0,ago-2))+'T15:30:00';d.paidBy='emp_s1';d.paidByName=s.employees[1].name;}
    s.debtors.push(d);
  }
  debt('c001','nai','7','',2,2,1,'emp_s1'); debt('c001','nai','7','',9,3,0,'emp_s1'); debt('c001','nai','7','',45,1,2,'emp_s2');
  debt('c002','nai','7','',5,4,1,'emp_s2');
  debt('c003','nai','16','',120,2,2,'emp_s1'); debt('c003','nai','16','',90,3,1,'emp_s1');
  debt('c005','other','','บ้านดอนนกเอี้ยงเก่า',7,2,3,'emp_s1'); debt('c005','other','','บ้านดอนนกเอี้ยงเก่า',3,1,1,'emp_s2');
  debt('c006','other','','บ้านตลาด',15,5,0,'emp_s2');
  debt('c002','nai','7','',0,3,1,'emp_s1');
  debt('c004','nai','16','',10,2,1,'emp_s1','paid');
  debt('c007','other','','บ้านโนนเสลา',6,3,2,'emp_s2','paid');
  debt('c007','other','','บ้านโนนเสลา',2,2,1,'emp_s2');
  function cash(ccode,name,vill,moo,ago,jugs,packs,by){
    const ja=jugs*20,pa=packs*30;
    s.cashsales.push({id:uid(),customerCode:ccode,customerName:name,village:vill,moo:moo,deliveryDate:daysAgo(ago),createdBy:by,createdByName:(s.employees.find(e=>e.id===by)||{}).name||'ระบบ',dbSource:'สาธิต',isDemo:true,responsibleBy:by,jugs,packs,jugAmount:ja,packAmount:pa,createdAt:new Date(Date.now()-ago*86400000).toISOString(),editHistory:[]});
  }
  cash('C001','นายสมศรี ใจดี','บ้านนาไฮ','7',0,5,2,'emp_s1');
  cash('C005','นายกิตติ ทองสุข','บ้านดอนนกเอี้ยงเก่า','',0,3,1,'emp_s2');
  cash('C003','นายวิชาญ แก้วกุหลาบ','บ้านนาไฮ','16',0,4,0,'emp_admin');
  cash('C002','นางสาวพิมพ์ใจ รักน้ำ','บ้านนาไฮ','7',1,2,3,'emp_s1');
  cash('C006','นางมะลิ ไพลิน','บ้านตลาด','',1,6,1,'emp_s2');
  if(window.FRESHY_PREVIEW){
    const ts=new Date().toISOString();
    const record={...s.debtors[0],id:'demo-deleted-debt',debtDate:daysAgo(3),isDemo:true};
    s.sentEmails.push({id:'demo-deleted-archive',type:'deleted-debt',status:'deleted',record,ts,reason:'รายการตัวอย่างสำหรับลองกู้คืน',deletedBy:s.employees[0].name});
  }
  for(const key of ['customers','debtors','cashsales','approvals'])for(const row of s[key])row.isDemo=true;
  return s;
}
function dbLoad(){
  let backup=null;
  if(!window.FRESHY_PREVIEW){try{backup=JSON.parse(localStorage.getItem('freshywater_dbconfig_v1'));}catch(e){}}
  try{DB=JSON.parse(localStorage.getItem(DBKEY));}catch(e){DB=null;}
  if(!DB||!DB.settings)DB=seed();if(window.FRESHY_PREVIEW)backup=null;
  // Deployment config is applied last so stale browser data cannot switch production back to demo.
  DB.settings.db=Object.assign({},seed().settings.db,DB.settings.db||{},backup||{},window.FRESHY_CONFIG||{});
  if(!DB.audit)DB.audit=[]; if(!DB.approvals)DB.approvals=[]; if(!DB.sentEmails)DB.sentEmails=[];
  prunePreviewAuthAudit();
  if(!DB.settings.doccounters)DB.settings.doccounters={};for(const key of ['business','header','email','docPrefix','backup'])DB.settings[key]=Object.assign({},defaultSettings()[key],DB.settings[key]||{});DB.settings.email.alerts=Object.assign({},defaultSettings().email.alerts,DB.settings.email.alerts||{});
  if(DB.settings.db.mode!=='supabase')localStorage.setItem(DBKEY,JSON.stringify(DB));
}
/* ---------- Supabase (ฐานข้อมูลออนไลน์) ---------- */
const SUPA_COLS=FreshySync.collections;
const SUPA_SQL=window.FRESHY_SQL||'ดูไฟล์ database.sql ในชุดติดตั้ง';
let authClient=null,authIdentity=null,remoteBase=null,remoteSettings=null,syncBusy=false,syncTimer=null,syncRetryTimer=null,syncPromise=null,syncBlocked=false,syncRetryCount=0,realtimeChannel=null,syncReadPromise=null,syncIssues=[],syncViewDirty=false,lastSyncAt=0,remoteRecorders=[];
let operatingLocked=false,operatingTimer=null,operatingClockOffset=0,operatingPolicy=null;
const WRITE_STATUS_MESSAGES = {
 checking:'กำลังตรวจการเชื่อมต่อ · พักการบันทึก',
 offline:'อินเทอร์เน็ตขาดการเชื่อมต่อ · หยุดบันทึก',
 unavailable:'ฐานข้อมูลไม่ตอบสนอง · หยุดบันทึก',
 session:'แจ้งเตือนความปลอดภัย · ยืนยันเซสชันไม่ได้ · หยุดบันทึก'
};
let writeState='checking',writeStateRevision=0;
const WRITE_CONTROLS = [
 'button[id^="save"]','button[id^="confirm"]','button[id^="invoiceIssue"]','button[id^="templateSave"]',
 '.payOne','.payAll','.editAdminDebt','.deleteAdminDebt','.undoBtn','.appr',
 '.reviewApprove','.reviewReject','.reviewCancel','.restoreDeletedDebt','.restoreCustomer',
 '#addDebtorBtn','#addCashBtn','#addCustBtn','#addEmpBtn','#quickDebt','#quickCash','#quickCustomer',
 '#resetBtn','#resetBiz','#clearDemoBtn',
 '#addProd','#addVillage','#retryPending','#quickMenuToggle','#autoBackupEnabled','#restoreBtn','#restoreFile',
 '#settingsImportCsv','#settingsCsvFile','.delV',
 '#doPrint','#printReportBtn','#emailReportBtn','#custPrintBtn'
].join(',');
function writePauseMessage(){
 if(!authIdentity)return '';
 if(navigator.onLine===false)return WRITE_STATUS_MESSAGES.offline;
 return WRITE_STATUS_MESSAGES[writeState]||'';
}
function markWriteControls(){
 const paused=Boolean(writePauseMessage());
 document.querySelectorAll(paused?WRITE_CONTROLS:'[data-write-paused]').forEach(control=>{
  if(paused){
   if(!control.hasAttribute('aria-disabled')){
    control.setAttribute('data-write-paused','');
    control.setAttribute('aria-disabled','true');
   }
  }else{
   control.removeAttribute('data-write-paused');
   control.removeAttribute('aria-disabled');
  }
 });
}
function setWriteState(state){
 const previous=writeState;
 writeState=state;
 if(previous!==state)writeStateRevision++;
 const notice=$('#writeStatus');
 const message=writePauseMessage();
 if(notice){
  notice.hidden=!message;
  if(notice.textContent!==message)notice.textContent=message;
  notice.dataset.state=state;
 }
 if(previous!==state)markWriteControls();
 updateConnectionAlert();
}
const CONNECTION_ALERTS={
 offline:{title:'อินเทอร์เน็ตขาดการเชื่อมต่อ',reason:'เครื่องนี้ออฟไลน์ ระบบพักการบันทึกจนกว่าจะตรวจสอบการเชื่อมต่อได้'},
 unavailable:{title:'เชื่อมต่อฐานข้อมูลไม่ได้',reason:'ฐานข้อมูลยังไม่ตอบสนอง ระบบพักการบันทึกและจะลองเชื่อมต่อใหม่'},
 session:{title:'ต้องยืนยันการเข้าสู่ระบบ',reason:'ระบบตรวจสอบเซสชันไม่ได้ จึงพักการบันทึก กรุณาตรวจการเชื่อมต่อหรือเข้าสู่ระบบอีกครั้ง'}
};
let activeConnectionAlert='',dismissedConnectionAlert='',soundedConnectionAlert='',connectionAudio;
function prepareConnectionAudio(event){
 if(!event.isTrusted)return;
 try{
  const AudioContext=window.AudioContext||window.webkitAudioContext;
  if(AudioContext&&!connectionAudio)connectionAudio=new AudioContext();
  if(connectionAudio&&connectionAudio.state!=='running')void connectionAudio.resume().catch(()=>{});
 }catch{/* A browser may restrict audio until interaction. */}
}
function playConnectionAlert(issue){
 try{
  if(connectionAudio?.state==='running'){
   for(const [index,frequency] of [880,720,880].entries()){
    const start=connectionAudio.currentTime+index*.20;
    const sound=connectionAudio.createOscillator(),volume=connectionAudio.createGain();
    sound.frequency.value=frequency;
    volume.gain.setValueAtTime(.001,start);
    volume.gain.exponentialRampToValueAtTime(.24,start+.02);
    volume.gain.exponentialRampToValueAtTime(.001,start+.14);
    sound.connect(volume);volume.connect(connectionAudio.destination);
    sound.start(start);sound.stop(start+.15);
   }
  }
 }catch{/* The visible alert does not depend on audio support. */}
 try{
  if(!window.speechSynthesis||!window.SpeechSynthesisUtterance)return;
  const speech=new window.SpeechSynthesisUtterance(issue.title+' '+issue.reason);
  speech.lang='th-TH';
  const voice=window.speechSynthesis.getVoices().find(option=>/^th([_-]|$)/i.test(option.lang));
  if(voice)speech.voice=voice;
  speech.volume=1;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(speech);
 }catch{/* Speech depends on the Thai voice installed on the device. */}
}
function updateConnectionAlert(){
 const alert=$('#connectionAlert');
 if(!alert)return;
 const state=authIdentity?(navigator.onLine===false?'offline':writeState):'';
 const issue=CONNECTION_ALERTS[state];
 if(!issue){
  alert.hidden=true;
  // A reconnect check can temporarily follow an outage. Keep it as one incident
  // until the read succeeds, so each failed retry stays silent.
  if(state!=='checking'){activeConnectionAlert='';dismissedConnectionAlert='';soundedConnectionAlert='';}
  return;
 }
 const changed=state!==activeConnectionAlert;
 if(changed){
  activeConnectionAlert=state;dismissedConnectionAlert='';
  $('#connectionAlertTitle').textContent=issue.title;
  $('#connectionAlertReason').textContent=issue.reason;
 }
 if(!session)return;
 alert.hidden=dismissedConnectionAlert===state;
 if(soundedConnectionAlert!==state){soundedConnectionAlert=state;playConnectionAlert(issue);}
}
document.addEventListener('pointerdown',prepareConnectionAudio,{passive:true});
document.addEventListener('keydown',prepareConnectionAudio);
$('#connectionAlertReplay')?.addEventListener('click',event=>{
 prepareConnectionAudio(event);
 const issue=CONNECTION_ALERTS[activeConnectionAlert];
 if(issue){if(connectionAudio?.state==='suspended')void connectionAudio.resume().then(()=>playConnectionAlert(issue)).catch(()=>playConnectionAlert(issue));else playConnectionAlert(issue);}
});
$('#connectionAlertDismiss')?.addEventListener('click',()=>{
 dismissedConnectionAlert=activeConnectionAlert;
 $('#connectionAlert').hidden=true;
});
$('#connectionAlertRetry')?.addEventListener('click',async event=>{
 if(navigator.onLine===false){$('#connectionAlertReason').textContent=CONNECTION_ALERTS.offline.reason;return;}
 const button=event.currentTarget;
 button.disabled=true;
 try{await supabaseFetch();}finally{button.disabled=false;}
});
function requireWritable(){
 const message=writePauseMessage();
 if(message)throw Error(message);
}
function observeWriteFailure(error){
 const code=error?.code||'',status=Number(error?.status),message=error?.message||'';
 if(status===401||/^(PGRST30[13]|AUTH_REQUIRED|MEMBER_NOT_FOUND|session_not_found|refresh_token_not_found|refresh_token_already_used|bad_jwt)$/i.test(code)||/\b(JWT expired|invalid JWT|MEMBER_NOT_FOUND)\b/i.test(message)||error?.name==='AuthSessionMissingError'){
  setWriteState('session');
 }else if(writeState!=='session'&&(status===0||[502,503,504].includes(status)||/^PGRST00[0-2]$/.test(code)||/Failed to fetch|NetworkError|TimeoutError|Load failed|connection timeout/i.test(message)||error?.name==='TimeoutError')){
  setWriteState('unavailable');
 }
}
function guardWriteControl(event){
 const control=event.target.closest?.(WRITE_CONTROLS);
 const message=writePauseMessage();
 if(!control||!message)return;
 event.preventDefault();
 event.stopImmediatePropagation();
 if(event.type==='change'&&control.type==='checkbox')control.checked=!control.checked;
 toast(message,'error');
}
document.addEventListener('click',guardWriteControl,true);
document.addEventListener('change',guardWriteControl,true);
function updateOperatingClock(value){const time=Date.parse(value);if(Number.isFinite(time))operatingClockOffset=time-Date.now();}
function lockOperatingHours(policy){
 if(policy)operatingPolicy=policy;
 operatingLocked=true;
 if(authIdentity&&remoteBase)safeCache();
 $('#appShell')?.classList.add('hidden');$('#loginScreen')?.classList.add('hidden');$('#accessHoursLock')?.classList.remove('hidden');
 const p=operatingPolicy||DB.settings.accessHours;
 if($('#accessHoursMessage'))$('#accessHoursMessage').textContent=p?.enabled?'เข้าใช้งานได้ทุกวัน เวลา '+p.start+'–'+p.end+' น. (เวลาไทย)'+(p.start>p.end?' · สิ้นสุดในวันถัดไป':''):'กรุณาตรวจสอบช่วงเวลาเข้าใช้งานกับแอดมิน';
}
function enforceOperatingHours(){
 clearTimeout(operatingTimer);operatingTimer=null;
 if(!session)return !operatingLocked;
 const state=FreshyFeatures.accessWindow(operatingPolicy||DB.settings.accessHours,me()?.role,new Date(Date.now()+operatingClockOffset));
 if(!state.allowed)lockOperatingHours(state.policy);
 if(state.nextChangeMs!=null)operatingTimer=setTimeout(()=>{if(operatingLocked&&document.visibilityState==='visible')verifyOperatingAccess();else enforceOperatingHours();},Math.max(20,Math.min(60000,state.nextChangeMs+20)));
 return state.allowed&&!operatingLocked;
}
async function authorizeCachedOperatingSession(){
 if(isAdmin())return true;
 const status=await rpc('freshy_access_status');updateOperatingClock(status.serverTime);operatingPolicy=FreshyFeatures.accessHours(status.accessHours);
 if(!status.allowed){lockOperatingHours(operatingPolicy);return false;}
 return true;
}
async function verifyOperatingAccess(){
 if(!authIdentity){const allowed=FreshyFeatures.accessWindow(DB.settings.accessHours,me()?.role).allowed;if(allowed){operatingLocked=false;operatingPolicy=null;enterApp();}return allowed;}
 try{const status=await rpc('freshy_access_status');if(!status.allowed){lockOperatingHours(status.accessHours);return false;}operatingPolicy=status.accessHours;operatingLocked=false;await hydrateOnline();return true;}catch(e){lockOperatingHours(operatingPolicy);if($('#accessHoursStatus'))$('#accessHoursStatus').textContent=e.message;return false;}
}
async function switchOperatingAccount(){
 if(authIdentity&&remoteBase&&!safeCache())return;
 if(authIdentity){if(realtimeChannel){try{await authFor(supaCfg()).removeChannel(realtimeChannel);}catch{}realtimeChannel=null;}await authFor(supaCfg()).auth.signOut({scope:'local'});}
 clearTimeout(operatingTimer);operatingTimer=null;operatingLocked=false;operatingPolicy=null;operatingClockOffset=0;authIdentity=null;remoteBase=null;remoteSettings=null;remoteRecorders=[];session=null;syncBlocked=false;localStorage.removeItem(SESSKEY);
 closeModal();$('#accessHoursLock')?.classList.add('hidden');$('#appShell').classList.add('hidden');$('#loginScreen').classList.remove('hidden');configureLogin();
}
const syncTabId=uid();
function supaCfg(){const d=DB.settings.db;return !window.FRESHY_PREVIEW&&d.mode==='supabase'&&d.supabaseUrl&&d.supabaseKey?{url:String(d.supabaseUrl).trim().replace(/\/$/,''),key:d.supabaseKey.trim()}:null;}
function authFor(cfg){
 if(!window.supabase)throw Error('โหลดระบบล็อกอินไม่สำเร็จ');
 if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(cfg.url))throw Error('กรอก URL โครงการ Supabase แบบ https://ชื่อโครงการ.supabase.co');
 if(!authClient||authClient._freshyUrl!==cfg.url||authClient._freshyKey!==cfg.key){
  // Preserve an existing session from earlier versions that used sessionStorage.
  for(let i=0;i<sessionStorage.length;i++){const k=sessionStorage.key(i);if(k&&k.startsWith('sb-')&&k.endsWith('-auth-token')&&!localStorage.getItem(k)){const v=sessionStorage.getItem(k);if(v)localStorage.setItem(k,v);}}
  // localStorage keeps the authenticated session available when a QR report opens in a new tab.
  authClient=window.supabase.createClient(cfg.url,cfg.key,{auth:{storage:localStorage,persistSession:true,autoRefreshToken:true,detectSessionInUrl:false},global:{fetch:(url,opts)=>{const headers=new Headers(opts?.headers);if((typeof url==='string'?url:url.url)===cfg.url+'/rest/v1/rpc/freshy_apply')headers.set('x-freshy-revision',remoteBase?.settings?._resetRevision||'');return fetch(url,Object.assign({},opts,{headers,signal:AbortSignal.timeout(45000)}));}}});
  authClient._freshyUrl=cfg.url;authClient._freshyKey=cfg.key;
 }
 return authClient;
}
function journalPrefix(){return 'freshy_outbox_v3_'+authIdentity.id+'_'+supaCfg().url+'_';}
function journalKey(){return journalPrefix()+syncTabId;}
function draftKey(){return 'freshy_draft_v2_'+authIdentity.id+'_'+supaCfg().url;}
function safeCache(){
 const config=DB.settings.db;
 const writeChanged=(key,value)=>{if(localStorage.getItem(key)!==value)localStorage.setItem(key,value);};
 try{writeChanged(window.FRESHY_PREVIEW?'freshywater_demo_config_v8':'freshywater_dbconfig_v1',JSON.stringify(config));
 if(config.mode!=='supabase'){writeChanged(DBKEY,JSON.stringify(DB));return true;}
 if(authIdentity&&remoteBase){
  // A separate small journal per tab prevents one device/tab from replacing another's unsent work.
  const entry={changes:FreshySync.diff(remoteBase,FreshySync.shared(DB)),issues:syncIssues,revision:remoteBase.settings?._resetRevision||''};
  let previous;try{previous=JSON.parse(localStorage.getItem(journalKey()));}catch{}
  if(!previous||!FreshySync.equal(entry,{changes:previous.changes,issues:previous.issues,revision:previous.revision}))localStorage.setItem(journalKey(),JSON.stringify({...entry,updatedAt:Date.now()}));
  try{writeChanged(draftKey(),JSON.stringify({base:remoteBase,rawSettings:remoteSettings,recorders:remoteRecorders}));}catch(error){console.warn('Snapshot cache is full; the pending journal remains saved.');}
 }
 return true;
 }catch(error){toast('พื้นที่เก็บข้อมูลในเครื่องเต็ม กรุณาส่งข้อมูลออนไลน์หรือดาวน์โหลดสำเนาก่อนปิดหน้า','error');return false;}
}
function loadDraft(){
 let cached;try{cached=JSON.parse(localStorage.getItem(draftKey()));}catch{return null;}if(!cached?.base)return null;
 const changes=FreshySync.diff(cached.base,cached.data||cached.base),issues=[],byId=new Map(),blocked=new Set();
 for(let i=0;i<localStorage.length;i++){const key=localStorage.key(i);if(!key.startsWith(journalPrefix()))continue;try{const entry=JSON.parse(localStorage.getItem(key));issues.push(...entry.issues||[]);if(String(entry.revision||'')!==String(cached.base.settings?._resetRevision||'')){issues.push(...(entry.changes||[]).map(change=>({change,reason:'ข้อมูลก่อนแอดมินล้างระบบ',at:entry.updatedAt})));continue;}changes.push(...entry.changes||[]);}catch{}}
 for(const change of changes){const key=change.collection+':'+change.id,existing=byId.get(key);if(blocked.has(key)||(existing&&!FreshySync.equal(existing,change))){if(existing)issues.push({change:existing,reason:'มีการแก้รายการเดียวกันจากหลายแท็บ',at:Date.now()});issues.push({change,reason:'มีการแก้รายการเดียวกันจากหลายแท็บ',at:Date.now()});byId.delete(key);blocked.add(key);continue;}byId.set(key,change);}
 const uniqueIssues=issues.filter((item,index)=>issues.findIndex(other=>FreshySync.equal(other.change,item.change))===index);return {...cached,data:FreshySync.overlay(cached.base,[...byId.values()]),issues:uniqueIssues};
}
function archiveSyncChanges(changes,reason){
 for(const change of changes||[]){if(!syncIssues.some(item=>FreshySync.equal(item.change,change)))syncIssues.push({id:uid(),change:FreshySync.clone(change),reason,at:Date.now()});}
}
function normalizedRemote(data){const defaults=defaultSettings();delete defaults.db;const settings=Object.assign(defaults,data.settings||{});for(const key of ['business','header','email','docPrefix','backup'])settings[key]=Object.assign({},defaultSettings()[key],data.settings?.[key]||{});settings.email.alerts=Object.assign({},defaultSettings().email.alerts,data.settings?.email?.alerts||{});delete settings.db;return {...data,settings};}
function acceptRemote(payload,changes){
 const signature=JSON.stringify({actor:payload.actor,data:payload.data,recorders:payload.recorders});
 // Skip cloning/reconciling the entire database for identical reads with no local edits.
 const siblingJournal=authIdentity&&Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)).some(key=>key.startsWith(journalPrefix())&&key!==journalKey());
 if(signature===acceptRemote.signature&&Array.isArray(changes)&&!changes.length&&!syncIssues.length&&!siblingJournal){lastSyncAt=Date.now();updateSyncNotice();refreshSyncedView();return;}
 const before=FreshySync.shared(DB),recordersBefore=remoteRecorders,incoming=normalizedRemote(payload.data);
 changes=changes||FreshySync.diff(remoteBase||{},before);
 if(remoteBase&&String(remoteBase.settings?._resetRevision||'')!==String(payload.data.settings?._resetRevision||'')){archiveSyncChanges(changes,'ข้อมูลก่อนแอดมินล้างระบบ');changes=[];}
 const stillUncommitted=item=>{if(/ก่อนแอดมินล้าง/.test(item.reason||''))return true;try{return FreshySync.rebase(incoming,[item.change]).length>0;}catch{return true;}};
 syncIssues=syncIssues.filter(stillUncommitted);
 const result=FreshySync.reconcile(incoming,changes);
 for(const issue of result.conflicts)archiveSyncChanges([issue.change],'รายการถูกแก้จากเครื่องอื่น ต้องตรวจสอบก่อนส่ง');
 installRemote(payload,result.pending);lastSyncAt=Date.now();
 // Prune only exact operations already committed, with a storage compare to protect concurrent tab edits.
 for(let i=0;i<localStorage.length;i++){const key=localStorage.key(i);if(!key.startsWith(journalPrefix())||key===journalKey())continue;try{const raw=localStorage.getItem(key),entry=JSON.parse(raw);entry.issues=(entry.issues||[]).filter(stillUncommitted);entry.changes=(entry.changes||[]).filter(change=>{try{return FreshySync.rebase(incoming,[change]).length>0;}catch{return true;}});const next=JSON.stringify(entry);if(next!==raw&&raw===localStorage.getItem(key))localStorage.setItem(key,next);}catch{}}
 acceptRemote.signature=signature;
 syncViewDirty=syncViewDirty||!FreshySync.equal(before,FreshySync.shared(DB))||!FreshySync.equal(recordersBefore,remoteRecorders);updateSyncNotice();refreshSyncedView();
}
function updateSyncNotice(){
 const button=document.querySelector('.pending-btn');
 if(button){
  button.hidden=!authIdentity;
  if(authIdentity){
   const count=(remoteBase?FreshySync.diff(remoteBase,FreshySync.shared(DB)).length:0)+paymentQueue().length;
   const state=syncIssues.length?'review':count?'sending':'saved';
   const label=syncIssues.length?'ตรวจสอบ '+syncIssues.length+' รายการ':count?'รอส่ง '+count+' รายการ':'ข้อมูลบันทึกแล้ว';
   if(button.textContent!==label)button.textContent=label;
   if(button.dataset.state!==state)button.dataset.state=state;
  }
 }
 const time=$('#syncLastUpdated');
 if(time)time.textContent=lastSyncAt?'อัปเดต '+new Date(lastSyncAt).toLocaleTimeString('th-TH',{hour:'2-digit',minute:'2-digit',second:'2-digit'}):authIdentity?'กำลังตรวจข้อมูล':'ข้อมูลสาธิต';
}
let lastScrollActivity=0,scrollRefreshTimer=null;
// Scroll listeners record time only: no DOM work or layout reads per frame.
for(const type of ['scroll','touchmove','wheel'])document.addEventListener(type,()=>{lastScrollActivity=Date.now();},{passive:true,capture:true});
function refreshSyncedView(){
 if(typeof operatingLocked!=='undefined'&&operatingLocked)return;
 if(!session||!syncViewDirty||modalIsOpen()||['settings','signatures'].includes(currentPage))return;
 if(lastScrollActivity){if(!scrollRefreshTimer)scrollRefreshTimer=setTimeout(()=>{scrollRefreshTimer=null;if(Date.now()-lastScrollActivity>=250)lastScrollActivity=0;refreshSyncedView();},250);return;}
 const active=document.activeElement,filterIds=['debtorSearch','paySearch','custSearch','cashDate','auditEmployeeFilter'];
 if(['INPUT','TEXTAREA','SELECT'].includes(active?.tagName)&&!filterIds.includes(active.id))return;
 const focus=filterIds.includes(active?.id)?{id:active.id,value:active.value,start:active.selectionStart,end:active.selectionEnd}:null;
 let anchor;
 if(currentPage.startsWith('debtors')){
  const top=$('.topbar')?.getBoundingClientRect().bottom||0;
  for(const card of document.querySelectorAll('.debtor-card')){
   const bounds=card.getBoundingClientRect();
   if(bounds.bottom>top){anchor={id:card.dataset.cid,top:bounds.top};break;}
  }
 }
 syncViewDirty=false;refreshUserChip();if(typeof renderNav==='function')renderNav();renderPage();
 if(anchor){const card=[...document.querySelectorAll('.debtor-card')].find(card=>card.dataset.cid===anchor.id);if(card){const shift=card.getBoundingClientRect().top-anchor.top;if(Math.abs(shift)>1)window.scrollTo({top:window.scrollY+shift,behavior:'instant'});}}
 if(focus){const input=$('#'+focus.id);if(input&&input!==active){input.value=focus.value;input.focus({preventScroll:true});if(Number.isInteger(focus.start)&&typeof input.setSelectionRange==='function')input.setSelectionRange(focus.start,focus.end);}}
}

function quarantineSyncChange(change,message){
 const pending=FreshySync.diff(remoteBase,FreshySync.shared(DB)),affected=[change];
 if(change.collection==='customers')affected.push(...pending.filter(c=>['debtors','cashsales'].includes(c.collection)&&c.value?.customerId===change.id));
 archiveSyncChanges(affected,message);const ids=new Set(affected.map(c=>c.collection+':'+c.id));
 const actor=FreshySync.clone(me());installRemote({actor,data:{...remoteBase,settings:remoteSettings||remoteBase.settings}},pending.filter(c=>!ids.has(c.collection+':'+c.id)));updateSyncNotice();
}
function installRemote(payload,preserve){
 if(typeof acceptRemote==='function')acceptRemote.signature=null;
 if(!payload||!payload.actor||!payload.data)throw Error('รูปแบบข้อมูลออนไลน์ไม่ถูกต้อง');
 const cfg=DB.settings.db;
 const approvedNotices=(payload.data.debtors||[]).filter(row=>row.paymentReviewStatus==='approved'&&row.paidBy===payload.actor.id&&remoteBase?.debtors?.some(old=>old.id===row.id&&old.paymentReviewStatus==='pending'));
 const defaults=defaultSettings();delete defaults.db;
 const data=Object.assign(Object.fromEntries(SUPA_COLS.map(k=>[k,k==='settings'?{}:[]])),payload.data);
 if(remoteBase&&String(remoteBase.settings?._resetRevision||'')!==String(data.settings?._resetRevision||'')){archiveSyncChanges(preserve,'ข้อมูลก่อนแอดมินล้างระบบ');preserve=[];}
 remoteRecorders=FreshySync.clone(payload.recorders||remoteRecorders||[]);
 remoteSettings=FreshySync.clone(data.settings||{});
 data.settings=Object.assign(defaults,remoteSettings);for(const key of ['business','header','email','docPrefix','backup'])data.settings[key]=Object.assign({},defaultSettings()[key],remoteSettings[key]||{});data.settings.email.alerts=Object.assign({},defaultSettings().email.alerts,remoteSettings.email?.alerts||{});delete data.settings.db;
 remoteBase=FreshySync.clone(data);
 const merged=FreshySync.overlay(data,preserve||[]);
 for(const k of SUPA_COLS){if(k==='settings')DB.settings=FreshySync.clone(merged[k]);else DB[k]=merged[k];}
 DB.settings.db=cfg;
 if(!DB.employees.some(e=>e.id===payload.actor.id))DB.employees.push(payload.actor);
 session={empId:payload.actor.id,loginAt:new Date().toISOString(),online:true};
 safeCache();if(typeof updateOperatingClock==='function'){updateOperatingClock(payload.serverTime);operatingPolicy=DB.settings.accessHours;enforceOperatingHours();}for(const row of approvedNotices)toast('รายการของ '+row.customerName+' ตรวจสอบและอนุมัติแล้ว','success');
}
async function rpc(name,body){
 const cfg=supaCfg();if(!cfg||!authIdentity)throw Error('กรุณาเข้าสู่ระบบออนไลน์');
 if(!['freshy_read','freshy_access_status'].includes(name)&&!(name==='freshy_customer_duplicates'&&body?.action==='list'))requireWritable();
 const client=authFor(cfg);
 const request=FreshySync.clone(body||{});
 if(name==='freshy_apply')for(const c of request.changes||[])if(c.collection==='settings')c.expected=FreshySync.clone(remoteSettings||c.expected||{});
 let result;
 try{result=await client.rpc(name,request);}catch(error){observeWriteFailure(error);throw error;}
 const {data,error}=result;
 if(error)observeWriteFailure({name:error.name,code:error.code,message:error.message,status:result.status});
 if(error){const failure=Error(error.message||'คำขอฐานข้อมูลล้มเหลว');failure.code=error.code;if(/ACCESS_HOURS_CLOSED/.test(error.message||'')){let detail;try{detail=JSON.parse(error.details);}catch{}if(typeof lockOperatingHours==='function'){updateOperatingClock(detail?.serverTime);lockOperatingHours(detail?.accessHours);}failure.code='ACCESS_HOURS_CLOSED';failure.message='อยู่นอกเวลาเข้าใช้งานที่แอดมินกำหนด';}throw failure;}
 if(typeof updateOperatingClock==='function')updateOperatingClock(data?.serverTime);
 return data;
}
async function supabaseFetch(){
 if(supabaseFetch.pending)return supabaseFetch.pending;
 const run=(async()=>{
 if(!supaCfg()||!authIdentity||navigator.onLine===false)return false;
 if(typeof operatingLocked!=='undefined'&&operatingLocked)return verifyOperatingAccess();
 if(syncReadPromise)return syncReadPromise;
 const paused=Boolean(writePauseMessage());
 if(!paused&&typeof retryPaymentCommands==='function')await retryPaymentCommands();
 if(syncPromise){await syncPromise;if(!authIdentity)return false;}
 if(!paused&&remoteBase&&!syncBlocked&&FreshySync.diff(remoteBase,FreshySync.shared(DB)).length)await flushOnline();
 syncBusy=true;
 const checkRevision=writeStateRevision;
 syncReadPromise=(async()=>{try{
  const payload=await rpc('freshy_read');
  acceptRemote(payload,remoteBase?FreshySync.diff(remoteBase,FreshySync.shared(DB)):[]);
  if(checkRevision===writeStateRevision)setWriteState('ready');
  if(paused&&!writePauseMessage()){
   syncBlocked=false;
   setTimeout(()=>{void flushOnline();void retryPaymentCommands();},0);
  }
  setStatus(syncIssues.length?'ข้อมูลอัปเดตแล้ว · '+syncIssues.length+' รายการต้องตรวจสอบ':'ข้อมูลตรงกับฐานข้อมูลแล้ว','ok');
  return true;
 }catch(error){observeWriteFailure(error);if(writeState!=='session')setWriteState('unavailable');setStatus('กำลังเชื่อมต่อฐานข้อมูลใหม่','warn');return false;}
 finally{syncBusy=false;syncReadPromise=null;updateSyncNotice();}})();return syncReadPromise;

 })();supabaseFetch.pending=run;
 try{return await run;}finally{supabaseFetch.pending=null;}
}
async function flushOnline(){
 if(typeof operatingLocked!=='undefined'&&operatingLocked)return false;
 if(syncPromise)return syncPromise;
 if(syncReadPromise){await syncReadPromise;return flushOnline();}
 if(!authIdentity||!remoteBase||syncBlocked||writePauseMessage())return false;
 flushOnline.lastError='';
 const initialChanges=FreshySync.diff(remoteBase,FreshySync.shared(DB));if(!initialChanges.length)return true;
 syncBusy=true;safeCache();setStatus('กำลังส่ง '+initialChanges.length+' รายการ','warn');
 syncPromise=(async()=>{try{
  let completed=0,batchSize=10,attempts=0;
  while(true){
   const before=FreshySync.shared(DB),pending=FreshySync.diff(remoteBase,before);if(!pending.length)break;
   if(++attempts>60){safeCache();clearTimeout(syncRetryTimer);syncRetryTimer=setTimeout(()=>flushOnline(),100);return false;}
   const chunk=pending.slice(0,batchSize);setStatus('ส่งแล้ว '+completed+' · รอส่ง '+pending.length,'warn');
   let payload;
   try{payload=await rpc('freshy_apply',{changes:chunk});}
   catch(error){
    if(/RESET_STALE/.test(error.message||'')){acceptRemote(await rpc('freshy_read'),FreshySync.diff(remoteBase,FreshySync.shared(DB)));toast('แอดมินล้างข้อมูลแล้ว · สำเนารายการเดิมยังเก็บไว้ในข้อมูลรอส่ง','info');return false;}
    if(/CONFLICT:/.test(error.message||'')){acceptRemote(await rpc('freshy_read'),FreshySync.diff(remoteBase,FreshySync.shared(DB)));continue;}
    if(/MEMBER_NOT_FOUND|JWT|PGRST202/.test(error.message||''))throw error;
    if(/FORBIDDEN|ONLY|REQUIRED|IMMUTABLE|INVALID|CLOSED|DUPLICATE|CUSTOMER_ARCHIVED/.test(error.message||'')){
     if(chunk.length>1){batchSize=1;continue;}
     quarantineSyncChange(chunk[0],error.message);toast('เก็บรายการที่ต้องตรวจสอบไว้แล้ว · รายการอื่นส่งต่อได้','info');continue;
    }
    throw error;
   }
   const during=FreshySync.diff(before,FreshySync.shared(DB));
   acceptRemote(payload,pending.slice(chunk.length).concat(during));lastSyncAt=Date.now();completed+=chunk.length;broadcastOnlineChange();
   updateSyncNotice();
  }
  syncRetryCount=0;clearTimeout(syncRetryTimer);setStatus(syncIssues.length?'บันทึกครบ · '+syncIssues.length+' รายการต้องตรวจสอบ':'บันทึกออนไลน์ครบ '+completed+' รายการ','ok');syncViewDirty=true;refreshSyncedView();return true;
 }catch(error){
  observeWriteFailure(error);
  flushOnline.lastError=error.message;syncBlocked=/MEMBER_NOT_FOUND|PGRST202|JWT/.test(error.message);
  safeCache();syncRetryCount=Math.min(syncRetryCount+1,6);const wait=Math.min(30000,1000*Math.pow(2,syncRetryCount-1));
  setStatus(syncBlocked?'บัญชีต้องตรวจสอบ · ข้อมูลรอส่งยังอยู่':'เก็บรายการไว้ในเครื่อง · ส่งซ้ำอัตโนมัติ','warn');clearTimeout(syncRetryTimer);if(!syncBlocked)syncRetryTimer=setTimeout(()=>flushOnline(),wait);return false;
 }finally{syncBusy=false;syncPromise=null;updateSyncNotice();}})();return syncPromise;
}
function supabasePush(){if(!authIdentity||!remoteBase)return;clearTimeout(syncTimer);syncTimer=setTimeout(()=>flushOnline(),350);}
// Keep the foreground/debt retry cadence; a hidden idle admin needs only a fallback.
const LIVE_POLL_VISIBLE_MS=15000,LIVE_POLL_HIDDEN_ADMIN_MS=60000;
let liveRefreshState=null;
function liveRefreshSession(){
 const identity=authIdentity,url=supaCfg()?.url;
 if(!identity||!url){clearTimeout(liveRefreshState?.broadcastTimer);liveRefreshState=null;return null;}
 if(liveRefreshState?.identity!==identity||liveRefreshState?.url!==url){
  clearTimeout(liveRefreshState?.broadcastTimer);
  liveRefreshState={identity,url,lastStartedAt:null,pending:null,followUp:false,forceReviews:false,broadcastTimer:null};
 }
 return liveRefreshState;
}
// The review list has its own single-flight promise. It must never hold up
// freshy_read or a payment retry when the list response is slow.
async function refreshLiveReviews(state,force){
 const review=customerReviewSession();
 // A list started before the invalidation may still contain the old decision.
 if(force&&review.pending)await review.pending;
 if(liveRefreshSession()!==state||!isAdmin()||operatingLocked||navigator.onLine===false)return;
 const loaded=await loadCustomerReviews(force);
 if(liveRefreshSession()!==state||!isAdmin())return;
 if(loaded)queueDuplicateAlert();
 else if(force)state.forceReviews=true;
}
async function refreshLiveData(reason='event'){
 const state=liveRefreshSession();
 if(!state||navigator.onLine===false)return false;
 const visible=document.visibilityState==='visible',admin=isAdmin();
 if(reason==='poll'){
  if(!visible&&!admin)return false;
  const paymentPending=admin&&!visible&&paymentQueue().some(command=>!command.failed);
  // The timer already runs every 15s. Do not push a visible/urgent poll back
  // by another full tick just because a broadcast arrived between ticks.
  if(state.pending)return false;
  if(!visible&&!paymentPending&&state.lastStartedAt!==null&&Date.now()-state.lastStartedAt<LIVE_POLL_HIDDEN_ADMIN_MS)return false;
 }
 if(reason==='online'&&admin)state.forceReviews=true;
 if(state.pending){
  // An event received after a read started may describe a newer commit.
  if(reason==='broadcast'||reason==='online')state.followUp=true;
  return state.pending;
 }
 // Consume a scheduled broadcast if an explicit refresh/poll already covers it.
 clearTimeout(state.broadcastTimer);state.broadcastTimer=null;
 state.pending=(async()=>{
  let ok=false;
  do{
   state.followUp=false;
   clearTimeout(state.broadcastTimer);state.broadcastTimer=null;
   const forceReviews=state.forceReviews;
   state.forceReviews=false;
   state.lastStartedAt=Date.now();
   ok=await supabaseFetch();
   if(liveRefreshSession()!==state)return false;
   if(navigator.onLine===false){state.forceReviews=state.forceReviews||forceReviews;return false;}
   if(isAdmin()){
    if(ok)void refreshLiveReviews(state,forceReviews).catch(()=>{
     // Retain an invalidation for the next normal cycle, without a retry loop.
     if(forceReviews)state.forceReviews=true;
    });
    else if(forceReviews)state.forceReviews=true;
   }
  }while(state.followUp&&liveRefreshSession()===state&&navigator.onLine!==false);
  return ok;
 })();
 try{return await state.pending;}finally{state.pending=null;}
}
async function startRealtime(){
 const state=liveRefreshSession();
 if(!state)return;
 const client=authFor(supaCfg());
 if(realtimeChannel){try{await client.removeChannel(realtimeChannel);}catch(e){}}
 if(liveRefreshSession()!==state)return;
 // Broadcast carries no business data; receivers fetch only after a successful commit.
 // This avoids the high CPU cost of decoding Postgres WAL on small Supabase plans.
 realtimeChannel=client.channel('freshy-data-v1',{config:{broadcast:{self:false}}})
  .on('broadcast',{event:'freshy-updated'},message=>{
   if(liveRefreshSession()!==state||navigator.onLine===false)return;
   if(document.visibilityState!=='visible'&&!isAdmin())return;
   if(message?.payload?.customerReviews&&isAdmin())state.forceReviews=true;
   // Batch a burst of events, including review events, into one read cycle.
   if(state.broadcastTimer===null)state.broadcastTimer=setTimeout(()=>{
    state.broadcastTimer=null;
    if(liveRefreshSession()===state&&(document.visibilityState==='visible'||isAdmin()))void refreshLiveData('broadcast');
   },700);
  })
  .subscribe(status=>{if(status==='SUBSCRIBED'&&session&&!syncBusy&&!syncBlocked&&!FreshySync.diff(remoteBase,FreshySync.shared(DB)).length)setStatus('เชื่อมต่อฐานข้อมูลแบบเรียลไทม์','ok');});
}
function broadcastOnlineChange(customerReviews=false){
 if(isAdmin())queueDuplicateAlert();
 if(!realtimeChannel)return;
 try{realtimeChannel.send({type:'broadcast',event:'freshy-updated',payload:{at:Date.now(),...(customerReviews?{customerReviews:true}:{})}});}catch(e){}
}
async function supabaseTest(cfg){
 try{const client=authFor(cfg);const {data,error}=await client.auth.getSession();if(error)throw error;
 if(!data.session)return {ok:false,error:'บันทึก URL/Key แล้ว ออกจากระบบสาธิตและเข้าสู่ระบบด้วยอีเมล/รหัสผ่านจริง'};
 const result=await client.rpc('freshy_read');if(result.error)throw result.error;return {ok:true};
 }catch(e){return {ok:false,error:e.message};}
}
function dbSave(){
 for(const k of SUPA_COLS)if(k!=='settings'&&Array.isArray(DB[k]))DB[k].forEach(x=>{if(!x.id)x.id=uid();});
 const cached=safeCache();supabasePush();return cached;
}
async function resolvePending(){
 if(!authIdentity||!remoteBase){toast('เข้าสู่ระบบออนไลน์ก่อน','error');return;}
 const changes=FreshySync.diff(remoteBase,FreshySync.shared(DB));
 const rows=syncIssues.map((item,index)=>{const c=item.change,v=c.value||c.expected||{},current=(remoteBase[c.collection]||[]).find(x=>x.id===c.id)||{},label=v.customerName||v.name||v.code||v.action||c.id,oldReset=/ก่อนแอดมินล้าง/.test(item.reason);return '<tr><td><input type="checkbox" class="retry-issue" value="'+index+'" '+(oldReset?'disabled':'')+' aria-label="เลือก '+esc(label)+'"></td><td>'+esc(label)+'<small>'+esc(oldReset?'สำเนาก่อนล้างระบบ':syncErrorText(item.reason))+'</small></td><td>'+esc(current.total??current.name??current.status??'—')+'</td><td>'+esc(v.total??v.name??v.status??'—')+'</td></tr>';}).join('');
 openModal('<div class="modal-head"><h3>สถานะการบันทึกข้อมูล</h3><button class="x" onclick="closeModal()">×</button></div><div class="modal-body"><p>รอส่ง '+changes.length+' รายการ · ต้องตรวจสอบ '+syncIssues.length+' รายการ</p><p class="help-text">ระบบส่งรายการที่ถูกต้องต่อได้โดยอัตโนมัติ สำเนารายการที่มีปัญหายังอยู่ในเครื่อง เลือกเฉพาะรายการที่ต้องการใช้ข้อมูลของคุณแทนค่าออนไลน์แล้วส่งใหม่</p>'+ (rows?'<div class="tbl-scroll"><table class="tbl sync-review"><thead><tr><th>เลือก</th><th>รายการ</th><th>ออนไลน์</th><th>ข้อมูลของคุณ</th></tr></thead><tbody>'+rows+'</tbody></table></div>':'<div class="sync-empty"><i data-lucide="cloud-check"></i><b>'+(changes.length?'กำลังส่งรายการเข้าฐานข้อมูล':'ข้อมูลบันทึกครบแล้ว')+'</b></div>')+'</div><div class="modal-foot"><button class="btn btn-ghost" id="exportPending">ดาวน์โหลดสำเนา</button><button class="btn btn-primary" id="retryPending">ส่งรายการที่เลือก / ซิงก์อีกครั้ง</button></div>');
 $('#exportPending').onclick=()=>downloadSystemSnapshot({exportedAt:new Date().toISOString(),changes,issues:syncIssues},'freshy-pending');
 $('#retryPending').onclick=async()=>{try{const selected=[...document.querySelectorAll('.retry-issue:checked')].map(el=>+el.value);await supabaseFetch();const next=[];for(const index of selected){const item=syncIssues[index];if(!item||/ก่อนแอดมินล้าง/.test(item.reason))continue;const change=item.change,expected=change.collection==='settings'?remoteBase.settings:(remoteBase[change.collection]||[]).find(x=>x.id===change.id)||null;next.push({...change,expected});}const remaining=syncIssues.filter((_,index)=>!selected.includes(index));const current=FreshySync.diff(remoteBase,FreshySync.shared(DB));syncIssues=remaining;installRemote({actor:me(),data:{...remoteBase,settings:remoteSettings||remoteBase.settings}},current.concat(next));syncBlocked=false;safeCache();closeModal();await flushOnline();refreshSyncedView();}catch(error){toast(error.message,'error');}};
}
function syncErrorText(message){if(/CUSTOMER_ARCHIVED/.test(message))return 'ลูกค้ารายนี้ถูกเก็บในทะเบียนชื่อซ้ำ กรุณาตรวจสอบลูกค้าที่ใช้งานอยู่';if(/CONFLICT|เครื่องอื่น/.test(message))return 'ข้อมูลถูกแก้จากเครื่องอื่น';if(/OWNER|FORBIDDEN|ONLY|IMMUTABLE/.test(message))return 'ต้องตรวจสอบสิทธิ์หรือส่งคำขอให้แอดมิน';if(/DUPLICATE/.test(message))return 'มีข้อมูลหรือรหัสซ้ำ';if(/INVALID|REQUIRED/.test(message))return 'ข้อมูลบางช่องยังไม่ถูกต้องหรือไม่ครบ';return message;}
window.resolvePending=resolvePending;
function downloadSystemSnapshot(data,label){
 const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');
 a.href=url;a.download=(label||'freshywater-backup')+'-'+todayStr()+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1200);
}
function openRealReset(){
 if(!isAdmin())return;
 openModal(`<div class="modal-head"><h3>ล้างข้อมูลระบบ</h3><button class="x" onclick="closeModal()">×</button></div><div class="modal-body"><p>เลือกข้อมูลที่ต้องการล้างจากฐานข้อมูลจริง การล้างไม่สามารถย้อนกลับได้ ควรดาวน์โหลดสำรองก่อน</p><label class="perm-item"><input type="radio" name="resetMode" value="partial" checked> ล้างเฉพาะข้อมูลที่เลือก</label><label class="perm-item"><input type="radio" name="resetMode" value="all"> ล้างระบบทั้งหมด</label><div id="resetCategories" class="perm-grid">${Object.entries(FreshyData.resetCategories).map(([k,label])=>`<label class="perm-item"><input type="checkbox" class="reset-category" value="${k}"> ${esc(label)}</label>`).join('')}</div><p class="help-text">ล้างทั้งหมด: ลบลูกค้า ลูกหนี้ ประวัติรับชำระ ขายสด พนักงานอื่น เอกสาร QR อีเมล ข้อมูลในหน้ากู้คืน และการตั้งค่า เก็บบัญชีแอดมินที่ใช้งานอยู่ การเชื่อมต่อ และบันทึกการล้างครั้งนี้ไว้ บัญชีเข้าสู่ระบบของพนักงานจะหมดสิทธิ์เข้าโรงงาน</p><div class="field"><label>รหัสยืนยันการล้างข้อมูล</label><input type="password" id="resetCode" autocomplete="off" inputmode="numeric" maxlength="4" placeholder="กรอกรหัสยืนยัน"></div><p id="resetError" role="alert"></p></div><div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button><button class="btn btn-danger" id="confirmReset">ยืนยันล้างข้อมูล</button></div>`);
 document.querySelectorAll('[name="resetMode"]').forEach(el=>el.onchange=()=>{const all=document.querySelector('[name="resetMode"]:checked').value==='all';document.querySelectorAll('.reset-category').forEach(x=>{x.disabled=all;});});
 $('#confirmReset').onclick=async()=>{
  const full=document.querySelector('[name="resetMode"]:checked').value==='all',categories=[...document.querySelectorAll('.reset-category:checked')].map(x=>x.value),code=$('#resetCode').value;
  if(!full&&!categories.length){$('#resetError').textContent='กรุณาติ๊กเลือกข้อมูลอย่างน้อยหนึ่งส่วน';return;}
  if(!['7716','7816'].includes(code)){$('#resetError').textContent='รหัสยืนยันไม่ถูกต้อง';return;}
  const btn=$('#confirmReset');btn.disabled=true;btn.textContent='กำลังล้างข้อมูล…';
  try{
   if(authIdentity){if(!(await flushOnline()))throw Error('ต้องบันทึกข้อมูลรอส่งให้สำเร็จก่อนล้าง');if(!full&&categories.includes('emailLogs')&&DB.sentEmails.some(x=>x.type==='deleted-debt'&&x.status==='deleted'))throw Error('ยังมีข้อมูลที่ลบรอกู้คืน จึงไม่ล้างประวัติส่วนนี้เพื่อรักษาสำเนากู้คืน');const payload=await rpc('freshy_reset',{categories,confirmation_code:code,expected_revision:remoteBase.settings._resetRevision||'',full_reset:full});installRemote(payload,[]);broadcastOnlineChange();}
   else{const actor=FreshySync.clone(me()),connection=DB.settings.db;const removed=DB.debtors.filter(d=>full||categories.includes('customers')||categories.includes(d.status==='paid'?'paid':'unpaid')).map(d=>d.id);if(full){for(const k of SUPA_COLS)DB[k]=k==='settings'?defaultSettings():[];DB.employees=[actor];}
    else{DB.debtors=DB.debtors.filter(d=>!removed.includes(d.id));DB.approvals=DB.approvals.filter(a=>!removed.includes(a.debtorId));for(const k of categories){if(['customers','cashsales','products','villages','audit','approvals'].includes(k))DB[k]=[];if(k==='employees')DB.employees=[actor];if(k==='settings')DB.settings=defaultSettings();if(k==='documents')DB.sentEmails=DB.sentEmails.filter(x=>x.type!=='document');if(k==='emailLogs')DB.sentEmails=DB.sentEmails.filter(x=>['document','deleted-debt'].includes(x.type));}}
    DB.settings.db=connection;DB.settings._resetRevision=uid();audit('ล้างข้อมูล',full?'ทั้งหมด (เก็บแอดมินปัจจุบัน)':categories.join(', '));safeCache();}
   closeModal();refreshUserChip();renderPage();toast(authIdentity?'ล้างข้อมูลที่เลือกจากฐานข้อมูลแล้ว':'ล้างข้อมูลในโหมดสาธิตแล้ว','success');
  }catch(e){$('#resetError').textContent=e.message;btn.disabled=false;btn.textContent='ยืนยันล้างข้อมูล';}
 };
}
async function exportSettingsCsv(){
 if(!isAdmin())return;try{if(authIdentity){if(!(await flushOnline()))throw Error('กรุณาบันทึกข้อมูลรอส่งก่อนดาวน์โหลด');installRemote(await rpc('freshy_read'),[]);}const kind=$('#csvKind').value,blob=new Blob([FreshyFeatures.csv(FreshyData.headers,FreshyData.cells(DB,kind))],{type:'text/csv;charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='freshy-'+kind+'-'+todayStr()+'.csv';a.click();URL.revokeObjectURL(url);toast('ดาวน์โหลด CSV แล้ว','success');}catch(e){toast(e.message,'error');}
}
async function previewCsvImport(file){
 if(!isAdmin()||!file)return;try{if(file.size>2000000)throw Error('ไฟล์ CSV ต้องไม่เกิน 2 MB');if(authIdentity){if(!(await flushOnline()))throw Error('กรุณาบันทึกข้อมูลรอส่งก่อนนำเข้า');installRemote(await rpc('freshy_read'),[]);}const text=await file.text(),plan=FreshyData.plan(text,DB,me(),uid),expectedRevision=DB.settings._resetRevision||'';const c=plan.counts;
 openModal(`<div class="modal-head"><h3>ตรวจสอบก่อนนำเข้า CSV</h3><button class="x" onclick="closeModal()">×</button></div><div class="modal-body"><p>${esc(file.name)} · ${plan.rows} แถว</p><p>ลูกค้าใหม่ ${c.customers} · ลูกหนี้ค้างชำระใหม่ ${c.debtors}<br>ปรับปรุงข้อมูลเดิม ${c.updated} · ข้ามข้อมูลซ้ำ ${c.skipped}</p><p>นำเข้าเฉพาะลูกค้าและลูกหนี้ค้างชำระ โดยคงประวัติรับชำระไว้ทั้งหมด</p><p id="importError" role="alert"></p></div><div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button><button class="btn btn-primary" id="confirmCsvImport" ${plan.changes.length?'':'disabled'}>ยืนยันนำเข้า</button></div>`);
 $('#confirmCsvImport').onclick=async()=>{const btn=$('#confirmCsvImport');btn.disabled=true;try{if(authIdentity){const result=await apiRequest('/api/data-import',{method:'POST',body:JSON.stringify({csv:text,expectedRevision})});installRemote(result.payload,[]);broadcastOnlineChange();}else{const next=FreshySync.overlay(FreshySync.shared(DB),plan.changes);for(const k of ['customers','debtors'])DB[k]=next[k];audit('นำเข้า CSV',plan.rows+' แถว');dbSave();}closeModal();renderPage();toast('นำเข้า CSV สำเร็จ','success');}catch(e){$('#importError').textContent=e.message;btn.disabled=false;}};
 }catch(e){toast(e.message,'error');}
}

async function clearDemoData(){
 if(!isAdmin())return;const keys=['customers','debtors','cashsales','approvals'];const count=keys.reduce((s,k)=>s+DB[k].filter(x=>x.isDemo===true).length,0);if(!count){toast('ไม่มีรายการที่ระบุว่าเป็นข้อมูลจำลอง ข้อมูลจริงยังคงอยู่','info');return;}
 if(!confirm('ล้างเฉพาะข้อมูลจำลอง '+count+' รายการ? ข้อมูลจริง ผู้ใช้ และค่าตั้งค่าจะคงอยู่'))return;
 downloadSystemSnapshot({exportedAt:new Date().toISOString(),data:FreshySync.shared(DB)},'freshy-before-demo-reset');for(const key of keys)DB[key]=DB[key].filter(x=>x.isDemo!==true);audit('ล้างข้อมูลจำลอง',count+' รายการ');dbSave();const online=authIdentity?await flushOnline():true;toast(online?'ล้างข้อมูลจำลองแล้ว ค่าตั้งค่าและข้อมูลจริงยังอยู่':'รายการล้างยังรอส่ง กรุณาตรวจสถานะฐานข้อมูล',online?'success':'info');renderPage();
}
function configureLogin(){
 const online=DB.settings.db.mode==='supabase';
 const deploymentLocked=!!(window.FRESHY_CONFIG&&window.FRESHY_CONFIG.mode==='supabase');
 const configured=!!supaCfg();
 const isPreview = !!window.FRESHY_PREVIEW;
 const bound = useDeviceLogin();
 $('#deviceLoginFields').hidden = !bound;
 $('#loginPassword').required = bound;
 $('#onlineLogin').hidden = bound || !configured;
 $('#legacyEmployeeCode').required = !bound && configured;
 $('#legacyPassword').required = !bound && configured;
 const activePassword = $(bound?'#loginPassword':'#legacyPassword');
 activePassword.parentElement.append($('#revealDemoCode'));
 $('#revealDemoCode').disabled = !configured&&!bound;
 if (!bound) {
   // Keep the current dated rollout and verified Supabase entry point usable.
   localStorage.removeItem('freshy_login_codes_v1');
   boundLoginReady = configured;
   $('#loginBtn').disabled = !configured;
 }
 $('#loginPrivacyPreview').hidden = !isPreview;
 const privacy = $('#loginPrivacyPolicy');
 const policyPath = window.FRESHY_CONFIG?.employeePrivacyPath;
 privacy.hidden = isPreview || typeof policyPath !== 'string' || !/^\/(?![\/\\])[^\\]*$/.test(policyPath);
 if (!privacy.hidden) privacy.href = policyPath;
 $('#loginPrivacy').hidden = !isPreview && privacy.hidden;
 if (isPreview) {
   const account = previewLoginAccount();
   showBoundLoginAccount(account?.name, account ? '' : 'บัญชีทดลองนี้ไม่พร้อมใช้งาน');
 } else if (bound && online && configured) {
   void loadBoundLoginAccount();
 } else if (bound) {
   showBoundLoginAccount('', 'ติดต่อผู้ดูแลเพื่อเปิดใช้งานระบบ');
 }
 $('#useDemo').classList.toggle('hidden',deploymentLocked||window.FRESHY_PREVIEW);
 $('#connectionSetup').classList.toggle('hidden',configured||deploymentLocked||window.FRESHY_PREVIEW);
 $('#loginPreviewNote').textContent=online?'โรงน้ำดื่ม เฟรชชี่ วอเตอร์':'โหมดสาธิต · ข้อมูลตัวอย่างในเครื่องนี้';
 $('#connectUrl').value=DB.settings.db.supabaseUrl||'';$('#connectKey').value=DB.settings.db.supabaseKey||'';
 $('#connectAdmin').value=DB.settings.db.adminEmail||'';
}
function resumeCachedOnline(user){
 let cached=loadDraft();
 if(!cached||!cached.base||!cached.data)return false;
 syncIssues=cached.issues||[];remoteRecorders=cached.recorders||[];const data=cached.data,employee=(data.employees||[]).find(e=>String(e.email||'').toLowerCase()===String(user.email||'').toLowerCase());
 if(!employee)return false;
 const cfg=DB.settings.db;
 for(const k of SUPA_COLS){if(k==='settings')DB.settings=Object.assign(defaultSettings(),data.settings||{});else DB[k]=data[k]||[];}
 DB.settings.db=cfg;remoteBase=FreshySync.shared(cached.base);remoteSettings=FreshySync.clone(cached.rawSettings||remoteBase.settings);session={empId:employee.id,loginAt:new Date().toISOString(),online:true,cached:true};
 return true;
}
async function hydrateOnline(){
 const checkRevision=writeStateRevision;
 const payload=await rpc('freshy_read'),cached=loadDraft();
 if(cached?.base&&cached.data){syncIssues=cached.issues||[];let pending=FreshySync.diff(cached.base,cached.data);if(String(cached.base.settings?._resetRevision||'')!==String(payload.data.settings?._resetRevision||'')){archiveSyncChanges(pending,'ข้อมูลก่อนแอดมินล้างระบบ');pending=[];}acceptRemote(payload,pending);}else{installRemote(payload,[]);lastSyncAt=Date.now();}
 syncBlocked=false;
 if(checkRevision===writeStateRevision)setWriteState('ready');
 if(cached?.base&&cached.data)await flushOnline();
 enterApp();
}
async function resumeOnline(){
 const cfg=supaCfg();if(!cfg)return;
 try{const client=authFor(cfg);const {data,error}=await client.auth.getSession();if(error)throw error;
 if(!data.session)return;
 // getSession reads the verified Supabase session from local storage instantly.
 // Do not block the first screen on an additional network getUser request.
 authIdentity=data.session.user;setWriteState('checking');
 if(!legacyQrCustomer&&resumeCachedOnline(authIdentity)){
  if(!(await authorizeCachedOperatingSession()))return;
  enterApp();setStatus('เปิดระบบจากข้อมูลจริงล่าสุด · กำลังซิงก์เบื้องหลัง','warn');
  client.auth.getUser().then(v=>{if(v.error)throw v.error;return hydrateOnline();}).catch(error=>{observeWriteFailure(error);setStatus('ใช้ข้อมูลที่เปิดไว้ · กำลังเชื่อมต่อฐานข้อมูลใหม่','warn');});
  return;
 }
 const verified=await client.auth.getUser();if(verified.error)throw verified.error;authIdentity=verified.data.user;await hydrateOnline();
 }catch(e){
  observeWriteFailure(e);
  if(e.code==='ACCESS_HOURS_CLOSED'||operatingLocked)return;
  if(!legacyQrCustomer&&authIdentity&&resumeCachedOnline(authIdentity)&&isAdmin()){enterApp();setStatus('ฐานข้อมูลกำลังเชื่อมต่อใหม่ · ใช้ข้อมูลล่าสุดในเครื่อง','warn');setTimeout(()=>supabaseFetch(),2500);return;}
  session=null;$('#loginScreen').classList.remove('hidden');$('#appShell').classList.add('hidden');toast('ยืนยันบัญชีแล้ว แต่ฐานข้อมูลยังไม่พร้อม กรุณาลองอีกครั้ง','error');
 }
}
function dbAdd(col,doc,save=true){requireWritable();if(DB.settings.db.mode==='demo'&&['customers','debtors','cashsales','approvals'].includes(col))doc.isDemo=true;doc.id=doc.id||uid();DB[col].push(doc);if(save)dbSave();return doc;}
function dbUpdate(col,id,patch){requireWritable();const i=DB[col].findIndex(x=>x.id===id);if(i>=0){Object.assign(DB[col][i],patch);dbSave();return DB[col][i];}return null;}
function dbRemove(col,id){requireWritable();DB[col]=DB[col].filter(x=>x.id!==id);dbSave();}
function audit(action,detail,save=true){dbAdd('audit',{ts:new Date().toISOString(),userId:(me()||{}).id||'system',userName:(me()||{}).name||'ระบบ',action,detail},save);}

/* ---------- session / auth ---------- */
function me(){if(!session)return null;return DB.employees.find(e=>e.id===session.empId)||null;}
function isAdmin(){const u=me();return !!(u&&u.role==='admin');}
function canSee(page){const u=me();if(!u)return false;if(u.role==='admin'||['dailyDebts','dashboard','debtorsNai','debtorsOther','debtorsPhu','debtorsDistricts','paymentsNai','paymentsOther','paymentsKaset','paymentsPhu','customersNai','customersOther','cashsales','approvals'].includes(page))return true;return !!(u.permissions&&u.permissions.pages&&u.permissions.pages[page]);}
function canPrint(){const u=me();return !!(u&&(u.role==='admin'||u.permissions.canPrint));}
function canEmail(){const u=me();return !!(u&&(u.role==='admin'||u.permissions.canEmail));}
function canManageRecord(row){const id=me()?.id;return !!row&&(isAdmin()||row.createdBy===id||row.responsibleBy===id||row.paidBy===id);}
function scopeRows(rows){return rows;}
function recorderName(id){return (DB.employees.find(e=>e.id===id)||remoteRecorders.find(e=>e.id===id)||{}).name||'-';}

/* ---------- email alerts (ส่งผ่าน /api/email ถ้าตั้งค่าไว้ มิฉะนั้นบันทึก log) ---------- */
async function sendAlert(type,subject,bodyHtml,toOverride,reportOptions={}){
 const pause=writePauseMessage();if(pause){if(type==='report')toast(pause,'error');return false;}
 const em=DB.settings.email;const alertKey={undo:'undoRequest'}[type]||type;if(type!=='report'&&em.alerts?.[alertKey]===false)return false;
 if(!em.enabled){if(type==='report')toast('ยังไม่เปิดการส่งอีเมล กรุณาเปิดใช้งานในหน้าตั้งค่าอีเมลครั้งแรก','error');return false;}
 const entry={id:uid(),createdBy:(me()||{}).id||'demo',ts:new Date().toISOString(),type,to:toOverride||em.adminEmail||'',subject,body:bodyHtml,status:em.enabled&&em.adminEmail?'กำลังส่ง':'ร่าง (ยังไม่เปิดอีเมล)'};
 DB.sentEmails.unshift(entry);dbSave();
 if(!em.enabled||!entry.to){if(type==='report')toast('กรุณาระบุอีเมลผู้รับรายงาน','error');return false;}
 if(!authIdentity){entry.status='ไม่ได้ส่ง — ต้องเข้าสู่ระบบออนไลน์';dbSave();if(type==='report')toast('กรุณาเข้าสู่ระบบออนไลน์ก่อนส่งรายงาน','error');return false;}
 try{
  if(!(await flushOnline()))throw Error('ค่าตั้งค่าหรือข้อมูลรายงานยังบันทึกออนไลน์ไม่สำเร็จ กรุณาซิงก์แล้วลองส่งอีกครั้ง');
  const j=await apiRequest('/api/email',{method:'POST',body:JSON.stringify({type,to:entry.to,subject,html:bodyHtml,format:reportOptions.format,snapshot:reportOptions.snapshot})});
  Object.assign(DB.sentEmails.find(x=>x.id===entry.id)||entry,{status:'ผู้ให้บริการรับอีเมลแล้ว',providerId:j.id||''});dbSave();return true;
 }catch(e){(DB.sentEmails.find(x=>x.id===entry.id)||entry).status='ส่งไม่สำเร็จ: '+e.message;dbSave();toast('อีเมลส่งไม่สำเร็จ: '+e.message,'error');return false;}
}

/* ============================================================
   NAV / ROUTER
   ============================================================ */
const PAGES=[
  {id:'dashboard',label:'ภาพรวมระบบ',icon:'layout-dashboard',group:'หลัก'},
  {id:'debtorsNai',label:'ลูกหนี้ค้างชำระ · บ้านนาไฮ',icon:'home',group:'ลูกหนี้ค้างชำระ'},
  {id:'debtorsOther',label:'ลูกหนี้เขตเกษตรสมบูรณ์',icon:'map-pinned',group:'ลูกหนี้ค้างชำระ'},
  {id:'debtorsPhu',label:'ลูกหนี้เขตภูเขียว',icon:'map-pin',group:'ลูกหนี้ค้างชำระ'},
  {id:'debtorsDistricts',label:'อำเภออื่น / รอระบุอำเภอ',icon:'map',group:'ลูกหนี้ค้างชำระ'},
  {id:'paymentsNai',label:'ประวัติรับชำระ · บ้านนาไฮ',icon:'circle-check-big',group:'ประวัติรับชำระ'},
  {id:'paymentsKaset',label:'ประวัติรับชำระ · เขตเกษตรสมบูรณ์',icon:'map-pinned',group:'ประวัติรับชำระ'},
  {id:'paymentsPhu',label:'ประวัติรับชำระ · เขตภูเขียว',icon:'map-pin',group:'ประวัติรับชำระ'},
  {id:'paymentsOther',label:'ประวัติรับชำระ · บ้านอื่น ๆ',icon:'circle-check-big',group:'ประวัติรับชำระ'},
  {id:'dailyDebts',label:'ข้อมูลลูกหนี้รายวัน',icon:'calendar-days',group:'ประวัติรับชำระ'},
  {id:'customersNai',label:'จัดการข้อมูลลูกค้า · บ้านนาไฮ',icon:'users',group:'ข้อมูลลูกค้า'},
  {id:'customersOther',label:'จัดการข้อมูลลูกค้า · บ้านอื่น ๆ',icon:'users',group:'ข้อมูลลูกค้า'},
  {id:'duplicateCustomers',label:'ทะเบียนชื่อซ้ำที่ลบออก',icon:'archive-restore',group:'ข้อมูลลูกค้า',admin:true},
  {id:'cashsales',label:'รายงานลูกค้าจ่ายสด',icon:'receipt-text',group:'ข้อมูลลูกค้า'},
  {id:'approvals',label:'ตรวจสอบการรับชำระ',icon:'clipboard-check',group:'ประวัติรับชำระ'},
  {id:'employees',label:'จัดการพนักงาน',icon:'user-cog',group:'จัดการระบบ',admin:true},
  {id:'deletedRecovery',label:'กู้คืนข้อมูลที่ลบ',icon:'archive-restore',group:'จัดการระบบ',admin:true},
  {id:'invoiceDocuments',label:'จัดการใบแจ้งหนี้',icon:'file-text',group:'เอกสารใบแจ้งหนี้',admin:true},
  {id:'invoiceTemplates',label:'แบบฟอร์มใบแจ้งหนี้',icon:'panels-top-left',group:'เอกสารใบแจ้งหนี้',admin:true},
  {id:'signatures',label:'ลายเซ็นเอกสาร',icon:'pen-line',group:'เอกสารใบแจ้งหนี้',signing:true},
  {id:'documentHistory',label:'ประวัติเลขที่เอกสาร / การพิมพ์',icon:'files',group:'จัดการระบบ',admin:true},
  {id:'audit',label:'ประวัติการแก้ไข',icon:'history',group:'จัดการระบบ',admin:true},
  {id:'settings',label:'การตั้งค่า',icon:'settings',group:'จัดการระบบ',admin:true}
];
let currentPage='dashboard',lastNavMarkup='';
function renderNav(){
  const nav=$('#navMenu'); let html=''; let lastGroup='';
  PAGES.forEach(p=>{
    if(p.admin&&!isAdmin())return;
    if(p.id==='debtorsDistricts'&&!districtsOutsideMain().length&&currentPage!==p.id)return;
    if(!canSee(p.id)&&!p.admin&&!p.signing)return;
    if(p.group!==lastGroup){html+='<div class="nav-group-label">'+esc(p.group)+'</div>';lastGroup=p.group;}
    const badge=(p.id==='approvals')?('<span class="badge">'+DB.approvals.filter(a=>a.status==='pending'&&DB.debtors.some(d=>d.id===a.debtorId)).length+'</span>'):'';
    html+='<button class="nav-item'+(currentPage===p.id?' active':'')+'" data-page="'+p.id+'"'+(currentPage===p.id?' aria-current="page"':'')+'><i data-lucide="'+p.icon+'"></i><span>'+esc(p.label)+'</span>'+badge+'</button>';
  });
  if(html===lastNavMarkup)return;
  lastNavMarkup=html;
  nav.innerHTML=html;
  nav.querySelectorAll('.nav-item').forEach(b=>b.addEventListener('click',()=>navigate(b.dataset.page)));
  renderIcons();
}
function navigate(page){
  const p=PAGES.find(x=>x.id===page);if(!p)return;
  if(p.admin&&!isAdmin()){toast('คุณไม่มีสิทธิ์เข้าถึงหน้านี้','error');return;}
  if(!canSee(page)&&!p.admin&&!p.signing){toast('แอดมินยังไม่เปิดสิทธิ์หน้านี้ให้คุณ','error');return;}
  if(currentPage==='deletedRecovery'&&page!==currentPage)lockRecovery();
  if (currentPage !== page && DEBT_REGIONS[page]) debtorSearch = '';
  currentPage=page;
  $('#pageTitle').innerHTML='<i data-lucide="'+p.icon+'"></i> '+esc(p.label);
  renderNav(); renderPage();
  setSidebarOpen(false, mobileNavigation.matches && sidebar.classList.contains('open'));
  renderIcons();
  window.scrollTo(0,0);
}

/* ============================================================
   RENDER PAGE
   ============================================================ */
function renderPage(){
  if(currentPage==='invoiceDocuments'&&invoiceEditing&&document.querySelector('#invoiceDraftPaper'))return;
  if(currentPage==='invoiceTemplates'&&invoiceTemplateDirty&&document.querySelector('#invoiceTemplateCanvas'))return;
  const c=$('#pageContent');
  c.dataset.page = currentPage;
  const fn={dailyDebts:renderDailyDebts,dashboard:renderDashboard,debtorsNai:()=>renderDebtors('nai'),debtorsOther:()=>renderDebtors('kaset'),debtorsPhu:()=>renderDebtors('phu'),debtorsDistricts:()=>renderDebtors('extra'),
    paymentsNai:()=>renderPayments('nai'),paymentsKaset:()=>renderPayments('kaset'),paymentsPhu:()=>renderPayments('phu'),paymentsOther:()=>renderPayments('other'),
    customersNai:()=>renderCustomers('nai'),customersOther:()=>renderCustomers('other'),duplicateCustomers:renderArchivedCustomers,
    signatures:renderSignatures,invoiceDocuments:renderInvoiceDocuments,invoiceTemplates:renderInvoiceTemplates,deletedRecovery:renderDeletedRecovery,documentHistory:renderDocumentHistory,cashsales:renderCashsales,approvals:renderApprovals,employees:renderEmployees,audit:renderAudit,settings:renderSettings};
  (fn[currentPage]||renderDashboard)();
  attachCsv();updateSyncNotice();
  renderIcons();
}

let dailyDebtDate='';
function renderDailyDebts(){
 if(!dailyDebtDate)dailyDebtDate=todayStr();
 const rows=FreshyDailyDebts.select(DB.debtors,dailyDebtDate),sum=key=>rows.reduce((n,r)=>n+(Number(r[key])||0),0);
 $('#pageContent').innerHTML=`<div class="page-head"><div><h2>ข้อมูลลูกหนี้รายวัน</h2><p class="desc">รายการที่บันทึกเข้าระบบในวันที่เลือก · เวลาไทย · รวมทุกรูปแบบการชำระ</p></div></div><section class="panel"><div class="panel-body"><form id="dailyDebtForm" class="daily-date-form"><div class="field"><label for="dailyDebtDate">วันที่บันทึกเข้าระบบ</label><input id="dailyDebtDate" type="date" required value="${esc(dailyDebtDate)}"></div><button class="btn btn-primary" type="submit">ค้นหาวันที่</button></form><p role="status">วันที่ ${esc(thDate(dailyDebtDate))} · พบ ${rows.length} รายการ</p><div class="daily-summary"><span>รวมถัง <b>${fmtN(sum('jugs'))}</b></span><span>รวมแพ็ค <b>${fmtN(sum('packs'))}</b></span><span>ยอดที่บันทึก <b>${fmtN(sum('total'))} บาท</b></span></div><div class="daily-records">${rows.map(r=>`<article class="daily-record"><header><h3>${esc(r.customerName||'-')}</h3><span class="pill ${r.status==='unpaid'?'orange':'gray'}">${r.status==='unpaid'?'ค้างชำระ':r.status==='paid'?'รับชำระแล้ว':'รอตรวจสอบ'}</span></header><p>${esc(r.area==='nai'?'บ้านนาไฮ · หมู่ที่ '+(r.moo||'-'):r.village||'บ้านอื่น ๆ')}</p><dl><div><dt>บันทึกเข้าระบบ</dt><dd>${esc(FreshyDailyDebts.displayTime(r.createdAt))}</dd></div><div><dt>วันที่ค้าง</dt><dd>${esc(thDate(r.debtDate))}</dd></div><div><dt>ถัง / แพ็ค</dt><dd>${fmtN(r.jugs)} / ${fmtN(r.packs)}</dd></div><div><dt>เงินน้ำถัง / แพ็ค</dt><dd>${fmtN(r.jugAmount)} / ${fmtN(r.packAmount)} บาท</dd></div><div><dt>ผู้บันทึก</dt><dd>${esc(recorderName(r.createdBy))}</dd></div><div class="daily-total"><dt>ยอดรวม</dt><dd>${fmtN(r.total)} บาท</dd></div></dl></article>`).join('')||'<div class="empty-state"><p>ไม่พบข้อมูล</p><small>ไม่มีรายการลูกหนี้ที่บันทึกเข้าระบบในวันที่เลือก</small></div>'}</div><p class="help-text">อ้างอิงวันที่บันทึกเดิมของรายการ ไม่รวมรายการที่ลบแล้ว รายการเก่าที่ไม่มีวันที่บันทึกจะไม่ถูกคาดเดาวันที่</p></div></section>`;
 $('#dailyDebtForm').onsubmit=e=>{e.preventDefault();const date=$('#dailyDebtDate').value;if(!date)return;dailyDebtDate=date;renderDailyDebts();renderIcons();};
}

function renderSignatures(){
  FreshySignaturePage.render($('#pageContent'), {
    request:apiRequest,online:!!authIdentity,admin:isAdmin(),employees:DB.employees,actor:me(),escape:esc,
    formatDate:iso=>new Date(iso).toLocaleString('th-TH',{timeZone:'Asia/Bangkok'})+' น.',
    documentRecord:id=>documentHistory.records.find(record=>record.id===id)
  });
}

/* ---------- SAVED DOCUMENT HISTORY ---------- */
let documentHistory={query:'',records:[],nextCursor:null,loaded:false,busy:false,error:'',request:0};
async function loadDocumentHistory(more=false){
 if(!isAdmin())return;
 const request=++documentHistory.request,query=documentHistory.query;
 documentHistory.busy=true;documentHistory.error='';renderDocumentHistory();
 try{
  let result;
  if(authIdentity){const params=new URLSearchParams({q:query});if(more&&documentHistory.nextCursor)params.set('cursor',documentHistory.nextCursor);result=await apiRequest('/api/document-history?'+params);}
  else{const needle=query.toLowerCase();result={records:DB.sentEmails.filter(r=>r.type==='document'&&r.document&&[r.document.docNo,r.document.title,r.document.author?.name].join(' ').toLowerCase().includes(needle)).map(r=>({id:r.id.slice(9),docNo:r.document.docNo,title:r.document.title,issuedAt:r.document.issuedAt,author:r.document.author?.name,access:'demo'})).sort((a,b)=>b.issuedAt.localeCompare(a.issuedAt)),nextCursor:null};}
  if(request!==documentHistory.request)return;
  documentHistory.records=more?[...new Map([...documentHistory.records,...result.records].map(r=>[r.id,r])).values()]:result.records;documentHistory.nextCursor=result.nextCursor;documentHistory.loaded=true;
 }catch(e){if(request===documentHistory.request)documentHistory.error=e.message;}
 finally{if(request===documentHistory.request){documentHistory.busy=false;if(currentPage==='documentHistory')renderDocumentHistory();}}
}
function renderDocumentHistory(){
 if(!isAdmin())return;
 const state=documentHistory;
 $('#pageContent').innerHTML='<div class="page-head"><div><h2>ประวัติเลขที่เอกสาร / การพิมพ์</h2><p class="desc">เปิดข้อมูลที่บันทึกไว้ ณ ตอนออกเอกสาร และพิมพ์ซ้ำด้วยเลขเดิม</p></div><button class="btn btn-ghost" id="refreshDocumentHistory" '+(state.busy?'disabled':'')+'>โหลดข้อมูลล่าสุด</button></div><div class="panel"><div class="panel-body"><form id="documentHistorySearchForm" class="toolbar"><input id="documentHistorySearch" aria-label="ค้นหาเลขที่เอกสาร" placeholder="เลขที่เอกสาร ชื่อรายงาน หรือผู้ออกเอกสาร" value="'+esc(state.query)+'" style="flex:1;min-width:180px;padding:10px"><button class="btn btn-primary" '+(state.busy?'disabled':'')+'>ค้นหา</button></form><p class="help-text">รายการนี้บันทึกเมื่อระบบเตรียมเอกสารก่อนเปิดหน้าพิมพ์ รวมการบันทึกเป็น PDF เอกสารเก่าจะแสดงเฉพาะฉบับที่เคยบันทึกสำเนาไว้</p><p role="status">'+(state.busy?'กำลังโหลด…':esc(state.error))+'</p><div class="tbl-wrap"><table class="tbl"><thead><tr><th>เลขที่เอกสาร</th><th>ชื่อเอกสาร</th><th>วันที่ออกเอกสาร</th><th>ผู้ออกเอกสาร</th><th>ข้อมูลฉบับเดิม</th></tr></thead><tbody>'+state.records.map(r=>'<tr><td><b>'+esc(r.docNo)+'</b></td><td>'+esc(r.title)+'</td><td>'+esc(thDateTime(r.issuedAt))+'</td><td>'+esc(r.author||'-')+'</td><td>'+(r.access==='demo'?'<button class="btn btn-ghost btn-sm" data-demo-document="'+esc(r.id)+'">ดูเอกสาร</button>':'<a class="btn btn-ghost btn-sm" target="_blank" rel="noopener" href="/document?id='+encodeURIComponent(r.id)+'&access=private">ดูเอกสาร / พิมพ์ซ้ำ</a> <button type="button" class="btn btn-ghost btn-sm" data-signature-document="'+esc(r.id)+'">จัดการลายเซ็น</button>')+'</td></tr>').join('')+'</tbody></table></div>'+(!state.busy&&!state.error&&!state.records.length?'<div class="empty-state">ไม่พบเอกสารที่บันทึกไว้'+(state.query?'ตามคำค้น':'')+'</div>':'')+(state.nextCursor?'<button class="btn btn-ghost" id="moreDocumentHistory" '+(state.busy?'disabled':'')+'>โหลดเอกสารก่อนหน้า</button>':'')+'</div></div>';
 document.querySelectorAll('[data-signature-document]').forEach(button=>button.onclick=()=>FreshySignaturePage.open(button.dataset.signatureDocument,navigate));
 $('#refreshDocumentHistory').onclick=()=>loadDocumentHistory();
 $('#documentHistorySearchForm').onsubmit=e=>{e.preventDefault();state.query=$('#documentHistorySearch').value.trim();loadDocumentHistory();};
 $('#moreDocumentHistory')?.addEventListener('click',()=>loadDocumentHistory(true));
 document.querySelectorAll('[data-demo-document]').forEach(button=>button.onclick=()=>{const d=DB.sentEmails.find(r=>r.id==='document:'+button.dataset.demoDocument)?.document;if(!d)return;openModal('<div class="modal-head"><h3>'+esc(d.docNo)+'</h3><button class="x" onclick="closeModal()">×</button></div><div class="modal-body"><h4>'+esc(d.title)+'</h4>'+d.tables.map(t=>'<h4>'+esc(t.title)+'</h4><div class="tbl-wrap"><table class="tbl"><thead><tr>'+t.headers.map(v=>'<th>'+esc(v)+'</th>').join('')+'</tr></thead><tbody>'+t.rows.map(row=>'<tr>'+row.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>').join('')+'</div>');});
 if(!state.loaded&&!state.busy&&!state.error)loadDocumentHistory();
}


/* ---------- DASHBOARD ---------- */
function quickMenuEnabled(){if(typeof DB.settings.header?.showQuickMenu==='boolean')return DB.settings.header.showQuickMenu;try{return localStorage.getItem('freshy_quick_menu')!=='off';}catch{return true;}}
let dashboardChartStyle = 'line';
function renderDashboard() {
  const today = todayStr();
  const cashRows = scopeRows(DB.cashsales);
  const debtRows = scopeRows(DB.debtors);
  const cashToday = cashRows.filter(row => row.deliveryDate === today);
  const newDebt = debtRows.filter(row => row.debtDate === today);
  const unpaid = debtRows.filter(row => row.status === 'unpaid');
  const pending = debtRows.filter(row => FreshyPayments.review(row) === 'pending');
  const sum = (rows, key) => rows.reduce((total, row) => total + Number(row[key] || 0), 0);
  const cashSum = rows => sum(rows, 'jugAmount') + sum(rows, 'packAmount');
  const cashTotal = cashSum(cashToday);
  const debtToday = sum(newDebt.filter(row => row.status === 'unpaid'), 'total');
  const jugsToday = sum(cashToday, 'jugs') + sum(newDebt, 'jugs');
  const unpaidTotal = sum(unpaid, 'total');
  const paidTotal = sum(debtRows.filter(FreshyPayments.confirmed), 'total') + cashSum(cashRows);
  const paidPercent = paidTotal + unpaidTotal ? Math.round(paidTotal / (paidTotal + unpaidTotal) * 100) : 0;
  const unpaidCust = new Set(unpaid.map(row => row.customerId)).size;
  const days = FreshyDashboard.series(cashRows, debtRows, today, dashboardDays);
  const staff = isAdmin() ? DB.employees : DB.employees.filter(employee => employee.id === me().id);
  const employeeRows = staff.map(employee => {
    const cash = cashSum(cashToday.filter(row => row.createdBy === employee.id));
    const debt = sum(newDebt.filter(row => row.createdBy === employee.id), 'total');
    return `<tr><td>${esc(employee.code === '7716' ? 'ADMIN' : employee.code)}</td><td><b>${esc(employee.name)}</b></td>
      <td class="num">${fmtN(cash)}</td><td class="num">${fmtN(debt)}</td><td class="num"><b>${fmtN(cash + debt)}</b></td></tr>`;
  }).join('');

  const card = (icon, label, value, unit, detail = '', featured = false) => `
    <article class="stat-card${featured ? ' stat-featured' : ''}">
      <span class="stat-icon"><i data-lucide="${icon}" aria-hidden="true"></i></span>
      <div class="label">${label}</div>
      <div class="value">${fmtN(value)} <span>${unit}</span></div>
      ${detail ? `<div class="sub">${detail}</div>` : ''}
    </article>`;
  const debtArea = canSee('debtorsNai') ? 'nai' : canSee('debtorsOther') ? 'other' : null;
  const customerArea = canSee('customersNai') ? 'nai' : canSee('customersOther') ? 'other' : null;

  $('#pageContent').innerHTML = `
    <div class="acc-dashboard">
      <header class="dashboard-hero">
        <div class="page-head"><h2>ภาพรวมระบบ</h2><p class="desc">สวัสดี ${esc(me()?.name || '')}</p></div>
        <time class="dashboard-date" datetime="${today}"><i data-lucide="calendar-days"></i>${thDate(today)}</time>
        ${authIdentity ? '<div class="hero-status"><i></i><div><b>เชื่อมต่อฐานข้อมูลกลาง</b><span id="syncLastUpdated"></span></div></div>' : ''}
      </header>

      <div class="command-bar" id="dashboardQuickMenu" aria-label="เมนูทำงานด่วน" ${quickMenuEnabled() ? '' : 'hidden'}>
        <div class="command-actions">
          <button class="btn btn-primary" id="quickDebt" ${debtArea ? '' : 'hidden'}><i data-lucide="plus"></i> เพิ่มลูกหนี้</button>
          <button class="btn btn-ghost" id="quickCash" ${canSee('cashsales') ? '' : 'hidden'}><i data-lucide="banknote"></i> ลงยอดเงินสด</button>
          <button class="btn btn-ghost" id="quickDailyDebts"><i data-lucide="calendar-days"></i> ลูกหนี้รายวัน</button>
          <button class="btn btn-ghost" id="quickCustomer" ${customerArea ? '' : 'hidden'}><i data-lucide="user-plus"></i> เพิ่มลูกค้า</button>
          ${isAdmin() ? '<button class="btn btn-ghost" id="quickDocumentHistory"><i data-lucide="files"></i> เลขที่เอกสาร / ประวัติพิมพ์</button>' : ''}
        </div>
      </div>

      <div class="acc-overview-grid">
        <section class="stats-grid acc-today" aria-label="ยอดวันนี้และยอดค้างรวม">
          ${card('banknote', 'ยอดขายเงินสดวันนี้', cashTotal, 'บาท', 'จาก ' + cashToday.length + ' รายการ')}
          ${card('wallet', 'ยอดค้างชำระทั้งหมด', unpaidTotal, 'บาท', fmtN(unpaidCust) + ' ลูกหนี้ค้างชำระ', true)}
          ${card('receipt-text', 'ลูกหนี้ค้างจ่ายวันนี้', debtToday, 'บาท', 'ยอดค้างใหม่วันนี้')}
          ${card('package', 'จำนวนถังที่ขายได้วันนี้', jugsToday, 'ถัง', 'รวมเงินสดและลูกหนี้')}
        </section>

        <section class="panel acc-trend">
          <div class="panel-body">
            <div class="chart-toolbar">
              <div class="chart-title"><h3>แนวโน้มยอดบันทึกรายวัน</h3><p id="dashboardChartPeriod">เงินสดและลูกหนี้ · ${dashboardDays} วันล่าสุด</p></div>
              <div class="acc-chart-controls">
                <div class="chart-ranges" aria-label="รูปแบบกราฟ">
                  <button type="button" data-chart-style="line" aria-label="กราฟเส้น" title="กราฟเส้น" aria-pressed="${dashboardChartStyle === 'line'}"><i data-lucide="activity"></i></button>
                  <button type="button" data-chart-style="bar" aria-label="กราฟแท่ง" title="กราฟแท่ง" aria-pressed="${dashboardChartStyle === 'bar'}"><i data-lucide="chart-no-axes-column"></i></button>
                </div>
                <div class="chart-ranges" aria-label="ช่วงวันที่กราฟ">
                  ${[7, 14, 30].map(days => `<button type="button" data-chart-days="${days}" aria-pressed="${days === dashboardDays}">${days} วัน</button>`).join('')}
                </div>
              </div>
            </div>
            <div class="chart-legend"><span><i></i>เงินสด</span><span><i class="debt-key"></i>ยอดบันทึกลูกหนี้</span><span class="acc-chart-unit">บาท</span></div>
            <div id="dashboardChartPlot">${FreshyDashboard.chart(days, dashboardChartStyle)}</div>
            <p class="chart-readout" id="chartReadout" aria-live="polite">เลือกวันบนกราฟเพื่อดูยอด</p>
          </div>
        </section>

        <section class="panel acc-payment">
          <div class="panel-head"><h3>ภาพรวมการชำระ</h3></div>
          <div class="panel-body">
            <div class="acc-payment-ring" role="img" aria-label="ชำระแล้ว ${paidPercent} เปอร์เซ็นต์" style="--paid:${paidPercent}%">
              <div><b>${paidPercent}%</b><span>ชำระแล้ว</span></div>
            </div>
            <div class="donut-legend">
              <div><span>ยอดชำระแล้ว</span><b>${fmtN(paidTotal)} บาท</b></div>
              <div><span class="unpaid">ยอดค้างชำระ</span><b>${fmtN(unpaidTotal)} บาท</b></div>
            </div>
          </div>
        </section>

        <section class="panel acc-pending">
          <div class="panel-body">
            <div class="acc-pending-heading"><span class="stat-icon"><i data-lucide="clock-3"></i></span><h3>รับชำระรอตรวจสอบ</h3></div>
            <div class="acc-pending-figure"><strong>${fmtN(sum(pending, 'total'))}</strong> บาท <span>${fmtN(pending.length)} รายการ</span></div>
            ${canSee('approvals') ? '<button class="btn btn-ghost" id="dashboardApprovals"><i data-lucide="clipboard-check"></i> เปิดรายการรอตรวจสอบ</button>' : ''}
          </div>
        </section>

        <section class="panel acc-employees">
          <div class="panel-head"><h3>รายได้และผลงานพนักงานวันนี้</h3><span class="sync-tag">ตามสิทธิ์ของบัญชี</span></div>
          <div class="panel-body">
            <div class="tbl-wrap"><table class="tbl">
              <thead><tr><th>รหัสพนักงาน</th><th>ชื่อพนักงาน</th><th class="num">ยอดขายเงินสด</th><th class="num">ยอดลงลูกหนี้</th><th class="num">รวม</th></tr></thead>
              <tbody>${employeeRows}</tbody>
            </table></div>
          </div>
        </section>

        <section class="panel acc-totals">
          <div class="panel-head"><h3>ข้อมูลสะสมของระบบ</h3></div>
          <div class="panel-body"><div class="stats-grid">
            ${card('users', 'ลูกหนี้ค้างชำระ', unpaidCust, 'คน')}
            ${card('wallet', 'ยอดค้างรวมทั้งหมด', unpaidTotal, 'บาท')}
            ${card('circle-check-big', 'ยอดชำระแล้ว', paidTotal, 'บาท')}
            ${card('package', 'จำนวนถังคงค้าง', sum(unpaid, 'jugs'), 'ถัง')}
          </div></div>
        </section>

        <div class="report-schedule acc-schedule">
          <div class="report-clock"><i data-lucide="clock-3"></i></div>
          <div><b>รายงานอัตโนมัติสำหรับผู้บริหาร</b>
            <p>เวลารายงาน ${(DB.settings.email.reportTimes || ['08:00', '18:00']).join(' / ')} น. · ${DB.settings.email.enabled && DB.settings.email.reportsEnabled ? 'เปิดการส่งตามเวลา' : 'ยังไม่เปิดการส่งตามเวลา'}</p></div>
        </div>
      </div>
    </div>`;

  $('#quickDailyDebts').onclick = () => navigate('dailyDebts');
  $('#quickDocumentHistory')?.addEventListener('click', () => navigate('documentHistory'));
  $('#dashboardApprovals')?.addEventListener('click', () => navigate('approvals'));
  $('#quickDebt').onclick = () => { navigate(debtArea === 'nai' ? 'debtorsNai' : 'debtorsOther'); openAddDebtor(debtArea === 'nai' ? 'nai' : 'kaset'); };
  $('#quickCash').onclick = () => { navigate('cashsales'); openAddCash(); };
  $('#quickCustomer').onclick = () => { navigate(customerArea === 'nai' ? 'customersNai' : 'customersOther'); openAddCustomer(customerArea); };
  const chartPlot=$('#dashboardChartPlot');
  const chartReadout=$('#chartReadout');
  const chartButtons=$('#pageContent').querySelectorAll('[data-chart-days], [data-chart-style]');
  function bindChartPoints(points) {
    chartPlot.querySelectorAll('[data-day]').forEach(point => {
      const show = () => {
        const day = points[Number(point.dataset.day)];
        chartReadout.textContent = thDate(day.date) + ' · เงินสด ' + fmtN(day.cash) + ' บาท · ลูกหนี้ ' + fmtN(day.debt) + ' บาท · ' + fmtN(day.jugs) + ' ถัง';
      };
      point.addEventListener('mouseenter', show);
      point.addEventListener('focus', show);
      point.addEventListener('click', show);
    });
  }
  const chartDays = new Map([[dashboardDays, days]]);
  bindChartPoints(days);
  chartButtons.forEach(button => {
    button.onclick = () => {
      const nextDays = Number(button.dataset.chartDays || dashboardDays);
      const nextStyle = button.dataset.chartStyle || dashboardChartStyle;
      if(nextDays===dashboardDays&&nextStyle===dashboardChartStyle)return;
      dashboardDays=nextDays;
      dashboardChartStyle=nextStyle;
      if(!chartDays.has(dashboardDays))chartDays.set(dashboardDays,FreshyDashboard.series(cashRows,debtRows,today,dashboardDays));
      const points=chartDays.get(dashboardDays);
      chartPlot.innerHTML=FreshyDashboard.chart(points,dashboardChartStyle);
      $('#dashboardChartPeriod').textContent='เงินสดและลูกหนี้ · '+dashboardDays+' วันล่าสุด';
      chartReadout.textContent='เลือกวันบนกราฟเพื่อดูยอด';
      chartButtons.forEach(control=>{
        const selected=control.dataset.chartDays?Number(control.dataset.chartDays)===dashboardDays:control.dataset.chartStyle===dashboardChartStyle;
        control.setAttribute('aria-pressed',String(selected));
      });
      bindChartPoints(points);
    };
  });
  updateSyncNotice();
}
function showNotifications(){
 const bell=$('#notificationsBtn');
 if(bell)bell.dataset.unread='false';
 const deviceNotice=isAdmin()&&authIdentity&&window.Notification;
 const pairs=isAdmin()&&authIdentity?customerReviewSession().pendingPairs:0;
 openModal('<div class="modal-head"><h3>การแจ้งเตือนล่าสุด</h3><button class="x" onclick="closeModal()" aria-label="ปิด">×</button></div><div class="modal-body">'+
  (pairs?'<div class="duplicate-alert-links"><b>ชื่อซ้ำหรือคล้ายกันที่รอตรวจ '+fmtN(pairs)+' คู่</b><div class="actions"><button type="button" class="btn btn-ghost btn-sm" data-review-area="nai">ตรวจบ้านนาไฮ</button><button type="button" class="btn btn-ghost btn-sm" data-review-area="other">ตรวจบ้านอื่น ๆ</button></div></div>':'')+
  (deviceNotice?'<div class="duplicate-alert-links"><button type="button" class="btn btn-ghost btn-sm" id="enableDuplicateAlerts"></button><p id="duplicateAlertPermission" class="help-text" role="status"></p></div>':'')+
  (notificationHistory.map(item=>'<div class="notification-entry"><i data-lucide="'+(item.type==='error'?'circle-alert':item.type==='success'?'check-circle-2':'info')+'"></i><div><p>'+esc(item.message)+'</p><time>'+new Date(item.at).toLocaleTimeString('th-TH')+'</time></div></div>').join('')||'<div class="sync-empty"><i data-lucide="bell"></i><b>ยังไม่มีการแจ้งเตือน</b></div>')+'</div>',bell);
 document.querySelectorAll('#modalBox [data-review-area]').forEach(button=>button.onclick=()=>{
  const area=button.dataset.reviewArea;
  custDuplicateOnly[area]=true;custSearch[area]='';custCredit[area]='all';
  closeModal();navigate(area==='nai'?'customersNai':'customersOther');
 });
 if(deviceNotice){
  const button=$('#enableDuplicateAlerts'),status=$('#duplicateAlertPermission');
  const update=()=>{
   const permission=window.Notification.permission;
   button.disabled=permission!=='default';
   button.textContent=permission==='granted'?'เปิดแจ้งเตือนบนเครื่องนี้แล้ว':'เปิดแจ้งเตือนชื่อซ้ำบนเครื่องนี้';
   status.textContent=permission==='denied'?'อนุญาตการแจ้งเตือนจากการตั้งค่าเว็บไซต์ของเบราว์เซอร์':'';
  };
  update();
  button.onclick=async()=>{
   try{await window.Notification.requestPermission();if(button.isConnected)update();}
   catch{status.textContent='เครื่องนี้ยังเปิดแจ้งเตือนบนอุปกรณ์ไม่ได้';}
  };
 }
}
/* Invoice documents are separate snapshots. These editors never update debtors/customers. */
let invoiceEditing=null,invoiceEditingId=null,invoiceDraftOperation=null,invoiceExpected=null,invoiceUndo=[],invoiceRedo=[],invoiceTemplateDraft=null,invoiceTemplateUndo=[],invoiceTemplateRedo=[],invoiceTemplateDirty=false,invoiceSearch='',invoiceIssued={records:[],cursor:null,busy:false,loaded:false,error:''};
function invoiceConfig(){return DB.settings.header.invoice||{};}
function invoiceModel(area,cid,options={}){const rows=scopeRows(DB.debtors).filter(d=>inDebtRegion(d,area)&&d.status==='unpaid'&&d.customerId===cid).sort((a,b)=>a.debtDate.localeCompare(b.debtDate));const model=FreshyInvoice.fromDebts(rows,DB.customers.find(c=>c.id===cid)||{},DB.products,invoiceConfig(),{docNo:nextDocNo('INV'),issuedAt:new Date().toISOString(),dueDate:options.dueDate||'',reference:options.reference||'',note:options.note||'',business:DB.settings.business});return model;}
function invoiceHtml(model){return FreshyInvoice.render(model);}
function invoicePreview(model,saved=false){openModal('<div class="modal-head"><h3>ตัวอย่างใบแจ้งหนี้ A4</h3><button class="x" onclick="closeModal()">×</button></div><div class="modal-body"><div class="invoice-sheet-scroll"><div class="doc-page">'+invoiceHtml(model)+'</div></div></div><div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ปิด</button><button class="btn btn-primary" id="printInvoicePreview">พิมพ์ / บันทึก PDF</button></div>');if(!saved&&!model.source?.debtIds?.length){$('#printInvoicePreview').disabled=true;$('#printInvoicePreview').textContent='ตัวอย่างแบบฟอร์ม';}$('#printInvoicePreview').onclick=async()=>{if(!saved){preparePrint(invoiceHtml(model),model.docNo);return;}$('#printArea').innerHTML='<div class="doc-page">'+invoiceHtml(model)+'</div>';closeModal();if(document.fonts)await document.fonts.ready;await Promise.all([...$('#printArea').querySelectorAll('img')].map(img=>img.complete?Promise.resolve():new Promise(resolve=>{img.onload=resolve;img.onerror=resolve;setTimeout(resolve,5000);})));window.print();};}
function invoiceDraftStart(model,row=null){if(!isAdmin())return;invoiceEditing=FreshyInvoice.normalize({...model,template:FreshyInvoice.signingTemplate(model.template)});invoiceEditingId=row?.id||null;invoiceDraftOperation=crypto.randomUUID();invoiceExpected=row?FreshySync.clone(row):null;invoiceUndo=[];invoiceRedo=[];navigate('invoiceDocuments');renderInvoiceEditor();}
function invoiceRemember(){invoiceUndo.push(FreshySync.clone(invoiceEditing));invoiceUndo=invoiceUndo.slice(-40);invoiceRedo=[];}
function invoiceRowFields(){return ['code','description','quantity','unit','unitPrice','amount'];}
function renderInvoiceEditor(){if(!isAdmin()||!invoiceEditing)return;const d=invoiceEditing;
 $('#pageContent').innerHTML='<div class="page-head"><div><h2>ใบแจ้งหนี้ · ข้อมูลจากระบบ</h2><p class="desc">ข้อมูลเอกสารถูกล็อกให้ตรงกับข้อมูลลูกหนี้ต้นทาง</p></div><button id="invoiceBack" class="btn btn-ghost">กลับรายการเอกสาร</button></div><section class="panel"><div class="panel-body"><p class="invoice-lock-note">🔒 ชื่อ ที่อยู่ ผู้ติดต่อ รายการสินค้า จำนวน ราคา ยอดเงิน เลขเอกสาร และข้อมูลโรงน้ำ อ่านได้อย่างเดียว</p><dl class="invoice-locked-details">'+[['เลขที่เอกสาร',d.docNo],['ลูกค้า',d.customerName],['ที่อยู่',d.address],['ผู้ติดต่อ',d.phone],['ยอดรวม',FreshyInvoice.money(d.total)+' บาท'],['จำนวนรายการ',d.items.length]].map(([k,v])=>'<div><dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd></div>').join('')+'</dl><div class="invoice-actions"><button id="invoiceSaveDraft" class="btn btn-primary">บันทึกฉบับร่าง</button><button id="invoicePreviewDraft" class="btn btn-ghost">ดูตัวอย่าง / พิมพ์</button></div><p id="invoiceDraftStatus" class="invoice-status" role="status"></p><div id="invoiceDraftPaper" class="invoice-sheet-scroll"><div class="doc-page">'+invoiceHtml(d)+'</div></div></div></section>';
 $('#invoiceBack').onclick=()=>{invoiceEditing=null;renderInvoiceDocuments();};$('#invoiceSaveDraft').onclick=saveInvoiceDraft;$('#invoicePreviewDraft').onclick=()=>invoicePreview(invoiceEditing);
}
async function saveInvoiceDraft(){if(!isAdmin()||!invoiceEditing)return;const button=$('#invoiceSaveDraft'),status=$('#invoiceDraftStatus');button.disabled=true;try{const invoice=FreshyInvoice.normalize(invoiceEditing);if(!invoice.customerName.trim()||!invoice.docNo.trim()||!invoice.items.length)throw Error('กรอกชื่อลูกค้า เลขที่เอกสาร และรายการสินค้า');if(authIdentity){if(!(await flushOnline()))throw Error('ยังมีข้อมูลรอส่ง กรุณาตรวจการซิงก์');const before=FreshySync.shared(DB),result=await apiRequest('/api/document?action=invoice-draft',{method:'POST',body:JSON.stringify({id:invoiceEditingId,operationId:invoiceDraftOperation,expected:invoiceExpected,invoice,expectedRevision:remoteBase?.settings?._resetRevision||''})});acceptRemote(result.payload,FreshySync.diff(before,FreshySync.shared(DB)));invoiceEditingId=result.id;broadcastOnlineChange();}else{const now=new Date().toISOString(),row={id:invoiceEditingId||'invoice-draft:'+crypto.randomUUID(),type:'invoice-draft',createdBy:me().id,updatedAt:now,createdAt:invoiceExpected?.createdAt||now,invoice};if(invoiceEditingId)dbUpdate('sentEmails',invoiceEditingId,row);else dbAdd('sentEmails',row);invoiceEditingId=row.id;}invoiceExpected=FreshySync.clone(DB.sentEmails.find(x=>x.id===invoiceEditingId));status.textContent='บันทึกฉบับร่างแล้ว · ไม่กระทบยอดลูกหนี้';}catch(e){status.textContent=e.message;}finally{button.disabled=false;}}
async function loadInvoiceIssued(more=false){if(!isAdmin()||invoiceIssued.busy)return;invoiceIssued.busy=true;invoiceIssued.error='';renderInvoiceDocuments();try{let result;if(authIdentity){const params=new URLSearchParams({q:invoiceSearch||'ใบแจ้งหนี้'});if(more&&invoiceIssued.cursor)params.set('cursor',invoiceIssued.cursor);result=await apiRequest('/api/document-history?'+params);}else{result={records:DB.sentEmails.filter(x=>x.type==='document'&&x.document?.title==='ใบแจ้งหนี้').map(x=>({id:x.id.slice(9),docNo:x.document.docNo,title:x.document.title,issuedAt:x.ts,author:x.document.author?.name,access:'demo'})),nextCursor:null};}const records=result.records.filter(r=>r.title==='ใบแจ้งหนี้');invoiceIssued.records=more?[...invoiceIssued.records,...records]:records;invoiceIssued.cursor=result.nextCursor;invoiceIssued.loaded=true;}catch(e){invoiceIssued.error=e.message;}finally{invoiceIssued.busy=false;if(currentPage==='invoiceDocuments'&&!invoiceEditing)renderInvoiceDocuments();}}
function renderInvoiceDocuments(){if(!isAdmin())return;if(invoiceEditing){renderInvoiceEditor();return;}const drafts=DB.sentEmails.filter(x=>x.type==='invoice-draft'&&x.invoice&&(!invoiceSearch||JSON.stringify(x.invoice).toLowerCase().includes(invoiceSearch.toLowerCase()))).sort((a,b)=>String(b.updatedAt).localeCompare(a.updatedAt));$('#pageContent').innerHTML='<div class="page-head"><div><h2>จัดการใบแจ้งหนี้</h2><p class="desc">ฉบับร่างและเอกสารที่ออกแล้ว · ข้อมูลเอกสารตรงกับระบบและอ่านอย่างเดียว</p></div><div class="actions"><button id="invoiceCreate" class="btn btn-primary">สร้างจากยอดลูกหนี้</button><button id="invoiceGoTemplate" class="btn btn-ghost">ปรับแบบฟอร์ม</button></div></div><form id="invoiceSearchForm" class="toolbar"><input id="invoiceSearch" placeholder="ค้นหาเลขที่เอกสาร / ชื่อลูกค้า" value="'+esc(invoiceSearch)+'"><button class="btn btn-ghost">ค้นหา</button><button type="button" id="invoiceReload" class="btn btn-ghost">โหลดข้อมูลล่าสุด</button></form><h3>ฉบับร่าง</h3>'+drafts.map(row=>'<article class="invoice-manager-card"><header><b>'+esc(row.invoice.docNo)+'</b><span>ฉบับร่าง</span></header><p>'+esc(row.invoice.customerName)+' · '+FreshyInvoice.money(FreshyInvoice.normalize(row.invoice).total)+' บาท</p><div class="invoice-actions"><button class="btn btn-ghost" data-edit-invoice="'+esc(row.id)+'">เปิดเอกสาร (ข้อมูลล็อก)</button><button class="btn btn-primary" data-preview-invoice="'+esc(row.id)+'">ดูตัวอย่าง / ออกเอกสาร</button></div></article>').join('')+(!drafts.length?'<p class="help-text">ไม่พบฉบับร่าง</p>':'')+'<h3>ใบแจ้งหนี้ที่ออกแล้ว</h3><p role="status">'+esc(invoiceIssued.error|| (invoiceIssued.busy?'กำลังโหลด…':''))+'</p>'+invoiceIssued.records.map(row=>'<article class="invoice-manager-card"><header><b>'+esc(row.docNo)+'</b><span>'+esc(thDateTime(row.issuedAt))+'</span></header><p>'+esc(row.author||'-')+'</p><div class="invoice-actions">'+(row.access==='demo'?'<button class="btn btn-ghost" data-preview-issued="'+esc(row.id)+'">พิมพ์ฉบับเดิม</button>':'<a class="btn btn-ghost" href="/document?id='+encodeURIComponent(row.id)+'&access=private" target="_blank" rel="noopener">พิมพ์ฉบับเดิม</a>')+'<button class="btn btn-ghost" data-copy-invoice="'+esc(row.id)+'">คัดลอกเป็นฉบับร่างใหม่</button></div></article>').join('')+(!invoiceIssued.records.length&&!invoiceIssued.busy?'<p class="help-text">ไม่พบใบแจ้งหนี้ที่ออกแล้ว</p>':'')+(invoiceIssued.cursor?'<button id="invoiceMore" class="btn btn-ghost">โหลดก่อนหน้า</button>':'');
 $('#invoiceCreate').onclick=()=>openNewInvoiceDraft();$('#invoiceGoTemplate').onclick=()=>navigate('invoiceTemplates');$('#invoiceSearchForm').onsubmit=e=>{e.preventDefault();invoiceSearch=$('#invoiceSearch').value.trim();loadInvoiceIssued();};$('#invoiceReload').onclick=()=>loadInvoiceIssued();$('#invoiceMore')?.addEventListener('click',()=>loadInvoiceIssued(true));$('#pageContent').querySelectorAll('[data-edit-invoice]').forEach(b=>b.onclick=()=>{const row=DB.sentEmails.find(x=>x.id===b.dataset.editInvoice);invoiceDraftStart(row.invoice,row);});$('#pageContent').querySelectorAll('[data-preview-invoice]').forEach(b=>b.onclick=()=>invoicePreview(DB.sentEmails.find(x=>x.id===b.dataset.previewInvoice).invoice));$('#pageContent').querySelectorAll('[data-preview-issued]').forEach(b=>b.onclick=()=>{const saved=DB.sentEmails.find(x=>x.id==='document:'+b.dataset.previewIssued)?.document;if(saved?.invoice?.version===2)invoicePreview(saved.invoice,true);else toast('เอกสารฉบับนี้ใช้รูปแบบก่อนหน้า','info');});$('#pageContent').querySelectorAll('[data-copy-invoice]').forEach(b=>b.onclick=async()=>{try{const id=b.dataset.copyInvoice,saved=authIdentity?(await apiRequest('/api/document?id='+id+'&access=private')).document:DB.sentEmails.find(x=>x.id==='document:'+id)?.document;if(saved?.invoice?.version!==2)throw Error('เอกสารรูปแบบก่อนหน้าเปิดพิมพ์ได้ แต่ต้องสร้างฉบับร่างใหม่จากยอดลูกหนี้');const source=saved.invoice.source;if(!source?.customerId)throw Error('เอกสารเดิมไม่มีการเชื่อมโยงลูกหนี้ กรุณาสร้างใหม่จากยอดค้าง');invoiceDraftStart(invoiceModel(source.area,source.customerId,{reference:saved.docNo}));}catch(e){toast(e.message,'error');}});
 if(!invoiceIssued.loaded&&!invoiceIssued.busy)loadInvoiceIssued();
}
function openNewInvoiceDraft(){if(!isAdmin())return;const choices=new Map();scopeRows(DB.debtors).filter(d=>d.status==='unpaid').forEach(d=>choices.set(d.customerId,{name:d.customerName,area:d.area}));openModal('<div class="modal-head"><h3>สร้างฉบับร่างจากยอดค้าง</h3><button class="x" onclick="closeModal()">×</button></div><div class="modal-body"><div class="field"><label for="newInvoiceCustomer">ลูกค้า</label><select id="newInvoiceCustomer">'+[...choices].map(([id,c])=>'<option value="'+esc(id)+'">'+esc(c.name)+'</option>').join('')+'</select></div><p class="help-text">ดึงเฉพาะยอดค้างชำระปัจจุบันมาเป็นสำเนาในเอกสาร</p></div><div class="modal-foot"><button class="btn btn-primary" id="newInvoiceConfirm">เปิดฉบับร่าง</button></div>');$('#newInvoiceConfirm').onclick=()=>{try{const cid=$('#newInvoiceCustomer').value,c=choices.get(cid);if(!c)throw Error('ไม่พบลูกหนี้ค้างชำระ');const model=invoiceModel(c.area,cid);closeModal();invoiceDraftStart(model);}catch(e){toast(e.message,'error');}};}
const INVOICE_SECTION_NAMES={heading:'โลโก้ / ใบแจ้งหนี้ (ตำแหน่งมุมบนล็อก)',issuer:'ผู้ออกเอกสาร',customer:'ลูกค้า',items:'ตารางสินค้า',summary:'หมายเหตุ / ยอดรวม',signatures:'ช่องลงชื่อ',footer:'ท้ายเอกสาร'};
function templateRemember(){invoiceTemplateUndo.push(FreshySync.clone(invoiceTemplateDraft));invoiceTemplateUndo=invoiceTemplateUndo.slice(-40);invoiceTemplateRedo=[];invoiceTemplateDirty=true;}
function templateSample(){const model=FreshyInvoice.normalize({docNo:'INV-00000001',issuedAt:new Date().toISOString(),dueDate:'',customerName:'ชื่อลูกค้า (ตัวอย่าง)',customerCode:'C001',address:'บ้านสมุนไพร ตำบลบ้านหัน อำเภอเกษตรสมบูรณ์ จังหวัดชัยภูมิ 36120',phone:'-',issuer:{...FreshyInvoice.ISSUER,...invoiceConfig().issuer},items:[{code:DB.products[0]?.code||'-',description:'น้ำดื่มชนิดถัง',quantity:2,unit:'ถัง',unitPrice:15,amount:30}],note:'ตัวอย่างรูปแบบเอกสาร',template:invoiceTemplateDraft});return model;}
function renderInvoiceTemplates(){if(!isAdmin())return;if(!invoiceTemplateDraft)invoiceTemplateDraft=FreshyInvoice.signingTemplate(invoiceConfig().template);const t=invoiceTemplateDraft;$('#pageContent').innerHTML='<div class="page-head"><div><h2>ปรับแบบฟอร์มใบแจ้งหนี้</h2><p class="desc">ลากส่วนเอกสาร สลับคอลัมน์ แก้หัวตาราง และกำหนดขนาดได้ · ใช้กับเอกสารใหม่</p></div><div class="actions"><button id="invoiceTemplateSave" class="btn btn-primary">บันทึกแบบฟอร์ม</button><button id="invoiceTemplatePreview" class="btn btn-ghost">ดูตัวอย่าง A4</button></div></div><div class="invoice-template-layout"><aside class="invoice-template-controls"><div class="invoice-actions"><button id="templateUndo" class="btn btn-ghost" '+(!invoiceTemplateUndo.length?'disabled':'')+'>เลิกทำ</button><button id="templateRedo" class="btn btn-ghost" '+(!invoiceTemplateRedo.length?'disabled':'')+'>ทำซ้ำ</button><button id="templateReset" class="btn btn-ghost">แบบมาตรฐาน</button></div><b>ลำดับส่วนเอกสาร</b><div class="invoice-section-list">'+t.sections.map((id,i)=>'<div draggable="true" data-template-section="'+id+'"><span>'+esc(INVOICE_SECTION_NAMES[id])+'</span><button data-section-up="'+i+'" title="ย้ายขึ้น">↑</button><button data-section-down="'+i+'" title="ย้ายลง">↓</button></div>').join('')+'</div><hr><b>คอลัมน์ตาราง</b><div class="invoice-column-list">'+t.columns.map((c,i)=>'<div><button data-column-up="'+i+'" title="ย้ายคอลัมน์ซ้าย">←</button><input aria-label="หัวคอลัมน์ '+c.key+'" data-column-label="'+c.key+'" value="'+esc(c.label)+'"><input aria-label="ความกว้าง '+c.key+'" data-column-width="'+c.key+'" type="number" min="5" max="65" value="'+c.width+'" style="width:65px"><button data-column-down="'+i+'" title="ย้ายคอลัมน์ขวา">→</button></div>').join('')+'</div><p class="help-text">ตัวเลขคือสัดส่วนความกว้างคอลัมน์ แก้หัวตารางบนกระดาษได้โดยตรง</p><div class="invoice-inspector">'+[['fontSize','ขนาดตัวอักษร',9,18],['rowHeight','ความสูงแถว',18,60],['bodyHeight','พื้นที่ตาราง',0,510],['logoSize','ขนาดโลโก้',96,180],['titleSize','ขนาดชื่อเอกสาร',22,38],['signatureGap','ช่องว่างเซ็นชื่อ',48,120]].map(([key,label,min,max])=>'<label>'+label+'<input data-template-size="'+key+'" type="number" min="'+min+'" max="'+max+'" value="'+t[key]+'"></label>').join('')+'</div><hr><p class="help-text">ช่องลงนามใช้บทบาทผู้จัดทำข้อมูลและพนักงานส่งน้ำ เลือกบัญชีผู้ลงนามจากเมนูลายเซ็นเอกสาร</p><p id="invoiceTemplateStatus" class="invoice-status" role="status">'+(invoiceTemplateDirty?'มีการแก้ไขที่ยังไม่ได้บันทึก':'')+'</p></aside><div id="invoiceTemplateCanvas" class="invoice-sheet-scroll"><div class="doc-page">'+FreshyInvoice.render(templateSample(),{editor:true})+'</div></div></div>';
 const rerender=()=>{invoiceTemplateDraft=FreshyInvoice.template(t);renderInvoiceTemplates();};const move=(list,i,j)=>{if(j<0||j>=list.length||(list===t.sections&&(i===0||j===0)))return;templateRemember();[list[i],list[j]]=[list[j],list[i]];rerender();};
 $('#pageContent').querySelectorAll('[data-section-up]').forEach(b=>b.onclick=()=>move(t.sections,+b.dataset.sectionUp,+b.dataset.sectionUp-1));$('#pageContent').querySelectorAll('[data-section-down]').forEach(b=>b.onclick=()=>move(t.sections,+b.dataset.sectionDown,+b.dataset.sectionDown+1));$('#pageContent').querySelectorAll('[data-column-up]').forEach(b=>b.onclick=()=>move(t.columns,+b.dataset.columnUp,+b.dataset.columnUp-1));$('#pageContent').querySelectorAll('[data-column-down]').forEach(b=>b.onclick=()=>move(t.columns,+b.dataset.columnDown,+b.dataset.columnDown+1));
 const columnChange=(key,field,value)=>{templateRemember();const col=t.columns.find(c=>c.key===key);col[field]=value;rerender();};$('#pageContent').querySelectorAll('[data-column-label]').forEach(e=>e.onchange=()=>columnChange(e.dataset.columnLabel,'label',e.value));$('#pageContent').querySelectorAll('[data-column-width]').forEach(e=>e.onchange=()=>columnChange(e.dataset.columnWidth,'width',Number(e.value)));$('#invoiceTemplateCanvas').querySelectorAll('[contenteditable]').forEach(e=>{e.onblur=()=>{if(e.textContent.trim()!==t.columns.find(c=>c.key===e.dataset.columnKey).label)columnChange(e.dataset.columnKey,'label',e.textContent.trim());};e.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();e.blur();}};e.onpaste=event=>{event.preventDefault();e.textContent=event.clipboardData.getData('text/plain').slice(0,80);};});
 $('#pageContent').querySelectorAll('[data-template-size]').forEach(e=>e.onchange=()=>{templateRemember();t[e.dataset.templateSize]=Number(e.value);rerender();});
 let dragged=null;$('#pageContent').querySelectorAll('[data-template-section],[data-invoice-section]').forEach(e=>{e.ondragstart=event=>{if(event.target.closest('[contenteditable]')){event.preventDefault();return;}dragged=e.dataset.templateSection||e.dataset.invoiceSection;event.dataTransfer.setData('text/plain',dragged);};e.ondragover=event=>event.preventDefault();e.ondrop=event=>{event.preventDefault();event.stopPropagation();const target=e.dataset.templateSection||e.dataset.invoiceSection;if(!dragged||dragged===target||dragged==='heading'||target==='heading')return;templateRemember();const index=t.sections.indexOf(dragged);t.sections.splice(index,1);t.sections.splice(t.sections.indexOf(target),0,dragged);dragged=null;rerender();};});
 $('#templateUndo').onclick=()=>{if(!invoiceTemplateUndo.length)return;invoiceTemplateRedo.push(FreshySync.clone(t));invoiceTemplateDraft=invoiceTemplateUndo.pop();invoiceTemplateDirty=true;renderInvoiceTemplates();};$('#templateRedo').onclick=()=>{if(!invoiceTemplateRedo.length)return;invoiceTemplateUndo.push(FreshySync.clone(t));invoiceTemplateDraft=invoiceTemplateRedo.pop();invoiceTemplateDirty=true;renderInvoiceTemplates();};$('#templateReset').onclick=()=>{templateRemember();invoiceTemplateDraft=FreshyInvoice.signingTemplate();renderInvoiceTemplates();};$('#invoiceTemplatePreview').onclick=()=>invoicePreview(templateSample());$('#invoiceTemplateSave').onclick=async()=>{const button=$('#invoiceTemplateSave'),status=$('#invoiceTemplateStatus');button.disabled=true;try{const prior=FreshySync.clone(DB.settings);DB.settings.header.invoice={...invoiceConfig(),template:FreshyInvoice.template(t)};dbSave();if(authIdentity&&!(await flushOnline()))throw Error('แบบฟอร์มยังรอส่ง กรุณาตรวจการซิงก์แล้วกดบันทึกอีกครั้ง');invoiceTemplateDirty=false;status.textContent='บันทึกแล้ว · เอกสารที่ออกก่อนหน้านี้ยังใช้แบบเดิม';}catch(e){status.textContent=e.message;}finally{button.disabled=false;}};
}
function invoiceSettingsHtml(){const c=invoiceConfig(),issuer={...FreshyInvoice.ISSUER};return '<div class="panel"><div class="panel-head"><h3>ข้อมูลใบแจ้งหนี้ / รหัสสินค้า</h3></div><div class="panel-body"><p class="help-text">ข้อมูลโรงน้ำและ Tax ID ถูกล็อกตามข้อมูลที่ยืนยันแล้ว · ตั้งรหัสสินค้าและปรับขนาดโลโก้ได้</p><div class="invoice-options">'+[['name','ชื่อผู้ออกเอกสาร'],['address','ที่อยู่โรงน้ำ'],['taxId','เลขประจำตัวผู้เสียภาษี / Tax ID'],['phone','เบอร์โทรโรงน้ำ (2 เบอร์)']].map(([k,label])=>'<div class="field"><label>'+label+'</label><input readonly id="invoiceIssuer_'+k+'" value="'+esc(issuer[k])+'"></div>').join('')+[['jugs','สินค้าน้ำถัง'],['packs','สินค้าน้ำแพ็ค']].map(([k,label])=>'<div class="field"><label>'+label+'</label><select id="invoiceProduct_'+k+'"><option value="">จับคู่จากชื่อสินค้า</option>'+DB.products.map(p=>'<option value="'+esc(p.id)+'" '+(c.productMap?.[k]===p.id?'selected':'')+'>'+esc(p.code+' · '+p.name)+'</option>').join('')+'</select></div>').join('')+'<div class="field"><label>ตำบล / อำเภอ / จังหวัด ต่อท้ายชื่อหมู่บ้าน</label><input id="invoiceCustomerLocality" value="'+esc(c.customerLocality||'ตำบลบ้านหัน อำเภอเกษตรสมบูรณ์ จังหวัดชัยภูมิ 36120')+'"></div></div><div class="invoice-actions"><button id="saveInvoiceSettings" class="btn btn-primary">บันทึกข้อมูลใบแจ้งหนี้</button><button id="invoiceSettingsProducts" class="btn btn-ghost">ตั้งรหัสสินค้า</button><button id="invoiceSettingsTemplate" class="btn btn-ghost">ปรับแบบฟอร์ม</button></div><p id="invoiceSettingsStatus" role="status"></p></div></div>';}
function bindInvoiceSettings(){if(!$('#saveInvoiceSettings'))return;$('#invoiceSettingsProducts').onclick=()=>{settingTab='products';renderSettings();};$('#invoiceSettingsTemplate').onclick=()=>navigate('invoiceTemplates');$('#saveInvoiceSettings').onclick=async()=>{const button=$('#saveInvoiceSettings');button.disabled=true;try{const issuer={};for(const k of ['name','address','taxId','phone'])issuer[k]=$('#invoiceIssuer_'+k).value.trim();if(!issuer.name||!issuer.address||!issuer.phone)throw Error('กรอกชื่อ ที่อยู่ และเบอร์โทรโรงน้ำ');DB.settings.header.invoice={...invoiceConfig(),issuer,productMap:{jugs:$('#invoiceProduct_jugs').value,packs:$('#invoiceProduct_packs').value},customerLocality:$('#invoiceCustomerLocality').value.trim()};dbSave();if(authIdentity&&!(await flushOnline()))throw Error('ข้อมูลยังรอส่ง กรุณาตรวจการซิงก์');$('#invoiceSettingsStatus').textContent='บันทึกข้อมูลใบแจ้งหนี้แล้ว';}catch(e){$('#invoiceSettingsStatus').textContent=e.message;}finally{button.disabled=false;}};}

/* ---------- DEBTORS ---------- */
const { KASET, PHU } = FreshyDistricts;
let extraDebtDistrict = '';
const DEBT_REGIONS = { debtorsNai:'nai', debtorsOther:'kaset', debtorsPhu:'phu', debtorsDistricts:'extra' };
const physicalArea = region => region === 'nai' ? 'nai' : 'other';
const selectedDistrict = region => region === 'kaset' ? KASET : region === 'phu' ? PHU : region === 'extra' ? extraDebtDistrict : '';
const isDebtRegion = region => ['nai','kaset','phu','extra','other'].includes(region);
const inDebtRegion = (row, region) => FreshyDistricts.matches(DB.villages, row, region, extraDebtDistrict);
const districtOf = name => FreshyDistricts.resolve(DB.villages, name);
function regionTitle(region) {
  if (region === 'nai') return 'บ้านนาไฮ';
  if (region === 'other') return 'บ้านอื่น ๆ';
  const district = selectedDistrict(region);
  return district ? 'เขต' + district : 'รอระบุอำเภอ';
}
function knownVillages() {
  return [...new Set([...DB.villages.map(row => row.name), ...DB.customers.map(row => row.village),
    ...DB.debtors.map(row => row.village), ...FreshyDistricts.names].filter(Boolean))];
}
function districtsOutsideMain() {
  const districts = knownVillages().filter(name => !FreshyDistricts.isNai(name)).map(districtOf);
  return [...new Set(districts.filter(district => district !== KASET && district !== PHU))];
}
function villageNamesFor(region) {
  return knownVillages().filter(name => !FreshyDistricts.isNai(name) && inDebtRegion({area:'other',village:name},region))
    .sort((left,right) => left.localeCompare(right,'th'));
}
function districtOptions(value = '') {
  const districts = [...new Set([KASET, PHU, ...districtsOutsideMain().filter(Boolean), value].filter(Boolean))];
  return '<option value="">เลือกอำเภอ</option>' + districts.map(district =>
    '<option value="' + esc(district) + '"' + (value === district ? ' selected' : '') + '>' + esc(district) + '</option>'
  ).join('') + '<option value="__new">เพิ่มชื่ออำเภอเอง</option>';
}
function districtField(id, value = '') {
  return `<div class="field district-field"><label for="${id}">อำเภอ</label><select id="${id}">${districtOptions(value)}</select><input id="${id}_new" placeholder="พิมพ์ชื่ออำเภอ" aria-label="ชื่ออำเภอใหม่" maxlength="60" hidden></div>`;
}
function bindDistrictField(id, villageInput, hint) {
  const field = document.getElementById(id);
  const custom = document.getElementById(id + '_new');
  const mapsLink = hint?.querySelector('a');
  const message = hint?.querySelector('span');
  function refreshVillage() {
    const name = villageInput.value.trim();
    const district = districtOf(name);
    field.value = district;
    field.disabled = !!district;
    custom.hidden = true;
    custom.value = '';
    if (mapsLink) {
      mapsLink.hidden = !name || !!district;
      if (!mapsLink.hidden) mapsLink.href = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(name + ' จังหวัดชัยภูมิ');
    }
    if (message) message.textContent = district ? 'พบอำเภอจากทะเบียนหมู่บ้าน' : !name ? '' : authIdentity && !isAdmin() ? 'ถ้าระบบยังยืนยันอำเภอไม่ได้ รายการจะอยู่ในหน้ารอระบุอำเภอ' : 'ยังไม่พบอำเภอ กรุณาเลือกหรือเพิ่มชื่อเอง';
  }
  field.addEventListener('change', () => {
    custom.hidden = field.value !== '__new';
    if (!custom.hidden) custom.focus();
  });
  villageInput.addEventListener('input', refreshVillage);
  refreshVillage();
  return refreshVillage;
}
function districtValue(id) {
  const field = document.getElementById(id);
  return FreshyDistricts.districtName(field.value === '__new' ? document.getElementById(id + '_new').value : field.value);
}
function districtHint(id) {
  return '<p id="' + id + '" class="district-hint full"><span role="status"></span> <a href="https://www.google.com/maps" target="_blank" rel="noopener noreferrer" hidden>ค้นใน Google Maps</a></p>';
}

function villageFilterMatches(row, region, value) {
  return region === 'nai' ? String(row.moo) === value : FreshyDistricts.key(row.village) === FreshyDistricts.key(value);
}
// Search-only normalization: never use this to merge, select or update customer identities.
function normalizeDebtQuery(value) {
  return String(value ?? '').normalize('NFKC').toLocaleLowerCase('th').replace(/[\s\u200b\u200c\u200d\ufeff]+/g,'');
}
function matchesDebtSearch(row, query, preparedQuery=normalizeDebtQuery(query), districtFor=row=>FreshyDistricts.districtFor(DB.villages,row)) {
  if(!preparedQuery)return true;
  const village=row.area==='nai'?'บ้านนาไฮ':row.village;
  return normalizeDebtQuery(row.customerName).includes(preparedQuery) ||
    normalizeDebtQuery(village).includes(preparedQuery) ||
    normalizeDebtQuery(districtFor(row)).includes(preparedQuery);
}
function debtLocationKey(row){return JSON.stringify([row.area,row.village||'',row.villageId||'']);}
function customerNameMatches(customers,area,query) {
  const q=normalizeDebtQuery(query);
  if(!q)return [];
  const matches=[];
  for(const c of customers){
    if(c.duplicateArchive||c.area!==area)continue;
    const name=normalizeDebtQuery(c.name),code=normalizeDebtQuery(c.code);
    if(name.includes(q)||code.includes(q))matches.push({c,rank:c.name===query||code===q?0:name.startsWith(q)?1:2});
  }
  return matches.sort((a,b)=>a.rank-b.rank).map(x=>x.c);
}
let debtorFilter={nai:'all',kaset:'all',phu:'all',extra:'all'}, debtorSearch='';
let custSearch={nai:'',other:''}, custCredit={nai:'all',other:'all'};
const custDuplicateOnly={nai:false,other:false};
let debtorPage={nai:0,kaset:0,phu:0,extra:0},debtorRowPages=Object.create(null);
const DEBT_ROWS_PER_PAGE=10;
/* ---------- ADMIN DEBT CORRECTION AND PASSWORD-GATED RECOVERY ---------- */
let recoveryRecords=null,recoveryUnlocked=false,recoveryError='',recoveryTimer=null,recoveryLoading=false,recoveryGeneration=0;
function adminDebtButtons(record){return isAdmin()?'<button type="button" class="btn btn-ghost btn-sm debt-action debt-action-edit editAdminDebt" data-id="'+esc(record.id)+'"><i data-lucide="pencil" aria-hidden="true"></i> แก้ไขรายการ</button> <button type="button" class="btn btn-danger btn-sm debt-action debt-action-delete deleteAdminDebt" data-id="'+esc(record.id)+'"><i data-lucide="trash-2" aria-hidden="true"></i> ลบรายการ</button>':'';}
async function adminDebtRequest(action,args={}){
 if(!isAdmin())throw Error('เฉพาะแอดมินเท่านั้น');
 if(window.FRESHY_PREVIEW)return demoDebtAction(action,args);
 if(!authIdentity)throw Error('กรุณาเข้าสู่ระบบออนไลน์');
 if(['edit','delete','restore'].includes(action)&&!(await flushOnline()))throw Error('กรุณาส่งข้อมูลรอซิงก์ให้สำเร็จก่อน');
 const before=FreshySync.shared(DB),result=await apiRequest('/api/debt-admin',{method:'POST',body:JSON.stringify({...args,action,expectedRevision:remoteBase?.settings?._resetRevision||''})});
 if(result.payload){acceptRemote(result.payload,FreshySync.diff(before,FreshySync.shared(DB)));broadcastOnlineChange();renderNav();}
 return result;
}
function demoDebtAction(action,args){
 const findArchive=()=>DB.sentEmails.find(row=>row.id===args.archiveId&&row.type==='deleted-debt'&&row.status==='deleted');
 if(action==='unlock'){
  if(args.password!=='admin-demo')throw Error('รหัสสาธิตไม่ถูกต้อง');
  return;
 }
 if(action==='lock')return;
 if(action==='restore'){
  if(!recoveryUnlocked)throw Error('กรุณายืนยันรหัสสาธิตก่อน');
  const archive=findArchive();
  if(!archive||DB.debtors.some(row=>row.id===archive.record.id))throw Error('รายการนี้ถูกกู้คืนแล้วหรือมีรหัสซ้ำ');
  DB.debtors.push(archive.record);
  archive.status='restored';
  audit('กู้คืนรายการตัวอย่าง',archive.record.customerName);
  return;
 }
 const record=DB.debtors.find(row=>row.id===args.id);
 if(!record)throw Error('ไม่พบรายการตัวอย่าง');
 if(action==='edit'){
  const patch=args.patch,customer=DB.customers.find(row=>row.id===patch.customerId);
  if(!customer||!/^\d{4}-\d{2}-\d{2}$/.test(patch.debtDate))throw Error('เลือกลูกค้าและวันที่ให้ครบ');
  if([patch.jugs,patch.packs,patch.jugAmount,patch.packAmount].some(value=>!Number.isFinite(value)||value<0))throw Error('กรอกจำนวนและยอดเงินให้ถูกต้อง');
  Object.assign(record,patch,{customerName:customer.name,area:customer.area,moo:customer.moo,village:customer.village,total:Math.round((patch.jugAmount+patch.packAmount)*100)/100});
  audit('แก้ไขลูกหนี้ตัวอย่าง',record.customerName);
 }else if(action==='delete'){
  DB.sentEmails.unshift({id:args.operationId,type:'deleted-debt',status:'deleted',record:{...record},ts:new Date().toISOString(),reason:args.reason,deletedBy:me().name});
  DB.debtors=DB.debtors.filter(row=>row.id!==record.id);
  audit('ลบลูกหนี้ตัวอย่าง',record.customerName);
 }
}
function openEditAdminDebt(id){
 if(!isAdmin())return;const record=DB.debtors.find(x=>x.id===id);if(!record)return;const expected=FreshySync.clone(record);
 const options=DB.customers.filter(c=>!c.duplicateArchive||c.id===record.customerId).map(c=>'<option value="'+esc(c.id)+'" '+(c.id===record.customerId?'selected':'')+'>'+esc(customerRegistrationCode(c))+' · '+esc(c.name)+'</option>').join(''),hasCustomer=DB.customers.some(c=>c.id===record.customerId);
 openModal('<div class="modal-head"><h3>แก้ไขรายการลูกหนี้ · แอดมิน</h3><button class="x" onclick="closeModal()">×</button></div><div class="modal-body"><p>แก้เฉพาะรายการนี้ สถานะค้างชำระหรือรับชำระยังคงเดิม</p><div class="form-grid"><div class="field full"><label for="adminDebtCustomer">ชื่อลูกค้า / รหัสลูกค้า (เลือกรายที่ถูกต้อง)</label><select id="adminDebtCustomer">'+(!hasCustomer?'<option value="'+esc(record.customerId)+'">'+esc(record.customerName)+'</option>':'')+options+'</select></div><div class="field"><label for="adminDebtDate">วันที่ค้างชำระ</label><input id="adminDebtDate" type="date" value="'+esc(record.debtDate)+'"></div>'+[['jugs','จำนวนถัง'],['packs','จำนวนแพ็ค'],['jugAmount','เงินน้ำถัง (บาท)'],['packAmount','เงินน้ำแพ็ค (บาท)']].map(([k,label])=>'<div class="field"><label for="adminDebt_'+k+'">'+label+'</label><input id="adminDebt_'+k+'" type="number" min="0" step="'+(k==='jugs'||k==='packs'?'1':'0.01')+'" value="'+esc(record[k]??0)+'"></div>').join('')+'</div><p class="help-text">ยอดรวมคำนวณจากเงินน้ำถัง + เงินน้ำแพ็ค</p><p id="adminDebtError" role="alert"></p></div><div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button><button class="btn btn-primary" id="saveAdminDebt">บันทึกการแก้ไข</button></div>');
 $('#saveAdminDebt').onclick=async()=>{const button=$('#saveAdminDebt');button.disabled=true;try{const patch={customerId:$('#adminDebtCustomer').value,debtDate:$('#adminDebtDate').value};for(const k of ['jugs','packs','jugAmount','packAmount'])patch[k]=Number($('#adminDebt_'+k).value);await adminDebtRequest('edit',{id,expected,patch});closeModal();renderPage();toast('แก้ไขรายการแล้ว','success');}catch(e){$('#adminDebtError').textContent=e.message;button.disabled=false;}};
}
function openDeleteAdminDebt(id){
 if(!isAdmin())return;const record=DB.debtors.find(x=>x.id===id);if(!record)return;const expected=FreshySync.clone(record),operationId=crypto.randomUUID();
 openModal('<div class="modal-head"><h3>ลบ'+(record.status==='paid'?'ประวัติรับชำระ':'รายการค้างชำระ')+'</h3><button class="x" onclick="closeModal()">×</button></div><div class="modal-body"><p><b>'+esc(record.customerName)+'</b> · '+esc(thDate(record.debtDate))+' · '+fmtN(record.total)+' บาท</p><p>รายการนี้จะออกจากยอดและรายงานปัจจุบัน เก็บสำเนาเข้ารหัสไว้ในหน้ากู้คืนข้อมูลที่ลบ โดยไม่กดรับชำระ</p><div class="field"><label for="adminDeleteReason">เหตุผลที่ลบ</label><textarea id="adminDeleteReason" maxlength="2000" rows="3" placeholder="เช่น กรอกชื่อผิด หรือบันทึกซ้ำ"></textarea></div><p id="adminDeleteError" role="alert"></p></div><div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button><button class="btn btn-danger" id="confirmAdminDelete">ยืนยันลบรายการ</button></div>');
 $('#confirmAdminDelete').onclick=async()=>{const reason=$('#adminDeleteReason').value.trim();if(!reason){$('#adminDeleteError').textContent='กรอกเหตุผลที่ลบ';return;}const button=$('#confirmAdminDelete');button.disabled=true;try{await adminDebtRequest('delete',{id,expected,reason,operationId});closeModal();renderPage();toast('ลบรายการแล้ว · กู้คืนได้จากหน้ากู้คืนข้อมูลที่ลบ','success');}catch(e){$('#adminDeleteError').textContent=e.message;button.disabled=false;}};
}
function bindAdminDebtButtons(root=$('#pageContent')){root.querySelectorAll('.editAdminDebt').forEach(b=>b.onclick=()=>openEditAdminDebt(b.dataset.id));root.querySelectorAll('.deleteAdminDebt').forEach(b=>b.onclick=()=>openDeleteAdminDebt(b.dataset.id));}
function lockRecovery(){recoveryGeneration++;clearTimeout(recoveryTimer);recoveryTimer=null;recoveryRecords=null;recoveryUnlocked=false;recoveryError='';recoveryLoading=false;if(authIdentity&&isAdmin())adminDebtRequest('lock').catch(()=>{});}
async function loadDeletedRecovery(){
 const generation=recoveryGeneration;recoveryLoading=true;renderDeletedRecovery();try{const data=window.FRESHY_PREVIEW
  ? {records:DB.sentEmails.filter(row=>row.type==='deleted-debt'&&row.status==='deleted'&&row.record).map(row=>({archiveId:row.id,record:row.record,deletedAt:row.ts,deletedBy:row.deletedBy,reason:row.reason}))}
  : await apiRequest('/api/debt-admin',{method:'GET'});if(generation!==recoveryGeneration)return;recoveryRecords=data.records;}catch(e){if(generation===recoveryGeneration){recoveryRecords=null;recoveryUnlocked=false;recoveryError=e.message;}}finally{if(generation===recoveryGeneration){recoveryLoading=false;if(currentPage==='deletedRecovery')renderDeletedRecovery();}}
}
function renderDeletedRecovery(){
 if(!isAdmin())return;
 if(!recoveryUnlocked){$('#pageContent').innerHTML='<div class="page-head"><h2>กู้คืนข้อมูลที่ลบ</h2></div><div class="panel"><div class="panel-body"><h3>ยืนยันตัวตนแอดมิน</h3><p>ใช้รหัสสาธิต <strong>admin-demo</strong> เพื่อเปิดรายการตัวอย่างที่ลบ</p><form id="recoveryUnlockForm"><div class="field"><label for="recoveryPassword">รหัสสาธิต</label><input id="recoveryPassword" type="password" autocomplete="off" maxlength="1024" required></div><p id="recoveryUnlockError" role="alert">'+esc(recoveryError)+'</p><button class="btn btn-primary" id="unlockRecovery">ยืนยันและเข้าหน้ากู้คืน</button></form></div></div>';
 $('#recoveryUnlockForm').onsubmit=async e=>{e.preventDefault();const generation=recoveryGeneration,input=$('#recoveryPassword'),password=input.value,button=$('#unlockRecovery');input.value='';button.disabled=true;try{await adminDebtRequest('unlock',{password});if(generation!==recoveryGeneration||currentPage!=='deletedRecovery'){adminDebtRequest('lock').catch(()=>{});return;}recoveryUnlocked=true;recoveryError='';recoveryTimer=setTimeout(()=>{lockRecovery();if(currentPage==='deletedRecovery')renderDeletedRecovery();},300000);await loadDeletedRecovery();}catch(error){if(button.isConnected){$('#recoveryUnlockError').textContent=error.message;button.disabled=false;}}};return;}
 const rows=recoveryRecords||[];
 $('#pageContent').innerHTML='<div class="page-head"><h2>กู้คืนข้อมูลที่ลบ</h2><button class="btn btn-ghost" id="lockRecovery">ล็อกหน้ากู้คืน</button></div><p class="help-text">กู้คืนด้วยรหัสรายการและสถานะเดิม ระบบไม่สร้างยอดซ้ำ · หน้านี้จะล็อกใน 5 นาที หรือเมื่อออกจากหน้า</p><p role="status">'+(recoveryLoading?'กำลังโหลดรายการที่ลบ…':esc(recoveryError))+'</p><div class="panel"><div class="tbl-wrap"><table class="tbl"><thead><tr><th>ลูกค้า</th><th>วันที่ค้าง</th><th>สถานะเดิม</th><th>ยอดเงิน</th><th>วันที่ลบ / ผู้ลบ</th><th>เหตุผล</th><th>กู้คืน</th></tr></thead><tbody>'+rows.map(x=>'<tr><td>'+esc(x.record.customerName)+'</td><td>'+esc(thDate(x.record.debtDate))+'</td><td>'+(x.record.status==='paid'?'รับชำระแล้ว':'ค้างชำระ')+'</td><td>'+fmtN(x.record.total)+'</td><td>'+esc(thDateTime(x.deletedAt))+' · '+esc(x.deletedBy)+'</td><td>'+esc(x.reason)+'</td><td><button class="btn btn-primary btn-sm restoreDeletedDebt" data-id="'+esc(x.archiveId)+'">กู้คืนรายการ</button></td></tr>').join('')+'</tbody></table></div></div>'+(!rows.length&&!recoveryLoading?'<div class="empty-state">ไม่มีรายการที่ลบรอกู้คืน</div>':'');
 $('#lockRecovery').onclick=()=>{lockRecovery();renderDeletedRecovery();};
 $('#pageContent').querySelectorAll('.restoreDeletedDebt').forEach(button=>button.onclick=async()=>{if(!confirm('กู้คืนรายการนี้ด้วยยอดและสถานะเดิม?'))return;button.disabled=true;try{await adminDebtRequest('restore',{archiveId:button.dataset.id});await loadDeletedRecovery();toast('กู้คืนรายการแล้ว','success');}catch(e){recoveryError=e.message;button.disabled=false;if(/รหัสผ่าน|ยืนยัน/.test(e.message)){lockRecovery();renderDeletedRecovery();}else toast(e.message,'error');}});
}

const compactDebtorLayout=matchMedia('(max-width: 768px), (max-width: 900px) and (pointer: coarse)');
compactDebtorLayout.addEventListener('change',()=>{
 const area=DEBT_REGIONS[currentPage];
 if(area)renderDebtors(area);
});

function openDebtRowOptions(id,trigger){
 if(!isAdmin())return;
 const record=DB.debtors.find(row=>row.id===id);
 if(!record)return;
 openModal(`<div class="modal-head"><h3>ตัวเลือกรายการลูกหนี้</h3><button type="button" class="x" aria-label="ปิด" onclick="closeModal()">×</button></div>
 <div class="modal-body">
   <p>${esc(record.customerName)} · ${esc(thDate(record.debtDate))} · ${fmtN(record.total)} บาท</p>
   <div class="debt-option-actions">${adminDebtButtons(record)}</div>
 </div>`,trigger);
 const modal=$('#modalBox');
 bindAdminDebtButtons(modal);
 modal.onkeydown=event=>{if(event.key==='Escape')closeModal();};
 modal.querySelector('.x').focus();
}
document.addEventListener('click',event=>{
 if(!compactDebtorLayout.matches||!DEBT_REGIONS[currentPage])return;
 const menu=$('details.debt-secondary-menu[open]');
 if(menu&&(!menu.contains(event.target)||event.target.closest?.('.debt-menu-items button')))menu.open=false;
});
document.addEventListener('keydown',event=>{
 if(event.key!=='Escape')return;
 const menu=$('details.debt-secondary-menu[open]');
 if(menu){menu.open=false;menu.querySelector('summary').focus();}
});
function debtorRowsHtml(list){
 const compact=compactDebtorLayout.matches;
 const admin=isAdmin();
 return list.map(d=>{
 const payLabel=compact?'รับชำระ':'<i data-lucide="check" aria-hidden="true"></i> ชำระแล้ว';
 const payment=FreshyPayments.canReceive(d,me())?`<button type="button" class="btn ${compact?'':'btn-primary '}btn-sm debt-action debt-action-pay payOne${admin?'':' staffDebtPayment'}" data-id="${esc(d.id)}">${payLabel}</button>`:'<span class="pill gray">ดูข้อมูล</span>';
 const options=admin&&compact?`<button type="button" class="btn debt-row-option" data-id="${esc(d.id)}" aria-haspopup="dialog" title="ตัวเลือกรายการ" aria-label="ตัวเลือกรายการวันที่ ${esc(thDate(d.debtDate))}"><i data-lucide="ellipsis" aria-hidden="true"></i></button>`:'';
 const actions=compact?`<div class="debt-row-actions">${payment}${options}</div>`
   :admin?`<span class="desktopDebtActions">${payment} ${adminDebtButtons(d)}</span>`:payment;
 return `<tr><td data-mobile-label="วันที่ค้าง">${thDate(d.debtDate)}</td><td class="num" data-mobile-label="ถัง">${d.jugs||0}</td><td class="num" data-mobile-label="แพ็ค">${d.packs||0}</td><td class="num" data-mobile-label="เงินน้ำถัง">${fmtN(d.jugAmount)}</td><td class="num" data-mobile-label="เงินน้ำแพ็ค">${fmtN(d.packAmount)}</td><td class="num" data-mobile-label="ยอดรวม (บาท)"><b>${fmtN(d.total)}</b></td><td class="ce">${actions}</td></tr>`;
}).join('');}
function renderDebtors(area){
  const compact=compactDebtorLayout.matches;
  const extraDistricts = area === 'extra' ? districtsOutsideMain() : [];
  if (area === 'extra' && !extraDistricts.includes(extraDebtDistrict)) extraDebtDistrict = extraDistricts[0] || '';
  const villages = area==='nai' ? [] : villageNamesFor(area);
  if (area!=='nai' && !villages.includes(debtorFilter[area])) debtorFilter[area] = 'all';
  const f=debtorFilter[area];
  const filterChips=area==='nai'
    ?['all|ทั้งหมด','7|หมู่ที่ 7','16|หมู่ที่ 16']
    :null;
  const chipsHtml=filterChips ? filterChips.map(c=>{const [v,l]=c.split('|');return '<button class="chip'+(debtorFilter[area]===v?' active':'')+'" data-f="'+esc(v)+'">'+esc(l)+'</button>';}).join('') :
    '<select id="debtorVillageFilter" aria-label="กรองหมู่บ้าน"><option value="all">ทุกหมู่บ้าน</option>'+villages.map(name=>'<option value="'+esc(name)+'"'+(f===name?' selected':'')+'>'+esc(name)+'</option>').join('')+'</select>';
  const emailBtn=canEmail()?'<button class="btn btn-ghost btn-sm" id="emailReportBtn"><i data-lucide="mail"></i> ส่งรายงานทางอีเมล</button>':'';
  const printBtn=canPrint()?'<button class="btn btn-ghost btn-sm" id="printReportBtn"><i data-lucide="printer"></i> ปริ้น A4 / PDF</button>':'';
  const content=$('#pageContent');
  // Keep the focused input mounted through search results and live data updates.
  if(content.firstElementChild?.dataset.debtorRegion!==area){
    const tone=area==='nai'?'tone-blue':'tone-orange';
    content.innerHTML=`
      <div class="${tone}" data-debtor-region="${area}">
        <div class="page-head"><h2></h2><div class="actions"></div></div>
        <div class="toolbar">
          <div class="search-box"><i data-lucide="search"></i><input id="debtorSearch" aria-label="ค้นหาลูกหนี้หรือหมู่บ้าน" placeholder="ค้นหาชื่อลูกหนี้หรือหมู่บ้าน…" value="${esc(debtorSearch)}" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="search"></div>
          ${area==='extra'?'<select id="extraDebtDistrict" aria-label="เลือกอำเภอ"></select>':''}
          <div class="filter-chips"></div>
        </div>
        <div class="debtor-quick-matches" id="debtorQuickMatches" hidden></div>
        <div class="debtor-cards"></div>
        <div class="pager"><button class="btn btn-ghost btn-sm" id="debtPrev">ก่อนหน้า</button><span id="debtResultCount" role="status"></span><button class="btn btn-ghost btn-sm" id="debtNext">ถัดไป</button></div>
      </div>`;
    bindSearch($('#debtorSearch'),value=>{debtorSearch=value;debtorPage[area]=0;},()=>renderDebtorResults(area));
    $('#debtPrev').onclick=()=>{debtorPage[area]--;renderDebtorResults(area);};
    $('#debtNext').onclick=()=>{debtorPage[area]++;renderDebtorResults(area);};
    $('#extraDebtDistrict')?.addEventListener('change', event => {
      extraDebtDistrict = event.target.value; debtorFilter.extra = 'all'; debtorPage.extra = 0; renderDebtors('extra');
    });
  }
  content.firstElementChild.classList.toggle('debt-compact',compact);
  content.firstElementChild.classList.toggle('debt-desktop',!compact);
  $('#pageContent .page-head').classList.toggle('debt-page-head',compact);
  $('#pageContent .page-head h2').textContent='ลูกหนี้ค้างชำระ '+regionTitle(area);
  $('#pageContent .page-head .actions').innerHTML=compact?`
    <button type="button" class="btn btn-primary btn-sm" id="addDebtorBtn"><i data-lucide="plus" aria-hidden="true"></i> เพิ่มลูกหนี้</button>
    <details class="debt-secondary-menu">
      <summary>รายงาน <i data-lucide="chevron-down" aria-hidden="true"></i></summary>
      <div class="debt-menu-items" id="debtorReportActions">${printBtn}${emailBtn}</div>
    </details>`:`<button type="button" class="btn btn-gold btn-sm" id="addDebtorBtn"><i data-lucide="plus"></i> เพิ่มรายการลูกหนี้</button>${printBtn}${emailBtn}`;
  $('#addDebtorBtn').onclick=()=>openAddDebtor(area);
  if(printBtn)$('#printReportBtn').onclick=()=>openPrintOptions(area);
  if(emailBtn)$('#emailReportBtn').onclick=()=>openEmailReport(area);
  if(area==='extra')$('#extraDebtDistrict').innerHTML=extraDistricts.map(d=>'<option value="'+esc(d)+'"'+(d===extraDebtDistrict?' selected':'')+'>'+esc(d||'รอระบุอำเภอ')+'</option>').join('');
  $('#pageContent .filter-chips').innerHTML=chipsHtml;
  $('#debtorVillageFilter')?.addEventListener('change', event => {
    debtorFilter[area] = event.target.value; debtorPage[area] = 0; renderDebtors(area);
  });
  content.querySelectorAll('.chip').forEach(b=>b.onclick=()=>{debtorFilter[area]=b.dataset.f;debtorPage[area]=0;renderDebtors(area);});
  attachCsv();updateSyncNotice();
  renderDebtorResults(area);
}
function renderDebtorResults(area){
  const compact=compactDebtorLayout.matches;
  // Cache only for this render, so changes from realtime sync never leave a stale index.
  const regionCache=new Map(),districtCache=new Map();
  const cachedRegion=d=>{const key=debtLocationKey(d);if(!regionCache.has(key))regionCache.set(key,inDebtRegion(d,area));return regionCache.get(key);};
  const cachedDistrict=d=>{const key=debtLocationKey(d);if(!districtCache.has(key))districtCache.set(key,FreshyDistricts.districtFor(DB.villages,d));return districtCache.get(key);};
  let rows=scopeRows(DB.debtors).filter(d=>d.status==='unpaid'&&cachedRegion(d));
  const f=debtorFilter[area];
  if(f!=='all')rows=rows.filter(d=>villageFilterMatches(d,area,f));
  const search=normalizeDebtQuery(debtorSearch);
  if(search)rows=rows.filter(d=>matchesDebtSearch(d,debtorSearch,search,cachedDistrict));
  const groups={};
  rows.forEach(d=>{(groups[d.customerId]=groups[d.customerId]||[]).push(d);});
  let cardsHtml='';
  const pageSize=compact||window.matchMedia('(max-width:768px)').matches?10:30;
  const ids=Object.keys(groups);
  const query=search;
  if(query) {
    const ranks=new Map(ids.map(id=>{const name=normalizeDebtQuery(groups[id][0].customerName);return [id,name===query?0:name.startsWith(query)?1:name.includes(query)?2:3];}));
    ids.sort((a,b)=>ranks.get(a)-ranks.get(b));
  }
  const pages=Math.max(1,Math.ceil(ids.length/pageSize));
  debtorPage[area]=Math.min(debtorPage[area],pages-1);
  const customerMap=new Map(DB.customers.map(c=>[c.id,c]));
  const quick=$('#debtorQuickMatches');
  if(quick){
    quick.hidden=!query||!ids.length;
    quick.innerHTML=quick.hidden?'':ids.slice(0,8).map(id=>{
      const row=groups[id][0],customer=customerMap.get(id)||{};
      return `<button type="button" data-quick-id="${esc(id)}"><strong>${esc(row.customerName)}</strong><small>${esc(customer.code||'')} · ${esc(row.area==='nai'?'หมู่ '+row.moo:row.village||'')}</small></button>`;
    }).join('');
    quick.onclick=event=>{
      const button=event.target.closest('[data-quick-id]');
      if(!button)return;
      const index=ids.indexOf(button.dataset.quickId);
      if(index<0)return;
      debtorPage[area]=Math.floor(index/pageSize);
      renderDebtorResults(area);
      const card=[...document.querySelectorAll('.debtor-card')].find(el=>el.dataset.cid===button.dataset.quickId);
      if(card)card.scrollIntoView({block:'start',behavior:'instant'});
    };
  }
  ids.slice(debtorPage[area]*pageSize,(debtorPage[area]+1)*pageSize).forEach((cid,index)=>{
    const list=groups[cid].sort((a,b)=>a.debtDate<b.debtDate?-1:1);
    const c=customerMap.get(cid)||{};
    const tj=list.reduce((s,d)=>s+(d.jugs||0),0), tp=list.reduce((s,d)=>s+(d.packs||0),0), tt=list.reduce((s,d)=>s+d.total,0);
    const latest=list.reduce((a,b)=>String(a.createdAt)>String(b.createdAt)?a:b);
    const creator=recorderName(latest.createdBy);

    const rowPages=Math.ceil(list.length/DEBT_ROWS_PER_PAGE),rowPage=Math.min(debtorRowPages[cid]||0,rowPages-1);debtorRowPages[cid]=rowPage;
    const rowsHtml=debtorRowsHtml(list.slice(rowPage*DEBT_ROWS_PER_PAGE,(rowPage+1)*DEBT_ROWS_PER_PAGE));
    const rowPager=rowPages>1?`<div class="debtor-row-pager"><button class="btn btn-ghost btn-sm debtRowsPrev" data-cid="${esc(cid)}" ${rowPage===0?'disabled':''} aria-label="รายการก่อนหน้าของ ${esc(list[0].customerName)}">ก่อนหน้า</button><span class="debt-row-range">รายการ ${rowPage*DEBT_ROWS_PER_PAGE+1}–${Math.min((rowPage+1)*DEBT_ROWS_PER_PAGE,list.length)} / ${list.length}</span><button class="btn btn-ghost btn-sm debtRowsNext" data-cid="${esc(cid)}" ${rowPage===rowPages-1?'disabled':''} aria-label="รายการถัดไปของ ${esc(list[0].customerName)}">ถัดไป</button></div>`:'';
    const meta=area==='nai'?('หมู่ที่ '+(c.moo||list[0].moo||'-')):(list[0].village||c.village||'-')+' · '+(FreshyDistricts.districtFor(DB.villages,list[0])||'รอระบุอำเภอ');
    const phone=customerPhone(c);
    const name=esc(list[0].customerName);
    const archiveLabel=c.duplicateArchive?' · อยู่ในทะเบียนชื่อซ้ำ':'';
    const payAllIcon=compact?'':'<i data-lucide="badge-check" aria-hidden="true"></i> ';
    const payAll=list.some(d=>FreshyPayments.canReceive(d,me()))?`<button type="button" class="btn btn-primary btn-sm debt-action debt-action-pay-all payAll" data-cid="${esc(cid)}">${payAllIcon}จ่ายทั้งหมด</button>`:'';
    const phoneLabel=compact?'<i data-lucide="phone" aria-hidden="true"></i> แก้ไขเบอร์โทร':'เบอร์โทร';
    const phoneButton=canEditCustomerPhone(c)?`<button type="button" class="btn btn-ghost btn-sm customerPhoneEdit" data-cid="${esc(cid)}">${phoneLabel}</button>`:'';
    const documentButton=`<button type="button" class="btn btn-ghost btn-sm debtorDocument" data-cid="${esc(cid)}" aria-label="เปิดเอกสารลูกหนี้ ${name}"><i data-lucide="file-text" aria-hidden="true"></i> เอกสารลูกหนี้</button>`;
    const header=compact?`
        <div class="debt-customer"><div class="cname">${name}</div><div class="cmeta">${esc(meta)} · ค้าง ${list.length} ครั้ง${archiveLabel}${phone!=='-'?` · ${esc(phone)}`:''}</div></div>
        <div class="debt-header-actions">${payAll}
          <details class="debt-secondary-menu">
            <summary>ข้อมูลลูกหนี้ <i data-lucide="chevron-down" aria-hidden="true"></i></summary>
            <div class="debt-menu-items">${documentButton}${phoneButton}</div>
          </details>
        </div>`:`<div class="idx">${index+1}</div>
        <div><div class="cname">${name}</div><div class="cmeta">${esc(meta)} · เบอร์โทร: ${esc(phone)} · ค้าง ${list.length} ครั้ง${archiveLabel}</div></div>
        ${payAll}${phoneButton}${documentButton}`;
    cardsHtml+=`<div class="debtor-card" data-cid="${esc(cid)}" data-name="${name}">
      <div class="dc-head">${header}</div>
      <div class="tbl-scroll"><table class="debt-detail-table"><thead><tr><th>วันที่ค้าง</th><th class="num">ถัง</th><th class="num">แพ็ค</th><th class="num">เงินน้ำถัง</th><th class="num">เงินน้ำแพ็ค</th><th class="num">ยอดรวม</th><th class="ce">จัดการ</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>
      ${rowPager}<div class="dc-foot"><span>รวม <b>${tj}</b> ถัง</span><span><b>${tp}</b> แพ็ค</span><span class="total">ค้างทั้งหมด ${fmtN(tt)} บาท</span><span style="width:100%;font-size:11px;color:var(--muted);margin-top:4px;border-top:1px dashed var(--border);padding-top:6px">บันทึกล่าสุดโดย <b>${esc(creator)}</b> · ${thDateTimeSec(latest.createdAt)}</span></div>
    </div>`;
  });
  const cards=$('#pageContent .debtor-cards');
  const emptyMessage=debtorSearch?'ไม่พบลูกหนี้ตามคำค้น':'ไม่มีลูกหนี้ค้างชำระในหมวดนี้';
  cards.innerHTML=cardsHtml||`<div class="empty-state"><i data-lucide="party-popper"></i><p>${emptyMessage}</p></div>`;
  $('#debtPrev').disabled=debtorPage[area]===0;
  $('#debtNext').disabled=debtorPage[area]>=pages-1;
  $('#debtResultCount').textContent=`หน้า ${debtorPage[area]+1} / ${pages} · ${ids.length} ลูกหนี้`;
  cards.querySelectorAll('.customerPhoneEdit').forEach(button=>button.onclick=()=>openCustomerPhone(button.dataset.cid));
  cards.querySelectorAll('.debtorDocument').forEach(button=>button.onclick=()=>openPrintOptions(area,button.dataset.cid));
  cards.onclick=e=>{
    const button=e.target.closest('button');
    if(!button||button.disabled)return;
    const {id,cid}=button.dataset;
    if(button.classList.contains('debt-row-option')){openDebtRowOptions(id,button);return;}
    if(button.classList.contains('payOne')){markPaid(id);return;}
    if(button.classList.contains('editAdminDebt')){openEditAdminDebt(id);return;}
    if(button.classList.contains('deleteAdminDebt')){openDeleteAdminDebt(id);return;}
    if(!button.matches('.debtRowsPrev,.debtRowsNext'))return;
    const list=groups[cid],card=button.closest('.debtor-card'),pages=Math.ceil(list.length/DEBT_ROWS_PER_PAGE);
    const page=Math.max(0,Math.min(pages-1,debtorRowPages[cid]+(button.classList.contains('debtRowsNext')?1:-1)));
    debtorRowPages[cid]=page;
    card.querySelector('tbody').innerHTML=debtorRowsHtml(list.slice(page*DEBT_ROWS_PER_PAGE,(page+1)*DEBT_ROWS_PER_PAGE));
    card.querySelector('.debt-row-range').textContent='รายการ '+(page*DEBT_ROWS_PER_PAGE+1)+'–'+Math.min((page+1)*DEBT_ROWS_PER_PAGE,list.length)+' / '+list.length;
    card.querySelector('.debtRowsPrev').disabled=page===0;
    card.querySelector('.debtRowsNext').disabled=page===pages-1;
    renderIcons();
  };
  cards.querySelectorAll('.payAll').forEach(b=>b.onclick=()=>markPaid(groups[b.dataset.cid].filter(d=>FreshyPayments.canReceive(d,me())).map(d=>d.id)));
  renderIcons();
}
async function markPaid(value){
 const ids=Array.isArray(value)?value:[value];if(!ids.length)return;
 const rows=ids.map(id=>DB.debtors.find(d=>d.id===id));if(rows.some(d=>!FreshyPayments.canReceive(d,me()))){toast('รายการนี้รับชำระไปแล้ว กรุณาตรวจข้อมูลล่าสุด','info');return;}
 const buttons=[...document.querySelectorAll('.payOne,.payAll')];buttons.forEach(b=>b.disabled=true);
 try{await paymentAction('receive',ids);toast(isAdmin()?'บันทึกรับชำระและอนุมัติแล้ว':'รับชำระเรียบร้อยแล้ว รอแอดมินตรวจสอบหรืออนุมัติ','success');renderNav();renderPage();}
 catch(e){toast(e.message,'error');}finally{buttons.forEach(b=>b.disabled=false);}
}
function openAddDebtor(region){
  const area=physicalArea(region);
  const villageList=knownVillages().filter(name=>!FreshyDistricts.isNai(name));
  openModal(`
    <div class="modal-head"><h3><i data-lucide="plus-circle"></i> เพิ่มรายการลูกหนี้ค้างจ่าย ${esc(regionTitle(region))}</h3><button class="x" onclick="closeModal()"><i data-lucide="x"></i></button></div>
    <div class="modal-body">
      <p style="font-size:13px;color:var(--muted);margin-bottom:12px">เลือกชื่อลูกหนี้ กรอกจำนวนและยอดเงิน แล้วกดปุ่มบันทึกด้านล่าง</p>
      <div class="form-grid debt-form-grid">
        <div class="field full" style="position:relative"><label>ชื่อลูกหนี้ <span style="color:var(--red)">*</span></label>
          <input id="f_name" class="f-step" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" aria-controls="f_nameSug" placeholder="พิมพ์ชื่อหรือรหัสลูกค้า...">
          <div class="search-suggest hidden" id="f_nameSug" style="position:absolute;top:auto;left:0;right:0;z-index:40"></div>
        </div>
        <div class="field"><label>รหัสลูกหนี้ (ระบบรันอัตโนมัติ)</label><input id="f_code" readonly style="background:#f1f3f6;font-weight:700;color:var(--navy2)" value="รอพิมพ์ชื่อ"></div>
        <div class="field"><label>${area==='nai'?'หมู่ที่ (พิมพ์ 7 หรือ 16 ได้)':'ชื่อบ้าน / หมู่บ้าน'}</label><input id="f_area" class="f-step" autocomplete="off" list="villageSuggestions" placeholder="${area==='nai'?'เช่น 7 หรือ 16':'เลือก/พิมพ์หมู่บ้าน'}"></div><datalist id="villageSuggestions">${(area==='nai'?['7','16']:villageList).map(v=>'<option value="'+esc(v)+'"></option>').join('')}</datalist><div class="field full"><label>รหัสหมู่บ้าน (อัตโนมัติ)</label><input id="f_villageCode" readonly></div>
        ${area==='other'?districtField('f_district')+districtHint('f_districtHint'):''}
        <div class="debt-product-group jug-group full"><div class="field"><label>จำนวนถังที่ค้าง</label><input type="number" inputmode="numeric" id="f_jugs" class="f-step" value="0" min="0"></div><div class="field"><label>เงินค้างน้ำถัง (บาท)</label><input type="number" inputmode="decimal" id="f_ja" class="f-step debt-money" value="0" min="0" step="0.01"></div></div>
        <div class="debt-product-group pack-group full"><div class="field"><label>จำนวนแพ็คที่ค้าง</label><input type="number" inputmode="numeric" id="f_packs" class="f-step" value="0" min="0"></div><div class="field"><label>เงินค้างน้ำแพ็ค (บาท)</label><input type="number" inputmode="decimal" id="f_pa" class="f-step debt-money" value="0" min="0" step="0.01"></div></div>
        <div class="field full"><label>วันที่ค้างชำระ</label><input type="date" id="f_date" class="f-step" value="${todayStr()}"></div>
        <div class="debt-total-preview full"><span>ยอดค้างรวมที่จะบันทึก</span><strong id="debtTotalPreview">0 บาท</strong></div>
      </div>
    </div>
    <div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button><button class="btn btn-primary" id="saveDebtor"><i data-lucide="save"></i> ยืนยันบันทึกลูกหนี้</button></div>`);
  $('#modalBox').classList.add('debt-entry-modal');
  let selectedCustId=null;
  const nameI=$('#f_name'), sug=$('#f_nameSug'), codeI=$('#f_code'), areaI=$('#f_area');
  const refreshDistrict = area === 'other' ? bindDistrictField('f_district',areaI,$('#f_districtHint')) : ()=>{};
  const villageName=()=>area==='nai'?'บ้านนาไฮ หมู่ '+areaI.value.trim():areaI.value.trim();
  const updateVillageCode=()=>{$('#f_villageCode').value=areaI.value.trim()?FreshyFeatures.villageCode(DB.villages,villageName()):'รอเลือกหมู่บ้าน';};areaI.addEventListener('input',updateVillageCode);
  function applyCustomer(c){
    if(c){selectedCustId=c.id;codeI.value=c.code;areaI.value=area==='nai'?(c.moo||''):(c.village||'');}
    else{selectedCustId=null;codeI.value=nextCustomerCode();}
    updateVillageCode(); refreshDistrict();
  }
  const suggestedNewCode=nextCustomerCode();
  nameI.addEventListener('input',()=>{
    const v=nameI.value.trim();
    const results=customerNameMatches(DB.customers,area,v);
    const exact=results.filter(c=>c.name===v);
    const matches=exact.concat(results.filter(c=>c.name!==v)).slice(0,10);
    if(v&&matches.length){
      sug.innerHTML=matches.map(c=>`<div data-id="${esc(c.id)}">${esc(c.name)} · ${esc(c.code)}${area==='nai'?' · หมู่ '+esc(c.moo):' · '+esc(c.village)}</div>`).join('');
      sug.classList.remove('hidden');
      sug.querySelectorAll('div').forEach(d=>d.addEventListener('click',()=>{
        const c=DB.customers.find(x=>!x.duplicateArchive&&String(x.id)===d.dataset.id);if(!c)return;nameI.value=c.name;applyCustomer(c);sug.classList.add('hidden');areaI.focus();
      }));
      if(exact.length===1)applyCustomer(exact[0]);
      else{selectedCustId=null;codeI.value='เลือกชื่อลูกค้าจากรายการ';}
    }else{sug.classList.add('hidden');selectedCustId=null;codeI.value=v?suggestedNewCode+' (ลูกค้าใหม่)':'รอพิมพ์ชื่อ';}
  });
  // Enter navigation
  const steps=()=>[...$('#modalBox').querySelectorAll('.f-step')];
  function focusNext(el){const s=steps();const i=s.indexOf(el);if(i<s.length-1)s[i+1].focus();else $('#saveDebtor').click();}
  $('#modalBox').querySelectorAll('.f-step').forEach(el=>{
    el.addEventListener('keydown',e=>{
      if(e.key!=='Enter')return; e.preventDefault();
      if(el.id==='f_name'){
        const exact=DB.customers.filter(c=>!c.duplicateArchive&&c.area===area&&c.name===nameI.value.trim());
        if(exact.length>1&&!selectedCustId){toast('พบชื่อซ้ำ กรุณาเลือกรหัสลูกค้าจากรายการ','info');return;}
        if(exact.length===1){applyCustomer(exact[0]);sug.classList.add('hidden');focusNext(el);return;}
        const first=sug.querySelector('div');
        if(!sug.classList.contains('hidden')&&first){toast('กรุณาเลือกชื่อและรหัสลูกค้าจากรายการ','info');return;}
        if(!nameI.value.trim()){toast('กรุณาพิมพ์ชื่อลูกหนี้ก่อน','error');return;}
        if(!selectedCustId)applyCustomer(null);
        sug.classList.add('hidden');
      }
      focusNext(el);
    });
  });
  nameI.focus();
  const refreshDebtTotal=()=>{$('#debtTotalPreview').textContent=fmtN((+$('#f_ja').value||0)+(+$('#f_pa').value||0))+' บาท';};
  ['#f_ja','#f_pa'].forEach(sel=>$(sel).addEventListener('input',refreshDebtTotal));
  $('#modalBox').querySelectorAll('input[type="number"]').forEach(el=>el.addEventListener('focus',()=>el.select()));
  $('#saveDebtor').addEventListener('click',async event=>{
    const saveBtn=event.currentTarget;
    const name=nameI.value.trim(); if(!name){toast('กรุณาพิมพ์ชื่อลูกหนี้','error');nameI.focus();return;}
    const jugs=+$('#f_jugs').value||0, packs=+$('#f_packs').value||0, ja=+$('#f_ja').value||0, pa=+$('#f_pa').value||0;
    if(![jugs,packs].every(x=>Number.isSafeInteger(x)&&x>=0)||![ja,pa].every(x=>x>=0&&Number.isSafeInteger(Math.round(x*100))&&Number(x.toFixed(2))===x)){toast('จำนวนต้องเป็นจำนวนเต็ม และยอดเงินต้องไม่ติดลบหรือมีทศนิยมเกิน 2 ตำแหน่ง','error');return;}
    const totalSatang=Math.round(ja*100)+Math.round(pa*100);
    if(!Number.isSafeInteger(totalSatang)){toast('ยอดเงินมากเกินกว่าที่ระบบจะบันทึกได้','error');return;}
    if(jugs+packs===0){toast('กรุณาระบุจำนวนถังหรือแพ็ค','error');return;}
    const areaValue=areaI.value.trim(),debtDate=$('#f_date').value,requestedVillage=villageName();
    if(!areaValue||!/^\d{4}-\d{2}-\d{2}$/.test(debtDate)){toast('กรุณาระบุหมู่บ้านและวันที่ค้าง','error');return;}
    const district = area==='nai' ? KASET : districtValue('f_district');
    if (!district && (!authIdentity || isAdmin())) { toast('กรุณาเลือกหรือกรอกอำเภอ','error'); $('#f_district').focus(); return; }
    if (area==='other' && FreshyDistricts.isNai(requestedVillage)) { toast('กรุณาบันทึกบ้านนาไฮในหน้าลูกหนี้บ้านนาไฮ','error'); return; }
    if (area==='nai' && !['7','16'].includes(areaValue)) { toast('กรุณาเลือกหมู่ที่ 7 หรือ 16','error'); return; }
    const exact=DB.customers.filter(c=>!c.duplicateArchive&&c.area===area&&c.name===name);
    let c=selectedCustId?exact.find(row=>row.id===selectedCustId):exact.length===1?exact[0]:null;
    if(!c&&exact.length){toast('กรุณาเลือกรหัสลูกค้าจากรายการ','info');nameI.focus();return;}
    const actor=me(),authId=authIdentity?.id,customerId=c?.id;
    const newCustomer=!c;
    saveBtn.disabled=true;saveBtn.textContent='กำลังบันทึก…';
    let villageRecord,code;
    try{
      requireWritable();
      villageRecord=await ensureVillage(requestedVillage,district);
      if(!saveBtn.isConnected||me()?.id!==actor?.id||authIdentity?.id!==authId)return;
      if(newCustomer)code=await reserveCustomerCode();
      if(!saveBtn.isConnected||me()?.id!==actor?.id||authIdentity?.id!==authId)return;
      requireWritable();
      if(customerId){
        c=DB.customers.find(row=>row.id===customerId);
        if(!c||c.duplicateArchive||c.name!==name||c.area!==area)throw Error('ข้อมูลลูกค้าเปลี่ยนแล้ว กรุณาเลือกชื่อลูกค้าอีกครั้ง');
      }else if(DB.customers.some(row=>!row.duplicateArchive&&row.area===area&&row.name===name)){
        throw Error('พบชื่อลูกค้าในระบบแล้ว กรุณาเลือกจากรายการก่อนบันทึก');
      }
    }catch(error){saveBtn.disabled=false;saveBtn.textContent='ยืนยันบันทึกลูกหนี้';toast(syncErrorText(error.message),'error');return;}
    if(newCustomer){
      c=dbAdd('customers',{code,name,area,villageId:villageRecord.id,villageCode:villageRecord.code,moo:area==='nai'?areaValue:'',village:area==='other'?villageRecord.name:'',address:'',createdAt:todayStr(),createdBy:actor.id,managedBy:actor.id,responsibleBy:actor.id},false);
      audit('เพิ่มลูกค้าใหม่',name+' ('+code+')',false);
    }
    const moo=area==='nai'?areaValue:(c.moo||'');
    const village=area==='other'?villageRecord.name:(c.village||'');
    const d=dbAdd('debtors',{customerId:c.id,customerName:c.name,area,moo,village,villageId:villageRecord.id,villageCode:villageRecord.code,debtDate,jugs,packs,jugAmount:ja,packAmount:pa,total:totalSatang/100,status:'unpaid',createdAt:new Date().toISOString(),createdBy:actor.id},false);
    audit('เพิ่มลูกหนี้',c.name+' ค้าง '+fmtN(d.total)+' บาท',false);
    const cached=dbSave();
    if(authId)await flushOnline();
    if(authIdentity?.id!==authId||me()?.id!==actor.id)return;
    const confirmed=authId?remoteBase?.debtors?.some(row=>row.id===d.id):cached;
    const sameForm=saveBtn.isConnected;
    if(!confirmed&&!cached){
      if(sameForm)saveBtn.textContent='ยังไม่ยืนยันการบันทึก';
      toast('ยังยืนยันการบันทึกไม่ได้ · กรุณาตรวจสถานะก่อนบันทึกซ้ำ','error');return;
    }
    if(sameForm){closeModal();renderPage();}
    if(!confirmed){
      toast(syncIssues.some(item=>item.change.id===d.id||item.change.id===c.id)?'เก็บรายการไว้ให้ตรวจสอบแล้ว · เปิดข้อมูลรอส่งเพื่อดูรายละเอียด':'เก็บรายการไว้ในเครื่องแล้ว · ระบบจะส่งต่อเมื่อเชื่อมต่อได้','info');return;
    }
    const actualDistrict=area==='nai'?KASET:districtOf(villageRecord.name);
    if(sameForm&&!inDebtRegion(d,region)){
      const target = actualDistrict===KASET ? 'debtorsOther' : actualDistrict===PHU ? 'debtorsPhu' : 'debtorsDistricts';
      extraDebtDistrict = target==='debtorsDistricts' ? actualDistrict : extraDebtDistrict;
      debtorSearch = ''; debtorFilter[DEBT_REGIONS[target]] = 'all'; debtorPage[DEBT_REGIONS[target]] = 0;
      navigate(target);
    }
    toast('บันทึกลูกหนี้แล้ว · ' + (area==='nai' ? 'บ้านนาไฮ' : actualDistrict ? 'เขต'+actualDistrict : 'รอระบุอำเภอ'),'success');
    if(sameForm)$('#addDebtorBtn')?.focus();
    if(newCustomer)void sendAlert('newcustomer','[แจ้งเตือน] พนักงานเพิ่มลูกหนี้ใหม่ รหัสใหม่ '+code,'<p>พนักงาน <b>'+esc(actor.name)+'</b> ได้เพิ่มลูกหนี้ใหม่ในระบบ</p><ul><li>ชื่อ: '+esc(name)+'</li><li>รหัสลูกหนี้ใหม่: <b>'+esc(code)+'</b> (ระบบรันอัตโนมัติ ไม่ซ้ำกับคนอื่น)</li><li>หมวด: '+(area==='nai'?'บ้านนาไฮ':'บ้านอื่น ๆ')+'</li></ul>');
    if(DB.settings.email.alerts.addDebtor)void sendAlert('addDebtor','[แจ้งเตือน] พนักงานเพิ่มรายการลูกหนี้',
      `<p>พนักงาน <b>${esc(actor.name)}</b> เพิ่มรายการลูกหนี้</p><ul><li>ชื่อลูกหนี้: ${esc(c.name)} (${esc(c.code)})</li><li>หมู่บ้าน/หมู่ที่: ${esc(area==='nai'?'บ้านนาไฮ หมู่ที่ '+moo:village)}</li><li>วันที่ค้าง: ${thDate(d.debtDate)}</li><li>จำนวนถังค้าง: ${jugs} ถัง</li><li>จำนวนแพ็คค้าง: ${packs} แพ็ค</li><li>เงินค้างน้ำแพ็ค: ${fmtN(pa)} บาท</li><li>ยอดค้างรวม: ${fmtN(d.total)} บาท</li></ul>`);
  });
}

/* ---------- PAYMENTS (ประวัติรับชำระและการตรวจสอบ) ---------- */
let paySearch={nai:'',kaset:'',phu:'',other:''},paymentReplayPromise=null;
const PAYMENT_REGIONS={paymentsNai:'nai',paymentsKaset:'kaset',paymentsPhu:'phu',paymentsOther:'other'};
const paymentVillageFilter={nai:'',kaset:'',phu:'',other:''};
function paymentQueueKey(){return authIdentity?'freshy-payment-commands:'+supaCfg().url+':'+authIdentity.id:null;}
function paymentQueue(){try{return JSON.parse(localStorage.getItem(paymentQueueKey())||'[]');}catch{return [];}}
function savePaymentQueue(queue){const key=paymentQueueKey();if(!key)return;if(queue.length)localStorage.setItem(key,JSON.stringify(queue));else localStorage.removeItem(key);updateSyncNotice();}
function paymentError(error){
 const message=error.message||'';
 if(/PAYMENT_STALE|ALREADY_RECEIVED|NOT_PENDING|NOT_RECEIVED|UNDO_NOT_PENDING/.test(message))return 'รายการเปลี่ยนไปแล้ว กรุณาตรวจข้อมูลล่าสุดก่อนทำรายการใหม่';
 if(/FORBIDDEN|ADMIN_ONLY/.test(message))return 'บัญชีนี้ไม่มีสิทธิ์ทำรายการที่เลือก';
 if(/REASON_REQUIRED/.test(message))return 'กรุณากรอกเหตุผลก่อนยกเลิก';
 if(/PGRST202|WORKFLOW_REQUIRED/.test(message))return 'ระบบรับชำระกำลังอัปเดต กรุณารีเฟรชแล้วลองใหม่';
 return 'ยังยืนยันการบันทึกไม่ได้ ระบบเก็บรายการไว้และจะตรวจสอบซ้ำเมื่อเชื่อมต่อได้';
}
async function retryPaymentCommands(){
 if(typeof operatingLocked!=='undefined'&&operatingLocked)return;
 if(!authIdentity||!remoteBase||writePauseMessage())return;
 if(paymentReplayPromise)return paymentReplayPromise;
 paymentReplayPromise=(async()=>{
  while(authIdentity&&!writePauseMessage()){
   const command=paymentQueue().find(x=>!x.failed);if(!command)break;
   const before=FreshySync.shared(DB);
   try{
    const payload=await rpc('freshy_payment',command.body);
    acceptRemote(payload,FreshySync.diff(before,FreshySync.shared(DB)));
    savePaymentQueue(paymentQueue().filter(x=>x.body.request_id!==command.body.request_id));
    lastSyncAt=Date.now();broadcastOnlineChange();refreshSyncedView();
   }catch(error){
    const permanent=/^PT409$|^42501$/.test(error.code||'')||/REQUIRED|INVALID|REUSED|DUPLICATE|PGRST202/.test(error.message||'');
    if(permanent){savePaymentQueue(paymentQueue().map(x=>x.body.request_id===command.body.request_id?{...x,failed:paymentError(error)}:x));toast(paymentError(error),'error');}
    break;
   }
  }
 })();
 try{await paymentReplayPromise;}finally{paymentReplayPromise=null;updateSyncNotice();}
}
async function paymentAction(action,ids,reason=''){
 if(authIdentity){
  requireWritable();
  if(!(await flushOnline()))throw Error('กรุณารอให้ข้อมูลที่กำลังบันทึกส่งสำเร็จก่อนรับชำระ');
  requireWritable();
  const expected=Object.fromEntries(ids.map(id=>[id,FreshySync.clone(DB.debtors.find(d=>d.id===id)||null)]));
  const queued=paymentQueue().find(x=>!x.failed&&x.body.action===action&&FreshySync.equal(x.body.debtor_ids,ids)&&x.body.reason===reason);
  const command=queued||{body:{action,debtor_ids:ids,reason,expected,expected_revision:remoteBase.settings?._resetRevision||'',request_id:uid()},names:ids.map(id=>DB.debtors.find(d=>d.id===id)?.customerName||id),createdAt:new Date().toISOString()};
  if(!queued)savePaymentQueue([...paymentQueue(),command]);
  await retryPaymentCommands();
  const remaining=paymentQueue().find(x=>x.body.request_id===command.body.request_id);
  if(remaining)throw Error(remaining.failed||'ยังยืนยันการบันทึกไม่ได้ ระบบเก็บรายการไว้และจะตรวจสอบซ้ำเมื่อเชื่อมต่อได้');
  return;
 }
 // Design preview only: the production path always uses the authenticated RPC.
 const rows=ids.map(id=>DB.debtors.find(d=>d.id===id)),now=new Date().toISOString(),actor=me();
 if(rows.some(d=>!d))throw Error('ไม่พบรายการ');
 if(['approve','reject','approve_undo','reject_undo'].includes(action)&&!isAdmin())throw Error('เฉพาะแอดมินตรวจสอบได้');
 if(['cancel','reject','request_undo'].includes(action)&&!reason.trim())throw Error('กรุณากรอกเหตุผล');
 if(action==='receive'&&rows.some(d=>d.status!=='unpaid'))throw Error('รับชำระไปแล้ว');
 if(action==='cancel'&&rows.some(d=>!FreshyPayments.canCancel(d,actor)))throw Error('ไม่มีสิทธิ์ยกเลิกรายการนี้');
 const requestId=uid();
 for(const d of rows){
  if(action==='receive'){
   Object.assign(d,{status:'paid',paidAt:now,paidBy:actor.id,paidByName:actor.name,paymentReviewStatus:isAdmin()?'approved':'pending',paymentRequestId:requestId});
   if(isAdmin())Object.assign(d,{paymentApprovedBy:actor.id,paymentApprovedByName:actor.name,paymentApprovedAt:now});
   else DB.approvals.push({id:uid(),type:'payment',status:'pending',debtorId:d.id,debtorName:d.customerName,employeeId:actor.id,employeeName:actor.name,area:d.area,amount:d.total,ts:now,paymentRequestId:requestId,isDemo:true});
  }else if(action==='request_undo'){
   DB.approvals.push({id:uid(),type:'undo',status:'pending',debtorId:d.id,debtorName:d.customerName,employeeId:actor.id,employeeName:actor.name,area:d.area,amount:d.total,reason,ts:now,isDemo:true});
  }else{
   const a=DB.approvals.find(x=>x.debtorId===d.id&&x.status==='pending'&&(action.endsWith('_undo')?x.type!=='payment':x.type==='payment'));
   if(action==='approve')Object.assign(d,{paymentReviewStatus:'approved',paymentApprovedBy:actor.id,paymentApprovedByName:actor.name,paymentApprovedAt:now});
   if(['cancel','reject','approve_undo'].includes(action)){const why=reason||a?.reason||'';Object.assign(d,{status:'unpaid',paymentReviewStatus:'cancelled',paidAt:null,paidBy:null,paidByName:null,paymentCancellationReason:why,paymentCancelledBy:actor.id,paymentCancelledAt:now});}
   if(a)Object.assign(a,{status:['approve','approve_undo'].includes(action)?'approved':action==='cancel'?'cancelled':'rejected',decidedBy:actor.name,decidedById:actor.id,decidedAt:now,decisionReason:reason});
  }
 }
 audit('การรับชำระ · '+action,rows.map(d=>d.customerName).join(', ')+(reason?' · '+reason:''));dbSave();
}
function paymentLocation(row){
 if(row.area==='nai'){
  const moo=String(row.moo||'').trim();
  return {key:moo,label:moo?'หมู่ที่ '+moo:'รอระบุหมู่ที่'};
 }
 const saved=DB.villages.find(v=>v.id===row.villageId);
 const village=String(row.village||saved?.name||'').trim();
 return {key:FreshyDistricts.key(village),label:village||'รอระบุหมู่บ้าน'};
}
function visiblePayments(region,filtered=true){
 const rows=scopeRows(DB.debtors).filter(d=>inDebtRegion(d,region)&&d.status==='paid'&&(!isAdmin()||FreshyPayments.confirmed(d)));
 if(!filtered)return rows;
 const query=paySearch[region],village=paymentVillageFilter[region];
 return rows.filter(d=>(!query||matchesDebtSearch(d,query)||paymentLocation(d).label.includes(query))&&
   (!village||'v:'+paymentLocation(d).key===village))
  .sort((a,b)=>String(b.paidAt||'').localeCompare(String(a.paidAt||'')));
}
function paymentActions(row){
 const pending=FreshyPayments.review(row)==='pending';
 const undoPending=DB.approvals.some(a=>a.debtorId===row.id&&a.type!=='payment'&&a.status==='pending');
 const disabled=undoPending||!(FreshyPayments.canCancel(row,me())||row.paidBy===me().id);
 const label=undoPending?'รอแอดมินอนุมัติยกเลิก':pending||isAdmin()?'ยกเลิก':'ขอยกเลิก';
 const adminButtons=isAdmin()?[
  '<button type="button" class="btn btn-ghost btn-sm editAdminDebt" data-id="'+esc(row.id)+'"><i data-lucide="pencil" aria-hidden="true"></i> แก้ไข</button>',
  '<button type="button" class="btn btn-danger btn-sm deleteAdminDebt" data-id="'+esc(row.id)+'"><i data-lucide="trash-2" aria-hidden="true"></i> ลบ</button>'
 ]:[];
 return [...adminButtons,`<button type="button" class="btn btn-ghost btn-sm undoBtn" data-id="${esc(row.id)}" ${disabled?'disabled':''}><i data-lucide="rotate-ccw" aria-hidden="true"></i> ${label}</button>`];
}
function renderPaymentGroup(group){
 const admin=isAdmin();
 let desktop='',mobile='';
 for(const d of group.rows){
  const pending=FreshyPayments.review(d)==='pending';
  const status=`<span class="pill ${pending?'gold':'green'}">${esc(FreshyPayments.label(d))}</span>${d.paymentApprovedAt?`<small class="payment-reviewer">ตรวจโดย ${esc(d.paymentApprovedByName||recorderName(d.paymentApprovedBy))} · ${thDateTimeSec(d.paymentApprovedAt)}</small>`:''}`;
  const buttons=paymentActions(d);
  const details=`<dl><div><dt>วันที่ค้างชำระ</dt><dd>${thDate(d.debtDate)}</dd></div><div><dt>วันที่รับชำระ</dt><dd>${thDateTimeSec(d.paidAt)}</dd></div><div><dt>ผู้รับชำระ</dt><dd>${esc(d.paidByName||'-')}</dd></div></dl>`;
  desktop+=`<tr><td><b>${esc(d.customerName)}</b></td><td class="num"><b>${fmtN(d.total)} บาท</b></td><td>${thDate(d.debtDate)}</td><td>${thDateTimeSec(d.paidAt)}</td><td>${esc(d.paidByName||'-')}</td><td>${status}</td>${buttons.map(button=>`<td class="payment-action">${button}</td>`).join('')}</tr>`;
  mobile+=`<article class="payment-card"><div class="payment-card-head"><h4>${esc(d.customerName)}</h4><strong>${fmtN(d.total)} บาท</strong></div>${status}${details}<div class="payment-card-actions${admin?' payment-card-actions-admin':''}">${buttons.join('')}</div></article>`;
 }
 return `<section class="panel payment-group"><header class="panel-head"><h3>${esc(group.label)}</h3><span>${fmtN(group.rows.length)} รายการ · ${fmtN(group.total)} บาท</span></header>
 <div class="tbl-wrap payment-table"><table class="tbl"><thead><tr><th>ชื่อลูกหนี้</th><th class="num">ยอดรับชำระ</th><th>วันที่ค้าง</th><th>วันที่รับชำระ</th><th>ผู้รับชำระ</th><th>สถานะตรวจสอบ</th>${admin?'<th class="ce">แก้ไข</th><th class="ce">ลบ</th>':''}<th class="ce">ยกเลิก</th></tr></thead><tbody>${desktop}</tbody></table></div><div class="payment-cards">${mobile}</div></section>`;
}
function renderPaymentResults(region){
 const groups=new Map();
 for(const row of visiblePayments(region)){
  const {key,label}=paymentLocation(row);
  if(!groups.has(key))groups.set(key,{label,total:0,rows:[]});
  const group=groups.get(key);
  group.rows.push(row);
  group.total+=Number(row.total)||0;
 }
 const sorted=[...groups.values()].sort((a,b)=>a.label.localeCompare(b.label,'th',{numeric:true}));
 $('#paymentResults').innerHTML=sorted.map(renderPaymentGroup).join('')||
  '<div class="empty-state"><i data-lucide="inbox"></i><p>ไม่พบประวัติรับชำระตามเงื่อนไข</p></div>';
 const root=$('#paymentResults');
 bindAdminDebtButtons(root);
 root.querySelectorAll('.undoBtn').forEach(button=>button.onclick=()=>requestUndo(button.dataset.id,region));
 updateSyncNotice();
 renderIcons();
}
function renderPayments(region){
 const found=new Map();
 for(const row of visiblePayments(region,false)){
  const {key,label}=paymentLocation(row);
  if(!found.has(key))found.set('v:'+key,label);
 }
 const filter=paymentVillageFilter[region];
 if(filter&&!found.has(filter))paymentVillageFilter[region]='';
 const options=[...found].sort((a,b)=>a[1].localeCompare(b[1],'th',{numeric:true}));
 const pending=DB.debtors.filter(d=>inDebtRegion(d,region)&&FreshyPayments.review(d)==='pending').length;
 $('#pageContent').innerHTML=`<div class="payment-history ${region==='nai'?'tone-blue':'tone-orange'}">
  <div class="page-head"><h2>ประวัติรับชำระ ${esc(regionTitle(region))}</h2><p class="desc">${isAdmin()?'รายการที่ตรวจสอบและอนุมัติแล้ว':'แสดงประวัติหลังรับชำระ พร้อมสถานะการตรวจสอบ'}</p><div class="actions"><button type="button" class="btn btn-ghost btn-sm" id="openPaymentReviews">รอตรวจสอบ ${pending} รายการ</button></div></div>
  <div class="toolbar payment-toolbar"><div class="search-box"><i data-lucide="search"></i><input id="paySearch" aria-label="ค้นหาชื่อลูกหนี้หรือหมู่บ้าน" placeholder="ค้นหาชื่อลูกหนี้หรือหมู่บ้าน…" value="${esc(paySearch[region])}" autocomplete="off" enterkeyhint="search"></div>
  <select id="paymentVillageFilter" aria-label="กรองตามหมู่บ้านหรือหมู่ที่"><option value="">${region==='nai'?'ทุกหมู่':'ทุกหมู่บ้าน'}</option>${options.map(([key,label])=>`<option value="${esc(key)}"${paymentVillageFilter[region]===key?' selected':''}>${esc(label)}</option>`).join('')}</select></div>
  <div id="paymentResults"></div></div>`;
 bindSearch($('#paySearch'),value=>{paySearch[region]=value;},()=>renderPaymentResults(region));
 $('#paymentVillageFilter').onchange=event=>{paymentVillageFilter[region]=event.target.value;renderPaymentResults(region);};
 $('#openPaymentReviews').onclick=()=>navigate('approvals');
 attachCsv();
 renderPaymentResults(region);
}
function requestUndo(id,area){
 const d=DB.debtors.find(x=>x.id===id&&x.status==='paid');if(!d)return;
 const direct=isAdmin()||FreshyPayments.review(d)==='pending';
 if(direct&&!FreshyPayments.canCancel(d,me())||!direct&&d.paidBy!==me().id){toast('ยกเลิกได้เฉพาะผู้รับชำระรายการนี้หรือแอดมิน','error');return;}
 const action=direct?'cancel':'request_undo',buttonId=direct?'confirmUndo':'sendUndo';
 openModal(`<div class="modal-head"><h3> ${direct?'ยกเลิก กลับไปค้างชำระ':'ขอยกเลิกการรับชำระ'}</h3><button class="x" onclick="closeModal()">×</button></div><div class="modal-body"><p><b>${esc(d.customerName)}</b> · ${fmtN(d.total)} บาท</p><p>${direct?'กรอกเหตุผล รายการจะกลับไปหน้าลูกหนี้ค้างชำระ และเก็บประวัติการยกเลิกไว้':'รายการนี้อนุมัติแล้ว กรุณากรอกเหตุผลและรอแอดมินพิจารณาการยกเลิก'}</p><div class="field"><label for="undoReason">เหตุผลที่ยกเลิก</label><textarea id="undoReason" rows="3" maxlength="2000"></textarea></div></div><div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ปิด</button><button class="btn btn-danger" id="${buttonId}">${direct?'ยืนยันยกเลิก กลับไปค้าง':'ส่งคำขอให้แอดมิน'}</button></div>`);
 $('#'+buttonId).onclick=async()=>{const reason=$('#undoReason').value.trim();if(!reason){toast('กรุณากรอกเหตุผล','error');return;}const b=$('#'+buttonId);b.disabled=true;try{await paymentAction(action,[id],reason);closeModal();toast(direct?'ยกเลิกแล้ว รายการกลับไปค้างชำระ':'ส่งคำขอยกเลิกแล้ว รอแอดมินอนุมัติ','success');renderNav();renderPage();}catch(e){toast(e.message,'error');b.disabled=false;}};
}
function rejectPayment(id){
 const d=DB.debtors.find(x=>x.id===id);if(!d||!isAdmin())return;
 openModal(`<div class="modal-head"><h3>ไม่อนุมัติการรับชำระ</h3><button class="x" onclick="closeModal()">×</button></div><div class="modal-body"><p>${esc(d.customerName)} · ${fmtN(d.total)} บาท จะกลับไปค้างชำระ</p><div class="field"><label for="decisionReason">เหตุผลที่ไม่อนุมัติ</label><textarea id="decisionReason" rows="3" maxlength="2000"></textarea></div></div><div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ปิด</button><button class="btn btn-danger" id="confirmPaymentReject">ยืนยันไม่อนุมัติ กลับไปค้าง</button></div>`);
 $('#confirmPaymentReject').onclick=async()=>{const reason=$('#decisionReason').value.trim();if(!reason){toast('กรุณากรอกเหตุผล','error');return;}const b=$('#confirmPaymentReject');b.disabled=true;try{await paymentAction('reject',[id],reason);closeModal();toast('บันทึกการไม่อนุมัติแล้ว รายการกลับไปค้างชำระ','success');renderNav();renderPage();}catch(e){toast(e.message,'error');b.disabled=false;}};
}
function renderApprovals(){
 const pending=DB.debtors.filter(d=>FreshyPayments.review(d)==='pending').sort((a,b)=>String(b.paidAt).localeCompare(String(a.paidAt)));
 let html=`<div class="page-head"><h2>${isAdmin()?'ตรวจสอบและอนุมัติการรับชำระ':'รับชำระแล้ว รอแอดมินตรวจสอบ'}</h2><span class="desc">${pending.length} รายการ · ${fmtN(pending.reduce((n,d)=>n+Number(d.total||0),0))} บาท</span></div>`;
 const commands=paymentQueue();if(commands.length)html+='<div class="payment-command-notice" role="status"><b>รายการที่ยังยืนยันการบันทึกไม่ได้</b>'+commands.map(c=>'<p>'+esc(c.names.join(', '))+' · '+esc(c.failed||'กำลังตรวจสอบกับฐานข้อมูล')+'</p>').join('')+'<button class="btn btn-ghost" id="retryPaymentCommands">ตรวจสอบอีกครั้ง</button></div>';
 for(const d of pending){
  html+=`<article class="panel payment-review-card"><div class="panel-body"><div><h3>${esc(d.customerName)}</h3><strong>${fmtN(d.total)} บาท</strong><p>ผู้รับชำระ ${esc(d.paidByName||recorderName(d.paidBy))} · ${thDateTimeSec(d.paidAt)}</p><p>${d.area==='nai'?'บ้านนาไฮ · หมู่ที่ '+esc(d.moo||'-'):esc(d.village||'บ้านอื่น ๆ')}</p><span class="pill gold">รับชำระเรียบร้อยแล้ว รอแอดมินตรวจสอบหรืออนุมัติ</span></div><div class="payment-review-actions">${adminDebtButtons(d)}${isAdmin()?`<button class="btn btn-success reviewApprove" data-id="${esc(d.id)}">ตรวจสอบและอนุมัติ</button><button class="btn btn-danger reviewReject" data-id="${esc(d.id)}">ไม่อนุมัติ กลับไปค้าง</button>`:FreshyPayments.canCancel(d,me())?`<button class="btn btn-danger undoBtn" data-id="${esc(d.id)}">ยกเลิก กลับไปค้างชำระ</button>`:''}</div></div></article>`;
 }
 if(!pending.length)html+='<div class="empty-state"><i data-lucide="circle-check-big"></i><p>ไม่มีรายการรับชำระรอตรวจสอบ</p></div>';
 const requests=DB.approvals.filter(a=>DB.debtors.some(d=>d.id===a.debtorId)&&a.type!=='payment'&&(isAdmin()||a.employeeId===me().id)).sort((a,b)=>String(b.ts).localeCompare(String(a.ts)));
 if(requests.length)html+='<h3>คำขอยกเลิกรายการที่รับชำระแล้ว</h3>';
 for(const a of requests)html+=`<div class="panel"><div class="panel-body"><b>${esc(a.employeeName)} ขอยกเลิกรายการ ${esc(a.debtorName)} · ${fmtN(a.amount)} บาท</b><p>เหตุผล: ${esc(a.reason)} · ${thDateTime(a.ts)}</p><span class="pill ${a.status==='pending'?'gold':a.status==='approved'?'green':'gray'}">${a.status==='pending'?'รอแอดมินอนุมัติ':a.status==='approved'?'อนุมัติแล้ว':a.status==='cancelled'?'ยกเลิกแล้ว':'ไม่อนุมัติ'}</span>${isAdmin()&&a.status==='pending'?`<button class="btn btn-success appr" data-id="${esc(a.id)}" data-v="approve_undo">อนุมัติยกเลิก กลับไปค้าง</button><button class="btn btn-danger appr" data-id="${esc(a.id)}" data-v="reject_undo">ไม่อนุมัติยกเลิก</button>`:''}</div></div>`;
 $('#pageContent').innerHTML=html;
 $('#retryPaymentCommands')?.addEventListener('click',async()=>{await retryPaymentCommands();await supabaseFetch();renderApprovals();});
 $('#pageContent').querySelectorAll('.reviewApprove').forEach(b=>b.onclick=async()=>{b.disabled=true;try{await paymentAction('approve',[b.dataset.id]);toast('รายการนี้ตรวจสอบและอนุมัติแล้ว','success');renderNav();renderPage();}catch(e){toast(e.message,'error');b.disabled=false;}});
 $('#pageContent').querySelectorAll('.reviewReject').forEach(b=>b.onclick=()=>rejectPayment(b.dataset.id));
 $('#pageContent').querySelectorAll('.undoBtn').forEach(b=>b.onclick=()=>requestUndo(b.dataset.id,DB.debtors.find(d=>d.id===b.dataset.id)?.area));
 $('#pageContent').querySelectorAll('.appr').forEach(b=>b.onclick=async()=>{b.disabled=true;const a=DB.approvals.find(x=>x.id===b.dataset.id);try{await paymentAction(b.dataset.v,[a.debtorId]);toast(b.dataset.v==='approve_undo'?'อนุมัติยกเลิกแล้ว รายการกลับไปค้างชำระ':'บันทึกการไม่อนุมัติยกเลิกแล้ว','success');renderNav();renderPage();}catch(e){toast(e.message,'error');b.disabled=false;}});
 bindAdminDebtButtons();renderIcons();updateSyncNotice();
}

/* ---------- CUSTOMERS ---------- */
function customerCreditLookup(){
 const oldest=new Map();
 for(const debt of DB.debtors){
  if(debt.status!=='unpaid')continue;
  const days=dayDiff(debt.debtDate);
  oldest.set(debt.customerId,Math.max(oldest.get(debt.customerId)||0,Number.isFinite(days)?days:0));
 }
 return id=>{
  const days=oldest.get(id)||0;
  if(days<=10)return {cls:'green',txt:'เครดิตดีเยี่ยม'};
  if(days<=30)return {cls:'blue',txt:'เครดิตดี'};
  if(days<=100)return {cls:'gray',txt:'เครดิตเทา'};
  return {cls:'red',txt:'เครดิตไม่ดี'};
 };
}
function visibleCustomers(area,creditFor){
 const query=custSearch[area];
 const credit=custCredit[area];
 const matches=isAdmin()&&authIdentity&&custDuplicateOnly[area]?currentDuplicateMatches():null;
 return DB.customers.filter(c=>c.area===area&&!c.duplicateArchive&&
   (!query||c.name.includes(query)||String(c.code||'').toLowerCase().includes(query.toLowerCase()))&&
   (credit==='all'||creditFor(c.id).txt===credit)&&(!matches||matches.has(c.id)));
}
function customerPhone(customer){return String(customer?.phone||customer?.phoneNumber||customer?.telephone||customer?.tel||customer?.mobile||'').trim()||'-';}
function canEditCustomerPhone(customer){return !!customer&&!customer.duplicateArchive&&isAdmin();}
function customerRegistrationCode(customer){return customer?.code||customer?.duplicateArchive?.originalCode||'';}
let duplicateArchiveArea='all';
let customerReview={key:'',reviews:{},loaded:false};
let customerMatchCache={},remoteMatchCache={},duplicateAlertTimer;
function customerLocation(customer){
 return customer.area==='nai'?'บ้านนาไฮ · หมู่ที่ '+(customer.moo||'-'):customer.village||'บ้านอื่น ๆ';
}
function customerReviewSession(){
 const key=authIdentity?.id&&supaCfg()?.url?authIdentity.id+':'+supaCfg().url:'';
 if(customerReview.key!==key)customerReview={key,reviews:{},loaded:false};
 return customerReview;
}
const reviewUnavailable='ขณะนี้เปรียบเทียบได้เท่านั้น ฐานข้อมูลยังไม่พร้อมบันทึกผล ย้ายชื่อ หรือคืนเลขทะเบียน';
function customerReviewError(error){
 if(['PGRST202','42883'].includes(error?.code))return reviewUnavailable+' · ยังไม่พบฟังก์ชันทะเบียนชื่อซ้ำในฐาน ACC';
 if(error?.code==='42501')return 'บัญชีนี้ยังไม่มีสิทธิ์บันทึกทะเบียนชื่อซ้ำ กรุณาตรวจสอบบัญชีแอดมิน';
 return writePauseMessage()||reviewUnavailable;
}
function loadCustomerReviews(retry=false){
 if(!isAdmin()||!authIdentity||navigator.onLine===false)return Promise.resolve(false);
 const state=customerReviewSession();
 if(state.pending)return state.pending;
 // Poll the confirmed decisions so a missed broadcast cannot leave alerts stale.
 const delay=30000;
 if(!retry&&Date.now()-(state.checkedAt||0)<delay)return Promise.resolve(state.loaded);
 const reviews=state.reviews,wasLoaded=state.loaded,oldError=state.error;
 state.pending=rpc('freshy_customer_duplicates',{action:'list'}).then(result=>{
  if(state!==customerReviewSession()||state.reviews!==reviews)return false;
  if(!result?.reviews||typeof result.reviews!=='object'||Array.isArray(result.reviews))throw Error(reviewUnavailable);
  state.loaded=true;state.error='';
  if(!FreshySync.equal(reviews,result.reviews))state.reviews=result.reviews;
  queueDuplicateAlert();
  return true;
 }).catch(error=>{
  if(state!==customerReviewSession()||state.reviews!==reviews)return false;
  state.loaded=false;state.error=customerReviewError(error);
  return false;
 }).finally(()=>{
  state.pending=null;state.checkedAt=Date.now();
  if(state===customerReviewSession()&&(state.loaded!==wasLoaded||state.error!==oldError||state.reviews!==reviews)&&
    ['customersNai','customersOther','duplicateCustomers'].includes(currentPage)){
   syncViewDirty=true;refreshSyncedView();
  }
 });
 return state.pending;
}
function bindReviewRetry(){
 const retry=$('#retryCustomerReviews');
 if(retry)retry.onclick=async()=>{
  retry.disabled=true;retry.textContent='กำลังตรวจสอบ…';
  if(!(await loadCustomerReviews(true))&&retry.isConnected){retry.disabled=false;retry.textContent='ตรวจสอบอีกครั้ง';}
 };
}
function customerReviewNotice(){
 const state=customerReviewSession();
 if(state.loaded)return '';
 return '<p class="help-text" role="status">'+(state.error?esc(state.error)+
   ' <button class="btn btn-ghost btn-sm" type="button" id="retryCustomerReviews">ตรวจสอบอีกครั้ง</button>':'กำลังตรวจสอบสิทธิ์บันทึกผลเทียบชื่อ…')+'</p>';
}
function duplicateMatches(customers,cache){
 const reviews=customerReviewSession().reviews;
 const signature=JSON.stringify(customers.map(c=>[c.id,c.name,Boolean(c.duplicateArchive)]));
 if(cache.signature!==signature||cache.reviews!==reviews){
  cache.signature=signature;
  cache.reviews=reviews;
  cache.matches=FreshyFeatures.duplicateCustomerMatches(customers,reviews);
 }
 return cache.matches;
}
function currentDuplicateMatches(){return duplicateMatches(DB.customers,customerMatchCache);}
function queueDuplicateAlert(){
 clearTimeout(duplicateAlertTimer);
 duplicateAlertTimer=setTimeout(()=>{
  if(!authIdentity||!isAdmin()||!remoteBase||operatingLocked)return;
  const state=customerReviewSession();
  if(!state.loaded)return;
  const customers=remoteBase.customers||[],names=new Map(customers.map(c=>[c.id,c.name]));
  const matches=duplicateMatches(customers,remoteMatchCache),previous=state.notified||new Set(),current=new Set();
  let added=0;
  for(const [id,peers] of matches)for(const peer of peers){
   if(id>=peer)continue;
   const key=JSON.stringify([id,names.get(id),peer,names.get(peer)]);
   current.add(key);
   if(!previous.has(key))added++;
  }
  state.notified=current;
  state.pendingPairs=current.size;
  if(added){
   toast('พบชื่อซ้ำหรือคล้ายกัน '+fmtN(added)+' คู่ · เปิดกระดิ่งเพื่อตรวจสอบ','info');
   void showDuplicateDeviceNotification(added);
  }
 },150);
}
async function showDuplicateDeviceNotification(count){
 if(!authIdentity||!isAdmin()||window.Notification?.permission!=='granted')return;
 const options={body:'พบชื่อซ้ำหรือคล้ายกัน '+fmtN(count)+' คู่ กรุณาเปิด ACC เพื่อตรวจสอบ',tag:'freshy-acc-duplicates'};
 try{
  const worker=await navigator.serviceWorker?.getRegistration();
  if(!authIdentity||!isAdmin())return;
  if(worker?.active)await worker.showNotification('ทะเบียนลูกค้า ACC',options);
  else{
   const notice=new window.Notification('ทะเบียนลูกค้า ACC',options);
   notice.onclick=()=>{if(authIdentity&&isAdmin()){window.focus();showNotifications();}notice.close();};
  }
 }catch{/* The in-app bell remains available when device notifications are unavailable. */}
}
async function updateDuplicateCustomer(action,customer,other){
 if(!isAdmin()||!authIdentity)throw Error('กรุณาเข้าสู่ระบบด้วยบัญชีแอดมิน');
 const identity=authIdentity.id;
 requireWritable();
 if(!customerReviewSession().loaded)throw Error(customerReviewSession().error||reviewUnavailable);
 if(!(await flushOnline()))throw Error('กรุณาส่งข้อมูลที่รอบันทึกให้สำเร็จก่อน');
 if(authIdentity?.id!==identity)throw Error('บัญชีเปลี่ยน กรุณาเปิดรายการใหม่');
 const base=remoteBase,expected=base?.customers.find(c=>c.id===customer.id);
 const expectedOther=other?base?.customers.find(c=>c.id===other.id):null;
 if(!FreshySync.equal(expected,customer)||(other&&!FreshySync.equal(expectedOther,other)))
  throw Error('ข้อมูลทะเบียนเปลี่ยนแล้ว กรุณาเปิดรายการอีกครั้ง');
 const before=FreshySync.shared(DB);
 let result;
 try{
  result=await rpc('freshy_customer_duplicates',{action,customer_id:customer.id,other_id:other?.id||null,
   expected_customer:expected,expected_other:expectedOther,expected_revision:base.settings?._resetRevision||''});
 }catch(error){
  if(['PGRST202','42883','42501'].includes(error.code)){
   const state=customerReviewSession();state.loaded=false;state.error=customerReviewError(error);syncViewDirty=true;
   throw Error(state.error);
  }
  if(/CUSTOMER_REGISTER_CHANGED|RESET_STALE/.test(error.message)){
   await supabaseFetch();
   throw Error('ข้อมูลทะเบียนเปลี่ยนแล้ว กรุณาปิดและเปิดรายการอีกครั้ง');
  }
  throw error;
 }
 if(authIdentity?.id!==identity)return null;
 const state=customerReviewSession();state.reviews=result.reviews;state.checkedAt=Date.now();
 acceptRemote(result.payload,FreshySync.diff(before,FreshySync.shared(DB)));
 broadcastOnlineChange(true);
 return result;
}
function openDuplicateReview(id){
 if(!isAdmin()||!authIdentity)return;
 const row=DB.customers.find(c=>c.id===id&&!c.duplicateArchive);if(!row)return;
 const suggested=new Set(currentDuplicateMatches().get(id)||[]);
 const candidates=DB.customers.filter(c=>c.id!==id&&!c.duplicateArchive)
  .sort((a,b)=>Number(suggested.has(b.id))-Number(suggested.has(a.id))||a.name.localeCompare(b.name,'th'));
 const options=candidates.map(c=>'<option value="'+esc(c.id)+'">'+esc((c.code||'-')+' · '+c.name+' · '+customerLocation(c))+'</option>').join('');
 const details=c=>[c.address,customerPhone(c)==='-'?'':'โทร '+customerPhone(c)].filter(Boolean).join(' · ');
 openModal('<div class="modal-head"><h3>ตรวจสอบชื่อซ้ำ</h3><button type="button" class="x" onclick="closeModal()" aria-label="ปิด">×</button></div>'+
  '<div class="modal-body"><p><strong>'+esc(row.name)+'</strong> · '+esc(customerRegistrationCode(row)||'-')+' · '+esc(customerLocation(row))+'</p>'+
  (details(row)?'<p class="help-text">'+esc(details(row))+'</p>':'')+
  '<div class="field"><label for="duplicatePeer">เลือกรายการเปรียบเทียบและชื่อที่จะคงไว้</label><select id="duplicatePeer"><option value="">เลือกลูกค้า</option>'+options+'</select></div>'+
  '<p id="duplicatePeerDetails" class="help-text" aria-live="polite"></p>'+
  '<div id="duplicateDecision" class="help-text">ถ้าเป็นคนเดียวกัน ระบบจะย้ายชื่อที่เปิดอยู่ไปทะเบียนกู้คืนและคืนเลขทะเบียนเมื่อเลขนั้นไม่มีเจ้าของรายอื่น ประวัติและยอดหนี้ยังผูกกับลูกค้ารายเดิม</div><p id="duplicateReviewStatus" role="status"></p></div>'+
  '<div class="modal-foot"><button type="button" class="btn btn-ghost" id="saveDifferentCustomer">คนละคน</button>'+
  '<button type="button" class="btn btn-danger" id="confirmDuplicateCustomer">คนเดียวกัน · ย้ายชื่อซ้ำ</button></div>');
 const peer=$('#duplicatePeer'),status=$('#duplicateReviewStatus'),different=$('#saveDifferentCustomer'),archive=$('#confirmDuplicateCustomer');
 const setButtons=(busy=false)=>{
  different.disabled=archive.disabled=busy||!peer.value||!customerReviewSession().loaded;
  peer.disabled=busy;
 };
 const state=customerReviewSession();
 if(!state.loaded){
  status.textContent=state.error||'กำลังตรวจสอบสิทธิ์…';
  void loadCustomerReviews().then(ok=>{
   if(status.isConnected&&state===customerReviewSession()){status.textContent=ok?'':state.error||reviewUnavailable;setButtons();}
  });
 }
 if(suggested.size===1)peer.value=[...suggested][0];
 peer.onchange=()=>{
  const selected=candidates.find(c=>c.id===peer.value);
  $('#duplicatePeerDetails').textContent=selected?details(selected)||'ไม่มีที่อยู่เพิ่มเติมหรือเบอร์โทร':'';
  setButtons();
 };
 peer.onchange();
 const decide=async action=>{
  const other=candidates.find(c=>c.id===peer.value);if(!other)return;
  setButtons(true);status.textContent='กำลังบันทึก…';
  try{
   const result=await updateDuplicateCustomer(action,row,other);if(!result)return;
   if(status.isConnected)closeModal();
   renderPage();
   const archiveMessage='ย้ายชื่อซ้ำไปทะเบียนกู้คืนแล้ว'+(result.releasedCode?' · คืนเลข '+result.releasedCode:'');
   toast(action==='archive'?archiveMessage:'บันทึกว่าเป็นลูกค้าคนละคนแล้ว','success');
  }catch(error){status.textContent=syncErrorText(error.message);setButtons();}
 };
 different.onclick=()=>decide('different');
 archive.onclick=()=>decide('archive');
}
function renderArchivedCustomers(){
 if(!isAdmin())return;
 if(authIdentity)void loadCustomerReviews();
 const names=new Map(DB.customers.map(c=>[c.id,c.name]));
 const archived=DB.customers.filter(c=>c.duplicateArchive&&(duplicateArchiveArea==='all'||c.area===duplicateArchiveArea))
  .sort((a,b)=>String(b.duplicateArchive.at).localeCompare(String(a.duplicateArchive.at)));
 const balances=new Map();
 for(const debt of DB.debtors)if(debt.status==='unpaid')balances.set(debt.customerId,(balances.get(debt.customerId)||0)+Number(debt.total||0));
 const options=[['all','ทุกพื้นที่'],['nai','บ้านนาไฮ'],['other','บ้านอื่น ๆ']]
  .map(([value,label])=>'<option value="'+value+'"'+(value===duplicateArchiveArea?' selected':'')+'>'+label+'</option>').join('');
 const rows=archived.map(c=>'<tr><td>'+esc(customerRegistrationCode(c)||'-')+'</td><td><strong>'+esc(c.name)+'</strong></td><td>'+
  esc(customerLocation(c))+'</td><td>'+esc(names.get(c.duplicateArchive.keptId)||'-')+'</td><td>'+esc(thDateTime(c.duplicateArchive.at))+
  '</td><td>'+fmtN(balances.get(c.id)||0)+' บาท</td><td><button type="button" class="btn btn-ghost btn-sm showArchivedCustomer" data-cid="'+
  esc(c.id)+'">ดูประวัติ</button> <button type="button" class="btn btn-primary btn-sm restoreCustomer" data-cid="'+esc(c.id)+'">กู้คืนชื่อ</button></td></tr>').join('');
 $('#pageContent').innerHTML='<div class="page-head"><h2>ทะเบียนลูกค้าชื่อซ้ำที่ลบออก</h2><p class="desc">รายการอยู่ที่ทะเบียนนี้และยอดค้างยังอยู่ในระบบลูกหนี้</p></div>'+
  customerReviewNotice()+'<div class="toolbar"><div class="field"><label for="duplicateArchiveArea">พื้นที่</label><select id="duplicateArchiveArea">'+options+'</select></div></div>'+
  (rows?'<div class="tbl-wrap"><table class="tbl"><thead><tr><th>เลขทะเบียนเดิม</th><th>ชื่อที่ลบ</th><th>พื้นที่</th><th>ชื่อที่คงไว้</th><th>ย้ายออกเมื่อ</th><th>ยอดค้าง</th><th>จัดการ</th></tr></thead><tbody>'+rows+'</tbody></table></div>':
   '<div class="empty-state"><p>ยังไม่มีรายการในพื้นที่นี้</p></div>');
 bindReviewRetry();
 $('#duplicateArchiveArea').onchange=event=>{duplicateArchiveArea=event.target.value;renderPage();};
 $('#pageContent').querySelectorAll('.showArchivedCustomer,.restoreCustomer').forEach(button=>{
  button.onclick=()=>openArchivedCustomer(button.dataset.cid,button.classList.contains('restoreCustomer'));
 });
}
function openArchivedCustomer(id,restore){
 if(!isAdmin())return;
 const customer=DB.customers.find(c=>c.id===id&&c.duplicateArchive);if(!customer)return;
 const debts=DB.debtors.filter(row=>row.customerId===id);
 const debtIds=new Set(debts.map(row=>row.id)),legacyIds=new Set(customer.legacyCashIds||[]);
 const cash=DB.cashsales.filter(row=>row.customerId===id||(!row.customerId&&legacyIds.has(row.id)));
 const decisions=DB.approvals.filter(row=>debtIds.has(row.debtorId)||(Array.isArray(row.debtorIds)&&row.debtorIds.some(debtId=>debtIds.has(debtId))));
 const history=(title,rows)=>'<h4>'+title+'</h4>'+(rows.length?'<ul>'+rows.map(row=>'<li>'+row+'</li>').join('')+'</ul>':'<p>ไม่มีรายการ</p>');
 const historyMarkup=history('ประวัติหนี้และการรับชำระ',debts.map(row=>esc(thDate(row.debtDate))+' · '+fmtN(row.total)+' บาท · '+esc(FreshyPayments.label(row))))+
  history('ประวัติส่งน้ำและขายเงินสด',cash.map(row=>esc(thDate(row.deliveryDate))+' · '+fmtN(row.jugs)+' ถัง · '+fmtN(row.packs)+' แพ็ค · '+fmtN(Number(row.jugAmount||0)+Number(row.packAmount||0))+' บาท'))+
  history('ประวัติการตรวจสอบและอนุมัติ',decisions.map(row=>esc(thDateTime(row.decidedAt||row.approvedAt||row.reviewedAt||row.ts))+' · '+esc(({pending:'รอตรวจสอบ',approved:'อนุมัติแล้ว',rejected:'ไม่อนุมัติ',cancelled:'ยกเลิกแล้ว'})[row.status]||row.status||'-')));
 openModal('<div class="modal-head"><h3>'+(restore?'กู้คืนชื่อเข้าทะเบียน':'ประวัติทะเบียนชื่อซ้ำ')+'</h3><button type="button" class="x" onclick="closeModal()" aria-label="ปิด">×</button></div>'+
  '<div class="modal-body"><p><strong>'+esc(customer.name)+'</strong> · เลขทะเบียนเดิม '+esc(customerRegistrationCode(customer)||'-')+'</p>'+
  (restore?'<p>ระบบจะคืนเลขเดิมหากยังว่าง หากเลขเดิมถูกจองหรือใช้แล้ว ระบบจะออกรหัสใหม่ให้ ประวัติยังผูกกับลูกค้ารายเดิม</p>':historyMarkup)+
  '<p id="restoreCustomerStatus" role="status"></p></div><div class="modal-foot"><button type="button" class="btn btn-ghost" onclick="closeModal()">ปิด</button>'+
  (restore?'<button type="button" class="btn btn-primary" id="confirmRestoreCustomer">ยืนยันกู้คืนชื่อ</button>':'')+'</div>');
 if(restore&&!customerReviewSession().loaded){
  const button=$('#confirmRestoreCustomer'),status=$('#restoreCustomerStatus');
  button.disabled=true;status.textContent='กำลังตรวจสอบสิทธิ์…';
  void loadCustomerReviews().then(ok=>{
   if(!status.isConnected)return;
   status.textContent=ok?'':customerReviewSession().error||reviewUnavailable;button.disabled=!ok;
  });
 }
 if(restore)$('#confirmRestoreCustomer').onclick=async event=>{
  const button=event.currentTarget,status=$('#restoreCustomerStatus');button.disabled=true;status.textContent='กำลังกู้คืน…';
  try{
   const result=await updateDuplicateCustomer('restore',customer);if(!result)return;
   if(status.isConnected)closeModal();renderPage();toast('กู้คืนชื่อแล้ว · เลขทะเบียน '+result.code,'success');
  }catch(error){status.textContent=syncErrorText(error.message);button.disabled=!customerReviewSession().loaded;}
 };
}
function openCustomerPhone(customerId){
 const customer=DB.customers.find(c=>c.id===customerId);if(!customer||!canEditCustomerPhone(customer)){toast('ไม่มีสิทธิ์แก้ไขข้อมูลลูกค้ารายนี้','error');return;}
 const phone=customerPhone(customer);
 openModal('<div class="modal-head"><h3>เบอร์โทรลูกหนี้รายบุคคล</h3><button class="x" onclick="closeModal()">×</button></div><div class="modal-body"><div class="form-grid"><div class="field"><label>รหัสลูกค้า</label><input readonly value="'+esc(customerRegistrationCode(customer)||'-')+'"></div><div class="field"><label>ชื่อลูกค้า</label><input readonly value="'+esc(customer.name)+'"></div><div class="field full"><label for="customerPhoneInput">เบอร์โทร</label><input id="customerPhoneInput" type="tel" inputmode="tel" autocomplete="tel" maxlength="60" placeholder="เว้นว่างหากไม่มีเบอร์โทร" value="'+esc(phone==='-'?'':phone)+'"><p class="help-text">เอกสารใหม่จะแสดงเบอร์โทรนี้ข้างรหัสลูกค้าและหมู่ที่ หากไม่มีจะแสดง เบอร์โทร: -</p></div></div><p id="customerPhoneStatus" role="status"></p></div><div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button><button id="saveCustomerPhone" class="btn btn-primary">บันทึกเบอร์โทร</button></div>');
 $('#saveCustomerPhone').onclick=async()=>{const button=$('#saveCustomerPhone'),status=$('#customerPhoneStatus'),value=$('#customerPhoneInput').value.trim();if(value.length>60){status.textContent='เบอร์โทรต้องไม่เกิน 60 ตัวอักษร';return;}button.disabled=true;
 try{const current=DB.customers.find(c=>c.id===customerId);if(!current||!canEditCustomerPhone(current))throw Error('ไม่พบข้อมูลลูกค้าหรือไม่มีสิทธิ์');const patch={phone:value};for(const key of ['phoneNumber','telephone','tel','mobile'])if(Object.hasOwn(current,key))patch[key]=value;dbUpdate('customers',customerId,patch);if(authIdentity&&!(await flushOnline()))throw Error('เบอร์โทรยังรอส่ง กรุณาตรวจการซิงก์แล้วลองอีกครั้ง');audit('แก้ไขเบอร์โทรลูกค้า',(current.code||'')+' · '+current.name);closeModal();renderPage();toast('บันทึกเบอร์โทรแล้ว','success');}catch(e){status.textContent=e.message;button.disabled=false;}};
 $('#customerPhoneInput').focus();
}

function renderCustomers(area){
  const creditFor=customerCreditLookup();
  const reviewEnabled=isAdmin()&&!!authIdentity;
  if(reviewEnabled)loadCustomerReviews();
  const matches=reviewEnabled?currentDuplicateMatches():new Map();
  const allowDecision=reviewEnabled&&customerReviewSession().loaded;
  const rows=visibleCustomers(area,creditFor);
  const candidates=DB.customers.filter(c=>c.area===area&&matches.has(c.id)).length;
  const q=custSearch[area];
  let html='<div class="tbl-wrap"><table class="tbl"><thead><tr><th>ลำดับ</th><th>รหัสลูกค้า</th><th>ชื่อลูกค้า</th>'+(area==='nai'?'<th>หมู่ที่</th>':'<th>หมู่บ้านที่อยู่</th>')+'<th>เบอร์โทร</th><th>ที่อยู่</th><th>วันที่นำลงระบบ</th><th>ผู้นำลงระบบ</th><th>ผู้จัดการข้อมูล</th><th>ผู้รับผิดชอบ</th><th>สถานะเครดิต</th>'+(reviewEnabled?'<th>ตรวจสอบชื่อซ้ำ</th>':'')+'</tr></thead><tbody>';
  rows.forEach((c,i)=>{
    const cs=creditFor(c.id);
    const byName=recorderName;
    const possible=matches.get(c.id)?.length||0;
    const review=reviewEnabled?'<td><button type="button" class="btn '+(possible?'btn-gold':'btn-ghost')+' btn-sm duplicateReview" data-cid="'+esc(c.id)+'">'+
      (possible?'ชื่อคล้าย '+possible+' รายการ':allowDecision?'ตรวจ / ลบชื่อซ้ำ':'เปรียบเทียบชื่อ')+'</button></td>':'';
    html+=`<tr><td>${i+1}</td><td>${esc(c.code)}</td><td><b>${esc(c.name)}</b></td><td>${esc(area==='nai'?('หมู่ที่ '+c.moo):c.village)}</td><td><span>${esc(customerPhone(c))}</span>${canEditCustomerPhone(c)?'<button class="btn btn-ghost btn-sm customerPhoneEdit" data-cid="'+esc(c.id)+'">กรอก / แก้ไขเบอร์โทร</button>':''}</td><td>${esc(c.address||'-')}</td><td>${thDate(c.createdAt)}</td><td>${esc(byName(c.createdBy))}</td><td>${esc(byName(c.managedBy))}</td><td>${esc(byName(c.responsibleBy))}</td><td><span class="pill customer-credit ${cs.cls}">${cs.txt}</span></td>${review}</tr>`;
  });
  html+='</tbody></table></div>';
  if(!rows.length)html='<div class="empty-state"><i data-lucide="users"></i><p>ไม่พบข้อมูลลูกค้าตามเงื่อนไข</p></div>';
  const chips=[['all','ทั้งหมด'],['เครดิตดีเยี่ยม','เครดิตดีเยี่ยม'],['เครดิตดี','เครดิตดี'],['เครดิตเทา','เครดิตเทา'],['เครดิตไม่ดี','เครดิตไม่ดี']].map(([v,l])=>'<button class="chip'+(custCredit[area]===v?' active':'')+'" data-cr="'+v+'">'+l+'</button>').join('');
  const printBtn=canPrint()?'<button class="btn btn-ghost btn-sm" id="custPrintBtn"><i data-lucide="printer"></i> ปริ้น / PDF</button>':'';
  const emailBtn=canEmail()?'<button class="btn btn-ghost btn-sm" id="custEmailBtn"><i data-lucide="mail"></i> ส่งรายงานทางอีเมล</button>':'';
  $('#pageContent').innerHTML=`
  <div class="page-head"><h2>จัดการข้อมูลลูกค้า ${area==='nai'?'บ้านนาไฮ':'บ้านอื่น ๆ'}</h2><span class="desc">สถานะเครดิตคำนวณอัตโนมัติจากวันที่ค้างชำระเก่าสุด ค้นหาด้วยชื่อ/รหัส หรือกดกรองตามเครดิต</span>
  <div class="actions"><button class="btn btn-gold btn-sm" id="addCustBtn"><i data-lucide="user-plus"></i> เพิ่มลูกค้า</button>${printBtn}${emailBtn}${reviewEnabled?'<button type="button" class="btn btn-ghost btn-sm" id="openArchivedCustomers">ชื่อซ้ำที่ลบ / กู้คืน</button>':''}</div></div>
  ${reviewEnabled?customerReviewNotice():''}
  ${candidates||reviewEnabled&&custDuplicateOnly[area]?'<p class="help-text" role="status">พบลูกค้า '+candidates+' รายที่มีชื่อซ้ำหรือคล้ายกัน <button type="button" id="toggleDuplicateCustomers" class="btn btn-ghost btn-sm">'+(custDuplicateOnly[area]?'แสดงลูกค้าทั้งหมด':'ดูเฉพาะชื่อที่รอตรวจ')+'</button></p>':''}
  <div class="toolbar">
    <div class="search-box"><i data-lucide="search"></i><input id="custSearch" placeholder="ค้นหาชื่อลูกค้าหรือรหัสลูกค้า..." value="${esc(q)}"></div>
    <div class="filter-chips">${chips}</div>
  </div>
  <div class="panel"><div class="panel-body">${html}</div></div>`;
  if(reviewEnabled)bindReviewRetry();
  $('#toggleDuplicateCustomers')?.addEventListener('click',()=>{custDuplicateOnly[area]=!custDuplicateOnly[area];renderCustomers(area);});
  bindSearch($('#custSearch'),value=>{custSearch[area]=value;},()=>renderCustomers(area));
  $('#pageContent').querySelectorAll('[data-cr]').forEach(b=>b.addEventListener('click',()=>{custCredit[area]=b.dataset.cr;renderCustomers(area);}));
  $('#pageContent').querySelectorAll('.customerPhoneEdit').forEach(button=>button.onclick=()=>openCustomerPhone(button.dataset.cid));
  $('#addCustBtn').addEventListener('click',()=>openAddCustomer(area));
  $('#openArchivedCustomers')?.addEventListener('click',()=>{duplicateArchiveArea=area;navigate('duplicateCustomers');});
  $('#pageContent').querySelectorAll('.duplicateReview').forEach(button=>button.onclick=()=>openDuplicateReview(button.dataset.cid));
  attachCsv();
  if(printBtn)$('#custPrintBtn').addEventListener('click',()=>printCustomers(area));
  if(emailBtn)$('#custEmailBtn').addEventListener('click',()=>openEmailReport('customers-'+area));
  renderIcons();
}
function printCustomers(area){
  if(!canPrint())return;
  const creditFor=customerCreditLookup(),rows=visibleCustomers(area,creditFor);
  if(!rows.length){toast('ไม่พบข้อมูลลูกค้าสำหรับพิมพ์','info');return;}
  const docNo=nextDocNo(DB.settings.docPrefix.customer);
  let body=docHeader('รายงานข้อมูลลูกค้า '+(area==='nai'?'บ้านนาไฮ':'บ้านอื่น ๆ'),docNo);
  body+='<table class="doc-table"><thead><tr><th>ลำดับ</th><th>รหัส</th><th>ชื่อลูกค้า</th><th>'+(area==='nai'?'หมู่ที่':'หมู่บ้าน')+'</th><th>ที่อยู่</th><th>วันที่ลงระบบ</th><th>ผู้รับผิดชอบ</th><th>สถานะเครดิต</th></tr></thead><tbody>';
  rows.forEach((c,i)=>{const cs=creditFor(c.id);const by=(DB.employees.find(e=>e.id===c.responsibleBy)||{}).name||'-';
    body+=`<tr><td>${i+1}</td><td>${esc(c.code)}</td><td class="l">${esc(c.name)}</td><td>${esc(area==='nai'?('หมู่ที่ '+c.moo):c.village)}</td><td class="l">${esc(c.address||'-')}</td><td>${thDate(c.createdAt)}</td><td>${esc(by)}</td><td>${esc(cs.txt)}</td></tr>`;});
  body+='</tbody></table>'+docFooter(docNo);
  preparePrint(body,docNo);
}
function buildCustomerReportHtml(area){
  const creditFor=customerCreditLookup();
  const rows=DB.customers.filter(c=>c.area===area&&!c.duplicateArchive);
  const docNo=nextDocNo(DB.settings.docPrefix.customer);
  let body=docHeader('รายงานข้อมูลลูกค้า '+(area==='nai'?'บ้านนาไฮ':'บ้านอื่น ๆ'),docNo);
  body+='<table class="doc-table"><thead><tr><th>ลำดับ</th><th>รหัส</th><th>ชื่อลูกค้า</th><th>'+(area==='nai'?'หมู่ที่':'หมู่บ้าน')+'</th><th>สถานะเครดิต</th></tr></thead><tbody>';
  rows.forEach((c,i)=>{const cs=creditFor(c.id);body+=`<tr><td>${i+1}</td><td>${esc(c.code)}</td><td class="l">${esc(c.name)}</td><td>${esc(area==='nai'?('หมู่ที่ '+c.moo):c.village)}</td><td>${esc(cs.txt)}</td></tr>`;});
  body+='</tbody></table>'+docFooter(docNo);
  return {html:body,docNo};
}
function openAddCustomer(area){
  const villageOpts=knownVillages().filter(name=>!FreshyDistricts.isNai(name)).map(name=>'<option value="'+esc(name)+'"></option>').join('');
  openModal(`<div class="modal-head"><h3><i data-lucide="user-plus"></i> เพิ่มข้อมูลลูกค้า</h3><button class="x" onclick="closeModal()"><i data-lucide="x"></i></button></div>
  <div class="modal-body"><div class="form-grid">
    <div class="field"><label>รหัสลูกค้า</label><input id="c_code" placeholder="ระบบออกรหัสอัตโนมัติเมื่อบันทึก"></div>
    <div class="field"><label for="c_name">ชื่อลูกค้า</label><input id="c_name" aria-describedby="c_similar"><small id="c_similar" class="help-text" role="status"></small></div>
    ${area==='nai'?'<div class="field"><label>หมู่ที่</label><select id="c_moo" style="width:100%;padding:10px;border:1.5px solid var(--border);border-radius:10px"><option value="7">หมู่ที่ 7</option><option value="16">หมู่ที่ 16</option></select></div>':'<div class="field"><label for="c_village">หมู่บ้าน</label><input id="c_village" list="customerVillageSuggestions" autocomplete="off"><datalist id="customerVillageSuggestions">'+villageOpts+'</datalist></div>'+districtField('c_district')+districtHint('c_districtHint')}
    <div class="field"><label for="c_phone">เบอร์โทร</label><input id="c_phone" type="tel" inputmode="tel" autocomplete="tel" maxlength="60" placeholder="ไม่มีเบอร์โทร เว้นว่างได้"></div><div class="field full"><label>ที่อยู่</label><input id="c_addr"></div>
  </div></div>
  <div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button><button class="btn btn-primary" id="saveCust"><i data-lucide="save"></i> บันทึก</button></div>`);
  if (area==='other') bindDistrictField('c_district',$('#c_village'),$('#c_districtHint'));
  $('#c_name').oninput=event=>{
    const similar=FreshyFeatures.similarNamedCustomers(event.target.value,DB.customers).slice(0,4);
    $('#c_similar').textContent=similar.length?'ชื่อคล้ายที่มีในทะเบียน · '+similar.map(c=>[c.name,c.code,customerLocation(c)].join(' · ')).join(' / '):'';
  };
  $('#saveCust').addEventListener('click',async()=>{
    const name=$('#c_name').value.trim(); if(!name){toast('กรุณากรอกชื่อลูกค้า','error');return;}
    const villageName = area==='other' ? $('#c_village').value.trim() : '';
    const district = area==='other' ? districtValue('c_district') : KASET;
    if (area==='other' && (!villageName || FreshyDistricts.isNai(villageName) || (!district && (!authIdentity || isAdmin())))) {
      toast('กรุณาระบุหมู่บ้านและอำเภอ หรือใช้หน้าบ้านนาไฮสำหรับลูกค้าบ้านนาไฮ','error'); return;
    }
    const saveButton=$('#saveCust');saveButton.disabled=true;let code,village;
    try{code=$('#c_code').value.trim()||await reserveCustomerCode();if(area==='other')village=await ensureVillage(villageName,district);}catch(error){saveButton.disabled=false;toast(syncErrorText(error.message),'error');return;}
    dbAdd('customers',{code,name,area,
      moo:area==='nai'?$('#c_moo').value:'',village:village?.name||'',...(village?{villageId:village.id,villageCode:village.code}:{}),address:$('#c_addr').value.trim(),phone:$('#c_phone').value.trim(),
      createdAt:todayStr(),createdBy:me().id,managedBy:me().id,responsibleBy:me().id});
    audit('เพิ่มลูกค้า',name);closeModal();toast(area==='other' && !districtOf(village?.name) ? 'เพิ่มลูกค้าแล้ว · รอระบุอำเภอ' : 'เพิ่มลูกค้าแล้ว','success');renderPage();
  });
}

/* ---------- CASHSALES (ลูกค้าจ่ายสด) ---------- */
let cashDateFilter=todayStr();
function renderCashsales(){
  let rows=scopeRows(DB.cashsales).slice().sort((a,b)=>a.deliveryDate<b.deliveryDate?1:-1);
  if(cashDateFilter)rows=rows.filter(r=>r.deliveryDate===cashDateFilter);
  const now=Date.now();
  let html='<div class="tbl-wrap"><table class="tbl" style="font-size:12px"><thead><tr><th>ลำดับ</th><th>รหัสลูกค้า</th><th>ชื่อลูกค้า</th><th>หมู่บ้าน</th><th>หมู่ที่</th><th>วันที่จัดส่ง</th><th>ผู้ลงระบบ</th><th>ข้อมูลจาก DB</th><th>ผู้รับผิดชอบ</th><th class="num">ถัง</th><th class="num">แพ็ค</th><th class="num">เงินถัง</th><th class="num">เงินแพ็ค</th><th class="ce">แก้ไข</th></tr></thead><tbody>';
  rows.forEach((r,i)=>{
    const age=now-new Date(r.createdAt).getTime();
    const editable=isAdmin()||(canManageRecord(r)&&age<120000);
    const lockText=isAdmin()?'แอดมินแก้ได้ตลอด':(editable?'เหลือ '+Math.ceil((120000-age)/1000)+' วิ':'ล็อกแล้ว');
    html+=`<tr><td>${i+1}</td><td>${esc(r.customerCode)}</td><td><b>${esc(r.customerName)}</b></td><td>${esc(r.village||'-')}</td><td>${esc(r.moo||'-')}</td><td>${thDate(r.deliveryDate)}</td><td>${esc(r.createdByName)}</td><td>${esc(r.dbSource)}</td><td>${esc((DB.employees.find(e=>e.id===r.responsibleBy)||{}).name||'-')}</td><td class="num">${r.jugs}</td><td class="num">${r.packs}</td><td class="num">${fmtN(r.jugAmount)}</td><td class="num">${fmtN(r.packAmount)}</td>
    <td class="ce">${editable?`<button class="btn btn-ghost btn-sm editCash" data-id="${esc(r.id)}"><i data-lucide="pencil"></i> แก้ไข</button>`:'<span class="countdown-lock"><i data-lucide="lock"></i> '+lockText+'</span>'}</td></tr>`;
  });
  html+='</tbody></table></div>';
  if(!rows.length)html='<div class="empty-state"><i data-lucide="receipt-text"></i><p>ไม่มีรายการลูกค้าจ่ายสดในวันที่เลือก</p></div>';
  const emailBtn=canEmail()?'<button class="btn btn-ghost btn-sm" id="cashEmailBtn"><i data-lucide="mail"></i> ส่งรายงานทางอีเมล</button>':'';
  const printBtn=canPrint()?'<button class="btn btn-ghost btn-sm" id="cashPrintBtn"><i data-lucide="printer"></i> ปริ้นรายงานวันที่เลือก</button>':'';
  $('#pageContent').innerHTML=`
  <div class="page-head"><h2>รายงานการขายน้ำ — ลูกค้าจ่ายสด</h2><span class="desc">พนักงานแก้ไขได้ภายใน 2 นาทีหลังเพิ่มข้อมูล หลังจากนั้นล็อกอัตโนมัติ แอดมินแก้ไขได้ตลอด</span>
  <div class="actions"><button class="btn btn-gold btn-sm" id="addCashBtn"><i data-lucide="plus"></i> เพิ่มรายการจ่ายสด</button>${printBtn}${emailBtn}</div></div>
  <div class="toolbar"><label style="font-size:13px;font-weight:600;color:var(--navy)">เลือกวันที่: <input type="date" id="cashDate" value="${cashDateFilter}" style="padding:8px 10px;border:1.5px solid var(--border);border-radius:8px;margin-left:6px"></label></div>
  <div class="panel"><div class="panel-body">${html}</div></div>`;
  $('#cashDate').addEventListener('change',e=>{cashDateFilter=e.target.value;renderCashsales();});
  $('#addCashBtn').addEventListener('click',openAddCash);
  $('#pageContent').querySelectorAll('.editCash').forEach(b=>b.addEventListener('click',()=>openEditCash(b.dataset.id)));
  if(printBtn)$('#cashPrintBtn').addEventListener('click',()=>printCashReport(cashDateFilter));
  if(emailBtn)$('#cashEmailBtn').addEventListener('click',()=>openEmailReport('cash'));
  attachCsv();updateSyncNotice();
  renderIcons();
}
function openAddCash(){
  const custOpts=DB.customers.filter(c=>!c.duplicateArchive).map(c=>'<option value="'+esc(c.id)+'">'+esc(c.name)+' ('+esc(c.code)+')</option>').join('');
  openModal(`<div class="modal-head"><h3><i data-lucide="plus-circle"></i> เพิ่มรายการลูกค้าจ่ายสด</h3><button class="x" onclick="closeModal()"><i data-lucide="x"></i></button></div>
  <div class="modal-body"><div class="form-grid">
    <div class="field full"><label>ลูกค้า</label><select id="cs_cust" style="width:100%;padding:10px;border:1.5px solid var(--border);border-radius:10px"><option value="">— เลือกลูกค้า —</option>${custOpts}</select></div>
    <div class="field"><label>วันที่จัดส่งน้ำ</label><input type="date" id="cs_date" value="${todayStr()}"></div>
    <div class="field"><label>จำนวนถัง</label><input type="number" id="cs_jugs" value="0" min="0"></div>
    <div class="field"><label>จำนวนน้ำแพ็ค</label><input type="number" id="cs_packs" value="0" min="0"></div>
    <div class="field"><label>เงินน้ำถัง</label><input type="number" id="cs_ja" value="0" min="0"></div>
    <div class="field"><label>เงินน้ำแพ็ค</label><input type="number" id="cs_pa" value="0" min="0"></div>
  </div></div>
  <div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button><button class="btn btn-primary" id="saveCash"><i data-lucide="save"></i> บันทึก</button></div>`);
  $('#saveCash').addEventListener('click',()=>{
    const cid=$('#cs_cust').value;if(!cid){toast('กรุณาเลือกลูกค้า','error');return;}
    const c=DB.customers.find(x=>x.id===cid&&!x.duplicateArchive);
    if(!c){toast('ลูกค้ารายนี้ไม่ได้อยู่ในทะเบียนที่ใช้งาน','error');return;}
    dbAdd('cashsales',{customerId:c.id,customerCode:c.code,customerName:c.name,village:c.village||'บ้านนาไฮ',moo:c.moo||'',deliveryDate:$('#cs_date').value,createdBy:me().id,createdByName:me().name,dbSource:DB.settings.db.mode==='supabase'?'Supabase':'สาธิต',responsibleBy:me().id,jugs:+$('#cs_jugs').value||0,packs:+$('#cs_packs').value||0,jugAmount:+$('#cs_ja').value||0,packAmount:+$('#cs_pa').value||0,createdAt:new Date().toISOString(),editHistory:[]});
    audit('เพิ่มลูกค้าจ่ายสด',c.name);sendAlert('cash','[แจ้งเตือน] บันทึกรายการเงินสด','<p>'+esc(c.name)+' · '+esc($('#cs_date').value)+'</p>');closeModal();toast('บันทึกรายการจ่ายสดแล้ว','success');renderPage();
  });
}
function openEditCash(id){
  const r=DB.cashsales.find(x=>x.id===id);
  openModal(`<div class="modal-head"><h3><i data-lucide="pencil"></i> แก้ไขรายการจ่ายสด</h3><button class="x" onclick="closeModal()"><i data-lucide="x"></i></button></div>
  <div class="modal-body"><div class="form-grid">
    <div class="field"><label>จำนวนถัง</label><input type="number" id="e_jugs" value="${r.jugs}"></div>
    <div class="field"><label>จำนวนแพ็ค</label><input type="number" id="e_packs" value="${r.packs}"></div>
    <div class="field"><label>เงินน้ำถัง</label><input type="number" id="e_ja" value="${r.jugAmount}"></div>
    <div class="field"><label>เงินน้ำแพ็ค</label><input type="number" id="e_pa" value="${r.packAmount}"></div>
  </div></div>
  <div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button><button class="btn btn-primary" id="saveEdit"><i data-lucide="save"></i> บันทึกการแก้ไข</button></div>`);
  $('#saveEdit').addEventListener('click',()=>{
    const before=JSON.stringify({jugs:r.jugs,packs:r.packs,jugAmount:r.jugAmount,packAmount:r.packAmount});
    const patch={jugs:+$('#e_jugs').value||0,packs:+$('#e_packs').value||0,jugAmount:+$('#e_ja').value||0,packAmount:+$('#e_pa').value||0};
    r.editHistory.push({ts:new Date().toISOString(),by:me().name,before,after:JSON.stringify(patch)});
    dbUpdate('cashsales',id,patch);
    audit('แก้ไขลูกค้าจ่ายสด',r.customerName+' (ประวัติแก้ไขบันทึก '+r.editHistory.length+' ครั้ง)');
    closeModal();toast('บันทึกการแก้ไขแล้ว','success');renderPage();
  });
}

/* ---------- EMPLOYEES (admin) ---------- */
function renderEmployees(){
  let html='';
  DB.employees.forEach(e=>{
    const perms=Object.keys((e.permissions&&e.permissions.pages)||{}).filter(k=>e.permissions.pages[k]).length;
    html+=`<div class="panel"><div class="panel-body" style="display:flex;gap:14px;align-items:center;flex-wrap:wrap">
      <div class="avatar" style="width:40px;height:40px;border-radius:50%;background:linear-gradient(135deg,var(--gold),var(--gold2));color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700">${esc(e.name.charAt(0))}</div>
      <div style="flex:1;min-width:200px"><div style="font-weight:700;color:var(--navy)">${esc(e.name)} <span class="pill ${e.role==='admin'?'gold':'blue'}">${e.role==='admin'?'แอดมิน':'พนักงาน'}</span> ${e.status==='pending'?'<span class="pill gray">ยังไม่ได้เปิดบัญชี</span>':['inactive','disabled'].includes(e.status)?'<span class="pill red">ปิดใช้งาน</span>':''}</div>
      <div style="font-size:12px;color:var(--muted);margin-top:2px">รหัส: ${esc(e.code)} · ${esc(e.contactEmail||(!String(e.email||'').includes('@employees.freshywater.in.th')?e.email:'')||'ไม่มีอีเมลติดต่อ')} · เห็นหน้า ${perms} หน้า · ปริ้น:${e.permissions.canPrint?'ได้':'ไม่ได้'} · ส่งอีเมล:${e.permissions.canEmail?'ได้':'ไม่ได้'}</div></div>
      <button class="btn btn-ghost btn-sm printEmp" data-id="${esc(e.id)}"><i data-lucide="printer"></i> ปริ้นประวัติ</button> <button class="btn btn-ghost btn-sm editEmp" data-id="${esc(e.id)}"><i data-lucide="pencil"></i> ${e.status==='pending'?'เปิดใช้งาน':'แก้ไข'}</button></div></div>`;
  });
  $('#pageContent').innerHTML='<div class="page-head"><h2>จัดการข้อมูลพนักงานและสิทธิ์</h2><span class="desc">ชื่อพนักงานที่แสดงในรายงานจะใช้ชื่อจริงที่ตั้งค่าไว้ ไม่ใช่ชื่อสิทธิ์ admin</span><div class="actions"><button class="btn btn-gold btn-sm" id="addEmpBtn"><i data-lucide="user-plus"></i> เพิ่มพนักงาน</button></div></div>'+html;
  $('#addEmpBtn').addEventListener('click',()=>openEditEmp(null));
  $('#pageContent').querySelectorAll('.editEmp').forEach(b=>b.addEventListener('click',()=>openEditEmp(b.dataset.id)));
  $('#pageContent').querySelectorAll('.printEmp').forEach(b=>b.addEventListener('click',()=>printEmployeeReport(b.dataset.id)));
  renderIcons();
}
function openEditEmp(id){
  if(!isAdmin())return;const draftEmployeeId=id||uid();
  const e=id?DB.employees.find(x=>x.id===id):{name:'',code:'',email:'',role:'staff',permissions:{pages:{dashboard:true,debtorsNai:true,debtorsOther:true,paymentsNai:true,paymentsOther:true,customersNai:true,customersOther:true,cashsales:true},canPrint:false,canEmail:false}};
  const pagePerms=PAGES.filter(p=>!p.admin).map(p=>{
    const on=e.permissions.pages&&e.permissions.pages[p.id];
    return `<label class="perm-item"><input type="checkbox" data-page="${p.id}" ${on?'checked':''}> ${esc(p.label)}</label>`;
  }).join('');
  openModal(`<div class="modal-head"><h3><i data-lucide="user-cog"></i> ${id?'แก้ไข':'เพิ่ม'}พนักงาน</h3><button class="x" onclick="closeModal()"><i data-lucide="x"></i></button></div>
  <div class="modal-body"><div class="form-grid">
    <div class="field"><label>ชื่อพนักงาน (จริง)</label><input id="e_name" value="${esc(e.name)}"></div>
    <div class="field"><label>รหัสพนักงาน (รหัสล็อกอิน)</label><input id="e_code" value="${esc(e.code)}"></div>
    <div class="field"><label>อีเมลติดต่อ (เว้นว่างได้)</label><input id="e_email" value="${esc(e.contactEmail||(String(e.email||'').includes('@employees.freshywater.in.th')?'':e.email)||'')}"></div>
    <div class="field"><label>บทบาท</label><select id="e_role" style="width:100%;padding:10px;border:1.5px solid var(--border);border-radius:10px"><option value="staff" ${e.role==='staff'?'selected':''}>พนักงาน</option><option value="admin" ${e.role==='admin'?'selected':''}>แอดมิน</option></select></div>
    ${!id||e.status==='pending'||!e.email?'<div class="field full"><label>รหัสผ่านเข้าใช้งาน (อย่างน้อย 6 ตัวอักษร)</label><input id="e_password" type="password" autocomplete="new-password"><p class="help-text">บันทึกครั้งเดียว แล้วให้พนักงานเข้าสู่ระบบด้วยรหัสพนักงานและรหัสผ่านนี้ได้เลย ไม่ต้องยืนยันอีเมล</p></div>':'<div class="field full"><p class="help-text">พนักงานใช้รหัสผ่านเดิมเข้าสู่ระบบได้</p></div>'}
    <div class="field full"><label>สถานะบัญชี</label><select id="e_status"><option value="active" ${!['inactive','disabled'].includes(e.status)?'selected':''}>เปิดใช้งาน</option><option value="inactive" ${['inactive','disabled'].includes(e.status)?'selected':''}>ปิดใช้งาน</option></select></div>
    <div class="field full"><label>สิทธิ์การเข้าถึงแต่ละหน้า</label><div class="perm-grid">${pagePerms}</div></div>
    <label class="perm-item"><input type="checkbox" id="e_print" ${e.permissions.canPrint?'checked':''}> อนุญาตให้ปริ้นรายงาน</label>
    <label class="perm-item"><input type="checkbox" id="e_canEmail" ${e.permissions.canEmail?'checked':''}> อนุญาตให้ส่งรายงานทางอีเมล</label>
  </div></div>
  <div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button><button class="btn btn-primary" id="saveEmp"><i data-lucide="save"></i> บันทึก</button></div>`);
  $('#saveEmp').addEventListener('click',async()=>{
    if(!isAdmin())return;
    const name=$('#e_name').value.trim(),code=$('#e_code').value.trim();
    if(!name||!code){toast('กรุณากรอกชื่อและรหัสพนักงาน','error');return;}
    const email=$('#e_email').value.trim().toLowerCase();if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){toast('รูปแบบอีเมลไม่ถูกต้อง','error');return;}
    if(DB.employees.some(x=>x.id!==draftEmployeeId&&(x.code===code||(email&&String(x.email||'').toLowerCase()===email)))){toast('รหัสหรืออีเมลพนักงานซ้ำ','error');return;}
    const pages={};$('#modalBox').querySelectorAll('[data-page]').forEach(c=>pages[c.dataset.page]=c.checked);
    const patch={name,code,email,status:$('#e_status').value,role:$('#e_role').value,permissions:{pages,canPrint:$('#e_print').checked,canEmail:$('#e_canEmail').checked}};
    const password=$('#e_password')?.value||'';
    if($('#e_password')&&password.length<6){toast('กรุณาตั้งรหัสผ่านอย่างน้อย 6 ตัวอักษร','error');return;}
    const button=$('#saveEmp');button.disabled=true;button.textContent='กำลังบันทึกและเปิดบัญชี…';const employeeId=draftEmployeeId;
    try{
      if(authIdentity){
        syncBlocked=false;if(!(await flushOnline()))throw Error(flushOnline.lastError||'ยังมีข้อมูลรอส่ง กรุณาลองอีกครั้ง');
        const before=FreshySync.shared(DB),expectedEmployee=remoteBase.employees.find(x=>x.id===employeeId)||null;
        const result=await apiRequest('/api/employees',{method:'POST',body:JSON.stringify({employee:{...patch,id:employeeId,contactEmail:email},password:(!expectedEmployee||expectedEmployee.status==='pending'||!expectedEmployee.email)?password:undefined,expectedEmployee,expectedRevision:remoteBase.settings?._resetRevision||''})});
        installRemote(result.payload,FreshySync.diff(before,FreshySync.shared(DB)));broadcastOnlineChange();
      }else{
        const demoPatch={...patch,password:undefined};
        if(id){dbUpdate('employees',id,demoPatch);audit('แก้ไขพนักงาน',name);}else{const queued=DB.employees.find(x=>x.id===employeeId);if(queued)dbUpdate('employees',employeeId,demoPatch);else dbAdd('employees',{id:employeeId,...demoPatch});audit('เพิ่มพนักงาน',name);}
      }
      if($('#e_password'))$('#e_password').value='';closeModal();toast(authIdentity?(patch.status==='inactive'?'บันทึกแล้ว · ปิดบัญชีพนักงาน':'บันทึกแล้ว · พนักงานใช้รหัส '+code+' เข้าสู่ระบบได้ทันที'):'บันทึกข้อมูลพนักงานสาธิตแล้ว','success');renderPage();
    }catch(error){button.disabled=false;button.textContent='ลองบันทึกอีกครั้ง';toast(error.message,'error');}

  });
}

/* ---------- AUDIT ---------- */
function printEmployeeReport(empId){
  const e=DB.employees.find(x=>x.id===empId);if(!e)return;
  const acts=[];
  DB.debtors.filter(d=>d.createdBy===empId).forEach(d=>acts.push({ts:d.createdAt,type:'เพิ่มลูกหนี้',detail:d.customerName+' ค้าง '+fmtN(d.total)+' บาท ('+(d.area==='nai'?'บ้านนาไฮ':'บ้านอื่น')+')'}));
  DB.debtors.filter(d=>d.paidBy===empId).forEach(d=>acts.push({ts:d.paidAt,type:'รับชำระเงิน',detail:d.customerName+' จ่าย '+fmtN(d.total)+' บาท'}));
  DB.cashsales.filter(r=>r.createdBy===empId).forEach(r=>acts.push({ts:r.createdAt,type:'ขายเงินสด',detail:r.customerName+' จำนวนเงิน '+fmtN(r.jugAmount+r.packAmount)+' บาท'}));
  DB.audit.filter(a=>a.userId===empId).forEach(a=>acts.push({ts:a.ts,type:a.action,detail:a.detail||''}));
  acts.sort((a,b)=>String(a.ts)<String(b.ts)?1:-1);
  const docNo=nextDocNo('EMP');
  let body=docHeader('รายงานประวัติการทำงานของพนักงาน '+e.name,docNo);
  body+='<p style="font-size:12px;margin-bottom:8px">รหัสพนักงาน: <b>'+esc(e.code)+'</b> · ตำแหน่ง: <b>'+(e.role==='admin'?'แอดมิน':'พนักงาน')+'</b> · จำนวนกิจกรรมทั้งหมด '+acts.length+' รายการ</p>';
  body+='<table class="doc-table"><thead><tr><th>ลำดับ</th><th>วัน-เวลา (ยันวินาที)</th><th>ประเภทกิจกรรม</th><th>รายละเอียด</th></tr></thead><tbody>';
  acts.slice(0,500).forEach((a,i)=>{body+=`<tr><td>${i+1}</td><td>${thDateTimeSec(a.ts)}</td><td class="l">${esc(a.type)}</td><td class="l">${esc(a.detail)}</td></tr>`;});
  body+='</tbody></table>'+docFooter(docNo);
  preparePrint(body,docNo);
}
function renderLegacyQrReport(cid){
  const c=remoteBase.customers.find(x=>x.id===cid);
  if(!c){document.body.innerHTML='<main class="document-screen"><h1>ไม่พบข้อมูลลูกหนี้</h1><a href="/">กลับหน้าระบบ</a></main>';return;}
  const debts=remoteBase.debtors.filter(row=>row.customerId===cid&&row.status==='unpaid').sort((a,b)=>String(a.debtDate).localeCompare(String(b.debtDate)));
  const recorderId=debts[0]?.createdBy,biz=remoteBase.settings.business;
  const emp=remoteBase.employees.find(row=>row.id===recorderId)||remoteRecorders.find(row=>row.id===recorderId)||{name:'-'};
  const docNo=new URLSearchParams(location.search).get('doc')||'QR-'+String(customerRegistrationCode(c)||cid).toUpperCase();
  let html=docHeader('ทะเบียนติดตามลูกหนี้ค้างชำระ',docNo,{business:biz,author:emp});
  html+='<section class="doc-customer-block"><table class="doc-table"><caption>ลูกหนี้: '+esc(c.name)+' · รหัส '+esc(customerRegistrationCode(c)||'-')+' · '+esc(c.village||'บ้านนาไฮ')+(c.moo?' · หมู่ที่ '+esc(c.moo):'')+' · เบอร์โทร: '+esc(customerPhone(c))+'</caption><thead><tr><th>ลำดับ</th><th>วันที่ค้าง</th><th>ถัง</th><th>แพ็ค</th><th>เงินน้ำถัง</th><th>เงินน้ำแพ็ค</th><th>ยอดรวม (บาท)</th></tr></thead><tbody>';
  html+=debts.map((d,i)=>'<tr><td>'+(i+1)+'</td><td>'+esc(thDate(d.debtDate))+'</td><td>'+Number(d.jugs||0)+'</td><td>'+Number(d.packs||0)+'</td><td class="r">'+fmtN(d.jugAmount)+'</td><td class="r">'+fmtN(d.packAmount)+'</td><td class="r">'+fmtN(d.total)+'</td></tr>').join('')||'<tr><td colspan="7">ไม่มีรายการค้างชำระ</td></tr>';
  html+='</tbody></table></section><div class="doc-summary">ยอดค้างชำระรวม '+fmtN(debts.reduce((sum,d)=>sum+Number(d.total||0),0))+' บาท · '+debts.length+' รายการ</div>'+docFooter(docNo,emp);
  document.body.innerHTML='<div class="document-toolbar"><p>เอกสารเลขที่ '+esc(docNo)+'</p><button id="printLegacyDocument" type="button">พิมพ์ / บันทึก PDF</button></div><main id="printArea" class="document-screen"><div class="doc-page">'+html+'</div></main>';
  document.title=docNo+' ทะเบียนติดตามลูกหนี้';$('#printLegacyDocument').onclick=async()=>{if(document.fonts)await document.fonts.ready;window.print();};
}
let auditEmployee='all',auditPage=1;
function renderAudit(){
  const people=new Map(DB.employees.map(e=>[e.id,e.name]));DB.audit.forEach(a=>{if(a.userId&&!people.has(a.userId))people.set(a.userId,a.userName||'ผู้ใช้เดิม');});
  const rows=DB.audit.filter(a=>auditEmployee==='all'||a.userId===auditEmployee).sort((a,b)=>String(b.ts).localeCompare(String(a.ts))),pages=Math.max(1,Math.ceil(rows.length/50));auditPage=Math.min(auditPage,pages);const shown=rows.slice((auditPage-1)*50,auditPage*50);
  $('#pageContent').innerHTML=`<div class="page-head"><h2>ประวัติการแก้ไข</h2><span class="desc">ประวัติการทำงานของทุกคนในโรงงาน</span></div><div class="audit-filters"><div class="field"><label for="auditEmployeeFilter">เลือกพนักงาน</label><select id="auditEmployeeFilter"><option value="all">ทุกคนในโรงงาน</option>${[...people].sort((a,b)=>a[1].localeCompare(b[1],'th')).map(([id,name])=>'<option value="'+esc(id)+'" '+(auditEmployee===id?'selected':'')+'>'+esc(name)+'</option>').join('')}</select></div><p class="help-text" role="status">พบ ${rows.length.toLocaleString('th-TH')} รายการ · แสดงครั้งละ 50 รายการ</p></div><div class="panel"><div class="tbl-scroll"><table class="tbl audit-table"><thead><tr><th>วันและเวลา</th><th>ผู้ดำเนินการ</th><th>กิจกรรม</th><th>รายละเอียด</th></tr></thead><tbody>${shown.map(a=>'<tr><td class="audit-time">'+esc(thDateTime(a.ts))+'</td><td>'+esc(a.userName||people.get(a.userId)||'ระบบ')+'</td><td>'+esc(a.action)+'</td><td>'+esc(a.detail||'-')+'</td></tr>').join('')||'<tr><td colspan="4">ไม่พบประวัติของพนักงานที่เลือก</td></tr>'}</tbody></table></div></div><div class="pager"><button id="auditPrev" class="btn btn-ghost" ${auditPage===1?'disabled':''}>ก่อนหน้า</button><span>หน้า ${auditPage} / ${pages}</span><button id="auditNext" class="btn btn-ghost" ${auditPage===pages?'disabled':''}>ถัดไป</button></div>`;
  $('#auditEmployeeFilter').onchange=e=>{auditEmployee=e.target.value;auditPage=1;renderAudit();};$('#auditPrev').onclick=()=>{auditPage--;renderAudit();};$('#auditNext').onclick=()=>{auditPage++;renderAudit();};
}

/* ---------- SETTINGS (tabs) ---------- */
let settingTab='profile';
const MAIL_OPTIONS = {
 gmail:{name:'Gmail', label:'รหัสผ่านสำหรับแอป Gmail', tip:'เปิดการยืนยัน 2 ขั้นตอน แล้วใช้รหัสผ่านสำหรับแอป 16 ตัวจากบัญชีผู้ส่ง'},
 resend:{name:'Resend API', label:'API Key ของ Resend', tip:'ใช้คีย์ที่ขึ้นต้นด้วย re_ และอีเมลจากโดเมนที่ยืนยันใน Resend แล้ว'},
 zoho:{name:'Zoho Mail', host:'smtp.zoho.com', label:'รหัสผ่านสำหรับแอป Zoho', tip:'สำหรับบัญชีที่ใช้ smtp.zoho.com ระบบใช้ที่อยู่อีเมลเต็มเป็นชื่อบัญชี'},
 zohopro:{name:'Zoho Mail สำหรับองค์กร', host:'smtppro.zoho.com', label:'รหัสผ่านสำหรับแอป Zoho', tip:'สำหรับบัญชีองค์กรที่ใช้ smtppro.zoho.com ตรวจชื่อเซิร์ฟเวอร์ใน Zoho ก่อนเชื่อมต่อ'},
 smtp:{name:'SMTP อื่น ๆ', label:'รหัสผ่านหรือคีย์ SMTP', tip:'ใช้คีย์เฉพาะเมื่อผู้ให้บริการระบุว่าใช้แทนรหัส SMTP ได้ เซิร์ฟเวอร์ต้องตรงกับที่ผู้ดูแลกำหนดไว้'}
};
const MAIL_ALERTS = [
 ['login','พนักงานเข้าสู่ระบบ'],['logout','พนักงานออกจากระบบ'],['addDebtor','เพิ่มรายการลูกหนี้'],
 ['undoRequest','ขอกลับไปค้างชำระ'],['newcustomer','เพิ่มลูกค้าใหม่'],['profile','แก้ไขโปรไฟล์'],
 ['payment','รับชำระเงิน'],['cash','บันทึกเงินสด']
];
function mailChoice(em){
 if(em.provider!=='smtp')return em.provider||'gmail';
 if(em.smtpUser&&em.smtpUser!==em.fromEmail)return 'smtp';
 return Object.keys(MAIL_OPTIONS).find(k=>MAIL_OPTIONS[k].host&&MAIL_OPTIONS[k].host===em.smtpHost)||'smtp';
}
function mailPanel(em){
 const mode=mailChoice(em);
 const sender=em.provider==='gmail'?(em.smtpUser||em.fromEmail):em.fromEmail;
 return `<div class="panel acc-mail">
  <div class="panel-head"><h3><i data-lucide="mail"></i> อีเมลแจ้งเตือนลูกหนี้</h3>
    <label class="mail-toggle"><input type="checkbox" id="em_en" ${em.enabled?'checked':''}> เปิดส่งอีเมล</label>
  </div>
  <div class="panel-body">
   <div class="form-grid" id="mailAccount">
    <div class="field"><label for="em_prov">ผู้ให้บริการ</label><select id="em_prov">${Object.entries(MAIL_OPTIONS).map(([k,v])=>'<option value="'+k+'" '+(mode===k?'selected':'')+'>'+v.name+'</option>').join('')}</select></div>
    <div class="field"><label for="em_from">อีเมลผู้ส่ง</label><input type="email" id="em_from" value="${esc(sender)}" autocomplete="off" placeholder="name@example.com" maxlength="254"></div>
    <div class="field" data-custom><label for="em_host">เซิร์ฟเวอร์ SMTP</label><input id="em_host" value="${esc(mode==='smtp'?em.smtpHost:'')}" placeholder="smtp.example.com" autocomplete="off" autocapitalize="none" spellcheck="false"></div>
    <div class="field" data-custom><label for="em_user">ชื่อบัญชี SMTP</label><input id="em_user" value="${esc(mode==='smtp'?em.smtpUser:'')}" placeholder="เว้นว่างเพื่อใช้อีเมลผู้ส่ง" autocomplete="off"></div>
    <div class="field" data-port><label for="em_port">พอร์ต SMTP</label><select id="em_port"><option value="465">465 · TLS</option><option value="587" ${String(em.smtpPort)==='587'?'selected':''}>587 · STARTTLS</option></select></div>
    <div class="field full"><label for="em_key" id="mailKeyLabel">รหัสส่งอีเมล</label>
     <input type="password" id="em_key" maxlength="1024" autocomplete="new-password" autocapitalize="none" spellcheck="false" aria-describedby="mailKeyTip">
     <small class="help-text" id="mailKeyTip"></small>
    </div>
   </div>
   <div class="mail-check">
    <button type="button" class="btn btn-ghost" id="verifyEmail"><i data-lucide="shield-check"></i> ตรวจการเชื่อมต่อ</button>
    <p id="mailCheckStatus" role="status" aria-live="polite">ตรวจบัญชีผู้ส่งโดยไม่ส่งอีเมล</p>
   </div>
   <div class="mail-block">
    <h4>ผู้รับและเวลาส่งรายงาน</h4>
    <div class="form-grid">
     <div class="field full"><label for="em_to">อีเมลแอดมินผู้รับแจ้งเตือน</label><input id="em_to" inputmode="email" value="${esc(em.adminEmail)}" placeholder="ระบุได้สูงสุด 10 ที่อยู่ คั่นด้วยจุลภาค"></div>
     <label class="mail-toggle"><input type="checkbox" id="em_reports" ${em.reportsEnabled?'checked':''}> ส่งรายงานลูกหนี้ตามเวลา</label>
     <div class="field"><label for="em_times">เวลาไทย สูงสุด 4 รอบต่อวัน</label><input id="em_times" value="${esc((em.reportTimes||['08:00','18:00']).join(', '))}" placeholder="08:00, 18:00"></div>
    </div>
   </div>
   <div class="mail-block"><h4>กิจกรรมที่แจ้งเตือน</h4>
    <div class="mail-alerts">${MAIL_ALERTS.map(([k,label])=>'<label class="mail-toggle"><input type="checkbox" data-alert="'+k+'" '+(em.alerts[k]?'checked':'')+'> '+label+'</label>').join('')}</div>
   </div>
   <div class="mail-actions"><button type="button" class="btn btn-primary" id="saveEmail"><i data-lucide="save"></i> บันทึกการตั้งค่า</button>
    <small class="help-text">ระบบจะตรวจบัญชีก่อนบันทึกและเก็บรหัสใหม่แบบเข้ารหัส</small></div>
   <p id="mailSaveStatus" role="status" aria-live="polite"></p>
  </div>
 </div>`;
}
function bindMailPanel(original){
 const panel=$('.acc-mail'),provider=$('#em_prov'),key=$('#em_key');
 const check=$('#verifyEmail'),save=$('#saveEmail'),status=$('#mailCheckStatus'),notice=$('#mailSaveStatus');
 let base=FreshySync.clone(original),proof=null,busy=false;
 const show=(el,text,state='')=>{el.dataset.state=state;el.textContent=text;};
 function resetProof(){
  proof=null;
  show(status,'ตรวจบัญชีผู้ส่งโดยไม่ส่งอีเมล');
  show(notice,'');
  key.placeholder=provider.value===mailChoice(base)&&(base.smtpPass||base.apiKey)?'เว้นว่างเพื่อใช้รหัสเดิม':'กรอกรหัสจากผู้ให้บริการ';
 }
 function changeProvider(){
  key.value='';
  const choice=MAIL_OPTIONS[provider.value];
  $('#mailKeyLabel').textContent=choice.label;
  $('#mailKeyTip').textContent=choice.tip;
  panel.querySelectorAll('[data-custom]').forEach(el=>el.hidden=provider.value!=='smtp');
  panel.querySelector('[data-port]').hidden=!choice.host&&provider.value!=='smtp';
  resetProof();
 }
 changeProvider();
 if(window.FRESHY_PREVIEW)return;
 provider.addEventListener('change',changeProvider);
 panel.querySelectorAll('#mailAccount input,#em_port').forEach(el=>{
  el.addEventListener('input',resetProof);
  el.addEventListener('change',resetProof);
 });
 function readProfile(){
  const choice=MAIL_OPTIONS[provider.value],custom=provider.value==='smtp';
  return FreshyFeatures.mailProfile({
   provider:choice.host?'smtp':provider.value,fromEmail:$('#em_from').value,
   smtpHost:choice.host||$('#em_host').value,smtpPort:$('#em_port').value,smtpUser:custom?$('#em_user').value:''
  });
 }
 function sameAccount(profile){
  try{
   const current=FreshyFeatures.mailProfile({...base,fromEmail:base.provider==='gmail'?(base.smtpUser||base.fromEmail):base.fromEmail});
   return FreshySync.equal(profile,current);
  }catch{return false;}
 }
 async function verify(profile){
  if(!key.value&&proof&&FreshySync.equal(proof.profile,profile))return proof;
  if(!key.value&&!sameAccount(profile))throw Error('กรอกรหัสใหม่สำหรับบัญชีผู้ส่งนี้');
  const password=key.value?FreshyFeatures.mailPassword(profile.provider,key.value):undefined;
  show(status,'กำลังตรวจการเชื่อมต่อ…');
  const result=await apiRequest('/api/email',{method:'POST',cache:'no-store',redirect:'error',
   body:JSON.stringify({type:'verifySettings',profile,password})});
  if(!result.verified||(password&&!result.sealed?.startsWith('fwmail:v1:')))throw Error('ยังตรวจสอบบัญชีผู้ส่งไม่ได้');
  proof={profile,sealed:result.sealed};
  key.value='';
  if(proof.sealed)key.placeholder='ตรวจสอบรหัสใหม่แล้ว รอกดบันทึก';
  show(status,'ยืนยันบัญชีผ่าน SMTP แล้ว ยังไม่ได้ส่งอีเมล','success');
  return proof;
 }
 async function perform(saving){
  if(busy||!isAdmin()||window.FRESHY_PREVIEW)return;
  if(!authIdentity){show(status,'กรุณาเข้าสู่ระบบออนไลน์ด้วยบัญชีแอดมิน','error');return;}
  const controls=[...panel.querySelectorAll('input,select,button')].filter(el=>!el.disabled);
  busy=true;controls.forEach(el=>el.disabled=true);
  let target=status;
  try{
   show(notice,'');
   if(!saving){await verify(readProfile());return;}
   target=notice;
   const enabled=$('#em_en').checked,recipientText=$('#em_to').value.trim();
   const adminEmail=(enabled||recipientText)?FreshyFeatures.mailRecipients(recipientText).join(', '):'';
   const reportsEnabled=$('#em_reports').checked;
   const reportTimes=FreshyFeatures.scheduleTimes($('#em_times').value.trim()||(!reportsEnabled?base.reportTimes:''));
   const alerts={...base.alerts};
   panel.querySelectorAll('[data-alert]').forEach(el=>alerts[el.dataset.alert]=el.checked);
   const next={...base,enabled,adminEmail,reportsEnabled,reportTimes,alerts};
   if(!enabled&&!key.value&&!proof?.sealed&&
      (provider.value!==mailChoice(base)||$('#em_from').value.trim()!==(base.provider==='gmail'?(base.smtpUser||base.fromEmail||''):(base.fromEmail||'')))){
    throw Error('หากต้องการเปลี่ยนบัญชีผู้ส่ง กรุณากรอกรหัสใหม่ก่อนบันทึก');
   }
   if(enabled||key.value||proof?.sealed){
    target=status;
    const profile=readProfile();
    if(key.value||proof?.sealed||!sameAccount(profile)||(!base.apiKey&&!base.smtpPass)){
     const result=await verify(profile);
     if(result.sealed){
      Object.assign(next,profile,{smtpPass:'',apiKey:''});
      next[profile.provider==='resend'?'apiKey':'smtpPass']=result.sealed;
     }
    }
   }
   target=notice;
   if(!panel.isConnected)return;
   show(notice,'กำลังบันทึก…');
   if(!await flushOnline())throw Error('ยังมีข้อมูลรอซิงก์ กรุณาลองใหม่เมื่อเชื่อมต่อแล้ว');
   if(!panel.isConnected||!isAdmin())return;
   if(!FreshySync.equal(base,DB.settings.email))throw Error('มีการเปลี่ยนการตั้งค่าอีเมลจากเครื่องอื่น กรุณาเปิดหน้านี้อีกครั้ง');
   const expected=FreshySync.clone(remoteSettings),before=FreshySync.shared(DB);
   const saved=await rpc('freshy_apply',{changes:[{collection:'settings',id:'settings',expected,value:{...expected,email:next}}]});
   acceptRemote(saved,FreshySync.diff(before,FreshySync.shared(DB)));
   broadcastOnlineChange();
   base=FreshySync.clone(DB.settings.email);
   proof=null;key.value='';
   key.placeholder=base.smtpPass||base.apiKey?'เว้นว่างเพื่อใช้รหัสเดิม':'กรอกรหัสจากผู้ให้บริการ';
   show(notice,enabled?'บันทึกและเปิดการส่งอีเมลแล้ว':'บันทึกแล้ว ขณะนี้ปิดการส่งอีเมล','success');
  }catch(e){
   const message=/CONFLICT/.test(e.message)?'การตั้งค่าเปลี่ยนไปแล้ว กรุณาเปิดหน้านี้อีกครั้ง':e.message;
   show(target,message,'error');
   if(target===status&&saving)show(notice,'ยังไม่ได้บันทึก กรุณาตรวจข้อมูลบัญชีผู้ส่ง','error');
  }finally{
   busy=false;
   controls.forEach(el=>el.disabled=false);
   markWriteControls();
  }
 }
 check.onclick=()=>perform(false);
 save.onclick=()=>perform(true);
}

function renderSettings(){
  const s=DB.settings; const u=me();
  if(!isAdmin()&&settingTab!=='profile')settingTab='profile';
  const tabs=isAdmin()?[['profile','ข้อมูลผู้ใช้'],['display','การแสดงผล'],['business','สถานประกอบการ'],['header','โลโก้/หัวกระดาษ'],['db','ฐานข้อมูล'],['products','สินค้า'],['invoice','ใบแจ้งหนี้'],['villages','หมู่บ้าน'],['email','อีเมลแจ้งเตือน'],['accessHours','เวลาเข้าใช้งาน'],['system','ระบบ/ข้อมูล']]:[['profile','ข้อมูลผู้ใช้']];
  const tabsHtml=tabs.map(t=>'<button class="tab'+(settingTab===t[0]?' active':'')+'" data-t="'+t[0]+'">'+t[1]+'</button>').join('');
  let body='';
  if(settingTab==='profile')body=`<div class="panel"><div class="panel-head"><h3><i data-lucide="user"></i> ข้อมูลผู้ใช้และโปรไฟล์</h3></div><div class="panel-body"><div class="form-grid">
    <div class="field"><label>ชื่อผู้ใช้ (ชื่อจริง แสดงในรายงาน)</label><input id="s_name" value="${esc(u.name)}"></div>
    <div class="field"><label>รหัสพนักงาน</label><input id="s_code" value="${esc(u.code)}"></div>
    <div class="field"><label>อีเมล</label><input id="s_email" ${!isAdmin()&&authIdentity?'readonly':''} value="${esc(u.email||'')}"></div>
    <div class="field full"><label>เลือกรูปโปรไฟล์จากเครื่อง (JPG / PNG / WebP ไม่เกิน 5 MB)</label><input id="profileFile" type="file" accept="image/jpeg,image/png,image/webp"><img id="profilePreview" class="profile-preview" alt="ตัวอย่างรูป" ${u.avatarUrl?'src="'+esc(u.avatarUrl)+'"':'hidden'}></div><div class="field full"><label>URL รูปโปรไฟล์ (ไม่จำเป็น)</label><input id="s_avatar" value="${esc(u.avatarUrl||'')}"></div>
  </div><button class="btn btn-primary" id="saveProfile"><i data-lucide="save"></i> บันทึกโปรไฟล์</button></div></div>`;
  else if(settingTab==='display')body=`<div class="panel"><div class="panel-head"><h3>การแสดงผลหน้าภาพรวม</h3></div><div class="panel-body"><label class="perm-item"><input id="quickMenuToggle" type="checkbox" ${quickMenuEnabled()?'checked':''}> แสดงเมนูทำงานด่วน</label><p class="help-text">เปิด–ปิดเมนูด่วนสำหรับทุกเครื่องที่ใช้ระบบ บันทึกเฉพาะการตั้งค่าการแสดงผล ไม่แก้ข้อมูลลูกหนี้</p><p id="quickMenuStatus" role="status"></p></div></div>`;
  else if(settingTab==='business')body=`<div class="panel"><div class="panel-head"><h3><i data-lucide="building-2"></i> ข้อมูลสถานประกอบการ</h3></div><div class="panel-body"><div class="form-grid">
    <div class="field full"><label>ชื่อสถานประกอบการ</label><input id="b_name" value="${esc(s.business.name)}"></div>
    <div class="field full"><label>สถานที่ตั้ง</label><input id="b_addr" value="${esc(s.business.address)}"></div>
    <div class="field"><label>เลข อย.</label><input id="b_tax" value="${esc(s.business.taxId)}"></div>
    <div class="field"><label>เลขพาณิชย์</label><input id="b_com" value="${esc(s.business.commercialId)}"></div>
    <div class="field"><label>หมายเลขโทรศัพท์</label><input id="b_phone" value="${esc(s.business.phone)}"></div>
    <div class="field"><label>อีเมลโรงน้ำ</label><input id="b_email" value="${esc(s.business.email)}"></div>
    <div class="field full"><label>ชื่อเมนูระบบ</label><input id="b_menu" value="${esc(s.business.menuName)}"></div>
  </div><div style="display:flex;gap:8px;margin-top:6px"><button class="btn btn-primary" id="saveBiz"><i data-lucide="save"></i> บันทึก</button><button class="btn btn-ghost" id="resetBiz"><i data-lucide="rotate-ccw"></i> รีเซ็ต</button></div></div></div>`;
  else if(settingTab==='header')body=`<div class="panel"><div class="panel-head"><h3><i data-lucide="file-text"></i> โลโก้และหัวกระดาษสำหรับพิมพ์เอกสาร</h3></div><div class="panel-body">
    <label class="perm-item"><input type="checkbox" id="h_logo" ${s.header.showLogo?'checked':''}> แสดงโลโก้ตอนพิมพ์</label>
    <label class="perm-item" style="margin-top:8px"><input type="checkbox" id="h_name" ${s.header.showName?'checked':''}> แสดงชื่อร้านตอนพิมพ์</label>
    <div class="field" style="margin-top:12px"><label>โลโก้ (วาง URL หรือ data URL)</label><input id="h_logoUrl" value="${esc(s.header.logoDataUrl||'')}"></div>
    <button class="btn btn-primary" id="saveHeader" style="margin-top:8px"><i data-lucide="save"></i> บันทึก</button></div></div>`;
  else if(settingTab==='db')body=`<div class="panel"><div class="panel-head"><h3><i data-lucide="database"></i> การเชื่อมต่อฐานข้อมูล Supabase</h3></div><div class="panel-body">
    <div class="field"><label>โหมดฐานข้อมูล</label><select id="d_mode" style="width:100%;padding:10px;border:1.5px solid var(--border);border-radius:10px"><option value="demo" ${s.db.mode==='demo'?'selected':''}>โหมดสาธิต (บันทึกในเบราว์เซอร์)</option><option value="supabase" ${s.db.mode==='supabase'?'selected':''}>Supabase (ฐานข้อมูลออนไลน์ แนะนำ)</option></select></div>
    <div class="field full"><label>Supabase Project URL</label><input id="d_url" value="${esc(s.db.supabaseUrl||'')}" placeholder="https://xxxxxx.supabase.co"></div>
    <div class="field full"><label>Supabase Publishable / Anon Key (ห้ามใช้ Service Role Key)</label><textarea id="d_sk" rows="2" style="width:100%;padding:10px;border:1.5px solid var(--border);border-radius:10px" placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...">${esc(s.db.supabaseKey||'')}</textarea></div>
    <p style="font-size:12px;color:var(--muted);margin-bottom:10px">โหมดออนไลน์ต้องรัน SQL ฉบับใหม่และมีบัญชีใน Supabase Authentication ก่อน ล็อกอินด้วยอีเมลและรหัสผ่าน ระบบจะไม่ส่งข้อมูลตัวอย่างขึ้นฐานข้อมูลโดยอัตโนมัติ</p>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <button class="btn btn-primary" id="saveDb"><i data-lucide="save"></i> บันทึกการเชื่อมต่อ</button>
      <button class="btn btn-navy" id="testDbBtn"><i data-lucide="wifi"></i> ทดสอบการเชื่อมต่อ</button>
      <span id="testDbStatus" style="font-size:12.5px"></span>
    </div>
    <div style="margin-top:14px;border-top:1px dashed var(--border);padding-top:12px">
      <p style="font-size:12.5px;color:var(--muted);margin-bottom:8px"><b>สร้างตารางฐานข้อมูลครั้งแรก:</b> เปิด Supabase → เมนู SQL Editor → กด New query → คัดโค้ดด้านล่างไปวาง → กด Run (ระบบจะสร้างตารางเก็บข้อมูลให้เอง) จากนั้นนำ Project URL + Anon Key มาวางด้านบน</p>
      <textarea readonly rows="10" style="width:100%;padding:10px;border:1.5px solid var(--border);border-radius:10px;font-size:11px;font-family:monospace;white-space:pre;overflow:auto">${esc(SUPA_SQL)}</textarea>
      <button class="btn btn-ghost btn-sm" id="copyGsBtn" style="margin-top:8px"><i data-lucide="copy"></i> คัดลอก SQL</button>
    </div></div></div>`;
  else if(settingTab==='invoice')body=invoiceSettingsHtml();
  else if(settingTab==='products'){
    const phtml=DB.products.map((p,i)=>`<div class="panel" style="margin-bottom:10px"><div class="panel-body" style="display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:10px;align-items:center">
      <input value="${esc(p.code)}" class="p_code" data-i="${i}" style="padding:8px;border:1.5px solid var(--border);border-radius:8px" placeholder="รหัส">
      <input value="${esc(p.name)}" class="p_name" data-i="${i}" style="padding:8px;border:1.5px solid var(--border);border-radius:8px" placeholder="ชื่อสินค้า">
      <input type="number" value="${p.price}" class="p_price" data-i="${i}" style="padding:8px;border:1.5px solid var(--border);border-radius:8px" placeholder="ราคา/หน่วย">
      <label class="perm-item"><input type="checkbox" class="p_ret" data-i="${i}" ${p.returnable?'checked':''}> นำกลับ</label></div></div>`).join('');
    body=`<div class="panel"><div class="panel-head"><h3><i data-lucide="package"></i> การจัดการสินค้า</h3><button class="btn btn-ghost btn-sm" id="addProd"><i data-lucide="plus"></i> เพิ่มสินค้า</button></div><div class="panel-body" id="prodList">${phtml}</div>
    <div class="panel-body" style="border-top:1px solid var(--border)"><button class="btn btn-primary" id="saveProd"><i data-lucide="save"></i> บันทึกรายการสินค้า</button></div></div>`;
  }
  else if(settingTab==='villages'){
    const villageRows = DB.villages.filter(village => !FreshyDistricts.isNai(village.name));
    const vhtml = villageRows.map((village,index) => `<div class="village-setting-row" data-village-id="${esc(village.id)}">
      <strong>${esc(village.name)}</strong>
      <div class="field"><label for="v_code_${index}">รหัสหมู่บ้าน</label><input id="v_code_${index}" class="v_code" value="${esc(FreshyFeatures.villageCode(DB.villages,village.name))}" maxlength="30"></div>
      ${districtField('v_district_'+index,districtOf(village.name))}
      <button type="button" class="btn btn-ghost btn-sm delV" data-id="${esc(village.id)}">ลบ</button>
    </div>`).join('');
    const unknownNames = knownVillages().filter(name => !districtOf(name) && !FreshyDistricts.findVillage(DB.villages,name));
    body = `<div class="panel village-settings"><div class="panel-head"><h3><i data-lucide="map-pinned"></i> หมู่บ้านและอำเภอ</h3></div>
      <div class="panel-body"><p class="help-text">บ้านนาไฮ หมู่ที่ 7 และ 16 อยู่ในเกษตรสมบูรณ์</p>
      <div id="villageSettingsRows">${vhtml || '<p>ยังไม่มีหมู่บ้านในทะเบียน</p>'}</div>
      ${vhtml?'<button class="btn btn-primary" id="saveVillageCodes">บันทึกหมู่บ้านและอำเภอ</button>':''}
      <div class="form-grid village-add">
        <div class="field"><label for="v_name">ชื่อหมู่บ้านใหม่</label><input id="v_name" list="unassignedVillageNames" placeholder="พิมพ์หรือเลือกชื่อหมู่บ้าน" maxlength="90">
        <datalist id="unassignedVillageNames">${unknownNames.map(name=>'<option value="'+esc(name)+'"></option>').join('')}</datalist></div>
        <div class="field"><label for="v_code_new">รหัสหมู่บ้าน (กรอกเพิ่มได้)</label><input id="v_code_new" maxlength="30"></div>
        ${districtField('v_newDistrict')}${districtHint('v_newDistrictHint')}
      </div>
      <button class="btn btn-gold" id="addVillage"><i data-lucide="plus"></i> เพิ่มหมู่บ้าน</button></div></div>`;
  }
  else if(settingTab==='email')body=mailPanel(s.email);
  else if(settingTab==='accessHours'){const h=FreshyFeatures.accessHours(s.accessHours);body=`<div class="panel"><div class="panel-head"><h3><i data-lucide="clock-3"></i> เวลาเข้าใช้งานของพนักงาน</h3></div><div class="panel-body"><p class="help-text">แอดมินกำหนดช่วงเวลาสำหรับพนักงานทุกคนได้ ใช้เวลาไทย (Asia/Bangkok) แอดมินเข้าใช้งานได้ตลอดเวลา</p><label class="perm-item"><input id="accessHoursEnabled" type="checkbox" ${h.enabled?'checked':''}> จำกัดเวลาเข้าใช้งานของพนักงาน</label><div class="form-grid access-hours-fields"><div class="field"><label for="accessHoursStart">เวลาเริ่มเข้าใช้งาน</label><input id="accessHoursStart" type="time" value="${h.start}" required></div><div class="field"><label for="accessHoursEnd">เวลาสิ้นสุดการใช้งาน</label><input id="accessHoursEnd" type="time" value="${h.end}" required></div></div><p class="help-text">มีผลทุกวัน เวลาเริ่มรวมในช่วงใช้งาน เวลาสิ้นสุดจะล็อกทันที หากเวลาสิ้นสุดน้อยกว่าเวลาเริ่ม หมายถึงสิ้นสุดในวันถัดไป เมื่อปิดข้อจำกัด พนักงานเข้าได้ตลอดเวลา</p><p class="help-text">รายการที่บันทึกแล้วและรายการรอส่งยังเก็บอยู่ เมื่อเข้าใช้งานได้อีกครั้งระบบจะตรวจสอบและส่งต่อ</p><button class="btn btn-primary" id="saveAccessHours"><i data-lucide="save"></i> บันทึกเวลาเข้าใช้งาน</button><p id="accessHoursSaveStatus" class="help-text" role="status"></p></div></div>`;}
  else if(settingTab==='system')body=`<div class="panel"><div class="panel-head"><h3><i data-lucide="settings-2"></i> ระบบและข้อมูล</h3></div><div class="panel-body">
    <p style="font-size:13px;color:var(--muted);margin-bottom:10px">เลือกหมวดข้อมูลที่ต้องการสำรอง หรือเลือกทั้งหมด (แอดมินเท่านั้น)</p>
    <div class="perm-grid" style="margin-bottom:12px">
      <label class="perm-item"><input type="checkbox" class="bk" data-col="all" checked> ทั้งหมด</label>
      <label class="perm-item"><input type="checkbox" class="bk" data-col="debtors"> ลูกหนี้ค้างชำระ</label>
      <label class="perm-item"><input type="checkbox" class="bk" data-col="customers"> ข้อมูลลูกค้า</label>
      <label class="perm-item"><input type="checkbox" class="bk" data-col="cashsales"> ลูกค้าจ่ายสด</label>
      <label class="perm-item"><input type="checkbox" class="bk" data-col="employees"> พนักงาน</label>
      <label class="perm-item"><input type="checkbox" class="bk" data-col="products"> สินค้า</label>
      <label class="perm-item"><input type="checkbox" class="bk" data-col="villages"> หมู่บ้าน</label>
      <label class="perm-item"><input type="checkbox" class="bk" data-col="audit"> ประวัติการแก้ไข</label>
      <label class="perm-item"><input type="checkbox" class="bk" data-col="approvals"> คำขออนุมัติ</label>
      <label class="perm-item"><input type="checkbox" class="bk" data-col="settings"> การตั้งค่า</label>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn btn-navy" id="backupBtn"><i data-lucide="download"></i> สำรองข้อมูลที่เลือก (JSON)</button>
      <button class="btn btn-ghost" id="restoreBtn"><i data-lucide="upload"></i> กู้คืนจากไฟล์สำรอง</button>
      <input type="file" id="restoreFile" accept="application/json" style="display:none">
      <button class="btn btn-danger" id="resetBtn"><i data-lucide="trash-2"></i> ล้างข้อมูลระบบ</button><button class="btn btn-ghost" id="clearDemoBtn">ล้างเฉพาะข้อมูลจำลอง</button>
    </div>
    <div style="margin-top:18px"><h4>นำเข้าและส่งออก CSV</h4><p class="help-text">ลูกค้าและลูกหนี้ค้างชำระ · นำเข้าได้สูงสุด 2,000 แถว โดยตรวจสอบก่อนบันทึกทั้งหมด</p><div class="toolbar"><select id="csvKind"><option value="all">ลูกค้าและลูกหนี้ค้างชำระ</option><option value="customers">ลูกค้า</option><option value="debtors">ลูกหนี้ค้างชำระ</option></select><button id="settingsExportCsv" class="btn btn-navy">ดาวน์โหลด CSV</button><button id="settingsImportCsv" class="btn btn-primary">นำเข้า CSV</button><button id="csvTemplate" class="btn btn-ghost">ดาวน์โหลดแบบฟอร์ม CSV</button><input id="settingsCsvFile" type="file" accept=".csv,text/csv" hidden></div><p class="help-text">ใช้หัวคอลัมน์จากแบบฟอร์ม: type = customers หรือ debtors, area = nai หรือ other, วันที่ YYYY-MM-DD หรือ DD/MM/พ.ศ. · ระบุ customerId เพื่อเชื่อมลูกหนี้กับลูกค้า · ไฟล์ส่งออกนำกลับเข้าได้</p></div><div style="margin-top:18px"><h4 style="font-size:13px;color:var(--navy);margin-bottom:8px">อีเมลแจ้งเตือนที่ส่งล่าสุด (${DB.sentEmails.filter(e=>!['document','deleted-debt'].includes(e.type)).length} รายการ)</h4>
    ${DB.sentEmails.filter(e=>!['document','deleted-debt'].includes(e.type)).slice(0,5).map(e=>'<div class="audit-item"><span class="ts">'+thDateTime(e.ts)+'</span><span><b>'+esc(e.subject)+'</b> — '+esc(e.status)+'</span></div>').join('')||'<span style="color:var(--muted);font-size:12.5px">ยังไม่มี</span>'}</div>
  </div></div>`;
  $('#pageContent').innerHTML='<div class="page-head"><h2>การตั้งค่าระบบ</h2><span class="desc">แยกเป็นหมวดหมู่ชัดเจน ไม่ต้องแก้ไขโค้ด</span></div><div class="tabs">'+tabsHtml+'</div>'+body;
  $('#pageContent').querySelectorAll('.tab').forEach(t=>t.addEventListener('click',()=>{settingTab=t.dataset.t;renderSettings();}));
  if(window.FRESHY_PREVIEW&&['db','email'].includes(settingTab)){
    const area=$('#pageContent .panel-body');
    const note=document.createElement('p');
    note.className='preview-only-note';
    note.textContent='หน้าสาธิตสำหรับตรวจหน้าจอ การเชื่อมฐานข้อมูลและส่งอีเมลใช้ได้ในระบบจริง';
    area?.prepend(note);
    area?.querySelectorAll('input,select,textarea,button').forEach(control=>control.disabled=true);
  }
  // save handlers
  const bind=(id,fn)=>{const el=$(id);if(el)el.addEventListener('click',fn);};
  bind('#saveAccessHours',async()=>{
   if(!isAdmin())return;const button=$('#saveAccessHours'),status=$('#accessHoursSaveStatus');let value;
   try{value=FreshyFeatures.accessHours({enabled:$('#accessHoursEnabled').checked,start:$('#accessHoursStart').value,end:$('#accessHoursEnd').value,timeZone:'Asia/Bangkok'});}catch(e){status.textContent=e.message;toast(e.message,'error');return;}
   button.disabled=true;status.textContent='กำลังบันทึก…';
   try{if(authIdentity){await rpc('freshy_access_status');if(!(await flushOnline()))throw Error('กรุณาส่งข้อมูลรอส่งให้สำเร็จก่อนเปลี่ยนเวลา');const latest=await rpc('freshy_read');acceptRemote(latest,FreshySync.diff(remoteBase||{},FreshySync.shared(DB)));if(!(await flushOnline()))throw Error('กรุณาส่งข้อมูลรอส่งให้สำเร็จก่อนเปลี่ยนเวลา');const expected=FreshySync.clone(remoteSettings),next={...expected,accessHours:value},before=FreshySync.shared(DB);const saved=await rpc('freshy_apply',{changes:[{collection:'settings',id:'settings',expected,value:next}]});acceptRemote(saved,FreshySync.diff(before,FreshySync.shared(DB)));broadcastOnlineChange();}else{DB.settings.accessHours=value;dbSave();}operatingPolicy=DB.settings.accessHours;status.textContent='บันทึกเวลาเข้าใช้งานแล้ว'+(value.enabled?' · '+value.start+'–'+value.end+' น. (เวลาไทย)':' · พนักงานเข้าใช้งานได้ตลอดเวลา');toast('บันทึกเวลาเข้าใช้งานแล้ว','success');}catch(e){status.textContent=e.message;toast(e.message,'error');}finally{if(button.isConnected)button.disabled=false;}
  });
  bind('#saveProfile',()=>{const oldName=u.name;const newName=$('#s_name').value.trim();if(!newName||!$('#s_code').value.trim()){toast('กรุณากรอกชื่อและรหัส','error');return;}if(DB.employees.some(e=>e.id!==u.id&&e.code===$('#s_code').value.trim())){toast('รหัสพนักงานซ้ำ','error');return;}dbUpdate('employees',u.id,{name:newName,code:$('#s_code').value.trim(),email:$('#s_email').value.trim(),avatarUrl:$('#s_avatar').value.trim()});if(newName&&newName!==oldName)sendAlert('profile','[แจ้งเตือน] ผู้ใช้เปลี่ยนชื่อโปรไฟล์','<p>ผู้ใช้รหัส '+esc(u.code)+' ได้เปลี่ยนชื่อจาก <b>'+esc(oldName)+'</b> เป็น <b>'+esc(newName)+'</b></p>');toast('บันทึกโปรไฟล์แล้ว'+(newName!==oldName?' · ตรวจผลอีเมลในประวัติ':''),'success');refreshUserChip();});
  $('#quickMenuToggle')?.addEventListener('change',async()=>{const toggle=$('#quickMenuToggle'),status=$('#quickMenuStatus');if(!isAdmin())return;toggle.disabled=true;try{DB.settings.header=DB.settings.header||{};DB.settings.header.showQuickMenu=toggle.checked;try{localStorage.setItem('freshy_quick_menu',toggle.checked?'on':'off');}catch{}dbSave();status.textContent='กำลังบันทึกการแสดงผล…';const saved=!authIdentity||await flushOnline();status.textContent=saved?'บันทึกการแสดงผลแล้ว ทุกเครื่องจะใช้ค่าเดียวกัน':'ยังส่งการตั้งค่าไม่สำเร็จ กรุณาตรวจสถานะการซิงค์';}catch(e){status.textContent=e.message;}finally{toggle.disabled=false;}});
  bindInvoiceSettings();
  bind('#saveBiz',()=>{Object.assign(s.business,{name:$('#b_name').value,address:$('#b_addr').value,taxId:$('#b_tax').value,commercialId:$('#b_com').value,phone:$('#b_phone').value,email:$('#b_email').value,menuName:$('#b_menu').value});dbSave();toast('บันทึกข้อมูลสถานประกอบการแล้ว','success');});
  bind('#resetBiz',()=>{s.business=defaultSettings().business;dbSave();renderSettings();toast('รีเซ็ตแล้ว','success');});
  bind('#saveHeader',()=>{Object.assign(s.header,{showLogo:$('#h_logo').checked,showName:$('#h_name').checked,logoDataUrl:$('#h_logoUrl').value});dbSave();toast('บันทึกแล้ว','success');});
  bind('#saveDb',async()=>{
    if(window.FRESHY_PREVIEW)return;
    const mode=$('#d_mode').value,url=$('#d_url').value.trim().replace(/\/$/,''),key=$('#d_sk').value.trim();
    if(mode==='supabase'&&(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url)||!key)){toast('กรอก Project URL และ Publishable/Anon Key ให้ครบ','error');return;}
    if(key.startsWith('sb_secret_')){toast('ห้ามใช้ Secret Key ในหน้าเว็บ','error');return;}
    try{const part=key.split('.')[1];if(part&&JSON.parse(atob(part.replace(/-/g,'+').replace(/_/g,'/'))).role==='service_role'){toast('ห้ามใช้ Service Role Key','error');return;}}catch(e){}
    const current=supaCfg();
    const sameConnection=mode==='supabase'&&current&&current.url===url&&current.key===key;
    if(sameConnection&&authIdentity){Object.assign(DB.settings.db,{mode,supabaseUrl:url,supabaseKey:key});safeCache();configureLogin();toast('ยืนยันการเชื่อมต่อฐานข้อมูลจริงแล้ว · ยังอยู่ในระบบ','success');return;}
    if(authIdentity){if(FreshySync.diff(remoteBase,FreshySync.shared(DB)).length&&!(await flushOnline())){toast('จัดการข้อมูลรอส่งก่อนเปลี่ยนการเชื่อมต่อ','error');return;}await authFor(supaCfg()).auth.signOut();}
    authIdentity=null;remoteBase=null;syncBlocked=false;session=null;localStorage.removeItem(SESSKEY);
    Object.assign(DB.settings.db,{mode,supabaseUrl:url,supabaseKey:key});safeCache();configureLogin();
    $('#appShell').classList.add('hidden');$('#loginScreen').classList.remove('hidden');toast('เปลี่ยนโครงการฐานข้อมูลแล้ว กรุณายืนยันบัญชีอีกครั้ง','success');
  });
  bind('#testDbBtn',()=>{
    const st=$('#testDbStatus');if(!st||window.FRESHY_PREVIEW)return;
    const url=($('#d_url').value||'').trim().replace(/\/$/,'');const key=($('#d_sk').value||'').trim();
    if(!url||!key){st.textContent='✗ กรุณากรอก Supabase Project URL และ Anon Key ให้ครบ';st.style.color='var(--red)';return;}
    st.textContent='กำลังทดสอบการเชื่อมต่อ...';st.style.color='var(--orange)';
    supabaseTest({url,key}).then(j=>{
      if(j.ok){Object.assign(DB.settings.db,{mode:'supabase',supabaseUrl:url,supabaseKey:key});safeCache();st.textContent='✓ เชื่อมต่อฐานข้อมูล Supabase สำเร็จ (บันทึกแล้ว)';st.style.color='var(--green)';setStatus('เชื่อมต่อฐานข้อมูล Supabase','ok');supabaseFetch();}
      else{st.textContent='✗ ไม่สำเร็จ: '+(j.error||'ไม่ทราบสาเหตุ');st.style.color='var(--red)';}
    });
  });
  bind('#copyGsBtn',()=>{const ta=document.querySelector('#pageContent textarea[readonly]');if(!ta)return;if(navigator.clipboard)navigator.clipboard.writeText(ta.value).then(()=>toast('คัดลอก SQL แล้ว วางใน Supabase → SQL Editor แล้วกด Run','success')).catch(()=>toast('คัดลอก SQL แล้ว','success'));else{ta.select();document.execCommand('copy');toast('คัดลอก SQL แล้ว','success');}});
  bind('#addProd',()=>{DB.products.push({id:uid(),code:'NEW',name:'สินค้าใหม่',price:0,returnable:false});dbSave();renderSettings();});
  bind('#saveProd',()=>{
    $('#prodList').querySelectorAll('.p_code').forEach((el,i)=>{
      const idx=+el.dataset.i; DB.products[idx].code=el.value;
      DB.products[idx].name=$('#prodList').querySelector('.p_name[data-i="'+idx+'"]').value;
      DB.products[idx].price=+$('#prodList').querySelector('.p_price[data-i="'+idx+'"]').value||0;
      DB.products[idx].returnable=$('#prodList').querySelector('.p_ret[data-i="'+idx+'"]').checked;
    });dbSave();toast('บันทึกรายการสินค้าแล้ว','success');
  });
  const villageNameInput = $('#v_name');
  if (villageNameInput) bindDistrictField('v_newDistrict',villageNameInput,$('#v_newDistrictHint'));
  const villageRows = [...$('#pageContent').querySelectorAll('[data-village-id]')];
  villageRows.forEach((_,index) => {
    const field = $('#v_district_'+index);
    field.onchange = () => {
      const custom = $('#v_district_'+index+'_new');
      custom.hidden = field.value !== '__new';
      if (!custom.hidden) custom.focus();
    };
  });
  bind('#addVillage',async()=>{
    const name = villageNameInput.value.trim();
    if (!name) { toast('กรุณากรอกชื่อหมู่บ้าน','error'); return; }
    if (FreshyDistricts.isNai(name) || FreshyDistricts.findVillage(DB.villages,name)) { toast('หมู่บ้านนี้มีอยู่แล้ว','error'); return; }
    const district = districtValue('v_newDistrict');
    if (!district) { toast('กรุณาเลือกหรือกรอกอำเภอ','error'); return; }
    const code = $('#v_code_new').value.trim() || FreshyFeatures.villageCode(DB.villages,name);
    if (DB.villages.some(village=>FreshyFeatures.villageCode(DB.villages,village.name).toLowerCase()===code.toLowerCase())) {
      toast('รหัสหมู่บ้านซ้ำ','error'); return;
    }
    dbAdd('villages',{name,code,district});
    const saved = !authIdentity || await flushOnline();
    toast(saved?'เพิ่มหมู่บ้านแล้ว':'เพิ่มหมู่บ้านแล้ว · รอส่งข้อมูล',saved?'success':'info');
    renderNav(); renderSettings();
  });
  bind('#saveVillageCodes',async()=>{
    const edits = villageRows.map((row,index)=>({
      id:row.dataset.villageId,code:row.querySelector('.v_code').value.trim(),district:districtValue('v_district_'+index),
      custom:$('#v_district_'+index).value==='__new'
    }));
    const codes = [...edits.map(row=>row.code), ...DB.villages.filter(village=>FreshyDistricts.isNai(village.name)).map(village=>FreshyFeatures.villageCode(DB.villages,village.name))];
    if (codes.some(code=>!code) || new Set(codes.map(code=>code.toLowerCase())).size!==codes.length) {
      toast('รหัสหมู่บ้านต้องไม่ว่างและไม่ซ้ำ','error');return;
    }
    if (edits.some(row=>row.custom&&!row.district)) { toast('กรุณากรอกชื่ออำเภอใหม่','error'); return; }
    edits.forEach(row=>dbUpdate('villages',row.id,{code:row.code,district:row.district}));
    const saved = !authIdentity || await flushOnline();
    toast(saved?'บันทึกหมู่บ้านและอำเภอแล้ว':'ข้อมูลหมู่บ้านยังรอส่ง',saved?'success':'info');
    renderNav(); renderSettings();
  });
  $('#pageContent').querySelectorAll('.delV').forEach(b=>b.addEventListener('click',()=>{
    const village = DB.villages.find(row=>row.id===b.dataset.id);
    if (!village) return;
    const key = FreshyDistricts.key(village.name);
    if ([...DB.customers,...DB.debtors].some(row=>row.villageId===village.id||FreshyDistricts.key(row.village)===key)) {
      toast('หมู่บ้านนี้มีรายการอยู่ แก้ไขอำเภอได้จากบรรทัดเดิม','error'); return;
    }
    dbRemove('villages',village.id); renderNav(); renderSettings();
  }));
  if(settingTab==='email')bindMailPanel(s.email);
  bind('#backupBtn',()=>{
    const all=[...document.querySelectorAll('.bk')].find(c=>c.dataset.col==='all').checked;
    const data={};
    if(all){Object.assign(data,DB);}
    else{document.querySelectorAll('.bk:checked').forEach(c=>{if(c.dataset.col!=='all'&&DB[c.dataset.col])data[c.dataset.col]=DB[c.dataset.col];});}
    if(!Object.keys(data).length){toast('กรุณาเลือกหมวดข้อมูลอย่างน้อย 1 หมวด','error');return;}
    const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='freshywater-backup-'+todayStr()+'.json';a.click();toast('ดาวน์โหลดไฟล์สำรองแล้ว ('+Object.keys(data).length+' หมวด)','success');
  });
  bind('#restoreBtn',()=>$('#restoreFile').click());
  const rf=$('#restoreFile');if(rf)rf.addEventListener('change',e=>{
    const f=e.target.files[0];if(!f)return;
    const rd=new FileReader();rd.onload=()=>{
      try{requireWritable();const parsed=JSON.parse(rd.result),data=parsed.data||parsed;
        if(!data||typeof data!=='object')throw new Error('ไฟล์ไม่ถูกต้อง');
        if(!confirm('จะกู้คืนข้อมูลจากไฟล์นี้หรือ? ข้อมูลที่มีอยู่จะถูกผสานทับ (คีย์เดียวกันจะถูกแทนที่)'))return;
        Object.keys(data).forEach(k=>{if(SUPA_COLS.includes(k)&&Array.isArray(data[k])&&DB[k]!==undefined){if(authIdentity){const rows=new Map(DB[k].map(x=>[x.id,x]));data[k].forEach(x=>{if(x&&typeof x==='object'){x.id=x.id||uid();if(k!=='audit'||!rows.has(x.id))rows.set(x.id,x);}});DB[k]=Array.from(rows.values());}else DB[k]=data[k];}});
        if(data.settings){const connection=DB.settings.db;const revision=DB.settings._resetRevision;Object.assign(DB.settings,data.settings);DB.settings.db=connection;if(revision)DB.settings._resetRevision=revision;else delete DB.settings._resetRevision;}
        dbSave();toast(authIdentity?'ผสานไฟล์ในเครื่องแล้ว · รอผลบันทึกออนไลน์':'กู้คืนในเครื่องแล้ว','success');renderPage();
      }catch(err){toast('ไฟล์สำรองไม่ถูกต้อง: '+err.message,'error');}
    };rd.readAsText(f);
  });
  bind('#resetBtn',openRealReset);bind('#clearDemoBtn',clearDemoData);
  bind('#settingsExportCsv',exportSettingsCsv);bind('#settingsImportCsv',()=>$('#settingsCsvFile').click());
  if($('#settingsCsvFile'))$('#settingsCsvFile').onchange=e=>{previewCsvImport(e.target.files[0]);e.target.value='';};
  bind('#csvTemplate',()=>{const url=URL.createObjectURL(new Blob([FreshyFeatures.csv(FreshyData.headers,[['customers','customer-001','','C001','ลูกค้าตัวอย่าง','other','','บ้านตัวอย่าง','','','','','','','','',''],['debtors','debt-001','customer-001','','ลูกค้าตัวอย่าง','other','','บ้านตัวอย่าง','','',todayStr(),1,0,20,0,20,'ตัวอย่าง']])],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='freshy-import-template.csv';a.click();URL.revokeObjectURL(url);});
  attachSettingsFeatures();
  renderIcons();
}
function refreshUserChip(){const u=me();if(!u)return;$('#userName').textContent=u.name;$('#userRole').textContent=u.role==='admin'?'แอดมินระบบ':'พนักงาน';$('#userAvatar').replaceChildren();if(u.avatarUrl){const img=document.createElement('img');img.src=u.avatarUrl;img.alt='รูปโปรไฟล์';$('#userAvatar').append(img);}else $('#userAvatar').textContent=u.name.charAt(0);}

/* ============================================================
   PRINT / PDF / EMAIL REPORT (A4, เลขที่เอกสารไม่ซ้ำ)
   ============================================================ */
function nextDocNo(prefix){if(prefix==='INV'){let candidate;do{candidate=FreshyInvoice.number(crypto);}while(DB.sentEmails.some(r=>r.invoice?.docNo===candidate||r.document?.docNo===candidate));return candidate;}return FreshyFeatures.shortDocumentNumber(prefix,crypto);}
function docHeader(reportTitle,docNo,options={}){
  const s=DB.settings,b=options.business||s.business,issued=FreshyFeatures.bangkokParts(options.issuedAt?new Date(options.issuedAt):new Date());
  const logo='<img src="'+esc(s.header.logoDataUrl||'/brand-icon.png')+'" alt="ตราสัญลักษณ์โรงน้ำดื่มเฟรชชี่ วอเตอร์">';
  return `<div class="doc-head"><div class="doc-logo">${logo}</div><div class="doc-title"><div class="factory">${esc(b.name)}</div><div class="factory-sub">ที่ตั้ง ${esc(b.address||'ยังไม่ได้ระบุที่อยู่โรงน้ำ กรุณาตั้งค่าข้อมูลสถานประกอบการ')}<br>โทรศัพท์ ${esc(b.phone||'-')}${b.taxId?' · เลข อย. '+esc(b.taxId):''}</div><div class="report-name">${esc(reportTitle)}</div></div><div class="doc-control"><span>เลขที่เอกสาร</span><strong>${esc(docNo)}</strong></div></div><div class="doc-meta"><span>วันที่ออกเอกสาร ${pad2(issued.day)}/${pad2(issued.month)}/${issued.year+543} เวลา ${issued.time} น.</span><span>ผู้จัดทำ ${esc(options.author?.name||me()?.name||'-')}</span></div>`;
}
function docFooter(docNo,author=me()||{name:''}){
  return `<div class="sign-row"><div class="sign-box"><div class="line">(${esc(author.name||'........................................')})</div><div class="role">ผู้จัดทำข้อมูล</div><div class="sign-date">วันที่ .... / .... / ........</div></div><div class="sign-box"><div class="line">(........................................)</div><div class="role">พนักงานส่งน้ำ</div><div class="sign-date">วันที่ .... / .... / ........</div></div></div><div class="doc-foot"><span>เลขที่เอกสาร ${esc(docNo)} ออกโดยระบบสารสนเทศจัดการลูกหนี้</span><span>โรงน้ำดื่ม เฟรชชี่ วอเตอร์</span></div>`;
}
function buildDebtorReportHtml(area,filter,mode,customerId){
  let rows=scopeRows(DB.debtors).filter(d=>inDebtRegion(d,area)&&d.status==='unpaid'&&(!customerId||d.customerId===customerId));
  if(filter&&filter!=='all')rows=rows.filter(d=>villageFilterMatches(d,area,filter));
  const groups={};rows.forEach(d=>{(groups[d.customerId]=groups[d.customerId]||[]).push(d);});
  const docNo=nextDocNo(DB.settings.docPrefix.debtor);
  let body=docHeader('รายงานลูกหนี้ค้างชำระ '+regionTitle(area)+(filter&&filter!=='all'?' ('+(area==='nai'?'หมู่ที่ '+filter:filter)+')':''),docNo);
  const renderGroup=(list,title)=>{
    const customerIds=Object.keys(list);if(!customerIds.length)return '';
    let h=title?'<div class="doc-section-title">'+esc(title)+'</div>':'';
    for(const cid of customerIds){
      const dl=[...list[cid]].sort((a,b)=>a.debtDate.localeCompare(b.debtDate));
      const customer=DB.customers.find(c=>c.id===cid)||{},first=dl[0],village=area==='nai'?'บ้านนาไฮ · หมู่ที่ '+first.moo:(first.village||'-');
      h+=`<section class="doc-customer-block${dl.length<=12?' doc-customer-compact':''}"><table class="doc-table debtor-report-table"><caption>ลูกหนี้: ${esc(first.customerName)} · รหัส ${esc(customerRegistrationCode(customer)||'-')} · ${esc(village)} · เบอร์โทร: ${esc(customerPhone(customer))}</caption><colgroup><col style="width:7%"><col style="width:21%"><col style="width:8%"><col style="width:8%"><col style="width:18%"><col style="width:18%"><col style="width:20%"></colgroup><thead><tr class="doc-customer-heading"><th colspan="7"><div class="debtor-identity-name">ลูกหนี้: ${esc(first.customerName)}</div><div class="debtor-identity-details"><span>รหัส ${esc(customerRegistrationCode(customer)||'-')}</span><span>${esc(village)}</span><span>เบอร์โทร: ${esc(customerPhone(customer))}</span></div></th></tr><tr><th>ลำดับ</th><th>วันที่ค้าง</th><th>ถัง</th><th>แพ็ค</th><th>เงินน้ำถัง</th><th>เงินน้ำแพ็ค</th><th>ยอดรวม (บาท)</th></tr></thead><tbody>`;
      dl.forEach((d,i)=>{h+=`<tr><td>${i+1}</td><td>${thDate(d.debtDate)}</td><td>${d.jugs||0}</td><td>${d.packs||0}</td><td class="r">${fmtN(d.jugAmount)}</td><td class="r">${fmtN(d.packAmount)}</td><td class="r">${fmtN(d.total)}</td></tr>`;});
      const sum=key=>dl.reduce((n,d)=>n+Number(d[key]||0),0);h+=`<tr class="doc-customer-total"><td colspan="2" class="l">รวม ${esc(first.customerName)}</td><td>${sum('jugs')}</td><td>${sum('packs')}</td><td class="r">${fmtN(sum('jugAmount'))}</td><td class="r">${fmtN(sum('packAmount'))}</td><td class="r">${fmtN(sum('total'))}</td></tr></tbody></table></section>`;
    }
    return h;
  };
  if(mode==='split'&&area==='nai'){
    const g7={},g16={};Object.keys(groups).forEach(cid=>{const m=groups[cid][0].moo==='7'?g7:g16;m[cid]=groups[cid];});
    body+=renderGroup(g7,'หมู่ที่ 7')+renderGroup(g16,'หมู่ที่ 16');
  }else if(mode==='split'&&area!=='nai'){
    const byV={};Object.keys(groups).forEach(cid=>{const v=groups[cid][0].village||'อื่น ๆ';(byV[v]=byV[v]||{})[cid]=groups[cid];});
    Object.keys(byV).forEach(v=>{body+=renderGroup(byV[v],v);});
  }else body+=renderGroup(groups,'');
  body+=`<div class="doc-summary report-total">ลูกหนี้ ${Object.keys(groups).length} ราย · ${rows.length} รายการ · ยอดค้างรวมทั้งหมด ${fmtN(rows.reduce((n,d)=>n+Number(d.total||0),0))} บาท</div>`;
  body+=docFooter(docNo);
  return {html:body,docNo};
}
function buildDebtorInvoiceHtml(area,customerId,options={}){
 if(!customerId)throw Error('กรุณาเลือกลูกค้าสำหรับใบแจ้งหนี้');
 const model=invoiceModel(area,customerId,options);return {html:invoiceHtml(model),docNo:model.docNo};
}
function openPrintOptions(area,customerId=''){
  if(!canPrint()){toast('ไม่มีสิทธิ์ออกเอกสาร','error');return;}
  const available=new Map();scopeRows(DB.debtors).filter(d=>inDebtRegion(d,area)&&d.status==='unpaid').forEach(d=>available.set(d.customerId,d.customerName));
  openModal(`<div class="modal-head"><h3><i data-lucide="printer"></i> เลือกเอกสาร A4 · ${esc(regionTitle(area))}</h3><button class="x" onclick="closeModal()"><i data-lucide="x"></i></button></div>
  <div class="modal-body">
    <div class="field"><label for="po_type">ชนิดเอกสาร</label><select id="po_type"><option value="report">รายงานลูกหนี้ค้างชำระ (รูปแบบเดิม)</option><option value="invoice">ใบแจ้งหนี้รายบุคคล</option></select></div>
    <div class="field"><label for="po_customer">ลูกค้า</label><select id="po_customer"><option value="">ทั้งหมด (สำหรับรายงาน)</option>${[...available].map(([id,name])=>'<option value="'+esc(id)+'"'+(id===customerId?' selected':'')+'>'+esc(name)+'</option>').join('')}</select></div>
    <div id="po_report_fields"><div class="field"><label>รูปแบบรายงาน</label><select id="po_mode"><option value="combined">พิมพ์รวม</option><option value="split">แยกตามหมู่/หมู่บ้าน</option></select></div>
    <div class="field"><label>กรองข้อมูล</label><select id="po_filter"><option value="all">ทั้งหมด</option>${area==='nai'?'<option value="7">เฉพาะหมู่ที่ 7</option><option value="16">เฉพาะหมู่ที่ 16</option>':villageNamesFor(area).map(name=>'<option value="'+esc(name)+'">'+esc(name)+'</option>').join('')}</select></div></div>
    <div id="po_invoice_fields" hidden><div class="field"><label for="po_due">กำหนดชำระ (ถ้ามี)</label><input id="po_due" type="date"></div><div class="field"><label for="po_note">หมายเหตุในใบแจ้งหนี้</label><textarea id="po_note" maxlength="1000" rows="2" placeholder="เช่น ช่องทางติดต่อหรือรายละเอียดการชำระ"></textarea></div></div>
    <label class="perm-item"><input type="checkbox" id="po_qr" checked> แสดง QR เอกสารตรงมุมบนขวา</label><p class="help-text">ใบแจ้งหนี้ใช้ยอดค้างชำระที่มีอยู่ ข้อมูลชื่อ ที่อยู่ และเบอร์โทรโรงน้ำใช้จากการตั้งค่าสถานประกอบการ</p>
  </div><div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button><button class="btn btn-primary" id="doPrint"><i data-lucide="printer"></i> พิมพ์ / บันทึก PDF</button></div>`);
  $('#po_type').onchange=()=>{const invoice=$('#po_type').value==='invoice';$('#po_report_fields').hidden=invoice;$('#po_invoice_fields').hidden=!invoice;$('#po_qr').closest('label').hidden=invoice;};
  $('#doPrint').onclick=()=>{try{const cid=$('#po_customer').value,r=$('#po_type').value==='invoice'?buildDebtorInvoiceHtml(area,cid,{dueDate:$('#po_due').value,note:$('#po_note').value.trim()}):buildDebtorReportHtml(area,cid?'all':$('#po_filter').value,$('#po_mode').value,cid||undefined);preparePrint(r.html,r.docNo,$('#po_qr').checked);}catch(e){toast(e.message,'error');}};
}
function buildCashReportHtml(date){
  const rows=scopeRows(DB.cashsales).filter(r=>!date||r.deliveryDate===date);
  const docNo=nextDocNo(DB.settings.docPrefix.cash);
  let body=docHeader('รายงานการส่งน้ำยอดเงินลูกค้าจ่ายสด วันที่ '+thDate(date),docNo);
  body+='<table class="doc-table"><thead><tr><th>ลำดับ</th><th>รหัส</th><th>ชื่อลูกค้า</th><th>หมู่บ้าน</th><th>หมู่ที่</th><th>ถัง</th><th>แพ็ค</th><th>เงินถัง</th><th>เงินแพ็ค</th><th>รวม</th></tr></thead><tbody>';
  rows.forEach((r,i)=>{body+=`<tr><td>${i+1}</td><td>${esc(r.customerCode)}</td><td class="l">${esc(r.customerName)}</td><td>${esc(r.village||'-')}</td><td>${esc(r.moo||'-')}</td><td>${r.jugs}</td><td>${r.packs}</td><td class="r">${fmtN(r.jugAmount)}</td><td class="r">${fmtN(r.packAmount)}</td><td class="r">${fmtN(r.jugAmount+r.packAmount)}</td></tr>`;});
  const tj=rows.reduce((s,r)=>s+r.jugs,0),tp=rows.reduce((s,r)=>s+r.packs,0),tt=rows.reduce((s,r)=>s+r.jugAmount+r.packAmount,0);
  body+=`<tr style="background:#eef2f7;font-weight:700"><td colspan="5">รวมทั้งหมด</td><td>${tj}</td><td>${tp}</td><td class="r">${fmtN(rows.reduce((s,r)=>s+r.jugAmount,0))}</td><td class="r">${fmtN(rows.reduce((s,r)=>s+r.packAmount,0))}</td><td class="r">${fmtN(tt)}</td></tr></tbody></table>`;
  body+=docFooter(docNo);
  return {html:body,docNo};
}
function printCashReport(date){const r=buildCashReportHtml(date);preparePrint(r.html,r.docNo);}
function openEmailReport(kind){
  openModal(`<div class="modal-head"><h3><i data-lucide="mail"></i> ส่งรายงานทางอีเมล</h3><button class="x" onclick="closeModal()"><i data-lucide="x"></i></button></div>
  <div class="modal-body"><div class="form-grid">
    <div class="field full"><label>อีเมลผู้รับ / กลุ่มผู้รับ (คั่นด้วยจุลภาค อัฒภาค หรือขึ้นบรรทัดใหม่)</label><textarea id="er_to" rows="3">${esc(DB.settings.email.adminEmail||'')}</textarea></div>
    <div class="field full"><label>รูปแบบอีเมล</label><select id="er_fmt" style="width:100%;padding:10px;border:1.5px solid var(--border);border-radius:10px"><option value="simple">แบบเรียบง่าย</option><option value="formal" selected>แบบทางการ พร้อม PDF แนบ</option></select></div>
    <p style="font-size:12px;color:var(--muted);grid-column:1/-1">แบบทางการจะส่งอีเมลแจ้งนำส่งเอกสารและแนบ PDF อัตโนมัติ แบบเรียบง่ายส่งรายละเอียดในอีเมล รองรับผู้รับสูงสุด 10 อีเมล</p>${!DB.settings.email.enabled?'<div class="field full"><p>ยังไม่ได้เปิดใช้งานบัญชีผู้ส่ง กรุณาตั้งค่าครั้งแรกก่อนส่งรายงาน</p>'+(isAdmin()?'<button class="btn btn-ghost" id="setupReportEmail">ตั้งค่าบัญชีผู้ส่ง</button>':'<p>ให้ผู้ดูแลระบบบันทึกบัญชีผู้ส่งครั้งแรก</p>')+'</div>':''}<p id="emailReportStatus" role="status" class="help-text full"></p>
  </div></div>
  <div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button><button class="btn btn-gold" id="doSendEmail" ${!DB.settings.email.enabled?'disabled':''}><i data-lucide="send"></i> ส่งรายงาน</button></div>`);
  if($('#setupReportEmail'))$('#setupReportEmail').onclick=()=>{closeModal();settingTab='email';navigate('settings');};
  $('#doSendEmail').addEventListener('click',async()=>{
    const to=$('#er_to').value.trim();if(!to){toast('กรุณากรอกอีเมลผู้รับ','error');return;}
    const button=$('#doSendEmail'),status=$('#emailReportStatus');button.disabled=true;button.textContent='กำลังส่งรายงาน…';status.textContent='กำลังบันทึกข้อมูลและส่งรายงานไปยังผู้รับ';try{
    let r;
    if(kind==='cash')r=buildCashReportHtml(cashDateFilter);
    else if(kind&&kind.startsWith('customers-'))r=buildCustomerReportHtml(kind.split('-')[1]);
    else r=buildDebtorReportHtml(isDebtRegion(kind)?kind:'other','all','combined');
    const format=$('#er_fmt').value,snapshot=format==='formal'?FreshyFeatures.documentSnapshot(r.html,r.docNo,DB.settings.business,me(),document):undefined;
    const sent=await sendAlert('report','[แจ้งนำส่งรายงาน] '+(snapshot?.title||(kind==='cash'?'รายงานลูกค้าจ่ายสด':'รายงานลูกหนี้'))+' · '+r.docNo,r.html,to,{format,snapshot});
    if(sent){closeModal();toast('ผู้ให้บริการรับรายงานแล้ว','success');}else if(status.isConnected){status.textContent=DB.sentEmails[0]?.status||'ยังไม่ส่งรายงาน กรุณาตรวจบัญชีผู้ส่งในหน้าตั้งค่าอีเมล';}
    }catch(e){if(status.isConnected)status.textContent=e.message;toast(e.message,'error');}finally{if(button.isConnected){button.disabled=false;button.innerHTML='<i data-lucide="send"></i> ส่งรายงาน';renderIcons();}}
  });
}

/* ============================================================
   PRIVACY PROTECTION (ป้องกันแคปหน้าจอ / เปิดซ้อนหน้าจอ)
   ============================================================ */
/* ============================================================
   LOGIN / LOGOUT
   ============================================================ */
const revealDemoCode = $('#revealDemoCode');
function setDemoCodeVisibility(visible) {
  const activePassword=$(useDeviceLogin()?'#loginPassword':'#legacyPassword');
  activePassword.type = visible ? 'text' : 'password';
  revealDemoCode.setAttribute('aria-label', visible ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน');
  revealDemoCode.setAttribute('aria-pressed',String(visible));
  revealDemoCode.innerHTML = '<i data-lucide="' + (visible ? 'eye-off' : 'eye') + '" aria-hidden="true"></i>';
  renderIcons();
}
revealDemoCode.addEventListener('click', () => setDemoCodeVisibility(revealDemoCode.getAttribute('aria-pressed')!=='true'));
$('#loginForm').addEventListener('submit', event => { event.preventDefault(); doLogin(); });
$('#loginPassword').addEventListener('input', () => { $('#loginError').hidden = true; });
$('#onlineLogin').addEventListener('input', () => { $('#loginError').hidden = true; });
let sessionNoticeTimer;
function showSessionNotice(title, account) {
  const notice = $('#sessionNotice');
  clearTimeout(sessionNoticeTimer);
  notice.hidden = false;
  $('#sessionNoticeTitle').textContent = title;
  $('#sessionNoticeName').textContent = account?.name || '';
  sessionNoticeTimer = setTimeout(() => { notice.hidden = true; }, 1600);
}
async function doLogin() {
  const button = $('#loginBtn');
  const error = $('#loginError');
  const loginForm = $('#loginForm');
  const loading = $('#loginLoading');
  const legacyPassword = $('#legacyPassword');
  if (button.disabled || !boundLoginReady) return;
  button.disabled = true;
  loginForm.setAttribute('aria-busy','true');
  loading.hidden = false;
  error.hidden = true;
  const passwordField = $('#loginPassword');
  try {
    if (!window.FRESHY_PREVIEW) {
      if (useDeviceLogin()) await loginWithBoundAccount(passwordField.value);
      else await loginByIdentifier();
    } else {
      const user = previewLoginAccount();
      if (!user || !(await checkPreviewPassword(passwordField.value))) {
        previewAuthAudit('เข้าสู่ระบบไม่สำเร็จ',user);
        throw Error('รหัสผ่านไม่ถูกต้อง');
      }
      session = { empId:user.id, loginAt:new Date().toISOString() };
      localStorage.setItem(SESSKEY, JSON.stringify(session));
      previewAuthAudit('เข้าสู่ระบบสำเร็จ',user);
      enterApp();
    }
    if ($('#appShell')&&!$('#appShell').classList.contains('hidden')) showSessionNotice('เข้าสู่ระบบสำเร็จ', me());
  } catch (failure) {
    error.textContent = failure.name==='TimeoutError'?'ตรวจสอบบัญชีใช้เวลานาน กรุณาลองอีกครั้ง':
      failure instanceof TypeError?'เชื่อมต่อระบบไม่ได้ กรุณาตรวจสอบอินเทอร์เน็ต':failure.message;
    error.hidden = false;
  } finally {
    passwordField.value = '';
    legacyPassword.value = '';
    if(loginForm.isConnected)setDemoCodeVisibility(false);
    loading.hidden = true;
    loginForm.removeAttribute('aria-busy');
    button.disabled = !boundLoginReady;
  }
}
function enterApp(){
  if(!enforceOperatingHours())return;
  $('#accessHoursLock')?.classList.add('hidden');
  if(legacyQrCustomer){
    if(authIdentity&&remoteBase&&!session?.cached)renderLegacyQrReport(legacyQrCustomer);
    return;
  }
  const documentId=!window.FRESHY_PREVIEW&&new URLSearchParams(location.search).get('document');if(/^[a-f0-9]{64}$/.test(documentId||'')){location.replace('/document?id='+documentId+'&access=private'+(new URLSearchParams(location.search).has('signature')?'&signature=1':''));return;}
  setDemoCodeVisibility(false);
  $('#loginScreen').classList.add('hidden');
  $('#appShell').classList.remove('hidden');
  if(authIdentity){startRealtime();if(isAdmin())void loadCustomerReviews();}
  startAdminSchedule();
  refreshUserChip();
  setWriteState(writeState);
  const _m=DB.settings.db.mode;if(syncBlocked)setStatus('ข้อมูลรอส่ง · ต้องตรวจสอบก่อนบันทึก','err');else setStatus(_m==='supabase'?'พร้อมใช้งาน · ซิงก์เบื้องหลัง':'โหมดสาธิต','info');
  const query=new URLSearchParams(location.search);
  navigate(query.has('approval')&&isAdmin()?'approvals':'dashboard');
  if(query.has('reviewCustomers')&&authIdentity&&isAdmin()){
   query.delete('reviewCustomers');
   history.replaceState(history.state,'',location.pathname+(query.size?'?'+query:'')+location.hash);
   void loadCustomerReviews().then(()=>{if(authIdentity&&isAdmin()&&!modalIsOpen())showNotifications();});
  }
}
$('#logoutBtn').addEventListener('click', async () => {
  const button = $('#logoutBtn');
  if (button.disabled) return;
  button.disabled = true;
  try {
    if (authIdentity) {
      const pending = FreshySync.diff(remoteBase || {}, FreshySync.shared(DB));
      if (pending.length && !(await flushOnline())) throw Error('ยังมีข้อมูลรอส่ง กรุณาจัดการก่อนออกจากระบบ');
      if (paymentQueue().some(command => !command.failed)) throw Error('ยังมีรายการรับชำระรอยืนยัน กรุณารอก่อนออกจากระบบ');
    }
    const user = me();
    if (DB.settings.email.alerts.logout && user && user.role !== 'admin') {
      await sendAlert('logout','[แจ้งเตือน] พนักงานออกจากระบบ','<p>พนักงาน <b>'+esc(user.name)+'</b> ออกจากระบบ</p>');
    }
    lockRecovery();
    if (authIdentity) {
      const client = authFor(supaCfg());
      await flushOnline();
      const { error } = await client.auth.signOut();
      if (error) throw error;
      if (realtimeChannel) {
        try { await client.removeChannel(realtimeChannel); } catch {}
        realtimeChannel = null;
      }
      authIdentity = null; remoteBase = null; remoteRecorders = []; syncBlocked = false;
    }
    previewAuthAudit('ออกจากระบบ',user);
    clearInterval(adminScheduleTimer);
    adminScheduleTimer = null; notificationHistory = []; syncIssues = []; session = null;
    customerReviewSession();setWriteState('checking');
    localStorage.removeItem(SESSKEY);
    $('#toastWrap').replaceChildren();
    closeModal();
    setSidebarOpen(false);
    $('#appShell').classList.add('hidden');
    $('#loginScreen').classList.remove('hidden');
    $('#loginError').hidden = true;
    $('#loginPassword').value = '';
    configureLogin();
    setDemoCodeVisibility(false);
    showSessionNotice('ออกจากระบบแล้ว', user);
  } catch (failure) {
    toast(failure.message,'error');
  } finally {
    button.disabled = false;
  }
});
const mobileNavigation = matchMedia('(max-width: 900px)');
const menuToggle = $('#menuToggle');
const sidebar = $('#sidebar');
function setSidebarOpen(open, restoreFocus = false) {
  sidebar.classList.toggle('open', open);
  sidebar.inert = mobileNavigation.matches && !open;
  menuToggle.setAttribute('aria-expanded', String(open));
  if (open) sidebar.querySelector('[aria-current="page"]')?.focus();
  if (restoreFocus) menuToggle.focus();
}
const shellTools = $('.preview-sidebar-tools');
function placeShellTools() {
  const target = $(mobileNavigation.matches ? '#sidebarTools' : '#desktopShellTools');
  if(shellTools.parentElement!==target)target.append(shellTools);
  setSidebarOpen(false);
}
placeShellTools();
mobileNavigation.addEventListener('change', placeShellTools);
menuToggle.addEventListener('click', () => {
  const isOpen = sidebar.classList.contains('open');
  setSidebarOpen(!isOpen, isOpen);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && sidebar.classList.contains('open') && !modalIsOpen()) {
    setSidebarOpen(false, true);
  }
});
$('#accessHoursRetry')?.addEventListener('click',async()=>{const b=$('#accessHoursRetry');b.disabled=true;try{await verifyOperatingAccess();}finally{b.disabled=false;}});
$('#accessHoursSwitch')?.addEventListener('click',()=>switchOperatingAccount().catch(e=>toast(e.message,'error')));
const mobileNavScrim=$('#mobileNavScrim');
if(mobileNavScrim)mobileNavScrim.addEventListener('click', () => setSidebarOpen(false, true));

/* ============================================================
   REAL TIME SYNC (broadcast ทันที, polling สำรองตามสถานะแท็บ)
   ============================================================ */
let lastDataHash='';
function dataHash(){return [DB.debtors.length,DB.cashsales.length,DB.audit.length,DB.customers.length].join('_');}
setInterval(()=>{
  if(!session)return;
  if(DB.settings.db.mode==='supabase')return;
  dbLoad();
  const h=dataHash();
  if(h!==lastDataHash){lastDataHash=h;renderPage();renderIcons();}
  // ถ้าโหมด Sheets จะดึงจาก /api/sheets ทุก 15 วินาที
},15000);
// Check the local scheduler every 15s; only due sessions make network requests.
setInterval(()=>{if(authIdentity)void refreshLiveData('poll');},LIVE_POLL_VISIBLE_MS);

/* ============================================================
   INIT
   ============================================================ */
dbLoad();
/* ---------- ธีม (สว่าง/มืด/ตามระบบ) + สถานะการเชื่อมต่อ ---------- */
const THEMEKEY = 'freshy_theme';
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
const themeControls = document.querySelectorAll('[data-theme-choice]');
function applyTheme() {
  const saved = localStorage.getItem(THEMEKEY);
  const preference = saved === 'light' || saved === 'dark' ? saved : 'auto';
  const theme = preference === 'auto' ? (systemTheme.matches ? 'dark' : 'light') : preference;
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#0d1629' : '#edf5ff';
  themeControls.forEach(control => { control.value = preference; });
}
themeControls.forEach(control => control.addEventListener('change', () => {
  localStorage.setItem(THEMEKEY, control.value);
  applyTheme();
}));
applyTheme();
systemTheme.addEventListener('change', applyTheme);
function setStatus(text,cls){const el=$('#modeTag');if(!el)return;el.className='status-tag '+(cls||'info');const t=$('#modeTagText');if(t)t.textContent=text;}
window.addEventListener('online',()=>{if(authIdentity){if(writeState!=='session')setWriteState('checking');void refreshLiveData('online');}else setStatus(DB.settings.db.mode==='supabase'?'ออนไลน์ · กรุณาเข้าสู่ระบบ':'โหมดสาธิต','info');});
window.addEventListener('offline',()=>{safeCache();setWriteState(writeState==='session'?'session':'offline');setStatus('ขาดการเชื่อมต่ออินเทอร์เน็ต','warn');});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){enforceOperatingHours();if(authIdentity)void refreshLiveData('visible');}});
window.addEventListener('pagehide',()=>{if(authIdentity)safeCache();});
if(!navigator.onLine)setStatus('ไม่มีการเชื่อมต่ออินเทอร์เน็ต','err');
if(DB.settings.db.mode==='supabase')setStatus('ออนไลน์ · กรุณาเข้าสู่ระบบ','info');
const notificationsBtn=$('#notificationsBtn');if(notificationsBtn)notificationsBtn.addEventListener('click',showNotifications);
navigator.serviceWorker?.addEventListener('message',event=>{
 if(event.data?.type==='freshy-customer-reviews'&&authIdentity&&isAdmin()&&!modalIsOpen())showNotifications();
});
const syncBadge=$('#modeTag');if(syncBadge){syncBadge.title='แตะเพื่อซิงก์ฐานข้อมูล';syncBadge.style.cursor='pointer';syncBadge.addEventListener('click',()=>{if(!authIdentity){toast('กรุณาเข้าสู่ระบบออนไลน์ก่อน','error');return;}setStatus('กำลังซิงก์ฐานข้อมูล','warn');supabaseFetch().then(ok=>toast(ok?'อัปเดตข้อมูลจากฐานจริงแล้ว':'ฐานข้อมูลยังไม่ตอบสนอง',ok?'success':'error'));});}
/* กด Enter บนหน้าลูกหนี้ = เปิดฟอร์มเพิ่มรายการลูกหนี้ทันที (หลังบันทึกเสร็จ กด Enter อีกครั้ง = เพิ่มรายต่อไป) */
document.addEventListener('keydown',e=>{
  if(e.key!=='Enter')return;
  if(!DEBT_REGIONS[currentPage])return;
  if(modalIsOpen())return;
  const t=e.target;
  if(t&&(t.tagName==='INPUT'||t.tagName==='SELECT'||t.tagName==='TEXTAREA'||t.tagName==='BUTTON'))return;
  e.preventDefault();
  const b=document.querySelector('#addDebtorBtn');
  if(b)b.click();
});
// Approval links identify the request; only an authenticated admin can decide in the approvals page.
try{session=JSON.parse(localStorage.getItem(SESSKEY));}catch(e){session=null;}

if (DB.settings.db.mode === 'supabase') {
  session = null;
  configureLogin();
  if(legacyQrCustomer)$('#loginPreviewNote').textContent='เข้าสู่ระบบเพื่อเปิดรายงานลูกหนี้จาก QR';
  resumeOnline();
} else {
  if (window.FRESHY_PREVIEW && session && session.empId !== previewLoginAccount()?.id) {
    session = null;
    localStorage.removeItem(SESSKEY);
  }
  configureLogin();
  if (session && me()) enterApp();
}
renderIcons();
lastDataHash=dataHash();
$('#connectSave').onclick=()=>{
 if(window.FRESHY_PREVIEW)return;
  const url=$('#connectUrl').value.trim().replace(/\/$/,''),key=$('#connectKey').value.trim(),adminEmail=$('#connectAdmin').value.trim();
 if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url)||!key){toast('กรอก Project URL และ Publishable/Anon Key ให้ครบ','error');return;}
 if(key.startsWith('sb_secret_')){toast('ห้ามใส่ Secret หรือ Service Role Key ในหน้าเว็บ','error');return;}
 try{const part=key.split('.')[1];if(part&&JSON.parse(atob(part.replace(/-/g,'+').replace(/_/g,'/'))).role==='service_role'){toast('ห้ามใช้ Service Role Key','error');return;}}catch(e){}
 Object.assign(DB.settings.db,{mode:'supabase',supabaseUrl:url,supabaseKey:key,adminEmail});safeCache();configureLogin();toast('บันทึกการเชื่อมต่อฐานข้อมูลจริงแล้ว','success');
};
$('#downloadSql').onclick=()=>{
 const email=$('#connectAdmin').value.trim();if(!/^[^\s@']+@[^\s@']+\.[^\s@']+$/.test(email)){toast('กรอกอีเมลแอดมินจริงก่อน','error');return;}
 const sql=SUPA_SQL.replaceAll('CHANGE_ADMIN_EMAIL@example.com',email);
 // Preserve the bootstrap guard sentinel after substituting the declaration.
 const corrected=sql.replace("if admin_email = '"+email+"' then","if admin_email = 'CHANGE_ADMIN_EMAIL@example.com' then");
 const blob=new Blob([corrected],{type:'text/plain'}),u=URL.createObjectURL(blob),a=document.createElement('a');a.href=u;a.download='database.sql';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000);
};
$('#useDemo').onclick=async()=>{if(!confirm('เปิดโหมดสาธิตในเครื่องนี้? ข้อมูลออนไลน์จะไม่ถูกเปลี่ยน'))return;if(authClient)await authClient.auth.signOut();const cfg=DB.settings.db;authIdentity=null;remoteBase=null;DB=seed();DB.settings.db=Object.assign({},cfg,{mode:'demo'});session=null;localStorage.removeItem(SESSKEY);dbSave();configureLogin();};
// expose for inline onclick handlers
window.closeModal=closeModal;
})();
