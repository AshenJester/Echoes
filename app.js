'use strict';
/* ECHOS — Patrimoine vivant de Tunisie
   Application 100 % côté navigateur : données JSON locales, stockage local, photos Wikimedia. */

const API = './api/';
const STORE = {
  users: 'echos_users_v1', session: 'echos_session_v1', posts: 'echos_posts_v1',
  theme: 'echos_theme_v1', custom: 'echos_custom_monuments_v1',
  photos: 'echos_photo_cache_v2', hero: 'echos_hero_cache_v1'
};
const WIKI_API = 'https://fr.wikipedia.org/w/api.php';
const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
const DAY = 864e5;

let governorates = [], monuments = [], posts = [], currentUser = null;
let selectedGov = 'all', visibleCount = 12, authMode = 'login', db = null, detailId = null;
let imageCatalog = {}, heroCatalog = [];
let tunisiaMap = null;

/* ---------- Utilitaires ---------- */
const $ = (s, root = document) => root.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clampStars = n => Math.max(0, Math.min(5, Math.round(Number(n) || 0)));
const stars = n => '★'.repeat(clampStars(n)) + '☆'.repeat(5 - clampStars(n));
const getJSON = (key, fallback) => { try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch { return fallback; } };
const setJSON = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { console.warn('Stockage plein ou indisponible', e); return false; } };
const normText = s => String(s ?? '').toLocaleLowerCase('fr').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
// N'autorise que les liens https dans les attributs href construits dynamiquement.
const safeUrl = u => (/^https:\/\//i.test(String(u || '')) ? esc(u) : '#');
const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const probe = src => new Promise(res => { const i = new Image(); i.onload = () => res(true); i.onerror = () => res(false); i.src = src; });
// Lit du HTML sans jamais l'exécuter (DOMParser crée un document inerte).
const htmlToText = h => new DOMParser().parseFromString(String(h || ''), 'text/html').body.textContent.trim();

function toast(message) {
  const el = $('#toast'); el.textContent = message; el.classList.add('show');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove('show'), 2800);
}
function openDialog(id) {
  const d = document.getElementById(id); if (!d || d.open) return;
  if (d.showModal) d.showModal(); else d.setAttribute('open', '');
}
function closeDialog(d) { if (!d) return; if (d.close) d.close(); else d.removeAttribute('open'); }

/* ---------- Nettoyage des noms de démonstration ---------- */
// Retire « exemple », « (exemple) », « · exemple », « démo »… des auteurs déjà enregistrés dans le navigateur.
const DEMO_WORD = /\s*[(\[]?\s*(?:[·•\-–—|,:]\s*)?\b(?:exemples?|examples?|démo|demo)\b\s*[)\]]?/gi;
function cleanName(v) {
  const original = String(v ?? '');
  const cleaned = original.replace(DEMO_WORD, '').replace(/\s*[·•\-–—|,:]\s*$/, '').replace(/\s{2,}/g, ' ').trim();
  return cleaned || original.trim();
}
function cleanPosts(list) {
  let changed = false;
  const out = list.map(p => {
    const author = cleanName(p.author);
    const likes = (p.likes || []).map(cleanName);
    const comments = (p.comments || []).map(c => ({ ...c, author: cleanName(c.author) }));
    if (author !== p.author || JSON.stringify(likes) !== JSON.stringify(p.likes || []) || JSON.stringify(comments) !== JSON.stringify(p.comments || [])) changed = true;
    return { ...p, author, likes, comments };
  });
  return { list: out, changed };
}

/* ---------- Stockage ---------- */
const getPosts = () => getJSON(STORE.posts, []);
function savePosts() {
  if (!setJSON(STORE.posts, posts)) toast('Stockage local plein : la publication n’a pas pu être enregistrée.');
  updateStats(); renderBestPlaces();
}
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('echos_media_db', 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('media')) req.result.createObjectStore('media'); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function saveMedia(id, blob) {
  return new Promise((resolve, reject) => {
    if (!db) return reject(Error('Stockage média indisponible'));
    const tx = db.transaction('media', 'readwrite'); tx.objectStore('media').put(blob, id);
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  });
}
function readMedia(id) {
  return new Promise(resolve => {
    if (!id || !db) { resolve(null); return; }
    const req = db.transaction('media', 'readonly').objectStore('media').get(id);
    req.onsuccess = () => resolve(req.result || null); req.onerror = () => resolve(null);
  });
}

/* ---------- Mots de passe (démonstration locale) ---------- */
const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const newSalt = () => toHex(crypto.getRandomValues(new Uint8Array(16)));
async function sha256(t) { return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))); }
// PBKDF2 avec sel propre à chaque compte (les anciens comptes SHA-256 sont migrés à la connexion).
async function pbkdf2(password, saltHex) {
  const salt = Uint8Array.from(saltHex.match(/../g).map(h => parseInt(h, 16)));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return toHex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 120000, hash: 'SHA-256' }, key, 256));
}

/* ---------- Données ---------- */
const govName = id => governorates.find(g => g.id === id)?.name || id;
// Moyenne et nombre d'avis d'un monument.
function ratingFor(id) {
  const rated = posts.filter(p => p.monumentId === id && Number(p.rating) > 0);
  return rated.length ? { avg: rated.reduce((s, p) => s + Number(p.rating), 0) / rated.length, count: rated.length } : { avg: 0, count: 0 };
}
// Classement : moyenne, puis nombre d'avis, puis ordre du catalogue.
const getRankedMonuments = () => monuments.map(m => ({ ...m, ...ratingFor(m.id) })).sort((a, b) => b.avg - a.avg || b.count - a.count);

