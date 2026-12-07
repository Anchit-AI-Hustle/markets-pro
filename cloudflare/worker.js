// Cloudflare Worker host for markets-pro. Static dashboard from ./public (built by
// `python3 -m autotrader.web.build`), plus keyless ports of api/quotes.py and api/news.py.
// api/pulse.py (needs SUPABASE_SERVICE_KEY) and api/broker/* (Zerodha keys) are not ported
// and answer 503 until their secrets are set.
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36';
const QUOTE_RE = /^[\^A-Z0-9][A-Z0-9&.\-=]{0,14}$/;
const NEWS_RE = /^[\^A-Z0-9][A-Z0-9.\-=]{0,14}$/;
const CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'self' https://wvnqyegqxgvjbgqujyom.supabase.co; base-uri 'none'; form-action https://kite.zerodha.com; frame-ancestors 'none'";

function json(status, body, cache = 'no-store') {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': cache, 'x-content-type-options': 'nosniff' },
  });
}

function symbolsOf(url, re, max) {
  const raw = (url.searchParams.get('symbols') || '').toUpperCase();
  return raw.split(',').filter((s) => re.test(s)).slice(0, max);
}

async function quotes(url) {
  const symbols = symbolsOf(url, QUOTE_RE, 25);
  if (!symbols.length) return json(400, { error: 'symbols parameter required' });
  let payload;
  try {
    const r = await fetch(
      'https://query1.finance.yahoo.com/v8/finance/spark?symbols=' + encodeURIComponent(symbols.join(',')) + '&range=1d&interval=5m',
      { headers: { 'user-agent': UA } }
    );
    if (!r.ok) throw new Error('upstream ' + r.status);
    payload = await r.json();
  } catch (e) {
    return json(502, { error: 'quote source unavailable' });
  }
  const out = {};
  for (const s of symbols) {
    const series = payload && payload[s];
    if (!series || typeof series !== 'object') continue;
    const closes = (series.close || []).filter((c) => c !== null && c !== undefined);
    if (!closes.length) continue;
    const ts = series.timestamp || [];
    out[s] = { price: Math.round(closes[closes.length - 1] * 10000) / 10000, ts: ts.length ? ts[ts.length - 1] : null };
  }
  return json(200, { quotes: out }, 'public, s-maxage=55, max-age=30');
}

const unesc = (t) =>
  t.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&').trim();
const tag = (x, n) => {
  const m = x.match(new RegExp('<' + n + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + n + '>'));
  return m ? unesc(m[1]) : '';
};

async function feed(symbol) {
  const r = await fetch(
    'https://feeds.finance.yahoo.com/rss/2.0/headline?s=' + encodeURIComponent(symbol) + '&region=US&lang=en-US',
    { headers: { 'user-agent': UA } }
  );
  if (!r.ok) throw new Error('upstream ' + r.status);
  const xml = await r.text();
  const stories = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const title = tag(m[1], 'title');
    const link = tag(m[1], 'link');
    if (!title || !/^https?:\/\//.test(link)) continue;
    const d = Date.parse(tag(m[1], 'pubDate'));
    stories.push({
      title,
      link,
      published: Number.isNaN(d) ? null : new Date(d).toISOString().replace(/\.\d+Z$/, '+00:00'),
      source: tag(m[1], 'source') || null,
    });
    if (stories.length >= 6) break;
  }
  return stories;
}

async function news(url) {
  const symbols = symbolsOf(url, NEWS_RE, 8);
  if (!symbols.length) return json(400, { error: 'symbols parameter required' });
  const news = {};
  const failed = [];
  await Promise.all(
    symbols.map(async (s) => {
      news[s] = [];
      try {
        news[s] = await feed(s);
      } catch (e) {
        failed.push(s);
      }
    })
  );
  return json(200, { news, unavailable: failed, fetched_at: new Date().toISOString().replace(/\.\d+Z$/, '+00:00') }, 'public, s-maxage=600, max-age=300');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname.replace(/\/+$/, '');
    if (p.startsWith('/markets-pro/api/') || p.startsWith('/api/')) {
      if (request.method !== 'GET') return json(405, { error: 'method not allowed' });
      const name = p.split('/').pop();
      if (name === 'quotes') return quotes(url);
      if (name === 'news') return news(url);
      return json(503, { error: 'not_available_yet' });
    }
    const res = await env.ASSETS.fetch(request);
    const h = new Headers(res.headers);
    h.set('x-content-type-options', 'nosniff');
    h.set('referrer-policy', 'no-referrer');
    h.set('content-security-policy', CSP);
    return new Response(res.body, { status: res.status, headers: h });
  },
};
