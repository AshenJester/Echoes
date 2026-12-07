'use strict';
/* ==========================================================================
   ECHOS — Patrimoine vivant de Tunisie
   Application 100 % côté navigateur :
   - Chargement dynamique des données JSON locales (api/*.json) & IndexedDB
   - Gestion utilisateur : nom, adresse, photo de profil (PFP), connexion Admin
   - Publications : suppression réservée à l'auteur ou à l'Admin
   - Notifications : alertes J'aime & Commentaires + diffusion Admin à tous les utilisateurs
   - Ajout de monument par épinglage direct sur la carte interactive (sans saisir de coordonnées)
   - Résolution dynamique des photos manquantes sans données codées en dur
   ========================================================================== */

const API = './api/';
const STORE = {
  users: 'echos_users_v1',
  session: 'echos_session_v1',
  posts: 'echos_posts_v1',
  notifications: 'echos_notifications_v1',
  adminCode: 'echos_admin_code_v1',
  theme: 'echos_theme_v1',
  custom: 'echos_custom_monuments_v1',
  photos: 'echos_photo_cache_v2',
  hero: 'echos_hero_cache_v1'
};

const WIKI_API = 'https://fr.wikipedia.org/w/api.php';
const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
const DAY = 864e5;
const DEFAULT_ADMIN_CODE = 'ECHOS-ADMIN-2026';

// État global de l'application (aucune liste de posts ou d'utilisateurs codée en dur au démarrage)
let governorates = [], monuments = [], posts = [], notifications = [];
let currentUser = null; // { id, name, address, pfp, role }
let selectedGov = 'all', visibleCount = 12, authMode = 'login', notifFilter = 'all';
let db = null, detailId = null;
let imageCatalog = {}, heroCatalog = [];
let tunisiaMap = null;

/* ==========================================================================
   1. Utilitaires DOM, sécurité et repli photo dynamique
   ========================================================================== */
const $ = (s, root = document) => root.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));
const clampStars = n => Math.max(0, Math.min(5, Math.round(Number(n) || 0)));
const stars = n => '★'.repeat(clampStars(n)) + '☆'.repeat(5 - clampStars(n));
const getJSON = (key, fallback) => {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; }
  catch { return fallback; }
};
const setJSON = (key, value) => {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch (e) { console.warn('Stockage plein ou indisponible', e); return false; }
};
const normText = s => String(s ?? '').toLocaleLowerCase('fr').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const safeUrl = u => (/^https:\/\//i.test(String(u || '')) ? esc(u) : '#');
const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const probe = src => new Promise(res => {
  if (!src) { res(false); return; }
  const i = new Image();
  i.onload = () => res(true);
  i.onerror = () => res(false);
  i.src = src;
});
const htmlToText = h => new DOMParser().parseFromString(String(h || ''), 'text/html').body.textContent.trim();

/**
 * Génère dynamiquement un visuel SVG de secours à partir d'un texte donné
 * (nom de monument, titre de post ou nom d'utilisateur), sans aucune donnée codée en dur.
 */
function buildDynamicFallbackSvg(label = 'ECHOS', subtitle = 'ECHOS · TUNISIE') {
  const main = esc(String(label || 'ECHOS').trim().slice(0, 32));
  const sub = esc(String(subtitle || '').trim().slice(0, 36));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#1a2431"/>
        <stop offset="100%" stop-color="#2c3a4d"/>
      </linearGradient>
    </defs>
    <rect width="800" height="500" fill="url(#bg)"/>
    <rect x="28" y="28" width="744" height="444" fill="none" stroke="#4b83d1" stroke-width="2" opacity="0.65"/>
    <path d="M350 180 V135 A50 50 0 0 1 450 135 V180" fill="none" stroke="#a9c9f5" stroke-width="4" stroke-linecap="round"/>
    <text x="400" y="248" text-anchor="middle" fill="#fffefa" font-family="Georgia, serif" font-size="30" font-weight="700">${main}</text>
    <text x="400" y="285" text-anchor="middle" fill="#d5d9df" font-family="sans-serif" font-size="14" letter-spacing="2">${sub}</text>
  </svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

/**
 * Génère un avatar SVG dynamique basé sur les initiales d'un utilisateur.
 */
function buildAvatarFallback(name = '?') {
  const clean = String(name || '?').trim();
  const initials = esc((clean.split(/\s+/).map(w => w[0]).join('').slice(0, 2) || '?').toUpperCase());
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">
    <rect width="120" height="120" rx="60" fill="#16202c"/>
    <circle cx="60" cy="60" r="56" fill="none" stroke="#4b83d1" stroke-width="3"/>
    <text x="60" y="71" text-anchor="middle" fill="#dceaff" font-family="sans-serif" font-size="40" font-weight="700">${initials}</text>
  </svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

function toast(message) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 2800);
}

function openDialog(id) {
  const d = document.getElementById(id);
  if (!d || d.open) return;
  if (d.showModal) d.showModal();
  else d.setAttribute('open', '');
}

function closeDialog(d) {
  if (!d) return;
  if (d.close) d.close();
  else d.removeAttribute('open');
}

/* ==========================================================================
   2. Stockage localStorage & IndexedDB
   ========================================================================== */
const getPosts = () => getJSON(STORE.posts, []);
const getNotifications = () => getJSON(STORE.notifications, []);

/** Retire les commentaires de l'ancien compte de test lors de la migration locale. */
function removeTestAccountComments() {
  const users = getJSON(STORE.users, []);
  const testIds = new Set(users.filter(u => {
    const name = normText(u.name || '');
    const key = normText(u.key || '');
    return name === 'test' || key === 'test';
  }).map(u => u.id).filter(Boolean));
  const isTestAuthor = c => normText(c?.author || '') === 'test' ||
    normText(c?.authorName || '') === 'test' ||
    (c?.authorId && testIds.has(c.authorId));
  let changed = false;
  posts = posts.map(post => {
    const comments = Array.isArray(post.comments) ? post.comments : [];
    const filtered = comments.filter(comment => !isTestAuthor(comment));
    if (filtered.length !== comments.length) changed = true;
    return filtered.length === comments.length ? post : { ...post, comments: filtered };
  });
  if (changed) setJSON(STORE.posts, posts);
  const oldLength = notifications.length;
  notifications = notifications.filter(n => !(n.type === 'comment' &&
    (normText(n.actorName || '') === 'test' || (n.actorId && testIds.has(n.actorId)))));
  if (notifications.length !== oldLength) setJSON(STORE.notifications, notifications);
}

function savePosts() {
  if (!setJSON(STORE.posts, posts)) {
    toast('Stockage local plein : la publication n’a pas pu être enregistrée.');
  }
  updateStats();
  renderBestPlaces();
  renderUserProfileSection();
}

function saveNotifications() {
  setJSON(STORE.notifications, notifications);
  renderNotifications();
}

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('echos_media_db', 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('media')) {
        req.result.createObjectStore('media');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function saveMedia(id, blob) {
  return new Promise((resolve, reject) => {
    if (!db) return reject(Error('Stockage média indisponible'));
    const tx = db.transaction('media', 'readwrite');
    tx.objectStore('media').put(blob, id);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

function readMedia(id) {
  return new Promise(resolve => {
    if (!id || !db) { resolve(null); return; }
    const req = db.transaction('media', 'readonly').objectStore('media').get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => resolve(null);
  });
}

/* ==========================================================================
   3. Hachage de mot de passe & Gestion Utilisateur + Admin
   ========================================================================== */
const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const newSalt = () => toHex(crypto.getRandomValues(new Uint8Array(16)));
async function sha256(t) {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)));
}
async function pbkdf2(password, saltHex) {
  const salt = Uint8Array.from(saltHex.match(/../g).map(h => parseInt(h, 16)));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return toHex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 120000, hash: 'SHA-256' }, key, 256));
}

function isAdmin() {
  return Boolean(currentUser && currentUser.role === 'admin');
}

function canDeletePost(post) {
  if (!post || !currentUser) return false;
  return post.authorId === currentUser.id || currentUser.role === 'admin';
}

function syncUserInUsersStore(userObj) {
  if (!userObj) return;
  const users = getJSON(STORE.users, []);
  const idx = users.findIndex(u => u.id === userObj.id || u.key === userObj.key);
  if (idx >= 0) {
    users[idx] = { ...users[idx], ...userObj };
  }
  setJSON(STORE.users, users);
  setJSON(STORE.session, currentUser);
}

