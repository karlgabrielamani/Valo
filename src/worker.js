// Valo Bot : alertes smart wallets + financement Hyperliquid
// Tourne sur Cloudflare Workers (plan gratuit). Aucune clé de trading dans cette version.
//
// Réglages Cloudflare nécessaires (voir LISEZMOI.md) :
//   - binding KV nommé VALO
//   - secrets : TELEGRAM_TOKEN, WEBHOOK_SECRET, TV_SECRET (alertes TradingView)
//   - ordres (facultatif) : HL_AGENT_KEY, HL_ACCOUNT, HL_TESTNET ; BYBIT_KEY, BYBIT_SECRET, BYBIT_TESTNET
// Fichier généré à partir de src/ (npm run build) : c'est celui-ci qu'on colle dans Cloudflare.
//   - variable : WALLETS_URL (adresse du fichier wallets.json sur GitHub)
//   - déclencheur cron : */15 * * * *

import { proposer, confirmer, positionsTexte, reglagesTexte, regler } from './ordres.js';

const HL = 'https://api.hyperliquid.xyz/info';
const N_WALLETS = 35;        // traders suivis (limite de 50 requêtes par exécution en gratuit)
const DELTA = 3;             // alerte si au moins 3 traders ouvrent ou ferment dans le même sens
const OI_MIN = 5e6;          // perps de plus de 5 M$ d'open interest pour les alertes de financement
// financement en % par jour (mêmes seuils que Valo), avec une marge de sortie pour éviter les alertes en rafale
const IN_L = 0.0685, OUT_L = 0.045, IN_S = -0.0137, OUT_S = -0.005;
// alertes poussées : seulement les cas extrêmes (gros perps, financement très tendu)
const X_OI_MIN = 20e6, X_IN_L = 0.25, X_OUT_L = 0.15, X_IN_S = -0.1, X_OUT_S = -0.05;
const WALLETS_TTL = 6 * 3600e3; // relire la liste des traders toutes les 6 h

function propre(env) {
  const o = Object.create(env);
  for (const k of ['TELEGRAM_TOKEN', 'WEBHOOK_SECRET', 'TV_SECRET', 'GH_TOKEN', 'HL_AGENT_KEY', 'HL_ACCOUNT', 'BYBIT_KEY', 'BYBIT_SECRET'])
    if (typeof env[k] === 'string') o[k] = env[k].trim();
  return o;
}

export default {
  async fetch(req, env, ctx) {
    env = propre(env);
    const url = new URL(req.url);
    if (url.pathname === '/setup') return setup(url, env);
    if (url.pathname === '/tradingview' && req.method === 'POST') {
      let j;
      try { j = JSON.parse(await req.text()); } catch (e) { return new Response('JSON invalide', { status: 400 }); }
      if (!env.TV_SECRET || j.secret !== env.TV_SECRET) return new Response('interdit', { status: 403 });
      ctx.waitUntil(onTradingView(j, env).catch(e => console.log('tv', e.stack)));
      return new Response('ok');
    }
    if (url.pathname === '/telegram' && req.method === 'POST') {
      if (req.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.WEBHOOK_SECRET) return new Response('interdit', { status: 403 });
      const upd = await req.json();
      ctx.waitUntil(onUpdate(upd, env).catch(e => console.log('update', e.stack)));
      return new Response('ok');
    }
    return new Response('Valo Bot en ligne.');
  },
  async scheduled(ev, env, ctx) {
    env = propre(env);
    ctx.waitUntil(tick(env).catch(e => console.log('tick', e.stack)));
  },
};

// ---------- état (une seule clé KV pour limiter les requêtes)
async function load(env) { return (await env.VALO.get('state', 'json')) || {}; }
async function save(env, s) { await env.VALO.put('state', JSON.stringify(s)); }

