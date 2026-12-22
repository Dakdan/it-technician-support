/* ==========================================================================
   app-core.js : ตัวควบคุมข้อมูลกลาง (Global Data Store) & PWA Manager
   ========================================================================== */

// 📍 ฟังก์ชันเปิด Modal อย่างปลอดภัย (กำหนด Retry ไม่เกิน 10 ครั้ง ป้องกันลูปค้าง)
function openModalSafely(modalId, retryCount = 0) {
  const modalEl = document.getElementById(modalId);
  if (!modalEl) {
    console.warn(`⚠️ [AppCore] ไม่พบ Element Modal: #${modalId}`);
    return;
  }

  if (typeof bootstrap !== 'undefined' && bootstrap.Modal) {
    try {
      const modalInstance = bootstrap.Modal.getOrCreateInstance(modalEl);
      modalInstance.show();
    } catch (err) {
      console.error(`❌ [AppCore] เปิด Modal #${modalId} ล้มเหลว:`, err);
    }
  } else if (retryCount < 10) {
    // พยายามลองใหม่สูงสุด 10 ครั้ง (1 วินาที) หากยังไม่ได้จะยกเลิกทันที ป้องกันลูปค้าง
    setTimeout(() => openModalSafely(modalId, retryCount + 1), 100);
  } else {
    console.error(`❌ [AppCore] Bootstrap JS ยังไม่พร้อมใช้งาน ยกเลิกการเปิด #${modalId}`);
  }
}

const AppCore = {
  API_URL: 'https://script.google.com/macros/s/AKfycbxW9EpEUH8eHnPlVGphf6n7qU0ox-VGj33nwpDgJ9hByuPQpHW2-He9ErqO4F8XNWvFZA/exec',

  // เก็บค่า Master Data ฝั่ง Client (สำหรับแปลงค่าแบบ Offline)
  masters: {
    STATUS_MAP: {},
    PIORITY_MAP: {},
    SHIFT_MAP: {}
  },

  getGlobalAssets: async function (forceRefresh = false) {
    // 🟢 เช็กและเริ่มการทำงานของ IndexedDB อย่างปลอดภัย
    if (typeof idbApp !== 'undefined' && typeof idbApp.init === 'function') {
      try {
        await idbApp.init();
      } catch (e) {
        console.warn('⚠️ [AppCore] ไม่สามารถเริ่มต้น IndexedDB ได้:', e);
      }
    }

    if (!forceRefresh && typeof idbApp !== 'undefined' && typeof idbApp.getAllAssets === 'function') {
      try {
        const localData = await idbApp.getAllAssets();
        if (localData && localData.length > 0) {
          console.log('⚡ [AppCore] โหลดข้อมูลกลางจาก IndexedDB สำเร็จ');
          return localData;
        }
      } catch (e) {
        console.warn('⚠️ [AppCore] อ่านข้อมูลจาก IndexedDB ล้มเหลว:', e);
      }
    }

    try {
      console.log('🌐 [AppCore] กำลังดึงข้อมูลกลางล่าสุดจาก GAS API...');
      const response = await fetch(this.API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          mode: 'getAllData',
          forceRefresh: forceRefresh
        })
      });

      if (!response.ok) {
        throw new Error(`HTTP Error Status: ${response.status}`);
      }

      const result = await response.json();

      if (result && (result.status === 'success' || result.success) && Array.isArray(result.data)) {
        console.log(`✅ [AppCore] ดึงข้อมูลสำเร็จ ทั้งหมด ${result.totalCount || result.data.length} รายการ`);
        
        // 📥 บันทึกค่า Masters (ถ้ามีส่งมาจาก code.gs)
        if (result.masters) {
          this.masters = result.masters;
          console.log('📦 [AppCore] อัปเดต Master Data สำเร็จ');
        }

        if (typeof idbApp !== 'undefined' && typeof idbApp.saveAssets === 'function') {
          await idbApp.saveAssets(result.data).catch(err => console.warn('บันทึก IDB ล้มเหลว:', err));
        }
        return result.data;
      } else {
        throw new Error(result.message || 'โครงสร้างข้อมูลไม่ถูกต้อง');
      }
    } catch (error) {
      console.warn('⚠️ [AppCore] เรียก API ไม่สำเร็จ (เข้าสู่โหมด Offline):', error);
      if (typeof idbApp !== 'undefined' && typeof idbApp.getAllAssets === 'function') {
        try {
          return await idbApp.getAllAssets();
        } catch (e) {
          return [];
        }
      }
      return [];
    }
  },

  getAssetTypes: async function () {
    try {
      const response = await fetch(this.API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ mode: 'getAssetTypes' })
      });
      const result = await response.json();
      return result.success ? result.data : [];
    } catch (error) {
      console.error('❌ [AppCore] getAssetTypes Error:', error);
      return [];
    }
  },

  getDepartments: async function () {
    try {
      const response = await fetch(this.API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ mode: 'getDepartments' })
      });
      const result = await response.json();
      return result.success ? result.data : [];
    } catch (error) {
      console.error('❌ [AppCore] getDepartments Error:', error);
      return [];
    }
  }
};