function updateAuthUI() {
  const authOpenBtn = $('#authOpen');
  const profileBtn = $('#profileBtn');

  if (currentUser) {
    authOpenBtn?.classList.add('hidden');
    profileBtn?.classList.remove('hidden');
    const pfpSrc = currentUser.pfp || buildAvatarFallback(currentUser.name);
    profileBtn.innerHTML = `<img src="${esc(pfpSrc)}" alt="${esc(currentUser.name)}">`;
    profileBtn.querySelector('img').onerror = function () {
      this.replaceWith(document.createTextNode((currentUser.name || '?').slice(0, 1).toUpperCase()));
    };
    $('#profileName').textContent = `Bonjour, ${currentUser.name}${isAdmin() ? ' · Admin' : ''}`;
    $('#profileModalAddress').textContent = currentUser.address ? `Adresse : ${currentUser.address}` : 'Adresse non renseignée';
  } else {
    authOpenBtn?.classList.remove('hidden');
    profileBtn?.classList.add('hidden');
    $('#profileName').textContent = 'Mon compte';
    $('#profileModalAddress').textContent = 'Adresse non renseignée';
  }

  renderUserProfileSection();
}

function requireLogin() {
  if (currentUser) return true;
  setAuthMode('login');
  openDialog('authDialog');
  toast('Connectez-vous pour participer à la communauté.');
  return false;
}

function setAuthMode(mode) {
  authMode = mode;
  $('#authTitle').textContent = mode === 'login' ? 'Ravi de vous revoir.' : 'Rejoignez la communauté.';
  $('#authIntro').textContent = mode === 'login'
    ? 'Connectez-vous pour publier et interagir avec la communauté.'
    : 'Créez un profil local pour partager vos découvertes.';
  $('#authSubmit').textContent = mode === 'login' ? 'Se connecter' : 'Créer mon compte';
  $('#authSwitch').innerHTML = mode === 'login'
    ? 'Nouveau ici ? <button type="button" id="switchMode">Créer un compte</button>'
    : 'Déjà membre ? <button type="button" id="switchMode">Se connecter</button>';
}

async function handleAuth(e) {
  e.preventDefault();
  const name = $('#authName').value.trim();
  const password = $('#authPassword').value;
  if (name.length < 2 || password.length < 4) return;
  if (!window.crypto?.subtle) {
    toast('Ouvrez le site en https ou sur localhost pour utiliser la connexion.');
    return;
  }

  const users = getJSON(STORE.users, []);
  const key = name.toLocaleLowerCase();
  const existing = users.find(u => u.key === key);

  if (authMode === 'register') {
    if (existing) { toast('Ce nom est déjà utilisé.'); return; }
    const salt = newSalt();
    const newUser = {
      id: 'u_' + key + '_' + Date.now().toString(36),
      key,
      name,
      address: '',
      pfp: buildAvatarFallback(name),
      role: 'user',
      salt,
      passwordHash: await pbkdf2(password, salt)
    };
    users.push(newUser);
    setJSON(STORE.users, users);
    currentUser = {
      id: newUser.id,
      key: newUser.key,
      name: newUser.name,
      address: newUser.address,
      pfp: newUser.pfp,
      role: newUser.role
    };
  } else {
    if (!existing) { toast('Nom ou mot de passe incorrect.'); return; }
    if (existing.salt) {
      if (existing.passwordHash !== await pbkdf2(password, existing.salt)) {
        toast('Nom ou mot de passe incorrect.');
        return;
      }
    } else {
      if (existing.passwordHash !== await sha256(password)) {
        toast('Nom ou mot de passe incorrect.');
        return;
      }
      existing.salt = newSalt();
      existing.passwordHash = await pbkdf2(password, existing.salt);
      setJSON(STORE.users, users);
    }
    const resolvedId = existing.id || ('u_' + key);
    currentUser = {
      id: resolvedId,
      key: existing.key,
      name: existing.name,
      address: existing.address || '',
      pfp: existing.pfp || buildAvatarFallback(existing.name),
      role: existing.role || 'user'
    };
    if (!existing.id) {
      existing.id = resolvedId;
      setJSON(STORE.users, users);
    }
  }

  setJSON(STORE.session, currentUser);
  updateAuthUI();
  closeDialog($('#authDialog'));
  $('#authForm').reset();
  toast(`Bienvenue ${currentUser.name} !`);
  renderFeed();
  renderNotifications();
}

function handleAdminLogin(e) {
  e.preventDefault();
  const expectedCode = localStorage.getItem(STORE.adminCode) || DEFAULT_ADMIN_CODE;
  const entered = ($('#adminPasscodeInput')?.value || '').trim();
  if (!entered || entered !== expectedCode) {
    toast('Code administrateur incorrect.');
    return;
  }

  const baseName = currentUser?.name || 'Administrateur ECHOS';
  const baseId = currentUser?.id || 'admin_echos';
  currentUser = {
    id: baseId,
    key: (currentUser?.key || baseName.toLocaleLowerCase()),
    name: baseName,
    address: currentUser?.address || '',
    pfp: currentUser?.pfp || buildAvatarFallback(baseName),
    role: 'admin'
  };

  setJSON(STORE.session, currentUser);
  $('#adminPasscodeInput').value = '';
  updateAuthUI();
  renderFeed();
  renderNotifications();
  toast('Connecté en tant qu’administrateur.');
}

function handleAdminLogout() {
  if (!currentUser) return;
  currentUser = { ...currentUser, role: 'user' };
  setJSON(STORE.session, currentUser);
  updateAuthUI();
  renderFeed();
  renderNotifications();
  toast('Mode administrateur quitté.');
}


