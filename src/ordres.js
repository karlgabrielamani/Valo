// Propositions d'ordres à partir d'un signal, confirmation par boutons Telegram, exécution.
import { hlMarche, hlOrdre, hlPositions, hlBougies } from './hl.js';
import { byMarche, byOrdre, byPositions, byBougies, bySymbole } from './bybit.js';

export const CFG_DEFAUT = { marge: 10, lev: 3, stopMin: 1, stopMax: 8, rr: 2, delai: 30, levMax: 5, margeMax: 100 };
export const cfg = s => ({ ...CFG_DEFAUT, ...(s.cfg || {}) });

const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
export const fp = v => !isFinite(v) ? '—' : v >= 1000 ? Math.round(v).toLocaleString('fr-FR') : String(+Number(v).toPrecision(5)).replace('.', ',');
export const hlCoin = t => { t = bySymbole(t).replace(/(USDT|USDC|USD)$/, ''); return t.startsWith('1000') ? t.slice(4) : t; };

const hlOk = env => !!env.HL_AGENT_KEY;
const byOk = env => !!(env.BYBIT_KEY && env.BYBIT_SECRET);

// stop sur le dernier swing (pivot), borné entre stopMin et stopMax %
function stopSwing(bougies, prix, achat, c) {
  let niveau = null;
  for (let i = bougies.length - 3; i >= 2; i--) {
    const f = bougies.slice(i - 2, i + 3);
    if (achat && bougies[i].l === Math.min(...f.map(x => x.l)) && bougies[i].l < prix) { niveau = bougies[i].l * 0.998; break; }
    if (!achat && bougies[i].h === Math.max(...f.map(x => x.h)) && bougies[i].h > prix) { niveau = bougies[i].h * 1.002; break; }
  }
  let d = niveau ? Math.abs(prix - niveau) / prix * 100 : c.stopMin * 2;
  d = Math.min(c.stopMax, Math.max(c.stopMin, d));
  return { stop: achat ? prix * (1 - d / 100) : prix * (1 + d / 100), d, swing: !!niveau };
}

// Prépare une proposition. Retourne { texte, boutons } et l'enregistre dans s.pending.
export async function proposer(env, s, { ticker, achat, tf, indicateur }) {
  const c = cfg(s);
  const coin = hlCoin(ticker), sym = bySymbole(ticker).match(/USDT$/) ? bySymbole(ticker) : bySymbole(ticker) + 'USDT';
  const [hm, bm] = await Promise.all([hlMarche(env, coin).catch(() => null), byMarche(env, sym).catch(() => null)]);
  const prix = hm?.mark || bm?.prix;
  if (!prix) return { texte: `ℹ️ ${esc(coin)} introuvable en perp sur Hyperliquid et sur Bybit : pas d'ordre proposé.`, boutons: null };
  const bougies = hm ? await hlBougies(env, hm.nom, tf).catch(() => []) : await byBougies(env, sym, tf).catch(() => []);
  const { stop, d, swing } = stopSwing(bougies, prix, achat, c);
  const tp = achat ? prix + c.rr * (prix - stop) : prix - c.rr * (stop - prix);
  const id = Math.random().toString(36).slice(2, 8);
  s.pending = s.pending || {};
  for (const [k, v] of Object.entries(s.pending)) if (Date.now() - v.t > c.delai * 60e3) delete s.pending[k];
  s.pending[id] = { t: Date.now(), coin: hm?.nom || null, sym: bm ? sym : null, achat, prix, stop, tp, marge: c.marge, lev: c.lev, tf };
  const risque = c.marge * c.lev * d / 100;
  const lignes = [
    `<b>Proposition</b> : ${achat ? '🟢 ACHAT (long)' : '🔴 VENTE (short)'} ${esc(coin)}`,
    `Marge ${c.marge} $ × ${c.lev} = position de ${c.marge * c.lev} $ (marge isolée)`,
    `Entrée ≈ ${fp(prix)} · Stop ${fp(stop)} (${d.toFixed(1)} %${swing ? ', dernier swing' : ', par défaut'}) · Objectif ${fp(tp)} (${c.rr}R)`,
    `Perte si le stop est touché : ≈ ${risque.toFixed(2)} $ · gain à l'objectif : ≈ ${(risque * c.rr).toFixed(2)} $`,
    `⏳ Valable ${c.delai} min. Le stop et l'objectif sont placés chez la plateforme avec l'ordre.`,
  ];
  if (env.HL_TESTNET === '1' && hm) lignes.push('🧪 Hyperliquid en mode TESTNET (argent fictif).');
  if (env.BYBIT_TESTNET === '1' && bm) lignes.push('🧪 Bybit en mode TESTNET (argent fictif).');
  const row = [];
  if (hm && hlOk(env)) row.push({ text: '✅ Hyperliquid', callback_data: `o|${id}|hl` });
  if (bm && byOk(env)) row.push({ text: '✅ Bybit', callback_data: `o|${id}|by` });
  if (!row.length) lignes.push('ℹ️ Aucune plateforme configurée pour ce token (clés API manquantes) : proposition pour information.');
  row.push({ text: '❌ Ignorer', callback_data: `o|${id}|no` });
  return { texte: lignes.join('\n'), boutons: { inline_keyboard: [row] } };
}

