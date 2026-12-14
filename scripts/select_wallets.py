"""Choisit chaque jour les traders Hyperliquid à suivre et écrit wallets.json.

Lancé par GitHub Actions (voir .github/workflows/wallets.yml). Le classement public
pèse environ 40 Mo : trop lourd pour le plan gratuit de Cloudflare, d'où ce script séparé.
"""
import datetime
import json
import urllib.request

URL = "https://stats-data.hyperliquid.xyz/Mainnet/leaderboard"
N = 35

# Critères (modifiables) :
COMPTE_MIN, COMPTE_MAX = 250_000, 100_000_000  # taille du compte en $
GAIN_MOIS_MIN = 25_000                          # gain minimum sur 30 jours, en $
RENDEMENT_MOIS_MIN = 0.05                       # +5 % minimum sur 30 jours
RENDEMENT_MOIS_MAX = 2.0                        # au-delà de +200 % : souvent un compte réalimenté, chiffre trompeur
VOLUME_MAX = 300                                # volume du mois / compte : au-delà, robot de market making


def perf(row):
    return {k: {f: float(v[f]) for f in ("pnl", "roi", "vlm")} for k, v in row["windowPerformances"]}


def choisir(rows):
    cands = []
    for r in rows:
        compte = float(r["accountValue"])
        if not COMPTE_MIN <= compte <= COMPTE_MAX:
            continue
        p = perf(r)
        m, w, a = p["month"], p["week"], p["allTime"]
        if m["pnl"] < GAIN_MOIS_MIN or w["pnl"] <= 0 or a["pnl"] <= 0 or not RENDEMENT_MOIS_MIN <= m["roi"] <= RENDEMENT_MOIS_MAX:
            continue
        if m["vlm"] <= 0 or m["vlm"] / compte >= VOLUME_MAX:
            continue
        cands.append({"a": r["ethAddress"], "compte": round(compte), "gain_mois": round(m["pnl"]),
                      "rendement_mois": round(m["roi"], 4), "rendement_total": round(a["roi"], 4)})
    # classés par gain du mois, en dollars
    cands.sort(key=lambda x: -x["gain_mois"])
    return cands


def main():
    req = urllib.request.Request(URL, headers={"User-Agent": "valo-bot"})
    with urllib.request.urlopen(req, timeout=180) as f:
        rows = json.load(f)["leaderboardRows"]
    cands = choisir(rows)
    if len(cands) < 10:
        raise SystemExit(f"Seulement {len(cands)} traders retenus : liste non mise à jour.")
    out = {
        "date": datetime.date.today().isoformat(),
        "classement": len(rows),
        "candidats": len(cands),
        "criteres": {"compte": [COMPTE_MIN, COMPTE_MAX], "gain_mois_min": GAIN_MOIS_MIN,
                     "rendement_mois": [RENDEMENT_MOIS_MIN, RENDEMENT_MOIS_MAX], "semaine_et_total": "gagnants", "volume_max": VOLUME_MAX},
        "wallets": cands[:N],
    }
    with open("wallets.json", "w") as f:
        json.dump(out, f, indent=1)
    print(f"{len(rows)} traders lus, {len(cands)} retenus, {len(out['wallets'])} suivis.")


if __name__ == "__main__":
    main()