async function handleProfileSettings(e) {
  e.preventDefault();
  if (!currentUser) { toast('Connectez-vous pour modifier vos paramètres.'); return; }
  const users = getJSON(STORE.users, []);
  const user = users.find(u => u.id === currentUser.id || u.key === currentUser.key);
  if (!user || !user.salt || !user.passwordHash) {
    toast('Ce profil ne possède pas de mot de passe modifiable.');
    return;
  }
  const currentPassword = $('#settingsCurrentPassword')?.value || '';
  if (user.passwordHash !== await pbkdf2(currentPassword, user.salt)) {
    toast('Le mot de passe actuel est incorrect.'); return;
  }
  const nextName = ($('#settingsUsername')?.value || '').trim();
  const newPassword = $('#settingsNewPassword')?.value || '';
  const confirm = $('#settingsConfirmPassword')?.value || '';
  if (nextName.length < 2) { toast('Le nom doit contenir au moins 2 caractères.'); return; }
  const nextKey = nextName.toLocaleLowerCase();
  if (users.some(u => u.id !== user.id && u.key === nextKey)) { toast('Ce nom d’utilisateur est déjà utilisé.'); return; }
  if (newPassword && newPassword.length < 4) { toast('Le nouveau mot de passe doit contenir au moins 4 caractères.'); return; }
  if (newPassword !== confirm) { toast('La confirmation du mot de passe ne correspond pas.'); return; }
  const oldName = user.name;
  user.name = nextName;
  user.key = nextKey;
  if (newPassword) {
    user.salt = newSalt();
    user.passwordHash = await pbkdf2(newPassword, user.salt);
  }
  setJSON(STORE.users, users);
  currentUser = { ...currentUser, name: nextName, key: nextKey };
  setJSON(STORE.session, currentUser);
  posts = posts.map(post => post.authorId === currentUser.id ? { ...post, author: nextName } : post);
  setJSON(STORE.posts, posts);
  updateAuthUI(); renderFeed(); renderUserProfileSection();
  $('#profileSettingsForm')?.reset();
  closeDialog($('#profileSettingsDialog'));
  toast(oldName !== nextName ? 'Profil mis à jour.' : 'Mot de passe mis à jour.');
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function handleProfileUpdate(e) {
  e.preventDefault();
  if (!currentUser) {
    const newName = ($('#profileNameInput')?.value || '').trim();
    if (newName.length < 2) {
      toast('Connectez-vous ou saisissez un nom d’au moins 2 caractères.');
      return;
    }
    const addr = ($('#profileAddressInput')?.value || '').trim();
    const file = $('#profilePfpInput')?.files?.[0];
    let pfp = buildAvatarFallback(newName);
    if (file) {
      if (!file.type.startsWith('image/')) { toast('Choisissez un fichier image.'); return; }
      if (file.size > 2 * 1024 * 1024) { toast('Photo de profil limitée à 2 Mo.'); return; }
      pfp = await readFileAsDataUrl(file);
    }
    currentUser = {
      id: 'u_' + newName.toLocaleLowerCase().replace(/\s+/g, '_') + '_' + Date.now().toString(36),
      key: newName.toLocaleLowerCase(),
      name: newName,
      address: addr,
      pfp,
      role: 'user'
    };
    setJSON(STORE.session, currentUser);
    updateAuthUI();
    renderFeed();
    renderNotifications();
    toast('Profil créé et enregistré.');
    return;
  }

  const nextName = ($('#profileNameInput')?.value || '').trim();
  const nextAddress = ($('#profileAddressInput')?.value || '').trim();
  const file = $('#profilePfpInput')?.files?.[0];

  if (nextName.length < 2) {
    toast('Le nom doit contenir au moins 2 caractères.');
    return;
  }

  let nextPfp = currentUser.pfp || buildAvatarFallback(nextName);
  if (file) {
    if (!file.type.startsWith('image/')) {
      toast('Choisissez un fichier image pour la photo de profil.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      toast('La photo de profil doit faire moins de 2 Mo.');
      return;
    }
    nextPfp = await readFileAsDataUrl(file);
  }

  const previousName = currentUser.name;
  currentUser = {
    ...currentUser,
    name: nextName,
    address: nextAddress,
    pfp: nextPfp
  };

  posts = posts.map(p => (
    p.authorId === currentUser.id || (!p.authorId && p.author === previousName)
      ? { ...p, authorId: currentUser.id, author: nextName, authorPfp: nextPfp }
      : p
  ));
  savePosts();
  syncUserInUsersStore(currentUser);
  if ($('#profilePfpInput')) $('#profilePfpInput').value = '';
  updateAuthUI();
  renderFeed();
  renderDetailIfOpen();
  toast('Profil mis à jour.');
}

function renderUserProfileSection() {
  const nameEl = $('#userDisplayName');
  const addrEl = $('#userDisplayAddress');
  const statsEl = $('#userDisplayStats');
  const pfpEl = $('#userPfpPreview');
  const roleBadge = $('#userRoleBadge');
  const adminLogoutBtn = $('#adminLogoutBtn');
  const broadcastForm = $('#adminBroadcastForm');

  if (!currentUser) {
    if (nameEl) nameEl.textContent = 'Visiteur (non connecté)';
    if (addrEl) addrEl.textContent = 'Adresse non renseignée';
    if (statsEl) statsEl.textContent = 'Connectez-vous pour publier';
    if (pfpEl) pfpEl.src = buildAvatarFallback('?');
    if (roleBadge) {
      roleBadge.textContent = 'Visiteur';
      roleBadge.classList.remove('is-admin');
    }
    adminLogoutBtn?.classList.add('hidden');
    broadcastForm?.classList.add('hidden');
    return;
  }

  const userPostCount = posts.filter(p => p.authorId === currentUser.id || (!p.authorId && p.author === currentUser.name)).length;
  if (nameEl) nameEl.textContent = currentUser.name;
  if (addrEl) addrEl.textContent = currentUser.address ? `Adresse : ${currentUser.address}` : 'Adresse non renseignée';
  if (statsEl) statsEl.textContent = `${userPostCount} publication${userPostCount > 1 ? 's' : ''}`;
  if (pfpEl) {
    pfpEl.src = currentUser.pfp || buildAvatarFallback(currentUser.name);
    pfpEl.onerror = () => { pfpEl.src = buildAvatarFallback(currentUser.name); };
  }

  if (roleBadge) {
    roleBadge.textContent = isAdmin() ? 'Administrateur' : 'Membre';
    roleBadge.classList.toggle('is-admin', isAdmin());
  }

  const nameInput = $('#profileNameInput');
  const addrInput = $('#profileAddressInput');
  if (nameInput && document.activeElement !== nameInput) nameInput.value = currentUser.name || '';
  if (addrInput && document.activeElement !== addrInput) addrInput.value = currentUser.address || '';

  adminLogoutBtn?.classList.toggle('hidden', !isAdmin());
  broadcastForm?.classList.toggle('hidden', !isAdmin());
}

/* ==========================================================================
   4. Système de Notifications (J'aime, Commentaires & Diffusion Admin)
   ========================================================================== */
function pushNotification({ recipientId, type, actorName, message, postId = null }) {
  notifications.unshift({
    id: 'n_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    recipientId,
    type,
    actorName,
    message,
    postId,
    readBy: [],
    createdAt: Date.now()
  });
  saveNotifications();
}

function handleAdminBroadcast(e) {
  e.preventDefault();
  if (!isAdmin()) {
    toast('Action réservée aux administrateurs.');
    return;
  }
  const input = $('#adminBroadcastInput');
  const msg = (input?.value || '').trim();
  if (!msg) return;

  pushNotification({
    recipientId: 'ALL',
    type: 'admin_broadcast',
    actorName: currentUser.name,
    message: msg
  });
  input.value = '';
  toast('Notification envoyée à tous les utilisateurs.');
}

function getVisibleNotifications() {
  const userId = currentUser?.id || '__guest__';
  return notifications.filter(n => {
    const forUser = n.recipientId === 'ALL' || (currentUser && n.recipientId === userId);
    if (!forUser) return false;
    if (notifFilter === 'activity') return n.type === 'like' || n.type === 'comment';
    if (notifFilter === 'broadcast') return n.type === 'admin_broadcast';
    return true;
  });
}

function markAllNotificationsRead() {
  if (!currentUser) {
    toast('Connectez-vous pour gérer vos notifications.');
    return;
  }
  notifications.forEach(n => {
    if ((n.recipientId === 'ALL' || n.recipientId === currentUser.id) && !n.readBy.includes(currentUser.id)) {
      n.readBy.push(currentUser.id);
    }
  });
  saveNotifications();
}

function renderNotifications() {
  const listEl = $('#notificationsList');
  const navBadge = $('#navNotifBadge');
  const tabBadge = $('#notifAllBadge');

  const allForUser = notifications.filter(
    n => n.recipientId === 'ALL' || (currentUser && n.recipientId === currentUser.id)
  );
  const unreadCount = currentUser
    ? allForUser.filter(n => !n.readBy.includes(currentUser.id)).length
    : allForUser.length;

  [navBadge, tabBadge].forEach(badge => {
    if (!badge) return;
    badge.textContent = String(unreadCount);
    badge.classList.toggle('hidden', unreadCount === 0);
  });

  if (!listEl) return;
  const visible = getVisibleNotifications();
  if (!visible.length) {
    listEl.innerHTML = '<div class="empty-feed">Aucune notification dans cette catégorie.</div>';
    return;
  }

  const labelByType = {
    like: "Nouveau J'aime",
    comment: 'Nouveau commentaire',
    admin_broadcast: 'Message Admin (Tous les utilisateurs)'
  };

  listEl.innerHTML = visible.map(n => {
    const isUnread = currentUser ? !n.readBy.includes(currentUser.id) : true;
    return `<article class="notif-item type-${esc(n.type)} ${isUnread ? 'unread' : ''}">
      <div class="notif-item-head">
        <span class="notif-kind">${esc(labelByType[n.type] || n.type)}</span>
        <span>${new Date(n.createdAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</span>
      </div>
      <p>${esc(n.message)}</p>
    </article>`;
  }).join('');
}

/* ==========================================================================
   5. Chargement des données JSON & Résolution dynamique des photos
   ========================================================================== */
const govName = id => governorates.find(g => g.id === id)?.name || id;
function ratingFor(id) {
  const rated = posts.filter(p => p.monumentId === id && Number(p.rating) > 0);
  return rated.length
    ? { avg: rated.reduce((s, p) => s + Number(p.rating), 0) / rated.length, count: rated.length }
    : { avg: 0, count: 0 };
}
const getRankedMonuments = () => monuments
  .map(m => ({ ...m, ...ratingFor(m.id) }))
  .sort((a, b) => b.avg - a.avg || b.count - a.count);

async function loadData() {
  try {
    const getOr = (url, fallback) => fetch(url).then(r => (r.ok ? r.json() : fallback)).catch(() => fallback);
    const must = (url, label) => fetch(url).then(r => { if (!r.ok) throw Error(label); return r.json(); });
    const [g, m, images] = await Promise.all([
      must(API + 'governorates.json', 'Gouvernorats'),
      must(API + 'monuments.json', 'Monuments'),
      getOr(API + 'monument-images.json', { images: {} })
    ]);
    governorates = g.regions || [];
    imageCatalog = images.images || {};
    heroCatalog = Array.isArray(images.hero) ? images.hero : [];
    monuments = [...(m.monuments || []), ...getJSON(STORE.custom, [])];
  } catch (err) {
    $('#monumentGrid').innerHTML = `<div class="empty-feed">Impossible de charger les données (${esc(err.message)}). Lancez le site avec un serveur local (voir README).</div>`;
    console.error(err);
    return false;
  }

  [renderGovernorates, renderMonuments, populateMonumentSelect, updateStats, renderBestPlaces, syncMapPins].forEach(step => {
    try { step(); } catch (err) { console.error('Étape « ' + step.name + ' » en échec', err); }
  });
  return true;
}

function updateStats() {
  $('#postCount').textContent = posts.length;
  $('#monumentCount').textContent = monuments.length ? `${monuments.length}+` : '0';
}

const imageURLs = new Map();
const imageMeta = new Map();
const imageJobs = new Map();
const remoteJobs = new Map();
const remotePhotos = new Map();
let photoCache = getJSON(STORE.photos, {});
const BAD_FILE = /(carte|map|locator|location|logo|flag|drapeau|blason|coat[_ ]of|plan[_ ]|diagram|schema)/i;

async function wikiPageImages(titles, size = 900) {
  if (!titles.length) return {};
  const url = `${WIKI_API}?action=query&format=json&origin=*&redirects=1&prop=pageimages&piprop=thumbnail%7Cname&pithumbsize=${size}&pilimit=50&titles=${encodeURIComponent(titles.join('|'))}`;
  const r = await fetch(url);
  if (!r.ok) throw Error('Wikipédia ' + r.status);
  const q = (await r.json()).query || {};
  const alias = {};
  (q.normalized || []).forEach(n => { alias[n.from] = n.to; });
  (q.redirects || []).forEach(n => { alias[n.from] = n.to; });
  const byTitle = {};
  Object.values(q.pages || {}).forEach(p => {
    if (p.thumbnail) byTitle[p.title] = { src: p.thumbnail.source, w: p.thumbnail.width, h: p.thumbnail.height, file: p.pageimage };
  });
  const out = {};
  titles.forEach(t => {
    let k = t, n = 0;
    while (alias[k] && n++ < 4) k = alias[k];
    if (byTitle[k]) out[t] = byTitle[k];
  });
  return out;
}

const commonsFilePage = file => (file ? `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(file)}` : '');

async function commonsSearch(query) {
  const url = `${COMMONS_API}?action=query&format=json&origin=*&generator=search&gsrnamespace=6&gsrlimit=8&gsrsearch=${encodeURIComponent(query)}&prop=imageinfo&iiprop=url%7Cmime%7Cextmetadata&iiurlwidth=900`;
  const r = await fetch(url);
  if (!r.ok) throw Error('Commons ' + r.status);
  const pages = Object.values((await r.json()).query?.pages || {}).sort((a, b) => (a.index || 0) - (b.index || 0));
  for (const p of pages) {
    const ii = p.imageinfo?.[0];
    if (!ii || ii.mime !== 'image/jpeg' || !ii.thumburl || BAD_FILE.test(p.title)) continue;
    const meta = ii.extmetadata || {};
    return {
      src: ii.thumburl,
      page: ii.descriptionurl || '',
      author: htmlToText(meta.Artist?.value),
      license: htmlToText(meta.LicenseShortName?.value)
    };
  }
  return null;
}

const needsRemote = m => !m.photoId && !(imageCatalog[m.id]?.kind === 'photograph' && imageCatalog[m.id].src);

async function fetchRemoteBatch(list) {
  const now = Date.now(), missing = [];
  list.forEach(m => {
    const c = photoCache[m.id];
    if (c && now - c.t < (c.none ? 2 : 14) * DAY) {
      if (c.src) remotePhotos.set(m.id, c);
    } else {
      missing.push(m);
    }
  });
  if (!missing.length) return;

  const found = new Map();
  let netOK = true;
  const withWiki = missing.filter(m => m.wiki), chunks = [];
  for (let i = 0; i < withWiki.length; i += 20) chunks.push(withWiki.slice(i, i + 20));
  await Promise.all(chunks.map(async chunk => {
    try {
      const res = await wikiPageImages(chunk.map(m => String(m.wiki).replace(/_/g, ' ')));
      chunk.forEach(m => {
        const r = res[String(m.wiki).replace(/_/g, ' ')];
        if (r && !BAD_FILE.test(r.file || '')) {
          found.set(m.id, { src: r.src, page: commonsFilePage(r.file), author: '', license: '' });
        }
      });
    } catch (e) { netOK = false; console.warn('Photos Wikipédia indisponibles', e); }
  }));

  const rest = missing.filter(m => !found.has(m.id));
  for (let i = 0; i < rest.length && netOK; i += 4) {
    await Promise.all(rest.slice(i, i + 4).map(async m => {
      try {
        const r = await commonsSearch(m.photoSearch || `${m.name} ${m.city} Tunisie`);
        if (r) found.set(m.id, r);
      } catch { netOK = false; }
    }));
  }

  missing.forEach(m => {
    const r = found.get(m.id);
    if (r) { photoCache[m.id] = { ...r, t: now }; remotePhotos.set(m.id, photoCache[m.id]); }
    else if (netOK) photoCache[m.id] = { none: true, t: now };
  });
  setJSON(STORE.photos, photoCache);
}

function ensureRemote(list) {
  const todo = list.filter(m => needsRemote(m) && !remoteJobs.has(m.id));
  if (todo.length) {
    const job = fetchRemoteBatch(todo).catch(e => console.warn(e));
    todo.forEach(m => remoteJobs.set(m.id, job));
  }
  return Promise.all(list.map(m => remoteJobs.get(m.id)).filter(Boolean));
}

function creditHTML(id) {
  const meta = imageMeta.get(id);
  if (!meta) return '';
  if (meta.kind === 'own' || meta.kind === 'fallback') return '';
  if (meta.kind === 'illustration') {
    return '<span class="credit-note">Illustration locale de remplacement.</span>';
  }
  const e = meta.kind === 'catalog' ? imageCatalog[id] : meta;
  const who = esc(e.author || (meta.kind === 'catalog' ? 'Auteur non indiqué' : 'Wikimedia Commons'));
  const lic = e.license ? ` · ${esc(e.license)}` : '';
  const link = e.filePage || e.page;
  return `Photo : ${who}${lic}${link ? ` · <a href="${safeUrl(link)}" target="_blank" rel="noopener">Source</a>` : ''}`;
}

function updateCredit(id) {
  document.querySelectorAll(`[data-credit-for="${CSS.escape(id)}"]`).forEach(el => {
    el.innerHTML = creditHTML(id);
  });
}

function paintImage(m, src) {
  document.querySelectorAll(`[data-img-for="${CSS.escape(m.id)}"]`).forEach(box => {
    if (box.dataset.src === src) return;
    const img = new Image();
    img.alt = m.name;
    img.decoding = 'async';
    img.src = src;
    img.onerror = () => {
      img.src = buildDynamicFallbackSvg(m.name, govName(m.governorateId));
    };
    box.querySelector(':scope > img')?.remove();
    box.querySelector(':scope > .image-placeholder')?.remove();
    box.prepend(img);
    box.dataset.src = src;
    box.classList.remove('image-unavailable');
  });
  updateCredit(m.id);
}

async function applyImage(m) {
  if (imageURLs.has(m.id)) { paintImage(m, imageURLs.get(m.id)); return; }
  if (imageJobs.has(m.id)) return imageJobs.get(m.id);

  const job = (async () => {
    const candidates = [];
    const entry = imageCatalog[m.id];
    const remote = remotePhotos.get(m.id);

    if (m.photoId) {
      const blob = await readMedia(m.photoId);
      if (blob) candidates.push({ src: URL.createObjectURL(blob), meta: { kind: 'own' } });
    }
    if (entry?.kind === 'photograph' && entry.src) {
      candidates.push({ src: entry.src, meta: { kind: 'catalog' } });
    }
    if (remote?.src) {
      candidates.push({
        src: remote.src,
        meta: { kind: 'remote', author: remote.author, license: remote.license, page: remote.page }
      });
    }
    if (entry?.src && entry.kind !== 'photograph') {
      candidates.push({ src: entry.src, meta: { kind: 'illustration' } });
    }
    candidates.push({ src: `./assets/monuments/${encodeURIComponent(m.id)}.svg`, meta: { kind: 'illustration' } });

    for (const c of candidates) {
      if (await probe(c.src)) {
        imageURLs.set(m.id, c.src);
        imageMeta.set(m.id, c.meta);
        paintImage(m, c.src);
        return;
      }
    }

    const dynFallback = buildDynamicFallbackSvg(m.name, govName(m.governorateId));
    imageURLs.set(m.id, dynFallback);
    imageMeta.set(m.id, { kind: 'fallback' });
    paintImage(m, dynFallback);
  })().finally(() => imageJobs.delete(m.id));

  imageJobs.set(m.id, job);
  return job;
}

async function loadMonumentImages(items = monuments.slice(0, visibleCount)) {
  items.filter(m => imageURLs.has(m.id)).forEach(m => paintImage(m, imageURLs.get(m.id)));
  const pending = items.filter(m => !imageURLs.has(m.id));
  await ensureRemote(pending);
  pending.forEach((m, i) => setTimeout(() => applyImage(m), i * 60));
}

/* ==========================================================================
   6. Diaporama d'accueil, Carte MapLibre & Sélecteur d'épingle
   ========================================================================== */
const HERO_PLACES = ['Sidi Bou Saïd', "Amphithéâtre d'El Jem", 'Dougga', 'Grande Mosquée de Kairouan', 'Médina de Tunis'];

async function loadHeroSlides() {
  if (heroCatalog.length) {
    return heroCatalog.filter(s => s.src).map(s => ({
      src: s.src,
      label: s.label || '',
      credit: s.credit || [s.author, s.license].filter(Boolean).join(' · '),
      page: s.filePage || ''
    }));
  }
  const cached = getJSON(STORE.hero, null);
  if (cached && Date.now() - cached.t < 7 * DAY && cached.slides?.length) return cached.slides;
  const res = await wikiPageImages(HERO_PLACES, 1400);
  const slides = HERO_PLACES.map(t => (
    res[t] && res[t].w >= 900 && res[t].w / res[t].h >= 1.2 && !BAD_FILE.test(res[t].file || '')
      ? { src: res[t].src, label: t, credit: 'Wikimedia Commons', page: commonsFilePage(res[t].file) }
      : null
  )).filter(Boolean);
  if (slides.length) setJSON(STORE.hero, { t: Date.now(), slides });
  return slides;
}

async function initHero() {
  const photo = $('#heroPhoto'), box = $('#heroSlides');
  if (!photo || !box) return;
  let slides = [];
  try { slides = await loadHeroSlides(); } catch (e) { console.warn('Photos d’accueil indisponibles', e); }

  const shown = [];
  let index = 0, timer = null;

  const show = i => {
    index = i;
    box.querySelectorAll('.hero-slide').forEach((el, k) => el.classList.toggle('active', k === i));
    const s = shown[i];
    if (!s) return;
    $('#heroPlace').textContent = s.label ? '⌖ ' + s.label : '';
    $('#heroPlace').hidden = !s.label;
    const credit = $('#heroCredit');
    credit.hidden = !s.credit && !s.page;
    credit.textContent = 'Photo : ' + (s.credit || 'Wikimedia Commons');
    credit.href = s.page ? s.page.replace(/^(?!https:\/\/).*/, '#') : '#';
    $('#heroDots').querySelectorAll('button').forEach((b, k) => b.classList.toggle('active', k === i));
  };

  const renderDots = () => {
    $('#heroDots').innerHTML = shown.length > 1
      ? shown.map((_, k) => `<button type="button" aria-label="Photo ${k + 1}"></button>`).join('')
      : '';
    $('#heroDots').querySelectorAll('button').forEach((b, k) => b.classList.toggle('active', k === index));
  };

  const addSlide = s => {
    const fig = document.createElement('figure');
    fig.className = 'hero-slide';
    const img = new Image();
    img.src = s.src;
    img.alt = s.label ? `${s.label}, Tunisie` : 'Patrimoine de Tunisie';
    img.decoding = 'async';
    fig.append(img);
    box.append(fig);
    shown.push(s);
    photo.classList.add('has-photo');
    renderDots();
    if (shown.length === 1) show(0);
    if (shown.length === 2 && !prefersReducedMotion()) {
      timer = setInterval(() => { if (!document.hidden) show((index + 1) % shown.length); }, 6500);
    }
  };

  for (const s of slides) {
    if (await probe(s.src)) addSlide(s);
  }
  if (!shown.length) {
    addSlide({ src: buildDynamicFallbackSvg('ECHOS TUNISIE', 'PATRIMOINE VIVANT'), label: 'Tunisie', credit: '' });
  }

  $('#heroDots').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    show([...b.parentNode.children].indexOf(b));
    if (timer) { clearInterval(timer); timer = null; }
  });
}

