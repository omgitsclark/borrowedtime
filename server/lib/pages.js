// Artist pages: the content artists edit in the portal (pages.json), checking each change, and
// turning content plus the gallery list into the finished HTML page.
//
// pages.json is plain text only; everything is HTML-escaped here, so nothing an artist types can
// change the page's markup. The portal writes the finished pages to <data>/pages/<page>.html,
// and Apache serves those in place of the copies in the repo (see apache-portal.conf).
// `node server/render-pages.js` writes the repo copies from data/pages.json the same way.
'use strict';

const SITE = 'https://borrowedtimetattoomckinney.com';
const CSS = 'css/artist.css?v=3';
const JS = 'js/artist.js?v=3';
const SMALL = 16; // matches artist.js: below this many photos the strip and style cards are skipped

class PageError extends Error {}

// ---------- Checking changes ----------

// Sections an artist can edit, and the admin-only ones. Each check returns the clean value.
const ARTIST_SECTIONS = ['intro', 'stats', 'fan', 'strip', 'beforeAfter', 'about', 'specialties', 'awards', 'links'];
const ADMIN_SECTIONS = ['reviews', 'videos', 'identity'];

function text(v, max, what, { required = true, multiline = false } = {}) {
  if (v == null) v = '';
  if (typeof v !== 'string') throw new PageError(`${what} should be text.`);
  // No control characters; one space between words (paragraph text keeps nothing fancier either).
  let s = v.replace(/[\x00-\x1f\x7f\u200b-\u200f\u2028\u2029\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
  if (required && !s) throw new PageError(`${what} can't be empty.`);
  if (s.length > max) throw new PageError(`${what} is too long (${s.length} characters; ${max} at most).`);
  return s;
}

function list(v, max, what, min = 0) {
  if (!Array.isArray(v)) throw new PageError(`Bad ${what} list.`);
  if (v.length > max) throw new PageError(`Too many ${what} (${max} at most).`);
  if (v.length < min) throw new PageError(min === 1 ? `Keep at least one ${what.replace(/s$/, '')}.` : `Add at least ${min} ${what}.`);
  return v.map(x => (x && typeof x === 'object' && !Array.isArray(x) ? x : {}));
}

function ownPhoto(ctx, file, what = 'That photo') {
  const p = ctx.photos.find(x => x.file === file || x.id === file);
  if (!p) throw new PageError(`${what} isn't in your gallery any more. Reload and try again.`);
  return p;
}

const countChoices = ctx => ['count:all', 'count:awards', ...ctx.tags.map(t => `count:tag:${t.id}`)];

const checks = {
  intro(v) {
    const h = Array.isArray(v.headline) ? v.headline : [];
    return {
      title: text(v.title, 60, 'The line above your name'),
      headline: [text(h[0], 24, 'Your name'), text(h[1], 24, 'The second word', { required: false })],
      lede: text(v.lede, 220, 'The intro'),
    };
  },
  stats(v, ctx) {
    return list(v, 3, 'stats', 1).map(s => {
      const value = text(s.value, 40, 'A stat number');
      if (value.startsWith('count:') && !countChoices(ctx).includes(value)) throw new PageError('Unknown automatic count.');
      if (!value.startsWith('count:') && value.length > 8) throw new PageError('Keep each stat number short (8 characters at most), like "11" or "4+".');
      return { value, label: text(s.label, 40, 'A stat label') };
    });
  },
  fan(v, ctx) {
    const out = list(v, 3, 'hero photos', 3).map(f => ({ photo: ownPhoto(ctx, f.photo).file, label: text(f.label, 24, 'A photo label') }));
    if (new Set(out.map(f => f.photo)).size !== 3) throw new PageError('Pick three different photos.');
    return out;
  },
  strip(v, ctx) {
    const seen = new Set();
    return list(v, 30, 'cards in the strip').map(s => {
      let item;
      if (s.type === 'photo') item = { type: 'photo', photo: ownPhoto(ctx, s.photo).file };
      else if (['beforeAfter', 'video', 'review'].includes(s.type)) {
        const pool = { beforeAfter: ctx.content.beforeAfter, video: ctx.content.videos, review: ctx.content.reviews }[s.type] || [];
        if (!pool.some(x => x.id === s.id)) throw new PageError('One of the cards no longer exists. Reload and try again.');
        item = { type: s.type, id: s.id };
      } else throw new PageError('Unknown card in the strip.');
      const key = item.photo || `${item.type}:${item.id}`;
      if (seen.has(key)) throw new PageError('The same card is in the strip twice.');
      seen.add(key);
      return item;
    });
  },
  beforeAfter(v, ctx) {
    const old = new Map((ctx.content.beforeAfter || []).map(b => [b.id, b]));
    let n = 0;
    for (const b of old.values()) n = Math.max(n, Number(String(b.id).replace(/\D/g, '')) || 0);
    return list(v, 10, 'before/after cards').map(b => {
      const photo = ownPhoto(ctx, b.photo);
      if (!photo.before) throw new PageError('That photo has no "before" picture. Add one in Photos first.');
      const prev = old.get(b.id);
      const item = { id: prev ? prev.id : `ba${++n}`, photo: photo.file, title: text(b.title, 60, 'The before/after title') };
      // Hand-made web copies only apply while the card still shows the photo they were made for.
      if (prev && prev.images && prev.photo === photo.file) item.images = prev.images;
      return item;
    });
  },
  about(v, ctx) {
    const photo = text(v.photo, 200, 'The about photo');
    const current = ctx.content.about && ctx.content.about.photo;
    const fromGallery = ctx.photos.some(p => `images/${p.file}` === photo);
    const portrait = new RegExp(`^images/uploads/${ctx.artistId}/[\\w-]+-portrait\\.jpg$`).test(photo) && ctx.portraitExists(photo);
    if (photo !== current && !fromGallery && !portrait) throw new PageError("That photo isn't one of yours. Pick another.");
    return {
      photo,
      alt: text(v.alt, 120, 'The photo description'),
      quote: text(v.quote, 400, 'The main bio line'),
      more: text(v.more, 700, 'The rest of the bio', { required: false }),
    };
  },
  specialties(v) {
    return list(v, 3, 'specialties').map(s => ({ title: text(s.title, 40, 'A specialty'), text: text(s.text, 90, 'A specialty description') }));
  },
  awards(v) {
    return list(v, 40, 'awards').map(a => {
      const place = Number(a.place);
      if (![1, 2, 3].includes(place)) throw new PageError('Each award needs a place: 1st, 2nd or 3rd.');
      return { place, category: text(a.category, 50, 'An award category'), event: text(a.event, 60, 'An award event', { required: false }) };
    });
  },
  links(v) {
    let instagram = text(v.instagram, 120, 'The Instagram link', { required: false });
    if (instagram) {
      const m = instagram.match(/^(?:https?:\/\/)?(?:www\.)?instagram\.com\/([A-Za-z0-9._]{1,30})\/?(?:\?.*)?$/) || instagram.match(/^@?([A-Za-z0-9._]{1,30})$/);
      if (!m) throw new PageError('The Instagram link should look like instagram.com/yourname or @yourname.');
      instagram = `https://www.instagram.com/${m[1]}/`;
    }
    const description = text(v.description, 300, 'The search description');
    if (description.length < 50) throw new PageError('Make the search description at least 50 characters, so Google uses it.');
    return { instagram, description };
  },
  // Admin only from here.
  reviews(v, ctx) {
    const old = ctx.content.reviews || [];
    let n = 0;
    for (const r of old) n = Math.max(n, Number(String(r.id).replace(/\D/g, '')) || 0);
    return list(v, 20, 'reviews').map(r => ({
      id: old.some(o => o.id === r.id) ? r.id : `r${++n}`,
      // Customer words are kept exactly (only spacing tidied); mark any cut with "…".
      quote: text(r.quote, 1200, 'The review text').replace(/^[“"]|[”"]$/g, ''),
      name: text(r.name, 60, "The reviewer's name"),
    }));
  },
  videos(v, ctx) {
    const old = new Map((ctx.content.videos || []).map(x => [x.id, x]));
    return list(v, 5, 'videos').map(x => {
      const prev = old.get(x.id);
      if (!prev) throw new PageError('New videos are added by the web developer for now.');
      return { ...prev, title: text(x.title, 60, 'The video title'), caption: text(x.caption, 40, 'The video caption', { required: false }), label: text(x.label, 160, 'The video description') };
    });
  },
  identity(v) {
    return { short: text(v.short, 24, 'The short name') };
  },
};

// Applies one section change for `role` ('artist' or 'admin') and returns the artist's new content.
function applyChange(content, section, value, ctx, role) {
  const allowed = role === 'admin' ? [...ARTIST_SECTIONS, ...ADMIN_SECTIONS] : ARTIST_SECTIONS;
  if (!allowed.includes(section)) throw new PageError(role === 'admin' ? 'Unknown section.' : 'Only the shop can change that.');
  const check = checks[section];
  const clean = check(value && typeof value === 'object' ? value : {}, { ...ctx, content });
  const next = JSON.parse(JSON.stringify(content));
  if (section === 'intro') Object.assign(next, clean);
  else if (section === 'links') Object.assign(next, clean);
  else if (section === 'identity') Object.assign(next, clean);
  else next[section] = clean;
  return dropMissingCards(next);
}

// Takes strip cards out whose before/after card, video or review no longer exists (after a
// removal, or an undo that brings back an older strip).
function dropMissingCards(content) {
  const exists = { beforeAfter: content.beforeAfter || [], video: content.videos || [], review: content.reviews || [] };
  content.strip = (content.strip || []).filter(s => s.type === 'photo' || (exists[s.type] || []).some(x => x.id === s.id));
  return content;
}

// The parts of an artist's content a section covers, for history and undo.
function sectionValue(content, section) {
  if (section === 'intro') return { title: content.title, headline: content.headline, lede: content.lede };
  if (section === 'links') return { instagram: content.instagram, description: content.description };
  if (section === 'identity') return { short: content.short };
  return content[section];
}

// ---------- Rendering ----------

const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const PLACE = { 1: ['gold', 'First place', '1st'], 2: ['silver', 'Second place', '2nd'], 3: ['bronze', 'Third place', '3rd'] };

function render(doc, gallery, artistId) {
  const c = doc.artists[artistId];
  const artist = gallery.artists.find(a => a.id === artistId);
  if (!c || !artist) throw new PageError(`No page for ${artistId}.`);
  const shop = doc.shop;
  const photos = gallery.photos.filter(p => p.artist === artistId);
  const byFile = new Map(photos.map(p => [p.file, p]));
  const labels = Object.fromEntries((gallery.tags || []).map(t => [t.id, t.label]));
  const counts = {};
  photos.forEach(p => (p.tags || []).forEach(t => { counts[t] = (counts[t] || 0) + 1; }));
  const file = artist.page;
  const short = c.short || artist.name;
  const title = `${artist.name} | Borrowed Time Fine Art Gallery`;
  const image = `${SITE}/${c.about.photo}`;
  const book = esc(shop.book);

  const statValue = s => {
    if (s.value === 'count:all') return `<b data-count="all">${photos.length}</b>`;
    if (s.value === 'count:awards') return `<b>${(c.awards || []).length}</b>`;
    if (s.value.startsWith('count:tag:')) {
      const t = s.value.slice('count:tag:'.length);
      return `<b data-count="tag:${esc(t)}">${counts[t] || 0}</b>`;
    }
    return `<b>${esc(s.value)}</b>`;
  };

  // An automatic count of zero ("0 convention awards") reads as a flaw, so it's left out.
  const autoCount = v => (v === 'count:all' ? photos.length
    : v === 'count:awards' ? (c.awards || []).length
      : v.startsWith('count:tag:') ? counts[v.slice('count:tag:'.length)] || 0 : null);
  const shownStats = (c.stats || []).filter(s => autoCount(s.value) !== 0);

  // Hero photos fall back to the artist's newest ones if a pick was deleted.
  const fan = [];
  const fanUsed = new Set();
  for (const f of c.fan || []) if (byFile.has(f.photo) && !fanUsed.has(f.photo)) { fan.push(f); fanUsed.add(f.photo); }
  for (const pass of [p => !p.before, () => true]) {
    for (const p of photos) {
      if (fan.length >= 3) break;
      if (!fanUsed.has(p.file) && pass(p)) { fan.push({ photo: p.file, label: labels[(p.tags || [])[0]] || 'Tattoo' }); fanUsed.add(p.file); }
    }
  }

  // Strip: cards other than photos are placed with data-slot = their position; artist.js adds the
  // photo cards (the "featured" list) and then puts each slotted card back at its position.
  const items = (c.strip || []).filter(s => (s.type === 'photo' ? byFile.has(s.photo) : true));
  const findIn = (arr, id) => (arr || []).find(x => x.id === id);
  const cards = [];
  items.forEach((s, i) => {
    if (s.type === 'photo') return;
    if (s.type === 'beforeAfter') {
      const b = findIn(c.beforeAfter, s.id);
      const p = b && byFile.get(b.photo);
      if (!p || !p.before) return;
      const before = b.images ? b.images.before : `images/${p.before}`;
      const after = b.images ? b.images.after : `images/${p.file}`;
      cards.push(`      <div class="card wide" data-slot="${i}">
        <div class="ph">
          <div class="ba" role="slider" tabindex="0" aria-label="Before and after of the ${esc(b.title.charAt(0).toLowerCase() + b.title.slice(1))}. Drag or use the arrow keys to compare." aria-valuemin="0" aria-valuemax="100" aria-valuenow="50">
            <img src="${esc(before)}" alt="" loading="lazy" decoding="async">
            <img class="after" src="${esc(after)}" alt="" loading="lazy" decoding="async">
            <div class="handle"></div>
            <span class="lab l">Before</span><span class="lab r">After</span>
          </div>
        </div>
        <div class="meta"><h3>${esc(b.title)}</h3><small>Drag to compare</small></div>
      </div>`);
    } else if (s.type === 'video') {
      const v = findIn(c.videos, s.id);
      if (!v) return;
      cards.push(`      <div class="card" data-slot="${i}">
        <span class="tag">Video</span>
        <div class="ph"><video data-autoplay muted loop playsinline preload="none" poster="${esc(v.poster)}" aria-label="${esc(v.label)}"><source src="${esc(v.src)}" type="video/mp4"></video></div>
        <div class="meta"><h3>${esc(v.title)}</h3><small>${esc(v.caption)}</small></div>
      </div>`);
    } else if (s.type === 'review') {
      const r = findIn(c.reviews, s.id);
      if (!r) return;
      const cls = ' wide' + (r.quote.length > 360 ? ' long' : '');
      cards.push(`      <figure class="card review${cls}" data-slot="${i}">
        <div class="stars" role="img" aria-label="5 stars">★★★★★</div>
        <blockquote>“${esc(r.quote)}”</blockquote>
        <figcaption>${esc(r.name)} · Google review</figcaption>
      </figure>`);
    }
  });
  const featured = items.filter(s => s.type === 'photo').map(s => s.photo);
  // A small portfolio skips the strip unless it has cards of its own (artist.js hides it then).
  const stripHtml = cards.length ? cards.join('\n') + '\n' : '';

  const awards = c.awards || [];
  let tiles = '';
  if (awards.length) {
    const rows = [1, 2, 3].filter(n => awards.some(a => a.place === n)).map(n => {
      const [cls, label] = PLACE[n];
      return `        <div class="${cls}"><b>${awards.filter(a => a.place === n).length}</b><span>${label}</span></div>`;
    });
    tiles = `      <div class="tiles" data-edit="awards">\n${rows.join('\n')}\n      </div>`;
  } else if ((c.specialties || []).length) {
    tiles = `      <div class="tiles specialties" data-edit="specialties">\n${c.specialties.map(s => `        <div><b>${esc(s.title)}</b><span>${esc(s.text)}</span></div>`).join('\n')}\n      </div>`;
  }
  let awardList = '';
  if (awards.length) {
    const sorted = [...awards].sort((a, b) => a.place - b.place);
    awardList = `
      <details data-edit="awards">
        <summary>See all ${awards.length} award${awards.length === 1 ? '' : 's'} ↓</summary>
        <ul>
${sorted.map(a => `          <li>${[PLACE[a.place][2], a.category, a.event].filter(Boolean).map(esc).join(' · ')}</li>`).join('\n')}
        </ul>
      </details>`;
  }

  const menu = gallery.artists.map(a => `          <a href="${esc(a.page)}"${a.id === artistId ? ' aria-current="page"' : ''}>${esc(a.name)}</a>`).join('\n');
  const others = gallery.artists.filter(a => a.id !== artistId).map(a => `    <a href="${esc(a.page)}">${esc(a.name)}</a>`).join('\n');
  const insta = c.instagram ? `\n      <a class="hide-sm" href="${esc(c.instagram)}" target="_blank" rel="noopener" data-edit="links">Instagram</a>` : '';
  const more = c.about.more ? `\n      <p class="more-bio" data-edit="about">${esc(c.about.more)}</p>` : '';
  const h1 = c.headline[1] ? `${esc(c.headline[0])} <em>${esc(c.headline[1])}</em>` : esc(c.headline[0]);
  const desc = esc(c.description);

  return `<!doctype html>
<html lang="en-US">
<head>
<meta charset="utf-8">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="${desc}">
<title>${esc(title)}</title>
<meta property="og:type" content="website">
<meta property="og:site_name" content="Borrowed Time Fine Art Gallery">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${desc}">
<meta property="og:image" content="${esc(image)}">
<link rel="canonical" href="${SITE}/${esc(file)}">
<meta property="og:url" content="${SITE}/${esc(file)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${desc}">
<meta name="twitter:image" content="${esc(image)}">
<link rel="icon" type="image/png" href="images/favicon-32x32.png" sizes="32x32" />
<meta name="theme-color" content="#0d0d0f">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,500;0,9..144,700;1,9..144,500&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<link href="${CSS}" rel="stylesheet">
</head>
<body>

<nav class="nav" aria-label="Main">
  <div class="wrap">
    <a class="brand" href="index.html">Borrowed <span>Time</span></a>
    <div class="nav-links">
      <details class="artists">
        <summary>Artists</summary>
        <div class="artists-menu">
${menu}
        </div>
      </details>
      <a class="hide-sm" href="#portfolio">Work</a>
      <a class="hide-sm" href="#about">About</a>${insta}
      <a class="btn btn-primary" href="${book}" target="_blank" rel="noopener">Book<span class="hide-sm"> ${esc(short)}</span></a>
    </div>
  </div>
</nav>

<main>
<header class="hero">
  <div class="wrap">
    <div>
      <div class="eyebrow" data-edit="intro">${esc(c.title)} · Borrowed Time</div>
      <h1 data-edit="intro">${h1}</h1>
      <p class="lede" data-edit="intro">${esc(c.lede)}</p>
      <div class="stats" data-edit="stats">
${shownStats.map(s => `        <div class="stat">${statValue(s)}<span>${esc(s.label)}</span></div>`).join('\n')}
      </div>
      <div class="actions">
        <a class="btn btn-primary" href="${book}" target="_blank" rel="noopener">Book a session →</a>
        <a class="btn btn-ghost" href="#portfolio">See the work</a>
      </div>
    </div>
    <div class="fan" data-edit="fan">
${fan.map(f => `      <figure><img src="images/thumbs/${esc(f.photo)}" alt="${esc(f.label)} tattoo by ${esc(artist.name)}"><figcaption>${esc(f.label)}</figcaption></figure>`).join('\n')}
    </div>
  </div>
</header>

<section class="signature" id="work" data-edit="strip">
  <div class="wrap">
    <div class="head">
      <div><div class="eyebrow">Signature work</div><h2>Start with the best.</h2></div>
      <div class="strip-nav"><button type="button" id="stripPrev" aria-label="Scroll back">←</button><button type="button" id="stripNext" aria-label="Scroll forward">→</button></div>
    </div>
    <div class="strip" id="strip">
${stripHtml}    </div>
  </div>
</section>

<section class="styles">
  <div class="wrap">
    <div class="head"><div><div class="eyebrow">Browse by style</div><h2>What are you after?</h2></div></div>
    <div class="style-grid" id="styleGrid"></div>
  </div>
</section>

<section class="wall" id="portfolio" data-edit="photos">
  <div class="wrap">
    <div class="head">
      <div><div class="eyebrow">The portfolio</div><h2>Every piece, on the wall.</h2></div>
      <p>See something you like? Mention the code under the photo when you book.</p>
    </div>
    <div class="chips" id="chips" role="group" aria-label="Filter by style"></div>
    <div class="grid" id="grid"></div>
    <div class="more"><button type="button" class="btn" id="moreBtn" hidden>Show more</button><small id="moreNote"></small></div>
  </div>
</section>

<section class="about" id="about">
  <div class="wrap">
    <div class="photo" data-edit="about"><img src="${esc(c.about.photo)}" alt="${esc(c.about.alt)}" loading="lazy" decoding="async"></div>
    <div>
      <div class="eyebrow">About ${esc(short)}</div>
      <blockquote data-edit="about">${esc(c.about.quote)}</blockquote>
${tiles}${more}${awardList}
    </div>
  </div>
</section>

<section class="book">
  <div class="wrap">
    <div class="eyebrow">Book with ${esc(short)}</div>
    <h2>Got an idea? Let's put it on you.</h2>
    <p>Bring photos, references, or a code from the portfolio above.</p>
    <div class="steps">
      <div class="step"><i>01</i><h3>Send your idea</h3><p>Fill out the consultation form with the placement, size and any reference photos.</p></div>
      <div class="step"><i>02</i><h3>Talk it through</h3><p>Work out the design, size and placement, and what the piece will take.</p></div>
      <div class="step"><i>03</i><h3>Pick your date</h3><p>Book your session online and come in.</p></div>
    </div>
    <div class="actions">
      <a class="btn btn-primary" href="${book}" target="_blank" rel="noopener">Book appointment</a>
      <a class="btn btn-ghost" href="${esc(shop.consult)}" target="_blank" rel="noopener">Get a consultation</a>
    </div>
  </div>
</section>
</main>

<footer class="footer">
  <nav aria-label="Other artists">
    <a href="index.html">Home</a>
${others}
  </nav>
  <p>&copy; <span id="year">${new Date().getFullYear()}</span> Borrowed Time Fine Art Gallery · McKinney, TX · Website by <strong>cloudhopr</strong></p>
</footer>

<aside class="bar" aria-label="Book an appointment"><span>Book with ${esc(short)}</span><a class="btn btn-primary" href="${book}" target="_blank" rel="noopener">Book →</a></aside>

<div class="lb" id="lb" role="dialog" aria-modal="true" aria-label="Photo viewer">
  <button type="button" class="x" id="lbClose" aria-label="Close">×</button>
  <button type="button" class="nv p" id="lbPrev" aria-label="Previous photo">‹</button>
  <img id="lbImg" alt="">
  <button type="button" class="nv n" id="lbNext" aria-label="Next photo">›</button>
  <div class="cap" id="lbCap"></div>
</div>

<script src="${JS}"></script>
<script>
document.getElementById('year').textContent = new Date().getFullYear();
BTArtist({ artist: ${JSON.stringify(artistId)}, featured: ${JSON.stringify(featured).replace(/</g, '\\u003c')} });
</script>
</body>
</html>
`;
}

module.exports = { PageError, ARTIST_SECTIONS, ADMIN_SECTIONS, applyChange, dropMissingCards, sectionValue, render, countChoices, SMALL };
