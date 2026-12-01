# Developer Notes - Borrowed Time Website

## Important Commands & Workflows

### Local Development Server
Start local preview server (runs on http://localhost:8000):
```bash
cd "c:\Users\CloudHopR\Documents\Projects\borrowedtime\borrowedtime" && python -m http.server 8000
```

### File Synchronization
After editing any `.html` files, run this command to sync with extensionless versions:
```bash
cp chris.html chris && cp dexter.html dexter && cp tombraider.html tombraider && cp hectorortega.html hectorortega && cp masondorow.html masondorow && cp gallery_animals.html gallery_animals && cp gallery_characters.html gallery_characters && cp gallery_color.html gallery_color && cp gallery_floral.html gallery_floral && cp gallery_japanese.html gallery_japanese && cp gallery_memorial.html gallery_memorial && cp gallery_realism.html gallery_realism && cp gallery_religious.html gallery_religious
```

**Why:** The live site serves both `/chris` and `/chris.html` URLs. The extensionless files need to stay in sync with the `.html` files.

**Note:** `index.html` has no extensionless twin — don't create one; the server serves `index.html` directly as the directory index.

### Gallery Data (`data/gallery.json`)
Every gallery photo is listed once, in `data/gallery.json`; the artist pages and studio galleries no longer hold photo lists. `js/gallery.js` reads it and builds the grids, filter buttons and lightbox (`BTGallery.artist('dexter')` on artist pages, `BTGallery.studio('color')` on studio galleries). The file holds:
- `artists`: id (also the photo folder under `images/`), name, page, and reference-code letter(s) (`D`, `T`, `C`, `H`, `MD`).
- `tags`: the style tags. An artist page shows a filter button for each tag that artist has used.
- `photos`: one entry per photo, in each artist's page order: `file` (path under `images/`), `tags`, optional `before` (a before shot; the lightbox then shows a "Show Before" button), and `refs` (its reference code in each studio gallery it's in).
- `studio`: the 8 studio galleries, each with its saved photo `order`. **Galleries are automatic**: a photo tagged `floral` belongs in the Floral gallery. A newly tagged photo goes at the end of that gallery's `order` and gets the next free reference code for its artist (e.g. `FL-T41`); existing codes never change, since customers may quote them.

Created 2026-11-20 from the hand-written lists (phase 1 of the artist upload portal). That merge added a tag wherever a photo was already in that studio gallery, and added already-tagged photos to galleries they weren't listed in (41 photos), so nothing disappeared from any gallery. The upload portal will edit this file; until then, add photos by editing it by hand.

