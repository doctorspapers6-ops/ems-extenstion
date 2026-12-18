
'use strict';

const COLUMNS = ['Lien Reservation Number', 'EAMS Case Number', 'Lien Filed Date', 'DOI',
  'Next Hearing Date', 'Lien Amount', 'Lien Fee Status', 'Lien Fee Payment Date',
  'Injured Worker Name', 'Lien Claimant Name', 'DWC Proceeding Status'];
const ORDER = ['Searched', 'Lien Reservation Number', 'EAMS Case Number', 'DOI', 'Employer',
  'Assigned Judge', 'Body Part 1', 'Body Part 2', 'DWC Proceeding Status', 'Case Location',
  'Injured Worker Name', , 'Lien Claimant Name', 'Lien Filed Date', 'Lien Amount',
  'Lien Fee Status', 'Lien Fee Payment Date'];
const DETAIL_URL = 'https://eams.dwc.ca.gov/WebEnhancement/CaseDetailFinder?arrayIndex=0&startIndex=0';
const CACHE_VERSION = 4;   // badla taake purane khali cases dobara fetch hon
const EAMS_URL = 'https://eams.dwc.ca.gov/WebEnhancement/RequesterInformationCaptureScreen.jsp?logout=out';

const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const S = { history: [], cases: {}, status: [], failures: [], running: false };
let CTX = null;
let EXEC_ERR = '';

/* =====================================================================
   EAMS page ke andar chalne wale functions (self-contained hone chahiye)
   ===================================================================== */
function pgState() {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const body = (document.body && document.body.innerText) || '';
  const low = body.toLowerCase();
  let best = [];
  for (const t of document.querySelectorAll('table')) {
    const rows = Array.from(t.querySelectorAll('tbody tr'))
      .filter(tr => !tr.querySelector('table'))
      .map(tr => Array.from(tr.children).filter(c => c.tagName === 'TD').map(td => clean(td.innerText)))
      .filter(r => r.length >= 8);
    if (rows.length > best.length) best = rows;
  }
  return {
    ready: document.readyState === 'complete',
    mark: !!window.__eamsMark,
    results: low.includes('lien search results'),
    detail: low.includes('case detail information') || low.includes('general case information'),
    fullDetail: low.includes('case detail information'),
    viewCases: Array.from(document.querySelectorAll('a')).some(a => /view cases/i.test(a.innerText)),
    lienForm: low.includes('lien search criteria'),
    caseForm: low.includes('case search criteria'),
    dead: low.includes('requester information capture') || low.includes('session has ended') || low.includes('session expired'),
    noRes: /no data available in table|showing 0 to 0 of 0|no records found|no matching|no results|not found/.test(low),
    rows: best,
    url: location.href,
    text: body.slice(0, 600)
  };
}

function pgNewSearch() {
  const vis = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  let el = document.querySelector('#returnToSearchButton');
  if (!(el && vis(el))) {
    el = Array.from(document.querySelectorAll('input[type=button],input[type=submit],button'))
      .find(e => vis(e) && /new search/i.test((e.value || e.innerText || '').trim()));
  }
  if (!el) return false;
  window.__eamsMark = 1;
  setTimeout(() => el.click(), 40);
  return true;
}

function pgSwitchTab(name) {
  const vis = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const want = name.toLowerCase();
  const m = Array.from(document.querySelectorAll('a,[role=tab],li,td,span,button'))
    .filter(e => vis(e) && (e.innerText || '').trim().toLowerCase() === want);
  if (!m.length) return false;
  const el = m.find(e => e.tagName === 'A') || m[0];
  window.__eamsMark = 1;
  setTimeout(() => el.click(), 40);
  return true;
}

function pgFillAndSearch(kind, value) {
  const norm = s => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const vis = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const inputs = Array.from(document.querySelectorAll("input[type='text'], input:not([type])")).filter(vis);
  const want = kind === 'lien' ? 'lienreservation' : 'eamscase';
  const info = { method: '', count: inputs.length, found: false, clicked: false };
  let found = null;

  for (const el of inputs) {
    const t = norm(el.id) + '|' + norm(el.name);
    if (t.includes(want) && !t.includes('claimant')) { found = el; info.method = 'id/name'; break; }
  }
  if (!found) {
    const tags = 'td,th,label,span,div,b,strong,font,p,legend,a,i,em';
    const labels = Array.from(document.querySelectorAll(tags)).filter(el => {
      const t = norm(el.innerText);
      if (!t || t.length > 40 || !t.includes(want)) return false;
      if (Array.from(el.children).some(c => norm(c.innerText).includes(want))) return false;
      return vis(el);
    });
    let best = null, bestScore = 1e9;
    for (const lb of labels) {
      const lr = lb.getBoundingClientRect();
      for (const el of inputs) {
        const r = el.getBoundingClientRect();
        let score = 1e9;
        const dy = r.top - lr.bottom;
        if (dy >= -8 && dy <= 90 && Math.abs(r.left - lr.left) <= 250) score = Math.abs(r.left - lr.left) + dy * 2;
        else if (Math.abs(r.top - lr.top) < 22 && r.left >= lr.right - 6) score = (r.left - lr.right) + 40;
        if (score < bestScore) { bestScore = score; best = el; }
      }
    }
    if (best && bestScore < 1e8) { found = best; info.method = 'label position'; }
  }
  if (!found) {
    const low = document.body.innerText.toLowerCase();
    if (low.includes('lien search criteria')) {
      const idx = kind === 'lien' ? 2 : 1;
      if (inputs.length > idx) { found = inputs[idx]; info.method = 'tarteeb ' + idx; }
    } else if (low.includes('case search criteria') && kind === 'case' && inputs.length) {
      found = inputs[0]; info.method = 'tarteeb 0';
    }
  }
  if (!found) return info;

  found.focus();
  found.value = value;
  found.dispatchEvent(new Event('input', { bubbles: true }));
  found.dispatchEvent(new Event('change', { bubbles: true }));

  const btn = Array.from(document.querySelectorAll('input[type=submit],input[type=button],button'))
    .filter(vis).find(e => /^search$/i.test((e.value || e.innerText || '').trim()));
  if (!btn) return info;
  info.found = true;
  if (kind === 'case') document.querySelectorAll('a').forEach(a => { if (/view cases/i.test(a.innerText)) a.remove(); });
  window.__eamsMark = 1;
  setTimeout(() => btn.click(), 60);
  info.clicked = true;
  return info;
}

