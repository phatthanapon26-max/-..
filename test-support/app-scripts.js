'use strict';

const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

const root = resolve(__dirname, '..');
const fixtureScripts = new Set([
  'vendor/supabase.js',
  'deploy-config.js',
  'database-config.js',
  '/freshy-app/install.js',
]);

function loadAppScripts(window, { loadMain = true } = {}) {
  for (const script of window.document.querySelectorAll('script[src]')) {
    const source = script.getAttribute('src').split('?')[0];
    // Browser tests supply their own Supabase client and deployment settings.
    if (fixtureScripts.has(source)) continue;
    if (!loadMain && source === 'app.js') return;
    window.eval(readFileSync(resolve(root, source), 'utf8'));
  }
}

const previewDataKey = 'freshy_acc_original_preview_v1';

function seedPreviewSession(window, employeeId = 'emp_admin') {
  if (employeeId === 'emp_s1') window.history.replaceState(null, '', '?preview=staff');
  window.localStorage.setItem('freshy_acc_original_preview_session_v1', JSON.stringify({
    empId: employeeId,
    loginAt: new Date().toISOString(),
  }));
}

module.exports = { loadAppScripts, previewDataKey, seedPreviewSession };
