// Service worker: po wpisaniu hasła odszyfrowuje pliki strony "w locie" i podaje je przeglądarce jak zwykłą stronę.
// Klucz (nieeksportowalny) leży w IndexedDB tej przeglądarki. Bez klucza wszystko idzie do sieci, czyli do okienka logowania.
const DB = 'bz-bramka';
const openDb = () => new Promise((res, rej) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore('k');
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
const idbGet = async () => { const db = await openDb(); return new Promise((res) => { const q = db.transaction('k').objectStore('k').get('key'); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); }); };
const idbDel = async () => { const db = await openDb(); return new Promise((res) => { const t = db.transaction('k', 'readwrite'); t.objectStore('k').delete('key'); t.oncomplete = () => res(); }); };

let manifestCache = null;
async function decrypt(key, buf) {
  const b = new Uint8Array(buf);
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(0, 12) }, key, b.slice(12));
}
async function getManifest(key) {
  if (manifestCache) return manifestCache;
  const r = await fetch('/d/manifest.bin', { cache: 'no-cache' });
  manifestCache = JSON.parse(new TextDecoder().decode(await decrypt(key, await r.arrayBuffer())));
  return manifestCache;
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('message', (e) => { if (e.data === 'reset') manifestCache = null; });

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== 'GET') return;
  const path = decodeURIComponent(url.pathname);
  if (path.startsWith('/d/') || path === '/sw.js' || path === '/robots.txt' || path === '/CNAME') return;
  e.respondWith(handle(e.request, path));
});

async function handle(req, path) {
  const key = await idbGet();
  if (!key) return fetch(req);
  let m;
  try { m = await getManifest(key); } catch { await idbDel(); manifestCache = null; return fetch(req); }
  let name = path.replace(/^\//, '');
  if (name === '' || name.endsWith('/')) name += 'index.html';
  let ent = m[name];
  if (!ent && req.mode === 'navigate' && !name.includes('.')) ent = m[name + '.html'];
  if (!ent) return new Response('Nie ma takiej strony.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  let r = await fetch('/d/' + ent.id + '.bin');
  if (!r.ok) {
    // strona mogła się właśnie zaktualizować (nowe nazwy plików): pobierz świeży spis i spróbuj raz jeszcze
    manifestCache = null;
    try { m = await getManifest(key); } catch { return fetch(req); }
    ent = m[name] || (req.mode === 'navigate' && !name.includes('.') ? m[name + '.html'] : null);
    if (!ent) return new Response('Nie ma takiej strony.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    r = await fetch('/d/' + ent.id + '.bin');
    if (!r.ok) return new Response('Błąd wczytywania.', { status: 502 });
  }
  try {
    const body = await decrypt(key, await r.arrayBuffer());
    return new Response(body, { headers: { 'content-type': ent.type, 'cache-control': 'no-store' } });
  } catch { await idbDel(); manifestCache = null; return fetch(req); }
}
