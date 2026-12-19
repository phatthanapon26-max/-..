'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');
const { loadAppScripts } = require('./test-support/app-scripts');

const read = path => readFileSync(__dirname + '/' + path);
const html = read('index.html').toString('utf8');
const installScript = read('freshy-app/install.js').toString('utf8');

test('the install manifest stays scoped to ACC and contains the correct PNG icons', () => {
  const { window } = new JSDOM(html);
  const link = window.document.querySelector('link[rel="manifest"]');
  const manifest = JSON.parse(read(link.getAttribute('href').slice(1)));
  assert.equal(manifest.lang, 'th');
  assert.equal(manifest.short_name, 'ระบบลูกหนี้');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.display, 'standalone');

  for (const [purpose, size] of [['any', 192], ['any', 512], ['maskable', 512]]) {
    const icon = manifest.icons.find(icon => icon.purpose === purpose && icon.sizes === size + 'x' + size);
    assert(icon);
    const png = read(icon.src.slice(1));
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }

  const touchIcon = window.document.querySelector('link[rel="apple-touch-icon"]');
  assert.equal(touchIcon.getAttribute('sizes'), '180x180');
  window.close();
});

test('there is no custom install button, and the browser keeps its native install behavior', () => {
  const { window } = new JSDOM(html, { url: 'https://acc.freshywater.in.th/', runScripts: 'outside-only' });
  window.eval(installScript);
  const prompt = new window.Event('beforeinstallprompt', { cancelable: true });
  assert(window.dispatchEvent(prompt));
  assert.equal(window.document.querySelector('[data-freshy-install], [data-install-app]'), null);
  window.close();
});

test('launching as an installed app without a session still opens the login screen', async () => {
  const { window } = new JSDOM(html, { url: 'https://acc.freshywater.in.th/', runScripts: 'outside-only' });
  window.FRESHY_CONFIG = {
    mode: 'supabase',
    supabaseUrl: 'https://fixture.supabase.co',
    supabaseKey: 'fixture',
  };
  window.supabase = {
    createClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }),
  };
  window.matchMedia = query => ({ matches: query === '(display-mode: standalone)', addEventListener() {} });
  window.setInterval = () => 0;
  window.scrollTo = () => {};
  loadAppScripts(window);
  window.eval(installScript);
  await new Promise(resolve => window.document.addEventListener('DOMContentLoaded', resolve, { once: true }));

  assert(!window.document.querySelector('#loginScreen').classList.contains('hidden'));
  assert(window.document.querySelector('#appShell').classList.contains('hidden'));
  assert.equal(window.document.querySelector('[data-freshy-install]'), null);
  window.close();
});

test('the service worker passes through server access decisions and gives a generic offline page', async () => {
  const origin = 'https://acc.freshywater.in.th';
  let onFetch;
  let online = true;
  const denied = new Response('', { status: 403 });
  runInNewContext(read('freshy-app-sw.js').toString('utf8'), {
    URL, Response,
    self: {
      location: { origin },
      addEventListener(name, listener) {
        if (name === 'fetch') onFetch = listener;
      },
    },
    async fetch() {
      if (!online) throw new Error('Offline');
      return denied;
    },
  });

  function navigate(url, mode = 'navigate') {
    let response;
    onFetch({ request: { url, mode }, respondWith(result) { response = result; } });
    return response;
  }

  assert.equal(await navigate(origin + '/document'), denied);
  assert.equal(navigate(origin + '/api/document', 'cors'), undefined);
  assert.equal(navigate('https://docs.freshywater.in.th/'), undefined);

  online = false;
  const response = await navigate(origin + '/document');
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.match(await response.text(), /เชื่อมต่อ Freshy Water ไม่ได้/);
});

test('duplicate notification opens ACC without putting customer names on the device', async () => {
  let onNotification, opened, message, focused=false, closed=false;
  const origin='https://acc.freshywater.in.th';
  const app={url:origin+'/',async focus(){focused=true;},postMessage(value){message=value;}};
  let windows=[app];
  runInNewContext(read('freshy-app-sw.js').toString('utf8'),{
    URL,self:{
      location:{origin},
      clients:{async matchAll(){return windows;},async openWindow(url){opened=url;}},
      addEventListener(name,listener){if(name==='notificationclick')onNotification=listener;},
    },
  });
  function click(tag){
    let result;
    onNotification({notification:{tag,close(){closed=true;}},waitUntil(work){result=work;}});
    return result;
  }
  assert.equal(click('other'),undefined);
  await click('freshy-acc-duplicates');
  assert(closed&&focused);
  assert.equal(message.type,'freshy-customer-reviews');
  assert.equal(opened,undefined);
  windows=[];
  await click('freshy-acc-duplicates');
  assert.equal(opened,'/?reviewCustomers=1');
});
