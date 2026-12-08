'use strict';

/* ───────── 유틸 ───────── */
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DAY = 864e5;
const toDay = (s) => { const [y, m, d] = s.slice(0, 10).split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / DAY); };
const fromDay = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const dObj = (n) => new Date(n * DAY);
const todayDay = () => { const t = new Date(); return Math.round(Date.UTC(t.getFullYear(), t.getMonth(), t.getDate()) / DAY); };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const isHex = (s) => /^#[0-9a-f]{6}$/i.test(String(s || '').trim());
const proxied = (u) => '/api/img?url=' + encodeURIComponent(u);

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const now = new Date();
const S = {
  cfg: Object.assign({ provider: 'yes24api', notionToken: '', aladinKey: '', yes24Key: '', dbId: '', dbTitle: '', map: {} }, store.get('cfg', {})),
  colors: store.get('colors', {}),
  events: [],
  ym: { y: now.getFullYear(), m: now.getMonth() },
  schema: null,
  pendingDb: null,
};
const saveCfg = () => store.set('cfg', S.cfg);

let toastTimer;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = 'toast'), err ? 4200 : 1800);
}

/* ───────── API ───────── */
async function notion(path, { method = 'GET', body } = {}) {
  const r = await fetch('/api/notion/' + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-notion-token': S.cfg.notionToken || '' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || j.error || '요청 실패 (' + r.status + ')');
  return j;
}

async function bookSearch(q) {
  const p = new URLSearchParams({ q, provider: S.cfg.provider });
  const headers = {};
  if (S.cfg.provider === 'aladin' && S.cfg.aladinKey) p.set('key', S.cfg.aladinKey);
  if (S.cfg.provider === 'yes24api' && S.cfg.yes24Key) headers['x-books-key'] = S.cfg.yes24Key;
  const r = await fetch('/api/books/search?' + p, { headers });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || '검색 실패');
  return j.items;
}

async function bookDetail(b) {
  const yes = b.source === 'yes24' || b.source === 'yes24api';
  if (!yes || !/^\d+$/.test(b.id) || (b.genre && b.cover)) return b;
  try {
    const r = await fetch('/api/books/detail?id=' + encodeURIComponent(b.id));
    const j = await r.json();
    if (r.ok) return { ...b, genre: j.genre || b.genre, cover: b.cover || j.cover };
  } catch {}
  return b;
}

/* ───────── 표지 대표색 추출 ───────── */
function extractColor(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onerror = () => resolve(null);
    img.onload = () => {
      try {
        const W = 48, H = Math.max(8, Math.round((48 * img.naturalHeight) / img.naturalWidth));
        const c = document.createElement('canvas');
        c.width = W; c.height = H;
        const x = c.getContext('2d', { willReadFrequently: true });
        x.drawImage(img, 0, 0, W, H);
        const d = x.getImageData(0, 0, W, H).data;
        const buckets = new Map();
        let ar = 0, ag = 0, ab = 0, an = 0;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] < 200) continue;
          const r = d[i], g = d[i + 1], b = d[i + 2];
          ar += r; ag += g; ab += b; an++;
          const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
          const sat = mx ? (mx - mn) / mx : 0, l = (mx + mn) / 510;
          if (l > 0.93 || l < 0.07) continue;
          const w = 0.3 + sat * 2.2;
          const k = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
          const e = buckets.get(k) || [0, 0, 0, 0];
          e[0] += w; e[1] += r * w; e[2] += g * w; e[3] += b * w;
          buckets.set(k, e);
        }
        let best = null;
        for (const e of buckets.values()) if (!best || e[0] > best[0]) best = e;
        const rgb = best ? [best[1] / best[0], best[2] / best[0], best[3] / best[0]] : an ? [ar / an, ag / an, ab / an] : null;
        resolve(rgb ? '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('') : null);
      } catch { resolve(null); }
    };
    img.src = proxied(url);
  });
}

const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const inkOn = (hex) => (lum(hex) > 0.42 ? '#161922' : '#ffffff');

const coverKey = (u) => (u || '').split('?')[0];
function colorOf(ev) {
  if (isHex(ev.colorProp)) return ev.colorProp.trim();
  const c = S.colors[ev.id];
  return c && c.k === ev.coverKey ? c.hex : '#9aa3b2';
}
function ensureColors() {
  let pending = 0;
  for (const ev of S.events) {
    if (isHex(ev.colorProp) || !ev.cover) continue;
    const c = S.colors[ev.id];
    if (c && c.k === ev.coverKey) continue;
    pending++;
    extractColor(ev.cover).then((hex) => {
      if (hex) { S.colors[ev.id] = { k: ev.coverKey, hex }; store.set('colors', S.colors); renderCalendar(); }
    });
  }
  return pending;
}

