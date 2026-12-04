# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Barro Industries' internal **Operations System** — a vanilla-JS Progressive Web App (no framework, no bundler, no build step). Files are served as-is. The frontend talks directly to Firebase (Auth, Firestore, Storage, Cloud Messaging); a Cloud Function relays push notifications; GitHub Actions handle nightly Drive sync and monthly backups.

The app is an internal tool for a Philippine steel/appliance manufacturer: employees, managers, and the president sign in to role- and department-scoped tabs covering tasks, finance/payroll, attendance, cash advances, sales quotes, government biddings, and more.

**Start every session at [STATUS.md](STATUS.md)** — the one always-current page: live version, active program, open owner rulings, pending deploys/one-time actions, and the single ranked backlog. Update it before ending any session that changes state. (ROADMAP.md is frozen history.)

## Critical workflow rules

- **NEVER run `git stash`, `git reset --hard`, `git checkout -- <file>`, or `git clean` in this repo.** Multiple agents/sessions edit this working tree LIVE and concurrently. `git stash` internally does a hard reset, so stashing to "isolate" your own change silently WIPES every other in-flight agent's uncommitted work (this happened 2026-08-03: a ~300-line uncommitted test addition and six other files were destroyed mid-run). To verify your change in isolation, COPY the files to a scratch dir and diff there — never mutate the shared tree. If you need a clean baseline, read it with `git show HEAD:<path>`.

- **Versions are hook-owned — never hand-edit them, never commit `--no-verify`.** The pre-commit hook increments `window.APP_VERSION` in [js/config.js](js/config.js), rewrites the `vX.Y.Z` strings in [index.html](index.html), derives `CACHE_VER` in [sw.js](sw.js) from it (`bi-ops-vX.Y.Z`), regenerates `precache-manifest.json`, and re-stages those files. Skipping the hook ships stale-cached code under a mismatched version banner (ci-invariants check 3 fails loud). A tracked, hardened copy of the hook lives at [.githooks/pre-commit](.githooks/pre-commit) — run `git config core.hooksPath .githooks` once per clone.
- **Script load order is load-bearing.** The app's scripts are `defer` scripts in a fixed order: Firebase SDK + Chart.js + Lucide → `firebase-config.js` → `config.js` → `drive.js` → `notifications.js` → `departments.js` → `app.js` → `modules.js`. Everything communicates through `window.*` globals; there are no ES module imports. A function must be defined (attached to `window`) before a later script calls it.
- **The app's scripts and stylesheets live in `<template id="app-kit">` in index.html's `<head>`, NOT in `<body>`** (2026-10-21 perf work). index.html is both the public website and the app shell, and a website visitor must not download the app (PageSpeed mobile 61 → the 3.6 MB / 49-file page). A head script writes the kit (`document.write`, so the boot is the same parser-inserted, ordered `defer` scripts as ever) for every `data-view` except `site`; the website view fetches only `js/site.js`, fonts and images. **If you add a file: add its `<script defer>` / `<link>` line inside `app-kit` (in load order) and to the `PRECACHE` list in sw.js — never to `<body>`.** ci-invariants CHECK 11 (`scripts/check-site-view.js`) and `tests/site-perf-loading.test.mjs` fail loudly if the website view would load an app asset or the kit order changes. The splash/login/topbar logo `<img>` are `loading="lazy"` (the kit preloads the file for the app views). Signing in from the website is a reload into `/#login` (js/site.js "Team portal").
- **`css/site.css` is also INLINED into index.html's `<head>`** (generated block between `SITE-CSS` markers, so the website paints without a stylesheet round trip). After editing `css/site.css` run `node scripts/inline-site-css.js` (CHECK 11 and a test fail while the two differ). **Homepage-only rules go in `css/home.css`** (inlined after site.css by the same script, nowhere else) — site.css is also inlined into every content page and guide, and the guides sit at their 80 KB budget. Likewise a page-specific stylesheet such as `css/project-video.css` (ISPSC videos) is listed only in that page's PAGE-CSS marker. The website's fonts are requested by an inline script after the page loads (see the comment in the head); do not turn them back into a render-blocking `<link>`.
- **Every other public page inlines its stylesheets too** (2026-10-28; `<style id="page-css">` between `PAGE-CSS` markers — the product pages, `/services/` and its service pages, `/work/` and its project pages, `/areas-we-serve/`, `/faq/`, the guides and, since 2026-10-29, `/catalogue/` (site.css + catalogue.css + quote-request.css) and the root `404.html`). After editing `css/site.css`, `css/pages.css` or `css/guides.css` run `node scripts/inline-page-css.js` (plus `inline-site-css.js` after `site.css`): it rewrites every page that names the file and the sha256 in each page's CSP, and CHECK 9 + `tests/page-first-paint.test.mjs` fail while a copy is stale. Their fonts come from `js/late-fonts.js` (a `<noscript>` link is the fallback). A new page under `services/ work/ areas-we-serve/ faq/ guides/ products/ catalogue/` must opt in (see "HOW A PAGE OPTS IN" in the script) — never a `<link rel="stylesheet">` in one of them.

