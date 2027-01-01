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

const QS = new URLSearchParams(location.search);
const EMBED = QS.has('embed');
const VIEW = location.pathname.replace(/\/+$/, '') === '/shelf' || QS.get('w') === 'shelf' ? 'shelf' : 'calendar';
const b64e = (o) => { let s = ''; new TextEncoder().encode(JSON.stringify(o)).forEach((b) => (s += String.fromCharCode(b))); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const b64d = (t) => { try { t = t.replace(/-/g, '+').replace(/_/g, '/'); while (t.length % 4) t += '='; return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(t), (c) => c.charCodeAt(0)))); } catch { return null; } };
const EXT = (() => { const m = location.hash.match(/[#&]c=([^&]+)/); return m ? b64d(m[1]) : null; })();   // 임베드 링크에 담긴 설정
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
document.body.dataset.view = VIEW;
if (EMBED) document.body.classList.add('embed');
document.title = VIEW === 'shelf' ? '독서 책장' : '독서 캘린더';

const now = new Date();
const S = {
  cfg: Object.assign({ provider: 'yes24api', notionToken: '', aladinKey: '', yes24Key: '', dbId: '', dbTitle: '', map: {} },
    EXT ? { notionToken: EXT.n || '', dbId: EXT.d || '', map: EXT.m || {}, provider: EXT.p || 'yes24api', yes24Key: EXT.y || '', aladinKey: EXT.a || '' } : store.get('cfg', {})),
  colors: store.get('colors', {}),
  events: [],
  ym: { y: now.getFullYear(), m: now.getMonth() },
  schema: null,
  pendingDb: null,
};
const saveCfg = () => { if (!EXT) store.set('cfg', S.cfg); };
S.pastel = EXT ? EXT.pc !== 0 : store.get('pastel', true) !== false;
const mixWhite = (hex, t) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - t) + 255 * t).toString(16).padStart(2, '0')).join('');
const bandTone = (hex) => (S.pastel ? mixWhite(hex, 0.58) : hex);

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
      if (hex) { S.colors[ev.id] = { k: ev.coverKey, hex }; store.set('colors', S.colors); renderSoon(); }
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

function parseRating(p) {
  if (!p) return null;
  let v = null;
  if (p.type === 'number') v = p.number;
  else { const t = textOf(p), stars = (t.match(/[★⭐]/g) || []).length, n = parseFloat(t.replace(',', '.')); v = stars || (isNaN(n) ? null : n); }
  return typeof v === 'number' && isFinite(v) ? v : null;
}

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
    itemId: ((/image\.yes24\.com\/goods\/(\d+)/.exec(cover || '')) || [])[1] || '',
    title: titleProp ? textOf(titleProp) || '제목 없음' : '제목 없음',
    author: textOf(pr[m.author]), genre: textOf(pr[m.genre]), colorProp: '', rating: parseRating(pr[m.rating]),
    hasBand: !!(pr[m.band] && pr[m.band].relation && pr[m.band].relation.length),
  };
}