/* ───────── 노션 데이터 ───────── */
const textOf = (p) => {
  if (!p) return '';
  switch (p.type) {
    case 'title': return p.title.map((t) => t.plain_text).join('');
    case 'rich_text': return p.rich_text.map((t) => t.plain_text).join('');
    case 'select': return p.select ? p.select.name : '';
    case 'multi_select': return p.multi_select.map((o) => o.name).join(', ');
    case 'url': return p.url || '';
    default: return '';
  }
};

function toEvent(page) {
  const m = S.cfg.map, pr = page.properties || {};
  const d = pr[m.date] && pr[m.date].date;
  if (!d || !d.start) return null;
  const titleProp = Object.values(pr).find((x) => x.type === 'title');
  const s = toDay(d.start);
  const e = d.end ? Math.max(s, toDay(d.end)) : s;
  const cover = page.cover ? (page.cover.external ? page.cover.external.url : page.cover.file && page.cover.file.url) : '';
  return {
    id: page.id, url: page.url, s, e, cover, coverKey: coverKey(cover),
    title: titleProp ? textOf(titleProp) || '제목 없음' : '제목 없음',
    author: textOf(pr[m.author]), genre: textOf(pr[m.genre]), colorProp: '',
    hasBand: !!(pr[m.band] && pr[m.band].relation && pr[m.band].relation.length),
  };
}

async function loadEvents() {
  if (!S.cfg.notionToken && !S.cfg.dbId) return;
  if (!S.cfg.dbId || !S.cfg.map.date) { S.events = []; renderCalendar(); return; }
  try {
    const all = [];
    let cursor;
    for (let i = 0; i < 6; i++) {
      const res = await notion('databases/' + S.cfg.dbId + '/query', { method: 'POST', body: { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) } });
      all.push(...res.results);
      if (!res.has_more) break;
      cursor = res.next_cursor;
    }
    S.events = all.map(toEvent).filter(Boolean);
    renderCalendar();
    ensureColors();
  } catch (e) { toast(e.message, true); }
}

async function saveDates(ev, s, e) {
  const date = { start: fromDay(s), end: e > s ? fromDay(e) : null };
  await notion('pages/' + ev.id, { method: 'PATCH', body: { properties: { [S.cfg.map.date]: { date } } } });
}

/* ───────── 캘린더 렌더링 ───────── */
const grid = $('#grid');
const SIZES = {
  desk: { lane: 102, daynum: 30, bar: 90, capW: 62, capH: 90, stripe: 8, minRow: 156 },
  mob: { lane: 66, daynum: 22, bar: 54, capW: 36, capH: 54, stripe: 6, minRow: 100 },
};
const mq = window.matchMedia('(max-width: 640px)');
let Z = SIZES.desk;
function applySizes() {
  Z = mq.matches ? SIZES.mob : SIZES.desk;
  const r = document.documentElement.style;
  r.setProperty('--bar-h', Z.bar + 'px'); r.setProperty('--cap-w', Z.capW + 'px');
  r.setProperty('--cap-h', Z.capH + 'px'); r.setProperty('--stripe', Z.stripe + 'px');
}
applySizes();
mq.addEventListener('change', () => { applySizes(); renderCalendar(); });
const MONTH_EN = ['January','February','March','April','May','June','July','August','September','October','November','December'];

function gridRange() {
  const first = Date.UTC(S.ym.y, S.ym.m, 1) / DAY;
  const last = Date.UTC(S.ym.y, S.ym.m + 1, 0) / DAY;
  return { start: first - dObj(first).getUTCDay(), end: last + (6 - dObj(last).getUTCDay()) };
}

function layoutWeek(ws) {
  const we = ws + 6;
  const evs = S.events.filter((e) => e.s <= we && e.e >= ws).sort((a, b) => a.s - b.s || b.e - b.s - (a.e - a.s) || a.title.localeCompare(b.title));
  const lanes = [], out = [];
  for (const e of evs) {
    const s = Math.max(e.s, ws), en = Math.min(e.e, we);
    let l = lanes.findIndex((end) => end < s);
    if (l < 0) { l = lanes.length; lanes.push(en); } else lanes[l] = en;
    out.push({ e, s, en, l });
  }
  return { out, n: lanes.length };
}

