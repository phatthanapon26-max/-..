'use strict';
const C = require('./_lib/core');
module.exports = async (req,res) => {
  C.noStore(res);
  try {
    if (req.method !== 'GET') throw new C.HttpError(405,'ใช้ GET');
    await C.authenticate(req,true);
    const hasService = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);
    return res.json({
      ok:true, documentStorage:true, fullBackup:hasService, staffMail:hasService,
      mailStorage:/^[0-9a-f]{64}$/i.test(process.env.FRESHY_MAIL_ENCRYPTION_KEY || ''),
      backgroundSchedule:hasService && Boolean(process.env.CRON_SECRET)
    });
  } catch (e) { return C.fail(res,e); }
};
