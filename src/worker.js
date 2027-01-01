// Cloudflare Worker — /api/* 는 이 코드가, 그 외는 public/ 정적 파일이 처리합니다.
//   /api/notion/*          → https://api.notion.com/v1/*  (CORS 없는 서버 프록시)
//   /api/books/search      → 예스24(검색 페이지 파싱) 또는 알라딘(TTB API) 검색
//   /api/books/detail      → 예스24 상세 페이지에서 장르 추출
//   /api/img?url=          → 표지 이미지 프록시 (색 추출 시 canvas 오염 방지)

const NOTION_BASE = 'https://api.notion.com/v1/';
const NOTION_VERSION = '2022-06-28';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

async function handleApi(request, env, url) {
  const parts = url.pathname.split('/').slice(2).filter(Boolean).map(decodeURIComponent);
  try {
    switch (parts[0]) {
      case 'notion':
        return await notionProxy(request, env, parts.slice(1), url);
      case 'books':
        if (parts[1] === 'search') return await booksSearch(request, env, url);
        if (parts[1] === 'detail') return await booksDetail(url);
        break;
      case 'img':
        return await imgProxy(url);
      case 'health':
        return json({ ok: true });
    }
    return json({ error: 'not found' }, 404);
  } catch (e) {
    return json({ error: String((e && e.message) || e) }, 500);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handleApi(request, env, url);
    return env.ASSETS.fetch(request); // public/ 정적 파일
  },
};

/* ───────────── Notion ───────────── */

const NOTION_ALLOWED = new Set(['search', 'databases', 'pages', 'blocks', 'users']);