function renderCalendar() {
  $('#monthTitle').textContent = MONTH_EN[S.ym.m];
  $('#yearTitle').textContent = S.ym.y;
  const { start, end } = gridRange();
  const today = todayDay();
  const dragId = drag && drag.moved ? drag.ev.id : null;
  let html = '';
  for (let ws = start; ws <= end; ws += 7) {
    const { out, n } = layoutWeek(ws);
    const h = Math.max(Z.minRow, Z.daynum + n * Z.lane + 14);
    let cells = '';
    for (let i = 0; i < 7; i++) {
      const dn = ws + i, d = dObj(dn);
      const cls = ['cell', d.getUTCMonth() !== S.ym.m ? 'out' : '', i === 0 ? 'sun' : '', dn === today ? 'today' : ''].join(' ');
      cells += `<div class="${cls}" data-day="${dn}"><span class="n">${String(d.getUTCDate()).padStart(2, '0')}</span></div>`;
    }
    let bars = '';
    for (const { e, s, en, l } of out) {
      const hex = colorOf(e);
      const starts = e.s >= ws, ends = e.e <= ws + 6;
      const left = ((s - ws) / 7) * 100, width = ((en - s + 1) / 7) * 100;
      const span = en - s + 1;
      const cap = ends && !!e.cover;
      bars += `<div class="bar${e.id === dragId ? ' drag' : ''}${cap ? ' hascap' : ''}${span === 1 ? ' narrow' : ''}" data-id="${e.id}" style="left:${left}%;width:calc(${width}% - 2px);top:${Z.daynum + l * Z.lane}px;--c:${hex};--ink-on:${inkOn(hex)}" title="${esc(e.title)}${e.author ? ' · ' + esc(e.author) : ''}">`
        + (starts ? '<span class="h l" data-h="start"></span>' : '')
        + `<span class="txt"><span class="t">${esc(e.title)}</span>${e.author && span >= 2 ? `<span class="a">${esc(e.author)}</span>` : ''}</span>`
        + (ends ? '<span class="h r" data-h="end"></span>' : '')
        + (cap ? `<a class="cap" href="${esc(e.url)}" target="_blank" rel="noopener" draggable="false" aria-label="${esc(e.title)} 노션 페이지 열기"><img src="${esc(e.cover)}" alt="" draggable="false" referrerpolicy="no-referrer"></a>` : '')
        + '</div>';
    }
    html += `<div class="week" data-start="${ws}" style="height:${h}px"><div class="cells">${cells}</div><div class="bars">${bars}</div></div>`;
  }
  grid.innerHTML = html;
}

/* ───────── 드래그 · 리사이즈 ───────── */
let drag = null;

function dayAt(x, y) {
  const rows = [...grid.querySelectorAll('.week')];
  let best = rows[0], bd = Infinity;
  for (const r of rows) {
    const b = r.getBoundingClientRect();
    const dist = y < b.top ? b.top - y : y > b.bottom ? y - b.bottom : 0;
    if (dist < bd) { bd = dist; best = r; }
  }
  const b = best.getBoundingClientRect();
  return Number(best.dataset.start) + clamp(Math.floor(((x - b.left) / b.width) * 7), 0, 6);
}

grid.addEventListener('pointerdown', (ev) => {
  if (ev.button !== 0 && ev.pointerType === 'mouse') return;
  if (ev.target.closest('.cap')) return;
  const bar = ev.target.closest('.bar');
  if (!bar) return;
  const item = S.events.find((e) => e.id === bar.dataset.id);
  if (!item) return;
  ev.preventDefault();
  drag = {
    ev: item, mode: ev.target.dataset.h || 'move', x0: ev.clientX, y0: ev.clientY,
    anchor: dayAt(ev.clientX, ev.clientY), orig: { s: item.s, e: item.e }, moved: false,
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp, { once: true });
  window.addEventListener('pointercancel', onCancel, { once: true });
});

function onMove(e) {
  if (!drag) return;
  if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 5) return;
  if (!drag.moved) { drag.moved = true; document.body.classList.add('dragging'); }
  const cur = dayAt(e.clientX, e.clientY), { orig, ev } = drag;
  let s = orig.s, en = orig.e;
  if (drag.mode === 'move') { const d = cur - drag.anchor; s += d; en += d; }
  else if (drag.mode === 'start') s = Math.min(cur, orig.e);
  else en = Math.max(cur, orig.s);
  if (s !== ev.s || en !== ev.e) { ev.s = s; ev.e = en; renderCalendar(); }
  else if (!grid.querySelector('.bar.drag')) renderCalendar();
}

async function onUp() {
  window.removeEventListener('pointermove', onMove);
  window.removeEventListener('pointercancel', onCancel);
  document.body.classList.remove('dragging');
  const d = drag; drag = null;
  if (!d) return;
  if (!d.moved) { openDetail(d.ev); return; }
  if (d.ev.s === d.orig.s && d.ev.e === d.orig.e) { renderCalendar(); return; }
  renderCalendar();
  toast('저장 중…');
  try {
    await saveDates(d.ev, d.ev.s, d.ev.e);
    toast('저장했어요');
  } catch (err) {
    d.ev.s = d.orig.s; d.ev.e = d.orig.e;
    renderCalendar();
    toast('저장 실패: ' + err.message, true);
  }
}

