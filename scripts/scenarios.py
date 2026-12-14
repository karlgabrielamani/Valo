"""Chaque matin : dessins façon RektProof (range 0/1 + scénario tracé) en 12 h et en 1 jour.

Envoie un dessin seulement quand c'est nouveau pour un token et une unité de temps :
un nouveau range, ou une déviation qui vient d'avoir lieu.
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
import dessin  # noqa: E402
from scanner import ligne_financement, choix_paires, envoyer_photo, envoyer_texte, paires_actives, post  # noqa: E402

UNITES = {"12h": (12 * 3600e3, 160), "1d": (86400e3, 150)}
MAX_PAIRES = 12
ETAT = "scenarios_state.json"


def bougies(coin, iv):
    ms, n = UNITES[iv]
    fin = int(time.time() * 1000)
    raw = post({"type": "candleSnapshot", "req": {"coin": coin, "interval": iv, "startTime": int(fin - n * ms), "endTime": fin}})
    return [{"t": c["t"], "o": float(c["o"]), "h": float(c["h"]), "l": float(c["l"]), "c": float(c["c"])} for c in raw]


def fmt(v):
    return f"{v:,.0f}".replace(",", " ") if v >= 1000 else f"{v:.4g}"


def legende(coin, iv, res):
    r, sc = res["range"], res["scenario"]
    dev = sc["dev_bas"] or sc["dev_haut"]
    cote = "sous le bas" if sc["dev_bas"] else "au-dessus du haut"
    etat = f"La déviation {cote} a eu lieu : on attend le retour sur la zone, puis le départ." if dev else \
        "Le range se forme : on attend la déviation, puis le retour dans le range (MSB)."
    return (f"<b>{coin}</b> · {iv} · {'Reversal' if sc['modele'] == 'reversal' else 'Continuation'} setup · "
            f"{'🟢 LONG' if sc['sens'] == 'long' else '🔴 SHORT'}\n"
            f"Range {fmt(r['L'])} → {fmt(r['H'])} · extension 1.618 vers {fmt(res['ext'])}\n{etat}\n"
            f"Objectif indicatif (X) : {fmt(res['cible'])}\n{ligne_financement(coin, sc['sens'])}<i>Scénario dessiné automatiquement, pas un conseil financier.</i>")


def main():
    token, chat = (os.environ.get("TELEGRAM_TOKEN") or "").strip(), (os.environ.get("TELEGRAM_CHAT_ID") or "").strip()
    test = "--test" in sys.argv
    etat = json.load(open(ETAT)) if os.path.exists(ETAT) else {}
    toujours = bool(os.environ.get("A_LA_DEMANDE"))
    paires = choix_paires(paires_actives()[:MAX_PAIRES])
    n = 0
    for coin in paires:
        for iv in UNITES:
            try:
                cs = bougies(coin, iv)
            except Exception as e:
                print(coin, iv, "erreur :", e)
                continue
            if len(cs) < 60:
                continue
            r = dessin.trouver_range(cs)
            if not r:
                continue
            sc = dessin.analyser_scenario(cs, r)
            cle = f"{coin}|{iv}|{r['L']:.6g}|{r['H']:.6g}|{sc['dev_bas']}|{sc['dev_haut']}"
            if etat.get(f"{coin}|{iv}") == cle and not toujours:
                continue                                  # rien de nouveau depuis le dernier dessin
            chemin = f"scenario_{coin}_{iv}.png"
            res = dessin.dessiner(coin, cs, iv, chemin, r, sc)
            n += 1
            print("DESSIN", legende(coin, iv, res).replace("\n", " | "))
            if token and chat and not test:
                envoyer_photo(token, chat, chemin, legende(coin, iv, res))
                etat[f"{coin}|{iv}"] = cle
            time.sleep(0.3)
    print(f"{n} dessin(s).")
    if toujours and token and chat and not test:
        envoyer_texte(token, chat, f"✏️ Scénarios dessinés (12h/1d) : {n}." + ("" if n else "\nAucun range net sur ces paires."))
    if not test:
        json.dump(etat, open(ETAT, "w"), indent=1)


if __name__ == "__main__":
    main()
