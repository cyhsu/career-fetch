// career-fetch anonymous install counter: a Cloudflare Worker with one D1 table.
//
//   POST /ping   body {"event":"install"}  → adds one row for today, 204
//   GET  /count                            → {"total": N, "days": [{"day":"2026-12-14","n":3}, ...]}
//
// Nothing about the sender is stored: no IP, no user agent, no install id.
// Only the UTC day and a count. See counter/README.md to deploy it.

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...CORS } });

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    if (pathname === '/ping' && request.method === 'POST') {
      const text = await request.text();
      if (text.length > 64) return json({ error: 'body too large' }, 413);
      let body;
      try { body = JSON.parse(text); } catch { return json({ error: 'bad json' }, 400); }
      if (body?.event !== 'install') return json({ error: 'unknown event' }, 400);
      const day = new Date().toISOString().slice(0, 10);
      await env.DB.prepare(
        'INSERT INTO installs (day, n) VALUES (?1, 1) ON CONFLICT(day) DO UPDATE SET n = n + 1',
      ).bind(day).run();
      return new Response(null, { status: 204, headers: CORS });
    }

    if (pathname === '/count' && request.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT day, n FROM installs ORDER BY day').all();
      const total = results.reduce((sum, r) => sum + r.n, 0);
      return json({ total, days: results });
    }

    return json({ error: 'not found' }, 404);
  },
};