async function loadData() {
  try {
    const getOr = (url, fallback) => fetch(url).then(r => (r.ok ? r.json() : fallback)).catch(() => fallback);
    const must = (url, label) => fetch(url).then(r => { if (!r.ok) throw Error(label); return r.json(); });
    const [g, m, images] = await Promise.all([
      must(API + 'governorates.json', 'Gouvernorats'), must(API + 'monuments.json', 'Monuments'),
      getOr(API + 'monument-images.json', { images: {} })
    ]);
    governorates = g.regions; imageCatalog = images.images || {}; heroCatalog = Array.isArray(images.hero) ? images.hero : [];
    monuments = [...m.monuments, ...getJSON(STORE.custom, [])];
  } catch (err) {
    $('#monumentGrid').innerHTML = `<div class="empty-feed">Impossible de charger les données (${esc(err.message)}). Vérifiez que le dossier <b>api/</b> est présent à côté de index.html et lancez le site avec un serveur local (voir README).</div>`;
    console.error(err); return false;
  }
  // Chaque étape est isolée : une erreur de carte ou de photo ne doit jamais empêcher l'affichage des monuments.
  [renderGovernorates, renderMonuments, populateMonumentSelect, updateStats, renderBestPlaces, syncMapPins].forEach(step => {
    try { step(); } catch (err) { console.error('Étape « ' + step.name + ' » en échec', err); }
  });
  return true;
}
function updateStats() { $('#postCount').textContent = posts.length; $('#monumentCount').textContent = monuments.length + '+'; }

/* ---------- Photos des monuments ----------
   Ordre de recherche : photo ajoutée par l'utilisateur → photo locale du catalogue → photo Wikipédia/Commons
   → illustration SVG locale → fond de remplacement. */
const imageURLs = new Map();   // id -> source affichée
const imageMeta = new Map();   // id -> { kind, credit, page }
const imageJobs = new Map();   // id -> promesse en cours
const remoteJobs = new Map();  // id -> promesse de recherche distante
const remotePhotos = new Map();// id -> { src, page, credit }
let photoCache = getJSON(STORE.photos, {});
const BAD_FILE = /(carte|map|locator|location|logo|flag|drapeau|blason|coat[_ ]of|plan[_ ]|diagram|schema)/i;

// Interroge Wikipédia (images de page) pour plusieurs titres en une seule requête.
async function wikiPageImages(titles, size = 900) {
  if (!titles.length) return {};
  const url = `${WIKI_API}?action=query&format=json&origin=*&redirects=1&prop=pageimages&piprop=thumbnail%7Cname&pithumbsize=${size}&pilimit=50&titles=${encodeURIComponent(titles.join('|'))}`;
  const r = await fetch(url); if (!r.ok) throw Error('Wikipédia ' + r.status);
  const q = (await r.json()).query || {};
  const alias = {};
  (q.normalized || []).forEach(n => { alias[n.from] = n.to; });
  (q.redirects || []).forEach(n => { alias[n.from] = n.to; });
  const byTitle = {};
  Object.values(q.pages || {}).forEach(p => { if (p.thumbnail) byTitle[p.title] = { src: p.thumbnail.source, w: p.thumbnail.width, h: p.thumbnail.height, file: p.pageimage }; });
  const out = {};
  titles.forEach(t => { let k = t, n = 0; while (alias[k] && n++ < 4) k = alias[k]; if (byTitle[k]) out[t] = byTitle[k]; });
  return out;
}
const commonsFilePage = file => (file ? `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(file)}` : '');

// Recherche de secours directement dans Wikimedia Commons (fournit aussi auteur et licence).
async function commonsSearch(query) {
  const url = `${COMMONS_API}?action=query&format=json&origin=*&generator=search&gsrnamespace=6&gsrlimit=8&gsrsearch=${encodeURIComponent(query)}&prop=imageinfo&iiprop=url%7Cmime%7Cextmetadata&iiurlwidth=900`;
  const r = await fetch(url); if (!r.ok) throw Error('Commons ' + r.status);
  const pages = Object.values((await r.json()).query?.pages || {}).sort((a, b) => (a.index || 0) - (b.index || 0));
  for (const p of pages) {
    const ii = p.imageinfo?.[0];
    if (!ii || ii.mime !== 'image/jpeg' || !ii.thumburl || BAD_FILE.test(p.title)) continue;
    const meta = ii.extmetadata || {};
    return { src: ii.thumburl, page: ii.descriptionurl || '', author: htmlToText(meta.Artist?.value), license: htmlToText(meta.LicenseShortName?.value) };
  }
  return null;
}
const needsRemote = m => !m.photoId && !(imageCatalog[m.id]?.kind === 'photograph' && imageCatalog[m.id].src);

async function fetchRemoteBatch(list) {
  const now = Date.now(), missing = [];
  list.forEach(m => {
    const c = photoCache[m.id];
    if (c && now - c.t < (c.none ? 2 : 14) * DAY) { if (c.src) remotePhotos.set(m.id, c); } else missing.push(m);
  });
  if (!missing.length) return;
  const found = new Map(); let netOK = true;
  const withWiki = missing.filter(m => m.wiki), chunks = [];
  for (let i = 0; i < withWiki.length; i += 20) chunks.push(withWiki.slice(i, i + 20));
  await Promise.all(chunks.map(async chunk => {
    try {
      const res = await wikiPageImages(chunk.map(m => String(m.wiki).replace(/_/g, ' ')));
      chunk.forEach(m => {
        const r = res[String(m.wiki).replace(/_/g, ' ')];
        if (r && !BAD_FILE.test(r.file || '')) found.set(m.id, { src: r.src, page: commonsFilePage(r.file), author: '', license: '' });
      });
    } catch (e) { netOK = false; console.warn('Photos Wikipédia indisponibles', e); }
  }));
  const rest = missing.filter(m => !found.has(m.id));
  for (let i = 0; i < rest.length && netOK; i += 4) {
    await Promise.all(rest.slice(i, i + 4).map(async m => {
      try { const r = await commonsSearch(m.photoSearch || `${m.name} ${m.city} Tunisie`); if (r) found.set(m.id, r); } catch (e) { netOK = false; }
    }));
  }
  missing.forEach(m => {
    const r = found.get(m.id);
    if (r) { photoCache[m.id] = { ...r, t: now }; remotePhotos.set(m.id, photoCache[m.id]); }
    else if (netOK) photoCache[m.id] = { none: true, t: now };
  });
  setJSON(STORE.photos, photoCache);
}
// Lance (une seule fois par monument) la recherche distante, groupée pour limiter les requêtes.
function ensureRemote(list) {
  const todo = list.filter(m => needsRemote(m) && !remoteJobs.has(m.id));
  if (todo.length) { const job = fetchRemoteBatch(todo).catch(e => console.warn(e)); todo.forEach(m => remoteJobs.set(m.id, job)); }
  return Promise.all(list.map(m => remoteJobs.get(m.id)).filter(Boolean));
}