// ---------- outils
const hl = body => fetch(HL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  .then(r => { if (!r.ok) throw new Error('Hyperliquid ' + r.status); return r.json(); });
const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const usd = n => n >= 1e9 ? (n / 1e9).toFixed(1).replace('.', ',') + ' Md$' : n >= 1e6 ? Math.round(n / 1e6) + ' M$' : Math.round(n / 1e3) + ' k$';
const pday = d => (d > 0 ? '+' : d < 0 ? '−' : '') + Math.abs(d).toLocaleString('fr-FR', { maximumFractionDigits: Math.abs(d) < 0.1 ? 3 : 2 }) + ' %/jour';
const sgn = n => n > 0 ? '+' + n : String(n);

async function tg(env, method, payload) {
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  return r.json();
}
const send = (env, chat, text, markup) => tg(env, 'sendMessage', { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true, ...(markup ? { reply_markup: markup } : {}) });

// ---------- liste des traders (choisie chaque jour par GitHub Actions)
async function wallets(env, s) {
  if (s.wl && Date.now() - s.wlAt < WALLETS_TTL) return s.wl;
  try {
    const j = await fetch(env.WALLETS_URL, { cf: { cacheTtl: 300 } }).then(r => r.json());
    if (Array.isArray(j.wallets) && j.wallets.length) {
      s.wl = { v: j.date, list: j.wallets.slice(0, N_WALLETS).map(w => w.a) };
      s.wlAt = Date.now();
    }
  } catch (e) { console.log('wallets.json', e.message); }
  return s.wl;
}

// ---------- consensus : qui est long, qui est short, sur quel token
async function consensus(list) {
  const res = await Promise.all(list.map(a => hl({ type: 'clearinghouseState', user: a }).catch(() => null)));
  const agg = {};
  let ok = 0;
  for (const r of res) {
    if (!r) continue;
    ok++;
    for (const { position: p } of r.assetPositions || []) {
      const sz = +p.szi, n = Math.abs(+p.positionValue);
      const a = agg[p.coin] || (agg[p.coin] = [0, 0, 0, 0]); // [nb long, nb short, $ long, $ short]
      if (sz > 0) { a[0]++; a[2] += n; } else if (sz < 0) { a[1]++; a[3] += n; }
    }
  }
  for (const a of Object.values(agg)) { a[2] = Math.round(a[2]); a[3] = Math.round(a[3]); }
  return { agg, ok };
}

const line = (coin, a) => {
  const [l, s, L, S] = a;
  const lead = s > l ? '🔴' : l > s ? '🟢' : '⚪';
  return `${lead} <b>${esc(coin)}</b> : ${s} short · ${l} long <i>(${usd(S)} / ${usd(L)})</i>`;
};
function topText(snap, n = 10) {
  if (!snap) return 'Pas encore de données : la première lecture arrive dans les 15 minutes.';
  const rows = Object.entries(snap.agg).sort((x, y) => (y[1][0] + y[1][1]) - (x[1][0] + x[1][1])).slice(0, n);
  return `🐋 <b>Consensus des ${snap.ok} meilleurs traders</b>\n` + rows.map(([c, a]) => line(c, a)).join('\n') +
    `\n<i>Lecture de ${new Date(snap.at).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Amsterdam', hour: '2-digit', minute: '2-digit' })}</i>`;
}

// ---------- financement : quel camp est trop chargé
async function funding(s) {
  const [meta, ctx] = await hl({ type: 'metaAndAssetCtxs' });
  const prev = s.crowd || {}, now = {}, vals = {}, enter = [];
  const xprev = s.xcrowd || {}, xnow = {};
  meta.universe.forEach((u, i) => {
    if (u.isDelisted) return;
    const c = ctx[i], coin = u.name, mk = +c.markPx, oi = +c.openInterest * mk, d = +c.funding * 2400;
    if (!(oi >= OI_MIN) || !isFinite(d)) return;
    vals[coin] = [Math.round(d * 1e4) / 1e4, Math.round(oi)];
    const was = prev[coin];
    let st = null;
    if (d >= IN_L || (was === 'L' && d >= OUT_L)) st = 'L';
    else if (d <= IN_S || (was === 'S' && d <= OUT_S)) st = 'S';
    if (st) now[coin] = st;
    // alerte seulement quand le cas devient extrême
    const xw = xprev[coin];
    let xs = null;
    if (oi >= X_OI_MIN) {
      if (d >= X_IN_L || (xw === 'L' && d >= X_OUT_L)) xs = 'L';
      else if (d <= X_IN_S || (xw === 'S' && d <= X_OUT_S)) xs = 'S';
    }
    if (xs) { xnow[coin] = xs; if (xs !== xw) enter.push([coin, xs, d, oi]); }
  });
  s.crowd = now; s.xcrowd = xnow; s.fvals = vals;
  return enter;
}
function fundingText(s) {
  const v = s.fvals || {}, c = s.crowd || {};
  const L = Object.keys(c).filter(k => c[k] === 'L').sort((a, b) => v[b][0] - v[a][0]);
  const S = Object.keys(c).filter(k => c[k] === 'S').sort((a, b) => v[a][0] - v[b][0]);
  const f = k => `<b>${esc(k)}</b> ${pday(v[k][0])} <i>(OI ${usd(v[k][1])})</i>`;
  return `🔥 <b>Trop d'acheteurs</b> (les longs paient)\n${L.slice(0, 10).map(f).join('\n') || 'aucun'}\n\n` +
    `🧊 <b>Trop de vendeurs</b> (les shorts paient, risque de squeeze)\n${S.slice(0, 10).map(f).join('\n') || 'aucun'}`;
}

// ---------- toutes les 15 minutes
async function tick(env) {
  const s = await load(env);
  if (!s.owner) return; // personne n'a encore écrit /start au bot
  const out = [];

  const wl = await wallets(env, s);
  if (wl) {
    const { agg, ok } = await consensus(wl.list);
    const prev = s.snap;
    if (ok >= wl.list.length * 0.8) {
      // pas d'alerte le jour où la liste change : les compteurs ne sont pas comparables
      if (prev && prev.v === wl.v) {
        const moves = [];
        for (const coin of new Set([...Object.keys(agg), ...Object.keys(prev.agg)])) {
          const a = agg[coin] || [0, 0, 0, 0], p = prev.agg[coin] || [0, 0, 0, 0];
          const dl = a[0] - p[0], ds = a[1] - p[1];
          if (Math.abs(dl) >= DELTA || Math.abs(ds) >= DELTA) moves.push([coin, a, dl, ds]);
        }
        moves.sort((x, y) => Math.max(Math.abs(y[2]), Math.abs(y[3])) - Math.max(Math.abs(x[2]), Math.abs(x[3])));
        if (moves.length) out.push(`🐋 <b>Mouvement des smart wallets</b> (${ok} suivis)\n` + moves.slice(0, 8).map(([c, a, dl, ds]) =>
          `${line(c, a)}\n   ↳ en 15 min : ${ds ? sgn(ds) + ' short' : ''}${ds && dl ? ', ' : ''}${dl ? sgn(dl) + ' long' : ''}`).join('\n'));
      }
      s.snap = { v: wl.v, at: Date.now(), ok, agg };
    }
  }

  try {
    const enter = await funding(s);
    if (enter.length) out.push('🔥 <b>Financement extrême</b>\n' + enter.slice(0, 8).map(([c, st, d, oi]) =>
      st === 'L' ? `<b>${esc(c)}</b> : trop d'acheteurs, les longs paient ${pday(d)} <i>(OI ${usd(oi)})</i>`
                 : `<b>${esc(c)}</b> : trop de vendeurs, les shorts paient ${pday(d)}, risque de squeeze <i>(OI ${usd(oi)})</i>`).join('\n'));
  } catch (e) { console.log('funding', e.message); }

  // résumé du matin vers 8 h (heure d'Amsterdam)
  const nowA = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Amsterdam' }); // "2026-12-06 08:15:00"
  const day = nowA.slice(0, 10), hour = +nowA.slice(11, 13);
  if (hour === 8 && s.daily !== day && s.snap) { s.daily = day; out.unshift('☀️ <b>Résumé du matin</b>\n\n' + topText(s.snap, 8)); }

  await save(env, s);
  if (out.length && !s.paused) await send(env, s.owner, out.join('\n\n'));
}

// ---------- alertes TradingView (webhook)
// Message à mettre dans l'alerte TradingView :
// {"secret":"TON_TV_SECRET","signal":"buy","indicateur":"SwingSwiss","ticker":"{{ticker}}","tf":"{{interval}}","prix":{{close}}}
const TF = { '1': '1 min', '5': '5 min', '15': '15 min', '30': '30 min', '60': '1 h', '120': '2 h', '240': '4 h', '480': '8 h', '720': '12 h', 'D': '1 j', '1D': '1 j', 'W': '1 sem' };
function hlCoin(ticker) {
  let t = String(ticker || '').toUpperCase().split(':').pop().replace(/\.P$/, '').replace(/(USDT|USDC|PERP|USD)$/, '');
  return t.startsWith('1000') ? 'k' + t.slice(4) : t;
}
async function onTradingView(j, env, simulation = false) {
  const s = await load(env);
  if (!s.owner) return;
  const coin = hlCoin(j.ticker), achat = /buy|long|achat/i.test(j.signal || ''), tf = TF[j.tf] || j.tf || '?';
  const cle = `${coin}|${achat}|${tf}`;
  s.tv = s.tv || {};
  if (!simulation && s.tv[cle] && Date.now() - s.tv[cle] < 10 * 60e3) return;   // même signal reçu il y a moins de 10 min
  s.tv[cle] = Date.now();
  for (const k of Object.keys(s.tv)) if (Date.now() - s.tv[k] > 7 * 864e5) delete s.tv[k];

  const lignes = [`📺 <b>TradingView</b> · ${esc(j.indicateur || 'alerte')}`,
    `${achat ? '🟢 <b>ACHAT</b>' : '🔴 <b>VENTE</b>'} <b>${esc(coin)}</b> · ${esc(tf)}${j.prix ? ' · prix ' + esc(j.prix) : ''}`];
  // contexte Hyperliquid : financement, open interest, smart wallets
  try {
    const [meta, ctx] = await hl({ type: 'metaAndAssetCtxs' });
    const i = meta.universe.findIndex(u => u.name === coin || u.name === 'k' + coin);
    if (i < 0) lignes.push("ℹ️ Pas de perp Hyperliquid pour ce token : impossible de le shorter là-bas.");
    else {
      const c = ctx[i], d = +c.funding * 2400, oi = +c.openInterest * +c.markPx, nom = meta.universe[i].name;
      const camp = d >= IN_L ? "trop d'acheteurs" : d <= IN_S ? 'trop de vendeurs' : 'normal';
      lignes.push(`Financement : ${pday(d)} (${camp}) · OI ${usd(oi)} · levier max ×${meta.universe[i].maxLeverage}`);
      if (achat && d >= IN_L) lignes.push("⚠️ Beaucoup d'acheteurs à levier déjà : risque de baisse brutale.");
      if (!achat && d <= IN_S) lignes.push('⚠️ Beaucoup de vendeurs déjà : risque de squeeze à la hausse.');
      const a = s.snap?.agg?.[nom];
      if (a) {
        lignes.push(`Smart wallets : ${a[1]} short · ${a[0]} long`);
        if ((achat && a[1] > a[0] + 2) || (!achat && a[0] > a[1] + 2)) lignes.push('⚠️ Le signal va contre la majorité des smart wallets.');
        if ((achat && a[0] > a[1] + 2) || (!achat && a[1] > a[0] + 2)) lignes.push('✅ Les smart wallets vont dans le même sens.');
      } else if (s.snap) lignes.push('Smart wallets : aucune position sur ce token.');
    }
  } catch (e) { lignes.push('(contexte Hyperliquid indisponible)'); }
  let boutons = null;
  try {
    const p = await proposer(env, s, { ticker: j.ticker, achat, tf: j.tf, indicateur: j.indicateur });
    lignes.push('', p.texte);
    boutons = p.boutons;
  } catch (e) { lignes.push('(proposition d\'ordre impossible : ' + esc(e.message) + ')'); }
  lignes.push('<i>Signal de ton indicateur, à valider sur ton graphique. Pas un conseil financier.</i>');
  s.tvLog = [[Date.now(), coin, achat ? 'achat' : 'vente', tf], ...(s.tvLog || [])].slice(0, 20);
  await save(env, s);
  // même en pause, une proposition d'ordre est envoyée : elle vient de ton indicateur
  await send(env, s.owner, lignes.join('\n'), boutons);
}

// ---------- commandes Telegram
const HELP = `<b>Valo Bot</b> : je surveille les meilleurs traders d'Hyperliquid et le financement des perps.

/rektproof : chercher les setups RektProof et dessiner les scénarios (ou /rektproof HYPE BTC)
/top : qui est long ou short en ce moment
/wallets ETH : le détail pour un token
/funding : les perps où un camp est trop chargé
/signaux : les derniers signaux TradingView
/positions : tes positions ouvertes · /reglages : taille, levier, stop, objectif
/simuler POPCAT buy 240 : faux signal pour tester les boutons
/pause : couper les alertes · /reprise : les rallumer
/etat : dernière lecture
/id : ton numéro de conversation

Je t'écris tout seul quand au moins ${DELTA} traders bougent dans le même sens en 15 minutes, quand le financement d'un gros perp devient extrême, et chaque matin vers 8 h.
Ce n'est pas un conseil financier.`;

// /rektproof [COIN ...] : lance l'analyse RektProof sur GitHub (graphiques renvoyés ici en 2-3 min)
async function rektproof(env, chat, coins) {
  if (!env.GH_TOKEN) return send(env, chat, "Il manque le secret GH_DISPATCH_TOKEN dans GitHub pour lancer l'analyse.");
  const r = await fetch('https://api.github.com/repos/karlgabrielamani/Valo/actions/workflows/rektproof.yml/dispatches', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'valo-bot', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: 'main', inputs: { coins: coins.join(' ').slice(0, 200) } }),
  });
  if (r.status !== 204) return send(env, chat, `GitHub refuse de lancer l'analyse (${r.status}). Vérifie le jeton GH_DISPATCH_TOKEN.`);
  return send(env, chat, `🔎 Analyse RektProof lancée${coins.length ? ' sur ' + coins.join(', ').toUpperCase() : ' sur les paires les plus actives'}.\nLes graphiques arrivent ici dans 2 à 3 minutes.`);
}

