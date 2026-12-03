(() => {
  if (window.top !== window) return;

  const standalone = window.matchMedia('(display-mode: standalone)');
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let promptEvent;
  let installed = standalone.matches || navigator.standalone === true;
  let dialog;

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    promptEvent = event;
  });

  function hideButtons() {
    document.querySelectorAll('[data-freshy-install], [data-install-app]').forEach(button => {
      button.hidden = installed;
    });
  }

  window.addEventListener('appinstalled', () => {
    installed = true;
    promptEvent = undefined;
    hideButtons();
  });

  function initialize() {
    if (location.pathname === '/' || /^\/(?:index(?:\.html)?|login(?:\.html)?)$/.test(location.pathname)) {
      if (!document.querySelector('[data-freshy-install], [data-install-app]')) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'freshy-app-install';
        button.dataset.freshyInstall = '';
        button.setAttribute('aria-haspopup', 'dialog');
        button.textContent = 'ติดตั้งแอป';
        document.body.append(button);
      }
    }
    hideButtons();
    if ('serviceWorker' in navigator && window.isSecureContext) {
      navigator.serviceWorker.getRegistration('/').then(registration => {
        if (!registration || registration.active?.scriptURL.endsWith('/freshy-app-sw.js')) {
          return navigator.serviceWorker.register('/freshy-app-sw.js');
        }
      }).catch(() => {});
    }
  }

  document.addEventListener('click', async event => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest('[data-freshy-install], [data-install-app]');
    if (!button || installed || dialog) return;

    if (promptEvent) {
      const currentPrompt = promptEvent;
      promptEvent = undefined;
      try {
        await currentPrompt.prompt();
        return;
      } catch {
        // Use the browser menu instructions if the browser declined the prompt.
      }
    }

    dialog = document.createElement('dialog');
    dialog.className = 'freshy-app-help';
    dialog.setAttribute('aria-labelledby', 'freshy-app-help-title');
    const heading = document.createElement('h2');
    heading.id = 'freshy-app-help-title';
    heading.textContent = 'ติดตั้งลงหน้าจอหลัก';
    const instructions = document.createElement('p');
    instructions.textContent = apple
      ? 'เปิดหน้านี้ใน Safari แตะปุ่มแชร์ แล้วเลือก “เพิ่มไปยังหน้าจอโฮม” หากมีตัวเลือก “เปิดเป็นเว็บแอป” ให้เปิดไว้ก่อนแตะ “เพิ่ม”'
      : /Android/.test(navigator.userAgent)
        ? 'เปิดหน้านี้ใน Chrome แตะเมนู ⋮ แล้วเลือก “ติดตั้งแอป” หรือ “เพิ่มลงในหน้าจอหลัก”'
        : 'ใน Chrome ใช้ไอคอนติดตั้งที่แถบที่อยู่หรือเมนู ⋮ ใน Edge เปิดเมนู แอป แล้วเลือกติดตั้งไซต์นี้เป็นแอป บน Mac เปิด Safari แล้วเลือก ไฟล์ › เพิ่มไปยัง Dock';
    const form = document.createElement('form');
    form.method = 'dialog';
    const close = document.createElement('button');
    close.type = 'submit';
    close.textContent = 'ปิด';
    form.append(close);
    dialog.append(heading, instructions, form);
    document.body.append(dialog);
    dialog.addEventListener('close', () => {
      dialog.remove();
      dialog = undefined;
      button.focus();
    }, { once: true });
    dialog.showModal();
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize, { once: true });
  } else {
    initialize();
  }
})();
