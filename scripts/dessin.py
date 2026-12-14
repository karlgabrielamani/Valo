"""Dessin façon RektProof : range 0 / 1 sur la vraie chart, puis scénario tracé à main levée vers la droite.

Modèles (d'après les fiches « Price action concepts » de RektProof) :
  - reversal : après une baisse, le prix forme un range ; il dévie SOUS le bas (souvent vers l'extension 1,618),
    casse la structure pour revenir dans le range (demande formée), puis vise de nouveaux hauts ;
  - continuation : le prix forme un range dans le sens de la tendance ; il dévie AU-DESSUS du haut
    (liquidité non prise en dessous), revient dans le range, MSB du dernier bas (offre formée), puis continue la baisse.
    Version miroir pour une tendance haussière.
"""
import math


def _pivots(cs, k):
    hi, lo = [], []
    for i in range(k, len(cs) - k):
        fen = cs[i - k:i + k + 1]
        if cs[i]["h"] == max(c["h"] for c in fen):
            hi.append(i)
        if cs[i]["l"] == min(c["l"] for c in fen):
            lo.append(i)
    return hi, lo


def trouver_range(cs, k=4, recent=4):
    """Range formé par deux swing points ; les `recent` dernières bougies peuvent en sortir (déviation)."""
    hi, lo = _pivots(cs, k)
    fin = len(cs) - 1
    best = None
    for ih in hi[-6:]:
        for il in lo[-6:]:
            H, L = cs[ih]["h"], cs[il]["l"]
            if not 0.06 <= (H - L) / L <= 0.6 or abs(ih - il) < 4:
                continue
            s = min(ih, il)
            corps = cs[s:fin - recent + 1]
            if len(corps) < 8:
                continue
            if any(c["c"] > H * 1.01 or c["c"] < L * 0.99 for c in corps) or max(c["h"] for c in corps) > H * 1.003 \
                    or min(c["l"] for c in corps) < L * 0.997:
                continue
            # le prix actuel doit être revenu dans le range (ou n'en être jamais sorti)
            if not L * 0.97 <= cs[-1]["c"] <= H * 1.03:
                continue
            # après le 2e swing point, le prix doit revenir vers le 1er bord (sinon c'est une tendance, pas un range)
            ap = cs[max(ih, il) + 1:fin - recent + 1]
            if not ap:
                continue
            if ih > il and min(c["l"] for c in ap) > L + 0.3 * (H - L):
                continue
            if il > ih and max(c["h"] for c in ap) < H - 0.3 * (H - L):
                continue
            # un vrai range : le prix traverse le milieu plusieurs fois (une tendance ne le traverse qu'une fois)
            mid = (H + L) / 2
            croise = sum(1 for a, b2 in zip(corps, corps[1:]) if (a["c"] - mid) * (b2["c"] - mid) < 0)
            if croise < 3:
                continue
            score = len(corps) + 3 * max(ih, il) + 2 * croise
            if not best or score > best["score"]:
                best = {"H": H, "L": L, "iH": ih, "iL": il, "debut": s, "score": score}
    return best


def analyser_scenario(cs, r):
    """Choisit le modèle et le chemin attendu."""
    H, L, w = r["H"], r["L"], r["H"] - r["L"]
    apres = cs[max(r["iH"], r["iL"]) + 1:]
    dev_bas = min(c["l"] for c in apres) < L * 0.997 if apres else False
    dev_haut = max(c["h"] for c in apres) > H * 1.003 if apres else False
    avant = cs[max(0, r["debut"] - 30):r["debut"] + 1]
    tendance = "baisse" if avant and avant[0]["c"] > (H + L) / 2 * 1.05 else ("hausse" if avant and avant[0]["c"] < (H + L) / 2 * 0.95 else "neutre")
    # Règle du skill : déviation CONTRE la tendance = continuation ; balayage de l'extrême de la tendance = reversal.
    if dev_bas and not dev_haut:
        modele = "continuation" if tendance == "hausse" else "reversal"
        sens = "long"
    elif dev_haut and not dev_bas:
        modele = "continuation" if tendance == "baisse" else "reversal"
        sens = "short"
    else:
        # pas encore de déviation : scénario principal = continuation dans le sens de la tendance
        if tendance == "baisse":
            modele, sens = "continuation", "short"
        elif tendance == "hausse":
            modele, sens = "continuation", "long"
        else:
            modele, sens = "reversal", "long"
    # côté de la déviation : en continuation, à l'opposé du sens du trade ; en reversal aussi (on balaie puis on repart)
    cote = "bas" if sens == "long" else "haut"
    alt = {"modele": "reversal" if modele == "continuation" else "continuation", "sens": "long" if sens == "short" else "short"}
    return {"modele": modele, "sens": sens, "tendance": tendance, "dev_bas": dev_bas, "dev_haut": dev_haut,
            "cote_dev": cote, "alternatif": alt}