function onCancel() {
  window.removeEventListener('pointermove', onMove);
  document.body.classList.remove('dragging');
  if (drag) { drag.ev.s = drag.orig.s; drag.ev.e = drag.orig.e; }
  drag = null;
  renderCalendar();
}

grid.addEventListener('click', (e) => {
  if (e.target.closest('.bar')) return;
  const cell = e.target.closest('.cell');
  if (cell) openAdd(Number(cell.dataset.day));
});

/* ───────── 상세 ───────── */
function openDetail(ev) {
  const hex = colorOf(ev);
  $('#detailBody').innerHTML = `<div class="detail">
    ${ev.cover ? `<img src="${esc(ev.cover)}" alt="${esc(ev.title)} 표지" referrerpolicy="no-referrer">` : '<div></div>'}
    <div><h2>${esc(ev.title)}</h2>
      <dl><dt>작가</dt><dd>${esc(ev.author) || '-'}</dd><dt>장르</dt><dd>${esc(ev.genre) || '-'}</dd>
      <dt>기간</dt><dd>${fromDay(ev.s)}${ev.e > ev.s ? ' → ' + fromDay(ev.e) + ' (' + (ev.e - ev.s + 1) + '일)' : ''}</dd></dl>
      <div class="band" style="background:${hex}"></div></div></div>`;
  $('#detailLink').href = ev.url;
  $('#detailDlg').showModal();
}

/* ───────── 색 띠지 (관계형 데이터베이스) ─────────
 * 표지 대표색(HEX)을 \color{#HEX}\rule{700px}{5px} 수식으로 연결된 DB의 제목에 저장합니다.
 * 노션이 이 수식을 색 띠로 그려 주고, 캘린더 DB의 '색 띠지' 관계형 칸에도 그대로 보입니다. */
const bandExpr = (hex) => '\\color{' + hex + '}\\rule{700px}{5px}';
const normHex = (h) => String(h || '').trim().toLowerCase();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const eqText = (hex) => [{ type: 'equation', equation: { expression: bandExpr(hex) } }];

async function bandDb() {
  const prop = S.schema && S.schema.properties[S.cfg.map.band];
  const sch = prop ? S.schema : (S.schema = await notion('databases/' + S.cfg.dbId));
  const rel = sch.properties[S.cfg.map.band];
  if (!rel || rel.type !== 'relation') throw new Error("설정에서 '색 띠지'에 관계형 속성을 선택해 주세요.");
  const dbId = rel.relation.database_id;
  if (S.band && S.band.dbId === dbId) return S.band;
  let bs;
  try { bs = await notion('databases/' + dbId); }
  catch (e) { throw new Error("색 띠지 데이터베이스를 읽지 못했어요. 그 데이터베이스에도 통합(Connections)을 추가했는지 확인하세요. (" + e.message + ')'); }
  const names = Object.keys(bs.properties);
  const barName = names.find((k) => k === S.cfg.map.bandBar && bs.properties[k].type === 'rich_text');
  S.band = {
    dbId, barName, pages: null, fix: [],
    titleName: names.find((k) => bs.properties[k].type === 'title'),
    hexName: names.find((k) => k !== barName && bs.properties[k].type === 'rich_text' && /hex|헥스|코드|code/i.test(k)),
  };
  return S.band;
}

async function loadBandPages(B) {
  B.pages = {}; B.fix = [];
  let cursor;
  for (let i = 0; i < 6; i++) {
    const res = await notion('databases/' + B.dbId + '/query', { method: 'POST', body: { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) } });
    for (const pg of res.results) {
      const pr = pg.properties;
      const bar = B.barName ? pr[B.barName] : null;
      const txt = [textOf(pr[B.titleName]), B.hexName ? textOf(pr[B.hexName]) : '', bar ? textOf(bar) : ''].join(' ');
      const mm = txt.match(/#[0-9a-f]{6}/i);
      if (!mm) continue;
      const hex = normHex(mm[0]);
      B.pages[hex] = B.pages[hex] || pg.id;
      // 색상바 속성이 수식이 아닌 일반 글자면 고칠 대상
      const t = pr[B.titleName];
      const fixBar = !(bar && bar.rich_text.some((x) => x.type === 'equation'));
      const fixTitle = !!(t && t.title.some((x) => x.type === 'equation'));   // 제목이 수식이면 관계형 칸에 $…$ 로 보임
      if (B.barName && (fixBar || fixTitle)) B.fix.push({ id: pg.id, hex, fixBar, fixTitle });
    }
    if (!res.has_more) break;
    cursor = res.next_cursor;
  }
}

