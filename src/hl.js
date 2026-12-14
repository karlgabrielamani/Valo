// Hyperliquid : lecture publique + ordres signés avec une clé « agent » (API wallet).
// La signature reproduit exactement celle du SDK Python officiel (hyperliquid-python-sdk).
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { encode } from '@msgpack/msgpack';

const te = new TextEncoder();
export const hlBase = env => env.HL_TESTNET === '1' ? 'https://api.hyperliquid-testnet.xyz' : 'https://api.hyperliquid.xyz';

export async function hlInfo(env, body) {
  const r = await fetch(hlBase(env) + '/info', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('Hyperliquid ' + r.status);
  return r.json();
}

const unhex = h => { h = h.replace(/^0x/, ''); const o = new Uint8Array(h.length / 2); for (let i = 0; i < o.length; i++) o[i] = parseInt(h.substr(i * 2, 2), 16); return o; };
const cat = (...a) => { const n = a.reduce((s, x) => s + x.length, 0), o = new Uint8Array(n); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };

export function actionHash(action, nonce) {
  const m = encode(action);
  const b = new Uint8Array(m.length + 9);
  b.set(m);
  new DataView(b.buffer).setBigUint64(m.length, BigInt(nonce));
  b[m.length + 8] = 0; // pas de vault
  return keccak_256(b);
}

function domainSeparator() {
  const d = new Uint8Array(160);
  d.set(keccak_256(te.encode('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)')), 0);
  d.set(keccak_256(te.encode('Exchange')), 32);
  d.set(keccak_256(te.encode('1')), 64);
  new DataView(d.buffer).setBigUint64(96 + 24, 1337n);
  return keccak_256(d); // verifyingContract = adresse nulle (déjà à zéro)
}

export function signL1(action, nonce, privKey, mainnet) {
  const st = new Uint8Array(96);
  st.set(keccak_256(te.encode('Agent(string source,bytes32 connectionId)')), 0);
  st.set(keccak_256(te.encode(mainnet ? 'a' : 'b')), 32);
  st.set(actionHash(action, nonce), 64);
  const digest = keccak_256(cat(new Uint8Array([0x19, 0x01]), domainSeparator(), keccak_256(st)));
  const sig = secp256k1.sign(digest, unhex(privKey));
  return { r: '0x' + sig.r.toString(16).padStart(64, '0'), s: '0x' + sig.s.toString(16).padStart(64, '0'), v: 27 + sig.recovery };
}

// Prix : 5 chiffres significatifs et au plus (6 - szDecimals) décimales, comme le SDK.
export function hlPx(px, szDec) {
  const d = Math.max(0, 6 - szDec);
  return wire(Number(Number(Number(px).toPrecision(5)).toFixed(d)));
}
export function hlSz(sz, szDec) {
  const f = 10 ** szDec;
  return wire(Math.floor(sz * f + 1e-9) / f);
}
// équivalent de float_to_wire : 8 décimales au plus, sans zéros inutiles
export function wire(x) {
  let s = Number(x).toFixed(8).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
}

async function exchange(env, action) {
  const nonce = Date.now();
  const signature = signL1(action, nonce, env.HL_AGENT_KEY, env.HL_TESTNET !== '1');
  const r = await fetch(hlBase(env) + '/exchange', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, nonce, signature, vaultAddress: null }),
  });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch (e) { throw new Error('Hyperliquid : ' + t.slice(0, 200)); }
  if (j.status !== 'ok') throw new Error('Hyperliquid : ' + (typeof j.response === 'string' ? j.response : JSON.stringify(j).slice(0, 200)));
  return j.response;
}

export async function hlMarche(env, coin) {
  const [meta, ctx] = await hlInfo(env, { type: 'metaAndAssetCtxs' });
  const i = meta.universe.findIndex(u => !u.isDelisted && (u.name === coin || u.name === 'k' + coin));
  if (i < 0) return null;
  const u = meta.universe[i], c = ctx[i];
  return { asset: i, nom: u.name, szDec: u.szDecimals, maxLev: u.maxLeverage, mark: +c.markPx, funding: +c.funding, oi: +c.openInterest * +c.markPx };
}

// Ordre « au marché » (limite IOC avec 1 % de marge) + stop et objectif attachés (grouping normalTpsl)
export async function hlOrdre(env, { coin, achat, marge, lev, stop, tp }) {
  const m = await hlMarche(env, coin);
  if (!m) throw new Error(`${coin} n'existe pas en perp sur Hyperliquid.`);
  lev = Math.max(1, Math.min(lev, m.maxLev));
  const taille = Number(hlSz(marge * lev / m.mark, m.szDec));
  if (!(taille > 0) || taille * m.mark < 10) throw new Error(`Position trop petite (${(taille * m.mark).toFixed(2)} $) : Hyperliquid demande au moins 10 $. Augmente la marge ou le levier.`);
  await exchange(env, { type: 'updateLeverage', asset: m.asset, isCross: false, leverage: lev });
  const sz = hlSz(taille, m.szDec);
  const entree = hlPx(m.mark * (achat ? 1.01 : 0.99), m.szDec);
  const trig = (px, tpsl) => ({
    a: m.asset, b: !achat, p: hlPx(tpsl === 'sl' ? px * (achat ? 0.95 : 1.05) : px, m.szDec), s: sz, r: true,
    t: { trigger: { isMarket: true, triggerPx: hlPx(px, m.szDec), tpsl } },
  });
  const action = {
    type: 'order',
    orders: [
      { a: m.asset, b: achat, p: entree, s: sz, r: false, t: { limit: { tif: 'Ioc' } } },
      trig(tp, 'tp'),
      trig(stop, 'sl'),
    ],
    grouping: 'normalTpsl',
  };
  const res = await exchange(env, action);
  const st = res?.data?.statuses || [];
  const err = st.find(x => x.error);
  if (err) throw new Error('Hyperliquid : ' + err.error);
  const rempli = st[0]?.filled;
  return { plateforme: 'Hyperliquid', taille: sz, prix: rempli ? rempli.avgPx : entree, lev, nom: m.nom, testnet: env.HL_TESTNET === '1' };
}

export async function hlPositions(env) {
  if (!env.HL_ACCOUNT) return [];
  const r = await hlInfo(env, { type: 'clearinghouseState', user: env.HL_ACCOUNT });
  return (r.assetPositions || []).map(({ position: p }) => ({ coin: p.coin, sz: +p.szi, entree: +p.entryPx, pnl: +p.unrealizedPnl, lev: p.leverage?.value }));
}

const HL_TF = { '15': '15m', '30': '30m', '60': '1h', '120': '2h', '240': '4h', '480': '8h', '720': '12h', 'D': '1d', '1D': '1d' };
export async function hlBougies(env, nom, tf) {
  const iv = HL_TF[tf] || '1h', ms = { '15m': 9e5, '30m': 18e5, '1h': 36e5, '2h': 72e5, '4h': 144e5, '8h': 288e5, '12h': 432e5, '1d': 864e5 }[iv];
  const fin = Date.now();
  const r = await hlInfo(env, { type: 'candleSnapshot', req: { coin: nom, interval: iv, startTime: fin - 40 * ms, endTime: fin } });
  return r.map(c => ({ h: +c.h, l: +c.l, c: +c.c }));
}
