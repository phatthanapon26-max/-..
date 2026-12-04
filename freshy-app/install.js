(() => {
  if (window.top !== window || !window.isSecureContext || !('serviceWorker' in navigator)) return;

  // The browser exposes installation through its own menu.
  navigator.serviceWorker.getRegistration('/').then(registration => {
    if (!registration || registration.active?.scriptURL.endsWith('/freshy-app-sw.js')) {
      return navigator.serviceWorker.register('/freshy-app-sw.js');
    }
  }).catch(() => {});
})();