async function bandPageFor(hex) {
  const B = await bandDb();
  hex = normHex(hex);
  if (!B.pages) await loadBandPages(B);
  if (B.pages[hex]) {
    const i = B.fix.findIndex((f) => f.id === B.pages[hex]);
    if (i >= 0) await repairOne(B, B.fix.splice(i, 1)[0]);
    return B.pages[hex];
  }
  const properties = {};
  if (B.barName) {
    properties[B.titleName] = { title: [{ text: { content: hex } }] };       // 관계형 칸에서 읽기 쉬운 글자
    properties[B.barName] = { rich_text: eqText(hex) };                         // 롤업으로 가져가면 색 띠로 그려짐
  } else {
    properties[B.titleName] = { title: eqText(hex) };
  }
  if (B.hexName) properties[B.hexName] = { rich_text: [{ text: { content: hex } }] };
  const page = await notion('pages', { method: 'POST', body: { parent: { database_id: B.dbId }, properties } });
  B.pages[hex] = page.id;
  return page.id;
}

// 색상바가 비었거나 일반 글자면 수식으로, 제목이 수식이면 '#HEX' 글자로 고침
async function repairOne(B, f) {
  const properties = {};
  if (f.fixBar) properties[B.barName] = { rich_text: eqText(f.hex) };
  if (f.fixTitle) properties[B.titleName] = { title: [{ text: { content: f.hex } }] };
  await notion('pages/' + f.id, { method: 'PATCH', body: { properties } });
}

async function repairBands() {
  const B = await bandDb();
  if (!B.barName) return 0;
  if (!B.pages) await loadBandPages(B);
  const list = B.fix.splice(0);
  for (const f of list) { await repairOne(B, f); await sleep(350); }
  return list.length;
}

// 캘린더 DB에 '색상바'를 가져오는 롤업 속성을 자동으로 만듦
async function ensureRollup() {
  const m = S.cfg.map;
  if (!m.band || !m.bandBar) return null;
  const sch = await notion('databases/' + S.cfg.dbId);
  S.schema = sch;
  const has = Object.values(sch.properties).find((p) => p.type === 'rollup' && p.rollup && p.rollup.relation_property_name === m.band && p.rollup.rollup_property_name === m.bandBar);
  if (has) return has.name || true;
  let name = '색 띠지 바';
  while (sch.properties[name]) name += ' 2';
  await notion('databases/' + S.cfg.dbId, { method: 'PATCH', body: { properties: { [name]: { rollup: { relation_property_name: m.band, rollup_property_name: m.bandBar, function: 'show_original' } } } } });
  return name;
}

const knownColor = (ev) => { const c = S.colors[ev.id]; return c && c.k === ev.coverKey ? c.hex : null; };

async function syncBands() {
  if (!S.cfg.map.band) { toast("설정에서 '색 띠지' 속성을 먼저 선택해 주세요.", true); return; }
  let fixed = 0, done = 0, skipped = 0;
  try {
    toast('색 띠지 확인 중…');
    fixed = await repairBands();
    await ensureRollup();
    const todo = S.events.filter((e) => !e.hasBand);
    for (const ev of todo) {
      let hex = knownColor(ev);
      if (!hex && ev.cover) {
        hex = await extractColor(ev.cover);
        if (hex) { S.colors[ev.id] = { k: ev.coverKey, hex }; store.set('colors', S.colors); }
      }
      if (!hex) { skipped++; continue; }
      toast('색 띠지 연결 중… ' + (done + 1) + '/' + todo.length);
      const id = await bandPageFor(hex);
      await notion('pages/' + ev.id, { method: 'PATCH', body: { properties: { [S.cfg.map.band]: { relation: [{ id }] } } } });
      ev.hasBand = true; done++;
      await sleep(350);
    }
    const parts = [];
    if (fixed) parts.push('색상바 ' + fixed + '개를 띠로 고침');
    if (done) parts.push(done + '권 연결');
    if (skipped) parts.push('표지가 없어 ' + skipped + '권 건너뜀');
    toast(parts.length ? parts.join(' · ') : '이미 모두 최신이에요');
  } catch (e) { toast('동기화 실패: ' + e.message, true); }
}

/* ───────── 책 추가 ───────── */
let picked = null;
function openAdd(day) {
  if (!S.cfg.dbId) { openSettings(); return; }
  picked = null;
  $('#bookQuery').value = ''; $('#bookResults').innerHTML = ''; $('#picked').hidden = true;
  $('#addConfirm').disabled = true; $('#addMsg').textContent = ''; $('#addMsg').className = 'msg';
  $('#addStart').value = fromDay(day); $('#addEnd').value = '';
  $('#addDlg').showModal();
  $('#bookQuery').focus();
}