async function loadEvents() {
  if (!S.cfg.notionToken && !S.cfg.dbId) return;
  if (!S.cfg.dbId || !S.cfg.map.date) { S.events = []; render(); return; }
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
    render();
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
  desk: { step: 14, daynum: 30, capW: 62, capH: 90, stripe: 12, sTop: 10, minRow: 150 },
  embed: { step: 10, daynum: 22, capW: 42, capH: 62, stripe: 9, sTop: 7, minRow: 86 },
  mob: { step: 8, daynum: 22, capW: 36, capH: 54, stripe: 7, sTop: 6, minRow: 96 },
};
const mq = window.matchMedia('(max-width: 640px)');
let Z = SIZES.desk;
function applySizes() {
  Z = EMBED ? SIZES.embed : mq.matches ? SIZES.mob : SIZES.desk;
  const r = document.documentElement.style;
  r.setProperty('--bar-h', Z.capH + 'px'); r.setProperty('--stripe-top', Z.sTop + 'px'); r.setProperty('--cap-w', Z.capW + 'px');
  r.setProperty('--cap-h', Z.capH + 'px'); r.setProperty('--stripe', Z.stripe + 'px');
}
applySizes();
mq.addEventListener('change', () => { applySizes(); render(); });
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
    const h = Math.max(Z.minRow, Z.daynum + Math.max(0, n - 1) * Z.step + Z.capH + 16);
    const capUse = {};
    let cells = '';
    for (let i = 0; i < 7; i++) {
      const dn = ws + i, d = dObj(dn);
      const cls = ['cell', d.getUTCMonth() !== S.ym.m ? 'out' : '', i === 0 ? 'sun' : '', dn === today ? 'today' : ''].join(' ');
      cells += `<div class="${cls}" data-day="${dn}"><span class="n">${String(d.getUTCDate()).padStart(2, '0')}</span></div>`;
    }
    let bars = '';
    for (const { e, s, en, l } of out) {
      const band = bandTone(colorOf(e));
      const starts = e.s >= ws, ends = e.e <= ws + 6;
      const left = ((s - ws) / 7) * 100, width = ((en - s + 1) / 7) * 100;
      const cap = ends && !!e.cover;
      let shift = 0;
      if (cap) { const k = en - ws; capUse[k] = (capUse[k] === undefined ? -1 : capUse[k]) + 1; shift = capUse[k] * 26; }   // 같은 날 끝나는 책은 표지를 살짝 어긋나게
      const tip = esc(e.title) + (e.author ? ' · ' + esc(e.author) : '');
      bars += `<div class="bar${e.id === dragId ? ' drag' : ''}${cap ? ' hascap' : ''}" data-id="${e.id}" style="left:${left}%;width:calc(${width}% - 2px);top:${Z.daynum + l * Z.step}px;--c:${band};--cs:${shift}px" title="${tip}"><span class="sg"></span>`
        + (starts ? '<span class="h l" data-h="start"></span>' : '')
        + (ends ? '<span class="h r" data-h="end"></span>' : '')
        + (cap ? `<a class="cap" href="${esc(e.url)}" target="_blank" rel="noopener" draggable="false" title="${tip}" aria-label="${esc(e.title)} 노션 페이지 열기"><img src="${esc(e.cover)}" alt="" draggable="false" referrerpolicy="no-referrer"></a>` : '')
        + '</div>';
    }
    html += `<div class="week" data-start="${ws}" style="height:${h}px"><div class="cells">${cells}</div><div class="bars">${bars}</div></div>`;
  }
  grid.innerHTML = html;
  fitEmbed();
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
  if (!S.cfg.dbId) { if (!EMBED) openSettings(); return; }
  if (EMBED && S.cfg.provider !== 'yes24' && !(S.cfg.provider === 'aladin' ? S.cfg.aladinKey : S.cfg.yes24Key)) { toast('이 링크에는 책 검색 키가 없어요. 앱의 설정 > 노션에 임베드에서 링크를 다시 복사해 주세요.', true); return; }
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
const MAP_TYPES = { mapDate: ['date'], mapAuthor: ['rich_text', 'select', 'multi_select'], mapGenre: ['select', 'multi_select', 'rich_text'], mapBand: ['relation'], mapRating: ['number', 'select', 'rich_text'] };
const MAP_GUESS = { mapDate: /날짜|기간|date|독서|읽/i, mapAuthor: /작가|저자|author|writer/i, mapGenre: /장르|분류|카테고리|genre|category/i, mapBand: /띠|색|color|band/i, mapRating: /평점|별점|rating|score|점수/i };
const MAP_KEY = { mapDate: 'date', mapAuthor: 'author', mapGenre: 'genre', mapBand: 'band', mapBandBar: 'bandBar', mapRating: 'rating' };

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
  renderEmbedLinks();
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
      el.innerHTML = (sel === 'mapBand' || sel === 'mapAuthor' || sel === 'mapGenre' || sel === 'mapRating' ? '<option value="">사용 안 함</option>' : '') + opts.map(([n]) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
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
  renderEmbedLinks();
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
applyTheme((EXT && EXT.t) || store.get('theme', 'mint'));
renderThemes();
$('#themeList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-theme-key]'); if (!b) return;
  store.set('theme', b.dataset.themeKey); applyTheme(b.dataset.themeKey); renderThemes(); renderEmbedLinks();
});

