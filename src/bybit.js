// Bybit (API v5, contrats linéaires USDT) : ordres au marché avec stop et objectif attachés.
// Clé API à créer SANS droit de retrait.
export const byBase = env => env.BYBIT_TESTNET === '1' ? 'https://api-testnet.bybit.com' : 'https://api.bybit.com';

async function hmacHex(secret, msg) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}
export { hmacHex };

async function appel(env, method, path, params = {}, prive = false) {
  const qs = method === 'GET' ? new URLSearchParams(params).toString() : '';
  const body = method === 'GET' ? '' : JSON.stringify(params);
  const headers = { 'Content-Type': 'application/json' };
  if (prive) {
    const ts = Date.now().toString(), rw = '10000';
    headers['X-BAPI-API-KEY'] = env.BYBIT_KEY;
    headers['X-BAPI-TIMESTAMP'] = ts;
    headers['X-BAPI-RECV-WINDOW'] = rw;
    headers['X-BAPI-SIGN'] = await hmacHex(env.BYBIT_SECRET, ts + env.BYBIT_KEY + rw + (method === 'GET' ? qs : body));
  }
  const r = await fetch(byBase(env) + path + (qs ? '?' + qs : ''), { method, headers, body: method === 'GET' ? undefined : body });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch (e) {
    throw new Error(r.status === 403 ? 'Bybit refuse la connexion (403) : sans doute un blocage géographique du serveur Cloudflare.' : 'Bybit : ' + t.slice(0, 150));
  }
  return j;
}

export const bySymbole = ticker => String(ticker || '').toUpperCase().split(':').pop().replace(/\.P$/, '').replace(/PERP$/, '');

export async function byMarche(env, symbole) {
  const [i, t] = await Promise.all([
    appel(env, 'GET', '/v5/market/instruments-info', { category: 'linear', symbol: symbole }),
    appel(env, 'GET', '/v5/market/tickers', { category: 'linear', symbol: symbole }),
  ]);
  const ins = i.result?.list?.[0], tk = t.result?.list?.[0];
  if (!ins || !tk || ins.status !== 'Trading') return null;
  return { symbole, pas: +ins.lotSizeFilter.qtyStep, min: +ins.lotSizeFilter.minOrderQty, minNotional: +(ins.lotSizeFilter.minNotionalValue || 5),
    tick: +ins.priceFilter.tickSize, maxLev: +ins.leverageFilter.maxLeverage, prix: +tk.lastPrice, funding: +tk.fundingRate };
}

const arrondi = (x, pas, bas = true) => {
  const d = Math.max(0, (String(pas).split('.')[1] || '').length);
  const n = (bas ? Math.floor : Math.round)(x / pas + 1e-9) * pas;
  return n.toFixed(d);
};

export async function byOrdre(env, { symbole, achat, marge, lev, stop, tp }) {
  const m = await byMarche(env, symbole);
  if (!m) throw new Error(`${symbole} n'est pas disponible en perp sur Bybit.`);
  lev = Math.max(1, Math.min(lev, m.maxLev));
  const qty = arrondi(marge * lev / m.prix, m.pas);
  if (+qty < m.min || +qty * m.prix < m.minNotional) throw new Error(`Position trop petite pour Bybit (minimum ${m.min} ou ${m.minNotional} $).`);
  const lv = await appel(env, 'POST', '/v5/position/set-leverage', { category: 'linear', symbol: symbole, buyLeverage: String(lev), sellLeverage: String(lev) }, true);
  if (lv.retCode !== 0 && lv.retCode !== 110043) throw new Error('Bybit (levier) : ' + lv.retMsg);
  const o = await appel(env, 'POST', '/v5/order/create', {
    category: 'linear', symbol: symbole, side: achat ? 'Buy' : 'Sell', orderType: 'Market', qty,
    takeProfit: arrondi(tp, m.tick, false), stopLoss: arrondi(stop, m.tick, false),
    tpslMode: 'Full', tpTriggerBy: 'MarkPrice', slTriggerBy: 'MarkPrice', positionIdx: 0,
  }, true);
  if (o.retCode !== 0) throw new Error('Bybit : ' + o.retMsg);
  return { plateforme: 'Bybit', taille: qty, prix: m.prix, lev, nom: symbole, testnet: env.BYBIT_TESTNET === '1' };
}

export async function byPositions(env) {
  if (!env.BYBIT_KEY) return [];
  const r = await appel(env, 'GET', '/v5/position/list', { category: 'linear', settleCoin: 'USDT' }, true);
  return (r.result?.list || []).filter(p => +p.size > 0).map(p => ({ coin: p.symbol, sz: p.side === 'Sell' ? -p.size : +p.size, entree: +p.avgPrice, pnl: +p.unrealisedPnl, lev: p.leverage }));
}

export async function byBougies(env, symbole, tf) {
  const iv = { '15': '15', '30': '30', '60': '60', '120': '120', '240': '240', '720': '720', 'D': 'D', '1D': 'D' }[tf] || '60';
  const r = await appel(env, 'GET', '/v5/market/kline', { category: 'linear', symbol: symbole, interval: iv, limit: 40 });
  return (r.result?.list || []).reverse().map(k => ({ h: +k[2], l: +k[3], c: +k[4] }));
}
