/* ==========================================================================
   sw.js : Service Worker สำหรับจัดการ Offline Cache (IT-UDH PWA)
   ========================================================================== */

const CACHE_PREFIX = 'it-udh-pwa-';
const CACHE_NAME = 'it-udh-pwa-v11';

// 1. เพิ่มไฟล์ระบบหลักให้ครอบคลุมทุกไฟล์ที่ต้องใช้ขณะออฟไลน์
const urlsToCache = [
  './',
  './index.html',
  './main_menu.html',
  './auth-check.js',
  './login-script.js',
  './app-core.js',
  './pwa-update-guard.js',
  './it_team_icon.jpg',
  './indexeddb.js',
  './invstock.js',
  './manifest.json',
  './favicon.ico',
  './icon-192x192.png',
  './icon-512x512.png'
];

// 1. Install Event : ดาวน์โหลดและบันทึก Assets ตั้งต้น
self.addEventListener('install', (event) => {
  // ไม่เรียก skipWaiting อัตโนมัติ: รอให้ผู้ใช้ยืนยันและทุกแท็บปลอดภัยก่อน
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.all(
        urlsToCache.map((url) => {
          return cache.add(url).catch((err) => {
            console.warn(`[SW] Failed to cache: ${url}`, err);
          });
        })
      );
    })
  );
});

// 2. Activate Event : เคลียร์ Cache เวอร์ชันเก่า
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cache) => {
          // ลบเฉพาะ cache รุ่นเก่าของแอปนี้ ห้ามแตะ cache ของแอปอื่นบน origin เดียวกัน
          if (cache.startsWith(CACHE_PREFIX) && cache !== CACHE_NAME) {
            console.log('[SW] Deleting old app cache:', cache);
            return caches.delete(cache);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// 3. Fetch Event : Network-First สำหรับไฟล์ทุกชนิด เพื่อไม่ให้หน้าเว็บใช้ JS/CSS เก่าจาก Cache
self.addEventListener('fetch', (event) => {
  const req = event.request;
  const reqUrl = req.url;

  // ข้าม Request ที่ไม่ใช่ GET หรือส่งไปยัง Google Apps Script / Drive / External API
  if (req.method !== 'GET' || reqUrl.includes('script.google.com') || reqUrl.includes('googleusercontent.com')) {
    return;
  }

  event.respondWith(
    fetch(req)
      .then((networkResponse) => {
        // Cache เฉพาะ response ที่ใช้งานได้ เพื่อเก็บสำรองสำหรับกรณี Offline
        if (networkResponse && networkResponse.status === 200 &&
            (networkResponse.type === 'basic' || networkResponse.type === 'cors')) {
          const copy = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return networkResponse;
      })
      .catch(() => {
        // เมื่อ Offline จึงใช้ Cache สำรอง
        return caches.match(req).then((cached) => {
          if (cached) return cached;
          if (req.mode === 'navigate' || req.headers.get('accept')?.includes('text/html')) {
            return caches.match('./main_menu.html') || caches.match('./index.html') || caches.match('./');
          }
          return Response.error();
        });
      })
  );
});

// Activate only after the user explicitly confirms a safe update.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'ACTIVATE_UPDATE') self.skipWaiting();
});
