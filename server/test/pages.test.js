'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const P = require('../lib/pages');

const HOST = 'borrowedtimetattoomckinney.com';

function seedGallery() {
  return {
    version: 1,
    artists: [
      { id: 'chris', name: 'Chris', page: 'chris.html', code: 'C' },
      { id: 'dexter', name: 'Dexter', page: 'dexter.html', code: 'D' },
    ],
    tags: [{ id: 'animals', label: 'Animals' }, { id: 'color', label: 'Color' }],
    studio: {},
    photos: [
      { id: 'dexter/shark.jpg', artist: 'dexter', file: 'dexter/shark.jpg', tags: ['animals'] },
      { id: 'dexter/rose.jpg', artist: 'dexter', file: 'dexter/rose.jpg', tags: ['color'], before: 'dexter/rose_before.jpg' },
      { id: 'dexter/frog.jpg', artist: 'dexter', file: 'dexter/frog.jpg', tags: ['animals', 'color'] },
      { id: 'dexter/owl.jpg', artist: 'dexter', file: 'dexter/owl.jpg', tags: [] },
      { id: 'chris/wolf.jpg', artist: 'chris', file: 'chris/wolf.jpg', tags: ['animals'] },
    ],
  };
}

function content(name) {
  return {
    title: 'Award-winning artist', headline: [name, 'tattoos.'], short: name, lede: 'Big color work.',
    description: `${name} is a tattoo artist at Borrowed Time Fine Art Gallery in McKinney, TX. See the portfolio.`,
    instagram: '', stats: [{ value: 'count:all', label: 'pieces in the portfolio' }],
    fan: [], strip: [], reviews: [], beforeAfter: [], videos: [], specialties: [], awards: [],
    about: { photo: `images/web/${name.toLowerCase()}.jpg`, alt: name, quote: 'About me.', more: '' },
  };
}

function seedPages() {
  const doc = { version: 1, shop: { book: 'https://book.example/', consult: 'https://consult.example/' }, artists: { dexter: content('Dexter'), chris: content('Chris') } };
  doc.artists.dexter.fan = [{ photo: 'dexter/shark.jpg', label: 'Animals' }, { photo: 'dexter/frog.jpg', label: 'Color' }, { photo: 'dexter/owl.jpg', label: 'Owls' }];
  doc.artists.dexter.reviews = [{ id: 'r1', quote: 'Best shop in town.', name: 'Pat' }];
  doc.artists.dexter.strip = [{ type: 'review', id: 'r1' }, { type: 'photo', photo: 'dexter/shark.jpg' }];
  return doc;
}

async function startPortal() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portal-pages-'));
  const site = path.join(root, 'site');
  fs.mkdirSync(path.join(site, 'data'), { recursive: true });
  fs.writeFileSync(path.join(site, 'data', 'gallery.json'), JSON.stringify(seedGallery()));
  fs.writeFileSync(path.join(site, 'data', 'pages.json'), JSON.stringify(seedPages()));
  process.env.PORTAL_DATA_DIR = path.join(root, 'data');
  process.env.PORTAL_SITE_DIR = site;
  delete require.cache[require.resolve('../portal')];
  const server = await require('../portal').start({ port: 0 });
  const data = path.join(root, 'data');
  const setupCode = fs.readFileSync(path.join(data, 'private', 'setup-code'), 'utf8').trim();
  return { server, base: `http://127.0.0.1:${server.address().port}`, data, setupCode };
}

