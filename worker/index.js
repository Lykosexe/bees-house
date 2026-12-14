// Bees House — Cloudflare Worker: sync API (KV) + Telegram bot webhook
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json', ...CORS } });

const recEarned = r => (r.dadan || 0) * (r.pDadan || 0) + (r.ruta || 0) * (r.pRuta || 0) + (r.magazynna || 0) * (r.pMag || 0);
const fmt = n => Math.round(n).toLocaleString('uk-UA');

async function tg(env, method, body) {
  return fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

function report(db) {
  if (!db || !db.workers) return 'Даних ще немає.';
  let tF = 0, tD = 0;
  const lines = db.workers.map(w => {
    const recs = (db.records || []).filter(r => r.workerId === w.id);
    const fr = recs.filter(r => r.type === 'frames');
    const frames = fr.reduce((s, r) => s + (r.dadan || 0) + (r.ruta || 0) + (r.magazynna || 0), 0);
    const earned = fr.reduce((s, r) => s + recEarned(r), 0);
    const paid = recs.filter(r => r.type === 'payment').reduce((s, r) => s + (r.amount || 0), 0);
    tF += frames; tD += earned - paid;
    return `• ${w.name}: ${frames} рам., борг ${fmt(earned - paid)} ₴`;
  });
  return `📊 Звіт\n${lines.join('\n')}\n\nРазом: ${tF} рамок, борг ${fmt(tD)} ₴`;
}

async function handleUpdate(env, upd) {
  const msg = upd.message;
  if (!msg || !msg.text) return;
  const chat = msg.chat.id;
  const text = msg.text.trim();
  const appUrl = env.WEBAPP_URL || 'https://lykosexe.github.io/bees-house';
  if (text.startsWith('/report') || text.startsWith('/zvit')) {
    const db = await env.DB_KV.get('db', 'json');
    return tg(env, 'sendMessage', { chat_id: chat, text: report(db) });
  }
  return tg(env, 'sendMessage', {
    chat_id: chat, text: 'Bees House 🐝\nОблік рамок, виплат і складу.',
    reply_markup: { inline_keyboard: [[{ text: '📱 Відкрити додаток', web_app: { url: appUrl } }]] },
  });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === '/' ) return json({ ok: true, service: 'bees-house' });

    if (url.pathname === '/db' && req.method === 'GET') {
      const db = await env.DB_KV.get('db', 'json');
      return json(db || { error: 'empty' }, db ? 200 : 404);
    }

    if (url.pathname === '/db' && req.method === 'POST') {
      let body;
      try { body = await req.json(); } catch { return json({ ok: false, error: 'bad json' }, 400); }
      if (!Array.isArray(body.workers) || !Array.isArray(body.records)) return json({ ok: false, error: 'invalid db' }, 400);
      const prev = await env.DB_KV.get('db');
      if (prev) await env.DB_KV.put('db_prev', prev); // one-step safety backup
      await env.DB_KV.put('db', JSON.stringify(body));
      return json({ ok: true });
    }

    // One-time: https://<worker>/setup?key=WEBHOOK_SECRET registers the Telegram webhook
    if (url.pathname === '/setup') {
      if (!env.WEBHOOK_SECRET || url.searchParams.get('key') !== env.WEBHOOK_SECRET) return json({ error: 'forbidden' }, 403);
      const r = await tg(env, 'setWebhook', { url: `${url.origin}/telegram`, secret_token: env.WEBHOOK_SECRET, allowed_updates: ['message'] });
      return json(await r.json());
    }

    if (url.pathname === '/telegram' && req.method === 'POST') {
      if (req.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.WEBHOOK_SECRET) return json({ error: 'forbidden' }, 403);
      await handleUpdate(env, await req.json());
      return json({ ok: true });
    }

    return json({ error: 'not found' }, 404);
  },
};
