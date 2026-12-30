/* ═══════════════════════════════════════════════════
   BARRO INDUSTRIES — Quote requests (Sales › Quote requests)
   js/screens/quote-requests.js

   NEW 2026-10-21 (PUBLIC-QUOTE-REQUEST-SPEC.md §7.4/§8). The staff-facing list/detail for the
   public "Get a quote" requests sent from barroindustries.com/catalogue/ — a 3-step intake, an
   "Add to quote" basket of catalogue items (custom sizes, options, notes) and a SERVER-computed
   estimate range the visitor saw. Sibling and clone of js/screens/client-info-requests.js (Sales ›
   Briefs): same shell, same role gating, same idioms, no photos.

   EVERY value on a request is ATTACKER-CONTROLLED (an open public page): every interpolation into
   innerHTML in this file goes through escHtml(), every href is built with encodeURIComponent, and
   there is no value that is ever used as markup, as a URL, or as a script. Item names / ids /
   categories on a request were re-derived from the product master by the server, but they are
   escaped here all the same.

   Load-order / idiom: plain window.*-attached classic script, lazy-loaded via js/config.js
   PAGE_SCRIPTS['dept:Sales'] / ['bk-quotations'] (after js/qr-def.js, so window.QR_DEF is defined
   by the time this file's code runs — every read of it is still defensive). window.renderQuoteRequests
   (container, currentUser, currentRole) is called from js/screens/sales.js loadSalesContent(), case
   'Quote requests' — `container` is that file's #sales-content div, passed in (not #page-content),
   because this is a chip-tab subview of the Sales page. Every other function here re-derives its
   container from the module-local `_qrContainer`.

   Data model (frozen interface, spec §8 — read and write these field names exactly):
     quote_requests/{refNo}                 one doc per request (created ONLY by the qrSubmit callable)
     quote_requests/{refNo}/notes/{noteId}  internal notes, create-only
   This screen never touches qr_sessions / qr_ratelimit / qr_abuse (no rules match at all —
   Cloud Functions only) and never calls the public callables — only the staff-authenticated
   qrAdminDelete, via the same firebase.app().functions('asia-east1') pattern the CIR screen uses.

   THE PRICE BOUNDARY: `internal` on each request holds the exact total and the per-line LIST
   prices the server computed at submit time. They are staff-only by convention (the whole doc is
   staff-readable): they are rendered ONLY when qrCanWrite(), the secretary sees the client view
   (no prices), and the figure the VISITOR saw is the rounded range in `estimate`. Nothing here is
   ever copied into a notification, a print "client copy", or a URL.

   CONFIGURED LINES (owner ruling 2026-10-21): six catalogue products are configurable (preparation table, sink, stove, cabinet, wall
   shelving, rack). A line the visitor configured carries `familyId` (the family), `config` (the chosen options), `size`, and `specs` — the
   same {label, value} rows a product line uses, in plain words, built by the server from the family definition — so it prints here with no
   new shape to learn: the family name, each chosen option, the size. `id` is the family's PRIMARY catalogue SKU (the price starts from it).
   For staff, a priced configured line also shows how the figure was built (primary SKU's list price at that size + the option amounts),
   and an unpriced one says WHY ("the option sheet is not approved" / "no amount entered yet for: Faucet: Pre-rinse spray").

   OPEN IN QUOTE BUILDER (QUOTE-BUILDER-CONFIGURATOR-SPEC §6.1, 2026-10-28): the builder has a configurator now, so a configured line lands as a
   real configured line (family, options, size) at the figure the client's estimate was built from, and EVERY line (configured or fixed) is
   protected from the builder's cost-plus auto-pricer — an unpriced one lands at zero for staff to price. The mapping is
   QBConfigured.fromRequestItem (js/qb-configured.js, pure; this file passes the request's reference so each line knows which request line it
   came from). The hand-off state also carries the company (BK), lead source (WB), the location code and purpose derived from the delivery
   address / use, and `sourceRef` (the request, the estimate the client saw, the target date) — see _qrBuilderState. Filing a quote started
   here links it back: the request lists its quotes (the Quotes card below) and moves to Quoted (js/app.js linkQuoteToRequest).

   Role gating (spec §7.4, same as CIR §5.2):
     qrCanWrite()  — president/manager/owner, OR a non-secretary member of the Sales department.
                     Deliberately NOT canEditDept('Sales') (that resolves through isAdmin(), which
                     admits the Corporate Secretary, who stays view-only here).
     qrCanDelete() — president/manager/owner only.
   Every write control (status, Convert, Open in Quote Builder, Add note) is hidden when
   qrCanWrite() is false; Delete when qrCanDelete() is false. The "Technical details" block reuses
   qrCanDelete() as its gate.
   ═══════════════════════════════════════════════════ */

'use strict';

// ── Role gating — logic byte-identical to cirCanWrite / cirCanDelete ─────
function qrCanWrite() {
  const role = window.currentRole || '';
  if (role === 'president' || role === 'manager' || role === 'owner') return true;
  if (role === 'secretary') return false;                     // standing boundary: view-only
  return (window.currentDepts || []).includes('Sales');       // Sales-dept staff of any other role
}
function qrCanDelete() { return ['president', 'manager', 'owner'].includes(window.currentRole || ''); }

// ── Small local constants ─────────────────────────────────────────────────
const QR_REQ_PUBLIC_URL = 'https://barroindustries.com/catalogue/?quote=1';
const QR_REQ_MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const QR_REQ_STATUS_META = {
  new:        { cls: 'badge-blue',   label: 'New' },
  in_review:  { cls: 'badge-orange', label: 'In review' },
  quoted:     { cls: 'badge-purple', label: 'Quoted' },
  converted:  { cls: 'badge-green',  label: 'Converted' },
  archived:   { cls: 'badge-gray',   label: 'Archived' }
};

// The only value this file ever puts inside an inline handler or an attribute: the server-minted reference (QR-yymmdd-XXXXXX,
// letters and digits only). Anything else renders as '' — never trust a document id just because the server wrote it.
function _qrRefAttr(id) { return /^QR-\d{6}-[A-Z2-9]{6}$/.test(String(id == null ? '' : id)) ? String(id) : ''; }

// ── Module-local state (repainted on every visit) ─────────────────────────
let _qrContainer = null;       // the DOM node passed to renderQuoteRequests — every later repaint targets this
let _qrView = 'list';          // 'list' | 'detail'
let _qrRows = [];              // cached list rows (quote_requests docs)
let _qrCurrent = null;         // full doc of the open detail view
let _qrNotes = [];             // notes of the open detail view
let _qrStatusFilter = 'all';   // 'all' | 'new' | 'in_review' | 'quoted' | 'converted' | 'archived'
let _qrSearch = '';            // lowercased search string

// ══════════════════════ ENTRY POINT ══════════════════════
window.renderQuoteRequests = async function (container, currentUser, currentRole) {
  const c = container || deptContainer();
  if (!c) return;
  _qrContainer = c;
  _qrView = 'list';
  _qrCurrent = null;
  _qrNotes = [];
  c.innerHTML = _qrListShellHtml();
  if (window.lucide) lucide.createIcons({ nodes: [c] });
  _qrBindListControls(c);
  _qrPaintShopDoor();
  await _qrLoadList();
};