/* ==========================================================================
   ส่วนการจัดการ Service Worker และ PWA Installation
   ========================================================================== */
let deferredPrompt = null;

// 1. ฟังก์ชันเช็กสถานะ PWA และประเภทอุปกรณ์
function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || 
         window.navigator.standalone === true || 
         document.referrer.includes('android-app://');
}

function isMobileDevice() {
  const ua = navigator.userAgent;
  const isTouchMac = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1; // สำหรับ iPadOS
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua) || isTouchMac;
}

function isIOS() {
  const ua = navigator.userAgent;
  const isTouchMac = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  return /iPad|iPhone|iPod/.test(ua) || isTouchMac;
}

// 2. ลงทะเบียน Service Worker และประสานการอัปเดตแบบปลอดภัย
// ให้หน้า main_menu.html เป็นศูนย์กลางตรวจสอบและยืนยันการอัปเดตเพียงหน้าเดียว
const isPwaUpdateMenu = /(?:^|\/)main_menu\.html$/i.test(window.location.pathname);

function installUpdateModalStyles() {
  if (document.getElementById('udh-pwa-update-modal-styles')) return;
  const style = document.createElement('style');
  style.id = 'udh-pwa-update-modal-styles';
  style.textContent = `
    .udh-update-popup { border-radius: 22px !important; padding: 1.65rem 1.5rem 1.35rem !important; width: min(92vw, 470px) !important; box-shadow: 0 22px 70px rgba(31, 41, 55, .22) !important; }
    .udh-update-title { color: #831843 !important; font-size: 1.35rem !important; font-weight: 800 !important; padding: 0 !important; }
    .udh-update-html { margin: 0 !important; color: #475569 !important; }
    .udh-update-actions { gap: 10px !important; width: 100% !important; margin: 1.25rem auto 0 !important; }
    .udh-update-confirm { border-radius: 12px !important; padding: 12px 22px !important; font-weight: 700 !important; box-shadow: 0 5px 14px rgba(190, 24, 93, .2) !important; }
    .udh-update-cancel { border-radius: 12px !important; padding: 12px 20px !important; font-weight: 600 !important; }
    .udh-update-badge { display:inline-flex; align-items:center; gap:7px; padding:6px 12px; border-radius:999px; background:#fdf2f8; color:#be185d; font-size:12px; font-weight:700; letter-spacing:.2px; }
    .udh-update-mark { width:68px; height:68px; margin:0 auto 14px; display:flex; align-items:center; justify-content:center; border-radius:20px; background:linear-gradient(145deg,#fce7f3,#fbcfe8); color:#be185d; box-shadow:inset 0 1px 0 rgba(255,255,255,.9),0 8px 20px rgba(190,24,93,.12); }
    .udh-update-panel { margin-top:17px; padding:13px 15px; text-align:left; border:1px solid #f1d5e5; border-radius:14px; background:#fff8fc; }
    .udh-update-panel-row { display:flex; gap:10px; align-items:flex-start; color:#475569; font-size:13px; line-height:1.55; }
    .udh-update-panel-row + .udh-update-panel-row { margin-top:9px; }
    .udh-update-dot { flex:0 0 7px; width:7px; height:7px; margin-top:6px; border-radius:50%; background:#db2777; }
    .udh-update-note { margin:13px 2px 0; color:#64748b; font-size:12px; line-height:1.55; }
    @media (max-width:480px) { .udh-update-popup { padding:1.35rem 1.1rem 1.1rem !important; } .udh-update-title { font-size:1.18rem !important; } .udh-update-actions { flex-direction:column-reverse !important; } .udh-update-actions button { width:100% !important; margin:0 !important; } }
  `;
  document.head.appendChild(style);
}