async function doSearch() {
  const q = $('#bookQuery').value.trim();
  if (!q) return;
  const msg = $('#addMsg');
  msg.className = 'msg'; msg.textContent = '검색 중…';
  try {
    const items = await bookSearch(q);
    msg.textContent = items.length ? '' : '검색 결과가 없어요.';
    $('#bookResults').innerHTML = items.map((b, i) => `<button type="button" class="res" data-i="${i}">
      <img src="${esc(b.cover)}" alt="" loading="lazy" referrerpolicy="no-referrer"><div><b>${esc(b.title)}</b><span>${esc(b.author) || '작가 정보 없음'}</span></div></button>`).join('');
    $('#bookResults')._items = items;
  } catch (e) { msg.className = 'msg err'; msg.textContent = e.message; }
}

$('#bookSearch').onclick = doSearch;
$('#bookQuery').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });
$('#bookResults').addEventListener('click', async (e) => {
  const btn = e.target.closest('.res');
  if (!btn) return;
  const msg = $('#addMsg');
  msg.className = 'msg'; msg.textContent = '장르와 대표색을 가져오는 중…';
  const b = await bookDetail($('#bookResults')._items[Number(btn.dataset.i)]);
  const hex = b.cover ? await extractColor(b.cover) : null;
  picked = { ...b, hex: hex || '#9aa3b2' };
  $('#pickedCover').src = b.cover || '';
  $('#pickedTitle').textContent = b.title;
  $('#pickedMeta').textContent = [b.author, b.genre].filter(Boolean).join(' · ');
  $('#addGenre').value = b.genre || '';
  $('#pickedSwatch').style.background = picked.hex;
  $('#pickedHex').textContent = picked.hex;
  $('#picked').hidden = false;
  $('#bookResults').innerHTML = '';
  $('#addConfirm').disabled = false;
  msg.textContent = '';
});

function buildProp(type, text) {
  const t = String(text || '');
  switch (type) {
    case 'rich_text': return { rich_text: [{ text: { content: t.slice(0, 1900) } }] };
    case 'select': return { select: { name: t.replace(/,/g, ' ').slice(0, 95) } };
    case 'multi_select': return { multi_select: [{ name: t.replace(/,/g, ' ').slice(0, 95) }] };
    case 'url': return { url: t };
    default: return null;
  }
}

$('#addConfirm').onclick = async () => {
  if (!picked) return;
  const msg = $('#addMsg'), btn = $('#addConfirm');
  const start = $('#addStart').value, end = $('#addEnd').value;
  if (!start) { msg.className = 'msg err'; msg.textContent = '시작 날짜를 골라 주세요.'; return; }
  btn.disabled = true; msg.className = 'msg'; msg.textContent = '노션에 추가하는 중…';
  try {
    const props = S.schema ? S.schema.properties : (await notion('databases/' + S.cfg.dbId)).properties;
    const titleName = Object.keys(props).find((k) => props[k].type === 'title');
    const m = S.cfg.map;
    const properties = { [titleName]: { title: [{ text: { content: picked.title } }] }, [m.date]: { date: { start, end: end && end > start ? end : null } } };
    const put = (name, text) => { if (name && text && props[name]) { const v = buildProp(props[name].type, text); if (v) properties[name] = v; } };
    put(m.author, picked.author); put(m.genre, $('#addGenre').value.trim());
    if (m.band && picked.hex) {
      msg.textContent = '색 띠지를 저장하는 중…';
      properties[m.band] = { relation: [{ id: await bandPageFor(picked.hex) }] };
    }
    const body = { parent: { database_id: S.cfg.dbId }, properties };
    if (picked.cover) {
      body.cover = { type: 'external', external: { url: picked.cover } };
      body.icon = { type: 'external', external: { url: picked.cover } };
      body.children = [{ object: 'block', type: 'image', image: { type: 'external', external: { url: picked.cover } } }];
    }
    await notion('pages', { method: 'POST', body });
    $('#addDlg').close();
    toast('추가했어요');
    await loadEvents();
  } catch (e) { msg.className = 'msg err'; msg.textContent = e.message; btn.disabled = false; }
};

/* ───────── 설정 ───────── */
const dbTitle = (d) => (d.title || []).map((t) => t.plain_text).join('') || '제목 없음';
const MAP_TYPES = { mapDate: ['date'], mapAuthor: ['rich_text', 'select', 'multi_select'], mapGenre: ['select', 'multi_select', 'rich_text'], mapBand: ['relation'] };
const MAP_GUESS = { mapDate: /날짜|기간|date|독서|읽/i, mapAuthor: /작가|저자|author|writer/i, mapGenre: /장르|분류|카테고리|genre|category/i, mapBand: /띠|색|color|band/i };
const MAP_KEY = { mapDate: 'date', mapAuthor: 'author', mapGenre: 'genre', mapBand: 'band', mapBandBar: 'bandBar' };

function setMsg(text, err) { const m = $('#settingsMsg'); m.textContent = text || ''; m.className = 'msg' + (err ? ' err' : ''); }

