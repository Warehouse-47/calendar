/**
 * Admin dashboard HTML (served at /admin).
 *
 * UX model (owner-directed): CARD BOXES per entry (not a spreadsheet grid),
 * a popup modal for viewing/editing a record's fields, and drag handles for
 * sequencing. Until sheet credentials exist the UI is a rich READ-ONLY
 * preview + validator.
 */
export function adminHtml() {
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
  details.warncard { margin:8px 0 12px; }
  details.warncard summary { cursor:pointer; color:var(--dim); font-size:11px; }
  details.warncard pre { background:#050505; border:1px solid var(--line); padding:10px; overflow:auto; max-height:220px; font-size:11px; }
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
  <div class="banner" id="modeBanner" hidden>READ-ONLY PREVIEW — sheet credentials (GOOGLE_SERVICE_ACCOUNT_JSON) are not configured yet, so editing/sequencing is disabled. Everything else works.</div>
  <div class="bar">
    <button id="load">Load Latest</button>
    <button id="validate" class="ghost">Validate</button>
    <button id="publish" class="ghost">Publish → Site</button>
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
    <button type="button" id="dlgSave" hidden>Write to Sheet</button>
  </div>
</dialog>
<script>
  const SECTIONS = ['event','brand','artist','playbook','influencer','category','activation'];
  const TITLES = { event:'Events', brand:'Brand Collabs', artist:'Artists', playbook:'Playbooks', influencer:'Influencers', category:'Portfolio Categories', activation:'Portfolio Activations' };
  const FIELD_LABELS = { slug:'Slug', rowId:'Row ID', title:'Title', summary:'Summary', category:'Category', status:'Status', location:'Location', dateDisplay:'Date', venue:'Venue', footfall:'Footfall', format:'Format', partnershipCategories:'Partnership Categories', about:'About', remark:'Remark', eventFlyer:'Flyer', instagramFollower:'IG Followers', instagramLink:'Instagram', otherLink:'Other Link', deckLink:'Deck', brandLink:'Link', previousBrandCollaboration:'Previous Brands', executionCount:'Executions', PresentationURL:'Presentation', ImageURL:'Image', Result:'Result', Engagement:'Engagement', Audience:'Audience', Cost:'Cost', Type:'Type', Date:'Date', Title:'Title', Category:'Category', Context:'Context', Status:'Status' };
  const TITLE_KEYS = ['title','Title','Event','event','Artist','artist','Brand Name','Influencer Name'];
  const SUB_KEYS = ['category','Category','Type','status','Status','dateDisplay'];
  const SNIPPET_KEYS = ['summary','about','About','Context','previousBrandCollaboration','Result'];

  let current = 'event', rows = [], readOnly = true;
  const $ = (id) => document.getElementById(id);
  const token = () => localStorage.getItem('w47AdminToken') || '';

  SECTIONS.forEach((s) => {
    const b = document.createElement('button');
    b.textContent = TITLES[s]; b.dataset.section = s;
    b.onclick = () => { current = s; [...document.querySelectorAll('nav button')].forEach((x) => x.classList.toggle('active', x.dataset.section === s)); loadLatest(); };
    if (s === 'event') b.classList.add('active');
    $('tabs').appendChild(b);
  });

  function status(text, cls = '') { $('status').innerHTML = '<span class="' + cls + '">' + text + '</span>'; }
  function pick(obj, keys) { for (const k of keys) { const v = obj[k]; if (typeof v === 'string' && v.trim()) return v; } return ''; }

  async function call(path, opts = {}) {
    const resp = await fetch(path, { ...opts, headers: { authorization: 'Bearer ' + token(), 'content-type': 'application/json', ...(opts.headers||{}) } });
    const data = await resp.json().catch(() => ({ ok:false, error:'Bad response' }));
    if (!resp.ok && !data.error) data.error = 'HTTP ' + resp.status;
    return data;
  }

  function renderCards() {
    const grid = $('grid'); grid.innerHTML = '';
    $('count').textContent = rows.length ? rows.length + ' items · drag ≡ to reorder' : '';
    if (!rows.length) { grid.innerHTML = '<div class="muted">No rows. Load Latest first.</div>'; return; }
    rows.forEach((row, i) => {
      const card = document.createElement('article'); card.className = 'card'; card.draggable = !readOnly; card.dataset.index = i;
      const title = pick(row, TITLE_KEYS) || '(untitled)';
      const sub = [pick(row, SUB_KEYS), row._normalized && row._normalized.dateStatus].filter(Boolean).join(' · ');
      const snippet = pick(row, SNIPPET_KEYS);
      card.innerHTML = '<span class="handle" title="Drag to reorder">≡</span>';
      const h3 = document.createElement('h3'); h3.textContent = title; card.appendChild(h3);
      if (sub) { const m = document.createElement('div'); m.className = 'meta'; m.textContent = sub; card.appendChild(m); }
      if (snippet) { const s = document.createElement('div'); s.className = 'snippet'; s.textContent = snippet; card.appendChild(s); }
      const actions = document.createElement('div'); actions.className = 'actions';
      const open = document.createElement('button'); open.textContent = 'Open';
      open.onclick = () => openEditor(i);
      actions.appendChild(open);
      if (!readOnly) {
        const edit = document.createElement('button'); edit.className = 'ghost'; edit.textContent = 'Edit';
        edit.onclick = () => openEditor(i, true);
        actions.appendChild(edit);
      }
      card.appendChild(actions);
      wireDrag(card);
      grid.appendChild(card);
    });
  }

  function openEditor(i, editMode = false) {
    const row = rows[i]; if (!row) return;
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

  function wireDrag(card) {
    card.addEventListener('dragstart', (e) => { card.classList.add('dragging'); e.dataTransfer.setData('text/plain', card.dataset.index); });
    card.addEventListener('dragend', () => { card.classList.remove('dragging'); document.querySelectorAll('.card.drop-target').forEach((c) => c.classList.remove('drop-target')); });
    card.addEventListener('dragover', (e) => { e.preventDefault(); card.classList.add('drop-target'); });
    card.addEventListener('dragleave', () => card.classList.remove('drop-target'));
    card.addEventListener('drop', (e) => {
      e.preventDefault(); card.classList.remove('drop-target');
      const from = Number(e.dataTransfer.getData('text/plain'));
      const to = Number(card.dataset.index);
      if (Number.isNaN(from) || from === to) return;
      const [moved] = rows.splice(from, 1); rows.splice(to, 0, moved);
      renderCards();
      status('Order changed locally. Order lives in sheet column "Order" — publish after saving via popups (sequencing write-back lands with sheet creds).', 'warn');
    });
  }

  async function loadLatest() {
    $('load').disabled = true; status('Loading ' + TITLES[current] + ' from the live sheet…');
    const res = await call('/api/preview?section=' + current);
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
    else status('✓ valid — ' + res.count + ' items' + (res.warnings && res.warnings.length ? ' · ' + res.warnings.length + ' warning(s)' : ''), 'ok');
    showWarnings(res.warnings);
  };

  $('publish').onclick = async () => {
    if (!confirm('Publish writes the generated JSON to GitHub and deploys the site. Continue?')) return;
    $('publish').disabled = true; status('Publishing…');
    const res = await call('/api/publish', { method:'POST', body: JSON.stringify({ sections: ['events','collaboration','portfolio'] }) });
    $('publish').disabled = false;
    if (res.ok && res.dryRun) status('✓ DRY RUN — would write: ' + (res.wouldWrite||[]).join(', '), 'ok');
    else if (res.ok) status('✓ published: ' + (res.committed||[]).join(', ') + (res.dispatched ? ' · deploy dispatched' : res.warning ? ' · ' + res.warning : ''), 'ok');
    else status('✗ ' + (res.error || 'Publish failed'), 'err');
  };

  (async () => {
    $('token').value = token();
    $('token').addEventListener('change', () => localStorage.setItem('w47AdminToken', $('token').value.trim()));
    // Probe edit availability to set the read-only banner.
    try {
      const res = await fetch('/api/preview?section=event', { headers: { authorization: 'Bearer ' + token() } });
      if (res.status === 401) { status('Paste your ADMIN_TOKEN, then Load Latest.', 'warn'); return; }
      const editGate = await fetch('/api/edit', { method:'POST', headers: { authorization:'Bearer ' + token(), 'content-type':'application/json' }, body: JSON.stringify({ section:'event', slug:'__probe__', columnHeader:'About', value:'' }) });
      readOnly = editGate.status === 409;
      $('modeBanner').hidden = !readOnly;
    } catch {}
    await loadLatest();
  })();
</script>
</body>
</html>`;
}