// ══════════════════════ SHARED FETCHERS / CACHE ══════════════════════
function qrFetchList() {
  return window.dbCachedGet('qr-list', () =>
    db.collection('quote_requests').orderBy('createdAt', 'desc').limit(200).get()
      .then(snap => snap.docs.map(d => Object.assign({ id: d.id }, d.data()))),
    30000);
}
function qrInvalidate() { window.dbCacheInvalidate('qr-list'); }
function qrFetchOne(refNo) {
  return db.collection('quote_requests').doc(refNo).get().then(doc => {
    if (!doc.exists) throw new Error('Quote request not found — it may have been deleted.');
    return Object.assign({ id: doc.id }, doc.data());
  });
}
function qrFetchNotes(refNo) {
  return db.collection('quote_requests').doc(refNo).collection('notes').orderBy('at', 'asc').get()
    .then(snap => snap.docs.map(d => Object.assign({ id: d.id }, d.data())));
}

// ══════════════════════ SMALL FORMAT HELPERS ══════════════════════
// Option value -> label from the shared definition (js/qr-def.js); a value the definition no longer knows is shown raw (escaped by the caller).
function _qrLabel(field, value) {
  const def = window.QR_DEF && window.QR_DEF.INTAKE && window.QR_DEF.INTAKE[field];
  const hit = def && (def.options || []).filter(o => o.v === value)[0];
  return hit ? hit.l : (value == null ? '' : String(value));
}
function _qrPeso(n) {
  const x = Number(n);
  return isFinite(x) ? '₱' + x.toLocaleString('en-PH') : '';
}
function _qrStatusPill(status) {
  const m = QR_REQ_STATUS_META[status] || { cls: 'badge-gray', label: status || 'unknown' };
  return `<span class="badge ${m.cls}">${escHtml(m.label)}</span>`;
}
// Day-difference age string, from window.bizDate() Manila-date strings (never toISOString, never a local Date diff).
function _qrAge(ts) {
  if (!ts || typeof ts.toDate !== 'function') return '';
  const d = window.bizDate(ts.toDate());
  const today = window.bizDate();
  if (d === today) return 'today';
  const dp = d.split('-').map(Number), tp = today.split('-').map(Number);
  const days = Math.round((Date.UTC(tp[0], tp[1] - 1, tp[2]) - Date.UTC(dp[0], dp[1] - 1, dp[2])) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return days + ' days ago';
}
// RA 10173 retention prompt (O4 — flag only, no auto-purge): 24 months or older.
function _qrIsStale(createdAt) {
  if (!createdAt || typeof createdAt.toDate !== 'function') return false;
  const d = window.bizDate(createdAt.toDate());
  const today = window.bizDate();
  const dp = d.split('-').map(Number), tp = today.split('-').map(Number);
  let months = (tp[0] - dp[0]) * 12 + (tp[1] - dp[1]);
  if (tp[2] < dp[2]) months -= 1;
  return months >= 24;
}
// A stored server Timestamp for a human, in Manila time (explicit zone — correct on any viewer's OS); never toISOString().
function _qrManilaDT(ts) {
  if (!ts || typeof ts.toDate !== 'function') return '';
  try {
    return ts.toDate().toLocaleString('en-PH', { timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  } catch (_) { return ''; }
}
// 'YYYY-MM-DD' -> 'DD Mon YYYY' from the string's own parts (never new Date(str)).
function _qrFormatDate(v) {
  if (!v || typeof v !== 'string') return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return v;
  return `${parseInt(m[3], 10)} ${QR_REQ_MONTHS_SHORT[parseInt(m[2], 10) - 1] || ''} ${m[1]}`;
}
// The builder's own size string (L = W, W = D, H = H; or "N run(s)").
function _qrDimString(it) {
  if (it && it.runs != null && it.runs !== '') return `${Number(it.runs)} run(s)`;
  const sz = it && it.size;
  if (!sz || typeof sz !== 'object') return '';
  const lab = { W: 'L', D: 'W', H: 'H' };
  const parts = [];
  ['W', 'D', 'H'].forEach(k => { if (sz[k] != null && sz[k] !== '') parts.push(lab[k] + Number(sz[k])); });
  return parts.length ? parts.join(' × ') + ' mm' : '';
}
function _qrItems(doc) { return Array.isArray(doc && doc.items) ? doc.items : []; }
function _qrLines(doc) { return (doc && doc.internal && Array.isArray(doc.internal.lines)) ? doc.internal.lines : []; }
function _qrLineFor(doc, it, idx) {
  const lines = _qrLines(doc);
  return lines.filter(l => l && l.n === it.n)[0] || lines[idx] || null;
}

// ══════════════════════ LIST VIEW ══════════════════════
function _qrListShellHtml() {
  return `
    <div class="page-header">
      <div>
        <h2>${emojiIcon('🧾', 20)} Quote requests</h2>
        <p style="font-size:12px;color:var(--text-muted);margin:2px 0 0">"Get a quote" requests from barroindustries.com — items, sizes and the estimate the client saw</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" class="btn-secondary btn-sm" onclick="qrCopyLink()">${emojiIcon('🔗', 16)} Copy public link</button>
        <button type="button" class="btn-secondary btn-sm" id="qr-refresh-btn">${emojiIcon('↻', 16)} Refresh</button>
      </div>
    </div>
    <div id="qr-shop-door" style="margin-bottom:10px"></div>
    <div id="qr-filter-row" style="margin-bottom:10px"></div>
    <div style="margin-bottom:12px">
      <input type="text" id="qr-search" placeholder="Search ref, name, company, e-mail, mobile…"
        style="width:100%;max-width:360px;padding:8px 12px;border:1.5px solid var(--border);border-radius:9px;background:var(--surface);color:var(--text);font-size:13px" />
    </div>
    <div id="qr-table-root">${window.skeletonHtml('table')}</div>
  `;
}

function _qrBindListControls(c) {
  const search = c.querySelector('#qr-search');
  if (search) {
    let t = null;
    search.addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(() => { _qrSearch = search.value.trim().toLowerCase(); _qrPaintTable(); }, 300);
    });
  }
  const refreshBtn = c.querySelector('#qr-refresh-btn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', async () => {
      qrInvalidate();
      await _qrLoadList();
      Notifs.showToast('Refreshed', 'success');
    });
  }
}

async function _qrLoadList() {
  const root = document.getElementById('qr-table-root');
  if (!root) return;
  await window.withLoadingAndError(root, qrFetchList, (rows) => {
    _qrRows = rows || [];
    _qrPaintFilterRow();
    _qrPaintTable();
  }, {
    skeleton: 'table',
    emptyCheck: (rows) => !rows || !rows.length,
    emptyState: { icon: '🧾', title: 'No quote requests yet', hint: 'Visitors who use "Get a quote" on barroindustries.com land here.' }
  });
}

function _qrPaintFilterRow() {
  const row = document.getElementById('qr-filter-row');
  if (!row) return;
  const real = _qrRows.filter(r => r.test !== true), tests = _qrRows.length - real.length;   // website shop tests never mix with real requests
  const counts = { all: real.length, new: 0, in_review: 0, quoted: 0, converted: 0, archived: 0 };
  real.forEach(r => { if (counts[r.status] != null) counts[r.status]++; });
  if (_qrStatusFilter === 'tests' && !tests) _qrStatusFilter = 'all';
  const items = [
    { key: 'all', label: 'All', count: counts.all },
    { key: 'new', label: 'New', count: counts.new },
    { key: 'in_review', label: 'In review', count: counts.in_review },
    { key: 'quoted', label: 'Quoted', count: counts.quoted },
    { key: 'converted', label: 'Converted', count: counts.converted },
    { key: 'archived', label: 'Archived', count: counts.archived }
  ];
  if (tests) items.push({ key: 'tests', label: 'Tests', count: tests });
  row.innerHTML = window.chipTabs(items, _qrStatusFilter, { cls: 'qr-status-tabs' });
  window.bindChipTabs(row, (key) => { _qrStatusFilter = key; _qrPaintTable(); });
}

