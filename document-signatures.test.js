'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');
const { JSDOM } = require('jsdom');

async function verifyApi() {
  const handler = require('./api/document');
  const core = require('./api/_lib/core');
  const original = core.json;
  let forwarded;
  core.json = async (path, options) => {
    forwarded = { path, authorization: options.headers.Authorization, ...JSON.parse(options.body) };
    return { records: [] };
  };
  const call = async (method, authorization, query, body) => {
    const res = { code: 200, setHeader() {}, status(code) { this.code = code; return this; },
      json(payload) { return { code: this.code, payload }; } };
    return handler({ method, headers: { authorization }, query: { signatures: '1', ...query }, body }, res);
  };
  try {
    assert.equal((await call('GET')).code, 401);
    assert.equal(forwarded, undefined);
    assert.equal((await call('GET','Bearer valid-token',{ action:'assign' })).code, 405);
    assert.equal((await call('GET','Bearer valid-token',{ page:'2',q:'FWD' })).code, 200);
    assert.deepEqual(forwarded,{ path:'/rest/v1/rpc/freshy_signatures', authorization:'Bearer valid-token',
      operation:'list', target_id:null, input:{ page:'2',q:'FWD' } });
  } finally {
    core.json = original;
  }
}

async function verify() {
  const db = new PGlite();
  const migration = readFileSync('supabase/migrations/20261128143500_document_signatures.sql', 'utf8');
  const id = 'a'.repeat(64);
  const id2 = 'b'.repeat(64);
  const users = [
    ['admin', 'พัฒนพงศ์', 'admin'],
    ['other-admin', 'ผู้ดูแลสำรอง', 'admin'],
    ['driver', 'พนักงานรอบส่งน้ำ', 'staff'],
    ['other-driver', 'พนักงานสำรอง', 'staff']
  ];
  const userId = index => '00000000-0000-0000-0000-' + String(index + 1).padStart(12, '0');
  const roster = users.map(([id, name, role]) => ({ id, name, role, email: id + '@fixture.test' }));

  await db.exec(`create role anon; create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('test.uid',true),'')::uuid$$;`);
  for (const [index, user] of roster.entries()) {
    await db.query('insert into auth.users values($1,$2,now())', [userId(index), user.email]);
  }
  await db.exec(readFileSync('database.sql', 'utf8').replace('phatthanapon26@gmail.com', roster[0].email));
  await db.exec(migration);
  await db.exec(migration);
  const store = (key, value) => db.query(
    'insert into public.freshy_store(key,value) values($1,$2::jsonb) on conflict(key) do update set value=excluded.value',
    [key, JSON.stringify(value)]
  );
  const login = async index => {
    await db.exec('reset role');
    await db.query("select set_config('test.uid',$1,false)", [userId(index)]);
    await db.exec('set role authenticated');
  };
  const call = async (action, doc = id, input = {}) => (await db.query(
    'select public.freshy_signatures($1,$2,$3::jsonb) as result',
    [action, doc, JSON.stringify(input)]
  )).rows[0].result;
  const doc = { schema: 1, docNo: 'FWD-TEST', title: 'รายงานทดสอบ', tables: [], signatures: [] };
  await store('employees', roster);
  await store('sentEmails', [{ id: 'document:' + id, type: 'document', document: doc }]);
  await store('document:' + id2, { ...doc, docNo: 'FWD-DIRECT' });

  await db.exec('set role anon');
  await assert.rejects(call('list', null), /permission denied/);
  await login(0);
  await assert.rejects(db.query('select * from public.freshy_signature_events'), /permission denied/);
  assert.deepEqual((await call('list', null)).records, []);
  const assignment = { preparerId: 'admin', deliveryId: 'driver', reason: 'รอบปกติ' };
  await assert.rejects(call('assign', id, { ...assignment, reason: '   ' }), /กรอกเหตุผล/);
  await assert.rejects(call('assign', id, { ...assignment, deliveryId: 'other-admin' }), /คนละบัญชี/);
  await call('assign', id, assignment);
  await call('assign', id, assignment);
  await call('assign', id2, { ...assignment, preparerId: 'other-admin' });
  const item = await call('detail');
  assert.equal(item.events.length, 1);
  assert.equal((await call('list', null, { q: 'fwd-test' })).records.length, 1);
  assert.match(item.hash, /^[a-f0-9]{64}$/);
  const strokes = [[[102, 87], [180, 250], [372, 115]], [[450, 250], [460, 200]]];
  const sign = { hash: item.hash, assignmentId: item.assignmentId, confirmed: true, strokes };
  await login(2);
  assert.equal((await call('detail')).slot, 'delivery');
  await assert.rejects(call('assign', id, assignment), /เฉพาะผู้ดูแล/);
  await assert.rejects(call('sign', id, sign), /รอผู้จัดทำ/);
  await login(3);
  assert.deepEqual((await call('list', null)).records, []);
  await assert.rejects(call('document'), /ไม่มีสิทธิ์/);
  await login(1);
  await assert.rejects(call('sign', id, sign), /เฉพาะบัญชี/);
  await login(0);
  await assert.rejects(call('sign', id, { ...sign, hash: 'stale' }), /ฉบับล่าสุด/);
  await assert.rejects(call('sign', id, { ...sign, confirmed: false }), /ยืนยัน/);
  await assert.rejects(call('sign', id, { ...sign, strokes: [[[0, -1], [0, 9]]] }), /พิกัด/);
  await assert.rejects(call('sign', id, { ...sign, strokes: [[[1, 1]]] }), /เขียนลายมือชื่อ/);
  await call('sign', id, sign);
  assert.equal((await call('sign', id, sign)).alreadySigned, true);
  await assert.rejects(call('assign', id, { ...assignment, preparerId: 'other-admin', assignmentId: item.assignmentId }), /เปลี่ยนตัวไม่ได้/);
  await call('assign', id, { ...assignment, deliveryId: 'other-driver', assignmentId: item.assignmentId, reason: 'แทนรอบเดิม' });

  await login(2);
  await assert.rejects(call('document'), /ไม่มีสิทธิ์/);
  await login(3);
  const delegated = await call('detail');
  assert.equal(delegated.slot, 'delivery');
  await assert.rejects(call('sign', id, sign), /ฉบับล่าสุด/);
  await call('sign', id, { ...sign, assignmentId: delegated.assignmentId });
  const history = await call('detail');
  assert.deepEqual(history.events.map(event => event.type), ['assigned', 'signed', 'assigned', 'signed']);
  assert.equal(history.events[2].details.reason, 'แทนรอบเดิม');
  assert(!('strokes' in history.events.at(-1).details));

  await db.exec('reset role');
  await store('sentEmails', []);
  await login(3);
  const signed = await call('document');
  assert.deepEqual(signed.document, doc);
  assert.deepEqual(signed.signing.signatures.map(entry => entry.slot), ['preparer', 'delivery']);
  assert.equal(signed.signing.signatures[1].name, roster[3].name);
  assert.equal((await call('list', null)).records[0].signed, 2);
  await db.close();

  const { window } = new JSDOM('<article><div class="sign-row">old</div></article><canvas width="1000" height="400"></canvas>', { runScripts: 'outside-only' });
  window.eval(readFileSync('document-signatures.js', 'utf8'));
  for (const pointerType of ['touch', 'pen', 'mouse']) {
    const canvas = window.document.querySelector('canvas');
    canvas.getContext = () => Object.fromEntries(['clearRect', 'beginPath', 'moveTo', 'lineTo', 'stroke'].map(name => [name, () => {}]));
    canvas.setPointerCapture = () => {};
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 500, height: 200 });
    let enabled = false;
    const pad = window.FreshySignatures.drawing(canvas, ink => { enabled = ink; });
    for (const [type, clientX, clientY] of [['pointerdown', 90, 80], ['pointermove', 120, 135], ['pointerup', 120, 135]]) {
      canvas.dispatchEvent(Object.assign(new window.Event(type), { button: 0, pointerId: 1, clientX, clientY, pointerType }));
    }
    assert.equal(enabled, true);
    assert.equal(JSON.stringify(pad.strokes()), '[[[180,160],[240,270]]]');
    pad.undo();
    assert.equal(enabled, false);
  }
  const paper = window.document.querySelector('article');
  window.FreshySignatures.paintSignatures(window.document, paper, signed.signing);
  assert.equal(paper.querySelectorAll('svg').length, 2);
  assert(!paper.textContent.includes('old'));
  window.close();
}

verifyApi().then(verify).then(() => console.log('Passed ACC signature assignment, access, order, individual drawings, version checks, and saved evidence.'))
  .catch(error => { console.error(error); process.exitCode = 1; });
