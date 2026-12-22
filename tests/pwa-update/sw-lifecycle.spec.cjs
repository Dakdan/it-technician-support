const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const source = fs.readFileSync(path.resolve(__dirname, '../../sw.js'), 'utf8');
const listeners = {};
let skipWaitingCalls = 0;
let claimCalls = 0;
const deleted = [];
const added = [];
const cacheNames = ['it-udh-pwa-v5', 'it-udh-pwa-v6', 'another-app-cache'];

const cache = {
  add: async (url) => { added.push(url); },
  put: async () => {}
};
const context = {
  self: {
    addEventListener: (name, fn) => { listeners[name] = fn; },
    skipWaiting: async () => { skipWaitingCalls++; },
    clients: { claim: async () => { claimCalls++; } }
  },
  caches: {
    open: async () => cache,
    keys: async () => cacheNames,
    delete: async (name) => { deleted.push(name); return true; },
    match: async () => undefined
  },
  console,
  fetch: async () => ({ status: 200, type: 'basic', clone() { return this; } })
};
vm.runInNewContext(source, context, { filename: 'sw.js' });

(async () => {
  // Installation must cache the app shell but must never force activation.
  let installPromise;
  listeners.install({ waitUntil: (promise) => { installPromise = promise; } });
  await installPromise;
  assert.equal(skipWaitingCalls, 0, 'install must not call skipWaiting automatically');
  assert.ok(added.includes('./main_menu.html'), 'install must precache the Menu');
  assert.ok(added.includes('./it_team_icon.jpg'), 'install must precache the IT team icon');

  // Unknown messages must not activate the waiting worker.
  listeners.message({ data: { type: 'UNRELATED_MESSAGE' } });
  assert.equal(skipWaitingCalls, 0, 'unrecognized messages must not activate the worker');

  // Only the explicit user-confirmation message may request activation.
  listeners.message({ data: { type: 'ACTIVATE_UPDATE' } });
  assert.equal(skipWaitingCalls, 1, 'explicit ACTIVATE_UPDATE must call skipWaiting once');

  // Activation may delete only old caches owned by this application.
  let activatePromise;
  listeners.activate({ waitUntil: (promise) => { activatePromise = promise; } });
  await activatePromise;
  assert.deepEqual(deleted, ['it-udh-pwa-v5'], 'activation must preserve current and unrelated caches');
  assert.equal(claimCalls, 1, 'activated worker must claim its clients');

  console.log('PASS: Service Worker install does not auto-activate');
  console.log('PASS: only ACTIVATE_UPDATE requests skipWaiting');
  console.log('PASS: activation deletes only the previous IT-UDH cache and claims clients');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
