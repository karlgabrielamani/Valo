"""Scanner de setups RektProof (« range strategy ») sur les perps Hyperliquid.

Règles, d'après les fils publiés par RektProof :
  1. Le range se forme : deux points de swing nets en 4 h (un haut, un bas), le prix reste dedans.
  2. Déviation : le prix passe sous le bas (ou au-dessus du haut), puis clôture de nouveau dans le range.
  3. MSB : en 1 h, le prix casse le dernier swing formé avant la déviation.
  4. Test de la zone formée (3e tap) : on entre quand le prix revient sur la zone créée par la déviation et le MSB.
  5. Objectif : l'autre bord du range. Stop : derrière la déviation.

Le graphique envoyé montre le range sur la vraie chart, puis prolonge la chart vers la droite avec le scénario attendu.

Lancé toutes les 4 h par GitHub Actions. Détection automatique : chaque setup est à valider sur ton graphique.
"""
import json
import os
import sys
import time
import urllib.request
import urllib.error

HL = "https://api.hyperliquid.xyz/info"
VOLUME_MIN = 3e6            # volume 24 h minimum en $
MAX_PAIRES = 40
LARGEUR_RANGE = (0.05, 0.40)
RR_MIN = 2.0                # gain jusqu'à l'autre bord du range ≥ 2 fois le risque
AVEC_TENDANCE = True        # seulement dans le sens de la tendance de fond (moyenne 100 bougies 4 h)
EMA_TENDANCE = 100
ETATS_ENVOYES = ("attente", "retest")   # « formation » (MSB pas encore là) n'est pas envoyé
ETAT = "scanner_state.json"


def post(body, retries=3):
    data = json.dumps(body).encode()
    for i in range(retries):
        try:
            req = urllib.request.Request(HL, data=data, headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=30) as f:
                return json.load(f)
        except Exception:
            if i == retries - 1:
                raise
            time.sleep(2 * (i + 1))


def bougies(coin, interval, n):
    ms = {"1h": 3600e3, "4h": 4 * 3600e3}[interval]
    fin = int(time.time() * 1000)
    raw = post({"type": "candleSnapshot", "req": {"coin": coin, "interval": interval,
                                                  "startTime": int(fin - n * ms), "endTime": fin}})
    return [{"t": c["t"], "o": float(c["o"]), "h": float(c["h"]), "l": float(c["l"]), "c": float(c["c"])} for c in raw]


# ---------------------------------------------------------------- détection
def pivots(cs, k):
    hi, lo = [], []
    for i in range(k, len(cs) - k):
        fen = cs[i - k:i + k + 1]
        if cs[i]["h"] == max(c["h"] for c in fen):
            hi.append(i)
        if cs[i]["l"] == min(c["l"] for c in fen):
            lo.append(i)
    return hi, lo


def ema(cs, n):
    k, e = 2 / (n + 1), cs[0]["c"]
    for c in cs:
        e = c["c"] * k + e * (1 - k)
    return e


def trouver_range(c4):
    """Deux swing points nets en 4 h ; le prix doit être resté dans le range jusqu'aux 3 derniers jours."""
    hi, lo = pivots(c4, 4)
    fin = len(c4) - 1
    best = None
    for ih in hi[-5:]:
        for il in lo[-5:]:
            H, L = c4[ih]["h"], c4[il]["l"]
            if not LARGEUR_RANGE[0] <= (H - L) / L <= LARGEUR_RANGE[1] or abs(ih - il) < 6:
                continue
            s = min(ih, il)
            if fin - s < 20 or max(ih, il) > fin - 18:
                continue                               # le range doit être formé avant les 3 derniers jours
            if any(c["c"] > H * 1.005 or c["c"] < L * 0.995 or c["h"] > H * 1.002 or c["l"] < L * 0.998
                   for c in c4[s:fin - 17]):
                continue
            score = (fin - s) + max(ih, il)
            if not best or score > best["score"]:
                best = {"H": H, "L": L, "tH": c4[ih]["t"], "tL": c4[il]["t"], "debut": c4[s]["t"], "score": score}
    return best