function _qrFilteredRows() {
  const testing = _qrStatusFilter === 'tests';
  let rows = _qrRows.filter(r => (r.test === true) === testing);
  if (_qrStatusFilter && _qrStatusFilter !== 'all' && !testing) rows = rows.filter(r => r.status === _qrStatusFilter);
  if (_qrSearch) {
    const q = _qrSearch;
    rows = rows.filter(r => {
      const s = r.summary || {};
      const hay = [r.id, s.company, s.name, s.email, s.mobile].map(x => (x || '').toLowerCase()).join(' ');
      return hay.indexOf(q) !== -1;
    });
  }
  return rows;
}

function _qrPaintTable() {
  const root = document.getElementById('qr-table-root');
  if (!root) return;
  root.innerHTML = _qrTableHtml(_qrFilteredRows());
  if (window.lucide) lucide.createIcons({ nodes: [root] });
}

// Every cell value is escHtml()'d — list rows are exactly as attacker-controlled as the detail view.
function _qrTableHtml(rows) {
  if (!rows.length) {
    return window.renderEmptyState({ icon: '🔎', title: 'No matching requests', hint: 'Try a different filter or search.' });
  }
  const trs = rows.map(r => {
    const s = r.summary || {};
    const refEsc = _qrRefAttr(r.id);
    const staleBadge = _qrIsStale(r.createdAt) ? ` <span class="badge badge-amber" title="Past the 24-month retention promise (RA 10173) — review for deletion">review retention</span>` : '';
    const entityPill = s.entityType === 'government'
      ? '<span class="badge badge-purple">Gov</span>'
      : (s.entityType ? '<span class="badge badge-gray">Private</span>' : '');
    const est = s.estimateShown ? `${escHtml(_qrPeso(s.estimateLow))} – ${escHtml(_qrPeso(s.estimateHigh))}` : '—';
    return `
      <tr class="qr-row" data-ref="${escHtml(r.id)}" onclick="qrOpen('${refEsc}')" style="cursor:pointer">
        <td class="tc-avatar" style="font-family:monospace;white-space:nowrap">${escHtml(r.id)}${r.source === 'shop' ? `<div><span class="badge badge-blue">Shop</span>${r.test === true ? ' <span class="badge badge-amber">Test</span>' : ''}</div>` : ''}</td>
        <td class="tc-detail" data-label="Received">${escHtml(r.submittedOnManila || '')}<div style="font-size:11px;color:var(--text-muted)">${escHtml(_qrAge(r.createdAt))}</div>${staleBadge}</td>
        <td class="tc-name"><strong>${escHtml(s.name || '')}</strong>${s.company ? ` <span style="color:var(--text-muted)">· ${escHtml(s.company)}</span>` : ''}<div style="font-size:11px;color:var(--text-muted)">${escHtml(s.mobile || '')}${s.email ? ' · ' + escHtml(s.email) : ''}</div></td>
        <td class="tc-detail" data-label="Need">${escHtml(_qrLabel('need', s.need))}</td>
        <td class="tc-detail" data-label="Use">${escHtml(_qrLabel('useFor', s.useFor))}</td>
        <td class="tc-detail" data-label="Entity">${entityPill}</td>
        <td class="tc-detail" data-label="Items">${Number(s.itemCount) || 0}</td>
        <td class="tc-detail" data-label="Est. (client saw)">${est}</td>
        <td class="tc-net">${_qrStatusPill(r.status)}</td>
      </tr>`;
  }).join('');
  return `
    <div class="table-wrap"><table class="data-table table-cards">
      <thead><tr><th>Ref</th><th>Received</th><th>Name / Company</th><th>Need</th><th>Use</th><th>Entity</th><th>Items</th><th>Est. (client saw)</th><th>Status</th></tr></thead>
      <tbody>${trs}</tbody>
    </table></div>`;
}

window.qrCopyLink = async function () {
  try {
    await navigator.clipboard.writeText(QR_REQ_PUBLIC_URL);
    Notifs.showToast('Link copied', 'success');
  } catch (_) {
    Notifs.showToast('Could not copy automatically — ' + QR_REQ_PUBLIC_URL, 'error');
  }
};

// ══════════════════════ DETAIL VIEW ══════════════════════
window.qrOpen = async function (refNo) {
  _qrView = 'detail';
  const root = _qrContainer || deptContainer();
  if (!root) return;
  root.innerHTML = window.skeletonHtml('rows');
  try {
    const [doc, notes] = await Promise.all([qrFetchOne(refNo), qrFetchNotes(refNo)]);
    _qrCurrent = doc;
    _qrNotes = notes;
    _qrRenderDetail();
  } catch (e) {
    root.innerHTML = `<div class="empty-state"><p>${escHtml(e.message || String(e))}</p>
      <button class="btn-secondary" onclick="qrBackToList()">Back to list</button></div>`;
  }
};

window.qrBackToList = function () {
  const root = _qrContainer || deptContainer();
  _qrView = 'list';
  _qrCurrent = null;
  _qrNotes = [];
  if (root) window.renderQuoteRequests(root, window.currentUser, window.currentRole);
};

// The request card: what the visitor asked for (labels resolved from QR_DEF).
function _qrRequestCardHtml(doc) {
  const it = doc.intake || {};
  const row = (label, valueHtml) => `<tr><td style="width:38%;color:var(--text-muted)">${escHtml(label)}</td><td>${valueHtml}</td></tr>`;
  const need = _qrLabel('need', it.need) + (it.needOther ? ' — ' + it.needOther : '');
  const use = _qrLabel('useFor', it.useFor) + (it.useForOther ? ' — ' + it.useForOther : '');
  const target = it.targetFlexible ? 'Flexible — not sure yet' : _qrFormatDate(it.targetDate || '');
  return `
    <div class="card"><h4 style="margin-top:0">Request</h4>
      <table class="data-table qr-kv"><tbody>
        ${row('What they need', escHtml(need))}
        ${row('Use', escHtml(use))}
        ${row('Government / private', escHtml(_qrLabel('entityType', it.entityType)))}
        ${row('Target date', escHtml(target))}
        ${row('Delivery address', `<div style="white-space:pre-wrap">${escHtml(it.address || '')}</div>`)}
        ${it.notes ? row('Notes', `<div style="white-space:pre-wrap">${escHtml(it.notes)}</div>`) : ''}
      </tbody></table>
    </div>`;
}