const pins = new Map();
const TUNISIA_BOUNDS = [[7.0, 30.0], [11.9, 37.8]];

function initTunisiaMap() {
  const container = document.getElementById('mapCanvas');
  if (typeof maplibregl === 'undefined' || !container) return;
  tunisiaMap = new maplibregl.Map({
    container: 'mapCanvas',
    style: 'https://tiles.openfreemap.org/styles/positron',
    center: [9.6, 33.9],
    zoom: 5,
    minZoom: 5,
    maxZoom: 18,
    maxBounds: TUNISIA_BOUNDS,
    attributionControl: true,
    cooperativeGestures: true
  });
  tunisiaMap.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
  tunisiaMap.on('style.load', () => {
    (tunisiaMap.getStyle().layers || []).forEach(layer => {
      if (layer.type !== 'symbol') return;
      const textField = tunisiaMap.getLayoutProperty(layer.id, 'text-field');
      if (!textField || !JSON.stringify(textField).includes('name')) return;
      tunisiaMap.setLayoutProperty(layer.id, 'text-field', ['coalesce', ['get', 'name:latin'], ['get', 'name:en'], ['get', 'name']]);
    });
  });
  tunisiaMap.once('load', () => {
    tunisiaMap.fitBounds(TUNISIA_BOUNDS, { padding: 8, duration: 0 });
    tunisiaMap.setMinZoom(tunisiaMap.getZoom());
  });
  window.addEventListener('resize', () => tunisiaMap.resize());
  syncMapPins();
}

