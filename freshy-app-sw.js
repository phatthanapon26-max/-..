const unavailable = '<!doctype html><html lang="th"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Freshy Water</title><body><main><h1>เชื่อมต่อ Freshy Water ไม่ได้</h1><p>ตรวจสอบการเชื่อมต่ออินเทอร์เน็ต แล้วเปิดแอปอีกครั้ง</p><p><a href="/">กลับไปหน้าแรก</a></p></main></body></html>';

self.addEventListener('fetch', event => {
  if (event.request.mode !== 'navigate' || new URL(event.request.url).origin !== self.location.origin) return;

  event.respondWith(fetch(event.request).catch(() => new Response(unavailable, {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  })));
});

self.addEventListener('notificationclick', event => {
  if (event.notification.tag !== 'freshy-acc-duplicates') return;
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const app = windows.find(client => {
      const url = new URL(client.url);
      return url.origin === self.location.origin && url.pathname === '/';
    });
    if (app) {
      await app.focus();
      app.postMessage({ type: 'freshy-customer-reviews' });
      return;
    }
    await self.clients.openWindow('/?reviewCustomers=1');
  })());
});