def analyser(coin, c4, c1):
    r = trouver_range(c4)
    if not r:
        return []
    rec = [c for c in c1 if c["t"] > c4[-18]["t"]]   # 3 derniers jours en 1 h
    if len(rec) < 24:
        return []
    px = rec[-1]["c"]
    eq = (r["H"] + r["L"]) / 2
    tendance = "up" if c4[-1]["c"] > ema(c4, EMA_TENDANCE) else "down"
    out = []
    for sens in ("long", "short"):
        L = sens == "long"
        if AVEC_TENDANCE and tendance != ("up" if L else "down"):
            continue
        niveau = r["L"] if L else r["H"]
        ext = min(c["l"] for c in rec) if L else max(c["h"] for c in rec)
        if (L and ext >= niveau * 0.998) or (not L and ext <= niveau * 1.002):
            continue                                   # pas de déviation
        iD = next(i for i, c in enumerate(rec) if (c["l"] if L else c["h"]) == ext)
        if not any((c["c"] > niveau) if L else (c["c"] < niveau) for c in rec[iD:]):
            continue                                   # pas de clôture de retour dans le range
        if (L and px <= ext) or (not L and px >= ext):
            continue                                   # stop déjà touché
        if (L and px > eq) or (not L and px < eq):
            continue                                   # trop tard : déjà au milieu du range
        apres = rec[iD:]
        if (L and max(c["h"] for c in apres) >= r["H"] - 0.25 * (r["H"] - r["L"])) or \
           (not L and min(c["l"] for c in apres) <= r["L"] + 0.25 * (r["H"] - r["L"])):
            continue                                   # setup déjà consommé : le prix est presque allé à l'objectif
        ph, pl = pivots(rec[:iD + 1], 2)
        pv = ph if L else pl
        if not pv:
            continue
        iM = pv[-1]
        M = rec[iM]["h"] if L else rec[iM]["l"]       # dernier swing avant la déviation
        iB = next((i for i in range(iD + 1, len(rec)) if (rec[i]["c"] > M if L else rec[i]["c"] < M)), None)
        # zone formée : de la déviation jusqu'à la dernière bougie contraire avant la cassure
        bord = None
        if iB:
            for j in range(iB - 1, iD - 1, -1):
                if (rec[j]["c"] < rec[j]["o"]) if L else (rec[j]["c"] > rec[j]["o"]):
                    bord = rec[j]["h"] if L else rec[j]["l"]
                    break
        # la zone reste près de la déviation : au plus 35 % du chemin entre la déviation et le MSB
        limite = ext + (M - ext) * 0.35
        if bord is None or (L and bord > limite) or (not L and bord < limite):
            bord = limite
        stop = ext * (0.997 if L else 1.003)
        cible = r["H"] if L else r["L"]
        entree = (bord + ext) / 2
        rr = abs(cible - entree) / abs(entree - stop)
        if rr < RR_MIN:
            continue
        dans_zone = (px <= bord) if L else (px >= bord)
        etat = "formation" if iB is None else ("retest" if dans_zone else "attente")
        out.append({"coin": coin, "sens": sens, "etat": etat, "range": r, "eq": eq, "ext": ext, "tD": rec[iD]["t"],
                    "M": M, "tM": rec[iM]["t"], "tB": rec[iB]["t"] if iB else None, "zone": (min(ext, bord), max(ext, bord)),
                    "entree": entree, "stop": stop, "cible": cible, "rr": rr, "px": px, "tendance": tendance,
                    "risque": abs(entree - stop) / entree})
    return out


