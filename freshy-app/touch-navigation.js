(() => {
  'use strict';

  const source = document.currentScript;
  const target = source?.dataset.freshyTouchNav;
  const touchScreen = window.matchMedia('screen and (max-width: 1440px) and (hover: none) and (pointer: coarse)');

  // The original controls continue to decide which screens each account can open.
  const apps = {
    acc: {
      shell: '#appShell:not(.hidden)',
      tabs: '#navMenu button.nav-item[data-page]',
      ariaLabel: 'เมนูงานลูกหนี้',
      identify: button => button.dataset.page,
      activate: button => window.navigate(button.dataset.page),
      enabled: () => typeof window.navigate === 'function',
      drawer: '#sidebar.open',
      items: [
        ['today', 'วันนี้', 'home', ['dailyDebts', 'dashboard']],
        ['debt', 'ลูกหนี้', 'inbox', ['debtorsNai', 'debtorsOther', 'debtorsPhu', 'debtorsDistricts']],
        ['customers', 'ลูกค้า', 'profile', ['customersNai', 'customersOther']],
        ['payments', 'ประวัติชำระ', 'saved', ['paymentsNai', 'paymentsOther']],
        ['approvals', 'รอตรวจ', 'explore', ['approvals']]
      ]
    },
    archive: {
      shell: 'main.app-shell',
      tabs: '.sidebar-navigation button.nav-item[title]',
      ariaLabel: 'เมนูงานคลังใบส่งน้ำ',
      identify: button => button.title,
      drawer: 'main.app-shell.mobile-nav-open',
      items: [
        ['library', 'คลัง', 'inbox', ['คลังเอกสาร']],
        ['find', 'ค้นหา', 'explore', ['ค้นหาเอกสาร / สแกน QR']],
        ['billing', 'ออกบิล', 'home', ['ออกบิลยอดรวมรายเดือน']],
        ['history', 'ประวัติพิมพ์', 'saved', ['ประวัติการพิมพ์']],
        ['month', 'สรุปเดือน', 'profile', ['สรุปรายเดือน / สัปดาห์']]
      ]
    },
    finance: {
      shell: 'main.fn-shell',
      tabs: '.fn-sidebar nav button',
      ariaLabel: 'เมนูงานบัญชี',
      drawer: '.fn-sidebar.open',
      items: [
        ['overview', 'ภาพรวม', 'home', ['ภาพรวมการเงิน']],
        ['ledger', 'บัญชี', 'inbox', ['รายรับ–รายจ่าย']],
        ['income', 'รายรับ', 'explore', ['วิเคราะห์รายรับ']],
        ['expenses', 'รายจ่าย', 'profile', ['วิเคราะห์ค่าใช้จ่าย']],
        ['reports', 'รายงาน', 'saved', ['รายงานและส่งออก']]
      ]
    },
    one: {
      shell: '.app-shell',
      tabs: '.bottom-nav button',
      ariaLabel: 'เมนูงาน Freshy ONE',
      items: [
        ['home', 'หน้าแรก', 'home', ['หน้าแรก']],
        ['tasks', 'งาน', 'saved', ['งานของฉัน']],
        ['chat', 'แชต', 'inbox', ['แชต']],
        ['reports', 'รายงาน', 'explore', ['รายงาน']],
        ['settings', 'ตั้งค่า', 'profile', ['ตั้งค่า']]
      ]
    }
  };
  const app = apps[target];
  if (!app) return;

  let assets;
  let ready = false;
  let bar;
  let frame = 0;
  let targets = new Map();

  function preload() {
    if (assets) return;
    const stylesheet = document.createElement('link');
    stylesheet.rel = 'stylesheet';
    stylesheet.href = new URL('./touch-navigation.css', source.src).href;
    const renderer = document.createElement('script');
    renderer.src = new URL('./liquid-tabs.js', source.src).href;
    const load = node => new Promise((resolve, reject) => {
      node.addEventListener('load', resolve, { once: true });
      node.addEventListener('error', reject, { once: true });
      document.head.append(node);
    });
    assets = Promise.all([load(stylesheet), load(renderer)]).then(() => {
      ready = Boolean(customElements.get('freshy-liquid-tabs'));
      schedule();
    }).catch(() => {});
  }

  function clear() {
    if (bar) bar.hidden = true;
    delete document.body.dataset.freshyTouchNavActive;
    targets.clear();
  }

  function safeToShow() {
    if (app.drawer && document.querySelector(app.drawer)) return false;
    if ([...document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"], .swal2-container')].some(element => element.getClientRects().length)) return false;
    const focused = document.activeElement;
    const editing = focused?.matches('textarea, [contenteditable="true"], input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="range"])');
    return !editing || (window.visualViewport && window.innerHeight - window.visualViewport.height < 110);
  }

  function sync() {
    frame = 0;
    const shell = touchScreen.matches && (!app.enabled || app.enabled()) && document.querySelector(app.shell);
    if (!shell) return clear();

    const controls = [...shell.querySelectorAll(app.tabs)].filter(button => !button.disabled && !button.hidden);
    const active = controls.find(button => button.classList.contains('active') || button.getAttribute('aria-current') === 'page');
    const identify = app.identify ?? (button => button.textContent.trim());
    const items = [];
    const next = new Map();
    let current = '';
    for (const [id, label, icon, pages] of app.items) {
      const buttons = controls.filter(button => pages.includes(identify(button)));
      if (!buttons.length) continue;
      if (buttons.includes(active)) current = id;
      next.set(id, buttons.includes(active) ? active : buttons[0]);
      items.push([id, label, icon]);
    }
    if (items.length < 2) return clear();
    if (!ready) return preload();

    if (!bar) {
      bar = document.createElement('freshy-liquid-tabs');
      bar.id = 'freshy-touch-nav';
      bar.setAttribute('aria-label', app.ariaLabel);
      bar.addEventListener('freshy-tab-change', event => {
        if (!touchScreen.matches || bar.hidden) return;
        const button = targets.get(event.detail);
        if (!button?.isConnected || button.disabled) return;
        if (app.activate) app.activate(button);
        else button.click();
      });
    }
    targets = next;
    const itemValue = JSON.stringify(items);
    if (bar.getAttribute('items') !== itemValue) bar.setAttribute('items', itemValue);
    if (bar.getAttribute('current') !== current) bar.setAttribute('current', current);
    const hidden = !safeToShow();
    if (bar.hidden !== hidden) bar.hidden = hidden;
    if (!bar.isConnected) document.body.append(bar);
    if (document.body.dataset.freshyTouchNavActive !== target) document.body.dataset.freshyTouchNavActive = target;
  }

  function schedule() {
    if (touchScreen.matches && !frame) frame = requestAnimationFrame(sync);
  }

  const observer = new MutationObserver(schedule);
  function updateDevice() {
    observer.disconnect();
    if (touchScreen.matches) {
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'aria-current', 'open'] });
      document.addEventListener('focusin', schedule);
      document.addEventListener('focusout', schedule);
      window.visualViewport?.addEventListener('resize', schedule);
      schedule();
    } else {
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      clear();
    }
  }

  try {
    touchScreen.addEventListener('change', updateDevice);
  } catch {
    touchScreen.addListener(updateDevice);
  }
  updateDevice();
})();
