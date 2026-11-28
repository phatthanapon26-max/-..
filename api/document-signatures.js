'use strict';

const C = require('./_lib/core');

module.exports = async (req, res) => {
  C.noStore(res);
  res.setHeader('Referrer-Policy', 'no-referrer');
  try {
    const authorization = req.headers.authorization;
    if (!/^Bearer [A-Za-z0-9._-]+$/.test(authorization || '')) {
      throw new C.HttpError(401, 'กรุณาเข้าสู่ระบบ');
    }
    const query = req.query || {};
    const body = req.body || {};
    const operation = req.method === 'GET' ? (query.action || 'list') : body.action;
    const allowed = req.method === 'GET' ? ['list', 'detail', 'document'] : req.method === 'POST' ? ['assign', 'sign'] : [];
    if (!allowed.includes(operation)) throw new C.HttpError(405, 'คำขอไม่ถูกต้อง');
    const result = await C.json('/rest/v1/rpc/freshy_signatures', {
      method: 'POST',
      headers: { apikey: C.anon, Authorization: authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operation,
        target_id: (req.method === 'GET' ? query.id : body.id) || null,
        input: req.method === 'GET' ? { page: query.page, q: query.q } : body
      })
    });
    return res.json({ ok: true, ...result });
  } catch (error) {
    if (error.status === 404 && /freshy_signatures|schema cache/i.test(error.message)) {
      return C.fail(res, new C.HttpError(503, 'ฐานข้อมูลลงนามยังไม่ได้เปิดใช้งาน'));
    }
    return C.fail(res, error);
  }
};