// The items table. Prices (list unit + line + internal total) are rendered ONLY when `withPrices`.
function _qrItemsTableHtml(doc, withPrices) {
  const items = _qrItems(doc);
  if (!items.length) return '<p style="font-size:12px;color:var(--text-muted)">— no items —</p>';
  const rows = items.map((it, i) => {
    const size = _qrDimString(it);
    const sizeHtml = size
      ? escHtml(size) + (it.sizeCustom ? ' <span class="badge badge-amber">custom</span>' : '')
      : '<span style="color:var(--text-muted)">Standard size</span>';
    const specs = (Array.isArray(it.specs) ? it.specs : []).map(s => `${escHtml(s && s.label)}: ${escHtml(s && s.value)}`).join('<br>');
    const isFamily = !!(it && it.familyId);
    let priceCells = '';
    if (withPrices) {
      const line = _qrLineFor(doc, it, i);
      let unit, total;
      if (line && line.priced) {
        unit = escHtml(_qrPeso(line.unitPrice));
        total = escHtml(_qrPeso(line.lineTotal));
      } else {
        unit = '<span class="badge badge-gray">priced on review</span>';
        total = '';
      }
      if (line && Array.isArray(line.warnings) && line.warnings.length) {
        unit += ` <span title="${escHtml(line.warnings.join(' '))}">${emojiIcon('⚠️', 14)}</span>`;
      }
      // staff-only: how a configured figure was built, or why it is not priced
      if (isFamily && line) unit += _qrFamilyLineNoteHtml(line);
      priceCells = `<td style="white-space:nowrap">${unit}</td><td style="white-space:nowrap;text-align:right">${total}</td>`;
    }
    // the catalogue base item is a staff detail (it is what the figure starts from): the client copy names the product and flags it Configurable, nothing more
    const nameCell = isFamily
      ? `<strong>${escHtml(it.name || '')}</strong> <span class="badge badge-blue">Configurable</span>${withPrices ? `<div style="font-size:11px;color:var(--text-muted)">Catalogue base: <span style="font-family:monospace">${escHtml(it.id || '')}</span></div>` : ''}`
      : `<strong>${escHtml(it.name || '')}</strong><div style="font-family:monospace;font-size:11px;color:var(--text-muted)">${escHtml(it.id || '')}</div>`;
    return `<tr>
      <td>${Number(it.n) || i + 1}</td>
      <td>${nameCell}</td>
      <td>${sizeHtml}</td>
      <td style="font-size:12px">${specs}</td>
      <td>${Number(it.qty) || 0}${it.unit ? ' <span style="font-size:11px;color:var(--text-muted)">' + escHtml(it.unit) + '</span>' : ''}</td>
      <td style="font-size:12px;white-space:pre-wrap">${escHtml(it.note || '')}</td>
      ${priceCells}
    </tr>`;
  }).join('');
  const head = `<tr><th>#</th><th>Product</th><th>Size</th><th>Options</th><th>Qty</th><th>Note</th>${withPrices ? '<th>Unit (list)</th><th style="text-align:right">Line</th>' : ''}</tr>`;
  let foot = '';
  if (withPrices && doc.internal && doc.internal.exactTotal != null) {
    foot = `<tfoot><tr><td colspan="7" style="text-align:right;font-weight:700">Internal total (priced items, ex-VAT)</td><td style="text-align:right;font-weight:700;white-space:nowrap">${escHtml(_qrPeso(doc.internal.exactTotal))}</td></tr></tfoot>`;
  }
  const caption = withPrices
    ? '<p style="font-size:11px;color:var(--text-muted);margin:6px 0 0">Internal list prices at submission — never shown to the client.</p>'
    : '';
  return `<div class="table-wrap"><table class="data-table">${`<thead>${head}</thead>`}<tbody>${rows}</tbody>${foot}</table></div>${caption}`;
}

// Staff-only (rendered only inside the withPrices branch): how a configured line's figure was built, or why it has none. Every value is a number or an
// escaped string from the server-written `internal.lines[]`; nothing here ever reaches a client copy.
function _qrFamilyLineNoteHtml(line) {
  const small = (t) => `<div style="font-size:11px;color:var(--text-muted);white-space:normal;max-width:260px">${t}</div>`;
  if (line.priced) {
    const base = Number(line.base);
    const opts = (Array.isArray(line.deltas) ? line.deltas : []).reduce((n, d) => n + (Number(d && d.amount) || 0), 0);
    return small(`Base ${escHtml(_qrPeso(base))} at this size ${opts >= 0 ? '+' : '−'} options ${escHtml(_qrPeso(Math.abs(Math.round(opts))))}`);
  }
  if (line.reason === 'not_approved') return small('The option sheet for this product is not approved yet.');
  if (line.reason === 'missing_input') return small('No amount entered yet for: ' + (Array.isArray(line.missing) ? line.missing : []).map(escHtml).join('; ') + '.');
  if (line.reason === 'no_base_price') return small('The catalogue base item has no list price.');
  if (line.reason === 'size_basis') return small('The family\'s size basis no longer matches its base item — Finance should check the product.');
  if (line.reason === 'no_price') return small('The configured total is not above zero — Finance should check the amounts.');
  return '';
}

// Website shop (/shop/, functions/shop-flow.js): no price was shown to the client, so this card says what happened to the inquiry instead.
const QR_SHOP_MAIL = {
  sent: 'The quotation was emailed to the client.', test: 'Test mode: the quotation went only to the test address, not to the client.',
  held: 'Email is switched off, so the client has NOT received the quotation. Send it yourself.', failed: 'The email failed, so the client has NOT received the quotation. Send it yourself.',
  queued: 'The email was not confirmed as sent. Check before you follow up.'
};
function _qrShopCardHtml(doc) {
  const s = doc.shop || {}, reasons = Array.isArray(s.reasons) ? s.reasons : [], chat = Array.isArray(s.chat) ? s.chat : [];
  const what = s.quoteNumber
    ? `<p style="font-size:13px;margin:0">Every item was standard, so quotation <strong>${escHtml(s.quoteNumber)}</strong> was made automatically. ${escHtml(QR_SHOP_MAIL[s.mail] || QR_SHOP_MAIL.queued)}</p>`
    : `<p style="font-size:13px;margin:0">This one needs a person:</p><ul style="font-size:13px;margin:4px 0 0;padding-left:20px">${reasons.map(x => `<li>${escHtml(x)}</li>`).join('')}</ul>`;
  const talk = chat.length ? `<details style="margin-top:10px"><summary style="cursor:pointer;font-weight:700">Chat with the assistant (${chat.length} messages)</summary>${chat.map(m => `<p style="font-size:13px;margin:8px 0 0;white-space:pre-wrap"><strong>${m && m.r === 'client' ? 'Client' : 'Assistant'}:</strong> ${escHtml((m && m.t) || '')}</p>`).join('')}</details>` : '';
  const test = doc.test === true ? `<p style="font-size:13px;margin:0 0 8px;padding:8px 10px;border-radius:8px;background:#fff4d6;color:#4a3600"><strong>This is a test${s.testedBy ? ' by ' + escHtml(s.testedBy) : ''}, not a client.</strong> Don't quote it.</p>` : '';
  return `<div class="card"><h4 style="margin-top:0">Website shop</h4>${test}${what}${talk}<p style="font-size:12px;color:var(--text-muted);margin:8px 0 0">The shop shows no prices to clients.</p></div>`;
}