/* ───────── 디자인: 배경 사진 · 상단 문구 ───────── */
function applyBg(url) {
  document.body.style.setProperty('--bg-img', url ? 'url("' + url.replace(/"/g, '%22') + '")' : 'none');
  document.body.classList.toggle('has-bg', !!url);
  const c = $('#embedBgClear'); if (c) c.hidden = !url;
  if (EMBED) setTimeout(() => render(), 0);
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

$('#embedBg').onclick = () => $('#bgFile').click();
$('#embedBgClear').onclick = () => $('#bgClear').click();
$('#pastelChk').checked = S.pastel;
$('#pastelChk').addEventListener('change', (e) => { S.pastel = e.target.checked; store.set('pastel', S.pastel); render(); renderEmbedLinks(); });
$('#embedBgUrl').value = store.get('embedBg', '');
$('#embedBgUrl').addEventListener('input', (e) => { store.set('embedBg', e.target.value.trim()); renderEmbedLinks(); });

const POSTER_DEFAULT = 'READING DIARY';
const applyPoster = (t) => { $('#posterTitle').textContent = t || POSTER_DEFAULT; };
$('#posterInput').addEventListener('input', (e) => { store.set('poster', e.target.value); applyPoster(e.target.value.trim()); });
try { applyBg((EXT && EXT.b) || localStorage.getItem('bg') || ''); } catch { applyBg((EXT && EXT.b) || ''); }
const savedPoster = store.get('poster', '');
$('#posterInput').value = savedPoster;
applyPoster(String(savedPoster).trim());

/* ───────── 책장 위젯 (책등) ─────────
 * 예스24 책등 이미지: https://image.yes24.com/goods/{상품번호}/SIDE/L  (Goods API 의 sideCover)
 * 노션 페이지 커버(예스24 표지)의 상품 번호로 주소를 만들어서 API 키 없이 불러옵니다. */
const spineUrl = (ev) => (ev.itemId ? 'https://image.yes24.com/goods/' + ev.itemId + '/SIDE/L' : '');
const hashInt = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
const PALETTE = ['#2f4858', '#8c3b3b', '#d9a441', '#4f6d5a', '#6b4f7a', '#c97b63', '#3d5a80', '#a3b18a', '#e0c3a0', '#262626'];

function fallbackSpine(ev) {
  const known = colorOf(ev);
  const col = known !== '#9aa3b2' ? known : PALETTE[hashInt(ev.title) % PALETTE.length];
  const w = 30 + (hashInt(ev.title) % 5) * 5;
  return `<span class="fb" style="width:${w}px;--c:${col};--ink-on:${inkOn(col)}" data-cover="${esc(ev.cover || '')}"><b>${esc(ev.title)}</b><i>${esc(ev.author || '')}</i></span>`;
}

/* 책등 이미지 안쪽의 흰 여백을 잘라내서, 모든 책이 검은 선에 닿고 책끼리 딱 붙게 함 (같은 도메인 프록시로 읽어 canvas 사용) */
const trimCache = new Map(), trimDone = new Map();
function trimSpine(src) {
  if (trimCache.has(src)) return trimCache.get(src);
  const pr = new Promise((resolve) => {
    const im = new Image();
    im.crossOrigin = 'anonymous';
    im.onerror = () => resolve(null);
    im.onload = () => {
      try {
        const w = im.naturalWidth, h = im.naturalHeight;
        if (!w || !h) return resolve(null);
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(im, 0, 0);
        const d = g.getImageData(0, 0, w, h).data;
        const bg = (x, y) => { const i = (y * w + x) * 4; return d[i + 3] < 24 || (d[i] > 235 && d[i + 1] > 235 && d[i + 2] > 235); };
        const rowEmpty = (y) => { let n = 0; for (let x = 0; x < w; x++) if (!bg(x, y)) n++; return n / w < 0.02; };
        const colEmpty = (x) => { let n = 0; for (let y = 0; y < h; y++) if (!bg(x, y)) n++; return n / h < 0.02; };
        let t = 0, b = 0, l = 0, r = 0;
        const mh = Math.floor(h * 0.08), mw = Math.floor(w * 0.18);   // 너무 많이 잘리지 않게 상한
        while (t < mh && rowEmpty(t)) t++;
        while (b < mh && rowEmpty(h - 1 - b)) b++;
        while (l < mw && colEmpty(l)) l++;
        while (r < mw && colEmpty(w - 1 - r)) r++;
        const cw = w - l - r, ch = h - t - b;
        if (!(t || b || l || r) || cw < 4 || ch < 20) return resolve(null);
        const o = document.createElement('canvas');
        o.width = cw; o.height = ch;
        o.getContext('2d').drawImage(c, l, t, cw, ch, 0, 0, cw, ch);
        resolve({ url: o.toDataURL('image/png') });
      } catch { resolve(null); }
    };
    im.src = proxied(src);
  });
  pr.then((res) => { if (res) trimDone.set(src, res); });
  trimCache.set(src, pr);
  return pr;
}
function trimSpines() {
  document.querySelectorAll('#shelf img.sp:not([data-trim])').forEach((img) => {
    img.dataset.trim = '1';
    trimSpine(img.dataset.src).then((res) => {
      if (!res || !img.isConnected || img.dataset.try === '2') return;
      img.src = res.url;
      fitShelfSoon();
    });
  });
}

function spineHtml(ev) {
  const url = spineUrl(ev);
  const k = 0.9 + (hashInt(ev.id) % 11) / 100;
  const inner = url
    ? `<img class="sp" src="${esc((trimDone.get(url) || {}).url || url)}" data-src="${esc(url)}" data-try="0" alt="${esc(ev.title)}" referrerpolicy="no-referrer" draggable="false">`
    : fallbackSpine(ev);
  return `<a class="book" href="${esc(ev.url)}" target="_blank" rel="noopener" aria-label="${esc(ev.title)}" data-id="${ev.id}" style="--bh:${k}">${inner}</a>`;
}

function paintFallbacks() {
  document.querySelectorAll('#shelf .fb[data-cover]:not([data-done])').forEach((fb) => {
    fb.dataset.done = '1';
    if (!fb.dataset.cover) return;
    extractColor(fb.dataset.cover).then((hex) => { if (hex) { fb.style.setProperty('--c', hex); fb.style.setProperty('--ink-on', inkOn(hex)); } });
  });
}

function fitShelf() {
  const root = document.documentElement.style, el = $('#shelf');
  if (!EMBED) { root.setProperty('--sh', '190px'); return; }
  const bar = $('#shelfBar'), pad = parseFloat(getComputedStyle(document.body).paddingBottom) || 0;
  const room = innerHeight - (el.getBoundingClientRect().top + scrollY) - (bar ? bar.offsetHeight + 12 : 0) - pad;
  let pick = 80;
  for (let H = 240; H >= 80; H -= 8) { root.setProperty('--sh', H + 'px'); if (el.offsetHeight <= room) { pick = H; break; } }
  root.setProperty('--sh', pick + 'px');
}
const fitShelfSoon = debounce(fitShelf, 120);

const SORTS = { new: '최신순', old: '오래된순', rating: '평점 높은 순', title: '제목순' };
const pickSort = (v) => (v && Object.prototype.hasOwnProperty.call(SORTS, v) ? v : null);
S.sort = pickSort(QS.get('sort')) || pickSort(EXT && EXT.o) || pickSort(store.get('sort', 'new')) || 'new';

function sortedBooks() {
  const l = S.events.slice(), t = (a, b) => a.title.localeCompare(b.title), r = (x) => (x.rating == null ? -1 : x.rating);
  if (S.sort === 'old') l.sort((a, b) => a.s - b.s || t(a, b));
  else if (S.sort === 'rating') l.sort((a, b) => r(b) - r(a) || b.s - a.s || t(a, b));
  else if (S.sort === 'title') l.sort(t);
  else l.sort((a, b) => b.s - a.s || t(a, b));
  return l;
}

function renderShelf() {
  $('#monthTitle').textContent = 'Bookshelf';
  $('#yearTitle').textContent = S.events.length + ' books';
  const el = $('#shelf'), list = sortedBooks();
  $('#shelfCount').innerHTML = '<b>' + list.length + '</b>권';
  $('#sortBtns').innerHTML = Object.entries(SORTS).map(([k, v]) => `<button type="button" data-sort="${k}" aria-pressed="${S.sort === k}">${v}</button>`).join('');
  if (!list.length) {
    el.innerHTML = '<p class="empty">' + (S.cfg.dbId ? '표시할 책이 없어요.' : '노션 데이터베이스를 연결하면 책이 꽂혀요.') + '</p>';
    return;
  }
  const groups = [];
  if (S.sort === 'new' || S.sort === 'old') {
    for (const b of list) {
      const y = dObj(b.s).getUTCFullYear(), g = groups[groups.length - 1];
      if (g && g.y === y) g.items.push(b); else groups.push({ y, items: [b] });
    }
  } else groups.push({ y: '', items: list });
  el.innerHTML = groups.map((g) => `<section class="yr">${g.y ? `<h3 class="yh">${g.y}</h3>` : ''}<div class="row">${g.items.map(spineHtml).join('')}</div>${g.y ? `<p class="yf"><b>${g.items.length}</b>권</p>` : ''}</section>`).join('');
  fitShelf();
  paintFallbacks();
  trimSpines();
}

$('#sortBtns').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sort]');
  if (!b) return;
  S.sort = b.dataset.sort; store.set('sort', S.sort); renderShelf(); renderEmbedLinks();
});