function pgSetLen() {
  const s = document.querySelector("select[name$='_length']");
  if (!s) return false;
  const opts = Array.from(s.options).map(o => o.value);
  const v = opts.includes('100') ? '100' : opts[opts.length - 1];
  if (s.value === v) return false;
  s.value = v;
  s.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}

function pgClickViewCases() {
  const a = Array.from(document.querySelectorAll('a')).find(x => /view cases/i.test(x.innerText));
  if (!a) return false;
  window.__eamsMark = 1;
  setTimeout(() => a.click(), 40);
  return true;
}

function pgClickCaseLink(caseNo) {
  const norm = s => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const a = Array.from(document.querySelectorAll('a')).find(x => norm(x.innerText).includes(norm(caseNo)));
  if (!a) return false;
  window.__eamsMark = 1;
  setTimeout(() => a.click(), 40);
  return true;
}

function pgGoto(url) {
  window.__eamsMark = 1;
  setTimeout(() => { location.href = url; }, 40);
  return true;
}

function pgDetail() {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const norm = s => clean(s).toLowerCase().replace(/\s*[:\uFF1A]\s*$/, '');
  const colon = s => /[:\uFF1A]\s*$/.test(s);
  const KNOWN = new Set(['employer', 'assigned judge', 'judge', 'date of injury', 'injury date', 'eams case number',
    'eams case no', 'role', 'case location', 'location', 'office', 'district office', 'office location', 'board location',
    'venue', 'dwc proceeding status', 'proceeding status', 'case status', 'status', 'body part', 'body parts',
    'body part description', 'case type', 'participant', 'name']);
  const LOC = new Set(['case location', 'location', 'office', 'district office', 'office location', 'board location', 'venue']);
  const STAT = new Set(['dwc proceeding status', 'proceeding status', 'case status']);
  const JUDGE = new Set(['assigned judge', 'judge']);
  const rows = [], parts = [], pairs = [], labels = new Set();
  let bodies = [];

  for (const tr of document.querySelectorAll('tr')) {
    if (tr.querySelector('table')) continue;
    const cells = Array.from(tr.children).map(c => clean(c.innerText));
    const heads = cells.map(norm);
    cells.forEach((c, i) => { if (c && heads[i].length <= 40 && (colon(c) || KNOWN.has(heads[i]) || tr.querySelector('th'))) labels.add(heads[i]); });

    // "Body Part 1 | HEAD" wali rows
    if (cells.length >= 2 && /^body part\s*\d+/.test(heads[0])) { if (cells[1]) bodies.push(cells[1]); continue; }
    if (cells.length >= 2 && cells[1].toUpperCase() === 'EMPLOYER' && cells[0]) parts.push(cells[0]);
    if (heads.includes('role')) continue;

    // "Label | value" (ek hi row mein)
    for (let i = 0; i + 1 < cells.length; i++) {
      if (!cells[i] || !cells[i + 1] || heads[i].length > 40) continue;
      if (colon(cells[i]) || cells.length === 2) pairs.push([heads[i], cells[i + 1]]);
    }

    // Body Part ka column (header ke neeche rows)
    const bj = heads.findIndex(h => /^body parts?( description| name)?$/.test(h));
    if (bj >= 0) {
      if (cells.length === 2 && bj === 0 && cells[1]) bodies.push(cells[1]);
      else {
        let nx = tr.nextElementSibling, n = 0;
        while (nx && n < 10) {
          const c = nx.children[bj], v = c ? clean(c.innerText) : '';
          if (!v || /^body part\s*\d*/i.test(v)) break;
          bodies.push(v); nx = nx.nextElementSibling; n++;
        }
      }
    }

    // Header row + neeche value row
    const nx2 = tr.nextElementSibling;
    if (!nx2 || (cells.length < 3 && !tr.querySelector('th')) || cells.some(colon)) continue;
    const vals = Array.from(nx2.children).map(c => clean(c.innerText));
    const rec = { case: '', doi: '', employer: '', judge: '', loc: '', status: '' };
    heads.forEach((h, i) => {
      let v = vals[i] || '';
      if (KNOWN.has(norm(v))) v = '';
      if (h === 'eams case number' || h === 'eams case no') rec.case = v;
      if (h === 'date of injury' || h === 'injury date') rec.doi = v;
      if (h === 'employer') rec.employer = v;
      if (JUDGE.has(h)) rec.judge = v;
      if (LOC.has(h)) rec.loc = v;
      if (STAT.has(h)) rec.status = v;
    });
    if (rec.case || rec.doi || rec.employer || rec.judge || rec.loc || rec.status) rows.push(rec);
  }

  // Label ke bagal wala element (div/span/td layouts)
  const WANT = new Set([...LOC, ...STAT, ...JUDGE]);
  for (const el of document.querySelectorAll('td,th,span,div,b,strong,label,dt,font,p')) {
    if (el.children.length) continue;
    const h = norm(el.innerText);
    if (!WANT.has(h)) continue;
    if (el.tagName === 'TH' && el.parentElement.children.length > 2) continue;
    const sib = el.nextElementSibling, v = sib ? clean(sib.innerText) : '';
    if (!v || KNOWN.has(norm(v)) || colon(v)) continue;
    pairs.push([h, v]);
  }
  // "Label: value" text
  for (const el of document.querySelectorAll('td,div,span,p,li,font')) {
    if (el.children.length > 3) continue;
    const t = clean(el.innerText);
    if (!t || t.length > 160) continue;
    const m = t.match(/^([A-Za-z][A-Za-z .\/]{2,40}?)\s*:\s*(\S.*)$/);
    if (m) pairs.push([norm(m[1]), m[2]]);
  }
  bodies = bodies.filter((v, i) => v && bodies.indexOf(v) === i);
  return { rows, participants: parts, bodies, pairs, labels: Array.from(labels).slice(0, 80),
    dump: clean((document.body && document.body.innerText) || '').slice(0, 1500) };
}