function browser(base, ip) {
  let cookie = null;
  const call = async (method, p, body, headers = {}) => {
    headers = { 'X-Forwarded-For': ip, 'X-Forwarded-Host': HOST, ...headers };
    if (method === 'POST') {
      headers.Origin = headers.Origin || `https://${HOST}`;
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    }
    if (cookie) headers.Cookie = cookie;
    const raw = Buffer.isBuffer(body);
    const r = await fetch(base + p, { method, headers, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    const set = r.headers.get('set-cookie');
    if (set) cookie = /Max-Age=0/.test(set) ? null : set.split(';')[0];
    return { status: r.status, body: await r.json() };
  };
  return {
    get: p => call('GET', p),
    post: (p, body = {}, headers) => call('POST', p, body, headers),
    upload: (p, buf, type = 'image/jpeg') => call('POST', p, buf, { 'Content-Type': type }),
  };
}

async function withPortal(t) {
  const portal = await startPortal();
  t.after(() => portal.server.close());
  const admin = browser(portal.base, '198.51.100.1');
  assert.strictEqual((await admin.post('/studio/api/setup', { code: portal.setupCode, password: 'correct horse battery' })).status, 200);
  const artists = {};
  for (const id of ['chris', 'dexter']) {
    const { body } = await admin.post(`/studio/api/admin/artists/${id}/pin`);
    artists[id] = browser(portal.base, `203.0.113.${id.length}`);
    assert.strictEqual((await artists[id].post('/studio/api/login', { artist: id, pin: body.pin })).status, 200);
  }
  const page = id => fs.readFileSync(path.join(portal.data, 'pages', `${id}.html`), 'utf8');
  return { ...portal, admin, ...artists, page };
}

test('every start renders each artist page into the data folder', async t => {
  const { page } = await withPortal(t);
  const html = page('dexter');
  assert.match(html, /<h1 data-edit="intro">Dexter <em>tattoos\.<\/em><\/h1>/);
  assert.match(html, /<b data-count="all">4<\/b>/);
  assert.match(html, /<figure class="card review wide" data-slot="0">/);
  assert.match(html, /featured: \["dexter\/shark\.jpg"\]/);
  assert.match(page('chris'), /<title>Chris \| Borrowed Time Fine Art Gallery<\/title>/);
});

test('an artist edits their intro: live at once, typed HTML stays text, and they can undo it', async t => {
  const { dexter, page } = await withPortal(t);
  const r = await dexter.post('/studio/api/page', { section: 'intro', value: { title: 'Color   specialist', headline: ['Dex', '<script>x</script>'], lede: 'Bold "color" & cover-ups.' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.content.title, 'Color specialist');
  const html = page('dexter');
  assert.match(html, /<h1 data-edit="intro">Dex <em>&lt;script&gt;x&lt;\/script&gt;<\/em><\/h1>/);
  assert.match(html, /Bold &quot;color&quot; &amp; cover-ups\./);
  assert.ok(!html.includes('<script>x'));

  const [last] = r.body.history;
  assert.strictEqual(last.section, 'intro');
  assert.strictEqual(last.by, 'Dexter');
  const u = await dexter.post('/studio/api/page/undo', { id: last.id });
  assert.strictEqual(u.status, 200);
  assert.deepStrictEqual(u.body.content.headline, ['Dexter', 'tattoos.']);
  assert.match(page('dexter'), /Dexter <em>tattoos\.<\/em>/);
});

test("artists can only use their own photos, edit their own page, and can't touch reviews", async t => {
  const { dexter, chris, admin } = await withPortal(t);
  const fan = [{ photo: 'dexter/shark.jpg', label: 'A' }, { photo: 'chris/wolf.jpg', label: 'B' }, { photo: 'dexter/owl.jpg', label: 'C' }];
  const bad = await dexter.post('/studio/api/page', { section: 'fan', value: fan });
  assert.strictEqual(bad.status, 400);
  assert.match(bad.body.error, /isn't in your gallery/);
  assert.strictEqual((await chris.post('/studio/api/page', { artist: 'dexter', section: 'intro', value: {} })).status, 403);
  assert.strictEqual((await chris.get('/studio/api/page?artist=dexter')).status, 403);
  assert.strictEqual((await chris.get('/studio/api/page')).body.artist.id, 'chris');
  const rev = await dexter.post('/studio/api/page', { section: 'reviews', value: [] });
  assert.strictEqual(rev.status, 400);
  assert.match(rev.body.error, /Only the shop/);
  // The admin can, and removing a review also takes it out of the strip.
  const ok = await admin.post('/studio/api/page', { artist: 'dexter', section: 'reviews', value: [] });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.deepStrictEqual(ok.body.content.strip, [{ type: 'photo', photo: 'dexter/shark.jpg' }]);
  // Dexter can't undo the admin's review change, but sees it happened.
  const h = ok.body.history[0];
  const seen = (await dexter.get('/studio/api/page')).body.history[0];
  assert.strictEqual(seen.id, h.id);
  assert.strictEqual(seen.canUndo, false);
  assert.strictEqual((await dexter.post('/studio/api/page/undo', { id: h.id })).status, 403);
  // The admin's undo brings the review back into the strip where it was.
  const back = await admin.post('/studio/api/page/undo', { artist: 'dexter', id: h.id });
  assert.deepStrictEqual(back.body.content.strip[0], { type: 'review', id: 'r1' });
  // Undoing an older strip change after the review is gone again leaves the missing card out,
  // so the strip can still be saved.
  const stripSave = await dexter.post('/studio/api/page', { section: 'strip', value: back.body.content.strip });
  await admin.post('/studio/api/page', { artist: 'dexter', section: 'reviews', value: [] });
  const old = await dexter.post('/studio/api/page/undo', { id: stripSave.body.history[0].id });
  assert.strictEqual(old.status, 200, JSON.stringify(old.body));
  assert.ok(!old.body.content.strip.some(s => s.type === 'review'));
  assert.strictEqual((await dexter.post('/studio/api/page', { section: 'strip', value: old.body.content.strip })).status, 200);
});

test('strip, before/after and awards: checked, rendered in order', async t => {
  const { dexter, page } = await withPortal(t);
  assert.strictEqual((await dexter.post('/studio/api/page', { section: 'beforeAfter', value: [{ photo: 'dexter/shark.jpg', title: 'No before' }] })).status, 400);
  const ba = await dexter.post('/studio/api/page', { section: 'beforeAfter', value: [{ photo: 'dexter/rose.jpg', title: 'Rose cover-up' }] });
  assert.strictEqual(ba.status, 200, JSON.stringify(ba.body));
  const id = ba.body.content.beforeAfter[0].id;
  const strip = [{ type: 'photo', photo: 'dexter/frog.jpg' }, { type: 'beforeAfter', id }, { type: 'review', id: 'r1' }, { type: 'photo', photo: 'dexter/shark.jpg' }];
  const r = await dexter.post('/studio/api/page', { section: 'strip', value: strip });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const html = page('dexter');
  assert.match(html, /<div class="card wide" data-slot="1">[\s\S]*src="images\/dexter\/rose_before\.jpg"[\s\S]*src="images\/dexter\/rose\.jpg"/);
  assert.match(html, /<figure class="card review wide" data-slot="2">/);
  assert.match(html, /featured: \["dexter\/frog\.jpg","dexter\/shark\.jpg"\]/);
  assert.strictEqual((await dexter.post('/studio/api/page', { section: 'strip', value: [...strip, strip[0]] })).status, 400);

  const aw = await dexter.post('/studio/api/page', { section: 'awards', value: [{ place: 3, category: 'Cover Up', event: 'InkMasters' }, { place: 1, category: 'Best Back', event: '' }] });
  assert.strictEqual(aw.status, 200, JSON.stringify(aw.body));
  const h2 = page('dexter');
  assert.match(h2, /<div class="gold"><b>1<\/b><span>First place<\/span><\/div>\n\s+<div class="bronze"><b>1<\/b>/);
  assert.match(h2, /See all 2 awards[\s\S]*<li>1st · Best Back<\/li>\n\s+<li>3rd · Cover Up · InkMasters<\/li>/);
  assert.strictEqual((await dexter.post('/studio/api/page', { section: 'awards', value: [{ place: 4, category: 'x' }] })).status, 400);
});

test('links: Instagram handles are tidied, short search descriptions refused', async t => {
  const { dexter, page } = await withPortal(t);
  const desc = 'Dexter tattoos full color work and cover-ups at Borrowed Time in McKinney, TX.';
  const r = await dexter.post('/studio/api/page', { section: 'links', value: { instagram: '@tattoosbydexter', description: desc } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.content.instagram, 'https://www.instagram.com/tattoosbydexter/');
  assert.match(page('dexter'), /href="https:\/\/www\.instagram\.com\/tattoosbydexter\/"/);
  assert.match(page('dexter'), /<meta name="description" content="Dexter tattoos full color/);
  assert.strictEqual((await dexter.post('/studio/api/page', { section: 'links', value: { instagram: 'javascript:alert(1)', description: desc } })).status, 400);
  assert.strictEqual((await dexter.post('/studio/api/page', { section: 'links', value: { instagram: '', description: 'Too short.' } })).status, 400);
});

test('deleting a hero photo re-renders the page with the newest photo in its place', async t => {
  const { dexter, page } = await withPortal(t);
  assert.match(page('dexter'), /images\/thumbs\/dexter\/owl\.jpg/);
  assert.strictEqual((await dexter.post('/studio/api/photos/delete', { id: 'dexter/owl.jpg' })).status, 200);
  const html = page('dexter');
  assert.ok(!html.includes('owl.jpg'));
  // Photos without a before shot come first; with none left, a before/after's finished photo.
  assert.match(html, /<div class="fan" data-edit="fan">\n.*shark.*\n.*frog.*\n.*images\/thumbs\/dexter\/rose\.jpg/);
  assert.match(html, /<b data-count="all">3<\/b>/);
});

test('a new portrait goes on the about section; other people\'s files are refused', async t => {
  const { dexter, data, page } = await withPortal(t);
  const img = await sharp({ create: { width: 800, height: 1000, channels: 3, background: '#335' } }).jpeg().toBuffer();
  const up = await dexter.upload('/studio/api/page/portrait', img);
  assert.strictEqual(up.status, 200, JSON.stringify(up.body));
  assert.match(up.body.photo, /^images\/uploads\/dexter\/\d{4}-\d\d-\d\d-[0-9a-f]{10}-portrait\.jpg$/);
  assert.ok(fs.existsSync(path.join(data, up.body.photo.slice('images/'.length))));
  const about = { photo: up.body.photo, alt: 'Dexter at work', quote: 'Hi.', more: '' };
  assert.strictEqual((await dexter.post('/studio/api/page', { section: 'about', value: about })).status, 200);
  assert.match(page('dexter'), new RegExp(`<meta property="og:image" content="https://borrowedtimetattoomckinney.com/${up.body.photo}">`));
  for (const photo of ['images/uploads/chris/2026-01-01-abcdef1234-portrait.jpg', 'images/chris/wolf.jpg', '../private/accounts.json', 'https://evil.example/x.jpg']) {
    const r = await dexter.post('/studio/api/page', { section: 'about', value: { ...about, photo } });
    assert.strictEqual(r.status, 400, photo);
  }
});

test('render() tolerates missing pieces: deleted strip photos, unknown cards', () => {
  const doc = seedPages();
  doc.artists.dexter.strip = [{ type: 'photo', photo: 'dexter/gone.jpg' }, { type: 'review', id: 'r1' }, { type: 'video', id: 'nope' }];
  const html = P.render(doc, seedGallery(), 'dexter');
  assert.match(html, /<figure class="card review wide" data-slot="0">/); // slots count only what's left
  assert.match(html, /featured: \[\]/);
});

test('an automatic count of zero is left off the page', () => {
  const { render } = require('../lib/pages');
  const doc = { shop: { book: 'https://book', consult: 'https://c' }, artists: { a: {
    title: 'T', headline: ['A', ''], short: 'A', lede: 'L', description: 'd'.repeat(60), instagram: '',
    stats: [{ value: 'count:all', label: 'pieces' }, { value: 'count:awards', label: 'awards' }, { value: '4+', label: 'years' }],
    fan: [], strip: [], reviews: [], about: { photo: 'images/x.jpg', alt: 'x', quote: 'q', more: '' },
    specialties: [], awards: [], beforeAfter: [], videos: [],
  } } };
  const gallery = { artists: [{ id: 'a', name: 'A', page: 'a.html' }], tags: [], photos: [{ id: 'a/1.jpg', file: 'a/1.jpg', artist: 'a', tags: [] }] };
  const html = render(doc, gallery, 'a');
  assert.match(html, /<span>pieces<\/span>/);
  assert.match(html, /<span>years<\/span>/);
  assert.doesNotMatch(html, /<span>awards<\/span>/);
});
