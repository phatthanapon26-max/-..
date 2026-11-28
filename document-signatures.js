(function (root) {
  'use strict';

  const confirmation = 'ข้าพเจ้าได้อ่านเอกสารฉบับนี้และยืนยันลงลายมือชื่อในบทบาทที่ได้รับมอบหมาย';
  const roles = { preparer: 'ผู้จัดทำข้อมูล', delivery: 'พนักงานส่งน้ำ' };

  function drawing(canvas, onChange) {
    const context = canvas.getContext('2d');
    let strokes = [];
    let active = null;
    let count = 0;
    const draw = () => {
      if (!context) return;
      context.clearRect(0, 0, 1000, 400);
      context.strokeStyle = '#103a70';
      context.lineWidth = 6;
      context.lineCap = 'round';
      context.lineJoin = 'round';
      for (const stroke of strokes) {
        context.beginPath();
        context.moveTo(...stroke[0]);
        for (const point of stroke.slice(1)) context.lineTo(...point);
        if (stroke.length === 1) context.lineTo(stroke[0][0] + 0.1, stroke[0][1]);
        context.stroke();
      }
    };
    const position = event => {
      const bounds = canvas.getBoundingClientRect();
      return [
        Math.round(Math.max(0, Math.min(1000, (event.clientX - bounds.left) * 1000 / bounds.width))),
        Math.round(Math.max(0, Math.min(400, (event.clientY - bounds.top) * 400 / bounds.height)))
      ];
    };
    const hasInk = () => strokes.some(stroke => stroke.some(point =>
      Math.abs(point[0] - stroke[0][0]) + Math.abs(point[1] - stroke[0][1]) >= 8));
    const stop = event => {
      if (event.pointerId !== active) return;
      active = null;
      onChange(hasInk(), strokes.length);
    };
    canvas.addEventListener('pointerdown', event => {
      if (active !== null || event.button !== 0 || strokes.length >= 48 || count >= 2000 || !context) return;
      active = event.pointerId;
      canvas.setPointerCapture(active);
      strokes.push([position(event)]);
      count++;
      draw();
      onChange(false, strokes.length);
    });
    canvas.addEventListener('pointermove', event => {
      if (active !== event.pointerId || count >= 2000) return;
      const stroke = strokes.at(-1);
      const point = position(event);
      const last = stroke.at(-1);
      if (Math.abs(point[0] - last[0]) + Math.abs(point[1] - last[1]) < 3) return;
      stroke.push(point);
      count++;
      draw();
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, stop);
    return {
      strokes: () => strokes,
      undo: () => {
        if (active !== null || !strokes.length) return;
        count -= strokes.pop().length;
        draw();
        onChange(hasInk(), strokes.length);
      },
      clear: () => {
        active = null;
        strokes = [];
        count = 0;
        draw();
        onChange(false, 0);
      }
    };
  }

  function paintSignatures(document, paper, signing) {
    const row = document.createElement('div');
    row.className = 'sign-row signed-document-row';
    for (const slot of Object.keys(roles)) {
      const signed = signing.signatures.find(entry => entry.slot === slot);
      const box = document.createElement('div');
      box.className = 'sign-box';
      const ink = document.createElement('div');
      ink.className = 'signed-document-ink';
      if (signed) {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 1000 400');
        svg.setAttribute('role', 'img');
        svg.setAttribute('aria-label', 'ลายมือชื่อ ' + signed.name);
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', '#103a70');
        svg.setAttribute('stroke-width', '8');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        for (const stroke of signed.strokes) {
          const polyline = document.createElementNS(ns, 'polyline');
          polyline.setAttribute('points', stroke.map(point => point.join(',')).join(' '));
          svg.append(polyline);
        }
        ink.append(svg);
      } else {
        ink.textContent = 'รอลงนาม';
      }
      const name = document.createElement('div');
      name.className = 'line';
      name.textContent = signed?.name || signing[slot + 'Name'] || '';
      const role = document.createElement('div');
      role.className = 'role';
      role.textContent = roles[slot];
      const time = document.createElement('div');
      time.className = 'sign-date';
      if (signed) time.textContent = new Date(signed.at).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' }) + ' น.';
      box.append(ink, name, role, time);
      row.append(box);
    }
    const old = paper.querySelector('.sign-row, .invoice-signatures');
    if (old) old.replaceWith(row);
    else paper.append(row);
  }

  root.FreshySignatures = { confirmation, roles, drawing, paintSignatures };
})(globalThis);