// 책등에 마우스를 올리면 표지 카드가 떠오름 (클릭하면 노션 페이지로 이동)
const tipEl = $('#tip');
function showTip(book) {
  const ev = S.events.find((x) => x.id === book.dataset.id);
  if (!ev) return;
  tipEl.innerHTML = (ev.cover ? `<img src="${esc(ev.cover)}" alt="" referrerpolicy="no-referrer">` : '')
    + `<div class="note"><b>${esc(ev.title)}</b>${ev.author ? `<span>${esc(ev.author)}</span>` : ''}<span>${fromDay(ev.s)}${ev.rating != null ? ' · ★ ' + ev.rating : ''}</span></div>`;
  tipEl.hidden = false;
  const r = book.getBoundingClientRect(), w = tipEl.offsetWidth, h = tipEl.offsetHeight;
  let top = r.top - h - 8;
  if (top < 6) top = Math.min(r.bottom + 8, innerHeight - h - 6);
  tipEl.style.left = clamp(r.left + r.width / 2 - w / 2, 6, Math.max(6, innerWidth - w - 6)) + 'px';
  tipEl.style.top = Math.max(6, top) + 'px';
}
const hideTip = () => { tipEl.hidden = true; };
$('#shelf').addEventListener('mouseover', (e) => { const b = e.target.closest('.book'); if (b) showTip(b); });
$('#shelf').addEventListener('mouseout', (e) => { const b = e.target.closest('.book'); if (b && !b.contains(e.relatedTarget)) hideTip(); });
$('#shelf').addEventListener('focusin', (e) => { const b = e.target.closest('.book'); if (b) showTip(b); });
$('#shelf').addEventListener('focusout', hideTip);
addEventListener('scroll', hideTip, true);