# ---------------------------------------------------------------- graphique
def graphique(s, c4, c1, chemin, reel=None):
    """Range tracé sur la vraie chart, puis scénario prolongé vers la droite.
    reel : bougies réelles après coup (seulement pour vérifier un ancien setup)."""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.patches import Rectangle

    r, L = s["range"], s["sens"] == "long"
    vert, rouge, encre, gris, ambre, bleu = "#0b7a4b", "#c0331f", "#101418", "#5b6670", "#a35f00", "#2457c5"
    coupe = c1[-72]["t"] if len(c1) >= 72 else c1[0]["t"]
    hist = [c for c in c4 if c["t"] >= r["debut"] - 6 * 4 * 3600e3 and c["t"] < coupe][-80:]
    rec = [c for c in c1 if c["t"] >= coupe]
    x0 = hist[0]["t"] if hist else rec[0]["t"]
    X = lambda t: (t - x0) / 3600e3
    now = X(rec[-1]["t"]) + 1
    futur = 96 if not reel else max(96, X(reel[-1]["t"]) - now + 6)

    fig, ax = plt.subplots(figsize=(10, 5.6), dpi=130)

    def bougie(c, w, alpha=1.0):
        col = vert if c["c"] >= c["o"] else rouge
        x = X(c["t"])
        ax.plot([x + w / 2] * 2, [c["l"], c["h"]], color=col, lw=0.8, alpha=alpha)
        ax.add_patch(Rectangle((x, min(c["o"], c["c"])), w, max(abs(c["c"] - c["o"]), 1e-12), color=col, alpha=alpha, lw=0))

    for c in hist:
        bougie(c, 3.0)
    for c in rec:
        bougie(c, 0.75)
    if reel:
        for c in reel:
            bougie(c, 1.6, alpha=0.35)

    xa, xb = X(r["debut"]), now + futur
    # zone du scénario (à droite)
    ax.axvspan(now, xb, color="#eef1f4", zorder=0)
    ax.text(now + 2, 1, "Scénario" if not reel else "Scénario prévu (pointillés) et ce qui s'est passé (bougies pâles)",
            transform=ax.get_xaxis_transform(), va="top", fontsize=8, color=gris)
    # range
    for y, lab, ls, lw in ((r["H"], "Haut du range", "-", 1.4), (s["eq"], "Milieu", "--", 0.9), (r["L"], "Bas du range", "-", 1.4)):
        ax.plot([xa, xb], [y, y], color=encre, ls=ls, lw=lw)
        ax.text(xa + 1, y, f" {lab}  {fmt(y)} ", ha="left", va="bottom", fontsize=8, color=encre,
                bbox=dict(facecolor="white", edgecolor="none", alpha=0.8, pad=0.5), zorder=9)
    # 1 : le bord du range qui sera dévié
    t1, y1 = (r["tL"], r["L"]) if L else (r["tH"], r["H"])
    pastille(ax, X(t1) + 1.5, y1, "1", encre, L)
    # 2 : la déviation
    pastille(ax, X(s["tD"]) + 0.4, s["ext"], "2", ambre, L)
    # MSB
    xm2 = X(s["tB"]) + 0.5 if s["tB"] else now
    ax.plot([X(s["tM"]), xm2], [s["M"]] * 2, color=ambre, lw=1.1, ls=":")
    ax.text(X(s["tM"]), s["M"], ("MSB " if s["tB"] else "MSB à venir "), ha="right", va="center", fontsize=8, color=ambre,
            fontweight="bold", bbox=dict(facecolor="white", edgecolor="none", alpha=0.8, pad=0.5), zorder=9)
    # zone formée (entrée)
    z0, z1 = s["zone"]
    ax.add_patch(Rectangle((X(s["tD"]), z0), xb - X(s["tD"]), z1 - z0, color=vert if L else rouge, alpha=0.13, lw=0))
    ax.text(xb - 1, (z0 + z1) / 2, "zone d'entrée ", ha="right", va="center", fontsize=8, color=vert if L else rouge, fontweight="bold")
    # scénario en pointillés
    pts = [(now, s["px"])]
    if s["etat"] == "formation":
        pts += [(now + 14, s["M"] + (0.15 if L else -0.15) * abs(s["M"] - s["ext"]))]
    if s["etat"] in ("formation", "attente"):
        pts += [(pts[-1][0] + 20, s["entree"])]
    x3 = pts[-1][0]
    pts += [(x3 + 50, s["cible"])]
    xs, ys = zip(*pts)
    ax.plot(xs, ys, color=bleu, lw=2, ls=(0, (4, 3)), zorder=6)
    (xa2, ya2), (xb2, yb2) = pts[-2], pts[-1]
    ax.annotate("", xy=(xb2, yb2), xytext=(xb2 - (xb2 - xa2) * 0.06, yb2 - (yb2 - ya2) * 0.06),
                arrowprops=dict(arrowstyle="-|>", color=bleu, lw=2, mutation_scale=16), zorder=6)
    pastille(ax, x3, s["entree"], "3", bleu, L)
    # stop et objectif
    ax.plot([x3 - 6, xb], [s["stop"]] * 2, color=rouge, lw=1.6)
    ax.text(xb + 1, s["stop"], f"Stop {fmt(s['stop'])}", va="center", fontsize=8, color=rouge, fontweight="bold")
    ax.plot([x3 + 30, xb], [s["cible"]] * 2, color=vert, lw=1.6)
    ax.text(xb + 1, s["cible"], f"Objectif {fmt(s['cible'])}", va="center", fontsize=8, color=vert, fontweight="bold")
    ax.text(xb + 1, s["entree"], f"Entrée {fmt(s['entree'])}", va="center", fontsize=8, color=bleu, fontweight="bold")

    ax.set_xlim(min(-2, xa - 4), xb + 22)
    ax.set_xticks([])
    for sp in ("top", "right", "bottom"):
        ax.spines[sp].set_visible(False)
    ax.tick_params(axis="y", labelsize=8)
    etats = {"formation": "MSB pas encore confirmé", "attente": "setup formé : attendre le retour sur la zone",
             "retest": "le prix teste la zone"}
    ax.set_title(f"{s['coin']} · Range RektProof · {'LONG' if L else 'SHORT'} · {etats[s['etat']]}",
                 loc="left", fontsize=11, fontweight="bold")
    fig.text(0.01, 0.012, "1 = bord du range · 2 = déviation · 3 = retest de la zone (entrée). Bougies 4 h, puis 1 h sur les 3 derniers jours. "
             "Trajectoire indicative, pas une prévision de timing.", fontsize=7, color=gris)
    fig.tight_layout(rect=(0, 0.03, 1, 1))
    fig.savefig(chemin)
    plt.close(fig)