def confluences(cs, r):
    """EQ highs / EQ lows (sommets ou creux égaux à 0,3 % près) et FVG non comblés près du range."""
    out = []
    hi, lo = _pivots(cs, 2)
    zone = [i for i in range(len(cs)) if i >= r["debut"] - 20]
    for idx, cle, nom in ((hi, "h", "EQ highs"), (lo, "l", "EQ lows")):
        pts = [i for i in idx if i in zone]
        for a in range(len(pts)):
            for b in range(a + 1, len(pts)):
                ya, yb = cs[pts[a]][cle], cs[pts[b]][cle]
                if abs(ya - yb) / ya < 0.003 and pts[b] - pts[a] >= 3:
                    y = (ya + yb) / 2
                    plus_tard = cs[pts[b] + 1:]
                    pris = any(c["h"] > y * 1.001 for c in plus_tard) if cle == "h" else any(c["l"] < y * 0.999 for c in plus_tard)
                    if not pris:
                        out.append({"type": nom, "y": y, "i": pts[a], "j": pts[b]})
    for i in range(max(2, r["debut"] - 30), len(cs)):
        a, c = cs[i - 2], cs[i]
        if c["l"] > a["h"]:   # FVG haussier
            bas, haut = a["h"], c["l"]
        elif c["h"] < a["l"]:  # FVG baissier
            bas, haut = c["h"], a["l"]
        else:
            continue
        if (haut - bas) / bas < 0.004:
            continue
        if any(x["l"] <= bas and x["h"] >= haut for x in cs[i + 1:]) or any(bas < x["c"] < haut for x in cs[i + 1:]):
            continue          # comblé
        out.append({"type": "FVG", "bas": bas, "haut": haut, "i": i - 1})
    garde, vus = [], set()
    for o in reversed(out):
        if o["type"] not in vus:
            garde.append(o)
            vus.add(o["type"])
    return garde


def _lisse(pts, n=14):
    """Courbe lisse (Catmull-Rom) passant par les points, pour l'effet « tracé à la main »."""
    out = []
    P = [pts[0]] + pts + [pts[-1]]
    for i in range(1, len(P) - 2):
        p0, p1, p2, p3 = P[i - 1], P[i], P[i + 1], P[i + 2]
        for j in range(n):
            t = j / n
            t2, t3 = t * t, t * t * t
            out.append(tuple(0.5 * ((2 * p1[d]) + (-p0[d] + p2[d]) * t + (2 * p0[d] - 5 * p1[d] + 4 * p2[d] - p3[d]) * t2
                                     + (-p0[d] + 3 * p1[d] - 3 * p2[d] + p3[d]) * t3) for d in (0, 1)))
    out.append(pts[-1])
    return out