async function onUpdate(upd, env) {
  if (upd.callback_query) return onBouton(upd.callback_query, env);
  const m = upd.message;
  if (!m || !m.text) return;
  const chat = m.chat.id, text = m.text.trim();
  const s = await load(env);
  if (!s.owner) {
    if (!text.startsWith('/start')) return;
    s.owner = chat; await save(env, s);
    return send(env, chat, '✅ Bot activé : il ne répondra plus qu\'à toi.\n\n' + HELP);
  }
  if (chat !== s.owner) return send(env, chat, 'Ce bot est privé.');
  const [cmd0, arg, ...reste] = text.split(/\s+/);
  const cmd = cmd0.split('@')[0].toLowerCase();
  const r = regler(s, cmd, [arg, ...reste].filter(Boolean));
  if (r !== null) { await save(env, s); return send(env, chat, r); }
  switch (cmd) {
    case '/reglages': return send(env, chat, reglagesTexte(env, s));
    case '/positions': return send(env, chat, await positionsTexte(env));
    case '/simuler': {
      // /simuler POPCAT buy 240 : fabrique un faux signal pour tester les boutons
      if (!arg) return send(env, chat, 'Exemple : /simuler POPCAT buy 240 (token, buy ou sell, unité en minutes)');
      return onTradingView({ secret: env.TV_SECRET, signal: reste[0] || 'buy', indicateur: 'simulation', ticker: arg.toUpperCase() + 'USDT.P', tf: reste[1] || '240', prix: '' }, env, true);
    }
    case '/start': case '/aide': case '/help': return send(env, chat, HELP);
    case '/rektproof': return rektproof(env, chat, [arg, ...reste].filter(Boolean));
    case '/top': return send(env, chat, topText(s.snap));
    case '/wallets': {
      if (!arg) return send(env, chat, 'Écris le token, par exemple : /wallets ETH');
      const k = arg.toUpperCase(), a = s.snap?.agg?.[k];
      if (!s.snap) return send(env, chat, topText(null));
      if (!a) return send(env, chat, `Aucun des ${s.snap.ok} traders suivis n'a de position sur ${esc(k)}.`);
      const f = s.fvals?.[k];
      return send(env, chat, line(k, a) + (f ? `\nFinancement : ${pday(f[0])} · OI ${usd(f[1])}` : ''));
    }
    case '/funding': return send(env, chat, s.fvals ? fundingText(s) : 'Pas encore de données : la première lecture arrive dans les 15 minutes.');
    case '/id': return send(env, chat, `Ton numéro de conversation Telegram : <code>${chat}</code>\nC'est la valeur à mettre dans le secret GitHub TELEGRAM_CHAT_ID (pour le scanner).`);
    case '/signaux': return send(env, chat, (s.tvLog || []).length
      ? '📺 <b>Derniers signaux TradingView</b>\n' + s.tvLog.map(([t, c, d, tf]) => `${new Date(t).toLocaleString('fr-FR', { timeZone: 'Europe/Amsterdam', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} · ${d === 'achat' ? '🟢' : '🔴'} ${esc(c)} · ${esc(tf)}`).join('\n')
      : 'Aucun signal TradingView reçu pour le moment.');
    case '/pause': s.paused = true; await save(env, s); return send(env, chat, '⏸️ Alertes coupées. /reprise pour les rallumer.');
    case '/reprise': s.paused = false; await save(env, s); return send(env, chat, '▶️ Alertes rallumées.');
    case '/etat': return send(env, chat, s.snap
      ? `Dernière lecture : ${new Date(s.snap.at).toLocaleString('fr-FR', { timeZone: 'Europe/Amsterdam' })}\nTraders suivis : ${s.snap.ok} (liste du ${esc(s.wl?.v || '?')})\nAlertes : ${s.paused ? 'coupées' : 'actives'}`
      : 'Pas encore de lecture.');
    default: return send(env, chat, 'Commande inconnue. /aide pour la liste.');
  }
}