if ('serviceWorker' in navigator && isPwaUpdateMenu) {
  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js');

      // แสดงผลหลังหน้า Menu ถูกควบคุมด้วย Service Worker ใหม่แล้วเท่านั้น
      if (sessionStorage.getItem('udh-pwa-update-complete') === '1') {
        sessionStorage.removeItem('udh-pwa-update-complete');
        if (typeof Swal !== 'undefined') {
          installUpdateModalStyles();
          await Swal.fire({
            title: 'อัปเดตระบบเรียบร้อยแล้ว',
            html: `
              <div style="text-align:center">
                <img src="./it_team_icon.jpg" alt="ทีม IT โรงพยาบาลอุดรธานี" style="display:block;width:104px;height:104px;max-width:34vw;object-fit:contain;margin:0 auto 15px;border-radius:20px;background:#fff;padding:5px;box-shadow:0 8px 24px rgba(31,41,55,.14);border:1px solid #f1d5e5">
                <div style="display:inline-flex;align-items:center;gap:7px;padding:6px 12px;border-radius:999px;background:#ecfdf5;color:#047857;font-size:12px;font-weight:700">● ติดตั้งเวอร์ชันใหม่แล้ว</div>
                <p style="margin:14px 0 0;color:#475569;font-size:14px;line-height:1.7">ระบบ IT Technician Support พร้อมใช้งานในเวอร์ชันล่าสุดแล้ว</p>
              </div>`,
            icon: 'success',
            confirmButtonText: 'เริ่มใช้งาน',
            confirmButtonColor: '#be185d',
            allowOutsideClick: false,
            customClass: { popup: 'udh-update-popup', title: 'udh-update-title', htmlContainer: 'udh-update-html', confirmButton: 'udh-update-confirm' }
          });
        }
      }

      console.log('⚡ [PWA] ServiceWorker registered from Menu:', reg.scope);

      const offerUpdate = async () => {
        if (!reg.waiting || window.__pwaUpdatePromptOpen) return;
        if (typeof Swal === 'undefined') {
          console.error('[PWA] Update is waiting but SweetAlert2 is unavailable.');
          return;
        }

        window.__pwaUpdatePromptOpen = true;
        installUpdateModalStyles();
        let result;
        try {
          result = await Swal.fire({
            title: 'มีการอัปเดตระบบใหม่',
            html: `
              <div style="text-align:center">
                <div style="width:100%;display:flex;justify-content:center;margin:0 auto 14px">
                  <img src="./it_team_icon.jpg" alt="ทีม IT โรงพยาบาลอุดรธานี" style="display:block;width:112px;height:112px;max-width:34vw;object-fit:contain;border-radius:22px;background:#fff;padding:5px;box-shadow:0 8px 24px rgba(31,41,55,.14);border:1px solid #f1d5e5">
                </div>
                <div class="udh-update-mark" aria-hidden="true">
                  <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M20 7v5h-5"/><path d="M4 17v-5h5"/><path d="M5.6 9A7 7 0 0 1 17.3 6.7L20 12M4 12l2.7 5.3A7 7 0 0 0 18.4 15"/>
                  </svg>
                </div>
                <div class="udh-update-badge">● พร้อมติดตั้งเวอร์ชันใหม่</div>
                <p style="margin:13px 0 0;font-size:14px;line-height:1.65;color:#475569">
                  มีการปรับปรุงระบบ IT Technician Support พร้อมใช้งาน
                  คุณสามารถเลือกติดตั้งตอนนี้หรือใช้งานเวอร์ชันปัจจุบันต่อไปก่อน
                </p>
                <div class="udh-update-panel">
                  <div class="udh-update-panel-row"><span class="udh-update-dot"></span><span><b>ติดตั้งเมื่อยืนยัน</b><br>ระบบจะเริ่มอัปเดตหลังจากคุณกดปุ่มยืนยันเท่านั้น</span></div>
                  <div class="udh-update-panel-row"><span class="udh-update-dot"></span><span><b>ไม่รบกวนหน้าทำงาน</b><br>จะไม่สั่งรีโหลดหน้าทำงานอื่นโดยอัตโนมัติ</span></div>
                </div>
                <p class="udh-update-note">แนะนำให้บันทึกงานและตรวจสอบว่าไม่มีรายการค้างก่อนเลือกอัปเดต</p>
              </div>`,
            showCancelButton: true,
            confirmButtonText: 'อัปเดตระบบตอนนี้',
            cancelButtonText: 'ไว้ภายหลัง',
            reverseButtons: true,
            focusCancel: true,
            allowOutsideClick: false,
            allowEscapeKey: true,
            buttonsStyling: false,
            customClass: {
              popup: 'udh-update-popup',
              title: 'udh-update-title',
              htmlContainer: 'udh-update-html',
              actions: 'udh-update-actions',
              confirmButton: 'udh-update-confirm',
              cancelButton: 'udh-update-cancel'
            },
            didOpen: () => {
              const confirm = Swal.getConfirmButton();
              const cancel = Swal.getCancelButton();
              if (confirm) { confirm.style.background = 'linear-gradient(135deg,#db2777,#9d174d)'; confirm.style.color = '#fff'; }
              if (cancel) { cancel.style.background = '#f1f5f9'; cancel.style.color = '#334155'; }
            }
          });
        } finally {
          window.__pwaUpdatePromptOpen = false;
        }

        if (!result || !result.isConfirmed || !reg.waiting) return;

        let reloading = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (reloading) return;
          reloading = true;
          sessionStorage.setItem('udh-pwa-update-complete', '1');
          window.location.reload();
        }, { once: true });

        reg.waiting.postMessage({ type: 'ACTIVATE_UPDATE' });
      };

      // ผูก listener ก่อนสั่งตรวจเวอร์ชัน และเฝ้าดู worker ที่เริ่มติดตั้งไปแล้วด้วย
      const watchedWorkers = new WeakSet();
      const watchInstallingWorker = (worker) => {
        if (!worker || watchedWorkers.has(worker)) return;
        watchedWorkers.add(worker);
        const checkInstalled = () => {
          if (worker.state === 'installed' && navigator.serviceWorker.controller) {
            offerUpdate();
          }
        };
        worker.addEventListener('statechange', checkInstalled);
        checkInstalled();
      };

      reg.addEventListener('updatefound', () => watchInstallingWorker(reg.installing));
      watchInstallingWorker(reg.installing);

      // ตรวจ waiting ซ้ำหลัง register และหลัง update() เพื่อไม่พลาด worker ที่ติดตั้งเสร็จเร็ว
      if (reg.waiting && navigator.serviceWorker.controller) offerUpdate();

      try {
        await reg.update();
      } catch (updateError) {
        console.warn('[PWA] Update check failed:', updateError);
      }

      if (reg.waiting && navigator.serviceWorker.controller) offerUpdate();
    } catch (err) {
      console.error('❌ [PWA] ServiceWorker registration failed:', err);
    }
  });
}