async function notionProxy(request, env, rest, url) {
  if (!rest.length || !NOTION_ALLOWED.has(rest[0])) return json({ error: 'forbidden path' }, 403);
  const token = request.headers.get('x-notion-token') || env.NOTION_TOKEN;
  if (!token) return json({ message: '노션 API 키가 없습니다. 설정에서 붙여넣어 주세요.' }, 401);

  const init = {
    method: request.method,
    headers: {
      authorization: 'Bearer ' + token,
      'notion-version': NOTION_VERSION,
      'content-type': 'application/json',
    },
  };
  if (!['GET', 'HEAD'].includes(request.method)) init.body = await request.text();

  const res = await fetch(NOTION_BASE + rest.join('/') + url.search, init);
  return new Response(await res.text(), {
    status: res.status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/* ───────────── 책 검색 ───────────── */

const strip = (s) =>
  String(s || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

const toHttps = (u) => (u || '').replace(/^\/\//, 'https://').replace(/^http:/, 'https:');
const bigYes24 = (u) => toHttps(u).replace(/\?.*$/, '').replace(/\/(XS|S|M|L|XL)$/, '/XL');

async function booksSearch(request, env, url) {
  const q = (url.searchParams.get('q') || '').trim();
  if (!q) return json({ items: [] });
  const provider = url.searchParams.get('provider') || 'yes24api';
  let items;
  if (provider === 'aladin') items = await aladinSearch(q, url.searchParams.get('key'));
  else if (provider === 'yes24') items = await yes24Search(q);
  else items = await yes24ApiSearch(q, request, env);
  return json({ provider, items });
}

/* ───────── 예스24 Open API (https://developers.yes24.com) ─────────
 * GET https://apis.yes24.com/v1/goods/itemList  /  헤더 X-Api-Key
 * 검색 응답에는 장르(카테고리) 필드가 없어서, 장르는 선택 후 /api/books/detail 로 보완합니다.
 */
async function yes24ApiSearch(q, request, env) {
  const key = request.headers.get('x-books-key') || env.YES24_API_KEY || '';
  if (!key) throw new Error('예스24 API 키가 필요합니다. 설정에서 붙여넣어 주세요.');

  const api = 'https://apis.yes24.com/v1/goods/itemList?' + new URLSearchParams({ query: q, category: 'BOOK', pageSize: '10', detail: 'N' });
  const res = await fetch(api, { headers: { 'X-Api-Key': key, accept: 'application/json', 'user-agent': UA } });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('예스24 응답을 해석하지 못했어요 (HTTP ' + res.status + ')');
  }
  if (res.status === 404 && /^SEARCH_/.test(data.errorCode || '')) return [];
  if (!res.ok || data.success === false) {
    throw new Error('예스24 API: ' + (data.message || 'HTTP ' + res.status) + (data.errorCode ? ' (' + data.errorCode + ')' : ''));
  }
  return ((data.data && data.data.items) || [])
    .filter((i) => i.title)
    .map((i) => ({
      id: String(i.itemId),
      title: strip(i.title),
      author: strip(i.author),
      publisher: strip(i.publisher),
      genre: '',
      cover: toHttps(i.cover || ''),
      link: i.link || 'https://www.yes24.com/product/goods/' + i.itemId,
      source: 'yes24api',
    }));
}

async function yes24Search(q) {
  const res = await fetch('https://www.yes24.com/Product/Search?domain=BOOK&query=' + encodeURIComponent(q), {
    headers: { 'user-agent': UA, 'accept-language': 'ko-KR,ko;q=0.9' },
  });
  if (!res.ok) throw new Error('예스24 응답 오류 ' + res.status);
  const html = await res.text();
  const from = html.indexOf('id="yesSchList"');
  const chunks = (from >= 0 ? html.slice(from) : html).split('data-goods-no="').slice(1);

  const seen = new Set();
  const items = [];
  for (const ch of chunks) {
    const id = (ch.match(/^(\d+)"/) || [])[1];
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const title = strip((ch.match(/class="gd_name"[^>]*>([\s\S]*?)<\/a>/) || [])[1]);
    if (!title) continue;

    const ai = ch.indexOf('info_auth');
    let authorBlock = ai >= 0 ? ch.slice(ai, ai + 700) : '';
    const pi = authorBlock.indexOf('info_pub');
    if (pi > 0) authorBlock = authorBlock.slice(0, pi);
    const author = [...authorBlock.matchAll(/<a[^>]*>([^<]+)<\/a>/g)]
      .map((m) => strip(m[1]))
      .filter(Boolean)
      .slice(0, 3)
      .join(', ');

    let cover = (ch.match(/data-original="([^"]+)"/) || [])[1];
    if (!cover) cover = (ch.match(/<img[^>]+src="([^"]+)"/) || [])[1];
    if (cover && /noimg|blank/i.test(cover)) cover = '';

    items.push({ id, title, author, genre: '', cover: cover ? bigYes24(cover) : '', source: 'yes24' });
    if (items.length >= 10) break;
  }
  return items;
}

async function aladinSearch(q, key) {
  if (!key) throw new Error('알라딘 TTB 키가 필요합니다.');
  const api =
    'https://www.aladin.co.kr/ttb/api/ItemSearch.aspx?' +
    new URLSearchParams({
      ttbkey: key,
      Query: q,
      QueryType: 'Title',
      SearchTarget: 'Book',
      MaxResults: '10',
      Cover: 'Big',
      output: 'js',
      Version: '20131101',
    });
  const res = await fetch(api, { headers: { 'user-agent': UA } });
  const data = JSON.parse((await res.text()).replace(/;\s*$/, ''));
  if (data.errorMessage) throw new Error(data.errorMessage);
  return (data.item || []).map((it) => {
    const cats = String(it.categoryName || '').split('>');
    return {
      id: String(it.itemId),
      title: strip(it.title),
      author: strip(it.author).replace(/\s*\((지은이|옮긴이|엮은이|그림)[^)]*\)/g, '').trim(),
      genre: (cats[1] || cats[0] || '').trim(),
      cover: toHttps(it.cover || '').replace('coversum', 'cover500'),
      source: 'aladin',
    };
  });
}

async function booksDetail(url) {
  const id = url.searchParams.get('id');
  if (!id || !/^\d+$/.test(id)) return json({ error: 'bad id' }, 400);
  const res = await fetch('https://www.yes24.com/Product/Goods/' + id, {
    headers: { 'user-agent': UA, 'accept-language': 'ko-KR,ko;q=0.9' },
  });
  if (!res.ok) throw new Error('예스24 상세 응답 오류 ' + res.status);
  const html = await res.text();

  let names = [];
  const i = html.indexOf('infoset_goodsCate');
  if (i >= 0) {
    const seg = html.slice(i, i + 4000);
    const li = seg.match(/<li[\s\S]*?<\/li>/);
    names = [...(li ? li[0] : seg).matchAll(/<a[^>]*>([^<]+)<\/a>/g)].map((m) => strip(m[1])).filter(Boolean);
  }
  const og = (html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/) || [])[1];
  return json({
    genre: names[1] || names[0] || '',
    path: names.join(' > '),
    cover: og ? bigYes24(og) : '',
  });
}

/* ───────────── 이미지 프록시 ───────────── */

const IMG_HOSTS = /(^|\.)(yes24\.com|aladin\.co\.kr|notion\.so|notion-static\.com|notionusercontent\.com|amazonaws\.com|unsplash\.com)$/i;

async function imgProxy(url) {
  let target;
  try {
    target = new URL(url.searchParams.get('url') || '');
  } catch {
    return json({ error: 'bad url' }, 400);
  }
  if (target.protocol !== 'https:' || !IMG_HOSTS.test(target.hostname)) return json({ error: 'host not allowed' }, 403);

  const res = await fetch(target.toString(), {
    headers: { 'user-agent': UA, referer: 'https://www.yes24.com/' },
    cf: { cacheTtl: 86400, cacheEverything: true },
  });
  if (!res.ok) return json({ error: 'image fetch failed ' + res.status }, 502);
  const type = res.headers.get('content-type') || 'image/jpeg';
  if (!type.startsWith('image/')) return json({ error: 'not an image' }, 415);
  return new Response(res.body, { headers: { 'content-type': type, 'cache-control': 'public, max-age=86400' } });
}
