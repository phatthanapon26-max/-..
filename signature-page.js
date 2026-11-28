(function (root) {
  'use strict';

  const preferredName = /^พัฒนพง[ศษ]์(?:\s|$)/u;
  const viewUrl = id => '/document?id=' + encodeURIComponent(id) + '&access=private&signature=1';
  let selectedId = '';
  let refresh = 0;

  function open(id, navigate) {
    selectedId = id;
    navigate('signatures');
  }

  function render(container, options) {
    const { request, online, admin, employees, actor, escape, formatDate } = options;
    const E = escape;
    const S = root.FreshySignatures;
    const api = '/api/document?signatures=1';
    const generation = ++refresh;
    container.innerHTML = `<div class="page-head"><div><h2>ลายเซ็นเอกสาร</h2>
      <p class="desc">ลงนามบนหน้าจอและตรวจสอบประวัติจากเอกสารแต่ละฉบับ</p></div></div>
      ${online ? `<div class="signature-layout">
        <div class="panel"><div class="panel-body">
          <form class="signature-search" id="signatureSearch">
            <label for="signatureQuery">ค้นหาเลขที่เอกสารหรือชื่อรายงาน</label>
            <input id="signatureQuery" maxlength="150" autocomplete="off">
            <button class="btn btn-primary" type="submit">ค้นหา</button>
          </form>
          ${admin ? '<div class="signature-tabs" aria-label="ประเภทเอกสาร"><button type="button" class="btn btn-ghost" id="signatureInbox">ประวัติการลงนาม</button><button type="button" class="btn btn-ghost" id="signatureSource">เอกสารที่ออกแล้ว</button></div>' : ''}
          <p id="signatureListStatus" role="status" class="help-text"></p>
          <div id="signatureList" class="signature-list"></div>
          <button type="button" class="btn btn-ghost" id="signatureMore" hidden>โหลดเพิ่มเติม</button>
        </div></div>
        <div class="panel"><div class="panel-body" id="signatureDetail" aria-live="polite">เลือกเอกสารเพื่อดูรายละเอียดและลงนาม</div></div>
      </div>` : '<div class="panel"><div class="panel-body">กรุณาเข้าสู่ระบบออนไลน์เพื่อเปิดเอกสารและบันทึกลายเซ็น</div></div>'}`;
    const initial = selectedId;
    selectedId = '';
    if (!online) return;

    const $ = selector => container.querySelector(selector);
    const list = $('#signatureList');
    const listStatus = $('#signatureListStatus');
    const detail = $('#signatureDetail');
    const more = $('#signatureMore');
    let source = false;
    let page = 0;
    let cursor = null;
    let query = '';
    let listGeneration = 0;
    let detailGeneration = 0;
    const current = () => refresh === generation && detail.isConnected;

    async function load(append = false) {
      const turn = ++listGeneration;
      const params = new URLSearchParams({ q: query });
      if (!append) { page = 0; cursor = null; list.replaceChildren(); }
      if (source && cursor) params.set('cursor', cursor);
      if (!source) params.set('page', String(page));
      more.hidden = true;
      listStatus.textContent = 'กำลังโหลด…';
      try {
        const data = await request((source ? '/api/document-history?' : api + '&') + params);
        if (!current() || turn !== listGeneration) return;
        if (!source && page === 0 && !query && !data.records.length && admin) {
          listStatus.textContent = 'ยังไม่มีประวัติ เลือก “เอกสารที่ออกแล้ว” เพื่อเริ่มมอบหมาย';
        } else listStatus.textContent = data.records.length ? '' : 'ไม่พบเอกสาร';
        for (const record of data.records) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'signature-list-item';
          button.innerHTML = '<strong>' + E(record.docNo) + '</strong><span>' + E(record.title) +
            '</span><small>' + E(source ? formatDate(record.issuedAt) : 'ลงนามแล้ว ' + record.signed + ' จาก 2 คน') + '</small>';
          button.onclick = () => show(record.id, source ? record : null);
          list.append(button);
        }
        cursor = data.nextCursor;
        more.hidden = !(source ? cursor : data.hasMore);
      } catch (error) {
        if (current() && turn === listGeneration) listStatus.textContent = error.message;
      }
    }

    function selectSource(value) {
      source = value;
      $('#signatureInbox')?.setAttribute('aria-pressed', String(!source));
      $('#signatureSource')?.setAttribute('aria-pressed', String(source));
      return load();
    }

    function memberOptions(role, selected) {
      return employees.filter(member => member.role === role &&
        (member.id === selected || ((!member.status || member.status === 'active') && member.email)))
        .map(member => '<option value="' + E(member.id) + '"' + (member.id === selected ? ' selected' : '') +
          '>' + E(member.name) + '</option>').join('');
    }

    function assignmentForm(item) {
      const defaultAdmin = employees.find(member => member.role === 'admin' &&
        (!member.status || member.status === 'active') && member.email && preferredName.test(member.name.trim()))?.id || actor.id;
      const signed = slot => item?.events.some(event => event.type === 'signed' && event.slot === slot);
      const fixed = (slot, role, id) => {
        const event = item?.events.find(entry => entry.type === 'signed' && entry.slot === slot);
        return event ? '<option value="' + E(id) + '" selected>' + E(event.name) + '</option>' : memberOptions(role,id);
      };
      return `<form id="signatureAssignment" class="signature-assignment">
        <div class="field"><label for="signaturePreparer">ผู้จัดทำข้อมูล</label><select id="signaturePreparer" required ${signed('preparer') ? 'disabled' : ''}>
          <option value="">เลือกผู้ดูแลระบบ</option>${fixed('preparer','admin', item?.preparerId || defaultAdmin)}
        </select></div>
        <div class="field"><label for="signatureDelivery">พนักงานส่งน้ำ</label><select id="signatureDelivery" required ${signed('delivery') ? 'disabled' : ''}>
          <option value="">เลือกพนักงานส่งน้ำ</option>${fixed('delivery','staff', item?.deliveryId)}
        </select></div>
        <div class="field"><label for="signatureReason">เหตุผลการมอบหมาย</label><textarea id="signatureReason" required maxlength="500" rows="2"></textarea></div>
        <button type="submit" class="btn btn-primary">${item ? 'บันทึกการเปลี่ยนผู้ลงนาม' : 'มอบหมายผู้ลงนาม'}</button>
        <p class="help-text" id="signatureAssignmentStatus" role="status"></p>
      </form>`;
    }

    function bindAssignment(id, item) {
      const form = $('#signatureAssignment');
      if (!form) return;
      const submit = form.querySelector('button');
      form.onsubmit = async event => {
        event.preventDefault();
        submit.disabled = true;
        const status = $('#signatureAssignmentStatus');
        status.textContent = 'กำลังบันทึก…';
        try {
          await request(api, { method: 'POST', body: JSON.stringify({
            action: 'assign', id, assignmentId: item?.assignmentId,
            preparerId: $('#signaturePreparer').value, deliveryId: $('#signatureDelivery').value,
            reason: $('#signatureReason').value
          }) });
          if (current() && form.isConnected) { await show(id); void selectSource(false); }
        } catch (error) {
          if (current() && form.isConnected) { status.textContent = error.message; submit.disabled = false; }
        }
      };
    }

    async function show(id, sourceRecord = null) {
      const turn = ++detailGeneration;
      detail.textContent = 'กำลังโหลดเอกสาร…';
      let item;
      try {
        item = await request(api + '&' + new URLSearchParams({ action: 'detail', id }));
      } catch (error) {
        if (!current() || turn !== detailGeneration) return;
        if (!sourceRecord || !admin || !/ไม่พบเอกสารหรือไม่มีสิทธิ์/.test(error.message)) {
          detail.textContent = error.message;
          return;
        }
        detail.innerHTML = `<h3>${E(sourceRecord.docNo)}</h3><p>${E(sourceRecord.title)}</p>
          <a class="btn btn-ghost" href="/document?id=${encodeURIComponent(id)}&access=private" target="_blank" rel="noopener">ดูเอกสารต้นฉบับ</a>
          ${assignmentForm()}`;
        bindAssignment(id);
        focusDetail();
        return;
      }
      if (!current() || turn !== detailGeneration) return;
      const assignment = item.events.filter(event => event.type === 'assigned').at(-1)?.details || {};
      const signed = item.events.filter(event => event.type === 'signed');
      const isSigned = slot => signed.some(event => event.slot === slot);
      const canSign = item.slot && !isSigned(item.slot) && (item.slot === 'preparer' || isSigned('preparer'));
      detail.innerHTML = `<h3>${E(item.docNo)}</h3><p>${E(item.title)}</p>
        <div class="signature-roles">${Object.entries(S.roles).map(([slot, label]) => `<div><strong>${E(label)}</strong>
          <span>${E(signed.find(event => event.slot === slot)?.name || assignment[slot + 'Name'])}</span>
          <small>${isSigned(slot) ? 'ลงนามแล้ว' : 'รอลงนาม'}</small></div>`).join('')}</div>
        <a class="btn btn-ghost" id="signatureOpenDocument" href="${E(viewUrl(id))}" target="_blank" rel="noopener">เปิดเอกสาร / พิมพ์ PDF</a>
        ${canSign ? `<form class="signature-assignment" id="signatureSign">
          <label for="signatureCanvas">ลงลายเซ็นด้วยนิ้ว ปากกา หรือเมาส์</label>
          <canvas id="signatureCanvas" width="1000" height="400" aria-label="พื้นที่เขียนลายเซ็น"></canvas>
          <div class="signature-tabs"><button type="button" class="btn btn-ghost" id="signatureUndo" disabled>ย้อนเส้นล่าสุด</button>
          <button type="button" class="btn btn-ghost" id="signatureClear" disabled>ล้างลายเซ็น</button></div>
          <label class="signature-confirm"><input id="signatureConfirm" type="checkbox" disabled> ${E(item.confirmation)}</label>
          <p class="help-text" id="signatureHint">เปิดเอกสารฉบับนี้ก่อนยืนยันการลงนาม</p>
          <button class="btn btn-primary" id="signatureSubmit" type="submit" disabled>ยืนยันและบันทึกลายเซ็น</button>
          <p id="signatureSignStatus" role="status" class="help-text"></p>
        </form>` : item.slot === 'delivery' && !isSigned('preparer') ? '<p class="help-text">รอผู้จัดทำข้อมูลลงนามก่อน</p>' : ''}
        ${admin && signed.length < 2 ? `<details class="signature-section"><summary>เปลี่ยนผู้ลงนามที่ยังไม่ได้เซ็น</summary>${assignmentForm(item)}</details>` : ''}
        <section class="signature-section"><h4>ประวัติการลงนาม</h4>
          <ol class="signature-events">${item.events.map(event => `<li><strong>${E(event.type === 'signed' ? 'ลงนาม · ' + S.roles[event.slot] : 'มอบหมายผู้ลงนาม')}</strong>
            <span>${E(event.name)} · ${E(formatDate(event.at))}</span>
            ${event.type === 'assigned' ? `<span>${E(event.details.preparerName)} / ${E(event.details.deliveryName)}</span>
            <span>เหตุผล ${E(event.details.reason)}</span>` : ''}</li>`).join('')}</ol>
          <p class="help-text signature-hash">รหัสตรวจสอบเอกสาร SHA-256 <span>${E(item.hash)}</span></p>
        </section>`;
      bindAssignment(id, item);
      if (canSign) bindPad(id, item);
      focusDetail();
    }

    function focusDetail() {
      if (!matchMedia('(max-width: 820px)').matches) return;
      detail.querySelector('h3')?.setAttribute('tabindex', '-1');
      detail.querySelector('h3')?.focus();
    }

    function bindPad(id, item) {
      const form = $('#signatureSign');
      const submit = $('#signatureSubmit');
      const confirm = $('#signatureConfirm');
      const undo = $('#signatureUndo');
      const clear = $('#signatureClear');
      const status = $('#signatureSignStatus');
      let ink = false;
      let busy = false;
      const update = () => { submit.disabled = busy || !ink || !confirm.checked; };
      const pad = S.drawing($('#signatureCanvas'), (hasInk, count) => {
        ink = hasInk;
        undo.disabled = clear.disabled = count === 0;
        update();
      });
      undo.onclick = pad.undo;
      clear.onclick = pad.clear;
      $('#signatureOpenDocument').onclick = () => {
        confirm.disabled = false;
        $('#signatureHint').hidden = true;
      };
      confirm.onchange = update;
      form.onsubmit = async event => {
        event.preventDefault();
        if (submit.disabled) return;
        busy = true;
        update();
        status.textContent = 'กำลังบันทึกลายเซ็น…';
        try {
          await request(api, { method: 'POST', body: JSON.stringify({
            action: 'sign', id, hash: item.hash, assignmentId: item.assignmentId,
            strokes: pad.strokes(), confirmed: confirm.checked
          }) });
          pad.clear();
          if (current() && form.isConnected) { await show(id); void selectSource(false); }
        } catch (error) {
          if (current() && form.isConnected) { status.textContent = error.message; busy = false; update(); }
        }
      };
    }

    $('#signatureSearch').onsubmit = event => {
      event.preventDefault();
      query = $('#signatureQuery').value.trim();
      void load();
    };
    $('#signatureInbox')?.addEventListener('click', () => selectSource(false));
    $('#signatureSource')?.addEventListener('click', () => selectSource(true));
    more.onclick = () => { if (!source) page++; void load(true); };
    void selectSource(false);
    if (initial) {
      const record = options.documentRecord?.(initial);
      void show(initial, record);
    }
  }

  root.FreshySignaturePage = { open, render };
})(globalThis);
