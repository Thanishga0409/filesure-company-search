const PAGE = 20;
const $ = id => document.getElementById(id);
let companies = [], vocab = new Set(), shown = PAGE, ready = false;

function parseCSV(text) {
  const rows = [[]]; let cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { rows.at(-1).push(cell); cell = ''; }
    else if (c === '\n') { rows.at(-1).push(cell); cell = ''; rows.push([]); }
    else if (c !== '\r') cell += c;
  }
  if (cell || rows.at(-1).length) rows.at(-1).push(cell);
  const [head, ...body] = rows.filter(r => r.length);
  return body.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] || ''])));
}

// Edit distance; two swapped letters count as one mistake
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i-1][j] + 1, d[i][j-1] + 1, d[i-1][j-1] + (a[i-1] === b[j-1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i-1] === b[j-2] && a[i-2] === b[j-1]) d[i][j] = Math.min(d[i][j], d[i-2][j-2] + 1);
    }
  return d[a.length][b.length];
}

// Splits a name into its words and its legal ending (used for matching only)
function split(name, typing) {
  const words = name.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  let isPrivate = false, hasEnding = false, typo = false;
  while (words.length > 1) {
    const w = words.at(-1);
    const like = full => {
      if (w === full || (typing && w.length >= 3 && full.startsWith(w))) return true;
      if (w.length < 5 || distance(w, full) > 1) return false;
      return (typo = true);
    };
    if (w === 'pvt' || like('private')) isPrivate = true;
    else if (!(w === 'ltd' || like('limited'))) break;
    hasEnding = true;
    words.pop();
  }
  return { words, typo, ending: hasEnding ? (isPrivate ? 'private' : 'public') : '' };
}

// tier 0 exact, 1 partial, 2 spelling mistake, 3 different legal ending. null = no match
function matchName(q, n) {
  let tier, score = 0;
  if (q.words.join('') === n.words.join('')) tier = q.words.join(' ') === n.words.join(' ') ? 0 : 2;
  else {
    const left = [...n.words];
    tier = 1;
    for (let i = 0; i < q.words.length; i++) {
      const w = q.words[i], last = i === q.words.length - 1;
      let at = left.indexOf(w), cost = 0;
      if (at < 0 && w.length >= 2) { at = left.findIndex(x => x.startsWith(w)); cost = 1; }
      // A correctly spelt word from the data is never "corrected" into another
      if (at < 0 && !vocab.has(w)) {
        const allowed = w.length >= 8 ? 2 : w.length >= 4 ? 1 : 0;
        let best = allowed + 1;
        left.forEach((x, j) => {
          let d = distance(w, x);
          if (last && w.length >= 5) d = Math.min(d, distance(w, x.slice(0, w.length)));
          if (d < best) { best = d; at = j; }
        });
        if (at >= 0) { cost = best * 10; tier = 2; }
      }
      if (at < 0) return null;
      score += cost;
      left.splice(at, 1);
    }
    score += left.length * 2;
  }
  if (q.typo && tier < 2) tier = 2;
  if (q.ending && q.ending !== n.ending) tier = 3;
  return { tier, score };
}

const isActive = c => Number(c.status === 'Active');
// Full name as compared for an exact match: Pvt = Private, Ltd = Limited
const canon = s => s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim()
  .replace(/\bpvt\b/g, 'private').replace(/\bltd\b/g, 'limited');
const nameLabel = (typed, name, tier) =>
  canon(typed) === canon(name) ? 'Exact Match' : tier >= 2 ? 'Close Match' : 'Partial Match';

const byCloseness = (a, b) => a.tier - b.tier || a.score - b.score ||
  isActive(b.c) - isActive(a.c) ||
  b.c.incorporated.localeCompare(a.c.incorporated);

// Current names: Exact, then Partial (all equal), then Close (closest first)
const rank = r => r.label === 'Exact Match' ? 0 : r.label === 'Partial Match' ? 1 : 2;
const byLabel = (a, b) => rank(a) - rank(b) || (rank(a) === 2 ? byCloseness(a, b) :
  isActive(b.c) - isActive(a.c) || b.c.incorporated.localeCompare(a.c.incorporated));