function pgDump() {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  let html = (document.body ? document.body.innerHTML : '')
    .replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\s(style|class|onclick|onchange|onmouseover|onmouseout|href|src|width|height|align|valign|bgcolor|border|cellpadding|cellspacing|tabindex|target)="[^"]*"/gi, '')
    .replace(/\s+/g, ' ');
  return { url: location.href, text: clean(document.body.innerText).slice(0, 5000), html: html.slice(0, 20000) };
}

/* =====================================================================
   Dashboard ki taraf: page ko chalane wale helpers
   ===================================================================== */
async function exec(tabId, func, args = []) {
  try {
    const res = await chrome.scripting.executeScript({ target: { tabId }, func, args });
    EXEC_ERR = '';
    return res && res[0] ? res[0].result : null;
  } catch (e) { EXEC_ERR = String((e && e.message) || e); return null; }
}

async function readState(tabId, tries = 6) {
  for (let i = 0; i < tries; i++) {
    const st = await exec(tabId, pgState);
    if (st && st.ready) return st;
    await sleep(500);
  }
  return await exec(tabId, pgState);
}

// okPred poora ho to 'ok'; form wapas aa jaye to 'none'; warna 'timeout'
async function waitState(tabId, okPred, formKey, timeout = 30000) {
  const start = Date.now();
  let last = null, formSince = 0;
  while (true) {
    const st = await exec(tabId, pgState);
    if (st) {
      last = st;
      const fresh = !(st.mark && Date.now() - start < 6000);
      if (fresh && st.ready) {
        if (st.dead) return { state: 'dead', st };
        if (okPred(st)) return { state: 'ok', st };
        if (st.noRes) return { state: 'none', st };
        if (formKey && st[formKey] && !st.results && !st.detail) {
          if (!formSince) formSince = Date.now();
          if (Date.now() - formSince > 4500) return { state: 'retry', st };
        } else formSince = 0;
      }
    }
    if (Date.now() - start > timeout) return { state: 'timeout', st: last };
    await sleep(500);
  }
}

async function ensureForm(tabId, which) {            // 'lien' | 'case'
  const key = which === 'lien' ? 'lienForm' : 'caseForm';
  let st = await readState(tabId);
  if (st && st.dead) return { ok: false, dead: true, st };
  if (st && st[key] && !st.results && !st.detail) return { ok: true, st };

  if (st && (st.results || st.detail)) {
    await exec(tabId, pgNewSearch);
    await sleep(900);
    const w = await waitState(tabId, s => (s.lienForm || s.caseForm) && !s.results && !s.detail, null, 15000);
    st = w.st;
    if (w.state === 'dead') return { ok: false, dead: true, st };
    if (st && st[key] && !st.results && !st.detail) return { ok: true, st };
  }
  await exec(tabId, pgSwitchTab, [which === 'lien' ? 'Lien Search' : 'Case Search']);
  await sleep(900);
  const w = await waitState(tabId, s => s[key] && !s.results && !s.detail, null, 15000);
  return { ok: w.state === 'ok', dead: w.state === 'dead', st: w.st };
}

