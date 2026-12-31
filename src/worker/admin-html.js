/**
 * Admin dashboard HTML (served at /admin).
 *
 * UX model (owner-directed): CARD BOXES per entry (not a spreadsheet grid),
 * a popup modal for viewing/editing a record's fields, and drag handles for
 * sequencing.
 */
export function adminHtml(env = {}) {
  const r2Base = String(env.R2_PUBLIC_BASE ?? '').trim().replace(/\/$/, '');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width" />
<title>W47 Admin</title>
<style>
  :root { color-scheme: dark; --bg:#0a0a0a; --card:#121212; --line:#262626; --ink:#ededed; --dim:#8a8a8a; }
  * { box-sizing: border-box; }
  body { margin:0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; background:var(--bg); color:var(--ink); }
  header { padding:14px 20px; border-bottom:1px solid var(--line); display:flex; gap:14px; align-items:center; flex-wrap:wrap; }
  header h1 { font-size:13px; margin:0; letter-spacing:.14em; }
  header input { background:#111; border:1px solid #333; color:var(--ink); padding:7px 10px; font:inherit; min-width:240px; }
  button { background:var(--ink); color:var(--bg); border:0; padding:7px 12px; font:inherit; text-transform:uppercase; letter-spacing:.07em; cursor:pointer; }
  button.ghost { background:transparent; color:var(--ink); border:1px solid #3a3a3a; }
  button:disabled { opacity:.4; cursor:wait; }
  nav { display:flex; gap:8px; padding:10px 20px; border-bottom:1px solid var(--line); overflow-x:auto; }
  nav button { background:transparent; color:var(--dim); border:1px solid #2e2e2e; white-space:nowrap; }
  nav button.active { color:var(--bg); background:var(--ink); }
  main { padding:16px 20px 64px; }
  .bar { display:flex; gap:10px; align-items:center; flex-wrap:wrap; margin-bottom:10px; }
  .muted { color:var(--dim); font-size:11px; }
  #status { font-size:12px; min-height:18px; margin-bottom:8px; white-space:pre-wrap; }
  .ok { color:#7ee787; } .err { color:#ff7b72; } .warn { color:#d29922; }
  #grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(300px, 1fr)); gap:12px; }
  .card { background:var(--card); border:1px solid var(--line); padding:14px; display:flex; flex-direction:column; gap:8px; position:relative; }
  .card .handle { position:absolute; top:10px; right:10px; cursor:grab; color:var(--dim); font-size:13px; user-select:none; letter-spacing:2px; }
  .card h3 { margin:0; font-size:15px; letter-spacing:-.01em; padding-right:26px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .card .meta { font-size:10.5px; color:var(--dim); text-transform:uppercase; letter-spacing:.08em; display:flex; gap:10px; flex-wrap:wrap; }
  .card .snippet { font-size:11.5px; color:#bbb; line-height:1.5; max-height:66px; overflow:hidden; }
  .card .actions { display:flex; gap:6px; margin-top:auto; padding-top:6px; }
  .card .actions button { padding:5px 10px; font-size:10.5px; }
  .card.dragging { opacity:.35; }
  .card.drop-target { outline:2px dashed var(--ink); outline-offset:2px; }
  dialog { background:#0f0f0f; color:var(--ink); border:1px solid #333; padding:20px; width:min(680px, 94vw); max-height:88vh; }
  dialog::backdrop { background:rgba(0,0,0,.65); }
  dialog h2 { margin:0 0 4px; font-size:16px; }
  dialog .sub { color:var(--dim); font-size:11px; margin-bottom:14px; text-transform:uppercase; letter-spacing:.08em; }
  .fields { display:grid; grid-template-columns:1fr 1fr; gap:10px 14px; overflow:auto; max-height:56vh; padding-right:4px; }
  .field label { display:block; font-size:10px; color:var(--dim); margin-bottom:4px; text-transform:uppercase; letter-spacing:.08em; }
  .field.wide { grid-column:1 / -1; }
  .field input, .field textarea { width:100%; background:#050505; border:1px solid #333; color:var(--ink); padding:8px; font:inherit; font-size:12px; }
  .field textarea { min-height:74px; resize:vertical; }
  .field input[readonly], .field textarea[readonly] { color:#9a9a9a; }
  .dlg-actions { display:flex; gap:8px; justify-content:flex-end; margin-top:14px; }
  .danger { background:#8b1c1c !important; color:#fff !important; }
  details.warncard { margin:8px 0 12px; }
  details.warncard summary { cursor:pointer; color:var(--dim); font-size:11px; }
  details.warncard pre { background:#050505; border:1px solid var(--line); padding:10px; overflow:auto; max-height:220px; font-size:11px; }
  .card .thumb { width:100%; height:110px; object-fit:cover; border:1px solid var(--line); background:#0a0a0a; }
  .card .thumb-placeholder { width:100%; height:110px; display:flex; align-items:center; justify-content:center; color:#3a3a3a; font-size:11px; letter-spacing:.1em; border:1px dashed var(--line); }
  #dropzone { margin:10px 0 0; border:1px dashed #444; padding:14px; text-align:center; color:var(--dim); font-size:11px; cursor:pointer; }
  #dropzone.dragover { border-color:var(--ink); color:var(--ink); }
  #dropzone input { display:none; }
  #mediaStatus { font-size:11px; margin-top:6px; min-height:15px; }
  .hero-badge {
    position:absolute; top:8px; right:8px; background:var(--ink,#111); color:#fff;
    font-size:10px; letter-spacing:.08em; padding:3px 7px; border:1px solid #444; z-index:2;
  }
  .card { position:relative; }
  #dropzone { margin:10px 0 0; }
  .banner { border:1px solid #d29922; color:#d29922; font-size:11px; padding:8px 12px; margin-bottom:12px; letter-spacing:.05em; }
</style>
</head>
<body>
<header>
  <h1>[ W47 :: ADMIN ]</h1>
  <input id="token" type="password" placeholder="ADMIN_TOKEN" />
</header>
<nav id="tabs"></nav>
<main>
  <div class="banner" id="modeBanner" hidden>Sheet-preview sections are read-only (sheet credentials not configured). The Events tab is fully editable — it writes to D1, the site's master store.</div>
  <div class="bar">
    <button id="load">Load Latest</button>
    <button id="addEvent" class="ghost" hidden>+ New Event</button>
    <button id="validate" class="ghost">Validate</button>
    <button id="save">Save — Update Live</button>
    <button id="archive" class="ghost">Backup / Sync Archive</button>
    <span class="muted" id="count"></span>
  </div>
  <div id="status"></div>
  <details class="warncard" id="warnwrap" hidden><summary>Sync warnings</summary><pre id="warnings"></pre></details>
  <div id="grid"></div>
</main>
<dialog id="editdlg">
  <h2 id="dlgTitle"></h2>
  <div class="sub" id="dlgSub"></div>
  <div class="fields" id="dlgFields"></div>
  <div class="dlg-actions">
    <button type="button" class="ghost" id="dlgClose">Close</button>
    <button type="button" id="dlgSave" hidden>Save</button>
  </div>
</dialog>
<script>
  // Public R2 base injected from env so r2:<key> event images preview on cards.
  const R2_BASE_FOR_CARDS = ${JSON.stringify(r2Base)};
  const SECTIONS = ['event','brand','artist','playbook','influencer','category','activation'];
  const TITLES = { event:'Events', brand:'Brand Collabs', artist:'Artists', playbook:'Playbooks', influencer:'Influencers', category:'Portfolio Categories', activation:'Portfolio Activations' };
  const FIELD_LABELS = { slug:'Slug', rowId:'Row ID', title:'Title', summary:'Summary', category:'Category', status:'Status', location:'Location', dateDisplay:'Date', venue:'Venue', footfall:'Footfall', format:'Format', partnershipCategories:'Partnership Categories', about:'About', remark:'Remark', eventFlyer:'Flyer', instagramFollower:'IG Followers', instagramLink:'Instagram', otherLink:'Other Link', deckLink:'Deck', brandLink:'Link', previousBrandCollaboration:'Previous Brands', executionCount:'Executions', PresentationURL:'Presentation', ImageURL:'Image', Result:'Result', Engagement:'Engagement', Audience:'Audience', Cost:'Cost', Type:'Type', Date:'Date', Title:'Title', Category:'Category', Context:'Context', Status:'Status' };
  // D1 events editor fields (normalized event shape from /api/db/events).
  const EVENT_FIELDS = [
    ['title','Title'], ['dateDisplay','Date (e.g. December 2026 / 15 November 2026 / TBA)'], ['type','Type (filter chip)'],
    ['category','Category (display)'], ['locationDisplay','Location'], ['venue','Venue'], ['footfall','Footfall'],
    ['format','Format'], ['partnershipCategories','Partnership Categories'], ['about','About'], ['remark','Remark'],
    ['eventFlyer','Presentation Deck URL (shows as the Open Presentation Deck button on the event page)'],
  ];
  // Slug lives outside EVENT_FIELDS: shown read-only + a separate rename input
  // so an accidental edit doesn't silently break the URL.
  const DB_KEY = {
    title:'title', type:'type', category:'category', dateDisplay:'date_display', locationDisplay:'location', venue:'venue',
    footfall:'footfall', format:'format', partnershipCategories:'partnership_categories', about:'about', remark:'remark',
    eventFlyer:'media_url',
  };
  const TITLE_KEYS = ['title','Title','Event','event','Artist','artist','Brand Name','Influencer Name'];
  const SUB_KEYS = ['category','Category','Type','status','Status','dateDisplay'];
  const SNIPPET_KEYS = ['summary','about','About','Context','previousBrandCollaboration','Result'];

  let current = 'event', rows = [], readOnly = true;
  const $ = (id) => document.getElementById(id);
  const token = () => localStorage.getItem('w47AdminToken') || '';
  function escHtml(s) { return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }

  SECTIONS.forEach((s) => {
    const b = document.createElement('button');
    b.textContent = TITLES[s]; b.dataset.section = s;
    b.onclick = () => { current = s; [...document.querySelectorAll('nav button')].forEach((x) => x.classList.toggle('active', x.dataset.section === s)); loadLatest(); };
    if (s === 'event') b.classList.add('active');
    $('tabs').appendChild(b);
  });

  function status(text, cls = '') { const s = $('status'); s.textContent = ''; const span = document.createElement('span'); span.className = cls; span.textContent = text; s.appendChild(span); }
  function pick(obj, keys) { for (const k of keys) { const v = obj[k]; if (typeof v === 'string' && v.trim()) return v; } return ''; }

  async function call(path, opts = {}) {
    const resp = await fetch(path, { ...opts, headers: { authorization: 'Bearer ' + token(), 'content-type': 'application/json', ...(opts.headers||{}) } });
    const data = await resp.json().catch(() => ({ ok:false, error:'Bad response' }));
    if (!resp.ok && !data.error) data.error = 'HTTP ' + resp.status;
    return data;
  }

  const SECTION_TO_DB = { event:'event', brand:'brand', artist:'artist', playbook:'playbook', influencer:'influencer', category:'category', activation:'activation' };
  const isDbSection = () => current in SECTION_TO_DB; // every tab is D1-backed now
  const isEventDb = () => current === 'event';

  function renderCards() {
    const grid = $('grid'); grid.innerHTML = '';
    $('addEvent').hidden = !isEventDb();
    $('count').textContent = rows.length ? rows.length + ' items' + (isDbSection() ? ' · from D1 (live master)' : ' · drag ≡ to reorder') : '';
    if (!rows.length) { grid.innerHTML = '<div class="muted">No rows. Load Latest first.</div>'; return; }
    rows.forEach((row, i) => {
      const card = document.createElement('article'); card.className = 'card'; card.draggable = !readOnly; card.dataset.index = i;
      const title = pick(row, TITLE_KEYS) || '(untitled)';
      const sub = [pick(row, SUB_KEYS), row._normalized && row._normalized.dateStatus].filter(Boolean).join(' · ');
      const snippet = pick(row, SNIPPET_KEYS);
      if (isEventDb()) {
        const flyer = row.eventFlyer || '';
        // r2: keys resolve to the public media base; build the URL here so
        // showcase uploads preview on the card like external URLs do.
        const r2Base = (typeof R2_BASE_FOR_CARDS !== 'undefined' && R2_BASE_FOR_CARDS) || '';
        const thumbUrl = /^r2:/.test(flyer) && r2Base ? r2Base + flyer.slice(3) : flyer;
        if (/^https?:/.test(thumbUrl)) {
          const img = document.createElement('img'); img.className = 'thumb'; img.loading = 'lazy'; img.src = thumbUrl; img.onerror = () => img.remove();
          card.appendChild(img);
        } else {
          const ph = document.createElement('div'); ph.className = 'thumb-placeholder'; ph.textContent = 'NO IMAGE'; card.appendChild(ph);
        }
        if (Number(row.is_hero) === 1) {
          const badge = document.createElement('span'); badge.className = 'hero-badge'; badge.textContent = '★ #' + (row.hero_rank ?? '?');
          card.appendChild(badge);
        }
        const handle = document.createElement('span'); handle.className = 'handle'; handle.title = 'Drag to reorder (saves to D1)'; handle.textContent = '≡'; card.appendChild(handle);
      } else if (isDbSection()) {
        card.innerHTML = '<span class="handle" title="Drag to reorder (saves to D1)">≡</span>';
      } else {
        card.innerHTML = '<span class="handle" title="Drag to reorder">≡</span>';
      }
      const h3 = document.createElement('h3'); h3.textContent = title; card.appendChild(h3);
      if (sub) { const m = document.createElement('div'); m.className = 'meta'; m.textContent = sub; card.appendChild(m); }
      if (snippet) { const s = document.createElement('div'); s.className = 'snippet'; s.textContent = snippet; card.appendChild(s); }
      const actions = document.createElement('div'); actions.className = 'actions';
      const open = document.createElement('button'); open.textContent = 'Open';
      open.onclick = () => openEditor(i);
      actions.appendChild(open);
      if (isEventDb()) {
        const edit = document.createElement('button'); edit.className = 'ghost'; edit.textContent = 'Edit';
        edit.onclick = () => openDbEditor(i);
        actions.appendChild(edit);
        const del = document.createElement('button'); del.className = 'ghost danger'; del.textContent = 'Hide';
        del.onclick = () => deleteDbEvent(i);
        actions.appendChild(del);
      } else if (isDbSection()) {
        const edit = document.createElement('button'); edit.className = 'ghost'; edit.textContent = 'Edit';
        edit.onclick = () => openContentEditor(i);
        actions.appendChild(edit);
        const del = document.createElement('button'); del.className = 'ghost danger'; del.textContent = 'Hide';
        del.onclick = () => deleteContentRow(i);
        actions.appendChild(del);
      } else if (!readOnly) {
        const edit = document.createElement('button'); edit.className = 'ghost'; edit.textContent = 'Edit';
        edit.onclick = () => openEditor(i, true);
        actions.appendChild(edit);
      }
      card.appendChild(actions);
      wireDrag(card);
      grid.appendChild(card);
    });
    if (isEventDb()) {
      const hint = document.createElement('div'); hint.className = 'muted'; hint.style.gridColumn = '1/-1';
      hint.textContent = 'Events live in D1 (the site master). Edits appear on the site within seconds via live rendering — no publish needed. Drag cards to set display order (saves immediately).';
      grid.appendChild(hint);
    }
  }

  // Content-row editor (Brand/Artist/Playbook/Influencer/Category/Activation):
  // edits every string scalar of the stored row via PATCH /api/db/content.
  async function openContentEditor(i) {
    const row = rows[i]; if (!row) return;
    $('editdlg').dataset.index = i;
    $('dlgTitle').textContent = pick(row, TITLE_KEYS) || '(untitled)';
    $('dlgSub').textContent = TITLES[current] + ' · D1 MASTER · EDIT';
    $('dlgSave').textContent = 'Save to D1';
    const wrap = $('dlgFields'); wrap.innerHTML = '';
    $('dlgSave').dataset.mode = 'content';
    $('dlgSave').dataset.slug = pick(row, ['slug', 'Slug']) || '';
    $('dlgSave').hidden = false;
    // Activation rows: the Category field MUST be one of the real portfolio
    // categories (free-typing a typo breaks the category feed). Load the
    // category list from D1 and render a dropdown instead of a text input.
    let categoryNames = null;
    if (current === 'activation') {
      try {
        const cats = await call('/api/db/content?section=category');
        if (cats.ok) categoryNames = cats.rows.map((r) => r.Category).filter(Boolean);
      } catch { /* fall through to plain text field */ }
    }
    Object.entries(row).forEach(([key, value]) => {
      if (typeof value === 'object' && value !== null) return; // arrays (tags etc.) edited via full-row JSON later if needed
      if (key === 'rowId' || key === 'order_index') return; // internals, never editable
      const v = value === null || value === undefined ? '' : String(value);
      const field = document.createElement('div');
      const long = v.length > 90;
      field.className = 'field' + (long ? ' wide' : '');
      const label = document.createElement('label'); label.textContent = FIELD_LABELS[key] || key; field.appendChild(label);
      let input;
      if (key === 'Category' && categoryNames && categoryNames.length) {
        input = document.createElement('select');
        const blank = document.createElement('option'); blank.value = ''; blank.textContent = v ? '' : '— select a category —'; input.appendChild(blank);
        // keep the current value selectable even if the categories list lacks it
        const names = categoryNames.includes(v) ? categoryNames : [v, ...categoryNames];
        names.forEach((name) => {
          const opt = document.createElement('option'); opt.value = name; opt.textContent = name;
          if (name === v) opt.selected = true;
          input.appendChild(opt);
        });
        if (!v) input.required = true;
      } else {
        input = long ? document.createElement('textarea') : document.createElement('input');
        input.value = v;
      }
      input.dataset.contentfield = key;
      field.appendChild(input);
      wrap.appendChild(field);
    });
    $('editdlg').showModal();
  }

  async function deleteContentRow(i) {
    const row = rows[i]; if (!row) return;
    const slug = pick(row, ['slug', 'Slug']);
    if (!slug) { status('Row has no slug — cannot hide.', 'err'); return; }
    if (!confirm('Hide "' + (pick(row, TITLE_KEYS) || slug) + '" from the site? It stays in D1 and can be restored.')) return;
    const res = await call('/api/db/content/' + current + '/' + encodeURIComponent(slug), { method:'DELETE' });
    if (res.ok) { status('✓ Hidden — the live site updates within seconds.', 'ok'); loadLatest(); }
    else status('✗ ' + (res.error || 'Delete failed'), 'err');
  }

  function openDbEditor(i) {
    const row = rows[i]; if (!row) return;
    $('editdlg').dataset.index = i; // the shared save handler resolves rows[] from this
    $('dlgTitle').textContent = pick(row, TITLE_KEYS) || '(untitled)';
    $('dlgSub').textContent = 'EVENT · D1 MASTER · EDIT';
    $('dlgSave').textContent = 'Save to D1';
    const wrap = $('dlgFields'); wrap.innerHTML = '';
    $('dlgSave').dataset.mode = 'db';
    $('dlgSave').dataset.slug = row.slug || '';
    $('dlgSave').hidden = false;
    // URL slug: shown read-only + an explicit "Change URL (slug)" input that is
    // validated + applied as a redirect-preserving rename.
    const slugField = document.createElement('div');
    slugField.className = 'field';
    const slugLab = document.createElement('label'); slugLab.textContent = 'URL slug (public URL /events/…)'; slugField.appendChild(slugLab);
    const slugInput = document.createElement('input');
    slugInput.value = row.slug || '';
    slugInput.readOnly = true;
    slugField.appendChild(slugInput);
    const renameLab = document.createElement('label'); renameLab.textContent = 'Change URL slug (optional — old links auto-redirect)'; renameLab.className = 'muted'; slugField.appendChild(renameLab);
    const renameInput = document.createElement('input');
    renameInput.placeholder = 'new-url-slug (lowercase, dashes)';
    renameInput.dataset.dbslug = '1';
    slugField.appendChild(renameInput);
    wrap.appendChild(slugField);
    EVENT_FIELDS.forEach(([key, label]) => {
      const v = row[key] ?? '';
      const field = document.createElement('div');
      const long = key === 'about' || key === 'partnershipCategories' || (typeof v === 'string' && v.length > 90);
      field.className = 'field' + (long ? ' wide' : '');
      const lab = document.createElement('label'); lab.textContent = label; field.appendChild(lab);
      const input = long ? document.createElement('textarea') : document.createElement('input');
      input.value = v;
      input.dataset.dbfield = key;
      field.appendChild(input);
      wrap.appendChild(field);
    });
    // Hero showcase controls (checkbox + numeric rank, unique in D1 → 409
    // names the conflicting event).
    const heroField = document.createElement('div'); heroField.className = 'field';
    const heroLab = document.createElement('label'); heroLab.className = 'cursor-pointer';
    const heroCheck = document.createElement('input'); heroCheck.type = 'checkbox'; heroCheck.checked = Number(row.is_hero) === 1; heroCheck.style.marginRight = '8px';
    heroLab.appendChild(heroCheck); heroLab.appendChild(document.createTextNode('Show in homepage Showcase (hero)'));
    heroField.appendChild(heroLab);
    const heroRankInput = document.createElement('input');
    heroRankInput.type = 'number'; heroRankInput.min = '1'; heroRankInput.placeholder = 'Position (1, 2, 3…)';
    heroRankInput.value = row.hero_rank ?? '';
    const heroWrap = document.createElement('div'); heroWrap.className = 'muted';
    heroWrap.textContent = 'Position in the showcase. Leave empty to auto-assign the next free slot. Two live events can never share one — conflicts return the event holding it.';
    heroField.appendChild(heroRankInput); heroField.appendChild(heroWrap);
    heroCheck.dataset.dbheroCheck = '1';
    heroRankInput.dataset.dbheroRank = '1';
    wrap.appendChild(heroField);

    // Custom links editor (up to 5 title+URL pairs). Rows are plain inputs;
    // the save handler serializes them to the links JSON column.
    const linksField = document.createElement('div'); linksField.className = 'field wide';
    const linksLab = document.createElement('label'); linksLab.textContent = 'CUSTOM LINKS (max 5 — Instagram, Website, Venue, Deck…)'; linksField.appendChild(linksLab);
    const currentLinks = Array.isArray(row.links) ? row.links : [];
    const linksWrap = document.createElement('div');
    function addLinkRow(titleVal, urlVal) {
      const linkRow = document.createElement('div'); linkRow.className = 'link-row'; linkRow.style.display = 'flex'; linkRow.style.gap = '6px'; linkRow.style.marginTop = '6px';
      const titleIn = document.createElement('input'); titleIn.placeholder = 'Title (e.g. Instagram)'; titleIn.value = titleVal || ''; titleIn.dataset.linkTitle = '1'; titleIn.style.flex = '2';
      const urlIn = document.createElement('input'); urlIn.placeholder = 'https://…'; urlIn.value = urlVal || ''; urlIn.dataset.linkUrl = '1'; urlIn.style.flex = '3';
      const removeBtn = document.createElement('button'); removeBtn.type = 'button'; removeBtn.className = 'ghost'; removeBtn.textContent = '×'; removeBtn.title = 'Remove link';
      removeBtn.onclick = () => linkRow.remove();
      linkRow.appendChild(titleIn); linkRow.appendChild(urlIn); linkRow.appendChild(removeBtn);
      linksWrap.appendChild(linkRow);
    }
    currentLinks.forEach((l) => addLinkRow(l.title, l.url));
    if (currentLinks.length === 0) addLinkRow('', '');
    const addLinkBtn = document.createElement('button'); addLinkBtn.type = 'button'; addLinkBtn.className = 'ghost'; addLinkBtn.textContent = '+ Add link';
    addLinkBtn.onclick = () => { if (linksWrap.querySelectorAll('.link-row').length < 5) addLinkRow('', ''); };
    linksField.appendChild(linksWrap); linksField.appendChild(addLinkBtn);
    wrap.appendChild(linksField);

    const mediaField = document.createElement('div'); mediaField.className = 'field wide';
    const mediaLabel = document.createElement('label'); mediaLabel.textContent = 'EVENT IMAGE (R2 UPLOAD — SHOWN IN SHOWCASE + DETAIL COVER)'; mediaField.appendChild(mediaLabel);
    const current0 = document.createElement('div'); current0.className = 'muted';
    current0.textContent = row.eventFlyer ? 'Current: ' + (row.eventFlyer.length > 90 ? row.eventFlyer.slice(0, 90) + '…' : row.eventFlyer) : 'No image set.';
    mediaField.appendChild(current0);
    const dz = document.createElement('div'); dz.id = 'dropzone'; dz.textContent = 'Click or drop an image (jpg/png/webp, ≤ 25 MB)';
    const fileInput = document.createElement('input'); fileInput.type = 'file'; fileInput.accept = 'image/*';
    dz.appendChild(fileInput);
    const mediaStatus = document.createElement('div'); mediaStatus.id = 'mediaStatus';
    dz.onclick = () => fileInput.click();
    fileInput.onchange = () => uploadEventImage(fileInput.files[0], row.slug, mediaStatus);
    wireDrop(dz, (file) => uploadEventImage(file, row.slug, mediaStatus));
    mediaField.appendChild(dz); mediaField.appendChild(mediaStatus);
    wrap.appendChild(mediaField);
    $('editdlg').showModal();
  }

  function wireDrop(el, onFile) {
    ['dragover','dragenter'].forEach((t) => el.addEventListener(t, (e) => { e.preventDefault(); el.classList.add('dragover'); }));
    ['dragleave','drop'].forEach((t) => el.addEventListener(t, (e) => { e.preventDefault(); el.classList.remove('dragover'); }));
    el.addEventListener('drop', (e) => { const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) onFile(f); });
  }

  async function uploadEventImage(file, slug, statusEl) {
    if (!file) return;
    if (!/^image\\\//.test(file.type)) { statusEl.innerHTML = '<span class="err">Only images are accepted here.</span>'; return; }
    if (file.size > 25 * 1024 * 1024) { statusEl.innerHTML = '<span class="err">Too large (25 MB cap).</span>'; return; }
    statusEl.textContent = 'Uploading ' + file.name + '…';
    try {
      const resp = await fetch('/api/media?slug=' + encodeURIComponent(slug) + '&filename=' + encodeURIComponent(file.name) + '&kind=events', { method:'POST', headers: { authorization:'Bearer ' + token(), 'content-type': file.type }, body: file });
      const data = await resp.json().catch(() => ({ ok:false, error:'Bad response (HTTP ' + resp.status + ')' }));
      if (!data.ok) { statusEl.innerHTML = '<span class="err">✗ ' + escHtml(data.error || 'Upload failed') + '</span>'; return; }
      statusEl.innerHTML = '<span class="ok">✓ Stored in R2 and linked to this event (key: ' + escHtml(data.key) + '). Live on the site within seconds.</span>';
    } catch (e) {
      statusEl.innerHTML = '<span class="err">✗ ' + e.message + '</span>';
    }
  }

  async function deleteDbEvent(i) {
    const row = rows[i]; if (!row || !row.slug) return;
    if (!confirm('Hide "' + (row.title || row.slug) + '" from the site? It stays in D1 and can be restored — the change is live immediately.')) return;
    const res = await call('/api/db/events/' + encodeURIComponent(row.slug), { method:'DELETE' });
      if (res.ok) { status('✓ Hidden. The live site updates within seconds.', 'ok'); loadLatest(); }
    else status('✗ ' + (res.error || 'Delete failed'), 'err');
  }

  function openEditor(i, editMode = false) {
    const row = rows[i]; if (!row) return;
    $('editdlg').dataset.index = i;
    $('dlgTitle').textContent = pick(row, TITLE_KEYS) || '(untitled)';
    $('dlgSub').textContent = TITLES[current] + ' · item ' + (i+1) + (readOnly ? ' · read-only' : ' · editable');
    const wrap = $('dlgFields'); wrap.innerHTML = '';
    Object.entries(row).forEach(([key, value]) => {
      const v = value === null || value === undefined ? '' : (typeof value === 'object' ? JSON.stringify(value, null, 1) : String(value));
      const field = document.createElement('div');
      const long = v.length > 90 || key === 'summary' || key === 'about';
      field.className = 'field' + (long ? ' wide' : '');
      const label = document.createElement('label'); label.textContent = FIELD_LABELS[key] || key; field.appendChild(label);
      const input = long ? document.createElement('textarea') : document.createElement('input');
      input.value = v;
      if (readOnly || !editMode) input.readOnly = true; else input.dataset.field = key;
      field.appendChild(input);
      wrap.appendChild(field);
    });
    $('dlgSave').hidden = readOnly || !editMode;
    $('editdlg').showModal();
  }

  $('dlgClose').onclick = () => $('editdlg').close();
  $('dlgSave').onclick = async () => {
    const row = rows[$('editdlg').dataset.index]; if (!row) return;
    if ($('dlgSave').dataset.mode === 'db') {
      const updates = {};
      document.querySelectorAll('#dlgFields [data-dbfield]').forEach((el) => {
        const key = el.dataset.dbfield;
        if (el.value !== String(row[key] ?? '')) updates[DB_KEY[key] || key] = el.value;
      });
      // Hero showcase: checkbox + position. Empty position + checked = auto-
      // assign; unchecking releases the slot (server clears hero_rank).
      const heroCheck = document.querySelector('#dlgFields [data-dbhero-check]');
      const heroRank = document.querySelector('#dlgFields [data-dbhero-rank]');
      if (heroCheck) {
        const wantedHero = heroCheck.checked ? 1 : 0;
        if (wantedHero !== Number(row.is_hero ?? 0)) updates.is_hero = wantedHero;
        if (heroCheck.checked) {
          const rankVal = heroRank && heroRank.value.trim();
          const currentRank = row.hero_rank ?? null;
          const wantedRank = rankVal ? Number(rankVal) : null; // null → auto-assign
          if (wantedRank !== null ? wantedRank !== currentRank : Boolean(currentRank)) {
            updates.hero_rank = wantedRank; // null is allowed (auto-assign)
          }
        }
      }
      // Custom links: collect the non-empty editor rows into the links array.
      const linkRows = [...document.querySelectorAll('#dlgFields .link-row')];
      if (linkRows.length) {
        const collected = linkRows
          .map((row2) => ({
            title: (row2.querySelector('[data-link-title]') || {}).value || '',
            url: (row2.querySelector('[data-link-url]') || {}).value || '',
          }))
          .filter((l) => l.title.trim() && l.url.trim());
        const currentList = Array.isArray(row.links) ? row.links : [];
        const changed = collected.length !== currentList.length
          || collected.some((l, idx) => l.title !== currentList[idx]?.title || l.url !== currentList[idx]?.url);
        if (changed) updates.links = collected;
      }
      // Optional slug rename (validated server-side; old URL auto-redirects)
      const renameEl = document.querySelector('#dlgFields [data-dbslug]');
      if (renameEl && renameEl.value.trim() && renameEl.value.trim() !== row.slug) {
        updates.new_slug = renameEl.value.trim();
      }
      if (!Object.keys(updates).length) { $('editdlg').close(); return; }
      const isRename = Boolean(updates.new_slug);
      $('dlgSave').disabled = true; status('Saving to D1…');
      const res = await call('/api/db/events/' + encodeURIComponent($('dlgSave').dataset.slug), { method:'PATCH', body: JSON.stringify(updates) });
      $('dlgSave').disabled = false;
      if (res.ok) {
        $('editdlg').close();
        status(res.renamed
          ? '✓ Slug renamed → /events/' + res.slug + '/ — old links now redirect there automatically.'
          : '✓ Saved in D1 — live on the site within seconds.', 'ok');
        loadLatest();
      } else status('✗ ' + (res.error || 'Save failed'), 'err');
      return;
    }
    if ($('dlgSave').dataset.mode === 'content') {
      const updates = {};
      document.querySelectorAll('#dlgFields [data-contentfield]').forEach((el) => {
        const key = el.dataset.contentfield;
        if (el.value !== String(row[key] ?? '')) updates[key] = el.value;
      });
      if (!Object.keys(updates).length) { $('editdlg').close(); return; }
      $('dlgSave').disabled = true; status('Saving to D1…');
      const slug = $('dlgSave').dataset.slug;
      const res = await call('/api/db/content/' + current + '/' + encodeURIComponent(slug), { method:'PATCH', body: JSON.stringify({ fields: updates }) });
      $('dlgSave').disabled = false;
      if (res.ok) { $('editdlg').close(); status('✓ Saved in D1 — live on the site within seconds.', 'ok'); loadLatest(); }
      else status('✗ ' + (res.error || 'Save failed'), 'err');
      return;
    }
    // legacy sheet edit path (sections without D1 rows — rare; sheet fallback)
    const updates = {};
    document.querySelectorAll('#dlgFields [data-field]').forEach((el) => {
      if (el.value !== String(row[el.dataset.field] ?? '')) updates[el.dataset.field] = el.value;
    });
    if (!Object.keys(updates).length) { $('editdlg').close(); return; }
    $('dlgSave').disabled = true; status('Writing ' + Object.keys(updates).length + ' field(s) to sheet…');
    const slug = row.slug || row.rowId || pick(row, TITLE_KEYS);
    let firstError = '';
    for (const [columnHeader, value] of Object.entries(updates)) {
      const res = await call('/api/edit', { method:'POST', body: JSON.stringify({ section: current, slug, columnHeader, value }) });
      if (!res.ok) { firstError = firstError || (columnHeader + ': ' + (res.error || 'failed')); }
    }
    $('dlgSave').disabled = false;
    if (firstError) status('✗ ' + firstError, 'err');
    else { $('editdlg').close(); status('✓ Written to sheet — Load Latest to refresh.', 'ok'); loadLatest(); }
  };

  $('addEvent').onclick = async () => {
    const title = prompt('New event title:');
    if (!title || !title.trim()) return;
    status('Creating event in D1…');
    const res = await call('/api/db/events', { method:'POST', body: JSON.stringify({ title: title.trim() }) });
    if (res.ok) { status('✓ Created "' + title.trim() + '" (slug: ' + res.slug + '). Live on the site in seconds.', 'ok'); loadLatest(); }
    else status('✗ ' + (res.error || 'Create failed'), 'err');
  };

  function wireDrag(card) {
    card.addEventListener('dragstart', (e) => { card.classList.add('dragging'); e.dataTransfer.setData('text/plain', card.dataset.index); });
    card.addEventListener('dragend', () => { card.classList.remove('dragging'); document.querySelectorAll('.card.drop-target').forEach((c) => c.classList.remove('drop-target')); });
    card.addEventListener('dragover', (e) => { e.preventDefault(); card.classList.add('drop-target'); });
    card.addEventListener('dragleave', () => card.classList.remove('drop-target'));
    card.addEventListener('drop', async (e) => {
      e.preventDefault(); card.classList.remove('drop-target');
      const from = Number(e.dataTransfer.getData('text/plain'));
      const to = Number(card.dataset.index);
      if (Number.isNaN(from) || from === to) return;
      const [moved] = rows.splice(from, 1); rows.splice(to, 0, moved);
      renderCards();
      if (isEventDb()) {
        // Persist the new order straight to D1 (order_index per slug).
        status('Saving new order to D1…');
        const res = await call('/api/db/events-reorder', { method: 'POST', body: JSON.stringify({ slugs: rows.map((r) => r.slug) }) });
        if (res.ok) status('✓ Order saved — live list updates on the site within seconds.', 'ok');
        else { status('✗ ' + (res.error || 'Reorder failed'), 'err'); loadLatest(); }
        return;
      }
      if (isDbSection()) {
        status('Saving new order to D1…');
        const res = await call('/api/db/content-reorder', { method: 'POST', body: JSON.stringify({ section: current, slugs: rows.map((r) => pick(r, ['slug', 'Slug', 'rowId'])) }) });
        if (res.ok) status('✓ Order saved — live list updates on the site within seconds.', 'ok');
        else { status('✗ ' + (res.error || 'Reorder failed'), 'err'); loadLatest(); }
        return;
      }
      status('Order changed locally only.', 'warn');
    });
  }

  async function loadLatest() {
    $('load').disabled = true; status('Loading ' + TITLES[current] + (isEventDb() ? ' from D1…' : ' from D1 (content master)…'));
    let res;
    if (isEventDb()) {
      res = await call('/api/db/events');
      if (res.ok) { rows = res.events; $('load').disabled = false; renderCards(); status('✓ ' + res.count + ' events — D1 master', 'ok'); return; }
      status('D1 load failed (' + (res.error || 'unknown') + ') — falling back to sheet preview.');
      res = await call('/api/preview?section=event');
    } else if (isDbSection()) {
      res = await call('/api/db/content?section=' + current);
      if (res.ok) { rows = res.rows; readOnly = false; $('load').disabled = false; renderCards(); showWarnings(res.warnings); status('✓ ' + res.count + ' items — D1 content master (fully editable)', 'ok'); return; }
      status('D1 content load failed (' + (res.error || 'unknown') + ') — falling back to sheet preview.');
      res = await call('/api/preview?section=' + current);
    } else {
      res = await call('/api/preview?section=' + current);
    }
    $('load').disabled = false;
    if (!res.ok) { status('✗ ' + (res.error || 'Load failed'), 'err'); return; }
    rows = res.rows;
    showWarnings(res.warnings); renderCards();
    status('✓ ' + res.count + ' items — live preview' + (readOnly ? ' (read-only)' : ''), 'ok');
  }

  function showWarnings(list) { $('warnwrap').hidden = !list || !list.length; $('warnings').textContent = (list || []).join('\\n'); }

  $('validate').onclick = async () => {
    status('Validating ' + TITLES[current] + '…');
    const res = await call('/api/validate?section=' + current);
    if (res.ok === false && res.error) { status('✗ ' + res.error, 'err'); return; }
    if (res.duplicateSlugs && res.duplicateSlugs.length) status('✗ duplicate slugs: ' + res.duplicateSlugs.join(', '), 'err');
    else if (res.nearDuplicates && res.nearDuplicates.length) {
      const groups = res.nearDuplicates.map((g) => g.slugs.join(' ≈ ')).join(' | ');
      status('⚠ ' + res.nearDuplicates.length + ' likely duplicate group(s): ' + groups, 'warn');
    }
    else status('✓ valid — ' + res.count + ' items' + (res.warnings && res.warnings.length ? ' · ' + res.warnings.length + ' warning(s)' : ''), 'ok');
    showWarnings(res.warnings);
  };

  $('save').onclick = async () => {
    // SAVE = LIVE: mirror current section data into D1. The live renderers
    // deliver it to the site on the visitor's next refresh. No GitHub, no build.
    $('save').disabled = true; status('Saving — updating live data…');
    const res = await call('/api/save', { method:'POST', body: JSON.stringify({ sections: ['events','collaboration','portfolio'] }) });
    $('save').disabled = false;
    if (res.ok) status('✓ Saved — live on the site now. (' + (res.mirrored||[]).join(', ') + ')' + (res.warnings && res.warnings.length ? ' · warnings present, see Validate.' : ''), 'ok');
    else status('✗ ' + (res.error || 'Save failed'), 'err');
  };

  $('archive').onclick = async () => {
    if (!confirm('Backup / Sync Archive commits the generated JSON to GitHub (repo archive + deploy pipeline). The live site does NOT depend on this. Continue?')) return;
    $('archive').disabled = true; status('Archiving to GitHub…');
    const res = await call('/api/archive', { method:'POST', body: JSON.stringify({ sections: ['events','collaboration','portfolio'] }) });
    $('archive').disabled = false;
    if (res.ok && res.dryRun) status('✓ DRY RUN — would write: ' + (res.wouldWrite||[]).join(', '), 'ok');
    else if (res.ok) status('✓ archived: ' + (res.committed||[]).join(', ') + (res.dispatched ? ' · deploy dispatched' : res.warning ? ' · ' + res.warning : ''), 'ok');
    else status('✗ ' + (res.error || 'Archive failed') + (res.note ? ' · ' + res.note : ''), 'err');
  };

  (async () => {
    $('token').value = token();
    $('token').addEventListener('change', () => localStorage.setItem('w47AdminToken', $('token').value.trim()));
    // Probe edit availability to set the read-only banner.
    try {
      const res = await fetch('/api/preview?section=event', { headers: { authorization: 'Bearer ' + token() } });
      if (res.status === 401) { status('Paste your ADMIN_TOKEN, then Load Latest.', 'warn'); return; }
      // D1 events are fully editable regardless of sheet credentials; the
      // banner only describes the sheet-preview sections now.
      const dbProbe = await fetch('/api/db/events', { headers: { authorization:'Bearer ' + token() } });
      const editGate = await fetch('/api/edit', { method:'POST', headers: { authorization:'Bearer ' + token(), 'content-type':'application/json' }, body: JSON.stringify({ section:'event', slug:'__probe__', columnHeader:'About', value:'' }) });
      readOnly = editGate.status === 409;
      $('modeBanner').hidden = dbProbe.ok ? readOnly : false;
    } catch {}
    await loadLatest();
  })();
</script>
</body>
</html>`;
}