def dessiner(coin, cs, tf, chemin, r=None, sc=None, reel=None):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.patches import Rectangle

    r = r or trouver_range(cs)
    if not r:
        return None
    sc = sc or analyser_scenario(cs, r)
    H, L, w = r["H"], r["L"], r["H"] - r["L"]
    longue = sc["sens"] == "long"

    BG, BLANC, GRIS, BOXG, BOXB, ORANGE = "#000000", "#ffffff", "#8a8f98", "#3b3b3b", "#2b3a4e", "#e8743b"
    n = len(cs)
    pas = 1.0
    X = lambda i: i * pas
    fig, ax = plt.subplots(figsize=(12, 6.4), dpi=120)
    fig.patch.set_facecolor(BG)
    ax.set_facecolor(BG)

    # bougies blanches façon RektProof (barres fines)
    for i, c in enumerate(cs):
        ax.plot([X(i), X(i)], [c["l"], c["h"]], color=BLANC, lw=0.7)
        ax.plot([X(i) - 0.3, X(i)], [c["o"], c["o"]], color=BLANC, lw=0.7)
        ax.plot([X(i), X(i) + 0.3], [c["c"], c["c"]], color=BLANC, lw=0.7)
    if reel:
        for j, c in enumerate(reel):
            i = n + j
            ax.plot([X(i), X(i)], [c["l"], c["h"]], color=GRIS, lw=0.7, alpha=0.6)

    fut = max(45, int(n * 0.45))
    xd, xf = X(r["debut"]), X(n + fut)

    # zone d'offre au-dessus (origine de la dernière chute vers le range) et zone de demande en dessous
    av = cs[max(0, r["debut"] - 25):r["debut"] + 1]
    if av:
        haut_av = max(c["h"] for c in av)
        if haut_av > H * 1.03:
            bas_z = max(H * 1.005, haut_av - 0.45 * (haut_av - H))
            ax.add_patch(Rectangle((X(r["debut"] - 2), bas_z), xf - X(r["debut"] - 2), haut_av - bas_z, color=BOXG, alpha=0.75, lw=0, zorder=0))
    anciens_bas = [c["l"] for c in cs[:max(1, r["debut"] - 5)] if c["l"] < L]
    if anciens_bas:
        dz = min(anciens_bas)
        ax.add_patch(Rectangle((X(0), dz), xf, (L - dz) * 0.35, color=BOXB, alpha=0.85, lw=0, zorder=0))

    # Convention du skill :
    #  - reversal     : 0 = borne opposée, 1 = extrême balayé, 1.618 au-delà du 1 = fin probable de la déviation
    #  - continuation : 0 = borne où la déviation est attendue, 1 = borne cible, 1.618 au-delà du 1 = cible étendue
    cote_dev = sc["cote_dev"]
    bord_dev, bord_opp = (L, H) if cote_dev == "bas" else (H, L)
    if sc["modele"] == "reversal":
        niv1, niv0 = bord_dev, bord_opp
    else:
        niv0, niv1 = bord_dev, bord_opp
    ext = niv1 + (niv1 - niv0) * 0.618
    xr = X(n + fut * 0.55)
    for y, lab in ((niv0, "0"), (niv1, "1")):
        ax.plot([xd, xr], [y, y], color=BLANC, lw=1.3)
        ax.text(xr + 1, y, lab, color=BLANC, va="center", fontsize=9)
    ax.plot([X(n - 3), xr], [ext, ext], color=ORANGE, lw=1.1)
    ax.text(xr + 1, ext, "1.618" + (" (fin de déviation)" if sc["modele"] == "reversal" else " (cible étendue)"),
            color=ORANGE, va="center", fontsize=8)

    # confluences : EQ highs / lows et FVG non comblé
    for o in confluences(cs, r):
        if o["type"] == "FVG":
            ax.add_patch(Rectangle((X(o["i"]), o["bas"]), xf - X(o["i"]), o["haut"] - o["bas"], color="#5a4a8a", alpha=0.45, lw=0, zorder=1))
            ax.text(X(o["i"]) + 1, o["haut"], "FVG", color="#b9a8ff", fontsize=8, va="bottom")
        else:
            ax.plot([X(o["i"]), xr], [o["y"]] * 2, color=GRIS, lw=0.9, ls=(0, (2, 2)))
            ax.text(X(o["i"]), o["y"], o["type"] + " ", color=GRIS, fontsize=8, ha="right", va="center")

    px = cs[-1]["c"]
    deja = sc["dev_bas"] if cote_dev == "bas" else sc["dev_haut"]
    sgn = -1 if cote_dev == "bas" else 1            # direction de la déviation
    a_dev = lambda f: bord_dev + sgn * f * w       # f > 0 : au-delà de la borne déviée
    dans = lambda f: bord_dev - sgn * f * w        # f : fraction du range depuis la borne déviée

    def trace(modele, deja_fait, t0):
        pts = [(X(t0 - 0.5), px)]
        if not deja_fait:
            for k, f in enumerate((0.55, 0.2, 0.65, 0.15)):
                pts.append((X(t0 + 5 + 5 * k), dans(f)))
            fond = a_dev(0.45 * 0.618) if modele == "reversal" else a_dev(0.12)
            pts += [(X(t0 + 27), dans(0.05)), (X(t0 + 30), fond), (X(t0 + 33), dans(0.2))]
            x = t0 + 33
        else:
            pts += [(X(t0 + 4), dans(0.45)), (X(t0 + 8), dans(0.12))]
            x = t0 + 8
        pts += [(X(x + 6), dans(0.55)), (X(x + 9), dans(0.38)), (X(x + 16), dans(1.02))]
        if modele == "reversal":
            fin = bord_opp - sgn * 0.35 * w       # nouveaux extrêmes au-delà du 0
        else:
            fin = ext                              # continuation : vers le 1, puis le 1.618
        pts.append((X(x + 24), fin))
        return pts, fin, x + 24

    pts, cible, xc = trace(sc["modele"], deja, n)
    xs, ys = zip(*_lisse(pts))
    ax.plot(xs, ys, color=BLANC, lw=2.2, solid_capstyle="round", zorder=6)
    ax.scatter([X(xc)], [cible], marker="x", s=140, color=BLANC, linewidths=2.2, zorder=7)

    # scénario alternatif (skill : toujours un principal et un alternatif) : en gris pointillé, sans déviation faite
    alt = sc["alternatif"]
    if not deja:
        sgn_alt = -sgn
        p_alt = [(X(n - 0.5), px), (X(n + 6), px + sgn_alt * 0.25 * w), (X(n + 12), bord_opp + sgn_alt * 0.1 * w),
                 (X(n + 16), bord_opp - sgn_alt * 0.15 * w), (X(n + 26), bord_dev - sgn_alt * 0.3 * w)]
        xs2, ys2 = zip(*_lisse(p_alt))
        ax.plot(xs2, ys2, color=GRIS, lw=1.4, ls=(0, (3, 3)), zorder=5)
        ax.text(xs2[-1] + 1, ys2[-1], "alternatif", color=GRIS, fontsize=8, va="center")

    # libellés
    titre = {"reversal": "Reversal setup", "continuation": "Continuation setup"}[sc["modele"]]
    ax.text(0.01, 0.985, f"{coin} · {tf} · {titre} · {'LONG' if longue else 'SHORT'}", transform=ax.transAxes,
            color=BLANC, fontsize=12, fontweight="bold", va="top", bbox=dict(facecolor=BG, edgecolor="none", pad=2), zorder=20)
    if sc["modele"] == "reversal":
        etapes = ("1. Range (0 / 1)   2. Balayage du 1 vers le 1.618   3. MSB : retour dans le range (demand/supply)   "
                  "4. Retest de la zone   5. Nouveaux extrêmes au-delà du 0 (X)")
    else:
        etapes = ("1. Range (0 / 1)   2. Déviation au-dessus/au-dessous du 0, contre la tendance   3. Retour dans le range + MSB   "
                  "4. Retest de la zone   5. Le 1, puis le 1.618 (X)")
    ax.text(0.01, 0.945, etapes, transform=ax.transAxes, color=GRIS, fontsize=8, va="top", bbox=dict(facecolor=BG, edgecolor="none", pad=2), zorder=20)
    if deja:
        ax.text(0.01, 0.91, "La déviation a déjà eu lieu : le scénario montre le retour sur la zone puis le départ.",
                transform=ax.transAxes, color=GRIS, fontsize=8, va="top", bbox=dict(facecolor=BG, edgecolor="none", pad=2), zorder=20)
    ax.text(0.01, 0.015, "Scénario indicatif, détection automatique. Pas un conseil financier.", transform=ax.transAxes,
            color=GRIS, fontsize=7, ha="left")

    lo = min(min(c["l"] for c in cs), ext, cible) * 0.97
    hi_ = max(max(c["h"] for c in cs), cible) * 1.03
    ax.set_ylim(lo, hi_)
    ax.set_xlim(-1, xf + 4)
    ax.set_xticks([])
    ax.tick_params(axis="y", colors=GRIS, labelsize=8)
    ax.yaxis.tick_right()
    for sp in ax.spines.values():
        sp.set_visible(False)
    fig.tight_layout()
    fig.savefig(chemin, facecolor=BG)
    plt.close(fig)
    return {"range": r, "scenario": sc, "ext": ext, "cible": cible}