/* ---------------- Lien search ---------------- */
async function searchLien(tabId, kind, value) {
  const trace = [];
  let last = null;
  let finalState = 'timeout';
  for (let attempt = 0; attempt < 3; attempt++) {
    const f = await ensureForm(tabId, 'lien');
    trace.push('Lien form tayyar = ' + f.ok);
    if (f.dead) return { dead: true, rows: [], trace, st: f.st };
    if (!f.ok) { last = f.st; continue; }
    const info = await exec(tabId, pgFillAndSearch, [kind === 'Lien Reservation' ? 'lien' : 'case', value]);
    trace.push('box: ' + (info ? info.method + ' / found=' + info.found : 'script error'));
    if (!info || !info.clicked) { last = f.st; continue; }
    await sleep(900);
    const w = await waitState(tabId, s => s.results && s.rows.length > 0, 'lienForm', 30000);
    trace.push('natija: ' + w.state);
    last = w.st;
    if (w.state === 'dead') return { dead: true, rows: [], trace, st: w.st };
    if (w.state === 'ok') {
      if (await exec(tabId, pgSetLen)) await sleep(800);
      const st = await exec(tabId, pgState);
      return { rows: (st && st.rows.length ? st.rows : w.st.rows), trace, state: 'ok' };
    }
    if (w.state === 'none') return { rows: [], trace, state: 'none', st: w.st };
    finalState = w.state;            // 'retry' ya 'timeout': dobara koshish
    await sleep(1500);
  }
  return { rows: [], trace, state: finalState, st: last };
}

/* ---------------- Case details ---------------- */
function pickDetail(data, caseNo) {
  const norm = s => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  data = data || { rows: [], participants: [], bodies: [], pairs: [] };
  const rows = data.rows || [], pairs = data.pairs || [];
  const want = norm(caseNo);
  const chosen = rows.find(r => norm(r.case) === want && (r.doi || r.employer || r.judge || r.loc || r.status)) || {};
  const first = k => chosen[k] || (rows.find(r => r[k]) || {})[k] || '';
  const pair = re => { const p = pairs.find(x => re.test(x[0]) && x[1]); return p ? p[1] : ''; };
  let employer = first('employer');
  if (!employer && data.participants && data.participants.length) employer = data.participants.slice(0, 3).join('; ');
  const bodies = data.bodies || [];
  return {
    DOI: first('doi'),
    Employer: employer,
    Judge: first('judge') || pair(/^(assigned )?judge$/),
    'Body Part 1': bodies[0] || '',
    'Body Part 2': bodies.slice(1).join('; '),
    Status: first('status') || pair(/^(dwc )?proceeding status$|^case status$/),
    Location: first('loc') || pair(/^(case |office |board )?location$|^(district )?office$|^venue$/),
    _labels: data.labels || [],
    _dump: data.dump || ''
  };
}

async function lookupCase(tabId, caseNo) {
  const trace = [];
  const f = await ensureForm(tabId, 'case');
  trace.push('Case Search form tayyar = ' + f.ok);
  if (f.dead) return { dead: true, trace, st: f.st };
  if (!f.ok) return { res: null, trace, st: f.st };

  const info = await exec(tabId, pgFillAndSearch, ['case', caseNo]);
  trace.push('box: ' + (info ? info.method + ' / found=' + info.found : 'script error'));
  if (!info || !info.clicked) return { res: null, trace, st: f.st };
  await sleep(900);

  let w = await waitState(tabId, s => s.detail || s.viewCases, 'caseForm', 25000);
  trace.push('search ke baad: ' + w.state);
  if (w.state === 'dead') return { dead: true, trace, st: w.st };
  if (w.state !== 'ok') return { res: null, trace, st: w.st };

  if (!w.st.detail) {
    await exec(tabId, pgClickViewCases);
    await sleep(900);
    w = await waitState(tabId, s => s.detail, null, 20000);
    trace.push('View cases ke baad: ' + w.state);
    if (w.state === 'dead') return { dead: true, trace, st: w.st };
    if (w.state !== 'ok') return { res: null, trace, st: w.st };
  }

  let res = pickDetail(await exec(tabId, pgDetail), caseNo);
  let meta = { labels: res._labels, dump: res._dump };
  delete res._labels; delete res._dump;
  // Judge/body parts/location sirf "Case detail information" page par hote hain
  if (!(res['Body Part 1'] && res.Location)) {
    const cur = await exec(tabId, pgState);
    const onFull = cur && cur.fullDetail && /CaseDetailFinder/i.test(cur.url);
    if (!onFull) {
      let reached = false;
      const clicked = await exec(tabId, pgClickCaseLink, [caseNo]);
      trace.push('case link click = ' + clicked);
      if (clicked) {
        await sleep(900);
        const w2 = await waitState(tabId, s => s.fullDetail && /CaseDetailFinder/i.test(s.url), null, 15000);
        reached = w2.state === 'ok';
      }
      if (!reached) {
        await exec(tabId, pgGoto, [DETAIL_URL]);
        await sleep(900);
        const w3 = await waitState(tabId, s => s.fullDetail, null, 20000);
        trace.push('detail URL par jana: ' + w3.state);
        reached = w3.state === 'ok';
      }
    }
    const r2 = pickDetail(await exec(tabId, pgDetail), caseNo);
    meta = { labels: r2._labels, dump: r2._dump };
    delete r2._labels; delete r2._dump;
    for (const k in r2) if (r2[k] && !res[k]) res[k] = r2[k];
  }
  const missing = ['Body Part 1', 'Location'].filter(k => !res[k]);   // Judge khali ho sakta hai (assign nahi hua)
  trace.push('natija: ' + JSON.stringify(res));
  if (missing.length) {
    trace.push('khali fields: ' + missing.join(', '));
    trace.push('page labels: ' + (meta.labels || []).join(' | '));
    trace.push('page text: ' + (meta.dump || ''));
  }
  if (Object.values(res).some(Boolean)) return { res, trace, partial: missing.length > 0 };
  return { res: null, trace, st: w.st };
}