def pastille(ax, x, y, n, col, long_):
    ax.scatter([x], [y], s=210, color=col, zorder=10, edgecolors="white", linewidths=1.5)
    ax.text(x, y, n, ha="center", va="center", fontsize=8, color="white", fontweight="bold", zorder=11)


def fmt(v):
    return f"{v:,.0f}".replace(",", " ") if v >= 1000 else f"{v:.4g}"


# ---------------------------------------------------------------- financement
_CTX = {}


def financement(coin):
    """Financement en %/jour et open interest en $ pour un perp Hyperliquid (une seule lecture par exécution)."""
    if not _CTX:
        meta, ctx = post({"type": "metaAndAssetCtxs"})
        for u, c in zip(meta["universe"], ctx):
            try:
                _CTX[u["name"]] = (float(c["funding"]) * 2400, float(c["openInterest"]) * float(c["markPx"]))
            except (KeyError, TypeError, ValueError):
                pass
    return _CTX.get(coin)


def ligne_financement(coin, sens=None):
    """Ligne « financement » ajoutée sous chaque graphique de /rektproof."""
    try:
        f = financement(coin)
    except Exception:
        return ""
    if not f:
        return ""
    d, oi = f
    oi_txt = f"{oi / 1e6:.0f} M$" if oi >= 1e6 else f"{oi / 1e3:.0f} k$"
    if d >= 0.25:
        etat, foule = "🔥 extrême : beaucoup trop d'acheteurs", "long"
    elif d >= 0.0685:
        etat, foule = "trop d'acheteurs", "long"
    elif d <= -0.1:
        etat, foule = "🔥 extrême : beaucoup trop de vendeurs, risque de squeeze", "short"
    elif d <= -0.0137:
        etat, foule = "trop de vendeurs", "short"
    else:
        etat, foule = "équilibré", None
    txt = f"💸 Financement {d:+.3f} %/jour ({etat}) · OI {oi_txt}"
    if foule and sens:
        txt += ("\n   ↳ ce setup va <b>avec</b> la foule : prudence." if sens == foule
                else "\n   ↳ ce setup va <b>contre</b> la foule : plutôt un bon point.")
    return txt + "\n"


# ---------------------------------------------------------------- Telegram
def legende(s):
    r, L = s["range"], s["sens"] == "long"
    z0, z1 = s["zone"]
    bord = "bas" if L else "haut"
    if s["etat"] == "retest":
        quoi = f"⚡ <b>Le prix teste la zone d'entrée</b> ({fmt(z0)} – {fmt(z1)}) : c'est le 3e tap."
    else:
        quoi = f"⏳ Setup formé : <b>attendre le retour sur la zone {fmt(z0)} – {fmt(z1)}</b> pour entrer."
    return (f"<b>{s['coin']}</b> · {'🟢 LONG' if L else '🔴 SHORT'} · range RektProof\n"
            f"1. Range {fmt(r['L'])} → {fmt(r['H'])}\n"
            f"2. Déviation du {bord} jusqu'à {fmt(s['ext'])}, puis retour dans le range\n"
            f"3. MSB confirmé (cassure de {fmt(s['M'])})\n\n{quoi}\n\n"
            f"Entrée ≈ {fmt(s['entree'])} · Stop {fmt(s['stop'])} ({s['risque'] * 100:.1f} %)\n"
            f"Objectif : {fmt(s['cible'])} (l'autre bord du range) · gain/risque {s['rr']:.1f}\n"
            f"Tendance de fond {'haussière' if s['tendance'] == 'up' else 'baissière'}.\n"
            f"{ligne_financement(s['coin'], s['sens'])}"
            f"<i>Détection automatique, à valider sur ton graphique. Pas un conseil financier.</i>")