// Bouton pressé
export async function confirmer(env, s, id, ou) {
  const p = s.pending?.[id], c = cfg(s);
  if (!p) return '⌛ Proposition expirée ou déjà traitée.';
  delete s.pending[id];
  if (ou === 'no') return '❌ Ignoré.';
  if (Date.now() - p.t > c.delai * 60e3) return `⌛ Proposition expirée (plus de ${c.delai} min).`;
  // le prix a-t-il trop bougé depuis le signal ?
  const actuel = ou === 'hl' ? (await hlMarche(env, p.coin))?.mark : (await byMarche(env, p.sym))?.prix;
  if (!actuel) return '⚠️ Prix introuvable, ordre annulé.';
  const mi = p.prix + (p.tp - p.prix) / 2;
  if (p.achat ? (actuel <= p.stop || actuel >= mi) : (actuel >= p.stop || actuel <= mi))
    return `⚠️ Ordre annulé : le prix (${fp(actuel)}) a trop bougé depuis le signal (stop ${fp(p.stop)}, objectif ${fp(p.tp)}).`;
  const lev = Math.min(p.lev, c.levMax), marge = Math.min(p.marge, c.margeMax);
  try {
    const r = ou === 'hl'
      ? await hlOrdre(env, { coin: p.coin, achat: p.achat, marge, lev, stop: p.stop, tp: p.tp })
      : await byOrdre(env, { symbole: p.sym, achat: p.achat, marge, lev, stop: p.stop, tp: p.tp });
    return `✅ <b>Ordre passé sur ${r.plateforme}${r.testnet ? ' (testnet)' : ''}</b>\n${p.achat ? 'Long' : 'Short'} ${esc(r.nom)} · taille ${r.taille} · prix ≈ ${fp(+r.prix)} · levier ×${r.lev}\nStop ${fp(p.stop)} · Objectif ${fp(p.tp)}\n/positions pour suivre.`;
  } catch (e) {
    return '⚠️ Ordre NON passé : ' + esc(e.message);
  }
}

export async function positionsTexte(env) {
  const [h, b] = await Promise.all([hlPositions(env).catch(e => ({ err: e.message })), byPositions(env).catch(e => ({ err: e.message }))]);
  const f = (nom, l) => l.err ? `${nom} : erreur (${esc(l.err)})` : !l.length ? `${nom} : aucune position` :
    `${nom} :\n` + l.map(p => `${p.sz > 0 ? '🟢' : '🔴'} ${esc(p.coin)} ${Math.abs(p.sz)} @ ${fp(p.entree)} · ×${p.lev ?? '?'} · PnL ${p.pnl >= 0 ? '+' : ''}${p.pnl.toFixed(2)} $`).join('\n');
  const out = [];
  if (env.HL_ACCOUNT) out.push(f('Hyperliquid' + (env.HL_TESTNET === '1' ? ' (testnet)' : ''), h));
  if (byOk(env)) out.push(f('Bybit' + (env.BYBIT_TESTNET === '1' ? ' (testnet)' : ''), b));
  return out.join('\n\n') || 'Aucune plateforme configurée (voir le guide, étape 8).';
}

export function reglagesTexte(env, s) {
  const c = cfg(s);
  return `⚙️ <b>Réglages des ordres</b>
Marge par trade : ${c.marge} $ · levier ×${c.lev} (plafonds : ${c.margeMax} $ et ×${c.levMax})
Stop : dernier swing, entre ${c.stopMin} % et ${c.stopMax} % · Objectif : ${c.rr}R
Délai pour confirmer : ${c.delai} min
Hyperliquid : ${hlOk(env) ? 'configuré' + (env.HL_TESTNET === '1' ? ' (TESTNET)' : '') : 'non configuré'} · Bybit : ${byOk(env) ? 'configuré' + (env.BYBIT_TESTNET === '1' ? ' (TESTNET)' : '') : 'non configuré'}

Changer : /taille 20 x3 · /stop 1 8 · /objectif 2 · /delai 30`;
}

// commandes de réglage ; retourne le texte de réponse, ou null si la commande n'est pas un réglage
export function regler(s, cmd, args) {
  const c = cfg(s), n = x => parseFloat(String(x).replace(',', '.').replace(/^x/i, ''));
  s.cfg = s.cfg || {};
  if (cmd === '/taille') {
    const m = n(args[0]), l = args[1] ? Math.round(n(args[1])) : c.lev;
    if (!(m > 0) || !(l >= 1)) return 'Exemple : /taille 20 x3';
    if (m > c.margeMax || l > c.levMax) return `Refusé : plafonds ${c.margeMax} $ de marge et ×${c.levMax}.`;
    Object.assign(s.cfg, { marge: m, lev: l }); return `OK : ${m} $ de marge × ${l}.`;
  }
  if (cmd === '/stop') {
    const a = n(args[0]), b = n(args[1]);
    if (!(a > 0) || !(b >= a) || b > 20) return 'Exemple : /stop 1 8 (stop entre 1 % et 8 %)';
    Object.assign(s.cfg, { stopMin: a, stopMax: b }); return `OK : stop entre ${a} % et ${b} %.`;
  }
  if (cmd === '/objectif') {
    const r = n(args[0]); if (!(r >= 0.5 && r <= 10)) return 'Exemple : /objectif 2 (2 fois le risque)';
    s.cfg.rr = r; return `OK : objectif à ${r}R.`;
  }
  if (cmd === '/delai') {
    const d = Math.round(n(args[0])); if (!(d >= 1 && d <= 240)) return 'Exemple : /delai 30 (minutes)';
    s.cfg.delai = d; return `OK : ${d} min pour confirmer.`;
  }
  return null;
}