// ── Is the shop open to clients? Staff get the test link; only the President can open or close it (functions/shop-flow.js, setOpen). ──
async function _qrPaintShopDoor() {
  const el = document.getElementById('qr-shop-door');
  if (!el) return;
  let open;
  try { const s = await db.collection('kc_config').doc('shop').get(); open = s.exists && s.data().open === true; } catch (e) { el.innerHTML = ''; return; }
  const boss = (window.currentRole || '') === 'president';
  el.innerHTML = `<div class="card"><strong>Website shop: ${open ? 'open to clients' : 'closed to clients, staff testing only'}</strong>
    <p style="font-size:13px;margin:4px 0 10px;color:var(--text-muted)">${open ? 'Anyone can send an inquiry.' : 'Only signed-in office staff can open it. What you send is marked Test and stays under the Tests tab.'}</p>
    <a class="btn-secondary btn-sm" href="/shop/">${open ? 'Open the shop' : 'Test the shop'}</a>
    ${boss ? `<button type="button" class="btn-secondary btn-sm" onclick="qrShopDoor(${open ? 'false' : 'true'})">${open ? 'Close it to clients' : 'Open it to clients'}</button>` : ''}</div>`;
}
window.qrShopDoor = async function (open) {
  if ((window.currentRole || '') !== 'president') return;
  const ok = await window.confirmDialog(open
    ? { title: 'Open the shop to clients?', message: 'Anyone with the link can then browse it and send inquiries. New inquiries count as real ones.', confirmLabel: 'Yes, open it' }
    : { title: 'Close the shop to clients?', message: 'Clients will see "This page isn\'t open yet". Inquiries already sent stay here.', confirmLabel: 'Yes, close it' });
  if (!ok) return;
  try {
    await firebase.app().functions('asia-east1').httpsCallable('shopSetOpen')({ open: open === true });
    window.logAudit('update', 'shop_settings', 'shop', { open: open === true });
    Notifs.showToast(open ? 'The shop is open to clients' : 'The shop is closed to clients', 'success');
  } catch (e) { Notifs.showToast('Could not save: ' + (e.message || e), 'error'); }
  _qrPaintShopDoor();
};

function _qrEstimateCardHtml(doc) {
  if (doc.source === 'shop') return _qrShopCardHtml(doc);
  const e = doc.estimate || {};
  const le = doc.lastEstimate;
  let saw;
  if (e.shown) saw = `Client saw: <strong>${escHtml(_qrPeso(e.low))} – ${escHtml(_qrPeso(e.high))}</strong> <span style="color:var(--text-muted)">(step ${escHtml(_qrPeso(e.step))})</span>`;
  else saw = `No figure shown to the client (${escHtml(e.reason === 'disabled' ? 'estimate switched off' : 'basket below the minimum')}).`;
  // lastEstimate is what the visitor's OWN page said it displayed — client-reported, so it is labelled as unverified and the
  // server compares it with what it computed at submit (estimateMismatch: different basket, different range, or no figure now).
  const lastSaw = le && le.low != null && le.high != null
    ? `<p style="font-size:12px;color:var(--text-muted);margin:4px 0 0">Client-reported last figure (unverified): ${escHtml(_qrPeso(le.low))} – ${escHtml(_qrPeso(le.high))}</p>` : '';
  const warn = doc.estimateMismatch
    ? `<p style="font-size:12px;margin:6px 0 0">${emojiIcon('⚠️', 14)} The figure the client's page reported does not match the figure computed at submission (the basket changed, or the figure was altered) — rely on the figure above, not the client-reported one.</p>` : '';
  return `
    <div class="card"><h4 style="margin-top:0">Estimate</h4>
      <p style="font-size:13px;margin:0">${saw}</p>
      ${lastSaw}${warn}
      <p style="font-size:12px;color:var(--text-muted);margin:6px 0 0">
        ${Number(e.pricedCount) || 0} priced line(s) · ${Number(e.reviewCount) || 0} priced on review · ${Number(e.customSizeCount) || 0} custom size(s) · estimate v${escHtml(doc.estimateVersion != null ? doc.estimateVersion : '')}
      </p>
    </div>`;
}

// ── Quotes filed from this request (QUOTE-BUILDER-CONFIGURATOR-SPEC §8.3) ──────────────────────────────────────────────────────────────
// `quotes[]` is written by the staff session that files a quote started from this request (js/app.js linkQuoteToRequest — newest LAST, at most
// 50) and its entries' status by respondToQuote when the client answers. Every entry is rendered as untrusted text: the document is writable by
// any Sales user, so `coll` must be one of the two quote collections and `docId` a plain id before either goes into the Open handler (and the
// handler is the existing reopenQuoteFromDoc, which only the quote's author or an admin can complete — it says so). The amount is staff-only:
// the view-only role (the Corporate Secretary) sees the number, the status and the date, and has no Open.
const QR_QUOTE_STATUS_META = {
  filed:            { cls: 'badge-blue',   label: 'Filed' },
  pending_approval: { cls: 'badge-orange', label: 'Awaiting approval' },
  accepted:         { cls: 'badge-green',  label: 'Accepted' },
  needs_revision:   { cls: 'badge-amber',  label: 'Changes requested' }
};
const QR_QUOTE_COLLS = { bk_quotes: 'bk-quote-builder', bs_quotes: 'bs-quote-builder' };   // collection -> the builder page that edits it
function _qrQuoteStatusPill(status) {
  const known = typeof status === 'string' && Object.prototype.hasOwnProperty.call(QR_QUOTE_STATUS_META, status);
  const m = known ? QR_QUOTE_STATUS_META[status] : { cls: 'badge-gray', label: (typeof status === 'string' && status) ? status : 'unknown' };
  return `<span class="badge ${m.cls}">${escHtml(m.label)}</span>`;
}
// An ISO instant string (the entry's filedAt) -> '12 Nov 2026' in Manila time; '' for anything that is not a date.
function _qrQuotedOn(iso) {
  if (typeof iso !== 'string' || !iso) return '';
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : _qrFormatDate(window.bizDate(d));
}
function _qrQuotesCardHtml(doc, canWrite) {
  const list = (Array.isArray(doc && doc.quotes) ? doc.quotes : []).filter(q => q && typeof q === 'object');
  if (!list.length) {
    return `<div class="card"><h4 style="margin-top:0">Quotes</h4><p style="font-size:12px;color:var(--text-muted);margin:0">${canWrite ? 'No quote yet — Open in Quote Builder.' : 'No quote yet.'}</p></div>`;
  }
  const rows = list.slice().reverse().map(q => {                       // newest first
    const coll = (typeof q.coll === 'string' && Object.prototype.hasOwnProperty.call(QR_QUOTE_COLLS, q.coll)) ? q.coll : '';
    const docId = (typeof q.docId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(q.docId)) ? q.docId : '';
    const openHtml = (coll && docId)                                      // (the actions cell below is staff-only — the view-only role gets no cell at all)
      ? `<button type="button" class="btn-secondary btn-sm" onclick="reopenQuoteFromDoc('${coll}','${docId}','${QR_QUOTE_COLLS[coll]}')">Open</button>` : '';
    const ver = Math.floor(Number(q.version));
    const total = (typeof q.total === 'number' && isFinite(q.total)) ? _qrPeso(q.total) : '';
    const filed = _qrQuotedOn(q.filedAt);
    // table-cards.no-toggle (css/styles.css §5): on a phone each quote is a card of label:value lines with Open (staff only) as the trailing
    // action, instead of a table the staff must scroll sideways to reach Open. Each value sits in ONE span so the flex row keeps it together.
    return `<tr>
      <td data-label="Quote"><span><span style="font-family:monospace">${escHtml(q.quoteNumber || '—')}</span>${ver >= 1 ? ` <span style="font-size:11px;color:var(--text-muted)">v${ver}</span>` : ''}</span></td>
      <td data-label="Status">${_qrQuoteStatusPill(q.status)}</td>
      ${canWrite ? `<td data-label="Total" style="text-align:right"><span style="white-space:nowrap">${escHtml(total)}</span></td>` : ''}
      <td data-label="Filed"><span>${escHtml(filed)}${q.byName ? ` <span style="font-size:11px;color:var(--text-muted)">· ${escHtml(q.byName)}</span>` : ''}</span></td>
      ${canWrite ? `<td class="tc-actions" style="text-align:right">${openHtml}</td>` : ''}
    </tr>`;
  }).join('');
  const head = `<tr><th>Quote</th><th>Status</th>${canWrite ? '<th style="text-align:right">Total</th>' : ''}<th>Filed</th>${canWrite ? '<th></th>' : ''}</tr>`;
  return `<div class="card"><h4 style="margin-top:0">Quotes (${list.length})</h4><table class="data-table table-cards no-toggle"><thead>${head}</thead><tbody>${rows}</tbody></table></div>`;
}