function openSettings() {
  $('#notionToken').value = S.cfg.notionToken || '';
  $('#provider').value = S.cfg.provider;
  $('#aladinKey').value = S.cfg.aladinKey || '';
  $('#yes24Key').value = S.cfg.yes24Key || '';
  syncProvider();
  S.pendingDb = S.cfg.dbId ? { id: S.cfg.dbId, title: S.cfg.dbTitle } : null;
  $('#dbList').innerHTML = S.pendingDb ? `<button type="button" role="radio" aria-checked="true" data-id="${esc(S.pendingDb.id)}">${esc(S.pendingDb.title)}</button>` : '';
  $('#mapSection').hidden = true;
  setMsg('');
  $('#settings').showModal();
  if (S.pendingDb && S.cfg.notionToken) pickDb(S.pendingDb.id, S.pendingDb.title, true);
}

async function loadDbs() {
  S.cfg.notionToken = $('#notionToken').value.trim();
  setMsg('데이터베이스를 불러오는 중…');
  try {
    const res = await notion('search', { method: 'POST', body: { filter: { property: 'object', value: 'database' }, page_size: 100 } });
    const dbs = res.results;
    $('#dbList').innerHTML = dbs.map((d) => `<button type="button" role="radio" aria-checked="${d.id === (S.pendingDb && S.pendingDb.id)}" data-id="${d.id}" data-title="${esc(dbTitle(d))}">${esc(dbTitle(d))}</button>`).join('');
    setMsg(dbs.length ? '연동할 데이터베이스를 선택하세요.' : '보이는 데이터베이스가 없어요. 노션에서 해당 데이터베이스에 통합을 연결했는지 확인하세요.', !dbs.length);
  } catch (e) { setMsg(e.message, true); }
}

async function pickDb(id, title, silent) {
  S.pendingDb = { id, title };
  document.querySelectorAll('#dbList button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.id === id)));
  if (!silent) setMsg('속성을 읽는 중…');
  try {
    const schema = await notion('databases/' + id);
    S.pendingSchema = schema;
    const props = Object.entries(schema.properties);
    for (const sel of Object.keys(MAP_TYPES)) {
      const el = $('#' + sel);
      const opts = props.filter(([, p]) => MAP_TYPES[sel].includes(p.type));
      el.innerHTML = (sel === 'mapBand' || sel === 'mapAuthor' || sel === 'mapGenre' ? '<option value="">사용 안 함</option>' : '') + opts.map(([n]) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
      const saved = S.cfg.dbId === id ? S.cfg.map[MAP_KEY[sel]] : '';
      const guess = saved || (opts.find(([n]) => MAP_GUESS[sel].test(n)) || [])[0] || (sel === 'mapDate' && opts[0] ? opts[0][0] : '');
      el.value = guess || '';
    }
    $('#mapSection').hidden = false;
    await loadBarOptions(S.cfg.dbId === id ? S.cfg.map.bandBar : '');
    if (!props.some(([, p]) => p.type === 'date')) setMsg('이 데이터베이스에는 날짜 속성이 없어요. 날짜 속성을 추가해 주세요.', true);
    else setMsg('');
  } catch (e) { setMsg(e.message, true); }
}

async function loadBarOptions(selected) {
  const el = $('#mapBandBar');
  el.innerHTML = '<option value="">사용 안 함 (제목에 수식 저장)</option>';
  const prop = S.pendingSchema && S.pendingSchema.properties[$('#mapBand').value];
  if (!prop || prop.type !== 'relation') return;
  try {
    const bs = await notion('databases/' + prop.relation.database_id);
    const texts = Object.entries(bs.properties).filter(([, p]) => p.type === 'rich_text').map(([n]) => n);
    el.innerHTML += texts.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    el.value = selected && texts.includes(selected) ? selected : texts.find((n) => /색상바|bar|띠|band|색/i.test(n)) || '';
  } catch { setMsg('색 띠지 데이터베이스를 읽지 못했어요. 그 데이터베이스에도 통합(Connections)을 추가했는지 확인하세요.', true); }
}
$('#mapBand').onchange = () => loadBarOptions('');

$('#dbList').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) pickDb(b.dataset.id, b.dataset.title || b.textContent); });
$('#loadDbs').onclick = loadDbs;
function syncProvider() {
  const v = $('#provider').value;
  $('#aladinWrap').hidden = v !== 'aladin';
  $('#yes24ApiWrap').hidden = v !== 'yes24api';
}
$('#provider').onchange = syncProvider;