### Artist Portal
Artists log in with their name and a 6-digit PIN to upload and manage their own gallery photos. The portal is `server/portal.js`, a small Node service (one dependency: `sharp`, pinned to 0.34.x because the server runs Node 18; 0.35+ needs Node 20) run by systemd as `borrowedtime-portal` on 127.0.0.1:8800, as user `borrowedtime`. (Other sites' Node services on the same box already use 8787, 8788, 8790 and 8791: eat-live, photos, cnavidad-live; check `sudo ss -ltnp | grep node` before picking a port.) Apache passes `/studio/api/` to it (`server/apache-portal.conf`, included from the borrowedtime `<VirtualHost *:443>` in `/etc/httpd/conf/httpd-le-ssl.conf`).

**Its data lives outside the git checkout**, in `/var/lib/borrowedtime/`, so `git pull` never touches it:
- `gallery.json`: **the live gallery list**, served as `/data/gallery.json`. The service copied it from the repo's `data/gallery.json` on its first start; from then on the repo copy is only that starting point, and editing it changes nothing on the site.
- `uploads/<artist>/` and `thumbs/<artist>/`: uploaded photos, served as `/images/uploads/...` and `/images/thumbs/uploads/...` (so a photo's `file` is `uploads/<artist>/<name>.jpg`). Photos already in the repo stay in `images/`.
- `private/` (PIN hashes, lockouts): never served.
- `backups/gallery-YYYY-MM-DD.json`: the first change each day saves the list as it was; the last 30 are kept. To undo a bad day: stop the portal, copy a backup over `gallery.json`, start it.
- `pages.json`: **the live text and picks of every artist page** (see "Page editor" below), seeded from the repo's `data/pages.json` on first start; artists missing from it are added from the repo copy on later starts. Backups go to `backups/pages-YYYY-MM-DD.json` the same way.
- `pages/<page>.html`: each artist page rendered from `pages.json` + `gallery.json`. Apache serves these instead of the repo copies (see below).
- `page-history.json`: the last 40 page changes per artist, for the History tab and undo.
- `deleted/`: a deleted upload (photo, thumbnail, before shot) is moved here, not erased, and removed after 30 days. Never served. Deleting a photo that came from the repo only takes it out of `gallery.json`; its file stays in `images/`.

Check it: `systemctl status borrowedtime-portal`, `journalctl -u borrowedtime-portal -n 50`, `curl -s https://borrowedtimetattoomckinney.com/studio/api/health`.

**Logging in** (`/studio/`, built by `studio/studio.js`): artists tap their name and type their 6-digit PIN; the admin (Clark) uses "Admin login" and a password of 12+ characters. The admin page sets or replaces each artist's PIN (random, or chosen; easy ones like 123456 or 121212 are refused), unlocks a locked-out artist, signs them out, or removes their login. A new PIN is shown once, and signs that artist out everywhere. Logins last 30 days on an artist's device and 12 hours for the admin; "Sign out on all devices" ends every login for that account.
- **First-time setup / forgotten admin password:** until an admin password exists, the portal writes a one-time code to `/var/lib/borrowedtime/private/setup-code`; read it with `sudo cat` and enter it on `/studio/` with the new password. To reset a forgotten admin password: `sudo systemctl stop borrowedtime-portal`, remove the `"admin"` entry from `/var/lib/borrowedtime/private/accounts.json` (set it to `null`), `sudo systemctl start borrowedtime-portal`, then use the new setup code.
- `private/accounts.json` holds only scrypt hashes of PINs and the admin password; `private/sessions.json` holds only SHA-256 hashes of login tokens (the token itself is an HttpOnly, Secure, SameSite=Strict cookie limited to `/studio`). Every change request must come from the portal page itself (Origin check) as JSON.
- The admin page also has **Edit page** and **Photos** buttons per artist, to change anyone's page or photos, and shows who last changed each page.
- The admin's new-PIN panel makes a **login card**: a 1080x1350 PNG with the artist's name, PIN and login steps, drawn in the browser (nothing is stored), with Share (on phones) and Save picture buttons.
- Adding or removing an artist from the site is still a code change (their page, nav link and homepage card live in the repo); the portal only manages logins for the artists in `gallery.json`.

PIN guessing is limited by `server/lib/lockout.js`:
- 5 wrong PINs lock that artist's login for 15 minutes; each further lockout doubles (30 min, 1 h, ... up to 24 h); a lockout-free day starts the doubling over.
- 10 wrong PINs from one IP within 15 minutes, across any artists, block that IP for an hour.
- While locked, the PIN isn't checked at all. Lock state is saved to disk, so a restart doesn't clear it. The admin can unlock an artist.

At that pace, guessing a 6-digit PIN would take centuries. Tests: `cd server && npm test`.

**Photos** (`server/lib/gallery.js`, `server/lib/images.js`): artists tap "Add photos", pick from their camera roll, choose styles, and upload; the photos are live at once.
- The page shrinks each photo to 2400 px and turns it into a JPEG before sending (this also converts iPhone HEIC, which `sharp` can't read). The service then makes the 2000 px full-size copy and a 720 px square thumbnail, upright, with GPS and camera metadata removed. Uploads are processed one at a time; 30 MB is the limit.
- A new upload goes **first** on the artist's page and **last** in each studio gallery it's tagged for, with the next reference code (`RE-H04`). Codes are never reused: `studio.<style>.lastRef` remembers the last number handed out per artist. Removing a style takes the photo out of that gallery and drops its code.
- In each photo's screen: toggle styles (saved at once), move it earlier/later/first/last, add or replace a before photo (the lightbox's before/after toggle), delete it.

### Gallery Thumbnails
Gallery grids and homepage artist cards load small square thumbnails from `images/thumbs/` (mirrors `images/<artist>/`); the lightbox still opens the full-size photo. After adding or changing any artist photos, run from the repo root:
```bash
python tools/make_thumbnails.py
```
It only processes new/changed photos (needs Pillow). If a thumbnail is ever missing, the page falls back to the full-size image automatically, so nothing breaks; it's just heavier until the script is run.

### Web-Sized Copies of Big Photos
Large photos shown outside the galleries (the homepage lobby banner, the artist pages' bio photos, Dexter's before/after slider) are served from `images/web/`: resized copies (2000px banner, 1200px portrait, ~200–400 KB) of the camera originals, which stay where they are (`images/store/`, `images/dexter/`). The thumbnail script skips `web/` and `store/`. When adding or replacing a big non-gallery photo, save a resized copy into `images/web/` and link that, never the multi-MB original.

### Deploying
The Lightsail server (Amazon Linux 2023, Apache) serves the git checkout at `/var/www/html/borrowedtime` directly and pulls it on its own: `/etc/cron.d/borrowedtime-pull` is one line,
```
*/2 * * * * root /usr/bin/flock -n /run/borrowedtime-pull.lock /bin/bash /var/www/html/borrowedtime/server/auto-pull.sh >> /var/log/borrowedtime-pull.log 2>&1
```
So pushing to `main` is the whole deploy; it's live within ~2 minutes. `server/auto-pull.sh` pulls as ec2-user (who owns the checkout) and restarts the artist portal (`borrowedtime-portal`) only when `server/` changed, running `npm ci` first if `server/package-lock.json` changed, so page-only pushes never interrupt an upload. It remembers what it last did in two stamp files (`server/node_modules/.lock-stamp` and `/run/borrowedtime-portal.rev`), so a step that fails (npm can't reach the registry, say) is retried on the next run. `npm` must be installed on the server (`npm -v`; on Amazon Linux it's the `nodejs-npm` package). Errors land in `/var/log/borrowedtime-pull.log`. To deploy by hand anyway: `sudo -u ec2-user git -C /var/www/html/borrowedtime pull`.

Not automatic: changes to `server/apache-portal.conf` need `sudo apachectl configtest && sudo systemctl reload httpd`, and changes to `server/borrowedtime-portal.service` need it copied to `/etc/systemd/system/` plus `sudo systemctl daemon-reload && sudo systemctl restart borrowedtime-portal`.

History: until 2026-11-20 the cron line ran a bare `git pull` as ec2-user with its lock in `/tmp`. The lock file must now be in `/run`: Linux won't let root open a file another user created in `/tmp`, and the leftover one stopped deploys for a few minutes until it was moved.

Apache config: the site's vhosts are in `/etc/httpd/conf/httpd.conf` (port 80, redirects to https) and `/etc/httpd/conf/httpd-le-ssl.conf` (443). Folder listings are off for every site via `/etc/httpd/conf.d/zz-no-indexes.conf` (`Options -Indexes` on `/var/www/html`, added 2026-10-15), so a folder URL like `/images/dexter/` returns 403; `.git/` and other dot-folders are blocked by `conf.d/deny-hidden.conf`.

`server/apache-portal.conf` also returns 404 for `/server/`, `/ops/`, `/tools/` and any `.md`, `.py` or `.sh` file, gzips text files, and sets caching: HTML and `gallery.json` are `no-cache` (always revalidated, so updates show at once), CSS and JS are cached for a year (so **always bump `?v=` when you change one**), and photos for a week.

Search: `index.html` carries the shop's TattooParlor JSON-LD (address, phone, hours; keep it in step with the Location & Hours section). Every page has a canonical link on the bare domain `https://borrowedtimetattoomckinney.com/`. `sitemap.xml` lists the homepage, the artist pages and the gallery pages; add a new page there, and `robots.txt` points to it.

### Traffic Guard (bandwidth cap)
`/etc/cron.d/traffic-guard` runs `/usr/local/bin/traffic-guard.sh` as root every 5 minutes. It adds up the server's network traffic (in + out) for the month in `/var/lib/traffic-guard/YYYY-MM` (bytes) and **stops Apache once the month passes 800 GB**, to stay under the Lightsail transfer allowance. Stopping Apache takes down every site on the box (borrowedtime, clarknavidad, ...), and nothing starts it again on its own, not even when the new month begins.
- Usage so far this month: `sudo awk '{printf "%.1f GB\n", $1/1024^3}' /var/lib/traffic-guard/$(date +%Y-%m)`
- Did it fire? `sudo journalctl -t traffic-guard` (it logs "stopped httpd")
- Bring the sites back: `sudo systemctl start httpd` (if it's still the same month, it'll stop again within 5 minutes unless `LIMIT_GB` in the script is raised)

The script must set `PATH=/usr/sbin:/usr/bin:/sbin:/bin` on line 2: cron's default PATH lacks `/usr/sbin`, where `ip` lives, and without it the script crashed every run and counted nothing (broken from setup on 2026-09-30 until fixed 2026-10-15; the pre-fix copy is `traffic-guard.sh.bak`). Check a run is clean with `sudo journalctl -u crond --since "10 min ago" | grep -i traffic` (no `CMDOUT` error lines). For scale: the whole box used ~12.5 GB from Sep 30 to Oct 15.

This is why big images matter: serve thumbnails and `images/web/` copies, never multi-MB originals on page load.

### Web Guard (per-IP rate limit)
`ops/web-guard.py`, installed as `/usr/local/bin/web-guard` and run every minute as root by `/etc/cron.d/web-guard`. It reads new lines of `/var/log/httpd/access_log` (shared by **every** site on the box, so it protects them all) and blocks an IP from ports 80/443 (never SSH) when it makes **more than 600 requests in 5 minutes** or downloads **more than 300 MB in an hour**. For scale, a person scrolling a whole gallery makes ~130 requests and ~10 MB. The first block lasts an hour; another within a day lasts 24 hours. Blocks live in the nftables table `inet webguard` (sets `block4`/`block6`, with timeouts) and lift by themselves; after a reboot the next run recreates the table and puts back blocks that hadn't run out. Never blocked: localhost, private ranges, Cloudflare's ranges (if a site goes behind Cloudflare, all its visitors arrive from those), and anything in `/etc/web-guard/allow` (one IP or range per line, `#` comments). State is `/var/lib/web-guard/state.json`.
- Busiest IPs and what's blocked now: `sudo web-guard report`
- Who got blocked and why: `sudo journalctl -t web-guard` (or `/var/log/web-guard.log`)
- Lift a block: `sudo web-guard unblock 1.2.3.4`
- Turn it off: `sudo rm /etc/cron.d/web-guard && sudo nft delete table inet webguard`

Install (needs `nftables`, which Amazon Linux 2023 doesn't ship by default):
```
sudo dnf install -y nftables
sudo install -m 755 /var/www/html/borrowedtime/ops/web-guard.py /usr/local/bin/web-guard
echo '* * * * * root /usr/bin/flock -n /run/web-guard.lock /usr/local/bin/web-guard >> /var/log/web-guard.log 2>&1' | sudo tee /etc/cron.d/web-guard
```
It runs from the copy in `/usr/local/bin`, not the checkout, so a push never changes a root cron job by itself: after changing `ops/web-guard.py`, run the `install` line again. Limits are the constants at the top of the script.

**Page editor** (`studio/editor.js`, `server/lib/pages.js`): after logging in, an artist lands on "Your page", with three tabs at the bottom: My page, Photos, History.
- My page shows a live preview of their page (an iframe of `/<page>.html`). Every part that can change is outlined; tapping it, or its row in the list below, opens a full-screen editor. Save puts it live at once and shows a toast with Undo.
- Artists can change: the top (line above the name, name, intro), the three numbers (typed, or automatic counts), the three hero photos and their labels, the signature strip (pick and order photos, before/afters, videos and reviews), before/after cards (any photo with a "before" picture), about photo (one of theirs, or a new upload) and bio, specialties, awards, Instagram and the Google description.
- Shop only (admin): review wording (artists can only pick which reviews show in the strip and where), video titles/captions (new videos are still a code change: add the files and an entry in `pages.json`), and the short name used in "Book with …".
- Every save is checked on the server (`applyChange` in `server/lib/pages.js`: lengths, own photos only, no HTML; everything is escaped when rendered) and remembered in `page-history.json`; History lists the last 20 with Undo. An undo is itself a change and can be undone. Daily backups of `pages.json` are the fallback.
- **How the pages are served:** the portal renders each artist page to `/var/lib/borrowedtime/pages/<page>.html` at startup and after every page change, upload, delete, retag or reorder. `server/apache-portal.conf` has a rewrite: if `/var/lib/borrowedtime/pages/<name>.html` exists, it is served for `/<name>.html`; otherwise the repo file is. So the live HTML is real static HTML (good for Google) that always matches the editor. **After pulling a change to that conf, run `sudo apachectl configtest && sudo systemctl reload httpd`.**
- The repo's artist HTML files are rendered from the repo's `data/pages.json` + `data/gallery.json` with `node server/render-pages.js`. Change the layout in `render()` in `server/lib/pages.js`, never by hand-editing the HTML (the portal would overwrite it on the server anyway), then re-run that script and restart the portal (auto-pull does this when `server/` changes).
- The `artist.css` / `artist.js` version numbers in the rendered pages are the `CSS` and `JS` constants in `server/lib/pages.js`: bump them there when either file changes.
- Tests: `server/test/pages.test.js`.

### CSS Cache Busting
The stylesheet is linked as `css/singlePageTemplate.css?v=N` (check any page for the current N). Whenever `singlePageTemplate.css` changes, bump the `?v=` number in every HTML file's `<link>` tag (all files listed above, plus `index.html`). Without this, returning visitors' browsers can keep serving a stale cached copy of the CSS after a deploy, since the file has no other cache-busting mechanism.

## Website Structure

### Artist Pages
The five artist pages (`dexter.html`, `chris.html`, `tombraider.html`, `hectorortega.html`, `masondorow.html`) share one layout: `css/artist.css` and `js/artist.js` (they no longer load `singlePageTemplate.css`). Each page is static HTML for the hero, bio, awards/specialties and booking, and ends with a call like:
```js
BTArtist({ artist: 'dexter', featured: ['dexter/hana.jpg', ...] })
```
`artist.js` reads `data/gallery.json` and builds the "Start with the best" strip (the `featured` photos first, topped up with the newest), the style cards, and the portfolio wall with filter chips and "Show more". Uploads, deletes and retags in the portal show up with no page edits. The `featured` list, the strip's static cards and all the page text come from `pages.json` (see "Page editor" above): artists change them in the portal, and the HTML is rendered by `server/lib/pages.js`. Static cards inside `#strip` (reviews, the before/after slider, the video) stay put; `data-slot="N"` moves one to position N. Reviews are `<figure class="card review wide">` cards (add `long` for quotes over ~360 characters so they use smaller type). They are real Google reviews copied word for word; mark any cut with "…" and never reword them. The homepage review grid (`index.html`, `.review-grid.three`) holds six. Numbers marked `data-count="all"` or `data-count="tag:<id>"` are filled in from the live data. With fewer than 16 photos, the strip and style cards hide themselves (Hector right now). When `artist.css` or `artist.js` changes, bump the `CSS`/`JS` constant in `server/lib/pages.js` and re-run `node server/render-pages.js`.

- **Dexter** - Award-winning artist
- **Tomb Raider** - Floral specialist
- **Chris** - Detail perfectionist
- **Hector Ortega** - Black & grey realism specialist
- **Mason Dorow** - Black & gray, custom script & cover-ups specialist

### Studio Portfolio Galleries
All galleries include work from all artists with reference codes:
- `gallery_animals.html` - Animal designs
- `gallery_characters.html` - Character designs
- `gallery_color.html` - Color work
- `gallery_floral.html` - Floral designs
- `gallery_japanese.html` - Japanese style
- `gallery_memorial.html` - Memorial pieces
- `gallery_realism.html` - Realism work
- `gallery_religious.html` - Religious themes

### Key Features
- Lightbox image viewer with keyboard navigation (← → Esc)
- Scroll-to-top button (appears after 300px scroll)
- Mobile-responsive design
- Category filtering on artist pages (buttons built from the artist's tags)
- Artist attribution and reference code in studio gallery lightboxes
- Before/after toggle in the lightbox for photos with a `before` shot

## Design Decisions

### Button Centering (Lightbox & Scroll-to-Top)
- Used CSS `::before` pseudo-elements with `margin-top: -3px` for arrow positioning
- Flexbox centering with `display: flex`, `align-items: center`, `justify-content: center`
- Consistent `font-family: Arial, sans-serif` for cross-browser symbol rendering

### URL Structure
- Maintaining both `.html` and extensionless URLs for compatibility
- Not using `.htaccess` rewriting (yet) - using file duplication instead
- Future: Consider implementing Apache URL rewriting

## Notes
- Always test changes locally before deploying
- Remember to sync extensionless files after updates
- Profile images should be named `[artist]_profile.png` or `.jpg`
- Reference codes follow pattern: `[CATEGORY]-[ARTIST]-[NUMBER]` (e.g., `AN-C01` = Animals-Chris-01)