async function onBouton(q, env) {
  const s = await load(env);
  const [type, id, ou] = String(q.data || '').split('|');
  if (type !== 'o' || q.from?.id !== s.owner) return tg(env, 'answerCallbackQuery', { callback_query_id: q.id, text: 'Non autorisé.' });
  await tg(env, 'answerCallbackQuery', { callback_query_id: q.id, text: ou === 'no' ? 'Ignoré' : 'Envoi de l\'ordre…' });
  // on retire les boutons tout de suite pour éviter un double clic
  await tg(env, 'editMessageReplyMarkup', { chat_id: q.message.chat.id, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } });
  const res = await confirmer(env, s, id, ou);
  await save(env, s);
  return send(env, q.message.chat.id, res);
}

// ---------- installation : ouvrir https://<ton-worker>/setup?key=<WEBHOOK_SECRET> une seule fois
async function setup(url, env) {
  if (url.searchParams.get('key') !== env.WEBHOOK_SECRET) return new Response('Clé incorrecte.', { status: 403 });
  const hook = await tg(env, 'setWebhook', { url: url.origin + '/telegram', secret_token: env.WEBHOOK_SECRET, allowed_updates: ['message', 'callback_query'] });
  await tg(env, 'setMyCommands', { commands: [
    { command: 'rektproof', description: 'Setups RektProof + scénarios, ex. /rektproof HYPE' },
    { command: 'top', description: 'Qui est long ou short en ce moment' },
    { command: 'wallets', description: 'Détail pour un token, ex. /wallets ETH' },
    { command: 'funding', description: 'Perps où un camp est trop chargé' },
    { command: 'signaux', description: 'Derniers signaux TradingView' },
    { command: 'positions', description: 'Positions ouvertes (Hyperliquid, Bybit)' },
    { command: 'reglages', description: 'Taille, levier, stop, objectif' },
    { command: 'simuler', description: 'Faux signal pour tester, ex. /simuler POPCAT buy 240' },
    { command: 'pause', description: 'Couper les alertes' },
    { command: 'reprise', description: 'Rallumer les alertes' },
    { command: 'etat', description: 'Dernière lecture' },
    { command: 'id', description: 'Numéro de conversation (pour le scanner)' },
    { command: 'aide', description: 'Aide' },
  ] });
  let wl = 'introuvable';
  try { const j = await fetch(env.WALLETS_URL).then(r => r.json()); wl = `${j.wallets?.length} traders (liste du ${j.date})`; } catch (e) {}
  return new Response(`Webhook Telegram : ${hook.ok ? 'OK' : 'ERREUR ' + hook.description}\nListe des traders : ${wl}\n\nÉcris maintenant /start à ton bot dans Telegram.`,
    { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