$('#saveSettings').onclick = async () => {
  S.cfg.notionToken = $('#notionToken').value.trim();
  S.cfg.provider = $('#provider').value;
  S.cfg.aladinKey = $('#aladinKey').value.trim();
  S.cfg.yes24Key = $('#yes24Key').value.trim();
  if (S.pendingDb && !$('#mapSection').hidden) {
    if (!$('#mapDate').value) { setMsg('날짜 속성을 선택해 주세요.', true); return; }
    S.cfg.dbId = S.pendingDb.id;
    S.cfg.dbTitle = S.pendingDb.title;
    S.cfg.map = Object.fromEntries(Object.keys(MAP_KEY).map((k) => [MAP_KEY[k], $('#' + k).value]));
    S.schema = S.pendingSchema;
    S.band = null;
  } else if (!S.cfg.dbId) { setMsg('데이터베이스를 먼저 선택해 주세요.', true); return; }
  saveCfg();
  $('#settings').close();
  toast('설정을 저장했어요');
  if (S.cfg.map.band && S.cfg.map.bandBar) {
    try { const n = await ensureRollup(); if (n) toast("캘린더 DB에 '" + n + "' 롤업을 준비했어요"); }
    catch (e) { toast('롤업 자동 생성 실패 — 노션에서 직접 추가해 주세요: ' + e.message, true); }
    try { const n = await repairBands(); if (n) toast('기존 색 띠지 ' + n + '개를 고쳤어요'); }
    catch (e) { toast('색 띠지 정리 실패: ' + e.message, true); }
  }
  await loadEvents();
};

/* ───────── 테마 (디자인 전용) ───────── */
const THEMES = [
  ['mint', '민트'], ['sky', '하늘'], ['lilac', '라일락'], ['peach', '피치'],
  ['butter', '버터'], ['rose', '로즈'], ['sage', '세이지'], ['aqua', '아쿠아'],
];
function applyTheme(t) { document.documentElement.dataset.theme = t; }
function renderThemes() {
  const cur = store.get('theme', 'mint');
  $('#themeList').innerHTML = THEMES.map(([k, n]) => `<button type="button" role="radio" class="theme-chip" data-theme-key="${k}" aria-checked="${k === cur}" title="${n}"><i data-t="${k}"></i><span>${n}</span></button>`).join('');
}
applyTheme(store.get('theme', 'mint'));
renderThemes();
$('#themeList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-theme-key]'); if (!b) return;
  store.set('theme', b.dataset.themeKey); applyTheme(b.dataset.themeKey); renderThemes();
});

/* ───────── 디자인: 배경 사진 · 상단 문구 ───────── */
function applyBg(url) {
  document.body.style.setProperty('--bg-img', url ? 'url("' + url + '")' : 'none');
  document.body.classList.toggle('has-bg', !!url);
}
function shrinkImage(file, max = 1800) {
  return new Promise((resolve, reject) => {
    const img = new Image(), u = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(u);
      resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(u); reject(new Error('이미지를 읽지 못했어요.')); };
    img.src = u;
  });
}
$('#bgFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const url = await shrinkImage(f);
    applyBg(url);
    try { localStorage.setItem('bg', url); toast('배경을 바꿨어요'); }
    catch { toast('사진이 커서 이번 접속에서만 적용돼요', true); }
  } catch (err) { toast(err.message, true); }
  e.target.value = '';
});
$('#bgClear').onclick = () => { try { localStorage.removeItem('bg'); } catch {} applyBg(''); toast('배경을 지웠어요'); };

const POSTER_DEFAULT = 'READING DIARY';
const applyPoster = (t) => { $('#posterTitle').textContent = t || POSTER_DEFAULT; };
$('#posterInput').addEventListener('input', (e) => { store.set('poster', e.target.value); applyPoster(e.target.value.trim()); });
try { applyBg(localStorage.getItem('bg') || ''); } catch { applyBg(''); }
const savedPoster = store.get('poster', '');
$('#posterInput').value = savedPoster;
applyPoster(String(savedPoster).trim());

/* ───────── 초기화 ───────── */
$('#prev').onclick = () => { S.ym = S.ym.m ? { y: S.ym.y, m: S.ym.m - 1 } : { y: S.ym.y - 1, m: 11 }; renderCalendar(); };
$('#next').onclick = () => { S.ym = S.ym.m < 11 ? { y: S.ym.y, m: S.ym.m + 1 } : { y: S.ym.y + 1, m: 0 }; renderCalendar(); };
$('#today').onclick = () => { const t = new Date(); S.ym = { y: t.getFullYear(), m: t.getMonth() }; renderCalendar(); };
$('#refresh').onclick = () => loadEvents();
$('#syncBands').onclick = syncBands;
$('#openSettings').onclick = openSettings;
document.querySelectorAll('dialog').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));

renderCalendar();
(async () => {
  if (!S.cfg.dbId) { openSettings(); return; }
  try { S.schema = await notion('databases/' + S.cfg.dbId); } catch {}
  await loadEvents();
})();
