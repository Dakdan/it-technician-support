/* ==========================================================================
   pwa-update-guard.js : ป้องกันการอัปเดต PWA ระหว่างผู้ใช้กำลังแก้ไขข้อมูล
   IT UDH - Menu-based safe update coordinator
   ========================================================================== */
(function (window, document) {
  'use strict';
  if (window.PWAUpdateGuard) return;

  const CHANNEL = 'udh-pwa-update-guard';
  const TAB_REGISTRY_KEY = 'udh-pwa-update-tabs-v1';
  const tabId = 'tab-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  let dirty = false;
  let pendingWrites = 0;
  let channel = null;

  // Presence registry lets guarded tabs know which other guarded tabs should reply.
  // It cannot detect pages that have not loaded this guard; those pages must be integrated separately.
  function readTabRegistry() {
    try {
      const value = JSON.parse(localStorage.getItem(TAB_REGISTRY_KEY) || '{}');
      return value && typeof value === 'object' ? value : {};
    } catch (_) { return {}; }
  }

  function publishTabPresence() {
    try {
      const now = Date.now();
      const tabs = readTabRegistry();
      Object.keys(tabs).forEach(id => { if (!tabs[id] || now - tabs[id] > 7000) delete tabs[id]; });
      tabs[tabId] = now;
      localStorage.setItem(TAB_REGISTRY_KEY, JSON.stringify(tabs));
    } catch (err) {
      console.warn('[PWA Guard] Tab registry unavailable:', err);
    }
  }

  publishTabPresence();
  const presenceTimer = window.setInterval(publishTabPresence, 2500);
  window.addEventListener('pagehide', function () {
    window.clearInterval(presenceTimer);
    try {
      const tabs = readTabRegistry();
      delete tabs[tabId];
      localStorage.setItem(TAB_REGISTRY_KEY, JSON.stringify(tabs));
    } catch (_) {}
  });

  function state() {
    return { tabId, dirty, pendingWrites, safe: !dirty && pendingWrites === 0 };
  }

  function markDirty(reason) {
    dirty = true;
    window.dispatchEvent(new CustomEvent('pwa-guard-state', { detail: { ...state(), reason: reason || 'user-edit' } }));
  }

  function markClean(reason) {
    dirty = false;
    window.dispatchEvent(new CustomEvent('pwa-guard-state', { detail: { ...state(), reason: reason || 'explicit-clean' } }));
  }

  function beginWrite() {
    pendingWrites++;
    window.dispatchEvent(new CustomEvent('pwa-guard-state', { detail: state() }));
    let finished = false;
    return function finishWrite() {
      if (finished) return;
      finished = true;
      pendingWrites = Math.max(0, pendingWrites - 1);
      window.dispatchEvent(new CustomEvent('pwa-guard-state', { detail: state() }));
    };
  }

  if ('BroadcastChannel' in window) {
    channel = new BroadcastChannel(CHANNEL);
    channel.addEventListener('message', function (event) {
      const msg = event.data || {};
      if (msg.type === 'CHECK_TAB' && msg.requester !== tabId) {
        channel.postMessage({ type: 'TAB_STATE', requestId: msg.requestId, ...state() });
      }
    });
  }

  async function checkOtherTabs(timeoutMs) {
    if (!channel) return { safe: false, reason: 'broadcast-channel-unavailable', otherTabsChecked: 0 };
    publishTabPresence();
    const registry = readTabRegistry();
    const expectedPeers = Object.keys(registry).filter(id => id !== tabId && Date.now() - registry[id] <= 7000);
    const requestId = tabId + '-' + Date.now();
    const replies = [];
    const listener = function (event) {
      const msg = event.data || {};
      if (msg.type === 'TAB_STATE' && msg.requestId === requestId) replies.push(msg);
    };
    channel.addEventListener('message', listener);
    channel.postMessage({ type: 'CHECK_TAB', requestId, requester: tabId });
    await new Promise(resolve => setTimeout(resolve, timeoutMs || 900));
    channel.removeEventListener('message', listener);
    const repliedIds = new Set(replies.map(item => item.tabId));
    const missingPeer = expectedPeers.some(id => !repliedIds.has(id));
    const unsafe = replies.find(item => !item.safe);
    const ownUnsafe = dirty || pendingWrites > 0;
    return {
      safe: !ownUnsafe && !unsafe && !missingPeer,
      reason: ownUnsafe ? 'this-tab-has-unsaved-work'
        : unsafe ? 'another-tab-has-unsaved-work'
        : missingPeer ? 'another-tab-did-not-respond'
        : 'clear',
      otherTabsChecked: replies.length,
      expectedOtherTabs: expectedPeers.length
    };
  }

  document.addEventListener('input', function (event) {
    const el = event.target;
    if (!el || !el.matches || !el.matches('input, textarea, select')) return;
    if (el.disabled || el.readOnly || el.type === 'button' || el.type === 'submit' || el.type === 'search') return;
    markDirty('form-input');
  }, true);

  document.addEventListener('change', function (event) {
    const el = event.target;
    if (!el || !el.matches || !el.matches('input, textarea, select')) return;
    if (el.disabled || el.readOnly || el.type === 'button' || el.type === 'submit' || el.type === 'search') return;
    markDirty('form-change');
  }, true);

  window.addEventListener('beforeunload', function (event) {
    if (dirty || pendingWrites > 0) {
      event.preventDefault();
      event.returnValue = '';
    }
  });

  // Track only state-changing fetch requests. GET requests used for browsing do not block updates.
  if (typeof window.fetch === 'function') {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      if (method === 'GET' || method === 'HEAD') return nativeFetch(input, init);
      const finish = beginWrite();
      return nativeFetch(input, init).finally(finish);
    };
  }

  window.PWAUpdateGuard = {
    markDirty,
    markClean,
    beginWrite,
    getState: state,
    checkOtherTabs
  };
})(window, document);