/* ---------------- Records / state ---------------- */
function rowsToRecords(rows, task) {
  const width = Math.max(...rows.map(r => r.length));
  const cols = width === COLUMNS.length ? COLUMNS : Array.from({ length: width }, (_, i) => 'Col ' + (i + 1));
  return rows.map(r => {
    const o = { Searched: task.q };
    cols.forEach((c, i) => { o[c] = r[i] || ''; });
    if (task.dob) o['DOB (file se)'] = task.dob;
    return o;
  });
}

function recKey(r) { return [r.Searched, r['Lien Reservation Number'], r['EAMS Case Number']].join('|'); }

function withDetails(r) {
  const c = S.cases[r['EAMS Case Number']] || {};
  const o = Object.assign({}, r);
  o['Employer'] = c.Employer || '';
  o['Assigned Judge'] = c.Judge || '';
  o['Body Part 1'] = c['Body Part 1'] || '';
  o['Body Part 2'] = c['Body Part 2'] || '';
  o['Case Location'] = c.Location || '';
  if (!o['DWC Proceeding Status']) o['DWC Proceeding Status'] = c.Status || '';
  if (c.DOI) o['DOI'] = c.DOI;
  return o;
}

async function loadState() {
  const d = await chrome.storage.local.get(['history', 'cases', 'status']);
  S.history = d.history || [];
  S.cases = d.cases || {};
  S.status = d.status || [];
}
async function saveState() {
  await chrome.storage.local.set({ history: S.history, cases: S.cases, status: S.status });
}

function setStatus(row) {
  const i = S.status.findIndex(s => s.Input === row.Input && s.Type === row.Type);
  if (i >= 0) S.status[i] = row; else S.status.push(row);
}
function addFailure(name, reason, extra) {
  S.failures.push({ name, reason, trace: ((extra && extra.trace) || []).concat(EXEC_ERR ? ['script error: ' + EXEC_ERR] : []),
    url: (extra && extra.st && extra.st.url) || '', text: (extra && extra.st && extra.st.text) || '' });
}

/* ---------------- Run (workers) ---------------- */
async function processTask(task, tabId, ctx) {
  if (task.type === 'lien') {
    let r = await searchLien(tabId, task.kind, task.q);
    if (!r.dead && !r.rows.length && r.state === 'none') {   // jhoota 'nahi mila' na ho: ek baar aur
      await sleep(2500);
      const r2 = await searchLien(tabId, task.kind, task.q);
      if (r2.dead || r2.rows.length || r2.state !== 'none') r = r2;
    }
    if (r.dead) { ctx.abort = true; addFailure(task.kind + ' ' + task.q, 'SESSION khatam', r); return; }
    if (!r.rows.length) {
      const label = r.state === 'none' ? 'Nahi mila' : r.state === 'retry' ? 'Jawab nahi aaya (form wapas aa gaya)' : 'Timeout';
      setStatus({ Input: task.q, Type: task.kind, Records: 0, Natija: label });
      if (r.state !== 'none') addFailure(task.kind + ' ' + task.q, label + ' - dobara Search dabayein', r);
      return;
    }
    const recs = rowsToRecords(r.rows, task);
    const have = new Set(S.history.map(recKey));
    for (const rec of recs) if (!have.has(recKey(rec))) S.history.push(rec);
    setStatus({ Input: task.q, Type: task.kind, Records: recs.length, Natija: 'OK' });
    if (ctx.opts.details) for (const c of new Set(recs.map(x => x['EAMS Case Number']))) ctx.pushCase(c);
  } else {
    let r = await lookupCase(tabId, task.c);
    if (!r.dead && !r.res) {                       // ek baar dobara koshish
      await sleep(2500);
      const r2 = await lookupCase(tabId, task.c);
      if (r2.dead || r2.res) r = r2;
    }
    if (r.dead) { ctx.abort = true; addFailure('Case detail ' + task.c, 'SESSION khatam', r); return; }
    if (r.res) {
      S.cases[task.c] = Object.assign({ v: CACHE_VERSION }, r.res);
      if (r.partial) addFailure('Case detail ' + task.c, 'Kuch fields khali reh gaye', r);
    } else addFailure('Case detail ' + task.c, 'Case detail nahi mili', r);
  }
}

async function worker(tabId, ctx) {
  while (!ctx.stop && !ctx.abort) {
    const task = ctx.queue.shift();
    if (!task) {
      if (ctx.inflight === 0) return;
      await sleep(300);
      continue;
    }
    const st0 = await exec(tabId, pgState);
    if (!st0 && /error page/i.test(EXEC_ERR)) {
      $('pmsg').textContent = 'EAMS tab error page par hai: reload kar raha hoon...';
      if (!(await recoverTab(tabId))) {
        ctx.queue.unshift(task);
        ctx.abort = true;
        ctx.abortMsg = 'EAMS tab error page dikha raha hai (internet ya EAMS server ka masla). Internet check karein, EAMS tab reload karke Lien Search page tak jayein, phir "Baqi cases ki details nikalo" dabayein.';
        addFailure('EAMS tab', 'Error page', { trace: ['reload ke baad bhi error page'] });
        break;
      }
    }
    ctx.inflight++;
    try {
      $('pmsg').textContent = `${ctx.done}/${ctx.total}: ${task.type === 'lien' ? task.q : 'detail ' + task.c}`;
      await processTask(task, tabId, ctx);
    } catch (e) {
      addFailure(task.q || task.c || '?', 'Error: ' + e.message, {});
    } finally {
      ctx.inflight--;
      ctx.done++;
      $('bar').max = Math.max(ctx.total, 1);
      $('bar').value = ctx.done;
      await saveState();
      scheduleRender();
    }
    await sleep(2000);
  }
}

