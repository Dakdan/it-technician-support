/* ==========================================================================
   pwa-update-guard.js : ป้องกันการอัปเดต PWA ระหว่างผู้ใช้กำลังแก้ไขข้อมูล
   IT UDH - Menu-based safe update coordinator
   ========================================================================== */
(function (window, document) {
  'use strict';
  if (window.PWAUpdateGuard) return;

  const CHANNEL = 'udh-pwa-update-guard';
  const tabId = 'tab-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  let dirty = false;
  let pendingWrites = 0;
  let channel = null;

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
    if (!channel) return { safe: !dirty && pendingWrites === 0, reason: 'broadcast-channel-unavailable' };
    const requestId = tabId + '-' + Date.now();
    const replies = [];
    const listener = function (event) {
      const msg = event.data || {};
      if (msg.type === 'TAB_STATE' && msg.requestId === requestId) replies.push(msg);
    };
    channel.addEventListener('message', listener);
    channel.postMessage({ type: 'CHECK_TAB', requestId, requester: tabId });
    await new Promise(resolve => setTimeout(resolve, timeoutMs || 700));
    channel.removeEventListener('message', listener);
    const unsafe = replies.find(item => !item.safe);
    return {
      safe: !dirty && pendingWrites === 0 && !unsafe,
      reason: dirty || pendingWrites ? 'this-tab-has-unsaved-work' : (unsafe ? 'another-tab-has-unsaved-work' : 'clear'),
      otherTabsChecked: replies.length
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