// 책등 이미지 → (실패하면) 프록시 → (또 실패하면) 표지 색으로 만든 책등
$('#shelf').addEventListener('error', (e) => {
  const img = e.target;
  if (!img.classList || !img.classList.contains('sp')) return;
  if (img.dataset.try === '0') { img.dataset.try = '1'; img.src = proxied(img.dataset.src); return; }
  const book = img.closest('.book');
  const ev = S.events.find((x) => x.id === book.dataset.id);
  if (ev) { book.innerHTML = fallbackSpine(ev); paintFallbacks(); fitShelfSoon(); }
}, true);
$('#shelf').addEventListener('load', (e) => { if (e.target.classList && e.target.classList.contains('sp')) fitShelfSoon(); }, true);

function render() { if (VIEW === 'shelf') renderShelf(); else renderCalendar(); }
const renderSoon = debounce(render, 150);

/* ───────── 노션 임베드: 한 화면에 꼭 맞추기 ───────── */
function fitEmbed() {
  if (!EMBED || VIEW !== 'calendar' || (drag && drag.moved)) return;
  const card = $('.card'), pad = parseFloat(getComputedStyle(document.body).paddingLeft) || 0, w = innerWidth - 2 * pad, h = innerHeight - 2 * pad;
  card.style.transform = ''; card.style.width = ''; card.style.transformOrigin = '0 0';
  let k = 1;
  for (let i = 0; i < 4; i++) {
    card.style.width = w / k + 'px';
    const nk = clamp(h / card.offsetHeight, 0.35, 1.5);
    const done = Math.abs(nk - k) < 0.01;
    k = nk;
    if (done) break;
  }
  card.style.transform = 'scale(' + k + ')';
  document.body.style.height = Math.ceil(card.offsetHeight * k + 2 * pad) + 'px';
}
addEventListener('resize', debounce(() => { if (EMBED) render(); }, 120));