async function recoverTab(tabId) {          // error page par: reload karke dekho
  try { await chrome.tabs.reload(tabId); } catch (e) { return false; }
  await sleep(1500);
  await waitTabComplete(tabId);
  await sleep(1500);
  const st = await exec(tabId, pgState);
  return !!(st && !st.dead && (st.lienForm || st.caseForm || st.results || st.detail));
}

async function waitTabComplete(tabId) {
  for (let i = 0; i < 40; i++) {
    try { const t = await chrome.tabs.get(tabId); if (t.status === 'complete') return true; } catch (e) { return false; }
    await sleep(500);
  }
  return false;
}

async function run(tasks, opts) {
  if (S.running) return;
  const found = await chrome.tabs.query({ url: 'https://eams.dwc.ca.gov/*' });
  if (!found.length) { alert('EAMS ka tab nahi mila. Pehle website kholein aur requester form bharein.'); return; }
  // Sahi EAMS tab chunein: jis par script chal sake aur search page khula ho
  let base = null;
  const seenUrls = [];
  for (const t of found.slice().sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))) {
    const st = await exec(t.id, pgState);
    seenUrls.push((t.url || '').slice(0, 90) + (st ? '' : ' [script nahi chali: ' + EXEC_ERR + ']'));
    if (st && !st.dead && (st.lienForm || st.caseForm || st.results || st.detail)) { base = t; break; }
  }
  if (!base) {
    alert('EAMS ke kisi tab par search page nahi mila ya page parha nahi ja saka.\n\n' + seenUrls.join('\n') +
      '\n\nEAMS tab reload karein, requester form dobara bharein, Lien Search page tak jayein, phir "Dobara check karein" dabayein.');
    return;
  }

  S.running = true; S.failures = [];
  $('run').disabled = true; $('detailsBtn').disabled = true; $('stop').disabled = false;
  const notes = [];
  const ctx = {
    queue: tasks.slice(), inflight: 0, done: 0, total: tasks.length, stop: false, abort: false, abortMsg: '', opts,
    queuedCases: new Set(tasks.filter(t => t.type === 'case').map(t => t.c)),
    pushCase(c) {
      if (!c || this.queuedCases.has(c)) return;
      if (S.cases[c] && S.cases[c].v === CACHE_VERSION) return;
      this.queuedCases.add(c);
      this.total++;
      this.queue.push({ type: 'case', c });
    }
  };
  CTX = ctx;
  const extra = [];
  try {
    const workers = [base.id];
    for (let k = 1; k < opts.tabs; k++) {
      let t = null;
      try {
        t = await chrome.tabs.duplicate(base.id);
        await waitTabComplete(t.id);
        const f = await ensureForm(t.id, 'lien');
        if (!f.ok) throw new Error('search form nahi khuli');
        workers.push(t.id); extra.push(t.id);
      } catch (e) {
        notes.push(`Tab ${k + 1} nahi chala (${e.message}). Kam tabs se chal raha hai.`);
        if (t) { try { await chrome.tabs.remove(t.id); } catch (_) {} }
      }
    }
    notes.push(`${workers.length} tab(s) se kaam hua.`);
    await Promise.all(workers.map(id => worker(id, ctx)));
    // Jo cases fail hue unhein khud dobara try karo (2 extra passes)
    const wantCases = opts.details || tasks.some(t => t.type === 'case');
    for (let pass = 2; pass <= 3 && wantCases && !ctx.stop && !ctx.abort; pass++) {
      const miss = [...new Set(S.history.map(r => r['EAMS Case Number']))]
        .filter(c => c && !(S.cases[c] && S.cases[c].v === CACHE_VERSION));
      if (!miss.length) break;
      notes.push(`Pass ${pass}: ${miss.length} cases dobara try kiye.`);
      S.failures = S.failures.filter(f => !/^Case detail/.test(f.name));
      $('pmsg').textContent = `Pass ${pass}: ${miss.length} cases dobara...`;
      await sleep(5000);
      ctx.queuedCases = new Set(miss);
      ctx.total += miss.length;
      miss.forEach(c => ctx.queue.push({ type: 'case', c }));
      await Promise.all(workers.map(id => worker(id, ctx)));
    }
  } catch (e) {
    alert('Error: ' + e.message);
  } finally {
    for (const id of extra) { try { await chrome.tabs.remove(id); } catch (_) {} }
    S.running = false; CTX = null;
    $('run').disabled = false; $('detailsBtn').disabled = false; $('stop').disabled = true;
    $('pmsg').textContent = ctx.abort ? (ctx.abortMsg ? 'Ruk gaya: EAMS tab error page' : 'Session khatam: form dobara bharein') : (ctx.stop ? 'Roka gaya' : 'Mukammal');
    const allCases = [...new Set(S.history.map(r => r['EAMS Case Number']))].filter(Boolean);
    const gotCases = allCases.filter(c => S.cases[c] && S.cases[c].v === CACHE_VERSION).length;
    notes.push(`Case details: ${gotCases}/${allCases.length} mil gayi.` + (S.failures.length ? ` ${S.failures.length} masle: "Masle ki details" box dekhein.` : ''));
    $('notes').textContent = notes.join(' ') + (ctx.abort && ctx.abortMsg ? ' ' + ctx.abortMsg : '') + (ctx.abort && !ctx.abortMsg ? ' Website ne requester form dobara maangi: Chrome mein form bharein, phir Search dabayein (jo ho chuka woh save hai).' : '');
    await saveState();
    render();
    if (S.failures.length) $('failBox').open = true;
    checkTab();
  }
}