- **The Kitchen Guide (`/guides/`) is generated, not hand-written** (2026-11-23, [specs/KITCHEN-GUIDE-JOURNAL-SPEC.md](specs/KITCHEN-GUIDE-JOURNAL-SPEC.md)). The front page (`guides/index.html`, between its `KG-HUB` markers) and the shared parts of every article (section kicker, hero photograph credit, byline note, Quick answer, related photo cards, copyright sentence) are written by `scripts/build-guides-hub.js` and `scripts/apply-guide-template.js` from `scripts/guides-hub.json` (the one curated registry: lead, features, topics, deks, `modified` dates; its `articles[]` order is the hub's ItemList order and the `GUIDES` list in tests/content-assets.test.mjs), `scripts/guide-photos-*.json` (the stock-photo manifests; `python3 scripts/make-guide-photo-320.py` makes the 320 px size) and `scripts/guide-answers.json` (the Quick answers). After adding or editing a guide run `node scripts/apply-guide-template.js && node scripts/build-guides-hub.js && node scripts/inline-page-css.js && node scripts/sitemap-lastmod.js`; CHECK 9 runs both generators with `--check`, so a hand-edited generated part fails CI. A new guide also needs a registry entry, a photo-manifest entry, a Quick answer, a place in CHECK 9's `SEO_PAGES` and in `sitemap.xml`. Stock photographs are allowed on guides only, always credited under the picture with "Stock photo for illustration — not a Barro Kitchens project."; the word "cost" is allowed only on the cost-factors guide.

## Commands

There is no bundler or build step — files ship as-is. There **is** a test suite and three commit gates; run them before **every** commit:

```bash
node --test tests/*.test.mjs && bash scripts/ci-invariants.sh && node scripts/check-ui-wiring.js
```

The tests are money/payroll suites (12 files, 315+ pinned assertions). [js/money-core.js](js/money-core.js) is **frozen/additive-only**; every money change needs a test, mutation-tested (break the fix in a scratch copy, confirm the tests fail). A money fix without a test is not done.

- **Run locally:** `npx serve -p 3838 .` (serves the app) or `npx serve -p 3737 .` (quote-builder). See [.claude/launch.json](.claude/launch.json). A real server is required — `file://` breaks the service worker, Firebase auth domains, and module fetches.
- **Ship a release:** `bash scripts/release.sh` (drift report + pending one-time actions), `release.sh rules|storage|functions` (deploy a Firebase surface + record it), `release.sh push` (guarded push — refuses when rules drifted), `release.sh verify` (live-vs-local version). **Rules land BEFORE the code that needs them.**
- **Deploy the app:** `git push origin master` (or `release.sh push`). Auto-deploys to **GitHub Pages** at `barroindustries.github.io` → custom domain `barroindustries.com` (old `barroindustries-operatingsystem.ravenmails.com` redirects via the `ops-legacy-redirect` repo) (remote: `https://github.com/barroindustries/barroindustries.github.io.git`). Branch `master`. **Not Netlify.**
- **Public-site SEO helpers (2026-10-29):** after changing public pages run `node scripts/sitemap-lastmod.js` (sets each sitemap `<lastmod>` from the page's last change). Each published deploy pings IndexNow (Bing etc.) for the changed pages from the Pages deploy check (`scripts/indexnow.js`; the root key file `56a23bfe1bfdd002453891cc782415f3.txt` must never be deleted). `/404.html` is the site's not-found page (noindex).
- **Deploy Firestore rules/indexes:** `firebase deploy --only firestore` (project `barro-industries`, see [.firebaserc](.firebaserc)) — or `release.sh rules`. CLI lives at `~/.npm-global/bin/firebase` if not on PATH.
- **Deploy Cloud Functions:** `cd functions && npm run deploy` (= `firebase deploy --only functions`, Node 22) — or `release.sh functions`.
- **Sync/backup scripts** (normally run by GitHub Actions, not locally): `cd scripts && npm run sync` / `npm run backup`. They need service-account env vars (`FIREBASE_SERVICE_ACCOUNT`, `GOOGLE_SERVICE_ACCOUNT`, `DRIVE_FOLDER_ID`, etc.).

## Architecture

### Frontend — global-function modules

All UI lives in plain `<script>` files under `js/`, each attaching render functions to `window`. There is no router library: [js/app.js](js/app.js) holds `navigateTo(page)` with a big `switch` that calls the matching `render*` function, which writes HTML into `#page-content`.

- **[js/app.js](js/app.js)** (~5600 lines) — core: auth state machine (`auth.onAuthStateChanged`), login/role-gating, nav building, the `navigateTo` router, dashboard, approvals, presence heartbeat, auto-logout, president-triggered force-logout, the quote-builder iframe host.
- **[js/departments.js](js/departments.js)** (~6500 lines) — per-department screens: `renderTasks`, `renderFinance` (payroll/payslips), `renderSales`, `renderIT`, `renderDesign`, `renderBrilliantSteel`, `renderGovBiddings`, `renderApprovals`, plus shared doc/file collection renderers.
- **[js/modules.js](js/modules.js)** — extended features: Posts feed, Team directory, Attendance (with PH holidays), Cash Advance, Company Overview.
- **[js/config.js](js/config.js)** — `APP_VERSION`, `DEPARTMENTS`, `ROLES`, the per-role `*_BOTTOM_NAV` arrays, feature-flag configs (Drive/Sheets/EmailJS/FCM), and `window.dbCachedGet(key, fetcher, ttlMs)` — a small in-memory Firestore read cache used throughout to avoid refetching collections on every navigation (invalidate with `dbCacheInvalidate`).
- **[js/firebase-config.js](js/firebase-config.js)** — initializes Firebase, exposes globals `auth`, `db`, `storage`. Sets LOCAL auth persistence (10-day sessions so background push survives) and enables Firestore IndexedDB offline persistence (feature-detected).
- **[js/notifications.js](js/notifications.js)** — `window.Notifs` IIFE: in-app notification inbox, toasts (`Notifs.showToast`), FCM push registration, deadline/attendance reminders. Writing a doc to `notifications/{uid}/items/{id}` is the cross-user "send" mechanism.
- **[js/drive.js](js/drive.js)** — `window.Drive`: uploads go to Firebase Storage immediately (no employee Google OAuth); a nightly GitHub Action mirrors them to Google Drive and rewrites Firestore links.

### Roles & departments

Roles (`president`, `manager`, `secretary`, `employee`, `agent`, `finance`) and departments (Admin, Finance, HR, Sales, CRM, Marketing, Government Biddings, IT, Design, Production, Inventory, Purchasing, Ventures, Brilliant Steel) are defined in [js/config.js](js/config.js). Nav, bottom-nav, and page access are derived from `currentRole` + `currentDepts` (a user can belong to multiple departments). The president (`neilbarro870@gmail.com`) has full access; `canEditDept(dept)` in departments.js gates writes (admin roles, or membership in that dept). The login screen enforces a portal/role match (admin/employee) — see `ROLE_TYPE_MAP` in app.js. **Brilliant Steel is an internal department** whose staff are Barro employees (paid, on HR rosters, with the isolated `bsOnly` nav variant when it is their only department); the external `partner` role, the Partners department and the partner portal were retired (specs/PARTNER-REMOVAL-SPEC.md).

### Backend — Firebase

- **Firestore** is the database; the frontend reads/writes directly. Security is enforced by [firestore.rules](firestore.rules) (role lookups via `get(users/{uid}).role`, owner checks, admin/finance/president tiers). Composite indexes live in [firestore.indexes.json](firestore.indexes.json). **When you add a query that needs a composite index or change access patterns, update these files and `firebase deploy --only firestore`.**
- **Cloud Functions** ([functions/index.js](functions/index.js)) — single trigger `sendPushOnNotification`: on a new `notifications/{uid}/items/{itemId}` doc, look up the user's `fcmToken` and send an FCM web-push. Prunes invalid tokens.
- **Service worker** handles offline shell caching ([sw.js](sw.js)); [firebase-messaging-sw.js](firebase-messaging-sw.js) handles background push display.

### Standalone tools

- **[quote-builder-v2.html](quote-builder-v2.html)** — a large self-contained HTML quote calculator for Brilliant Steel / Barro Kitchen products, embedded via `<iframe>` from the Sales and Brilliant Steel tabs (the Brilliant Steel page opens it on the Brilliant Steel pill via `?co=BS`). Product data comes from [products-database.json](products-database.json). (`quote-builder.html` is the older v1, read-only.)
- **archive/Barro_Operations_Tracker.html** — superseded June-2026 standalone dashboard (moved to `archive/`, v13 Phase 5); live equivalents are the in-app Gov Biddings screen and the `clients` collection.

### Automation (GitHub Actions, `.github/workflows/`)

- `sync-to-drive.yml` — daily Firebase Storage → Google Drive mirror.
- `monthly-backup.yml` — monthly Firestore export to Drive.
- `keepalive.yml` — monthly commit so GitHub doesn't auto-disable the scheduled workflows.

## Conventions

- **Always escape user content** before inserting into `innerHTML` — use `escHtml()` (modules.js). HTML is built with template strings throughout.
- Currency/dates are Philippine-locale (`en-PH`, PHP). Helpers `fmt()`/`fmtN()` format peso amounts; `today()` returns ISO date.
- Icons are [Lucide](https://lucide.dev) via `<i data-lucide="name">` (call `lucide.createIcons()` after injecting). Charts use Chart.js.
- New department screens follow the existing pattern: a `window.renderX` function that renders into `deptContainer()` (`#page-content`), gated by `canEditDept`, wired into the `navigateTo` switch in app.js and the nav builders.
- **Quote-builder changes must update its built-in tutorial** — bump `TUTORIAL_VERSION`, add a `WHATS_NEW` entry, and sync the Help/tour copy in [quote-builder-v2.html](quote-builder-v2.html). Contract: [.claude/skills/quote-builder-tutorial/SKILL.md](.claude/skills/quote-builder-tutorial/SKILL.md).
