const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png' };

async function startServer() {
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    const file = path.resolve(root, '.' + pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); res.end('Not found'); return;
    }
    res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, url: 'http://127.0.0.1:' + server.address().port };
}

(async () => {
  const { server, url } = await startServer();
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    await context.addInitScript(() => {
      const storeKey = 'pwa-test-state';
      const state = JSON.parse(sessionStorage.getItem(storeKey) || '{"activated":false,"registerCalls":0,"messages":0,"reloads":0,"calls":[]}');
      sessionStorage.setItem(storeKey, JSON.stringify(state));

      const recordCall = (title, options) => {
        const current = JSON.parse(sessionStorage.getItem(storeKey));
        current.calls.push({ title, html: options && options.html || '', confirmButtonText: options && options.confirmButtonText || '' });
        sessionStorage.setItem(storeKey, JSON.stringify(current));
      };
      window.Swal = {
        fire: async (options) => {
          recordCall(options.title, options);
          if (options.title === 'มีการอัปเดตระบบใหม่') {
            return { isConfirmed: new URL(location.href).searchParams.get('decision') === 'confirm' };
          }
          return { isConfirmed: true };
        },
        getConfirmButton: () => null,
        getCancelButton: () => null
      };

      class FakeWorker {
        constructor() { this.state = 'installed'; this.listeners = {}; }
        addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
        postMessage(message) {
          if (message && message.type === 'ACTIVATE_UPDATE') {
            const current = JSON.parse(sessionStorage.getItem(storeKey));
            current.messages++;
            current.activated = true;
            sessionStorage.setItem(storeKey, JSON.stringify(current));
            fakeServiceWorker.controller = { scriptURL: location.origin + '/sw.js' };
            for (const fn of fakeServiceWorker.listeners.controllerchange || []) fn();
          }
        }
      }
      const waitingWorker = new FakeWorker();
      const registration = {
        get waiting() {
          return JSON.parse(sessionStorage.getItem(storeKey)).activated ? null : waitingWorker;
        },
        installing: null,
        scope: location.origin + '/',
        addEventListener() {},
        update: async () => {}
      };
      const fakeServiceWorker = {
        controller: null,
        listeners: {},
        register: async () => {
          const current = JSON.parse(sessionStorage.getItem(storeKey));
          current.registerCalls++;
          sessionStorage.setItem(storeKey, JSON.stringify(current));
          return registration;
        },
        addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
      };
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: fakeServiceWorker });
      addEventListener('beforeunload', () => {
        const current = JSON.parse(sessionStorage.getItem(storeKey));
        current.reloads++;
        sessionStorage.setItem(storeKey, JSON.stringify(current));
      });
    });

    // Case 1: user defers update. No activation message and no reload.
    const deferPage = await context.newPage();
    await deferPage.goto(url + '/tests/pwa-update/main_menu.html?decision=defer');
    await deferPage.waitForFunction(() => {
      const s = JSON.parse(sessionStorage.getItem('pwa-test-state'));
      return s.calls.some(c => c.title === 'มีการอัปเดตระบบใหม่');
    });
    let state = await deferPage.evaluate(() => JSON.parse(sessionStorage.getItem('pwa-test-state')));
    assert.equal(state.messages, 0, 'Deferring must not activate the waiting worker');
    assert.equal(state.reloads, 0, 'Deferring must not reload the page');
    await deferPage.close();

    // Case 2: explicit confirmation activates the worker, reloads Menu, and shows success.
    const confirmPage = await context.newPage();
    await confirmPage.goto(url + '/tests/pwa-update/main_menu.html?decision=confirm');
    await confirmPage.waitForFunction(() => {
      const s = JSON.parse(sessionStorage.getItem('pwa-test-state'));
      return s.calls.some(c => c.title === 'อัปเดตระบบเรียบร้อยแล้ว');
    }, { timeout: 10000 });
    state = await confirmPage.evaluate(() => JSON.parse(sessionStorage.getItem('pwa-test-state')));
    assert.equal(state.messages, 1, 'Confirmation must send exactly one activation message');
    assert.equal(state.activated, true, 'The waiting worker must be activated');
    assert.ok(state.reloads >= 1, 'The Menu page must reload after controllerchange');
    const success = state.calls.find(c => c.title === 'อัปเดตระบบเรียบร้อยแล้ว');
    assert.ok(success, 'A success confirmation must be displayed after reload');
    assert.match(success.html, /it_team_icon\.jpg/, 'Success modal must include the IT team icon');
    await confirmPage.close();

    // Case 3: non-menu pages must not register/check/activate updates.
    const otherPage = await context.newPage();
    await otherPage.goto(url + '/tests/pwa-update/other.html');
    const otherState = await otherPage.evaluate(() => JSON.parse(sessionStorage.getItem('pwa-test-state')));
    assert.equal(otherState.registerCalls, 0, 'The non-menu page must not register a Service Worker');
    assert.equal(otherState.messages, 0, 'The non-menu page must not activate an update');
    await otherPage.close();

    console.log('PASS: defer does not activate or reload');
    console.log('PASS: explicit confirmation activates, reloads Menu, and displays success modal with it_team_icon.jpg');
    console.log('PASS: non-menu page does not register or activate PWA updates');
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exit(1); });
