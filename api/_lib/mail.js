'use strict';
const crypto = require('node:crypto');
const nodemailer = require('nodemailer');
const C = require('./core');
const F = require('../../features');

const encryptedPrefix = 'fwmail:v1:';
const zohoHosts = new Set(['smtp.zoho.com', 'smtppro.zoho.com']);

function checked(fn) {
  try { return fn(); }
  catch (err) { if (err instanceof C.HttpError) throw err; throw new C.HttpError(400, err.message); }
}
function recipientList(value) {
  return checked(() => F.mailRecipients(value));
}

function mailKey() {
  const key = process.env.FRESHY_MAIL_ENCRYPTION_KEY || '';
  if (!/^[0-9a-f]{64}$/i.test(key)) {
    throw new C.HttpError(409, 'เซิร์ฟเวอร์ยังไม่พร้อมจัดเก็บรหัสอีเมล โปรดแจ้งผู้ดูแลระบบ');
  }
  return Buffer.from(key, 'hex');
}

// Bind opaque credentials to the account and destination, including SMTP host and port.
function context(account) {
  return Buffer.from(JSON.stringify([account.provider, account.host, account.port, account.user, account.from]));
}
function seal(account, password) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', mailKey(), iv);
  cipher.setAAD(context(account));
  const encrypted = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  return encryptedPrefix + Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}
