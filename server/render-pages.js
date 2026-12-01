// Writes the artist pages in the site folder from data/pages.json and data/gallery.json.
// On the server the portal renders the live pages itself (from its own copies of both files);
// this keeps the repo's copies, which Apache falls back to, in step. Run from anywhere:
//     node server/render-pages.js
'use strict';
const fs = require('fs');
const path = require('path');
const { render } = require('./lib/pages');

const site = path.join(__dirname, '..');
const doc = JSON.parse(fs.readFileSync(path.join(site, 'data', 'pages.json'), 'utf8'));
const gallery = JSON.parse(fs.readFileSync(path.join(site, 'data', 'gallery.json'), 'utf8'));
for (const a of gallery.artists) {
  if (!doc.artists[a.id]) continue;
  fs.writeFileSync(path.join(site, a.page), render(doc, gallery, a.id));
  console.log(`wrote ${a.page}`);
}