function syncMapPins() {
  if (!tunisiaMap || typeof maplibregl === 'undefined') return;
  monuments.forEach(m => {
    if (pins.has(m.id)) return;
    const lng = Number(m.lon), lat = Number(m.lat);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'map-pin';
    el.title = m.name;
    el.setAttribute('aria-label', `Ouvrir la fiche : ${m.name}`);
    el.innerHTML = '<i></i>';
    el.addEventListener('click', ev => { ev.stopPropagation(); openMonument(m.id); });
    pins.set(m.id, new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([lng, lat]).addTo(tunisiaMap));
  });
}

function highlightPin(id) {
  pins.forEach((mk, k) => mk.getElement().classList.toggle('active', k === id));
}

function mapTo(m, { scroll = false } = {}) {
  if (!m || !tunisiaMap) return;
  const lng = Number(m.lon), lat = Number(m.lat);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
  syncMapPins();
  highlightPin(m.id);
  tunisiaMap.flyTo({ center: [lng, lat], zoom: Math.max(tunisiaMap.getZoom(), 11), essential: true });
  if (scroll) $('#map').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function resetMap() {
  highlightPin(null);
  tunisiaMap?.fitBounds(TUNISIA_BOUNDS, { padding: 8, duration: 800 });
}

/* ---------- Sélecteur de carte pour l'ajout d'un monument ---------- */
let pickerMap = null;
let pickerMarker = null;

function setPickedMonumentCoords(lat, lon) {
  const latInput = $('#newMonumentLat');
  const lonInput = $('#newMonumentLon');
  const badge = $('#newMonumentCoordsText');

  if (latInput) latInput.value = Number(lat).toFixed(6);
  if (lonInput) lonInput.value = Number(lon).toFixed(6);
  if (badge) {
    badge.textContent = `Épinglé : ${Number(lat).toFixed(4)}° N, ${Number(lon).toFixed(4)}° E`;
    badge.classList.add('is-set');
  }
}

function placePickerPin(lat, lon) {
  if (!pickerMap || typeof maplibregl === 'undefined') return;
  setPickedMonumentCoords(lat, lon);

  if (!pickerMarker) {
    const el = document.createElement('div');
    el.className = 'picker-pin';
    el.title = 'Déplacez pour ajuster la position';
    pickerMarker = new maplibregl.Marker({ element: el, draggable: true })
      .setLngLat([lon, lat])
      .addTo(pickerMap);

    pickerMarker.on('dragend', () => {
      const pos = pickerMarker.getLngLat();
      setPickedMonumentCoords(pos.lat, pos.lng);
    });
  } else {
    pickerMarker.setLngLat([lon, lat]);
  }
}

function initMonumentPickerMap() {
  const container = document.getElementById('newMonumentMapPicker');
  if (!container || typeof maplibregl === 'undefined') return;

  if (!pickerMap) {
    pickerMap = new maplibregl.Map({
      container: 'newMonumentMapPicker',
      style: 'https://tiles.openfreemap.org/styles/positron',
      center: [9.6, 34.2],
      zoom: 5.2,
      minZoom: 5,
      maxZoom: 18,
      maxBounds: TUNISIA_BOUNDS,
      attributionControl: false
    });
    pickerMap.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

    pickerMap.on('click', e => {
      placePickerPin(e.lngLat.lat, e.lngLat.lng);
    });
  }

  requestAnimationFrame(() => pickerMap.resize());
}

function resetMonumentPicker() {
  if (pickerMarker) {
    pickerMarker.remove();
    pickerMarker = null;
  }
  if ($('#newMonumentLat')) $('#newMonumentLat').value = '';
  if ($('#newMonumentLon')) $('#newMonumentLon').value = '';
  const badge = $('#newMonumentCoordsText');
  if (badge) {
    badge.textContent = "Cliquez sur la carte pour placer l'épingle";
    badge.classList.remove('is-set');
  }
}

/* ==========================================================================
   7. Monuments, Fiche détaillée, Fil communauté & Suppression sécurisée
   ========================================================================== */
function renderGovernorates() {
  $('#govCount').textContent = governorates.length;
  const opt = g => `<option value="${esc(g.id)}">${esc(g.name)}</option>`;
  $('#quickGovs').innerHTML = governorates.slice(0, 12)
    .map(g => `<button class="gov-chip" data-gov="${esc(g.id)}">${esc(g.name)}</button>`).join('')
    + '<button class="gov-chip" data-gov="all">Toutes les régions ↗</button>';
  $('#govFilter').innerHTML = '<option value="all">Tous les gouvernorats</option>' + governorates.map(opt).join('');
  $('#regionNav').innerHTML = '<button class="active" data-gov="all">Tout le pays</button>'
    + governorates.map(g => `<button data-gov="${esc(g.id)}">${esc(g.name)}</button>`).join('');
  $('#newMonumentGov').innerHTML = '<option value="">Choisir un gouvernorat</option>' + governorates.map(opt).join('');
}

function populateMonumentSelect() {
  $('#postMonument').innerHTML = '<option value="">Choisir un monument</option>'
    + monuments.map(m => `<option value="${esc(m.id)}">${esc(m.name)} — ${esc(govName(m.governorateId))}</option>`).join('');
}

function cardMarkup(m, topId) {
  const r = ratingFor(m.id);
  return `<article class="monument-card" data-open-monument="${esc(m.id)}" tabindex="0" role="button" aria-label="Voir les détails de ${esc(m.name)}">
    <div class="monument-image" data-img-for="${esc(m.id)}">
      <div class="image-tag">${esc(govName(m.governorateId)).toUpperCase()}</div>
      ${topId === m.id ? '<div class="top-rated-tag">★ MIEUX NOTÉ</div>' : ''}
      <div class="image-placeholder"></div>
    </div>
    <div class="monument-body">
      <div class="monument-location">${esc(m.city)} · ${esc(govName(m.governorateId))}</div>
      <h3>${esc(m.name)}</h3>
      <p>${esc(m.description)}</p>
      <div class="card-rating"><span>${r.count ? stars(r.avg) : '☆☆☆☆☆'}</span><b>${r.count ? r.avg.toFixed(1) + '/5' : 'Pas encore noté'}</b></div>
      <div class="monument-meta"><span>Voir les détails ↗</span><button class="experience-btn" data-map-pin="${esc(m.id)}">⌖ Carte</button></div>
    </div>
  </article>`;
}

function renderMonuments() {
  const q = normText($('#searchInput').value.trim());
  const ranked = getRankedMonuments();
  const topId = ranked[0]?.count > 0 ? ranked[0].id : null;
  const list = ranked.filter(m => (selectedGov === 'all' || m.governorateId === selectedGov)
    && (!q || normText(`${m.name} ${m.city} ${m.description} ${govName(m.governorateId)}`).includes(q)));
  const shown = list.slice(0, visibleCount);
  $('#monumentGrid').innerHTML = shown.length
    ? shown.map(m => cardMarkup(m, topId)).join('')
    : '<div class="empty-feed">Aucun monument ne correspond à votre recherche.</div>';
  $('#loadMore').classList.toggle('hidden', list.length <= visibleCount);
  $('#loadMore').textContent = `Voir plus de monuments (${Math.max(0, list.length - visibleCount)} restants) ↓`;
  loadMonumentImages(shown);
}

function renderBestPlaces() {
  const ranked = getRankedMonuments().filter(m => m.count > 0).slice(0, 4);
  $('#bestGrid').innerHTML = ranked.length
    ? ranked.map(m => `<article class="best-card" data-open-monument="${esc(m.id)}" tabindex="0" role="button" aria-label="Voir les détails de ${esc(m.name)}">
        <div class="best-image" data-img-for="${esc(m.id)}"><span>${esc(govName(m.governorateId))}</span></div>
        <div>
          <small>${esc(m.city)} · ${esc(govName(m.governorateId))}</small>
          <h3>${esc(m.name)}</h3>
          <div class="best-score"><span>${stars(m.avg)}</span><b>${m.avg.toFixed(1)}/5</b><small>(${m.count} avis)</small></div>
        </div>
      </article>`).join('')
    : '<div class="empty-feed">Les recommandations apparaîtront après les premières notes de visiteurs.</div>';
  loadMonumentImages(ranked);
}

function detailMarkup(m) {
  const id = m.id, r = ratingFor(id);
  const related = posts.filter(p => p.monumentId === id).sort((a, b) => b.createdAt - a.createdAt);
  const directions = `https://www.google.com/maps/dir/?api=1&destination=${Number(m.lat)},${Number(m.lon)}`;

  return `<div class="detail-hero" data-img-for="${esc(id)}">
      <div class="image-placeholder"></div>
      <span class="detail-gov">${esc(govName(m.governorateId))} · ${esc(m.city)}</span>
    </div>
    <div class="detail-content">
      <div class="eyebrow">FICHE DU PATRIMOINE</div>
      <h2>${esc(m.name)}</h2>
      <div class="detail-rating"><span>${r.count ? stars(r.avg) : '☆☆☆☆☆'}</span><b>${r.count ? r.avg.toFixed(1) + '/5' : 'Pas encore noté'}</b><small>${r.count} avis</small></div>
      <p>${esc(m.description)}</p>
      <p class="photo-credit" data-credit-for="${esc(id)}"></p>
      <div class="detail-facts">
        <span><b>Gouvernorat</b>${esc(govName(m.governorateId))}</span>
        <span><b>Ville</b>${esc(m.city)}</span>
        <span><b>Coordonnées</b>${Number(m.lat).toFixed(4)}, ${Number(m.lon).toFixed(4)}</span>
      </div>
      <div class="detail-buttons">
        <button class="primary-btn" data-detail-map="${esc(id)}">⌖ Voir sur la carte</button>
        <button class="outline-btn" data-experience="${esc(id)}">＋ Partager une expérience</button>
        <button class="outline-btn" data-share="${esc(id)}">⤴ Partager le lieu</button>
        <a class="wiki-link" href="${esc(directions)}" target="_blank" rel="noopener">Itinéraire ↗</a>
        ${m.wiki ? `<a class="wiki-link" href="https://fr.wikipedia.org/wiki/${encodeURIComponent(m.wiki)}" target="_blank" rel="noopener">Wikipédia ↗</a>` : ''}
      </div>
      <div class="detail-posts">
        <h3>Dernières publications <small>(${related.length})</small></h3>
        ${related.length ? related.map(p => `<article class="detail-post">
          <div class="detail-post-head"><b>${esc(p.author)}</b><span>${new Date(p.createdAt).toLocaleDateString('fr-FR')}</span></div>
          <p>${esc(p.text)}</p>
          <div class="detail-post-rating">${stars(p.rating)} · ♥ ${p.likes?.length || 0}</div>
          <div class="detail-post-media" data-detail-media="${esc(p.mediaId || '')}"></div>
          <div class="detail-comments">${(p.comments || []).slice(-3).map(c => `<div><b>${esc(c.author)} :</b> ${esc(c.text)}</div>`).join('')}</div>
        </article>`).join('') : '<div class="empty-feed">Aucune publication pour ce monument. Soyez le premier à partager votre visite.</div>'}
      </div>
    </div>`;
}

function renderDetail(m, keepScroll = false) {
  const card = $('#monumentDialog .modal-card'), top = keepScroll ? card.scrollTop : 0;
  $('#monumentDetail').innerHTML = detailMarkup(m);
  card.scrollTop = top;
  if (imageURLs.has(m.id)) paintImage(m, imageURLs.get(m.id));
  loadMonumentImages([m]);
  posts.filter(p => p.monumentId === m.id && p.mediaId).forEach(async p => {
    const blob = await readMedia(p.mediaId);
    const slot = $(`[data-detail-media="${CSS.escape(p.mediaId)}"]`);
    if (!blob || !slot) return;
    const media = document.createElement(blob.type.startsWith('video/') ? 'video' : 'img');
    media.src = URL.createObjectURL(blob);
    if (media.tagName === 'VIDEO') media.controls = true;
    else media.alt = 'Photo partagée par ' + p.author;
    media.onerror = () => { media.src = buildDynamicFallbackSvg(p.monumentName, p.author); };
    media.className = 'detail-post-media-item';
    slot.append(media);
  });
}

function openMonument(id) {
  const m = monuments.find(x => x.id === id);
  if (!m) return;
  detailId = id;
  try { renderDetail(m); } catch (err) { console.error('Fiche monument', err); }
  openDialog('monumentDialog');
  try { mapTo(m); } catch (err) { console.warn('Carte indisponible', err); }
}

function renderDetailIfOpen() {
  if (!detailId || !$('#monumentDialog')?.open) return;
  const m = monuments.find(x => x.id === detailId);
  if (m) renderDetail(m, true);
}

async function shareMonument(id) {
  const m = monuments.find(x => x.id === id);
  if (!m) return;
  const url = `${location.href.split(/[?#]/)[0]}?monument=${encodeURIComponent(id)}`;
  if (navigator.share) {
    try { await navigator.share({ title: `${m.name} — ECHOS`, text: m.description.slice(0, 120), url }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); toast('Lien copié dans le presse-papiers.'); }
  catch { toast('Lien : ' + url); }
}

function openShare(monumentId = '') {
  if (!requireLogin()) return;
  $('#postMonument').value = monumentId || '';
  $('#postText').value = '';
  $('#postMedia').value = '';
  $('#mediaPreview').textContent = '＋ Ajoutez une photo ou une courte vidéo (facultatif)';
  openDialog('postDialog');
}

function renderFeed() {
  const byTop = $('#feedSort')?.value === 'top';
  const sorted = [...posts].sort((a, b) => byTop ? (b.likes?.length || 0) - (a.likes?.length || 0) : b.createdAt - a.createdAt);
  if (!sorted.length) {
    $('#postFeed').innerHTML = '<div class="empty-feed">Pas encore de récits. Soyez le premier à partager une expérience !</div>';
    return;
  }

  $('#postFeed').innerHTML = sorted.map(p => {
    const likedByMe = currentUser && (p.likes || []).some(l => (typeof l === 'string' ? l === currentUser.name : l.userId === currentUser.id));
    const allowDelete = canDeletePost(p);
    const avatarSrc = p.authorPfp || buildAvatarFallback(p.author || '?');

    return `<article class="post-card" data-post="${esc(p.id)}">
      <div class="post-head">
        <div class="post-avatar"><img src="${esc(avatarSrc)}" alt="${esc(p.author)}"></div>
        <div>
          <div class="post-author">${esc(p.author)}</div>
          <div class="post-date">${new Date(p.createdAt).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })}</div>
        </div>
        <div class="post-head-right">
          <a class="post-place" href="#explore" data-open-monument="${esc(p.monumentId)}">${esc(p.monumentName)} ↗</a>
          ${allowDelete ? `<button type="button" class="delete-post-btn" data-delete-post="${esc(p.id)}">Supprimer</button>` : ''}
        </div>
      </div>
      <p class="post-text">${esc(p.text)}</p>
      <div class="post-media-slot"></div>
      <div class="post-actions">
        <button type="button" class="like-action ${likedByMe ? 'liked' : ''}" data-like="${esc(p.id)}">♥ J'aime · ${(p.likes || []).length}</button>
        <button type="button" data-focus-comment="${esc(p.id)}">♧ Commenter · ${(p.comments || []).length}</button>
        <span class="post-rating">${stars(p.rating)}</span>
      </div>
      <div class="comment-list">${(p.comments || []).map(c => `<div class="comment"><b>${esc(c.author)} :</b> ${esc(c.text)}</div>`).join('')}</div>
      <form class="comment-form" data-comment="${esc(p.id)}">
        <input name="comment" maxlength="300" placeholder="Écrire un commentaire…" required>
        <button type="submit">Envoyer</button>
      </form>
    </article>`;
  }).join('');

  sorted.forEach(async p => {
    const card = $(`[data-post="${CSS.escape(p.id)}"]`);
    const avImg = card?.querySelector('.post-avatar img');
    if (avImg) {
      avImg.onerror = () => { avImg.replaceWith(document.createTextNode((p.author || '?').slice(0, 1).toUpperCase())); };
    }
    if (!p.mediaId) return;
    const blob = await readMedia(p.mediaId);
    const slot = card?.querySelector('.post-media-slot');
    if (!blob || !slot) return;
    const media = document.createElement(blob.type.startsWith('video/') ? 'video' : 'img');
    media.className = 'post-media';
    media.src = URL.createObjectURL(blob);
    if (media.tagName === 'VIDEO') { media.controls = true; media.preload = 'metadata'; }
    else {
      media.alt = 'Photo partagée par ' + p.author;
      media.onerror = () => { media.src = buildDynamicFallbackSvg(p.monumentName, p.author); };
    }
    slot.append(media);
  });
}

async function handlePublish(e) {
  e.preventDefault();
  if (!requireLogin()) return;
  const m = monuments.find(x => x.id === $('#postMonument').value);
  const text = $('#postText').value.trim();
  const file = $('#postMedia').files[0];
  if (!m || !text) { toast('Choisissez un monument et écrivez votre récit.'); return; }
  if (file && file.size > 80 * 1024 * 1024) { toast('La vidéo ou photo doit faire moins de 80 Mo.'); return; }

  const id = 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
  const mediaId = file ? 'm_' + id : null;
  if (file) {
    try { await saveMedia(mediaId, file); }
    catch (err) { console.warn(err); toast('Le média n’a pas pu être enregistré sur cet appareil.'); return; }
  }

  posts.unshift({
    id,
    authorId: currentUser.id,
    author: currentUser.name,
    authorPfp: currentUser.pfp || buildAvatarFallback(currentUser.name),
    monumentId: m.id,
    monumentName: m.name,
    text,
    rating: Number($('#postRating').value),
    mediaId,
    createdAt: Date.now(),
    likes: [],
    comments: []
  });

  savePosts();
  renderFeed();
  renderMonuments();
  closeDialog($('#postDialog'));
  $('#postForm').reset();
  $('#mediaPreview').textContent = '＋ Ajoutez une photo ou une courte vidéo (facultatif)';
  toast('Votre expérience a été publiée !');
  if (detailId === m.id && $('#monumentDialog').open) renderDetailIfOpen();
  else { closeDialog($('#monumentDialog')); $('#community').scrollIntoView({ behavior: 'smooth' }); }
}

function handleDeletePost(postId) {
  if (!requireLogin()) return;
  const p = posts.find(x => x.id === postId);
  if (!p) return;
  if (!canDeletePost(p)) {
    toast('Seul l’auteur de cette publication ou un administrateur peut la supprimer.');
    return;
  }
  posts = posts.filter(x => x.id !== postId);
  savePosts();
  renderFeed();
  renderMonuments();
  renderDetailIfOpen();
  toast('Publication supprimée.');
}

function handleLike(btn) {
  if (!requireLogin()) return;
  const p = posts.find(x => x.id === btn.dataset.like);
  if (!p) return;
  p.likes = p.likes || [];
  const idx = p.likes.findIndex(l => (typeof l === 'string' ? l === currentUser.name : l.userId === currentUser.id));
  const isAdding = idx < 0;

  if (isAdding) {
    p.likes.push({ userId: currentUser.id, name: currentUser.name });
    if (p.authorId && p.authorId !== currentUser.id) {
      pushNotification({
        recipientId: p.authorId,
        type: 'like',
        actorName: currentUser.name,
        postId: p.id,
        message: `${currentUser.name} a aimé votre publication sur « ${p.monumentName} ».`
      });
    }
  } else {
    p.likes.splice(idx, 1);
  }

  savePosts();
  btn.classList.toggle('liked', isAdding);
  btn.textContent = `♥ J'aime · ${p.likes.length}`;
}

function handleComment(form) {
  if (!requireLogin()) return;
  const p = posts.find(x => x.id === form.dataset.comment);
  const value = form.elements.comment.value.trim();
  if (!p || !value) return;

  p.comments = p.comments || [];
  p.comments.push({ authorId: currentUser.id, author: currentUser.name, text: value });

  if (p.authorId && p.authorId !== currentUser.id) {
    pushNotification({
      recipientId: p.authorId,
      type: 'comment',
      actorName: currentUser.name,
      postId: p.id,
      message: `${currentUser.name} a commenté votre publication sur « ${p.monumentName} » : « ${value} »`
    });
  }

  savePosts();
  renderFeed();
}

async function addMonument(e) {
  e.preventDefault();
  if (!requireLogin()) return;
  const name = $('#newMonumentName').value.trim();
  const governorateId = $('#newMonumentGov').value;
  const city = $('#newMonumentCity').value.trim();
  const description = $('#newMonumentDescription').value.trim();
  const latRaw = $('#newMonumentLat').value;
  const lonRaw = $('#newMonumentLon').value;
  const file = $('#newMonumentPhoto').files[0];

  if (!name || !governorateId || !city || !description) {
    toast('Complétez le nom, le gouvernorat, la ville et la description.');
    return;
  }
  if (!latRaw || !lonRaw) {
    toast('Cliquez sur la carte pour épingler l’emplacement du monument.');
    return;
  }

  const lat = Number(latRaw);
  const lon = Number(lonRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < 30 || lat > 38 || lon < 7 || lon > 12) {
    toast('Veuillez épingler un emplacement situé en Tunisie.');
    return;
  }
  if (file && !file.type.startsWith('image/')) { toast('Choisissez un fichier image.'); return; }
  if (file && file.size > 15 * 1024 * 1024) { toast('La photo doit faire moins de 15 Mo.'); return; }

  const id = 'user-' + Date.now().toString(36);
  const photoId = file ? 'monument-' + id : null;
  if (file) {
    try { await saveMedia(photoId, file); }
    catch { toast('La photo n’a pas pu être enregistrée.'); return; }
  }

  const m = { id, governorateId, name, city, description, lat, lon, wiki: '', photoId, photoSearch: `${name} ${city} Tunisia`, userAdded: true };
  const custom = getJSON(STORE.custom, []);
  custom.push(m);
  setJSON(STORE.custom, custom);
  monuments.push(m);

  populateMonumentSelect();
  renderMonuments();
  renderBestPlaces();
  updateStats();
  syncMapPins();
  closeDialog($('#acdMonumentDialog'));
  $('#acdMonumentForm').reset();
  resetMonumentPicker();
  $('#newMonumentPreview').textContent = 'La photo sera stockée dans les fichiers locaux du navigateur.';
  toast('Monument épinglé et ajouté à la carte !');
  openMonument(id);
}

/* ==========================================================================
   8. Thème, Navigation & Événements globaux
   ========================================================================== */
function applyTheme(dark) {
  document.body.classList.toggle('dark', dark);
  const btn = $('#themeToggle');
  if (btn) {
    btn.textContent = dark ? '☾' : '☼';
    btn.setAttribute('aria-pressed', String(dark));
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#101f3d' : '#eaf2ff');
}

function initNavHighlight() {
  if (!('IntersectionObserver' in window)) return;
  const links = [...document.querySelectorAll('.main-nav a')];
  const target = {
    home: '#home',
    bestPlaces: '#explore',
    explore: '#explore',
    map: '#map',
    community: '#community',
    notifications: '#notifications'
  };
  const obs = new IntersectionObserver(entries => entries.forEach(en => {
    if (en.isIntersecting) {
      links.forEach(a => a.classList.toggle('active', a.getAttribute('href') === target[en.target.id]));
    }
  }), { rootMargin: '-45% 0px -50% 0px' });
  Object.keys(target).forEach(id => {
    const el = document.getElementById(id);
    if (el) obs.observe(el);
  });
}

function setGov(id) {
  selectedGov = id;
  visibleCount = 12;
  $('#govFilter').value = id;
  $('#regionNav').querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.gov === id));
  renderMonuments();
}

function bindEvents() {
  document.addEventListener('click', e => {
    const t = e.target;
    const pin = t.closest('[data-map-pin],[data-detail-map]');
    if (pin) {
      const m = monuments.find(x => x.id === (pin.dataset.mapPin || pin.dataset.detailMap));
      if (m) {
        const dlg = pin.closest('dialog');
        if (dlg) closeDialog(dlg);
        mapTo(m, { scroll: true });
      }
      return;
    }
    const gov = t.closest('[data-gov]');
    if (gov) { setGov(gov.dataset.gov); $('#explore').scrollIntoView({ behavior: 'smooth' }); return; }
    const exp = t.closest('[data-experience]');
    if (exp) { openShare(exp.dataset.experience); return; }
    const share = t.closest('[data-share]');
    if (share) { shareMonument(share.dataset.share); return; }
    const delPost = t.closest('[data-delete-post]');
    if (delPost) { handleDeletePost(delPost.dataset.deletePost); return; }
    const like = t.closest('[data-like]');
    if (like) { handleLike(like); return; }
    const focus = t.closest('[data-focus-comment]');
    if (focus) { $(`[data-comment="${CSS.escape(focus.dataset.focusComment)}"]`)?.elements.comment.focus(); return; }
    if (t.matches('[data-close]')) { closeDialog(t.closest('dialog')); return; }
    if (t.id === 'monumentDialog') { closeDialog(t); return; }
    const open = t.closest('[data-open-monument]');
    if (open) openMonument(open.dataset.openMonument);
  });

  ['monumentGrid', 'bestGrid'].forEach(id => $('#' + id)?.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-open-monument]')) {
      e.preventDefault();
      openMonument(e.target.dataset.openMonument);
    }
  }));

  $('#monumentDialog')?.addEventListener('close', () => { detailId = null; highlightPin(null); });
  $('#searchInput')?.addEventListener('input', () => { visibleCount = 12; renderMonuments(); });
  $('#govFilter')?.addEventListener('change', e => setGov(e.target.value));
  $('#loadMore')?.addEventListener('click', () => { visibleCount += 12; renderMonuments(); });

  $('#authOpen')?.addEventListener('click', () => { setAuthMode('login'); openDialog('authDialog'); });
  $('#openAuthFromPanel')?.addEventListener('click', () => { setAuthMode('login'); openDialog('authDialog'); });
  $('#authForm')?.addEventListener('submit', handleAuth);
  $('#authForm')?.addEventListener('click', e => {
    if (e.target.id === 'switchMode') setAuthMode(authMode === 'login' ? 'register' : 'login');
  });

  $('#profileBtn')?.addEventListener('click', () => openDialog('profileDialog'));
  $('#logoutBtn')?.addEventListener('click', () => {
    currentUser = null;
    localStorage.removeItem(STORE.session);
    updateAuthUI();
    renderFeed();
    renderNotifications();
    closeDialog($('#profileDialog'));
    toast('Vous êtes déconnecté.');
  });

  $('#profileUpdateForm')?.addEventListener('submit', handleProfileUpdate);
  $('#profileSettingsOpen')?.addEventListener('click', () => {
    if (!currentUser) { toast('Connectez-vous pour modifier vos paramètres.'); return; }
    $('#settingsUsername').value = currentUser.name || '';
    $('#profileSettingsForm')?.reset();
    $('#settingsUsername').value = currentUser.name || '';
    openDialog('profileSettingsDialog');
  });
  $('#profileSettingsForm')?.addEventListener('submit', handleProfileSettings);
  $('#adminLogoutBtn')?.addEventListener('click', handleAdminLogout);
  $('#adminBroadcastForm')?.addEventListener('submit', handleAdminBroadcast);
  $('#markNotifsReadBtn')?.addEventListener('click', markAllNotificationsRead);

  document.querySelectorAll('.notif-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      notifFilter = tab.dataset.notifTab || 'all';
      document.querySelectorAll('.notif-tab').forEach(b => {
        const active = b === tab;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      renderNotifications();
    });
  });

  ['shareTop', 'shareSide'].forEach(id => $('#' + id)?.addEventListener('click', () => openShare()));
  $('#postForm')?.addEventListener('submit', handlePublish);
  $('#postMedia')?.addEventListener('change', e => {
    const f = e.target.files[0], box = $('#mediaPreview');
    box.replaceChildren();
    if (!f) { box.textContent = '＋ Ajoutez une photo ou une courte vidéo (facultatif)'; return; }
    const media = document.createElement(f.type.startsWith('video/') ? 'video' : 'img');
    media.src = URL.createObjectURL(f);
    if (media.tagName === 'VIDEO') media.controls = true;
    box.append(media);
  });

  $('#postFeed')?.addEventListener('submit', e => {
    if (e.target.matches('.comment-form')) { e.preventDefault(); handleComment(e.target); }
  });
  $('#feedSort')?.addEventListener('change', renderFeed);
  $('#themeToggle')?.addEventListener('click', () => {
    const dark = !document.body.classList.contains('dark');
    applyTheme(dark);
    localStorage.setItem(STORE.theme, dark ? 'dark' : 'light');
  });

  $('#acdMonumentOpen')?.addEventListener('click', () => {
    if (!requireLogin()) return;
    openDialog('addMonumentDialog');
    initMonumentPickerMap();
  });
  $('#acdMonumentForm')?.addEventListener('submit', addMonument);
  $('#newMonumentPhoto')?.addEventListener('change', e => {
    const f = e.target.files[0], box = $('#newMonumentPreview');
    box.replaceChildren();
    if (!f) { box.textContent = 'La photo sera stockée dans les fichiers locaux du navigateur.'; return; }
    const img = document.createElement('img');
    img.src = URL.createObjectURL(f);
    img.alt = 'Aperçu du monument';
    box.append(img);
  });
  $('#mapReset')?.addEventListener('click', resetMap);
}

