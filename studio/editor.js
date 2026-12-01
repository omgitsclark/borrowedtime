// "Edit my page": a live preview of an artist's page where each part can be tapped to change it,
// a list of the same parts, photo management and the change history with undo.
// studio.js calls BTEditor(helpers) once and uses what it returns.
window.BTEditor = function (S) {
  const { h, api, show, message, prepare, sendPhoto, thumbImg } = S;

  const NAMES = {
    intro: 'Top of the page',
    stats: 'Numbers',
    fan: 'Hero photos',
    strip: 'Signature work strip',
    beforeAfter: 'Before & after',
    about: 'About you',
    specialties: 'Specialties',
    awards: 'Awards',
    links: 'Instagram & Google',
    reviews: 'Reviews',
    videos: 'Videos',
    identity: 'Short name',
  };
  const HELP = {
    intro: 'The line above your name, your name, and the intro under it.',
    stats: 'Up to three numbers under the intro. Automatic ones count themselves.',
    fan: 'The three photos fanned out at the top.',
    strip: 'Your best work, in order: photos, before/afters, videos and reviews.',
    beforeAfter: 'Cover-ups and reworks that visitors can slide between.',
    about: 'Your photo and bio.',
    specialties: 'Three short tiles about what you do best.',
    awards: 'Convention awards. The best ones show as medals.',
    links: 'Your Instagram, and the text Google shows for your page.',
    reviews: 'Customer reviews. Only the shop adds or changes the words.',
    videos: 'Video text. New videos are added by the web developer.',
    identity: 'The short name used in buttons like "Book with …".',
  };

  let app = null; // { artistId, asAdmin, tab }
  let info = null; // the server's page info for app.artistId
  let uid = 0;

  const clone = x => JSON.parse(JSON.stringify(x));
  const q = () => `?artist=${encodeURIComponent(app.artistId)}`;

  // ----- Tabs -----

  function renderTabs(el) {
    document.body.classList.toggle('has-tabs', Boolean(app));
    el.hidden = !app;
    if (!app) return el.replaceChildren();
    const tab = (id, label, icon) => h('button', {
      type: 'button',
      class: 'tab',
      'aria-current': app.tab === id ? 'page' : false,
      onclick: () => go(id),
    }, h('span', { class: 'tab-icon', 'aria-hidden': 'true' }, icon), label);
    el.replaceChildren(
      tab('page', app.asAdmin ? 'Page' : 'My page', '◧'),
      tab('photos', 'Photos', '▦'),
      tab('history', 'History', '↺'));
  }

  function open(artistId, asAdmin, tab = 'page') {
    app = { artistId, asAdmin, tab };
    info = null;
    toastEl.hidden = true;
    go(tab);
  }

  function close() {
    app = null;
    info = null;
    toastEl.hidden = true;
    closeSheets();
  }

  function go(tab) {
    app.tab = tab;
    // Photo changes in the Photos tab change the page too, so fetch it fresh.
    info = null;
    closeSheets();
    if (tab === 'photos') return S.photosView(app.artistId, app.asAdmin);
    if (tab === 'history') return historyView();
    return pageView();
  }

  async function load() {
    try {
      info = await api('GET', `page${q()}`);
      return true;
    } catch (err) {
      if (err.status === 401) { S.start(); return false; }
      show(adminBack(), h('h1', null, 'Your page'), h('p', { class: 'message error' }, err.message),
        h('button', { class: 'btn secondary', onclick: () => go(app.tab) }, 'Try again'));
      return false;
    }
  }

  function adminBack() {
    return app && app.asAdmin ? h('p', null, h('button', { class: 'link', onclick: S.adminView }, '← Admin')) : null;
  }

  // ----- Toast -----

  const toastEl = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite', hidden: true });
  document.body.append(toastEl);
  let toastTimer;
  function toast(text, undoEntry) {
    clearTimeout(toastTimer);
    toastEl.replaceChildren(h('span', null, text));
    if (undoEntry) toastEl.append(h('button', { type: 'button', class: 'toast-btn', onclick: () => undo(undoEntry) }, 'Undo'));
    toastEl.hidden = false;
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 8000);
  }

  async function undo(entry) {
    toastEl.hidden = true;
    try {
      info = await api('POST', 'page/undo', { artist: app.artistId, id: entry.id });
      toast(`${NAMES[entry.section]} put back.`);
      if (app.tab === 'history') historyView(); else pageView({ focus: entry.section });
    } catch (err) {
      if (err.status === 401) return S.start();
      toast(err.message);
    }
  }

  // ----- My page -----

  function photoCount(value) {
    const photos = info.photos;
    if (value === 'count:all') return photos.length;
    if (value === 'count:awards') return (info.content.awards || []).length;
    if (value.startsWith('count:tag:')) {
      const t = value.slice('count:tag:'.length);
      return photos.filter(p => p.tags.includes(t)).length;
    }
    return value;
  }

  function summary(section) {
    const c = info.content;
    const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
    switch (section) {
      case 'intro': return `${c.headline.filter(Boolean).join(' ')} · ${c.title}`;
      case 'stats': return c.stats.map(s => `${photoCount(s.value)} ${s.label}`).join(' · ');
      case 'fan': return c.fan.map(f => f.label).join(' · ');
      case 'strip': return info.small
        ? `Shows once you have 16 photos (you have ${info.photos.length})`
        : n(c.strip.length, 'card', 'cards') + (c.strip.filter(s => s.type === 'photo').length < 8 ? ' · your newest photos fill the rest' : '');
      case 'beforeAfter': return c.beforeAfter.length ? c.beforeAfter.map(b => b.title).join(' · ') : 'None yet';
      case 'about': return c.about.quote;
      case 'specialties':
        if ((c.awards || []).length) return 'Your awards show in this spot instead';
        return c.specialties.length ? c.specialties.map(s => s.title).join(' · ') : 'None yet';
      case 'awards': return c.awards.length ? n(c.awards.length, 'award', 'awards') : 'None yet';
      case 'links': return c.instagram ? c.instagram.replace(/^https:\/\/www\.instagram\.com\/|\/$/g, '@').replace(/@$/, '') : 'No Instagram link';
      case 'reviews': return c.reviews.length ? n(c.reviews.length, 'review', 'reviews') : 'None yet';
      case 'videos': return c.videos.length ? c.videos.map(v => v.title).join(' · ') : 'None yet';
      case 'identity': return c.short;
      default: return '';
    }
  }

  function sectionRow(section) {
    return h('button', { type: 'button', class: 'section-row', onclick: () => edit(section) },
      h('span', { class: 'section-text' },
        h('strong', null, NAMES[section]),
        h('span', { class: 'section-sum' }, summary(section))),
      h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'));
  }

  async function pageView(opts = {}) {
    if (!info && !(await load())) return;
    const page = info.artist.page;
    const frame = h('iframe', {
      class: 'preview-frame',
      src: `/${page}?preview=${Date.now()}`,
      title: `Preview of ${app.asAdmin ? `${info.artist.name}'s` : 'your'} page`,
    });
    frame.addEventListener('load', () => wirePreview(frame, opts.focus));
    const artistSections = info.sections.filter(s => !['reviews', 'videos', 'identity'].includes(s));
    const shopSections = info.sections.filter(s => ['reviews', 'videos', 'identity'].includes(s));
    show(
      adminBack(),
      h('h1', null, app.asAdmin ? `${info.artist.name}'s page` : 'Your page'),
      h('p', { class: 'muted' }, 'Tap any outlined part to change it. Changes go live as soon as you save. ',
        h('a', { href: `/${page}`, target: '_blank', rel: 'noopener' }, 'Open the page ↗')),
      h('div', { class: 'preview-wrap' }, frame),
      h('h2', null, 'Share'),
      h('div', { class: 'section-list' },
        h('button', { type: 'button', class: 'section-row', onclick: cardView },
          h('span', { class: 'section-text' },
            h('strong', null, 'Business card'),
            h('span', { class: 'section-sum' }, 'A picture with a QR code to your page, to text or post')),
          h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'))),
      h('h2', null, 'Every part of the page'),
      h('div', { class: 'section-list' }, artistSections.map(sectionRow)),
      shopSections.length ? [
        h('h2', null, 'Shop only'),
        h('div', { class: 'section-list' }, shopSections.map(sectionRow)),
      ] : null,
      app.asAdmin ? null : S.signOutButtons(),
    );
    if (opts.toast) toast('Saved. It\'s live on your page.', info.history[0]);
  }

  // Outlines the editable parts inside the preview and makes a tap open their editor.
  function wirePreview(frame, focus) {
    let doc;
    try { doc = frame.contentDocument; } catch { return; }
    if (!doc || !doc.head) return;
    const style = doc.createElement('style');
    style.textContent = '[data-edit]{outline:2px dashed rgba(92,195,222,.85)!important;outline-offset:3px;cursor:pointer}'
      + '[data-edit]:hover{outline-style:solid!important}';
    doc.head.append(style);
    doc.addEventListener('click', e => {
      const target = e.target.closest && e.target.closest('[data-edit]');
      if (target) {
        e.preventDefault();
        e.stopPropagation();
        const s = target.getAttribute('data-edit');
        if (s === 'photos') go('photos');
        else if (info.sections.includes(s)) edit(s);
        return;
      }
      // Links would take the preview away from the page.
      if (e.target.closest && e.target.closest('a')) e.preventDefault();
    }, true);
    if (focus) {
      const el = doc.querySelector(`[data-edit="${focus === 'specialties' ? 'awards' : focus}"]`) || doc.querySelector(`[data-edit="${focus}"]`);
      if (el) {
        // Again once the page's script has added the photo cards above it.
        const win = doc.defaultView;
        const go = () => win.scrollTo(0, Math.max(0, el.getBoundingClientRect().top + win.scrollY - 60));
        go();
        setTimeout(go, 700);
      }
    }
  }

  // ----- Section editor sheets -----

  let sheets = [];
  function closeSheets() {
    sheets.forEach(s => s.remove());
    sheets = [];
    document.body.classList.remove('sheet-open');
  }

  // A full-screen panel over the page. Returns { el, body, close }.
  function overlay(title, { onCancel, action, cls = '', cancelText = 'Cancel' } = {}) {
    const body = h('div', { class: 'sheet-body' });
    const heading = h('h2', { tabindex: '-1' }, title);
    const cancel = h('button', { type: 'button', class: 'link sheet-cancel' }, cancelText);
    const el = h('div', { class: `sheet ${cls}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'sheet-head' }, cancel, heading, action || h('span', { class: 'sheet-spacer' })),
      body);
    const prevFocus = document.activeElement;
    const close = () => {
      el.remove();
      sheets = sheets.filter(s => s !== el);
      if (!sheets.length) document.body.classList.remove('sheet-open');
      if (prevFocus && prevFocus.isConnected) prevFocus.focus();
    };
    cancel.addEventListener('click', () => (onCancel ? onCancel(close) : close()));
    el.addEventListener('keydown', e => {
      if (e.key === 'Escape' && sheets[sheets.length - 1] === el) { e.stopPropagation(); cancel.click(); }
    });
    document.body.append(el);
    document.body.classList.add('sheet-open');
    toastEl.hidden = true;
    sheets.push(el);
    heading.focus();
    return { el, body, close };
  }

  function edit(section) {
    const build = editors[section];
    if (!build) return;
    const content = clone(info.content);
    const msg = message();
    const save = h('button', { type: 'button', class: 'btn small' }, 'Save');
    const saveBig = h('button', { type: 'button', class: 'btn' }, 'Save · goes live now');
    let ed;
    const sheet = overlay(NAMES[section], {
      action: save,
      onCancel: close => {
        if (JSON.stringify(ed.value()) !== startValue && !confirm('Throw away your changes?')) return;
        close();
      },
    });
    ed = build(content, sheet);
    const startValue = JSON.stringify(ed.value());
    sheet.body.append(h('p', { class: 'muted small sheet-help' }, HELP[section]), ...[ed.body].flat().filter(Boolean), msg,
      h('div', { class: 'stack' }, saveBig));
    const doSave = async () => {
      save.disabled = saveBig.disabled = true;
      msg.set('');
      try {
        info = await api('POST', 'page', { artist: app.artistId, section, value: ed.value() });
        sheet.close();
        pageView({ focus: section, toast: true });
      } catch (err) {
        if (err.status === 401) { closeSheets(); return S.start(); }
        msg.set(err.message);
        msg.scrollIntoView({ block: 'nearest' });
      } finally {
        save.disabled = saveBig.disabled = false;
      }
    };
    save.addEventListener('click', doSave);
    saveBig.addEventListener('click', doSave);
  }

  // ----- Form pieces -----

  function field(label, input, { hint, max } = {}) {
    const id = `f${++uid}`;
    input.id = id;
    let count = null;
    if (max) {
      count = h('span', { class: 'count', 'aria-hidden': 'true' });
      const update = () => {
        count.textContent = `${input.value.length}/${max}`;
        count.classList.toggle('over', input.value.length > max);
      };
      input.addEventListener('input', update);
      update();
    }
    return h('div', { class: 'field' },
      h('label', { for: id }, h('span', null, label), count),
      hint ? h('p', { class: 'muted small hint' }, hint) : null,
      input);
  }

  function textInput(value, max, attrs = {}) {
    const el = h('input', { type: 'text', maxlength: max ? String(max) : false, autocomplete: 'off', ...attrs });
    el.value = value || '';
    return el;
  }

  function textArea(value, max, rows = 3) {
    const el = h('textarea', { rows: String(rows), maxlength: max ? String(max) : false });
    el.value = value || '';
    return el;
  }

  function select(options, value) {
    const el = h('select', null, options.map(o => h('option', { value: o.value, selected: o.value === value }, o.label)));
    el.value = value;
    return el;
  }

  function iconButton(label, text, onclick, attrs = {}) {
    return h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, title: label, onclick, ...attrs }, text);
  }

  // Up / down / remove buttons for item i of list; redraw() draws the list again.
  function rowTools(list, i, redraw, what, canRemove = true) {
    const move = d => {
      const [x] = list.splice(i, 1);
      list.splice(i + d, 0, x);
      redraw();
    };
    return h('div', { class: 'row-tools' },
      iconButton(`Move ${what} up`, '↑', () => move(-1), { disabled: i === 0 }),
      iconButton(`Move ${what} down`, '↓', () => move(1), { disabled: i === list.length - 1 }),
      iconButton(`Remove ${what}`, '✕', () => { list.splice(i, 1); redraw(); }, { class: 'icon-btn danger', disabled: !canRemove }));
  }

  function imgFor(path, alt = '') {
    return h('img', { src: `/${path}`, alt, loading: 'lazy' });
  }

  // A grid of the artist's photos to choose from. single: tapping one picks it.
  function pickPhotos({ title, photos, multiple = false, onPick }) {
    const chosen = new Set();
    const done = multiple ? h('button', { type: 'button', class: 'btn small', disabled: true }, 'Add') : null;
    const sheet = overlay(title, { action: done, cls: 'picker' });
    if (!photos.length) {
      sheet.body.append(h('p', { class: 'muted' }, 'No photos to pick from here.'));
      return;
    }
    if (multiple) {
      done.addEventListener('click', () => {
        sheet.close();
        onPick(photos.filter(p => chosen.has(p.file)));
      });
    }
    if (multiple) sheet.body.append(h('p', { class: 'muted small' }, 'Tap photos to choose them, then tap Add.'));
    sheet.body.append(
      h('div', { class: 'photo-grid' }, photos.map((p, i) => h('button', {
        type: 'button',
        class: 'photo-tile',
        'aria-label': `Photo ${i + 1}${p.tags.length ? `: ${p.tags.join(', ')}` : ''}`,
        'aria-pressed': multiple ? 'false' : false,
        onclick: e => {
          if (!multiple) { sheet.close(); onPick(p); return; }
          const on = !chosen.has(p.file);
          if (on) chosen.add(p.file); else chosen.delete(p.file);
          e.currentTarget.setAttribute('aria-pressed', String(on));
          done.disabled = !chosen.size;
          done.textContent = chosen.size ? `Add ${chosen.size}` : 'Add';
        },
      }, thumbImg(p.file, ''), p.before ? h('span', { class: 'badge' }, 'Before/after') : null))));
  }

  // ----- One editor per section. Each returns { body, value() } -----

  const editors = {
    intro(c) {
      const title = textInput(c.title, 60);
      const first = textInput(c.headline[0], 24);
      const second = textInput(c.headline[1], 24);
      const lede = textArea(c.lede, 220, 4);
      return {
        body: [
          field('Line above your name', title, { max: 60, hint: 'Like "Award-winning artist".' }),
          field('Your name (big, white)', first, { max: 24 }),
          field('Second word (big, in color)', second, { max: 24, hint: 'Like "tattoos." Leave empty to skip.' }),
          field('Intro', lede, { max: 220 }),
        ],
        value: () => ({ title: title.value, headline: [first.value, second.value], lede: lede.value }),
      };
    },

    stats(c) {
      const rows = c.stats.map(s => ({ ...s }));
      const box = h('div', { class: 'rows' });
      const OWN = '__own';
      const options = [...info.counts, { value: OWN, label: 'A number I type' }];
      const add = h('button', { type: 'button', class: 'btn small secondary', onclick: () => { rows.push({ value: 'count:all', label: '' }); draw(); } }, '+ Add a number');
      function draw() {
        box.replaceChildren(...rows.map((s, i) => {
          const own = !s.value.startsWith('count:');
          const kind = select(options, own ? OWN : s.value);
          const typed = textInput(own ? s.value : '', 8, { inputmode: 'text', placeholder: '4+' });
          const label = textInput(s.label, 40);
          const now = h('p', { class: 'muted small' });
          const update = () => {
            const isOwn = kind.value === OWN;
            typed.closest('.field').hidden = !isOwn;
            s.value = isOwn ? typed.value : kind.value;
            const n = isOwn ? null : photoCount(kind.value);
            now.textContent = isOwn ? '' : n ? `Shows ${n} right now.` : 'This is 0 right now, so it\'s hidden on the page.';
          };
          kind.addEventListener('change', update);
          typed.addEventListener('input', update);
          label.addEventListener('input', () => { s.label = label.value; });
          const card = h('div', { class: 'row-card' },
            h('div', { class: 'row-head' }, h('strong', null, `Number ${i + 1}`), rowTools(rows, i, draw, `number ${i + 1}`, rows.length > 1)),
            field('Number', kind), now,
            field('Your number', typed, { max: 8 }),
            field('Words under it', label, { max: 40 }));
          queueMicrotask(update);
          return card;
        }));
        add.hidden = rows.length >= 3;
      }
      draw();
      return { body: [box, add], value: () => rows.map(s => ({ value: s.value, label: s.label })) };
    },

    fan(c) {
      const files = new Set(info.photos.map(p => p.file));
      // A deleted pick is filled in on the page with the newest unused photo (ones without a
      // "before" first); start from what the page shows.
      const fan = [];
      for (const f of c.fan) if (files.has(f.photo) && !fan.some(o => o.photo === f.photo)) fan.push({ ...f });
      for (const pass of [p => !p.before, () => true]) {
        for (const p of info.photos) {
          if (fan.length >= 3) break;
          if (pass(p) && !fan.some(o => o.photo === p.file)) fan.push({ photo: p.file, label: (info.tags.find(t => t.id === p.tags[0]) || { label: 'Tattoo' }).label });
        }
      }
      const box = h('div', { class: 'rows' });
      function draw() {
        box.replaceChildren(...fan.map((f, i) => {
          const label = textInput(f.label, 24);
          label.addEventListener('input', () => { f.label = label.value; });
          const has = files.has(f.photo);
          return h('div', { class: 'row-card fan-card' },
            h('button', {
              type: 'button',
              class: 'pick-thumb',
              'aria-label': `Change hero photo ${i + 1}`,
              onclick: () => pickPhotos({
                title: `Hero photo ${i + 1}`,
                photos: info.photos.filter(p => !fan.some((o, j) => j !== i && o.photo === p.file)),
                onPick: p => { f.photo = p.file; draw(); },
              }),
            }, has ? thumbImg(f.photo, '') : h('span', null, 'Pick a photo'), h('span', { class: 'pick-label' }, 'Change')),
            h('div', { class: 'grow' },
              h('strong', null, ['Left', 'Middle', 'Right'][i]),
              field('Label', label, { max: 24 })));
        }));
      }
      draw();
      return { body: box, value: () => fan.map(f => ({ photo: f.photo, label: f.label })) };
    },

    strip(c) {
      // Photos deleted since they were picked are left out.
      const files = new Set(info.photos.map(p => p.file));
      const items = c.strip.filter(s => s.type !== 'photo' || files.has(s.photo)).map(s => ({ ...s }));
      const list = h('div', { class: 'rows' });
      const extras = h('div', { class: 'actions' });
      const note = info.small
        ? h('p', { class: 'note' }, `This strip shows on your page once you have 16 photos (you have ${info.photos.length}). You can set it up now.`)
        : h('p', { class: 'muted small' }, 'If fewer than 8 photos are picked, your newest photos fill in after them.');
      const label = s => {
        if (s.type === 'photo') return ['Photo', ''];
        if (s.type === 'beforeAfter') {
          const b = c.beforeAfter.find(x => x.id === s.id);
          return ['Before/after', b ? b.title : ''];
        }
        if (s.type === 'video') {
          const v = c.videos.find(x => x.id === s.id);
          return ['Video', v ? v.title : ''];
        }
        const r = c.reviews.find(x => x.id === s.id);
        return ['Review', r ? `${r.name}: “${r.quote.slice(0, 60)}${r.quote.length > 60 ? '…' : ''}”` : ''];
      };
      const thumb = s => {
        if (s.type === 'photo') return thumbImg(s.photo, '');
        if (s.type === 'beforeAfter') {
          const b = c.beforeAfter.find(x => x.id === s.id);
          return b ? thumbImg(b.photo, '') : null;
        }
        if (s.type === 'video') {
          const v = c.videos.find(x => x.id === s.id);
          return v && v.poster ? imgFor(v.poster) : h('span', { class: 'thumb-icon' }, '▶');
        }
        return h('span', { class: 'thumb-icon' }, '“');
      };
      function draw() {
        list.replaceChildren(...(items.length ? items.map((s, i) => {
          const [kind, text] = label(s);
          return h('div', { class: 'row-line' },
            h('span', { class: 'row-thumb' }, thumb(s)),
            h('span', { class: 'grow row-text' }, h('strong', null, `${i + 1}. ${kind}`), text ? h('span', { class: 'muted small' }, text) : null),
            rowTools(items, i, draw, `card ${i + 1}`));
        }) : [h('p', { class: 'muted' }, 'Nothing picked: your newest photos show here.')]));
        const inStrip = (type, id) => items.some(s => s.type === type && s.id === id);
        const cards = [
          ...c.beforeAfter.filter(b => !inStrip('beforeAfter', b.id)).map(b => ({ type: 'beforeAfter', id: b.id, text: `+ Before/after: ${b.title}` })),
          ...c.videos.filter(v => !inStrip('video', v.id)).map(v => ({ type: 'video', id: v.id, text: `+ Video: ${v.title}` })),
          ...c.reviews.filter(r => !inStrip('review', r.id)).map(r => ({ type: 'review', id: r.id, text: `+ Review from ${r.name}: “${r.quote.slice(0, 28).trim()}${r.quote.length > 28 ? '…' : ''}”` })),
        ];
        const full = items.length >= 30;
        extras.replaceChildren(
          h('button', {
            type: 'button',
            class: 'btn small',
            disabled: full,
            onclick: () => pickPhotos({
              title: 'Add photos to the strip',
              photos: info.photos.filter(p => !items.some(s => s.type === 'photo' && s.photo === p.file)),
              multiple: true,
              onPick: ps => { ps.forEach(p => { if (items.length < 30) items.push({ type: 'photo', photo: p.file }); }); draw(); },
            }),
          }, '+ Add photos'),
          ...cards.map(x => h('button', {
            type: 'button',
            class: 'btn small secondary',
            disabled: full,
            onclick: () => { items.push({ type: x.type, id: x.id }); draw(); },
          }, x.text)));
      }
      draw();
      return {
        body: [note, list, h('h3', null, 'Add to the strip'), extras,
          info.role === 'admin' ? null : h('p', { class: 'muted small' }, 'Reviews are added by the shop. Here you pick which ones show and where.')],
        value: () => items.map(s => (s.type === 'photo' ? { type: 'photo', photo: s.photo } : { type: s.type, id: s.id })),
      };
    },

    beforeAfter(c) {
      const withBefore = info.photos.filter(p => p.before);
      // A card whose photo was deleted, or lost its "before" picture, can't stay.
      const cards = c.beforeAfter.filter(b => withBefore.some(p => p.file === b.photo)).map(b => ({ id: b.id, photo: b.photo, title: b.title }));
      const box = h('div', { class: 'rows' });
      const add = h('button', { type: 'button', class: 'btn small' }, '+ Add a before/after');
      add.addEventListener('click', () => pickPhotos({
        title: 'Pick the finished photo',
        photos: withBefore,
        onPick: p => { cards.push({ photo: p.file, title: '' }); draw(); },
      }));
      function draw() {
        box.replaceChildren(...cards.map((b, i) => {
          const title = textInput(b.title, 60);
          title.addEventListener('input', () => { b.title = title.value; });
          const p = info.photos.find(x => x.file === b.photo);
          return h('div', { class: 'row-card' },
            h('div', { class: 'row-head' }, h('strong', null, `Card ${i + 1}`), rowTools(cards, i, draw, `card ${i + 1}`)),
            h('div', { class: 'ba-pair' },
              // "Before" pictures have no thumbnail, only the full-size copy.
              p && p.before ? h('figure', null, imgFor(`images/${p.before}`, 'Before'), h('figcaption', null, 'Before')) : null,
              h('figure', null, thumbImg(b.photo, 'After'), h('figcaption', null, 'After')),
              h('button', {
                type: 'button',
                class: 'btn small secondary',
                onclick: () => pickPhotos({ title: 'Pick the finished photo', photos: withBefore, onPick: np => { b.photo = np.file; draw(); } }),
              }, 'Change')),
            field('Title', title, { max: 60 }));
        }));
        add.hidden = cards.length >= 10 || !withBefore.length;
      }
      draw();
      return {
        body: [box, add,
          withBefore.length ? null : h('p', { class: 'note' }, 'To make one, open Photos, tap the finished tattoo and add its "before" picture. Then come back here.')],
        value: () => cards.map(b => ({ id: b.id, photo: b.photo, title: b.title })),
      };
    },

    about(c) {
      const a = { ...c.about };
      const img = h('img', { src: `/${a.photo}`, alt: '' });
      const msg = message();
      const alt = textInput(a.alt, 120);
      const quote = textArea(a.quote, 400, 4);
      const more = textArea(a.more, 700, 6);
      const upload = h('input', { type: 'file', accept: 'image/*', class: 'visually-hidden', id: `portrait-${++uid}` });
      upload.addEventListener('change', async () => {
        const file = upload.files[0];
        if (!file) return;
        msg.set('Uploading…', 'muted');
        try {
          const r = await sendPhoto(`page/portrait${q()}`, await prepare(file));
          a.photo = r.photo;
          img.src = `/${a.photo}`;
          msg.set('Uploaded. Save to put it on your page.', 'ok');
        } catch (err) {
          msg.set(err.message);
        }
        upload.value = '';
      });
      return {
        body: [
          h('div', { class: 'about-photo' }, img,
            h('div', { class: 'actions' },
              h('button', {
                type: 'button',
                class: 'btn small secondary',
                onclick: () => pickPhotos({ title: 'Pick your about photo', photos: info.photos, onPick: p => { a.photo = `images/${p.file}`; img.src = `/${a.photo}`; } }),
              }, 'Pick from my photos'),
              h('label', { class: 'btn small secondary', for: upload.id, role: 'button', tabindex: '0' }, 'Upload a new photo'),
              upload),
            msg),
          field('Describe the photo', alt, { max: 120, hint: 'For people who can\'t see it, like "Dexter at his station".' }),
          field('Main bio line (shows big)', quote, { max: 400 }),
          field('More about you (behind "Read more")', more, { max: 700 }),
        ],
        value: () => ({ photo: a.photo, alt: alt.value, quote: quote.value, more: more.value }),
      };
    },

    specialties(c) {
      const rows = c.specialties.map(s => ({ ...s }));
      const box = h('div', { class: 'rows' });
      const add = h('button', { type: 'button', class: 'btn small secondary', onclick: () => { rows.push({ title: '', text: '' }); draw(); } }, '+ Add a specialty');
      function draw() {
        box.replaceChildren(...rows.map((s, i) => {
          const title = textInput(s.title, 40);
          const text = textInput(s.text, 90);
          title.addEventListener('input', () => { s.title = title.value; });
          text.addEventListener('input', () => { s.text = text.value; });
          return h('div', { class: 'row-card' },
            h('div', { class: 'row-head' }, h('strong', null, `Specialty ${i + 1}`), rowTools(rows, i, draw, `specialty ${i + 1}`)),
            field('Title', title, { max: 40 }), field('One line about it', text, { max: 90 }));
        }));
        add.hidden = rows.length >= 3;
      }
      draw();
      return {
        body: [(c.awards || []).length ? h('p', { class: 'note' }, 'Your page shows your award medals in this spot. These show instead if you have no awards.') : null, box, add],
        value: () => rows.map(s => ({ title: s.title, text: s.text })),
      };
    },

    awards(c) {
      const rows = c.awards.map(a => ({ ...a }));
      const box = h('div', { class: 'rows' });
      const places = [{ value: '1', label: '1st place' }, { value: '2', label: '2nd place' }, { value: '3', label: '3rd place' }];
      const add = h('button', { type: 'button', class: 'btn small secondary', onclick: () => { rows.unshift({ place: 1, category: '', event: '' }); draw(); } }, '+ Add an award');
      function draw() {
        box.replaceChildren(...rows.map((a, i) => {
          const place = select(places, String(a.place));
          const cat = textInput(a.category, 50, { placeholder: 'Best Coverup' });
          const ev = textInput(a.event, 60, { placeholder: 'Convention name' });
          place.addEventListener('change', () => { a.place = Number(place.value); });
          cat.addEventListener('input', () => { a.category = cat.value; });
          ev.addEventListener('input', () => { a.event = ev.value; });
          return h('div', { class: 'row-card' },
            h('div', { class: 'row-head' }, h('strong', null, `Award ${i + 1}`), rowTools(rows, i, draw, `award ${i + 1}`)),
            field('Place', place), field('Category', cat, { max: 50 }), field('Where', ev, { max: 60 }));
        }));
        add.hidden = rows.length >= 40;
      }
      draw();
      return {
        body: [h('p', { class: 'muted small' }, 'The page puts the highest places first.'), add, box],
        value: () => rows.map(a => ({ place: a.place, category: a.category, event: a.event })),
      };
    },

    links(c) {
      const ig = textInput(c.instagram, 120, { inputmode: 'url', autocapitalize: 'off', spellcheck: 'false', placeholder: '@yourname' });
      const desc = textArea(c.description, 300, 5);
      return {
        body: [
          field('Instagram', ig, { hint: 'Your @name or a link to your profile. Leave empty to hide it.' }),
          field('Google description', desc, { max: 300, hint: 'What Google shows under your page in search results. 50 to 300 characters.' }),
        ],
        value: () => ({ instagram: ig.value, description: desc.value }),
      };
    },

    reviews(c) {
      const rows = c.reviews.map(r => ({ ...r }));
      const box = h('div', { class: 'rows' });
      const add = h('button', { type: 'button', class: 'btn small secondary', onclick: () => { rows.push({ quote: '', name: '' }); draw(); } }, '+ Add a review');
      function draw() {
        box.replaceChildren(...rows.map((r, i) => {
          const quote = textArea(r.quote, 1200, 5);
          const name = textInput(r.name, 60);
          quote.addEventListener('input', () => { r.quote = quote.value; });
          name.addEventListener('input', () => { r.name = name.value; });
          return h('div', { class: 'row-card' },
            h('div', { class: 'row-head' }, h('strong', null, `Review ${i + 1}`), rowTools(rows, i, draw, `review ${i + 1}`)),
            field('What they said (exact words)', quote, { max: 1200 }), field('Name', name, { max: 60, hint: 'Like "Ashley M."' }));
        }));
        add.hidden = rows.length >= 20;
      }
      draw();
      return {
        body: [h('p', { class: 'muted small' }, 'New reviews aren\'t on the page until they\'re added to the signature strip.'), box, add],
        value: () => rows.map(r => ({ id: r.id, quote: r.quote, name: r.name })),
      };
    },

    videos(c) {
      const rows = c.videos.map(v => ({ ...v }));
      const box = h('div', { class: 'rows' });
      function draw() {
        box.replaceChildren(...(rows.length ? rows.map((v, i) => {
          const title = textInput(v.title, 60);
          const caption = textInput(v.caption, 40);
          const label = textInput(v.label, 160);
          title.addEventListener('input', () => { v.title = title.value; });
          caption.addEventListener('input', () => { v.caption = caption.value; });
          label.addEventListener('input', () => { v.label = label.value; });
          return h('div', { class: 'row-card' },
            h('div', { class: 'row-head' }, h('strong', null, `Video ${i + 1}`), rowTools(rows, i, draw, `video ${i + 1}`)),
            v.poster ? h('div', { class: 'video-poster' }, imgFor(v.poster)) : null,
            field('Title', title, { max: 60 }), field('Small caption', caption, { max: 40 }),
            field('Description for screen readers', label, { max: 160 }));
        }) : [h('p', { class: 'muted' }, 'No videos on this page.')]));
      }
      draw();
      return { body: box, value: () => rows.map(v => ({ id: v.id, title: v.title, caption: v.caption, label: v.label })) };
    },

    identity(c) {
      const short = textInput(c.short, 24);
      return {
        body: field('Short name', short, { max: 24, hint: 'Used in "Book with …" and "See … in the gallery".' }),
        value: () => ({ short: short.value }),
      };
    },
  };

  // ----- Business card -----

  // The public page, never the portal. Always the real site, so a card made anywhere works.
  const SITE = 'https://borrowedtimetattoomckinney.com';

  function cardView() {
    const c = info.content;
    const files = new Set(info.photos.map(p => p.file));
    // Their first hero photo that still exists, else their newest photo.
    let photo = (c.fan.find(f => files.has(f.photo)) || {}).photo || (info.photos[0] || {}).file || null;
    const url = `${SITE}/${info.artist.page}`;
    const name = info.artist.name;
    const slug = info.artist.page.replace(/\.html$/, '');
    const msg = message();
    const preview = h('div', { class: 'card-preview' }, h('p', { class: 'muted' }, 'Making your card…'));
    const actions = h('div', { class: 'stack' });
    let objectUrl = null;
    const cleanup = () => { if (objectUrl) URL.revokeObjectURL(objectUrl); objectUrl = null; };
    const sheet = overlay('Business card', { cancelText: 'Done', onCancel: close => { cleanup(); close(); } });

    async function make() {
      cleanup();
      actions.replaceChildren();
      msg.set('');
      try {
        const blob = await drawCard({ name, title: c.title, photo, url, instagram: c.instagram });
        const fileName = `borrowed-time-${slug}-card.png`;
        const file = new File([blob], fileName, { type: 'image/png' });
        objectUrl = URL.createObjectURL(blob);
        preview.replaceChildren(h('img', { src: objectUrl, alt: `Business card for ${name} with a QR code to ${url}` }));
        const canShare = navigator.canShare && navigator.canShare({ files: [file] });
        actions.replaceChildren(...[
          canShare ? h('button', {
            type: 'button',
            class: 'btn',
            onclick: () => navigator.share({ files: [file], title: `${name} at Borrowed Time` }).catch(() => {}),
          }, 'Share card') : null,
          h('a', { class: `btn ${canShare ? 'secondary' : ''}`, href: objectUrl, download: fileName }, 'Save picture'),
          h('button', {
            type: 'button',
            class: 'btn secondary',
            onclick: () => pickPhotos({ title: 'Photo for your card', photos: info.photos, onPick: p => { photo = p.file; make(); } }),
          }, 'Use a different photo'),
        ].filter(Boolean));
      } catch (err) {
        preview.replaceChildren();
        msg.set('Couldn\'t make the card on this phone. Try again, or try another browser.');
      }
    }

    sheet.body.append(
      h('p', { class: 'muted small sheet-help' }, `The QR code opens ${url.replace('https://', '')}: your public page, where people can see your work and book.`),
      preview, msg, actions);
    make();
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  // A 1080 x 1350 PNG (fits phone screens and Instagram): photo, name, QR code, link.
  async function drawCard({ name, title, photo, url, instagram }) {
    const fonts = ['600 80px Fraunces', '700 40px Inter', '600 40px Inter', '400 40px Inter'];
    await Promise.race([Promise.all(fonts.map(f => document.fonts.load(f))), new Promise(r => setTimeout(r, 3000))]).catch(() => {});
    const img = photo ? await loadImage(`/images/${photo}`).catch(() => null) : null;

    const W = 1080, H = 1350, M = 56;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const x = canvas.getContext('2d');
    const sans = (weight, size) => `${weight} ${size}px Inter, -apple-system, "Segoe UI", Roboto, Arial, sans-serif`;
    const serif = size => `600 ${size}px Fraunces, Georgia, serif`;
    const round = (rx, ry, rw, rh, r) => {
      x.beginPath();
      x.moveTo(rx + r, ry);
      x.arcTo(rx + rw, ry, rx + rw, ry + rh, r);
      x.arcTo(rx + rw, ry + rh, rx, ry + rh, r);
      x.arcTo(rx, ry + rh, rx, ry, r);
      x.arcTo(rx, ry, rx + rw, ry, r);
      x.closePath();
    };
    // Letter-spaced text (canvas letter-spacing isn't everywhere yet), shrunk to fit maxWidth.
    const spaced = (text, cx, y, size, weight, gap, maxWidth) => {
      let width;
      do {
        x.font = sans(weight, size);
        width = [...text].reduce((s, ch) => s + x.measureText(ch).width, 0) + gap * (text.length - 1);
        if (width > maxWidth) { size -= 1; gap = Math.max(1, gap - 0.3); }
      } while (width > maxWidth && size > 14);
      let left = cx - width / 2;
      x.textAlign = 'left';
      for (const ch of text) { x.fillText(ch, left, y); left += x.measureText(ch).width + gap; }
      x.textAlign = 'center';
    };
    const fit = (text, font, size, maxWidth) => {
      x.font = font(size);
      while (x.measureText(text).width > maxWidth && size > 20) x.font = font(--size);
    };

    // Background
    const bg = x.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0a0a0a');
    bg.addColorStop(0.45, '#1a1a1a');
    bg.addColorStop(0.75, '#1e1e1e');
    bg.addColorStop(1, '#0a0a0a');
    x.fillStyle = bg;
    x.fillRect(0, 0, W, H);

    // Photo, cropped to fill, fading into the background at the bottom
    const PH = 600;
    x.save();
    round(M, M, W - M * 2, PH, 28);
    x.clip();
    x.fillStyle = '#222';
    x.fillRect(M, M, W - M * 2, PH);
    if (img) {
      const scale = Math.max((W - M * 2) / img.naturalWidth, PH / img.naturalHeight);
      const dw = img.naturalWidth * scale, dh = img.naturalHeight * scale;
      x.drawImage(img, M + (W - M * 2 - dw) / 2, M + (PH - dh) / 2, dw, dh);
    }
    const fade = x.createLinearGradient(0, M + PH * 0.45, 0, M + PH);
    fade.addColorStop(0, 'rgba(10,10,10,0)');
    fade.addColorStop(1, 'rgba(10,10,10,0.92)');
    x.fillStyle = fade;
    x.fillRect(M, M, W - M * 2, PH);
    x.restore();

    // Shop name and artist over the bottom of the photo
    x.textAlign = 'center';
    x.fillStyle = '#5CC3DE';
    spaced('BORROWED TIME · McKINNEY, TX', W / 2, M + PH - 150, 26, 600, 5, W - M * 4);
    x.fillStyle = '#ffffff';
    fit(name, serif, 104, W - M * 4);
    x.fillText(name, W / 2, M + PH - 40);

    // What they do
    x.fillStyle = '#d8d8d8';
    spaced((title || 'Tattoo artist').toUpperCase(), W / 2, M + PH + 70, 28, 600, 4, W - M * 3);

    // QR code on a white tile
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    const n = qr.getModuleCount();
    const TILE = 380, QUIET = 24;
    const cell = Math.floor((TILE - QUIET * 2) / n);
    const qrSize = cell * n;
    const tileX = (W - TILE) / 2, tileY = M + PH + 110;
    round(tileX, tileY, TILE, TILE, 24);
    x.fillStyle = '#ffffff';
    x.fill();
    const ox = tileX + (TILE - qrSize) / 2, oy = tileY + (TILE - qrSize) / 2;
    x.fillStyle = '#0a0a0a';
    for (let r = 0; r < n; r++) for (let col = 0; col < n; col++) if (qr.isDark(r, col)) x.fillRect(ox + col * cell, oy + r * cell, cell, cell);

    // Call to action and the link written out
    let y = tileY + TILE + 62;
    x.fillStyle = '#ffffff';
    x.font = sans(600, 36);
    x.fillText('Scan to see my work and book', W / 2, y);
    y += 50;
    x.fillStyle = '#5CC3DE';
    fit(url.replace('https://', ''), s => sans(500, s), 30, W - M * 2);
    x.fillText(url.replace('https://', ''), W / 2, y);
    const handle = (instagram || '').match(/instagram\.com\/([^/?]+)/);
    if (handle) {
      y += 44;
      x.fillStyle = '#b8b8b8';
      x.font = sans(400, 28);
      x.fillText(`Instagram @${handle[1]}`, W / 2, y);
    }

    return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('no image'))), 'image/png'));
  }

  // ----- History -----

  function ago(iso) {
    const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: s > 300 * 86400 ? 'numeric' : undefined });
  }

  async function historyView() {
    if (!(await load())) return;
    const list = info.history;
    show(
      adminBack(),
      h('h1', null, 'History'),
      h('p', { class: 'muted' }, 'Every change to the page, newest first. Undo puts that part back the way it was just before the change.'),
      list.length
        ? h('div', { class: 'section-list' }, list.map(e => h('div', { class: 'history-row' },
          h('span', { class: 'grow' },
            h('strong', null, `${NAMES[e.section] || e.section}${e.undo ? ' (put back)' : ''}`),
            h('span', { class: 'muted small' }, `${e.by} · ${ago(e.at)}`)),
          e.canUndo
            ? h('button', { type: 'button', class: 'btn small secondary', onclick: () => undo(e) }, 'Undo')
            : h('span', { class: 'muted small' }, 'Shop only'))))
        : h('p', { class: 'muted', style: 'margin-top: 24px' }, 'No changes yet.'),
      h('p', { class: 'muted small', style: 'margin-top: 24px' }, 'Photo uploads and deletions aren\'t listed here. The shop keeps daily backups of everything.'),
    );
  }

  return { open, close, renderTabs, ago };
};