function _qrRenderDetail() {
  const root = _qrContainer || deptContainer();
  const doc = _qrCurrent;
  if (!root || !doc) return;
  const canWrite = qrCanWrite();
  const canDelete = qrCanDelete();
  const c = doc.contact || {};
  const refEsc = _qrRefAttr(doc.id);
  const contactBits = [];
  if (c.name) contactBits.push(escHtml(c.name));
  if (c.mobile) contactBits.push(`<a href="${'tel:' + encodeURIComponent(c.mobile)}">${escHtml(c.mobile)}</a>`);
  if (c.email) contactBits.push(`<a href="${'mailto:' + encodeURIComponent(c.email)}">${escHtml(c.email)}</a>`);

  const statusOptions = [['new', 'New'], ['in_review', 'In review'], ['quoted', 'Quoted'], ['converted', 'Converted'], ['archived', 'Archived']];
  const statusSelectHtml = canWrite
    ? `<select onchange="qrSetStatus('${refEsc}', this.value)">${statusOptions.map(o => `<option value="${o[0]}"${o[0] === doc.status ? ' selected' : ''}>${o[1]}</option>`).join('')}</select>`
    : '';
  const convertedDate = (doc.convertedAt && doc.convertedAt.toDate) ? window.bizDate(doc.convertedAt.toDate()) : '';
  const convertHtml = doc.convertedClientId
    ? `<span style="font-size:12px;color:var(--text-muted)">Converted &rarr; client ${escHtml(doc.convertedClientId)}${convertedDate ? ' on ' + escHtml(convertedDate) : ''}</span>`
    : (canWrite ? `<button class="btn-secondary btn-sm" onclick="qrConvert('${refEsc}')">Convert to client</button>` : '');
  const builderHtml = canWrite ? `<button class="btn-primary btn-sm" onclick="qrOpenInBuilder('${refEsc}')">Open in Quote Builder</button>` : '';
  const printHtml = `<button class="btn-secondary btn-sm" onclick="qrPrint('${refEsc}', ${canWrite ? 'false' : 'true'})">${emojiIcon('printer', 16)} Print / PDF</button>`
    + (canWrite ? ` <button class="btn-secondary btn-sm" onclick="qrPrint('${refEsc}', true)">Print client copy</button>` : '');
  const deleteHtml = canDelete ? `<button class="btn-danger btn-sm" onclick="qrDelete('${refEsc}')">Delete</button>` : '';

  const consent = doc.consent || {};
  const consentHtml = `
    <div class="card"><h4 style="margin-top:0">Consent</h4>
      <p style="font-size:13px">Data-privacy consent given ${escHtml(_qrManilaDT(consent.consentedAt))} &middot; notice v${escHtml(consent.noticeVersion || '')}</p>
    </div>`;

  let technicalHtml = '';
  if (canDelete) {
    const cl = doc.client || {};
    const kv = (k, v, extra) => `<tr><td style="width:38%;color:var(--text-muted)">${escHtml(k)}</td><td${extra || ''}>${v}</td></tr>`;
    technicalHtml = `
      <details class="card"><summary style="cursor:pointer;font-weight:700">Technical details</summary>
        <table class="data-table qr-kv" style="margin-top:8px"><tbody>
          ${kv('IP', escHtml(cl.ip || ''))}
          ${kv('User agent', escHtml(cl.userAgent || ''), ' style="word-break:break-all"')}
          ${kv('Accept-language', escHtml(cl.acceptLanguage || ''))}
          ${kv('Referer', escHtml(cl.referer || ''), ' style="word-break:break-all"')}
          ${kv('Fill time', cl.fillMs != null ? escHtml(Math.round(cl.fillMs / 1000) + ' s') : '')}
          ${kv('Estimate calls', escHtml(cl.estimateCalls != null ? cl.estimateCalls : ''))}
          ${kv('Session', escHtml(doc.sessionHash || ''), ' style="font-family:monospace;word-break:break-all"')}
          ${doc.internal && doc.internal.productsLoadedAt ? kv('Product master read', escHtml(doc.internal.productsLoadedAt)) : ''}
        </tbody></table>
      </details>`;
  }

  const itemsHtml = `<div class="card"><h4 style="margin-top:0">Items (${_qrItems(doc).length})</h4>${_qrItemsTableHtml(doc, canWrite)}</div>`;

  root.innerHTML = `
    <div style="display:flex;align-items:flex-start;gap:8px;margin-bottom:8px">
      <button class="btn-icon" onclick="qrBackToList()" title="Back">${emojiIcon('arrow-left', 18)}</button>
      <div style="flex:1;min-width:0">
        <div style="font-weight:700;font-size:16px">${escHtml(c.company || c.name || '')}</div>
        <div style="font-size:12px;color:var(--text-muted)">${contactBits.join(' &middot; ')}</div>
        <div style="font-size:12px;color:var(--text-muted);margin-top:2px">
          <span style="font-family:monospace">${escHtml(doc.id)}</span> &middot;
          ${escHtml(doc.submittedOnManila || '')} (${escHtml(_qrAge(doc.createdAt))}) ${_qrStatusPill(doc.status)}
        </div>
      </div>
    </div>
    <div class="card" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      ${statusSelectHtml}${builderHtml}${convertHtml}${printHtml}${deleteHtml}
    </div>
    <div style="margin-top:12px">${_qrQuotesCardHtml(doc, canWrite)}</div>
    <div style="margin-top:12px">${_qrRequestCardHtml(doc)}</div>
    ${itemsHtml}
    ${_qrEstimateCardHtml(doc)}
    ${consentHtml}
    ${technicalHtml}
    ${_qrNotesHtml(_qrNotes || [], refEsc, canWrite)}
  `;
  if (window.lucide) lucide.createIcons({ nodes: [root] });
}

function _qrNotesHtml(notes, refEsc, canWrite) {
  const rows = notes.length ? notes.map(n => `
    <div style="border-bottom:1px solid var(--border);padding:8px 0">
      <div style="font-size:12px;color:var(--text-muted)">${escHtml(n.authorName || '')} &middot; ${escHtml(_qrManilaDT(n.at))}</div>
      <div style="font-size:13px;white-space:pre-wrap">${escHtml(n.text || '')}</div>
    </div>`).join('') : `<p style="font-size:12px;color:var(--text-muted)">No notes yet.</p>`;
  const addForm = canWrite ? `
    <div style="margin-top:10px">
      <textarea id="qr-note-text" rows="2" placeholder="Add an internal note…" style="width:100%;box-sizing:border-box"></textarea>
      <button class="btn-primary btn-sm" style="margin-top:6px" onclick="qrAddNote('${refEsc}')">Add note</button>
    </div>` : '';
  return `<div class="card"><h4 style="margin-top:0">Notes</h4>${rows}${addForm}</div>`;
}

// ══════════════════════ WRITE ACTIONS ══════════════════════
function _qrActor() {
  return {
    uid: (window.currentUser && window.currentUser.uid) || null,
    name: (window.userProfile && window.userProfile.displayName) || (window.currentUser && window.currentUser.email) || ''
  };
}