/* ==========================================================================
   9. Initialisation de l'application
   ========================================================================== */
async function init() {
  try { db = await openDB(); } catch (e) { console.warn('IndexedDB indisponible', e); }

  posts = getPosts();
  notifications = getNotifications();
  removeTestAccountComments();
  currentUser = getJSON(STORE.session, null);

  if (currentUser && !currentUser.id) {
    currentUser.id = 'u_' + (currentUser.key || (currentUser.name || 'user').toLocaleLowerCase());
    setJSON(STORE.session, currentUser);
  }

  const savedTheme = localStorage.getItem(STORE.theme);
  applyTheme(savedTheme ? savedTheme === 'dark' : !!window.matchMedia?.('(prefers-color-scheme: dark)').matches);

  const safe = (fn, label) => { try { return fn(); } catch (err) { console.error(label + ' en échec', err); } };
  safe(updateAuthUI, 'Compte');
  safe(bindEvents, 'Événements');
  safe(initNavHighlight, 'Menu');
  safe(renderNotifications, 'Notifications');

  const ok = await loadData();
  safe(initTunisiaMap, 'Carte');
  safe(syncMapPins, 'Repères');
  safe(renderFeed, 'Fil');
  safe(initHero, 'Photos d’accueil');

  if (ok) {
    const shared = new URLSearchParams(location.search).get('monument');
    if (shared) openMonument(shared);
  }

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !reloaded) { reloaded = true; location.reload(); }
    });
    navigator.serviceWorker.register('./sw.js').then(reg => reg.update()).catch(console.warn);
  }
}

document.addEventListener('DOMContentLoaded', init);