def envoyer_photo(token, chat, chemin, texte):
    bound = "----valo"
    with open(chemin, "rb") as f:
        img = f.read()
    parts = []
    for k, v in (("chat_id", str(chat)), ("caption", texte), ("parse_mode", "HTML")):
        parts.append(f'--{bound}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    parts.append(f'--{bound}\r\nContent-Disposition: form-data; name="photo"; filename="setup.png"\r\nContent-Type: image/png\r\n\r\n'.encode() + img + b"\r\n")
    parts.append(f"--{bound}--\r\n".encode())
    req = urllib.request.Request(f"https://api.telegram.org/bot{token}/sendPhoto", data=b"".join(parts),
                                 headers={"Content-Type": f"multipart/form-data; boundary={bound}"})
    try:
        with urllib.request.urlopen(req, timeout=60) as f:
            return json.load(f)
    except urllib.error.HTTPError as e:
        corps = e.read().decode(errors="replace")
        print(f"Telegram refuse l'envoi ({e.code}) : {corps}")
        if "chat not found" in corps:
            print("=> TELEGRAM_CHAT_ID est faux : mets le numéro donné par /id dans ton bot (chiffres uniquement).")
        elif "blocked" in corps or "initiate" in corps:
            print("=> Envoie d'abord /start à ton bot dans Telegram.")
        raise SystemExit(1)


# ---------------------------------------------------------------- programme
def envoyer_texte(token, chat, texte):
    req = urllib.request.Request(f"https://api.telegram.org/bot{token}/sendMessage",
                                 data=json.dumps({"chat_id": chat, "text": texte, "parse_mode": "HTML"}).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as f:
        return json.load(f)


def choix_paires(liste):
    """Paires demandées avec /rektproof COIN (variable COINS), sinon la liste par défaut."""
    demande = [c.strip() for c in (os.environ.get("COINS") or "").replace(",", " ").split() if c.strip()]
    if not demande:
        return liste
    meta, _ = post({"type": "metaAndAssetCtxs"})
    noms = {u["name"].upper(): u["name"] for u in meta["universe"]}
    out = []
    for c in demande:
        c = c.upper().replace("USDT", "").replace(".P", "").replace("PERP", "")
        n = noms.get(c) or noms.get("K" + c) or noms.get(c.replace("1000", "K"))
        if n:
            out.append(n)
        else:
            print(c, ": inconnu sur Hyperliquid")
    return out


def paires_actives():
    meta, ctx = post({"type": "metaAndAssetCtxs"})
    out = [(float(c.get("dayNtlVlm") or 0), u["name"]) for u, c in zip(meta["universe"], ctx) if not u.get("isDelisted")]
    return [n for v, n in sorted(out, reverse=True) if v >= VOLUME_MIN][:MAX_PAIRES]


def main():
    token, chat = (os.environ.get("TELEGRAM_TOKEN") or "").strip(), (os.environ.get("TELEGRAM_CHAT_ID") or "").strip()
    test = "--test" in sys.argv
    etat = json.load(open(ETAT)) if os.path.exists(ETAT) else {}
    now = time.time()
    etat = {k: v for k, v in etat.items() if now - v < 10 * 86400}
    toujours = bool(os.environ.get("A_LA_DEMANDE"))       # /rektproof : on montre tout, même déjà envoyé
    paires = choix_paires(paires_actives())
    print(f"{len(paires)} paires actives : {', '.join(paires)}")
    n = 0
    for coin in paires:
        try:
            c4, c1 = bougies(coin, "4h", 130), bougies(coin, "1h", 100)
        except Exception as e:
            print(coin, "erreur bougies :", e)
            continue
        if len(c4) < 100 or len(c1) < 72:
            continue
        for s in analyser(coin, c4, c1):
            if s["etat"] not in ETATS_ENVOYES:
                continue
            cle = f"{coin}|{s['sens']}|{s['range']['L']:.6g}|{s['range']['H']:.6g}|{s['ext']:.6g}|{s['etat']}"
            if cle in etat and not toujours:
                continue                     # chaque étape d'un setup n'est envoyée qu'une fois
            n += 1
            chemin = f"setup_{coin}_{s['sens']}.png"
            graphique(s, c4, c1, chemin)
            print("SETUP", legende(s).replace("\n", " | "))
            if token and chat and not test:
                envoyer_photo(token, chat, chemin, legende(s))
                etat[cle] = now
        time.sleep(0.3)
    print(f"{n} nouveau(x) setup(s).")
    if toujours and token and chat and not test:
        envoyer_texte(token, chat, f"🔎 Setups prêts (zone de retest, 4h/1h) : {n} trouvé(s) sur {len(paires)} paire(s)."
                      + ("" if n else "\nAucun setup à l'entrée pour le moment."))
    if not test:
        json.dump(etat, open(ETAT, "w"), indent=1)


if __name__ == "__main__":
    main()
