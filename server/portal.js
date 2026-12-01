// Artist portal service: artists log in with a PIN and manage their gallery photos and their page.
// Runs under systemd (borrowedtime-portal.service) on 127.0.0.1; Apache passes /studio/api/ to it.
//
// Everything it writes lives in DATA_DIR (/var/lib/borrowedtime), outside the git checkout so
// the auto-deploy's `git pull` never touches it:
//   gallery.json        the live gallery list (Apache serves it as /data/gallery.json)
//   pages.json          what artists wrote on their pages (headline, bio, picks...); not served
//   pages/<page>.html   the finished artist pages, rendered from both; Apache serves these
//   page-history.json   recent page edits, for undo; not served
//   uploads/<artist>/   uploaded photos (served as /images/uploads/...)
//   thumbs/<artist>/    their thumbnails (served as /images/thumbs/uploads/...)
//   private/            PIN and password hashes, sessions, login lockouts; never served
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { Lockout } = require('./lib/lockout');
const { Accounts, Sessions, pinProblem, randomPin, passwordProblem } = require('./lib/auth');
const { Gallery, GalleryError, artistPhotos, findPhoto, cleanTags, setTags, addPhoto, reorder, removePhoto } = require('./lib/gallery');
const { savePhoto, ImageError } = require('./lib/images');
const { PageError, ARTIST_SECTIONS, ADMIN_SECTIONS, applyChange, dropMissingCards, sectionValue, render, countChoices, SMALL } = require('./lib/pages');
const { readJSON, writeJSON } = require('./lib/store');

const PORT = Number(process.env.PORT) || 8800;
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = process.env.PORTAL_DATA_DIR || '/var/lib/borrowedtime';
const SITE_DIR = process.env.PORTAL_SITE_DIR || path.join(__dirname, '..');

const GALLERY = path.join(DATA_DIR, 'gallery.json');
const PAGES = path.join(DATA_DIR, 'pages.json');
const PAGES_DIR = path.join(DATA_DIR, 'pages');
const HISTORY = path.join(DATA_DIR, 'page-history.json');
const KEEP_HISTORY = 40; // edits remembered per artist
const PRIVATE = path.join(DATA_DIR, 'private');
const SETUP_CODE = path.join(PRIVATE, 'setup-code');
const COOKIE = 'bt_session';
const WRONG_DELAY = 400; // ms; slows down scripted guessing a little more
const MAX_UPLOAD = 30 * 1024 * 1024; // matches LimitRequestBody in apache-portal.conf
const DELETED = path.join(DATA_DIR, 'deleted');
const KEEP_DELETED_DAYS = 30;

function setup() {
  for (const dir of ['uploads', 'thumbs', 'backups', 'deleted', 'pages']) fs.mkdirSync(path.join(DATA_DIR, dir), { recursive: true });
  fs.mkdirSync(PRIVATE, { recursive: true, mode: 0o700 });
  fs.chmodSync(PRIVATE, 0o700);
  // First start: the site's copy of the gallery list becomes the live one. After that the
  // portal owns it, and the copy in the repo is only this starting point.
  if (!fs.existsSync(GALLERY)) {
    const seed = path.join(SITE_DIR, 'data', 'gallery.json');
    JSON.parse(fs.readFileSync(seed, 'utf8')); // refuse to start from a broken file
    fs.copyFileSync(seed, GALLERY);
    console.log(`portal: created ${GALLERY} from ${seed}`);
  }
  // Same for the page content. An artist added to the gallery later gets a page entry here once
  // the repo's pages.json has one.
  const seedPages = readJSON(path.join(SITE_DIR, 'data', 'pages.json'), null) || { version: 1, shop: {}, artists: {} };
  if (!fs.existsSync(PAGES)) {
    writeJSON(PAGES, seedPages, 0o644);
    console.log(`portal: created ${PAGES}`);
  } else {
    const live = JSON.parse(fs.readFileSync(PAGES, 'utf8'));
    const missing = Object.keys(seedPages.artists).filter(id => !live.artists[id]);
    if (missing.length) {
      for (const id of missing) live.artists[id] = seedPages.artists[id];
      writeJSON(PAGES, live, 0o644);
      console.log(`portal: added page content for ${missing.join(', ')}`);
    }
  }
}