/* ---------------- Input parsing ---------------- */
function parseInput(text) {
  const jobs = [];
  for (const line of text.split(/\r?\n/)) {
    let lien = '', cse = '', dob = '';
    for (let c of line.split(/[\t,;]+/)) {
      c = c.trim().replace(/^["']|["']$/g, '');
      if (!c) continue;
      if (/^[A-Za-z]{3}\s*\d{5,}$/.test(c)) cse = c.replace(/\s+/g, '').toUpperCase();
      else if (/^\d{5,10}$/.test(c)) lien = c;
      else if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(c)) dob = c;
    }
    if (lien || cse) jobs.push({ lien, case: cse, dob });
  }
  return jobs;
}

function buildTasks(opts) {
  const jobs = parseInput($('input').value);
  const done = new Set(S.history.map(r => r.Searched));
  const seen = new Set(), tasks = [];
  let skipped = 0;
  for (const j of jobs) {
    let kind, q;
    if (j.lien) { kind = 'Lien Reservation'; q = (opts.pad && /^\d+$/.test(j.lien)) ? j.lien.padStart(10, '0') : j.lien; }
    else { kind = 'EAMS Case'; q = j.case; }
    const key = kind + '|' + q;
    if (seen.has(key)) continue;
    seen.add(key);
    if (opts.skip && done.has(q)) { skipped++; continue; }
    tasks.push({ type: 'lien', kind, q, dob: j.dob });
  }
  return { jobs, tasks, skipped };
}

function getOpts() {
  return { tabs: +$('tabs').value, pad: $('pad').checked, skip: $('skip').checked, details: $('details').checked };
}

/* ---------------- Render ---------------- */
let renderTimer = null;
function scheduleRender() { if (!renderTimer) renderTimer = setTimeout(() => { renderTimer = null; render(); }, 700); }

function amount(x) { return parseFloat(String(x || '').replace(/[^0-9.]/g, '')) || 0; }
function td(tag, text) { const e = document.createElement(tag); e.textContent = text; return e; }

function render() {
  const rows = S.history.map(withDetails);
  const m = $('metrics');
  m.innerHTML = '';
  const metric = (label, val) => { const d = document.createElement('div'); d.className = 'metric'; d.append(label, td('b', val)); m.append(d); };
  metric('Total records', rows.length);
  metric('Unique cases', new Set(rows.map(r => r['EAMS Case Number'])).size);
  metric('Total Lien Amount', '$' + rows.reduce((s, r) => s + amount(r['Lien Amount']), 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  metric('PAID', rows.filter(r => (r['Lien Fee Status'] || '').toUpperCase() === 'PAID').length);
  metric('Employer khali', rows.filter(r => !r.Employer).length);

  const table = $('table');
  table.innerHTML = '';
  const thead = document.createElement('thead'), hr = document.createElement('tr');
  ORDER.forEach(h => hr.append(td('th', h)));
  thead.append(hr); table.append(thead);
  const tb = document.createElement('tbody');
  for (const r of rows) {
    const tr = document.createElement('tr');
    ORDER.forEach(h => tr.append(td('td', r[h] || '')));
    tb.append(tr);
  }
  table.append(tb);

  const st = $('statusTable');
  st.innerHTML = '';
  const sh = document.createElement('tr');
  ['Input', 'Type', 'Records', 'Natija'].forEach(h => sh.append(td('th', h)));
  st.append(sh);
  for (const s of S.status) {
    const tr = document.createElement('tr');
    ['Input', 'Type', 'Records', 'Natija'].forEach(h => tr.append(td('td', String(s[h]))));
    st.append(tr);
  }

  const fb = $('failBox');
  fb.style.display = S.failures.length ? 'block' : 'none';
  $('failSum').textContent = `Masle ki details (${S.failures.length}) - mujhe bhej dein`;
  const fl = $('fails');
  fl.innerHTML = '';
  for (const f of S.failures.slice(0, 20)) {
    const pre = document.createElement('pre');
    pre.textContent = `${f.name}: ${f.reason}\n${f.url}\n${f.trace.join('\n')}\n---\n${f.text}`;
    fl.append(pre);
  }
}

/* ---------------- Export ---------------- */
function download(name, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function exportRows() { return S.history.map(withDetails); }
function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

$('csv').onclick = () => {
  const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const lines = [ORDER.map(q).join(',')].concat(exportRows().map(r => ORDER.map(h => q(r[h])).join(',')));
  download('eams_results.csv', new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
};
$('xls').onclick = () => {
  const rows = exportRows();
  if (window.XLSX) {                              // asli .xlsx (leading zeros bache rehte hain)
    const ws = XLSX.utils.aoa_to_sheet([ORDER].concat(rows.map(r => ORDER.map(h => r[h] || ''))));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'EAMS');
    XLSX.writeFile(wb, 'eams_results.xlsx');
    return;
  }
  const html = '<html><head><meta charset="utf-8"></head><body><table border="1"><tr>' +
    ORDER.map(h => `<th>${esc(h)}</th>`).join('') + '</tr>' +
    rows.map(r => '<tr>' + ORDER.map(h => `<td style="mso-number-format:'\\@'">${esc(r[h] || '')}</td>`).join('') + '</tr>').join('') +
    '</table></body></html>';
  download('eams_results.xls', new Blob([html], { type: 'application/vnd.ms-excel' }));
};
$('clear').onclick = async () => {
  if (!confirm('Saari history aur cached case details mit jayengi. Theek hai?')) return;
  S.history = []; S.cases = {}; S.status = []; S.failures = [];
  await saveState(); render();
};

/* ---------------- Tab status ---------------- */
async function checkTab() {
  const el = $('tabstatus');
  const tabs = await chrome.tabs.query({ url: 'https://eams.dwc.ca.gov/*' });
  if (!tabs.length) { el.className = 'pill bad'; el.textContent = 'EAMS ka tab nahi mila: "EAMS website kholo" dabayein'; return; }
  const t = tabs.find(x => /LienSearch/.test(x.url)) || tabs[0];
  const st = await exec(t.id, pgState);
  if (!st) { el.className = 'pill warn'; el.textContent = 'EAMS tab mila, lekin page parha nahi ja saka (reload karein)' + (EXEC_ERR ? ': ' + EXEC_ERR : ''); return; }
  if (st.dead) { el.className = 'pill bad'; el.textContent = 'Requester form dikh raha hai: pehle form bharein, Next dabayein'; return; }
  if (st.lienForm || st.caseForm || st.results || st.detail) { el.className = 'pill ok'; el.textContent = 'Tayyar (EAMS session chal raha hai)'; return; }
  el.className = 'pill warn'; el.textContent = 'EAMS tab mila, lekin search page nahi hai';
}

/* ---------------- Events ---------------- */
function updateCount() { const n = parseInput($('input').value).length; $('count').textContent = n + ' rows mili'; }
$('input').addEventListener('input', updateCount);
$('file').addEventListener('change', async e => {
  const f = e.target.files[0];
  if (!f) return;
  let text = '';
  if (/\.xlsx?$/i.test(f.name)) {
    if (!window.XLSX) { alert('.xlsx upload ke liye folder mein xlsx.full.min.js rakhein (README dekhein), ya Excel se copy karke upar paste karein, ya CSV save karein.'); return; }
    const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
    text = wb.SheetNames.map(n => XLSX.utils.sheet_to_csv(wb.Sheets[n])).join('\n');
  } else text = await f.text();
  const cur = $('input').value.trim();
  $('input').value = (cur ? cur + '\n' : '') + text;
  updateCount();
  e.target.value = '';
});
$('refresh').onclick = checkTab;
$('copyFails').onclick = async () => {
  const txt = S.failures.map(f => `${f.name}: ${f.reason}\n${f.url}\n${f.trace.join('\n')}\n---\n${f.text}`).join('\n\n=========\n\n');
  try { await navigator.clipboard.writeText(txt); $('copyFails').textContent = 'Copy ho gaya'; }
  catch (e) { $('fails').insertAdjacentHTML('afterbegin', '<textarea style="width:100%;height:120px"></textarea>'); $('fails').firstChild.value = txt; }
};
$('openeams').onclick = () => chrome.tabs.create({ url: EAMS_URL });
$('stop').onclick = () => { if (CTX) { CTX.stop = true; $('pmsg').textContent = 'Ruk raha hai...'; } };

$('run').onclick = async () => {
  const opts = getOpts();
  const { jobs, tasks, skipped } = buildTasks(opts);
  if (!jobs.length) { alert('Kam az kam ek EAMS Case ya Lien Reservation number daalein.'); return; }
  if (!tasks.length) { alert(`Sab ${skipped} rows pehle se fetch ho chuki hain. Dobara chalana ho to "skip" ka tick hata dein.`); return; }
  $('notes').textContent = skipped ? `${skipped} rows pehle se fetch thi, skip ki gayi.` : '';
  await run(tasks, opts);
};

$('detailsBtn').onclick = async () => {
  const missing = [...new Set(S.history.map(r => r['EAMS Case Number']))]
    .filter(c => c && !(S.cases[c] && S.cases[c].v === CACHE_VERSION));
  if (!missing.length) { alert('Sab cases ki details pehle se maujood hain.'); return; }
  await run(missing.map(c => ({ type: 'case', c })), getOpts());
};


$('dumpBtn').onclick = async () => {
  const tabs = await chrome.tabs.query({ url: 'https://eams.dwc.ca.gov/*' });
  if (!tabs.length) { alert('EAMS ka tab nahi mila.'); return; }
  tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  const d = await exec(tabs[0].id, pgDump);
  if (!d) { $('dumpOut').value = 'Page parha nahi ja saka (reload karein).'; return; }
  const out = 'URL: ' + d.url + '\n\n=== TEXT ===\n' + d.text + '\n\n=== HTML ===\n' + d.html;
  $('dumpOut').value = out;
  try { await navigator.clipboard.writeText(out); $('dumpMsg').textContent = 'Copy ho gaya: ab chat mein paste karein.'; }
  catch (e) { $('dumpOut').select(); $('dumpMsg').textContent = 'Text select hai: Ctrl+C karke chat mein paste karein.'; }
};

(async function init() {
  await loadState();
  render();
  updateCount();
  checkTab();
})();