function unseal(account, value) {
  if (!value.startsWith(encryptedPrefix)) return value; // Original installations.
  const key = mailKey();
  try {
    const raw = Buffer.from(value.slice(encryptedPrefix.length), 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    decipher.setAAD(context(account));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    throw new C.HttpError(409, 'รหัสเดิมไม่ตรงกับบัญชีหรือเซิร์ฟเวอร์นี้ กรุณากรอกรหัสใหม่');
  }
}

function accountFor(em) {
  const provider = em.provider || 'resend';
  if (provider === 'resend') {
    return {provider, host:'smtp.resend.com', port:465, user:'resend', from:em.fromEmail || process.env.MAIL_FROM};
  }
  if (!['gmail','smtp'].includes(provider)) throw new C.HttpError(400, 'เลือกผู้ให้บริการอีเมลให้ถูกต้อง');
  const gmail = provider === 'gmail';
  const user = String(em.smtpUser || em.fromEmail || process.env.SMTP_USER || '').trim();
  const host = gmail ? 'smtp.gmail.com' : String(em.smtpHost || process.env.SMTP_HOST || '').trim().toLowerCase();
  const port = gmail ? 465 : Number(em.smtpPort || process.env.SMTP_PORT || 587);
  return {provider, host, port, user, from:gmail ? user : em.fromEmail || user};
}
function savedPassword(em, account) {
  let stored;
  if (account.provider === 'gmail') stored = em.smtpPass || process.env.GMAIL_APP_PASSWORD;
  else if (account.provider === 'resend') stored = em.apiKey || process.env.RESEND_API_KEY;
  else {
    const serverHost = String(process.env.SMTP_HOST || '').toLowerCase();
    stored = em.smtpPass || em.apiKey || (serverHost && account.host === serverHost ? process.env.SMTP_PASSWORD : '');
  }
  if (!stored || typeof stored !== 'string') throw new C.HttpError(400, 'กรอกรหัสส่งอีเมลจากผู้ให้บริการก่อน');
  const value = unseal(account, stored);
  if (account.provider === 'gmail') return checked(() => F.mailPassword('gmail', value));
  return value;
}
function smtpTransport(account, password) {
  const {host, port, user} = account;
  if (!host || !user || !password) throw new C.HttpError(400, 'กรอกเซิร์ฟเวอร์ บัญชี และรหัสส่งอีเมลให้ครบ');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new C.HttpError(400, 'พอร์ต SMTP ไม่ถูกต้อง');
  return nodemailer.createTransport({
    host, port, secure:port === 465, requireTLS:port !== 465, forceAuth:true,
    auth:{user, pass:password}, connectionTimeout:7000, greetingTimeout:7000, socketTimeout:12000,
    disableFileAccess:true, disableUrlAccess:true
  });
}

// Called only by an authenticated administrator. Never send a test message.
async function verifySettings(current, draft, password) {
  const profile = checked(() => F.mailProfile(draft));
  const account = accountFor(profile);
  if (profile.provider === 'smtp' && !zohoHosts.has(account.host) &&
      account.host !== String(process.env.SMTP_HOST || '').trim().toLowerCase()) {
    throw new C.HttpError(400, 'เซิร์ฟเวอร์ SMTP นี้ยังไม่ได้รับอนุญาต ให้ผู้ดูแลกำหนดชื่อเซิร์ฟเวอร์ใน SMTP_HOST ก่อน');
  }
  const fresh = password !== undefined && password !== '';
  let pass;
  if (fresh) {
    pass = checked(() => F.mailPassword(profile.provider, password));
    mailKey(); // Verify local configuration before contacting a provider.
  } else {
    if (!context(accountFor(current)).equals(context(account))) {
      throw new C.HttpError(409, 'เมื่อเปลี่ยนบัญชีหรือผู้ให้บริการ กรุณากรอกรหัสใหม่');
    }
    pass = checked(() => F.mailPassword(profile.provider, savedPassword(current, account)));
  }
  const transport = smtpTransport(account, pass);
  try {
    if (!await transport.verify()) throw Error('SMTP verification failed');
  } catch (err) {
    throw new C.HttpError(422, err.code === 'EAUTH'
      ? 'ยืนยันบัญชีไม่สำเร็จ ตรวจอีเมลผู้ส่งและรหัสที่ออกโดยผู้ให้บริการ'
      : 'เชื่อมต่อบริการอีเมลไม่ได้ ตรวจเซิร์ฟเวอร์และพอร์ต แล้วลองอีกครั้ง');
  } finally {
    transport.close();
  }
  return {verified:true, ...(fresh ? {sealed:seal(account, pass)} : {})};
}

async function send(em, {to, subject, html, attachments = [], idempotencyKey}) {
  const recipients = recipientList(to);
  const account = accountFor(em);
  const password = savedPassword(em, account);
  const {from} = account;
  if (!from) throw new C.HttpError(400, 'กำหนดอีเมลผู้ส่งก่อน');
  if (account.provider !== 'resend') {
    const transport = smtpTransport(account, password);
    try {
      const result = await transport.sendMail({from, to:recipients, subject, html, attachments});
      if (result.rejected?.length || result.accepted?.length !== recipients.length) {
        throw new C.HttpError(502, 'ผู้ให้บริการไม่รับอีเมลครบทุกผู้รับ');
      }
      return {id:result.messageId};
    } catch (err) {
      if (err instanceof C.HttpError) throw err;
      throw new C.HttpError(422, err.code === 'EAUTH' ? 'ยืนยันบัญชีอีเมลไม่สำเร็จ' : 'ส่งอีเมลผ่าน SMTP ไม่สำเร็จ');
    } finally {
      transport.close();
    }
  }
  const response = await fetch('https://api.resend.com/emails', {
    method:'POST', redirect:'error',
    headers:{Authorization:'Bearer '+password, 'Content-Type':'application/json', ...(idempotencyKey ? {'Idempotency-Key':idempotencyKey} : {})},
    body:JSON.stringify({from, to:recipients, subject, html, attachments:attachments.map(a=>({filename:a.filename, content:a.content.toString('base64')}))}),
    signal:AbortSignal.timeout(18000)
  });
  const data = await response.json().catch(()=>null);
  if (!response.ok || !data?.id) throw new C.HttpError(422, 'Resend ไม่ยืนยันรับอีเมล ตรวจคีย์และโดเมนผู้ส่ง');
  return {id:data.id};
}
module.exports = {send, recipientList, verifySettings};