// 3. ตัวควบคุมการแสดงผลปุ่มติดตั้ง และ PWA Banner
function setupInstallButton() {
  try {
    const installBtn = document.getElementById('installAppBtn');
    const bannerContainer = document.getElementById('pwaInstallBanner');
    const closeBtn = document.getElementById('closeBannerBtn');

    // ถ้าอยู่ในโหมด Standalone แล้ว ให้ซ่อน Banner ทั้งหมด
    if (isStandalone()) {
      if (bannerContainer) bannerContainer.classList.add('d-none');
      if (installBtn) installBtn.style.display = 'none';
      return;
    }

    // ผูกการทำงานปุ่มปิดแบนเนอร์
    if (closeBtn && bannerContainer) {
      closeBtn.onclick = () => {
        bannerContainer.classList.add('d-none');
      };
    }

    // แสดง Banner/ปุ่ม หากเป็นมือถือ หรือเปิดรับ Prompt
    if (isMobileDevice() || deferredPrompt) {
      if (bannerContainer) bannerContainer.classList.remove('d-none');
      if (installBtn) installBtn.style.display = 'inline-block';

      if (installBtn) {
        installBtn.onclick = async () => {
          // 🅰️ กรณี iOS (Safari)
          if (isIOS()) {
            if (typeof Swal !== 'undefined') {
              Swal.fire({
                title: 'วิธีติดตั้งบน iPhone / iPad',
                html: `<div style="text-align:left; font-size:0.95rem; line-height:1.7;">
                       1. เปิดด้วยเบราว์เซอร์ <b>Safari</b><br>
                       2. กดปุ่ม <b>แชร์ (Share)</b> ⎋ ด้านล่าง<br>
                       3. เลือก <b>"เพิ่มไปยังหน้าจอโฮม" (Add to Home Screen)</b>
                      </div>`,
                icon: 'info',
                confirmButtonColor: '#d63384'
              });
            } else {
              alert('วิธีติดตั้งบน iOS:\n1. เปิดด้วย Safari\n2. กดปุ่ม Share ⎋\n3. เลือก "เพิ่มไปยังหน้าจอโฮม"');
            }
            return;
          }

          // 🅱️ กรณี Android / Desktop
          if (deferredPrompt) {
            deferredPrompt.prompt();
            const choice = await deferredPrompt.userChoice;
            if (choice.outcome === 'accepted') {
              if (bannerContainer) bannerContainer.classList.add('d-none');
              installBtn.style.display = 'none';
            }
            deferredPrompt = null;
          } else {
            if (typeof Swal !== 'undefined') {
              Swal.fire({
                title: 'วิธีติดตั้งบน Android',
                html: `<div style="text-align:left; font-size:0.95rem; line-height:1.7;">
                       1. กดปุ่ม <b>เมนู (จุด 3 จุด ⋮)</b> มุมขวาบนของ Chrome<br>
                       2. เลือก <b>"ติดตั้งแอป" (Install app)</b> หรือ <b>"เพิ่มลงในหน้าจอหลัก"</b>
                      </div>`,
                icon: 'info',
                confirmButtonColor: '#d63384'
              });
            } else {
              alert('วิธีติดตั้งบน Android:\nกดเมนู จุด 3 จุด (⋮) มุมขวาบน -> เลือก "ติดตั้งแอป" หรือ "เพิ่มลงในหน้าจอหลัก"');
            }
          }
        };
      }
    } else {
      if (bannerContainer) bannerContainer.classList.add('d-none');
      if (installBtn) installBtn.style.display = 'none';
    }
  } catch (err) {
    console.error('❌ [PWA] setupInstallButton Error:', err);
  }
}

// 4. Event Listeners ตรวจจับการติดตั้ง PWA
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  console.log('📱 [PWA] พร้อมสำหรับการติดตั้ง');
  setupInstallButton();
});

window.addEventListener('appinstalled', () => {
  console.log('🎉 [PWA] ติดตั้งแอปเรียบร้อยแล้ว');
  deferredPrompt = null;
  const bannerContainer = document.getElementById('pwaInstallBanner');
  const installBtn = document.getElementById('installAppBtn');
  if (bannerContainer) bannerContainer.classList.add('d-none');
  if (installBtn) installBtn.style.display = 'none';
});

// 5. สั่งรันเมื่อ DOM พร้อมทำงาน
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', setupInstallButton);
} else {
  setupInstallButton();
}