// A deleted upload is moved to deleted/ (never served) for 30 days in case it was a mistake.
function retire(file) {
  if (!/^uploads\/[a-z0-9-]+\/[\w.-]+\.jpg$/.test(file || '')) return; // photos in the repo stay put
  const rest = file.slice('uploads/'.length);
  const stamp = new Date().toISOString().slice(0, 10);
  fs.mkdirSync(DELETED, { recursive: true });
  for (const [from, prefix] of [[path.join(DATA_DIR, file), ''], [path.join(DATA_DIR, 'thumbs', rest), 'thumb-']]) {
    try {
      fs.renameSync(from, path.join(DELETED, `${stamp}-${prefix}${rest.replace('/', '-')}`));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
}

function pruneDeleted() {
  const cutoff = Date.now() - KEEP_DELETED_DAYS * 24 * 3600 * 1000;
  for (const f of fs.readdirSync(DELETED)) {
    const file = path.join(DELETED, f);
    if (fs.statSync(file).mtimeMs < cutoff) fs.rmSync(file, { force: true });
  }
}

function newUploadName(artistId, suffix = '') {
  const day = new Date().toISOString().slice(0, 10);
  return `uploads/${artistId}/${day}-${crypto.randomBytes(5).toString('hex')}${suffix}.jpg`;
}

// Until the admin password is set, a one-time code in private/setup-code (readable only on the
// server: `sudo cat /var/lib/borrowedtime/private/setup-code`) is needed to set it.
function ensureSetupCode(accounts) {
  if (accounts.hasAdmin()) {
    fs.rmSync(SETUP_CODE, { force: true });
  } else if (!fs.existsSync(SETUP_CODE)) {
    fs.writeFileSync(SETUP_CODE, crypto.randomBytes(9).toString('base64url') + '\n', { mode: 0o600 });
    console.log(`portal: no admin password yet; setup code written to ${SETUP_CODE}`);
  }
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(JSON.stringify(body));
}

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) {
        // Answer once the rest has arrived (and is thrown away), so the browser gets the message.
        req.removeAllListeners('data');
        req.resume();
        req.once('end', () => reject(new HttpError(413, limit > 1e6 ? 'That photo is too big (30 MB at most).' : 'Too much data.')));
      } else {
        chunks.push(c);
      }
    });
    req.on('end', () => {
      if (size <= limit) resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

async function readBody(req, limit = 10 * 1024) {
  const buf = await readRaw(req, limit);
  try {
    return buf.length ? JSON.parse(buf.toString('utf8')) : {};
  } catch {
    throw new HttpError(400, 'Bad request.');
  }
}

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function sessionCookie(token, maxAge) {
  return `${COOKIE}=${token}; Path=/studio; Max-Age=${Math.floor(maxAge / 1000)}; HttpOnly; Secure; SameSite=Strict`;
}
const CLEAR_COOKIE = `${COOKIE}=; Path=/studio; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;

// Apache adds the visitor's address as the last X-Forwarded-For entry; the service only
// listens on 127.0.0.1, so that header can be trusted.
function clientIp(req) {
  const fwd = (req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
  return fwd.length ? fwd[fwd.length - 1] : req.socket.remoteAddress;
}

// Changes must come from the portal page itself, never from another site. A plain HTML form
// on another site can only send form content types, so those are refused too.
function checkSameSite(req, upload = false) {
  const host = (req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  let origin = null;
  try { origin = new URL(req.headers.origin).host; } catch { /* missing or malformed */ }
  if (!origin || origin !== host) throw new HttpError(403, 'Not allowed.');
  const type = (req.headers['content-type'] || '').toLowerCase();
  const ok = upload ? /^(image\/|application\/octet-stream)/.test(type) : type.startsWith('application/json');
  if (!ok) throw new HttpError(415, 'Not allowed.');
}

function waitText(ms) {
  const minutes = Math.ceil(ms / 60000);
  if (minutes < 90) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.round(minutes / 60);
  return `${hours} hour${hours === 1 ? '' : 's'}`;
}

function lockedError(check) {
  const why = check.reason === 'ip' ? 'Too many wrong tries from this device.' : 'Too many wrong tries.';
  return new HttpError(429, `${why} Try again in ${waitText(check.retryAfter)}.`, { retryAfter: Math.ceil(check.retryAfter / 1000) });
}

const delay = ms => new Promise(r => setTimeout(r, ms));

function createApp() {
  setup();
  const lockout = new Lockout({ file: path.join(PRIVATE, 'lockout.json') });
  const accounts = new Accounts(PRIVATE);
  const sessions = new Sessions(PRIVATE);
  const gallery = new Gallery(GALLERY, path.join(DATA_DIR, 'backups'));
  const readGallery = () => gallery.read();
  const pages = new Gallery(PAGES, path.join(DATA_DIR, 'backups'), Date.now, 'pages');

  // Writes an artist's finished page. Called after anything that changes what it shows: page
  // edits, and photo changes (counts, hero photos and strip picks follow the gallery).
  function renderPage(artistId) {
    const g = readGallery();
    const artist = g.artists.find(a => a.id === artistId);
    const doc = pages.read();
    if (!artist || !doc.artists[artistId] || !/^[a-z0-9-]+\.html$/.test(artist.page)) return;
    try {
      const html = render(doc, g, artistId);
      const file = path.join(PAGES_DIR, artist.page);
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, html, { mode: 0o644 });
      fs.renameSync(tmp, file);
    } catch (err) {
      // The last good page stays up; the repo copy is the fallback if there is none.
      console.error(`portal: could not render ${artist.page}: ${err.stack}`);
    }
  }
  // Every start renders all pages, so a template change in a deploy reaches them all.
  for (const a of readGallery().artists) renderPage(a.id);
  ensureSetupCode(accounts);
  pruneDeleted();

  function me(req) {
    const account = sessions.account(cookies(req)[COOKIE]);
    if (!account) return null;
    if (account === 'admin') return { role: 'admin', name: 'Admin' };
    const id = account.slice('artist:'.length);
    const artist = readGallery().artists.find(a => a.id === id);
    if (!artist || !accounts.hasPin(id)) return null;
    return { role: 'artist', id, name: artist.name };
  }

  function requireAdmin(req) {
    const who = me(req);
    if (!who) throw new HttpError(401, 'Please log in.');
    if (who.role !== 'admin') throw new HttpError(403, 'Only the admin can do that.');
  }

  function findArtist(id) {
    const artist = readGallery().artists.find(a => a.id === id);
    if (!artist) throw new HttpError(404, 'No such artist.');
    return artist;
  }

  // Whose photos a request is about: an artist manages their own; the admin can manage anyone's.
  function actingArtist(req, artistId) {
    const who = me(req);
    if (!who) throw new HttpError(401, 'Please log in again.');
    const id = who.role === 'artist' ? who.id : String(artistId || '');
    if (who.role === 'artist' && artistId && artistId !== who.id) throw new HttpError(403, 'You can only change your own page and photos.');
    return findArtist(id);
  }

  function ownPhoto(req, id) {
    const who = me(req);
    if (!who) throw new HttpError(401, 'Please log in again.');
    const photo = findPhoto(readGallery(), String(id || ''));
    if (who.role === 'artist' && photo.artist !== who.id) throw new HttpError(403, 'You can only change your own page and photos.');
    return photo;
  }

  function photoList(artistId) {
    const g = readGallery();
    const artist = g.artists.find(a => a.id === artistId);
    return {
      artist: { id: artist.id, name: artist.name, page: artist.page },
      tags: g.tags.map(t => ({ id: t.id, label: t.label, studio: Boolean(g.studio[t.id]) })),
      photos: artistPhotos(g, artistId).map(p => ({ id: p.id, file: p.file, tags: p.tags, before: p.before || null, refs: p.refs || {} })),
    };
  }

  // ----- Pages -----

  function countLabels(g) {
    return countChoices({ tags: g.tags }).map(value => {
      if (value === 'count:all') return { value, label: 'Number of photos (counts itself)' };
      if (value === 'count:awards') return { value, label: 'Number of awards (counts itself)' };
      const t = g.tags.find(x => `count:tag:${x.id}` === value);
      return { value, label: `Number of ${t.label} photos (counts itself)` };
    });
  }

  function history(artistId) {
    return readJSON(HISTORY, {})[artistId] || [];
  }

  function remember(artistId, who, entry) {
    const all = readJSON(HISTORY, {});
    const list = all[artistId] || [];
    list.push({ id: crypto.randomBytes(6).toString('hex'), at: new Date().toISOString(), by: who.name, ...entry });
    all[artistId] = list.slice(-KEEP_HISTORY);
    writeJSON(HISTORY, all, 0o600);
  }

  function pageInfo(artistId, who) {
    const g = readGallery();
    const artist = g.artists.find(a => a.id === artistId);
    const content = pages.read().artists[artistId];
    if (!content) throw new HttpError(404, "This artist doesn't have a page to edit yet.");
    const photos = artistPhotos(g, artistId);
    return {
      artist: { id: artist.id, name: artist.name, page: artist.page },
      role: who.role,
      sections: who.role === 'admin' ? [...ARTIST_SECTIONS, ...ADMIN_SECTIONS] : ARTIST_SECTIONS,
      content,
      photos: photos.map(p => ({ id: p.id, file: p.file, tags: p.tags, before: p.before || null })),
      tags: g.tags.map(t => ({ id: t.id, label: t.label })),
      counts: countLabels(g),
      small: photos.length < SMALL,
      history: history(artistId).slice().reverse().slice(0, 20).map(h => ({
        id: h.id, at: h.at, by: h.by, section: h.section, undo: Boolean(h.undo),
        canUndo: who.role === 'admin' || ARTIST_SECTIONS.includes(h.section),
      })),
    };
  }

  // Sections whose change can also drop cards from the strip; undoing one puts the strip back too.
  const TOUCHES_STRIP = ['beforeAfter', 'reviews', 'videos'];

  function restoreSection(content, section, value) {
    if (['intro', 'links', 'identity'].includes(section)) Object.assign(content, value);
    else content[section] = value;
  }

  function logIn(res, account, body) {
    lockout.succeed(account);
    const { token, maxAge } = sessions.create(account);
    send(res, 200, body, { 'Set-Cookie': sessionCookie(token, maxAge) });
  }

  // Runs check() for a PIN or password with the lockout rules around it.
  async function guarded(account, ip, check) {
    const before = lockout.check(account, ip);
    if (!before.ok) throw lockedError(before);
    if (await check()) return;
    const after = lockout.fail(account, ip);
    await delay(WRONG_DELAY);
    if (!after.ok) throw lockedError(after);
    const left = lockout.triesLeft(account);
    throw new HttpError(401, `That's not right. ${left} ${left === 1 ? 'try' : 'tries'} left before a lockout.`, { triesLeft: left });
  }

  const routes = {
    'GET /studio/api/health': () => {
      const g = readGallery();
      return { ok: true, photos: g.photos.length, artists: g.artists.length };
    },

    // What the login page needs: who can log in, whether setup is still needed, and who you are.
    'GET /studio/api/status': req => ({
      setupNeeded: !accounts.hasAdmin(),
      artists: readGallery().artists.map(a => ({ id: a.id, name: a.name, canLogin: accounts.hasPin(a.id) })),
      me: me(req),
    }),

    'POST /studio/api/setup': async (req, res, body) => {
      if (accounts.hasAdmin()) throw new HttpError(409, 'The admin password is already set.');
      const problem = passwordProblem(body.password);
      if (problem) throw new HttpError(400, problem);
      const expected = fs.readFileSync(SETUP_CODE, 'utf8').trim();
      await guarded('setup', clientIp(req), async () => {
        const a = Buffer.from(String(body.code || '').trim());
        const b = Buffer.from(expected);
        return a.length === b.length && crypto.timingSafeEqual(a, b);
      });
      await accounts.setAdmin(body.password);
      ensureSetupCode(accounts);
      console.log(`portal: admin password set (from ${clientIp(req)})`);
      logIn(res, 'admin', { me: { role: 'admin', name: 'Admin' } });
    },

    'POST /studio/api/login': async (req, res, body) => {
      const artist = findArtist(String(body.artist || ''));
      if (!accounts.hasPin(artist.id)) throw new HttpError(403, `${artist.name} doesn't have a PIN yet. Ask the shop for one.`);
      const account = `artist:${artist.id}`;
      await guarded(account, clientIp(req), () => accounts.checkPin(artist.id, String(body.pin || '')));
      logIn(res, account, { me: { role: 'artist', id: artist.id, name: artist.name } });
    },

    'POST /studio/api/admin/login': async (req, res, body) => {
      if (!accounts.hasAdmin()) throw new HttpError(409, 'Set the admin password first.');
      await guarded('admin', clientIp(req), () => accounts.checkAdmin(String(body.password || '')));
      logIn(res, 'admin', { me: { role: 'admin', name: 'Admin' } });
    },

    'POST /studio/api/logout': (req, res) => {
      const token = cookies(req)[COOKIE];
      if (token) sessions.end(token);
      send(res, 200, { ok: true }, { 'Set-Cookie': CLEAR_COOKIE });
    },

    'POST /studio/api/logout-everywhere': (req, res) => {
      const account = sessions.account(cookies(req)[COOKIE]);
      if (!account) throw new HttpError(401, 'Please log in.');
      sessions.endAll(account);
      send(res, 200, { ok: true }, { 'Set-Cookie': CLEAR_COOKIE });
    },

    'GET /studio/api/admin/artists': req => {
      requireAdmin(req);
      const g = readGallery();
      return g.artists.map(a => {
        const lock = lockout.check(`artist:${a.id}`, '');
        return {
          id: a.id,
          name: a.name,
          hasPin: accounts.hasPin(a.id),
          lockedFor: lock.ok ? null : waitText(lock.retryAfter),
          signedIn: sessions.count(`artist:${a.id}`),
          photos: g.photos.filter(p => p.artist === a.id).length,
          pageEdited: (({ at, by } = {}) => (at ? { at, by } : null))(history(a.id).slice(-1)[0]),
        };
      });
    },

    'POST /studio/api/admin/password': async (req, res, body) => {
      requireAdmin(req);
      const problem = passwordProblem(body.password);
      if (problem) throw new HttpError(400, problem);
      await guarded('admin', clientIp(req), () => accounts.checkAdmin(String(body.current || '')));
      await accounts.setAdmin(body.password);
      sessions.endAll('admin');
      logIn(res, 'admin', { ok: true });
    },
  };

  // Photo uploads: the request body is the image itself.
  const uploadRoutes = {
    // A new photo for the artist's gallery. ?artist= (admin only) and ?tags=floral,color
    'POST /studio/api/photos/upload': async (req, url, buf) => {
      const artist = actingArtist(req, url.searchParams.get('artist'));
      const tags = (url.searchParams.get('tags') || '').split(',').filter(Boolean);
      const file = newUploadName(artist.id);
      const rest = file.slice('uploads/'.length);
      cleanTags(readGallery(), tags); // a bad style fails now, not after the photo is processed
      await savePhoto(buf, path.join(DATA_DIR, file), path.join(DATA_DIR, 'thumbs', rest));
      try {
        gallery.change(g => addPhoto(g, { artist: artist.id, file, tags }));
      } catch (err) {
        retire(file);
        throw err;
      }
      console.log(`portal: ${artist.id} uploaded ${file}`);
      renderPage(artist.id);
      return photoList(artist.id);
    },

    // A new portrait for the artist's "About" section. Returns its address; saving the about
    // section with it is what puts it on the page. ?artist= (admin only)
    'POST /studio/api/page/portrait': async (req, url, buf) => {
      const artist = actingArtist(req, url.searchParams.get('artist'));
      const file = newUploadName(artist.id, '-portrait');
      await savePhoto(buf, path.join(DATA_DIR, file));
      console.log(`portal: ${artist.id} uploaded a portrait ${file}`);
      return { photo: `images/${file}` };
    },

    // The "before" shot for a photo (a cover-up's old tattoo). ?id=<photo id>
    'POST /studio/api/photos/before': async (req, url, buf) => {
      const photo = ownPhoto(req, url.searchParams.get('id'));
      const file = newUploadName(photo.artist, '-before');
      await savePhoto(buf, path.join(DATA_DIR, file));
      let old;
      try {
        gallery.change(g => {
          const p = findPhoto(g, photo.id);
          old = p.before;
          p.before = file;
        });
      } catch (err) {
        retire(file);
        throw err;
      }
      retire(old);
      console.log(`portal: ${photo.artist} added a before photo to ${photo.id}`);
      renderPage(photo.artist);
      return photoList(photo.artist);
    },
  };

  Object.assign(routes, {
    // ?artist= is only for the admin; an artist always gets their own.
    'GET /studio/api/photos': (req, res, body, url) => photoList(actingArtist(req, url.searchParams.get('artist')).id),

    'POST /studio/api/photos/tags': (req, res, body) => {
      const photo = ownPhoto(req, body.id);
      gallery.change(g => setTags(g, photo.id, body.tags));
      renderPage(photo.artist);
      return photoList(photo.artist);
    },

    // ids: all of the artist's photo ids, in the new order
    'POST /studio/api/photos/order': (req, res, body) => {
      const artist = actingArtist(req, body.artist);
      gallery.change(g => reorder(g, artist.id, body.ids));
      renderPage(artist.id);
      return photoList(artist.id);
    },

    'POST /studio/api/photos/remove-before': (req, res, body) => {
      const photo = ownPhoto(req, body.id);
      let old;
      gallery.change(g => {
        const p = findPhoto(g, photo.id);
        old = p.before;
        delete p.before;
      });
      retire(old);
      renderPage(photo.artist);
      return photoList(photo.artist);
    },

    // The artist's page: everything the editor needs. ?artist= is only for the admin.
    'GET /studio/api/page': (req, res, body, url) => {
      const artist = actingArtist(req, url.searchParams.get('artist'));
      return pageInfo(artist.id, me(req));
    },

    // Save one section of the page: { artist (admin only), section, value }. Goes live at once.
    'POST /studio/api/page': (req, res, body) => {
      const artist = actingArtist(req, body.artist);
      const who = me(req);
      const section = String(body.section || '');
      const g = readGallery();
      const ctx = {
        artistId: artist.id,
        photos: artistPhotos(g, artist.id),
        tags: g.tags,
        portraitExists: f => fs.existsSync(path.join(DATA_DIR, f.slice('images/'.length))),
      };
      let entry;
      pages.change(doc => {
        const content = doc.artists[artist.id];
        if (!content) throw new HttpError(404, "This artist doesn't have a page to edit yet.");
        const next = applyChange(content, section, body.value, ctx, who.role);
        entry = { section, before: sectionValue(content, section), after: sectionValue(next, section) };
        if (TOUCHES_STRIP.includes(section)) entry.strip = content.strip;
        doc.artists[artist.id] = next;
      });
      remember(artist.id, who, entry);
      renderPage(artist.id);
      console.log(`portal: ${who.name} changed ${artist.id}'s ${section}`);
      return pageInfo(artist.id, who);
    },

    // Put a section back the way it was before one of the remembered changes: { artist, id }.
    'POST /studio/api/page/undo': (req, res, body) => {
      const artist = actingArtist(req, body.artist);
      const who = me(req);
      const h = history(artist.id).find(x => x.id === body.id);
      if (!h) throw new HttpError(404, 'That change is no longer in the history.');
      if (who.role !== 'admin' && !ARTIST_SECTIONS.includes(h.section)) throw new HttpError(403, 'Only the shop can undo that.');
      let entry;
      pages.change(doc => {
        const content = doc.artists[artist.id];
        entry = { section: h.section, before: sectionValue(content, h.section), after: h.before, undo: h.id };
        if (h.strip) entry.strip = content.strip;
        restoreSection(content, h.section, h.before);
        if (h.strip) content.strip = h.strip;
        dropMissingCards(content);
      });
      remember(artist.id, who, entry);
      renderPage(artist.id);
      console.log(`portal: ${who.name} undid a change to ${artist.id}'s ${h.section}`);
      return pageInfo(artist.id, who);
    },

    'POST /studio/api/photos/delete': (req, res, body) => {
      const photo = ownPhoto(req, body.id);
      const removed = gallery.change(g => removePhoto(g, photo.id));
      retire(removed.file);
      retire(removed.before);
      pruneDeleted();
      console.log(`portal: ${photo.artist}'s photo ${photo.id} was deleted`);
      renderPage(photo.artist);
      return photoList(photo.artist);
    },
  });

  // Per-artist admin actions: POST /studio/api/admin/artists/<id>/<action>
  const artistActions = {
    // Set a PIN (the admin's choice, or a random one). Signs the artist out everywhere.
    async pin(artist, body) {
      const pin = body.pin ? String(body.pin) : randomPin();
      const problem = pinProblem(pin);
      if (problem) throw new HttpError(400, problem);
      await accounts.setPin(artist.id, pin);
      sessions.endAll(`artist:${artist.id}`);
      lockout.unlock(`artist:${artist.id}`);
      console.log(`portal: admin set a new PIN for ${artist.id}`);
      return { pin };
    },
    'remove-pin'(artist) {
      accounts.removePin(artist.id);
      sessions.endAll(`artist:${artist.id}`);
      console.log(`portal: admin removed ${artist.id}'s login`);
      return { ok: true };
    },
    unlock(artist) {
      lockout.unlock(`artist:${artist.id}`);
      return { ok: true };
    },
    'sign-out'(artist) {
      sessions.endAll(`artist:${artist.id}`);
      return { ok: true };
    },
  };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://portal');
    const key = `${req.method} ${url.pathname}`;
    if (uploadRoutes[key]) {
      checkSameSite(req, true);
      if (!me(req)) throw new HttpError(401, 'Please log in again.'); // before accepting 30 MB
      const buf = await readRaw(req, MAX_UPLOAD);
      if (!buf.length) throw new HttpError(400, 'No photo was sent.');
      return send(res, 200, await uploadRoutes[key](req, url, buf));
    }
    const action = url.pathname.match(/^\/studio\/api\/admin\/artists\/([a-z0-9-]+)\/([a-z-]+)$/);
    const route = routes[key] || (req.method === 'POST' && action && artistActions[action[2]]
      ? async (rq, rs, body) => { requireAdmin(rq); return artistActions[action[2]](findArtist(action[1]), body); }
      : null);
    if (!route) throw new HttpError(404, 'Not found.');
    let body = {};
    if (req.method === 'POST') {
      checkSameSite(req);
      body = await readBody(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Bad request.');
    }
    const result = await route(req, res, body, url);
    if (!res.headersSent) send(res, 200, result);
  }

  return async (req, res) => {
    try {
      await handle(req, res);
    } catch (err) {
      if (err instanceof HttpError) {
        if (!res.headersSent) send(res, err.status, { error: err.message, ...err.extra });
      } else if (err instanceof GalleryError || err instanceof ImageError || err instanceof PageError) {
        if (!res.headersSent) send(res, 400, { error: err.message });
      } else {
        console.error(`portal: ${req.method} ${req.url} failed: ${err.stack}`);
        if (!res.headersSent) send(res, 500, { error: 'Something went wrong. Please try again.' });
      }
    }
  };
}

async function start({ port = PORT, host = HOST } = {}) {
  const server = http.createServer(createApp());
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      console.log(`portal: listening on ${host}:${server.address().port}, data in ${DATA_DIR}`);
      resolve(server);
    });
  });
}

if (require.main === module) {
  start().catch(err => {
    console.error(`portal: could not start: ${err.stack}`);
    process.exit(1);
  });
}

module.exports = { start };