window.qrSetStatus = async function (refNo, status) {
  if (!qrCanWrite()) return;
  const a = _qrActor();
  try {
    await db.collection('quote_requests').doc(refNo).update({
      status: status,
      statusChangedAt: firebase.firestore.FieldValue.serverTimestamp(),
      statusChangedBy: a.uid,
      statusChangedByName: a.name,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    window.logAudit('update', 'quote_request', refNo, { status: status });
    qrInvalidate();
    Notifs.showToast('Status updated', 'success');
    _qrCurrent = await qrFetchOne(refNo);
    _qrRenderDetail();
  } catch (e) {
    Notifs.showToast('Could not update status: ' + (e.message || e), 'error');
  }
};

window.qrAddNote = async function (refNo) {
  if (!qrCanWrite()) return;
  const ta = document.getElementById('qr-note-text');
  const text = ta ? ta.value.trim() : '';
  if (!text) { Notifs.showToast('Note text is required', 'error'); return; }
  const a = _qrActor();
  try {
    await db.collection('quote_requests').doc(refNo).collection('notes').add({
      text: text.slice(0, 2000),
      authorUid: a.uid,
      authorName: a.name,
      at: firebase.firestore.FieldValue.serverTimestamp()
    });
    window.logAudit('create', 'quote_request_note', refNo, {});
    _qrNotes = await qrFetchNotes(refNo);
    _qrRenderDetail();
    Notifs.showToast('Note added', 'success');
  } catch (e) {
    Notifs.showToast('Could not add note: ' + (e.message || e), 'error');
  }
};

// Fill-empty-only merge: never overwrites a value the client book already has (same rule as the CIR convert).
function _qrFillEmptyOnly(existing, patch, vals) {
  Object.keys(vals).forEach(k => { if (!existing[k] && vals[k]) patch[k] = vals[k]; });
}

window.qrConvert = async function (refNo) {
  if (!qrCanWrite()) return;
  const ok = await window.confirmDialog({ title: 'Convert to client?', message: 'Create or update a client record from this quote request?', confirmLabel: 'Convert' });
  if (!ok) return;
  try {
    const doc = (_qrCurrent && _qrCurrent.id === refNo) ? _qrCurrent : await qrFetchOne(refNo);
    const c = doc.contact || {};
    const it = doc.intake || {};
    const e = doc.estimate || {};
    const name = c.name || '';
    if (!name) { Notifs.showToast('This request has no contact name to convert', 'error'); return; }

    const FV = firebase.firestore.FieldValue;
    const existing = await window.Clients.findByName(name);
    const n = _qrItems(doc).length;
    const briefNote = ('Quote request ' + refNo + ' (' + (doc.submittedOnManila || '') + '): ' +
      [_qrLabel('need', it.need), _qrLabel('useFor', it.useFor), _qrLabel('entityType', it.entityType),
        'target: ' + (it.targetDate || 'flexible'), n + ' item' + (n === 1 ? '' : 's'),
        e.shown ? 'est. ' + _qrPeso(e.low) + '–' + _qrPeso(e.high) : 'no estimate shown'].filter(Boolean).join(' · ')).slice(0, 1000);

    let clientId;
    if (existing) {
      const upd = {
        updatedAt: FV.serverTimestamp(),
        brands: FV.arrayUnion('sales'),
        leadOrigin: existing.leadOrigin || 'inbound',
        source: existing.source || 'Quote request',
        qrRefs: FV.arrayUnion(refNo),
        notes: ((existing.notes ? existing.notes + '\n\n' : '') + briefNote).slice(0, 4000)
      };
      _qrFillEmptyOnly(existing, upd, { company: c.company, phone: c.mobile, email: c.email, address: it.address });
      await db.collection('clients').doc(existing.id).update(upd);
      clientId = existing.id;
    } else {
      const uid0 = _qrActor().uid;
      const ref = await db.collection('clients').add({
        name: name, nameKey: window.clientNameKey(name), brands: ['sales'], stage: 'lead',
        company: c.company || '', phone: c.mobile || '', email: c.email || '', address: it.address || '',
        notes: briefNote, followUpDate: '', lastContact: '', contactLog: [],
        leadOrigin: 'inbound', source: 'Quote request', campaignId: null, handedOffAt: null,
        qrRefs: [refNo],
        addedBy: uid0, createdBy: uid0,
        createdAt: FV.serverTimestamp(), updatedAt: FV.serverTimestamp()
      });
      clientId = ref.id;
    }
    // Invalidate as soon as the clients write lands, so a failure of the request-status update below can't leave a stale list.
    if (typeof dbCacheInvalidate === 'function') dbCacheInvalidate('clients');

    const a = _qrActor();
    await db.collection('quote_requests').doc(refNo).update({
      status: 'converted', convertedClientId: clientId, convertedAt: FV.serverTimestamp(), convertedBy: a.uid,
      statusChangedAt: FV.serverTimestamp(), statusChangedBy: a.uid, statusChangedByName: a.name,
      updatedAt: FV.serverTimestamp()
    });

    if (typeof dbCacheInvalidate === 'function') dbCacheInvalidate('clients');
    qrInvalidate();
    window.logAudit('update', 'quote_request', refNo, { converted: clientId });
    Notifs.showToast('Client record ' + (existing ? 'updated' : 'created') + ' — see Sales → Clients', 'success');
    _qrCurrent = await qrFetchOne(refNo);
    _qrRenderDetail();
  } catch (err) {
    Notifs.showToast('Could not convert: ' + (err.message || err), 'error');
  }
};

// The state window._qbReopenState carries into the builder (QUOTE-BUILDER-CONFIGURATOR-SPEC §6.1) — a pure function of the request, so it can be
// read without a navigation.
//   currentCo 'BK' / qnoMethod 'WB': a website lead is a Barro Kitchens quote from the Website lead source. qnoLoc / purpose come from the
//   delivery address and the "what will you use this for" answer (QBConfigured.locationCodeFor / purposeFor — pinned tables). The subject stays
//   empty (staff use Auto). `handoff: true` makes the builder boot as an authoritative load (js/app.js _qbIsAuthoritativeLoad).
//   items: QBConfigured.fromRequestItem on each request line + its internal.lines[] row, given the request's reference so every line knows which
//   request line it came from. A fixed or configured line that was priced lands at that figure under priceBasis 'website', which the builder's
//   cost-plus auto-pricer leaves alone; an unpriced one lands at zero, marked needsPrice, for staff to price — never at a bare SKU's price.
//   sourceRef: what the builder's hand-off bar shows (the reference, the range the client saw, the target date, the use, the client's notes);
//   only { kind, ref } of it is ever filed on the quote. A reference that is not a real one (the server never mints one) gets no link at all.
function _qrBuilderState(doc) {
  const QB = window.QBConfigured;
  const c = doc.contact || {}, it = doc.intake || {}, e = doc.estimate || {};
  const ref = _qrRefAttr(doc.id);
  const state = {
    clientName: c.name || '',
    clientCompany: c.company || '',
    clientAddress: it.address || '',
    clientPhone: c.mobile || '',
    clientEmail: c.email || '',
    currentCo: 'BK',
    qnoMethod: 'WB',
    qnoLoc: QB.locationCodeFor(it.address),
    purpose: QB.purposeFor({ useFor: it.useFor, entityType: it.entityType }),
    subject: '',
    items: _qrItems(doc).map((x, i) => QB.fromRequestItem(x, _qrLineFor(doc, x, i), ref)),
    handoff: true
  };
  if (ref) {
    const low = Number(e.low), high = Number(e.high);
    state.sourceRef = {
      kind: 'qr',
      ref: ref,
      estimate: (e.shown === true && low > 0 && high > 0)
        ? { low: low, high: high, step: Number(e.step) || 0, vatBasis: String(e.vatBasis || ''), deliveryIncluded: !!e.deliveryIncluded } : null,
      targetDate: it.targetDate || '',
      targetFlexible: !!it.targetFlexible,
      useForLabel: _qrLabel('useFor', it.useFor) + (it.useForOther ? ' — ' + it.useForOther : ''),
      entityType: it.entityType || '',
      notes: it.notes || '',
      name: c.name || ''
    };
  }
  return state;
}

window.qrOpenInBuilder = function (refNo) {
  if (!qrCanWrite()) return;
  const doc = (_qrCurrent && _qrCurrent.id === refNo) ? _qrCurrent : null;
  if (!doc) return;
  // QBConfigured is a lazy script of this page (js/config.js PAGE_SCRIPTS). Without it the lines cannot be mapped — and a fallback to a bare SKU
  // mapping would hand the builder's auto-pricer lines to reprice — so stop and say so rather than open a wrong quote.
  if (!window.QBConfigured) { Notifs.showToast('The quote builder helpers did not load — reload the app and try again.', 'error'); return; }
  window._qbReopenState = _qrBuilderState(doc);
  window._qbReopenAsRevision = false;
  Notifs.showToast('Opening Quote Builder with this request’s client and items…', 'success');
  navigateTo('bk-quote-builder');
};

window.qrDelete = async function (refNo) {
  if (!qrCanDelete()) return;
  const ok = await window.confirmDialog({
    title: 'Delete this quote request?',
    message: 'Removes the request and its notes permanently (RA 10173 erasure). This cannot be undone.',
    danger: true, confirmLabel: 'Delete'
  });
  if (!ok) return;
  try {
    await firebase.app().functions('asia-east1').httpsCallable('qrAdminDelete')({ refNo: refNo });
    window.logAudit('delete', 'quote_request', refNo, {});
    qrInvalidate();
    Notifs.showToast('Quote request deleted', 'success');
    window.qrBackToList();
  } catch (e) {
    Notifs.showToast('Could not delete: ' + (e.message || e), 'error');
  }
};

// ══════════════════════ PRINT / PDF ══════════════════════
// `clientCopy` true: no internal prices at all (what may be handed to the client / shown to a view-only role).
window.qrPrint = async function (refNo, clientCopy) {
  try {
    const doc = (_qrCurrent && _qrCurrent.id === refNo) ? _qrCurrent : await qrFetchOne(refNo);
    const withPrices = !clientCopy && qrCanWrite();            // a role without write access can never print the internal figures
    const c = doc.contact || {};
    const who = c.company || c.name || '';
    const userName = (window.userProfile && window.userProfile.displayName) || '';
    const lh = window.buildLetterhead ? window.buildLetterhead({
      orientation: 'portrait',
      docTitle: 'QUOTE REQUEST',
      dateLabel: 'Received ' + (doc.submittedOnManila || ''),
      extraMeta: [refNo, who],
      signatures: [{ label: 'Reviewed by', name: userName, title: 'Sales' }],
      footerNote: 'Barro Industries Operating System · Generated ' + new Date().toLocaleString('en-PH', { timeZone: 'Asia/Manila' }) + ' · Contains personal data (RA 10173) — handle accordingly.'
    }) : null;

    const consent = doc.consent || {};
    const consentLine = (window.QR_DEF && window.QR_DEF.PRIVACY_NOTICE && window.QR_DEF.PRIVACY_NOTICE.consentLine) || '';
    const consentHtml = `<p style="font-size:11px;color:#555;margin-top:10px">Consent: ${escHtml(consentLine)} (Notice v${escHtml(consent.noticeVersion || '')}, given ${escHtml(_qrManilaDT(consent.consentedAt))})</p>`;
    const strip = withPrices
      ? '<p style="font-size:11px;font-weight:700;color:#8a1f11;margin:6px 0">INTERNAL — list prices. Do not give this copy to the client.</p>'
      : '<p style="font-size:11px;color:#555;margin:6px 0">Client copy — no prices.</p>';

    const bodyHtml = (lh ? lh.headerHTML : '') + strip +
      _qrPrintRequestHtml(doc) +
      `<section style="margin-bottom:14px"><h4>Items (${_qrItems(doc).length})</h4>${_qrItemsTableHtml(doc, withPrices)}</section>` +
      _qrPrintEstimateHtml(doc) +
      consentHtml + (lh ? lh.footerHTML : '');

    const pageCss = `.page{width:210mm;min-height:297mm;margin:0 auto;background:#fff;padding:12mm 14mm} h4{margin:10px 0 4px;font-size:12px;text-transform:uppercase;color:#1E3A5F} table{width:100%;border-collapse:collapse} td,th{font-size:10px;padding:3px 4px;border-bottom:1px solid #ddd;vertical-align:top;text-align:left} .qr-kv td:first-child{width:38%;color:#555} .badge{display:inline-block;border:1px solid #bbb;border-radius:8px;padding:0 4px;font-size:9px} section{break-inside:avoid} ${lh ? lh.printCSS : ''} @media print{.page{padding:0;width:auto;min-height:0}}`;

    window.openPrintableDoc({
      title: 'Quote request ' + refNo + ' — ' + who,
      barLabel: `${emojiIcon('🧾', 16)} Quote request ${escHtml(refNo)}`,
      bodyHtml: bodyHtml,
      pageCss: pageCss
    });
  } catch (e) {
    Notifs.showToast('Could not open print view: ' + (e.message || e), 'error');
  }
};

function _qrPrintRequestHtml(doc) {
  const it = doc.intake || {};
  const c = doc.contact || {};
  const row = (k, v) => `<tr><td>${escHtml(k)}</td><td>${v}</td></tr>`;
  const need = _qrLabel('need', it.need) + (it.needOther ? ' — ' + it.needOther : '');
  const use = _qrLabel('useFor', it.useFor) + (it.useForOther ? ' — ' + it.useForOther : '');
  const target = it.targetFlexible ? 'Flexible — not sure yet' : _qrFormatDate(it.targetDate || '');
  return `<section style="margin-bottom:14px"><h4>Request</h4><table class="qr-kv"><tbody>
    ${row('Name', escHtml(c.name || ''))}${row('Company / agency', escHtml(c.company || ''))}${row('Mobile', escHtml(c.mobile || ''))}${row('E-mail', escHtml(c.email || ''))}
    ${row('What they need', escHtml(need))}${row('Use', escHtml(use))}${row('Government / private', escHtml(_qrLabel('entityType', it.entityType)))}
    ${row('Target date', escHtml(target))}${row('Delivery address', `<div style="white-space:pre-wrap">${escHtml(it.address || '')}</div>`)}
    ${it.notes ? row('Notes', `<div style="white-space:pre-wrap">${escHtml(it.notes)}</div>`) : ''}
  </tbody></table></section>`;
}

function _qrPrintEstimateHtml(doc) {
  const e = doc.estimate || {};
  const line = e.shown
    ? `Estimate shown to the client: ${escHtml(_qrPeso(e.low))} – ${escHtml(_qrPeso(e.high))} (indicative, ${e.vatBasis === 'inclusive' ? 'VAT-inclusive' : 'VAT-exclusive'}; delivery and installation excluded).`
    : 'No estimate was shown to the client.';
  return `<section style="margin-bottom:14px"><h4>Estimate</h4><p style="font-size:11px;margin:2px 0">${line}</p></section>`;
}
