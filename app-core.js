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
if ('serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js');
      console.log('⚡ [PWA] ServiceWorker registered:', reg.scope);

      const offerUpdate = async () => {
        if (!reg.waiting || window.__pwaUpdatePromptOpen) return;
        if (typeof Swal === 'undefined') {
          console.warn('[PWA] Update is waiting; SweetAlert2 is unavailable.');
          return;
        }
        window.__pwaUpdatePromptOpen = true;
        const result = await Swal.fire({
          title: 'มีเวอร์ชันใหม่พร้อมใช้งาน',
          text: 'ระบบจะตรวจสอบแท็บอื่นก่อนอัปเดต เพื่อป้องกันข้อมูลที่กำลังกรอกสูญหาย',
          icon: 'info',
          showCancelButton: true,
          confirmButtonText: 'ตรวจสอบและอัปเดต',
          cancelButtonText: 'อัปเดตภายหลัง',
          confirmButtonColor: '#d63384'
        });
        window.__pwaUpdatePromptOpen = false;
        if (!result.isConfirmed) return;

        const guard = window.PWAUpdateGuard;
        if (!guard) {
          await Swal.fire('ยังไม่พร้อมอัปเดต', 'ไม่พบตัวป้องกันข้อมูลสูญหาย กรุณาอัปเดตภายหลัง', 'warning');
          return;
        }
        const check = await guard.checkOtherTabs(900);
        if (!check.safe) {
          await Swal.fire({
            title: 'ยังไม่สามารถอัปเดตได้',
            text: check.reason === 'another-tab-has-unsaved-work'
              ? 'พบแท็บอื่นที่ยังมีข้อมูลกำลังแก้ไขหรือกำลังบันทึก กรุณาบันทึกหรือปิดงานในแท็บนั้นก่อน'
              : check.reason === 'another-tab-did-not-respond'
                ? 'มีแท็บที่เปิดระบบอยู่แต่ไม่ตอบกลับการตรวจสอบ เพื่อความปลอดภัยจึงยังไม่อัปเดต กรุณาปิดแท็บอื่นแล้วลองใหม่'
                : check.reason === 'broadcast-channel-unavailable'
                  ? 'เบราว์เซอร์ไม่รองรับการตรวจสอบแท็บอื่น จึงยังไม่อนุญาตให้อัปเดต'
                  : 'แท็บนี้ยังมีข้อมูลที่แก้ไขหรือกำลังบันทึก กรุณาบันทึกให้เรียบร้อยก่อน',
            icon: 'warning',
            confirmButtonColor: '#d63384'
          });
          return;
        }
        reg.waiting.postMessage({ type: 'ACTIVATE_UPDATE' });
        await Swal.fire({ title: 'กำลังเตรียมอัปเดต', text: 'จะไม่บังคับรีโหลดแท็บที่กำลังทำงาน', icon: 'success', timer: 1600, showConfirmButton: false });
      };

      if (reg.waiting) offerUpdate();
      reg.addEventListener('updatefound', () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) offerUpdate();
        });
      });
      // ตรวจเวอร์ชันใหม่เมื่อเปิดเมนู โดยไม่บังคับ reload
      reg.update().catch(err => console.warn('[PWA] Update check failed:', err));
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