function creditHTML(id) {
  const meta = imageMeta.get(id); if (!meta) return '';
  if (meta.kind === 'own') return '';
  if (meta.kind === 'illustration') return '<span class="credit-note">Illustration de remplacement — la photo apparaîtra dès que le réseau est disponible.</span>';
  const e = meta.kind === 'catalog' ? imageCatalog[id] : meta;
  const who = esc(e.author || (meta.kind === 'catalog' ? 'Auteur non indiqué' : 'Wikimedia Commons'));
  const lic = e.license ? ` · ${esc(e.license)}` : '';
  const link = e.filePage || e.page;
  return `Photo : ${who}${lic}${link ? ` · <a href="${safeUrl(link)}" target="_blank" rel="noopener">Source</a>` : ''}`;
}
function updateCredit(id) { document.querySelectorAll(`[data-credit-for="${CSS.escape(id)}"]`).forEach(el => { el.innerHTML = creditHTML(id); }); }

// Remplace l'image dans tous les emplacements affichant ce monument (carte, « mieux notés », fiche).
function paintImage(m, src) {
  document.querySelectorAll(`[data-img-for="${CSS.escape(m.id)}"]`).forEach(box => {
    if (box.dataset.src === src) return;
    const img = new Image(); img.alt = m.name; img.decoding = 'async'; img.src = src;
    box.querySelector(':scope > img')?.remove(); box.querySelector(':scope > .image-placeholder')?.remove();
    box.prepend(img); box.dataset.src = src; box.classList.remove('image-unavailable');
  });
  updateCredit(m.id);
}
async function applyImage(m) {
  if (imageURLs.has(m.id)) { paintImage(m, imageURLs.get(m.id)); return; }
  if (imageJobs.has(m.id)) return imageJobs.get(m.id);
  const job = (async () => {
    const candidates = [], entry = imageCatalog[m.id], remote = remotePhotos.get(m.id);
    if (m.photoId) { const blob = await readMedia(m.photoId); if (blob) candidates.push({ src: URL.createObjectURL(blob), meta: { kind: 'own' } }); }
    if (entry?.kind === 'photograph' && entry.src) candidates.push({ src: entry.src, meta: { kind: 'catalog' } });
    if (remote?.src) candidates.push({ src: remote.src, meta: { kind: 'remote', author: remote.author, license: remote.license, page: remote.page } });
    if (entry?.src && entry.kind !== 'photograph') candidates.push({ src: entry.src, meta: { kind: 'illustration' } });
    candidates.push({ src: `./assets/monuments/${encodeURIComponent(m.id)}.svg`, meta: { kind: 'illustration' } });
    for (const c of candidates) {
      if (await probe(c.src)) { imageURLs.set(m.id, c.src); imageMeta.set(m.id, c.meta); paintImage(m, c.src); return; }
    }
    document.querySelectorAll(`[data-img-for="${CSS.escape(m.id)}"]`).forEach(b => b.classList.add('image-unavailable'));
  })().finally(() => imageJobs.delete(m.id));
  imageJobs.set(m.id, job); return job;
}
async function loadMonumentImages(items = monuments.slice(0, visibleCount)) {
  items.filter(m => imageURLs.has(m.id)).forEach(m => paintImage(m, imageURLs.get(m.id)));
  const pending = items.filter(m => !imageURLs.has(m.id));
  await ensureRemote(pending);
  pending.forEach((m, i) => setTimeout(() => applyImage(m), i * 60));
}

/* ---------- Photo de la page d'accueil (diaporama) ---------- */
const HERO_PLACES = ['Sidi Bou Saïd', "Amphithéâtre d'El Jem", 'Dougga', 'Grande Mosquée de Kairouan', 'Médina de Tunis'];
async function loadHeroSlides() {
  if (heroCatalog.length) return heroCatalog.filter(s => s.src).map(s => ({ src: s.src, label: s.label || '', credit: s.credit || [s.author, s.license].filter(Boolean).join(' · '), page: s.filePage || '' }));
  const cached = getJSON(STORE.hero, null);
  if (cached && Date.now() - cached.t < 7 * DAY && cached.slides?.length) return cached.slides;
  const res = await wikiPageImages(HERO_PLACES, 1400);
  const slides = HERO_PLACES.map(t => res[t] && res[t].w >= 900 && res[t].w / res[t].h >= 1.2 && !BAD_FILE.test(res[t].file || '')
    ? { src: res[t].src, label: t, credit: 'Wikimedia Commons', page: commonsFilePage(res[t].file) } : null).filter(Boolean);
  if (slides.length) setJSON(STORE.hero, { t: Date.now(), slides });
  return slides;
}
async function initHero() {
  const photo = $('#heroPhoto'), box = $('#heroSlides'); if (!photo || !box) return;
  let slides = []; try { slides = await loadHeroSlides(); } catch (e) { console.warn('Photos d’accueil indisponibles', e); }
  const shown = []; let index = 0, timer = null;
  const show = i => {
    index = i; box.querySelectorAll('.hero-slide').forEach((el, k) => el.classList.toggle('active', k === i));
    const s = shown[i];
    $('#heroPlace').textContent = s.label ? '⌖ ' + s.label : ''; $('#heroPlace').hidden = !s.label;
    const credit = $('#heroCredit'); credit.hidden = !s.credit && !s.page;
    credit.textContent = 'Photo : ' + (s.credit || 'Wikimedia Commons'); credit.href = s.page ? s.page.replace(/^(?!https:\/\/).*/, '#') : '#';
    $('#heroDots').querySelectorAll('button').forEach((b, k) => b.classList.toggle('active', k === i));
  };
  const renderDots = () => {
    $('#heroDots').innerHTML = shown.length > 1 ? shown.map((_, k) => `<button type="button" aria-label="Photo ${k + 1}"></button>`).join('') : '';
    $('#heroDots').querySelectorAll('button').forEach((b, k) => b.classList.toggle('active', k === index));
  };
  const addSlide = s => {
    const fig = document.createElement('figure'); fig.className = 'hero-slide';
    const img = new Image(); img.src = s.src; img.alt = s.label ? `${s.label}, Tunisie` : 'Patrimoine de Tunisie'; img.decoding = 'async';
    fig.append(img); box.append(fig); shown.push(s); photo.classList.add('has-photo'); renderDots();
    if (shown.length === 1) show(0);
    if (shown.length === 2 && !prefersReducedMotion()) timer = setInterval(() => { if (!document.hidden) show((index + 1) % shown.length); }, 6500);
  };
  slides.forEach(async s => { if (await probe(s.src)) addSlide(s); });
  $('#heroDots').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    show([...b.parentNode.children].indexOf(b)); if (timer) { clearInterval(timer); timer = null; }
  });
}