/* ───────── 임베드 링크 · 복사 ───────── */
function embedUrl(view) {
  const c = { d: S.cfg.dbId, m: S.cfg.map, p: S.cfg.provider, t: store.get('theme', 'mint'), pc: S.pastel ? 1 : 0, o: S.sort };
  const bu = ($('#embedBgUrl').value || '').trim();
  if (bu) c.b = bu;
  if (S.cfg.notionToken) c.n = S.cfg.notionToken;
  const withKey = $('#embedWithKey') && $('#embedWithKey').checked;
  if (withKey && S.cfg.yes24Key) c.y = S.cfg.yes24Key;
  if (withKey && S.cfg.aladinKey) c.a = S.cfg.aladinKey;
  return location.origin + (view === 'shelf' ? '/shelf' : '/') + '?embed=1#c=' + b64e(c);
}
function renderEmbedLinks() {
  if (!$('#embedCal')) return;
  const ok = !!(S.cfg.dbId && S.cfg.map.date);
  $('#embedCal').value = ok ? embedUrl('calendar') : '먼저 노션 데이터베이스를 연결하고 저장해 주세요';
  $('#embedShelf').value = ok ? embedUrl('shelf') : '먼저 노션 데이터베이스를 연결하고 저장해 주세요';
  document.querySelectorAll('[data-copy]').forEach((b) => (b.disabled = !ok));
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; }
  catch {
    const ta = document.createElement('textarea');
    ta.value = t; ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch {}
    ta.remove(); return ok;
  }
}
$('#embedWithKey').addEventListener('change', renderEmbedLinks);
$('#embedSection').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  const ok = await copyText($('#' + b.dataset.copy).value);
  toast(ok ? '링크를 복사했어요. 노션에서 /embed 로 붙여넣으세요' : '복사하지 못했어요. 링크를 직접 선택해 복사해 주세요', !ok);
});
$('#copyEmbed').onclick = async () => {
  if (!S.cfg.dbId || !S.cfg.map.date) { openSettings(); return; }
  const ok = await copyText(embedUrl(VIEW));
  toast(ok ? '임베드 링크를 복사했어요. 노션에서 /embed 로 붙여넣으세요' : '복사하지 못했어요. 설정 > 노션에 임베드에서 복사해 주세요', !ok);
};

// 캘린더 임베드: 도구 막대를 카드 안으로 옮겨 카드와 함께 크기가 맞춰지게 함
if (EMBED && VIEW === 'calendar') $('.card').appendChild($('.tools'));

// 위젯 전환 버튼 (캘린더 ↔ 책장)
(() => {
  const a = $('#viewSwitch');
  const spines = '<svg viewBox="0 0 24 24"><rect x="4.5" y="4" width="4" height="16"/><rect x="10" y="6.5" width="4" height="13.5"/><path d="M16.4 6l3.6.9-3.2 13.1"/></svg>';
  const cal = '<svg viewBox="0 0 24 24"><rect x="4" y="5.5" width="16" height="14"/><path d="M4 10h16M8 3.5v4M16 3.5v4"/></svg>';
  a.innerHTML = VIEW === 'shelf' ? cal : spines;
  a.href = (VIEW === 'shelf' ? '/' : '/shelf') + location.hash;
  a.title = a.ariaLabel = VIEW === 'shelf' ? '독서 캘린더' : '책장 위젯';
})();

/* ───────── 초기화 ───────── */
$('#prev').onclick = () => { S.ym = S.ym.m ? { y: S.ym.y, m: S.ym.m - 1 } : { y: S.ym.y - 1, m: 11 }; renderCalendar(); };
$('#next').onclick = () => { S.ym = S.ym.m < 11 ? { y: S.ym.y, m: S.ym.m + 1 } : { y: S.ym.y + 1, m: 0 }; renderCalendar(); };
$('#today').onclick = () => { const t = new Date(); S.ym = { y: t.getFullYear(), m: t.getMonth() }; renderCalendar(); };
$('#refresh').onclick = () => loadEvents();
$('#syncBands').onclick = syncBands;
$('#addBook').onclick = () => openAdd(todayDay());
$('#openSettings').onclick = openSettings;
document.querySelectorAll('dialog').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));

render();
(async () => {
  if (!S.cfg.dbId) {
    if (EMBED) toast('설정이 없어요. 앱 주소의 설정 > 노션에 임베드 링크를 붙여넣어 주세요', true);
    else openSettings();
    return;
  }
  try { S.schema = await notion('databases/' + S.cfg.dbId); } catch {}
  await loadEvents();
})();