function search(text) {
  if (!text) return companies.map(c => ({ c }))
    .sort((a, b) => a.c.name.localeCompare(b.c.name) || isActive(b.c) - isActive(a.c) || b.c.incorporated.localeCompare(a.c.incorporated));

  const num = text.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (/\d{4}|^[UL]\d{2}/.test(num)) {
    const exact = companies.filter(c => c.company_number === num).map(c => ({ c, label: 'Exact Match' }));
    const close = [];
    for (const c of companies) {
      if (c.company_number === num || num.length < 4) continue;
      if (c.company_number.includes(num)) close.push({ c, tier: 1, score: c.company_number.indexOf(num), close: true, label: 'Close Match' });
      else if (!exact.length && num.length >= 18) {
        const d = distance(num, c.company_number);
        if (d <= 2) close.push({ c, tier: 2, score: d, close: true, label: 'Close Match' });
      }
    }
    return [...exact, ...close.sort(byCloseness)];
  }

  const q = split(text, true);
  if (!q.words.length) return [];
  const current = [], old = [];
  for (const c of companies) {
    let m = matchName(q, c.now);
    if (m) current.push({ c, ...m, label: nameLabel(text, c.name, m.tier) });
    else if (c.before && (m = matchName(q, c.before))) old.push({ c, ...m, label: 'Previous Name Match', old: true });
  }
  return [...current.sort(byLabel), ...old.sort(byCloseness)];
}

function add(parent, tag, text, className) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  parent.append(el);
  return el;
}

function card({ c, old, label }) {
  const el = add($('results'), 'article', '', 'card');
  add(el, 'h2', c.name);
  if (c.old_name) add(el, 'p', 'Previous name: ' + c.old_name, old ? 'old' : 'previous');
  if (label) add(el, 'span', label, 'tag');
  const meta = add(el, 'p', '', 'meta');
  add(meta, 'span', c.company_number);
  add(meta, 'span', c.state);
  add(meta, 'span', c.status, 'status ' + c.status.toLowerCase().replaceAll(' ', '-'));
  add(meta, 'span', 'Started ' + c.incorporated.slice(0, 4));
}

function noMatch(text, hidden, filtered) {
  const box = add($('results'), 'div', '', 'card');
  if (text && hidden) {
    add(box, 'h2', hidden === 1
      ? '1 matching company found, but it does not match your selected filters.'
      : `${hidden} matching companies found, but none match your selected filters.`);
    add(box, 'p', 'Try changing the state or status filter.');
    return;
  }
  add(box, 'h2', text ? `No company matches “${text}”` : 'No company matches these filters');
  const list = add(box, 'ul');
  const tips = text ? ['Check the spelling', 'Use fewer words', 'Try the company number'] : [];
  if (filtered) tips.push('Clear the filters');
  tips.forEach(t => add(list, 'li', t));
}

function render() {
  if (!ready) return;
  const text = $('q').value.trim(), state = $('state').value, status = $('status').value;
  const filtered = Boolean(state || status), idle = !text && !filtered;
  $('intro').hidden = !idle;
  $('clear').hidden = !filtered;
  $('results').replaceChildren();
  if (idle) { $('count').textContent = ''; $('more').hidden = true; return; }

  const all = search(text);
  const found = all.filter(r => (!state || r.c.state === state) && (!status || r.c.status === status));
  $('count').textContent = found.length
    ? `${found.length} matching ${found.length === 1 ? 'company' : 'companies'}${found.length > shown ? `, showing ${shown}` : ''}`
    : '';
  const numberSearch = found.some(r => r.close && /\d{4}/.test(text));
  let grouped = false;
  found.slice(0, shown).forEach(r => {
    if (numberSearch && r.close && !grouped) { add($('results'), 'h2', 'Close matches, not the exact number', 'group'); grouped = true; }
    card(r);
  });
  if (!found.length) noMatch(text, all.length, filtered);
  $('more').hidden = found.length <= shown;
}

const reset = () => { shown = PAGE; render(); };
$('q').addEventListener('input', reset);
$('search').addEventListener('click', reset);
$('q').addEventListener('keydown', e => { if (e.key === 'Enter') { reset(); e.target.blur(); } });
$('state').addEventListener('change', reset);
$('status').addEventListener('change', reset);
$('clear').addEventListener('click', () => { $('state').value = $('status').value = ''; reset(); });
$('more').addEventListener('click', () => { shown += PAGE; render(); });
document.querySelectorAll('.example').forEach(b => b.addEventListener('click', () => {
  $('q').value = b.textContent; reset();
}));

fetch('companies.csv')
  .then(r => { if (!r.ok) throw new Error(r.status); return r.text(); })
  .then(text => {
    companies = parseCSV(text.replace(/^\uFEFF/, ''));
    for (const c of companies) {
      c.now = split(c.name);
      c.before = c.old_name ? split(c.old_name) : null;
      [...c.now.words, ...(c.before ? c.before.words : [])].forEach(w => vocab.add(w));
    }
    for (const key of ['state', 'status'])
      [...new Set(companies.map(c => c[key]))].sort().forEach(v => add($(key), 'option', v));
    ready = true;
    $('count').textContent = '';
    render();
  })
  .catch(() => { $('count').textContent = 'The company list could not be loaded. Refresh the page to try again.'; });