/* ---------- Carte ---------- */
const pins = new Map();
const TUNISIA_BOUNDS = [[7.0, 30.0], [11.9, 37.8]];
function initTunisiaMap() {
  const container = document.getElementById('mapCanvas');
  if (typeof maplibregl === 'undefined' || !container) { console.error('La bibliothèque cartographique MapLibre n’a pas pu être chargée.'); return; }
  tunisiaMap = new maplibregl.Map({
    container: 'mapCanvas', style: 'https://tiles.openfreemap.org/styles/positron',
    center: [9.6, 33.9], zoom: 5, minZoom: 5, maxZoom: 18, maxBounds: TUNISIA_BOUNDS,
    attributionControl: true, cooperativeGestures: true
  });
  tunisiaMap.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
  // Noms de lieux en alphabet latin pour éviter les glyphes arabes mal rendus ; repli sur le nom d'origine.
  tunisiaMap.on('style.load', () => {
    (tunisiaMap.getStyle().layers || []).forEach(layer => {
      if (layer.type !== 'symbol') return;
      const textField = tunisiaMap.getLayoutProperty(layer.id, 'text-field');
      if (!textField || !JSON.stringify(textField).includes('name')) return;
      tunisiaMap.setLayoutProperty(layer.id, 'text-field', ['coalesce', ['get', 'name:latin'], ['get', 'name:en'], ['get', 'name']]);
    });
  });
  tunisiaMap.once('load', () => { tunisiaMap.fitBounds(TUNISIA_BOUNDS, { padding: 8, duration: 0 }); tunisiaMap.setMinZoom(tunisiaMap.getZoom()); });
  window.addEventListener('resize', () => tunisiaMap.resize());
  syncMapPins();
}
// Un repère cliquable par monument : un clic ouvre la fiche du lieu.
function syncMapPins() {
  if (!tunisiaMap || typeof maplibregl === 'undefined') return;
  monuments.forEach(m => {
    if (pins.has(m.id)) return;
    const lng = Number(m.lon), lat = Number(m.lat); if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
    const el = document.createElement('button'); el.type = 'button'; el.className = 'map-pin';
    el.title = m.name; el.setAttribute('aria-label', `Ouvrir la fiche : ${m.name}`); el.innerHTML = '<i></i>';
    el.addEventListener('click', ev => { ev.stopPropagation(); openMonument(m.id); });
    pins.set(m.id, new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([lng, lat]).addTo(tunisiaMap));
  });
}
function highlightPin(id) { pins.forEach((mk, k) => mk.getElement().classList.toggle('active', k === id)); }
// Centre la carte sur un monument. Le défilement de la page n'a lieu que sur demande explicite.
function mapTo(m, { scroll = false } = {}) {
  if (!m || !tunisiaMap) return;
  const lng = Number(m.lon), lat = Number(m.lat); if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
  syncMapPins(); highlightPin(m.id);
  tunisiaMap.flyTo({ center: [lng, lat], zoom: Math.max(tunisiaMap.getZoom(), 11), essential: true });
  if (scroll) $('#map').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function resetMap() { highlightPin(null); tunisiaMap?.fitBounds(TUNISIA_BOUNDS, { padding: 8, duration: 800 }); }

/* ---------- Compte ---------- */
function updateAuthUI() {
  if (currentUser) {
    $('#authOpen').classList.add('hidden'); $('#profileBtn').classList.remove('hidden');
    $('#profileBtn').textContent = currentUser.name.slice(0, 1).toUpperCase(); $('#profileName').textContent = `Bonjour, ${currentUser.name}`;
  } else { $('#authOpen').classList.remove('hidden'); $('#profileBtn').classList.add('hidden'); }
}
function requireLogin() {
  if (currentUser) return true;
  setAuthMode('login'); openDialog('authDialog'); toast('Connectez-vous pour participer à la communauté.'); return false;
}
function setAuthMode(mode) {
  authMode = mode;
  $('#authTitle').textContent = mode === 'login' ? 'Ravi de vous revoir.' : 'Rejoignez la communauté.';
  $('#authIntro').textContent = mode === 'login' ? 'Connectez-vous pour publier et interagir avec la communauté.' : 'Créez un profil local pour partager vos découvertes.';
  $('#authSubmit').textContent = mode === 'login' ? 'Se connecter' : 'Créer mon compte';
  $('#authSwitch').innerHTML = mode === 'login' ? 'Nouveau ici ? <button type="button" id="switchMode">Créer un compte</button>' : 'Déjà membre ? <button type="button" id="switchMode">Se connecter</button>';
}
async function handleAuth(e) {
  e.preventDefault();
  const name = $('#authName').value.trim(), password = $('#authPassword').value;
  if (name.length < 2 || password.length < 4) return;
  if (!window.crypto?.subtle) { toast('Ouvrez le site en https ou sur localhost pour utiliser la connexion.'); return; }
  const users = getJSON(STORE.users, []), key = name.toLocaleLowerCase(), existing = users.find(u => u.key === key);
  if (authMode === 'register') {
    if (existing) { toast('Ce nom est déjà utilisé.'); return; }
    const salt = newSalt(); users.push({ key, name, salt, passwordHash: await pbkdf2(password, salt) });
    setJSON(STORE.users, users); currentUser = { name };
  } else {
    if (!existing) { toast('Nom ou mot de passe incorrect.'); return; }
    if (existing.salt) {
      if (existing.passwordHash !== await pbkdf2(password, existing.salt)) { toast('Nom ou mot de passe incorrect.'); return; }
    } else {
      if (existing.passwordHash !== await sha256(password)) { toast('Nom ou mot de passe incorrect.'); return; }
      existing.salt = newSalt(); existing.passwordHash = await pbkdf2(password, existing.salt); setJSON(STORE.users, users); // migration
    }
    currentUser = { name: existing.name };
  }
  setJSON(STORE.session, currentUser); updateAuthUI(); closeDialog($('#authDialog'));
  $('#authForm').reset(); toast(`Bienvenue ${currentUser.name} !`); renderFeed();
}

/* ---------- Monuments : grille, classement, recherche ---------- */
function renderGovernorates() {
  $('#govCount').textContent = governorates.length;
  const opt = g => `<option value="${esc(g.id)}">${esc(g.name)}</option>`;
  $('#quickGovs').innerHTML = governorates.slice(0, 12).map(g => `<button class="gov-chip" data-gov="${esc(g.id)}">${esc(g.name)}</button>`).join('') + '<button class="gov-chip" data-gov="all">Toutes les régions ↗</button>';
  $('#govFilter').innerHTML = '<option value="all">Tous les gouvernorats</option>' + governorates.map(opt).join('');
  $('#regionNav').innerHTML = '<button class="active" data-gov="all">Tout le pays</button>' + governorates.map(g => `<button data-gov="${esc(g.id)}">${esc(g.name)}</button>`).join('');
  $('#newMonumentGov').innerHTML = '<option value="">Choisir un gouvernorat</option>' + governorates.map(opt).join('');
}
function populateMonumentSelect() {
  $('#postMonument').innerHTML = '<option value="">Choisir un monument</option>' + monuments.map(m => `<option value="${esc(m.id)}">${esc(m.name)} — ${esc(govName(m.governorateId))}</option>`).join('');
}
function cardMarkup(m, topId) {
  const r = ratingFor(m.id);
  return `<article class="monument-card" data-open-monument="${esc(m.id)}" tabindex="0" role="button" aria-label="Voir les détails de ${esc(m.name)}"><div class="monument-image" data-img-for="${esc(m.id)}"><div class="image-tag">${esc(govName(m.governorateId)).toUpperCase()}</div>${topId === m.id ? '<div class="top-rated-tag">★ MIEUX NOTÉ</div>' : ''}<div class="image-placeholder"></div></div><div class="monument-body"><div class="monument-location">${esc(m.city)} · ${esc(govName(m.governorateId))}</div><h3>${esc(m.name)}</h3><p>${esc(m.description)}</p><div class="card-rating"><span>${r.count ? stars(r.avg) : '☆☆☆☆☆'}</span><b>${r.count ? r.avg.toFixed(1) + '/5' : 'Pas encore noté'}</b></div><div class="monument-meta"><span>Voir les détails ↗</span><button class="experience-btn" data-map-pin="${esc(m.id)}">⌖ Carte</button></div></div></article>`;
}
function renderMonuments() {
  const q = normText($('#searchInput').value.trim()), ranked = getRankedMonuments();
  const topId = ranked[0]?.count > 0 ? ranked[0].id : null; // le badge n'existe que si au moins un avis a été donné
  const list = ranked.filter(m => (selectedGov === 'all' || m.governorateId === selectedGov) && (!q || normText(`${m.name} ${m.city} ${m.description} ${govName(m.governorateId)}`).includes(q)));
  const shown = list.slice(0, visibleCount);
  $('#monumentGrid').innerHTML = shown.length ? shown.map(m => cardMarkup(m, topId)).join('') : '<div class="empty-feed">Aucun monument ne correspond à votre recherche.</div>';
  $('#loadMore').classList.toggle('hidden', list.length <= visibleCount);
  $('#loadMore').textContent = `Voir plus de monuments (${Math.max(0, list.length - visibleCount)} restants) ↓`;
  loadMonumentImages(shown);
}
function renderBestPlaces() {
  const ranked = getRankedMonuments().filter(m => m.count > 0).slice(0, 4);
  $('#bestGrid').innerHTML = ranked.length ? ranked.map(m => `<article class="best-card" data-open-monument="${esc(m.id)}" tabindex="0" role="button" aria-label="Voir les détails de ${esc(m.name)}"><div class="best-image" data-img-for="${esc(m.id)}"><span>${esc(govName(m.governorateId))}</span></div><div><small>${esc(m.city)} · ${esc(govName(m.governorateId))}</small><h3>${esc(m.name)}</h3><div class="best-score"><span>${stars(m.avg)}</span><b>${m.avg.toFixed(1)}/5</b><small>(${m.count} avis)</small></div></div></article>`).join('') : '<div class="empty-feed">Les recommandations apparaîtront après les premières notes de visiteurs.</div>';
  loadMonumentImages(ranked);
}

/* ---------- Fiche détaillée ---------- */
function detailMarkup(m) {
  const id = m.id, r = ratingFor(id), related = posts.filter(p => p.monumentId === id).sort((a, b) => b.createdAt - a.createdAt);
  const directions = `https://www.google.com/maps/dir/?api=1&destination=${Number(m.lat)},${Number(m.lon)}`;
  return `<div class="detail-hero" data-img-for="${esc(id)}"><div class="image-placeholder"></div><span class="detail-gov">${esc(govName(m.governorateId))} · ${esc(m.city)}</span></div><div class="detail-content"><div class="eyebrow">FICHE DU PATRIMOINE</div><h2>${esc(m.name)}</h2><div class="detail-rating"><span>${r.count ? stars(r.avg) : '☆☆☆☆☆'}</span><b>${r.count ? r.avg.toFixed(1) + '/5' : 'Pas encore noté'}</b><small>${r.count} avis</small></div><p>${esc(m.description)}</p><p class="photo-credit" data-credit-for="${esc(id)}"></p><div class="detail-facts"><span><b>Gouvernorat</b>${esc(govName(m.governorateId))}</span><span><b>Ville</b>${esc(m.city)}</span><span><b>Coordonnées</b>${Number(m.lat).toFixed(4)}, ${Number(m.lon).toFixed(4)}</span></div><div class="detail-buttons"><button class="primary-btn" data-detail-map="${esc(id)}">⌖ Voir sur la carte</button><button class="outline-btn" data-experience="${esc(id)}">＋ Partager une expérience</button><button class="outline-btn" data-share="${esc(id)}">⤴ Partager le lieu</button><a class="wiki-link" href="${esc(directions)}" target="_blank" rel="noopener">Itinéraire ↗</a>${m.wiki ? `<a class="wiki-link" href="https://fr.wikipedia.org/wiki/${encodeURIComponent(m.wiki)}" target="_blank" rel="noopener">Wikipédia ↗</a>` : ''}</div><div class="detail-posts"><h3>Dernières publications <small>(${related.length})</small></h3>${related.length ? related.map(p => `<article class="detail-post"><div class="detail-post-head"><b>${esc(p.author)}</b><span>${new Date(p.createdAt).toLocaleDateString('fr-FR')}</span></div><p>${esc(p.text)}</p><div class="detail-post-rating">${stars(p.rating)} · ♥ ${p.likes?.length || 0}</div><div class="detail-post-media" data-detail-media="${esc(p.mediaId || '')}"></div><div class="detail-comments">${(p.comments || []).slice(-3).map(c => `<div><b>${esc(c.author)} :</b> ${esc(c.text)}</div>`).join('')}</div></article>`).join('') : '<div class="empty-feed">Aucune publication pour ce monument. Soyez le premier à partager votre visite.</div>'}</div></div>`;
}
// Remplit la fiche. La fenêtre s'ouvre d'abord : une erreur de carte ou d'image ne doit jamais empêcher l'ouverture.
function renderDetail(m, keepScroll = false) {
  const card = $('#monumentDialog .modal-card'), top = keepScroll ? card.scrollTop : 0;
  $('#monumentDetail').innerHTML = detailMarkup(m);
  card.scrollTop = top;
  paintFromCache(m); loadMonumentImages([m]);
  posts.filter(p => p.monumentId === m.id && p.mediaId).forEach(async p => {
    const blob = await readMedia(p.mediaId), slot = $(`[data-detail-media="${CSS.escape(p.mediaId)}"]`);
    if (!blob || !slot) return;
    const media = document.createElement(blob.type.startsWith('video/') ? 'video' : 'img');
    media.src = URL.createObjectURL(blob); if (media.tagName === 'VIDEO') media.controls = true; else media.alt = 'Photo partagée par ' + p.author;
    media.className = 'detail-post-media-item'; slot.append(media);
  });
}
function paintFromCache(m) { if (imageURLs.has(m.id)) paintImage(m, imageURLs.get(m.id)); }
function openMonument(id) {
  const m = monuments.find(x => x.id === id); if (!m) return;
  detailId = id;
  try { renderDetail(m); } catch (err) { console.error('Fiche monument', err); }
  openDialog('monumentDialog');
  try { mapTo(m); } catch (err) { console.warn('Carte indisponible', err); }
}
function refreshDetail() {
  if (!detailId || !$('#monumentDialog').open) return;
  const m = monuments.find(x => x.id === detailId); if (m) renderDetail(m, true);
}
async function shareMonument(id) {
  const m = monuments.find(x => x.id === id); if (!m) return;
  const url = `${location.href.split(/[?#]/)[0]}?monument=${encodeURIComponent(id)}`;
  if (navigator.share) { try { await navigator.share({ title: `${m.name} — ECHOS`, text: m.description.slice(0, 120), url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(url); toast('Lien copié dans le presse-papiers.'); } catch { toast('Lien : ' + url); }
}

/* ---------- Communauté ---------- */
function openShare(monumentId = '') {
  if (!requireLogin()) return;
  $('#postMonument').value = monumentId || ''; $('#postText').value = ''; $('#postMedia').value = '';
  $('#mediaPreview').textContent = '＋ Ajoutez une photo ou une courte vidéo (facultatif)'; openDialog('postDialog');
}
function renderFeed() {
  const byTop = $('#feedSort').value === 'top';
  const sorted = [...posts].sort((a, b) => byTop ? (b.likes?.length || 0) - (a.likes?.length || 0) : b.createdAt - a.createdAt);
  if (!sorted.length) { $('#postFeed').innerHTML = '<div class="empty-feed">Pas encore de récits. Soyez le premier à partager une expérience !</div>'; return; }
  $('#postFeed').innerHTML = sorted.map(p => `<article class="post-card" data-post="${esc(p.id)}"><div class="post-head"><div class="post-avatar">${esc((p.author || '?').slice(0, 1).toUpperCase())}</div><div><div class="post-author">${esc(p.author)}</div><div class="post-date">${new Date(p.createdAt).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })}</div></div><button class="post-place" data-open-monument="${esc(p.monumentId)}">${esc(p.monumentName)} ↗</button></div><p class="post-text">${esc(p.text)}</p><div class="post-media-slot"></div><div class="post-actions"><button class="like-action ${(p.likes || []).includes(currentUser?.name) ? 'liked' : ''}" data-like="${esc(p.id)}">♥ J'aime · ${p.likes?.length || 0}</button><button data-focus-comment="${esc(p.id)}">♧ Commenter · ${p.comments?.length || 0}</button><span class="post-rating">${stars(p.rating)}</span></div><div class="comment-list">${(p.comments || []).map(c => `<div class="comment"><b>${esc(c.author)} :</b> ${esc(c.text)}</div>`).join('')}</div><form class="comment-form" data-comment="${esc(p.id)}"><input name="comment" maxlength="300" placeholder="Écrire un commentaire…" required><button type="submit">Envoyer</button></form></article>`).join('');
  sorted.forEach(async p => {
    if (!p.mediaId) return;
    const blob = await readMedia(p.mediaId), slot = $(`[data-post="${CSS.escape(p.id)}"] .post-media-slot`); if (!blob || !slot) return;
    const media = document.createElement(blob.type.startsWith('video/') ? 'video' : 'img');
    media.className = 'post-media'; media.src = URL.createObjectURL(blob);
    if (media.tagName === 'VIDEO') { media.controls = true; media.preload = 'metadata'; } else media.alt = 'Photo partagée par ' + p.author;
    slot.append(media);
  });
}
async function handlePublish(e) {
  e.preventDefault(); if (!requireLogin()) return;
  const m = monuments.find(x => x.id === $('#postMonument').value), text = $('#postText').value.trim(), file = $('#postMedia').files[0];
  if (!m || !text) { toast('Choisissez un monument et écrivez votre récit.'); return; }
  if (file && file.size > 80 * 1024 * 1024) { toast('La vidéo ou photo doit faire moins de 80 Mo.'); return; }
  const id = 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7), mediaId = file ? 'm_' + id : null;
  if (file) { try { await saveMedia(mediaId, file); } catch (err) { console.warn(err); toast('Le média n’a pas pu être enregistré sur cet appareil.'); return; } }
  posts.unshift({ id, author: currentUser.name, monumentId: m.id, monumentName: m.name, text, rating: Number($('#postRating').value), mediaId, createdAt: Date.now(), likes: [], comments: [] });
  savePosts(); renderFeed(); renderMonuments(); closeDialog($('#postDialog')); $('#postForm').reset();
  $('#mediaPreview').textContent = '＋ Ajoutez une photo ou une courte vidéo (facultatif)'; toast('Votre expérience a été publiée !');
  if (detailId === m.id && $('#monumentDialog').open) refreshDetail();
  else { closeDialog($('#monumentDialog')); $('#community').scrollIntoView({ behavior: 'smooth' }); }
}
// J'aime : mise à jour ciblée du bouton, sans reconstruire tout le fil.
function handleLike(btn) {
  if (!requireLogin()) return;
  const p = posts.find(x => x.id === btn.dataset.like); if (!p) return;
  p.likes = p.likes || []; const i = p.likes.indexOf(currentUser.name);
  if (i >= 0) p.likes.splice(i, 1); else p.likes.push(currentUser.name);
  savePosts(); btn.classList.toggle('liked', i < 0); btn.textContent = `♥ J'aime · ${p.likes.length}`;
}
function handleComment(form) {
  if (!requireLogin()) return;
  const p = posts.find(x => x.id === form.dataset.comment), value = form.elements.comment.value.trim(); if (!p || !value) return;
  p.comments = p.comments || []; p.comments.push({ author: currentUser.name, text: value }); savePosts(); renderFeed();
}
async function addMonument(e) {
  e.preventDefault(); if (!requireLogin()) return;
  const name = $('#newMonumentName').value.trim(), governorateId = $('#newMonumentGov').value, city = $('#newMonumentCity').value.trim();
  const description = $('#newMonumentDescription').value.trim(), lat = Number($('#newMonumentLat').value), lon = Number($('#newMonumentLon').value), file = $('#newMonumentPhoto').files[0];
  if (!name || !governorateId || !city || !description || !Number.isFinite(lat) || !Number.isFinite(lon)) { toast('Complétez les informations et les coordonnées.'); return; }
  if (lat < 30 || lat > 38 || lon < 7 || lon > 12) { toast('Ces coordonnées ne sont pas en Tunisie.'); return; }
  if (file && !file.type.startsWith('image/')) { toast('Choisissez un fichier image.'); return; }
  if (file && file.size > 15 * 1024 * 1024) { toast('La photo doit faire moins de 15 Mo.'); return; }
  const id = 'user-' + Date.now().toString(36), photoId = file ? 'monument-' + id : null;
  if (file) { try { await saveMedia(photoId, file); } catch (err) { toast('La photo n’a pas pu être enregistrée.'); return; } }
  const m = { id, governorateId, name, city, description, lat, lon, wiki: '', photoId, photoSearch: `${name} ${city} Tunisia`, userAdded: true };
  const custom = getJSON(STORE.custom, []); custom.push(m); setJSON(STORE.custom, custom); monuments.push(m);
  populateMonumentSelect(); renderMonuments(); renderBestPlaces(); updateStats(); syncMapPins();
  closeDialog($('#addMonumentDialog')); $('#addMonumentForm').reset(); $('#newMonumentPreview').textContent = 'La photo sera stockée dans les fichiers locaux du navigateur.';
  toast('Monument enregistré et ajouté à la carte !'); openMonument(id);
}

/* ---------- Thème et navigation ---------- */
function applyTheme(dark) {
  document.body.classList.toggle('dark', dark);
  const btn = $('#themeToggle'); btn.textContent = dark ? '☾' : '☼'; btn.setAttribute('aria-pressed', String(dark));
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#142b2b' : '#fbfaf6');
}
// Souligne dans le menu la section actuellement visible.
function initNavHighlight() {
  if (!('IntersectionObserver' in window)) return;
  const links = [...document.querySelectorAll('.main-nav a')], target = { home: '#home', bestPlaces: '#explore', explore: '#explore', map: '#map', community: '#community' };
  const obs = new IntersectionObserver(entries => entries.forEach(en => {
    if (en.isIntersecting) links.forEach(a => a.classList.toggle('active', a.getAttribute('href') === target[en.target.id]));
  }), { rootMargin: '-45% 0px -50% 0px' });
  Object.keys(target).forEach(id => { const el = document.getElementById(id); if (el) obs.observe(el); });
}

/* ---------- Événements (délégation : les cartes créées dynamiquement restent cliquables) ---------- */
function setGov(id) {
  selectedGov = id; visibleCount = 12; $('#govFilter').value = id;
  $('#regionNav').querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.gov === id)); renderMonuments();
}
function bindEvents() {
  document.addEventListener('click', e => {
    const t = e.target;
    const pin = t.closest('[data-map-pin],[data-detail-map]');
    if (pin) {
      const m = monuments.find(x => x.id === (pin.dataset.mapPin || pin.dataset.detailMap));
      if (m) { const dlg = pin.closest('dialog'); if (dlg) closeDialog(dlg); mapTo(m, { scroll: true }); }
      return;
    }
    const gov = t.closest('[data-gov]'); if (gov) { setGov(gov.dataset.gov); $('#explore').scrollIntoView({ behavior: 'smooth' }); return; }
    const exp = t.closest('[data-experience]'); if (exp) { openShare(exp.dataset.experience); return; }
    const share = t.closest('[data-share]'); if (share) { shareMonument(share.dataset.share); return; }
    const like = t.closest('[data-like]'); if (like) { handleLike(like); return; }
    const focus = t.closest('[data-focus-comment]'); if (focus) { $(`[data-comment="${CSS.escape(focus.dataset.focusComment)}"]`)?.elements.comment.focus(); return; }
    if (t.matches('[data-close]')) { closeDialog(t.closest('dialog')); return; }
    // Clic sur le fond sombre autour de la fiche : on la ferme.
    if (t.id === 'monumentDialog') { closeDialog(t); return; }
    const open = t.closest('[data-open-monument]'); if (open) openMonument(open.dataset.openMonument);
  });
  ['monumentGrid', 'bestGrid'].forEach(id => $('#' + id).addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-open-monument]')) { e.preventDefault(); openMonument(e.target.dataset.openMonument); }
  }));
  $('#monumentDialog').addEventListener('close', () => { detailId = null; highlightPin(null); });
  $('#searchInput').addEventListener('input', () => { visibleCount = 12; renderMonuments(); });
  $('#govFilter').addEventListener('change', e => setGov(e.target.value));
  $('#loadMore').addEventListener('click', () => { visibleCount += 12; renderMonuments(); });
  $('#authOpen').addEventListener('click', () => { setAuthMode('login'); openDialog('authDialog'); });
  $('#authForm').addEventListener('submit', handleAuth);
  $('#authForm').addEventListener('click', e => { if (e.target.id === 'switchMode') setAuthMode(authMode === 'login' ? 'register' : 'login'); });
  $('#profileBtn').addEventListener('click', () => openDialog('profileDialog'));
  $('#logoutBtn').addEventListener('click', () => { currentUser = null; localStorage.removeItem(STORE.session); updateAuthUI(); renderFeed(); closeDialog($('#profileDialog')); toast('Vous êtes déconnecté.'); });
  ['shareTop', 'shareSide'].forEach(id => $('#' + id).addEventListener('click', () => openShare()));
  $('#postForm').addEventListener('submit', handlePublish);
  $('#postMedia').addEventListener('change', e => {
    const f = e.target.files[0], box = $('#mediaPreview'); box.replaceChildren();
    if (!f) { box.textContent = '＋ Ajoutez une photo ou une courte vidéo (facultatif)'; return; }
    const media = document.createElement(f.type.startsWith('video/') ? 'video' : 'img'); media.src = URL.createObjectURL(f); if (media.tagName === 'VIDEO') media.controls = true; box.append(media);
  });
  $('#postFeed').addEventListener('submit', e => { if (e.target.matches('.comment-form')) { e.preventDefault(); handleComment(e.target); } });
  $('#feedSort').addEventListener('change', renderFeed);
  $('#themeToggle').addEventListener('click', () => { const dark = !document.body.classList.contains('dark'); applyTheme(dark); localStorage.setItem(STORE.theme, dark ? 'dark' : 'light'); });
  $('#addMonumentOpen').addEventListener('click', () => { if (requireLogin()) openDialog('addMonumentDialog'); });
  $('#addMonumentForm').addEventListener('submit', addMonument);
  $('#newMonumentPhoto').addEventListener('change', e => {
    const f = e.target.files[0], box = $('#newMonumentPreview'); box.replaceChildren();
    if (!f) { box.textContent = 'La photo sera stockée dans les fichiers locaux du navigateur.'; return; }
    const img = document.createElement('img'); img.src = URL.createObjectURL(f); img.alt = 'Aperçu du monument'; box.append(img);
  });
  $('#mapReset')?.addEventListener('click', resetMap);
}

/* ---------- Démarrage ---------- */
const DEMO_POSTS = () => [
  { id: 'demo-1', author: 'Rim K.', monumentId: 'kef-kasbah', monumentName: 'Kasbah du Kef', text: 'Montez en fin d’après-midi : la lumière sur la vieille ville et les montagnes est magnifique. Prenez le temps de faire le tour des remparts !', rating: 5, createdAt: Date.now() - 86400000, likes: ['Sami', 'Amel'], comments: [{ author: 'Sami', text: 'Un de mes endroits préférés du Nord-Ouest.' }] },
  { id: 'demo-2', author: 'Yassine M.', monumentId: 'tataouine-ksar', monumentName: 'Ksar Ouled Soltane', text: 'Les ghorfas superposées sont impressionnantes. Une visite à ne pas manquer lors d’un passage dans le Sud.', rating: 5, createdAt: Date.now() - 43200000, likes: ['Rim', 'Nour', 'Sami'], comments: [{ author: 'Amel', text: 'Les détails architecturaux sont incroyables !' }] }
];
async function init() {
  try { db = await openDB(); } catch (e) { console.warn('IndexedDB indisponible', e); }
  const stored = getPosts();
  if (stored.length) {
    const { list, changed } = cleanPosts(stored); posts = list;
    if (changed) setJSON(STORE.posts, posts); // le nettoyage « exemple » est enregistré définitivement
  } else { posts = DEMO_POSTS(); setJSON(STORE.posts, posts); }
  currentUser = getJSON(STORE.session, null);
  const savedTheme = localStorage.getItem(STORE.theme);
  applyTheme(savedTheme ? savedTheme === 'dark' : !!window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const safe = (fn, label) => { try { return fn(); } catch (err) { console.error(label + ' en échec', err); } };
  safe(updateAuthUI, 'Compte'); safe(bindEvents, 'Événements'); safe(initNavHighlight, 'Menu');
  const ok = await loadData();          // les monuments d'abord
  safe(initTunisiaMap, 'Carte'); safe(syncMapPins, 'Repères');
  safe(renderFeed, 'Fil');
  safe(initHero, 'Photos d’accueil');
  if (ok) { const shared = new URLSearchParams(location.search).get('monument'); if (shared) openMonument(shared); }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    // Quand un nouveau service worker prend la main (mise à jour du site), on recharge une fois pour ne jamais rester sur d'anciens fichiers.
    const hadController = !!navigator.serviceWorker.controller; let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloaded) { reloaded = true; location.reload(); } });
    navigator.serviceWorker.register('./sw.js').then(reg => reg.update()).catch(console.warn);
  }
}
document.addEventListener('DOMContentLoaded', init);
