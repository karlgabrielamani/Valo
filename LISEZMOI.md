# Valo Bot : installation pas à pas

Le bot surveille les 35 meilleurs traders d'Hyperliquid et le financement des perps, puis t'écrit sur Telegram. Tout est gratuit et ne consomme aucun quota Claude. Compte environ 30 minutes la première fois.

Il est fait de deux morceaux :
- **GitHub** choisit chaque matin les traders à suivre (le classement complet pèse 40 Mo) et fait tourner le scanner RektProof toutes les 4 heures.
- **Cloudflare** lit les positions des traders toutes les 15 minutes, t'envoie les alertes et répond à tes commandes.

Les menus de GitHub et Cloudflare changent parfois de nom : si un bouton n'est pas exactement là, cherche un libellé proche.

---

## 1. Créer le bot Telegram (2 min)

1. Dans Telegram, cherche **@BotFather** et ouvre la conversation.
2. Envoie `/newbot`, choisis un nom (par exemple « Valo Alertes »), puis un identifiant qui finit par `bot` (par exemple `valo_gilbert_bot`).
3. BotFather te donne un **token** qui ressemble à `123456789:AAH...`. Garde-le pour l'étape 3. **Ne le partage avec personne**, pas même dans une conversation avec Claude.

## 2. GitHub : la liste des traders (10 min)

1. Crée un compte gratuit sur github.com.
2. Bouton **New repository** : nom `valo-bot`, coche **Public**, puis **Create repository**.
   *Public, parce que Cloudflare doit pouvoir lire la liste sans mot de passe. Il n'y a aucun secret dedans : seulement des adresses de traders, déjà publiques sur Hyperliquid.*
3. Clique sur **uploading an existing file**, puis glisse `worker.js`, `LISEZMOI.md` et le dossier `scripts`. Valide avec **Commit changes**.
4. Le dossier `.github` est souvent caché sur Mac, donc crée ce fichier à la main : **Add file → Create new file**, tape comme nom `.github/workflows/wallets.yml`, colle le contenu du fichier `wallets.yml` du zip, puis **Commit changes**.
5. Onglet **Actions** : si GitHub le demande, active les workflows. Clique sur **Choisir les smart wallets**, puis sur **Run workflow**. Après une minute environ, un fichier `wallets.json` apparaît dans ton dépôt.
6. Ouvre `wallets.json`, clique sur **Raw** et copie l'adresse de la page. Elle ressemble à :
   `https://raw.githubusercontent.com/TON-PSEUDO/valo-bot/main/wallets.json`

Ensuite, la liste se met à jour toute seule chaque matin vers 6 h.

## Raccourci : installation automatique par GitHub (remplace les étapes 3 et 4)

Au lieu de tout régler à la main dans Cloudflare, GitHub peut installer le bot pour toi. Il le réinstalle aussi tout seul à chaque mise à jour du code.

1. Dans Cloudflare : **Mon profil → Jetons d'API (API Tokens) → Créer un jeton**, choisis le modèle **« Modifier Cloudflare Workers »** (Edit Cloudflare Workers), puis crée-le et copie-le.
2. Dans Cloudflare, note ton **Account ID** : il s'affiche sur la page d'accueil de ton compte, colonne de droite, ou dans **Workers & Pages**.
3. Dans GitHub, dépôt **Valo** : **Settings → Secrets and variables → Actions → New repository secret**, quatre fois :
   - `CLOUDFLARE_API_TOKEN` : le jeton du point 1 ;
   - `CLOUDFLARE_ACCOUNT_ID` : l'Account ID ;
   - `TELEGRAM_TOKEN` : le token de BotFather ;
   - `WEBHOOK_SECRET` : un long mot de passe inventé, sans espace.
4. **Actions → Installer le bot sur Cloudflare → Run workflow**. À la fin, le journal affiche l'adresse du bot et « Webhook Telegram : OK ».
5. Envoie `/start` à ton bot dans Telegram.

## 3. Cloudflare (méthode manuelle) : le bot lui-même (15 min)

1. Crée un compte gratuit sur cloudflare.com (sans carte bancaire).
2. **Workers & Pages → Create → Create Worker**, nom `valo-bot`, puis **Deploy**.
3. **Edit code** : efface tout, colle le contenu de `worker.js` (le fichier à la racine du zip, pas celui du dossier `src`), puis **Deploy**.
4. **Le stockage** : menu **Storage & Databases → KV → Create**, nom `valo`.
   Retourne ensuite dans ton Worker, **Settings → Bindings → Add → KV namespace** : nom de variable `VALO` (en majuscules), namespace `valo`.
5. **Les secrets** : dans ton Worker, **Settings → Variables and Secrets → Add** :
   - `TELEGRAM_TOKEN`, de type **Secret** : le token de BotFather.
   - `WEBHOOK_SECRET`, de type **Secret** : invente un long mot de passe sans espace (par exemple 30 lettres et chiffres au hasard). Il protège le bot.
   - `WALLETS_URL`, de type **Text** : l'adresse Raw copiée à l'étape 2.6.
6. **Le déclencheur** : **Settings → Triggers → Cron Triggers → Add**, puis entre `*/15 * * * *` (toutes les 15 minutes).
7. En haut de la page du Worker, repère son adresse, du type `https://valo-bot.TON-NOM.workers.dev`.

## 4. Brancher Telegram (1 min)

1. Dans ton navigateur, ouvre l'adresse suivante (remplace les deux parties) :
   `https://valo-bot.TON-NOM.workers.dev/setup?key=TON_WEBHOOK_SECRET`
   La page doit afficher « Webhook Telegram : OK » et le nombre de traders.
2. Dans Telegram, ouvre ton bot et envoie `/start`. Il te répond qu'il est activé. À partir de là, **il ne répond plus qu'à toi**.
3. Attends 15 minutes, puis essaie `/top`.

## 5. Le scanner RektProof (5 min, après les étapes 1 à 4)

Toutes les 4 heures, GitHub récupère les bougies des perps Hyperliquid les plus actifs (au-dessus de 3 M$ de volume par jour, 40 au maximum). Il y cherche le setup « range » de RektProof. Pour chaque setup, il t'envoie sur Telegram **un graphique avec le range tracé sur la vraie chart, et le scénario dessiné en continuant la chart vers la droite** : retour sur la zone d'entrée (3e tap), puis objectif.

1. Dans Telegram, envoie `/id` à ton bot et note le numéro qu'il te donne.
2. Dans ton dépôt GitHub, crée le fichier `.github/workflows/scanner.yml` de la même façon qu'à l'étape 2.4 : **Add file → Create new file**, puis colle le contenu de `scanner.yml`. Ajoute aussi `scripts/scanner.py` si tu ne l'as pas déjà envoyé.
3. **Settings → Secrets and variables → Actions → New repository secret**, deux fois :
   - `TELEGRAM_TOKEN` : le token de BotFather. Il reste chiffré, invisible même dans un dépôt public.
   - `TELEGRAM_CHAT_ID` : le numéro donné par `/id`.
4. Onglet **Actions → Scanner RektProof → Run workflow** pour un premier essai. S'il ne trouve rien, c'est normal : il n'envoie un message que quand il y a un setup.

**Les règles**, reprises des fils publiés par RektProof (« Range strategy », « Three Tap Setup ») :
1. **Le range se forme** : deux points de swing nets en 4 h (un haut et un bas), et le prix reste dedans.
2. **Déviation** : le prix passe sous le bas (ou au-dessus du haut), puis clôture de nouveau dans le range.
3. **MSB** : en 1 h, le prix casse le dernier swing formé avant la déviation.
4. **Test de la zone formée** (3e tap) : on entre quand le prix revient sur la zone créée par la déviation.
5. **Objectif** : l'autre bord du range. **Stop** : juste derrière la déviation.

Le scanner t'écrit à deux moments d'un même setup, une seule fois chacun :
- « ⏳ Setup formé : attendre le retour sur la zone » (MSB fait, le prix n'est pas encore revenu) ;
- « ⚡ Le prix teste la zone » (c'est le 3e tap).

Il ignore les setups déjà « consommés » (le prix est presque allé à l'objectif sans repasser par la zone), ceux dont le gain possible est inférieur à 2 fois le risque, et, par défaut, ceux qui vont contre la tendance de fond (moyenne des 100 dernières bougies 4 h).

**Ce que le rejeu a montré**, honnêtement (40 jours, 36 paires, novembre-décembre 2026, marché baissier) :
- Sans filtre de tendance, les longs ont presque tous touché le stop (118 sur 150). C'est pour ça que le filtre est activé.
- Avec le filtre, il reste peu de setups (40 en 40 jours), et le résultat est à peu près nul : l'objectif (l'autre bord du range) est loin et rarement atteint en 7 jours, et souvent le prix part sans revenir sur la zone.
- Le scanner sert donc surtout à **repérer et dessiner** les setups pour toi. Il ne prouve pas qu'ils gagnent : valide chaque setup sur ton graphique.

Pour régler le scanner (volume minimum, largeur du range, filtre de tendance…), les valeurs sont en haut de `scripts/scanner.py`. Mets `AVEC_TENDANCE = False` pour voir aussi les setups contre la tendance.

## 6. Les dessins façon RektProof (2 min, après l'étape 5)

Chaque matin vers 7 h 40, GitHub regarde les 12 perps les plus échangés en **12 h** et en **1 jour**. Quand un range se forme, ou quand une déviation vient d'avoir lieu, il t'envoie **un dessin dans le style de RektProof** :
- le range numéroté 0 / 1 selon la convention de ton skill « rektproof-setups » : en reversal, 1 = l'extrême qui sera balayé et 1.618 = fin de la déviation ; en continuation, 0 = la borne où la déviation est attendue, 1 = la cible et 1.618 = cible étendue ;
- les EQ highs / EQ lows et le FVG non comblé le plus proche ;
- le scénario alternatif en gris pointillé ;
- la zone d'offre en gris au-dessus, la zone de demande en bleu en dessous ;
- le scénario tracé en blanc à main levée qui prolonge la chart, jusqu'à l'objectif marqué d'un X.

Il choisit le modèle tout seul : **reversal** (déviation sous le bas puis nouveaux hauts) ou **continuation** (déviation contre la tendance puis reprise de la tendance). Un même range n'est redessiné que s'il se passe quelque chose de nouveau.

Pour l'activer, crée le fichier `.github/workflows/scenarios.yml` de la même façon qu'à l'étape 2.4, et ajoute `scripts/dessin.py` et `scripts/scenarios.py`. Les secrets de l'étape 5 suffisent. Pour un premier essai : **Actions → Dessins RektProof → Run workflow**.

Les règles complètes sont dans la page « Bibliothèque des setups RektProof » de ton projet Claude.

## 7. Les alertes TradingView de ton indicateur (5 min, après l'étape 4)

Quand ton indicateur (par exemple « Buy and Sell CONFIRMATION ENTRY - SwingSwiss ») donne un signal, TradingView prévient le bot. Le bot te l'envoie sur Telegram avec le contexte Hyperliquid : financement, open interest, levier max, et ce que font les smart wallets. Il t'avertit si le signal va contre eux.

**Côté Cloudflare** (une seule fois) : dans ton Worker, **Settings → Variables and Secrets → Add**, ajoute `TV_SECRET` de type **Secret**. Invente un mot de passe sans espace, différent de `WEBHOOK_SECRET`. Recopie ensuite le contenu du nouveau `worker.js` dans **Edit code**, puis **Deploy**.

**Côté TradingView** : les webhooks demandent d'activer la **double authentification** sur ton compte (Profil → Paramètres → Sécurité). Ensuite, pour chaque token et chaque sens :
1. Ouvre le graphique du token dans l'**unité de temps voulue** (1 h ou 4 h conseillés), puis clique sur **Alerte**.
2. **Condition** : « Buy and Sell CONFIRMATION ENTRY… », puis **Buy** (une deuxième alerte pour **Sell**).
3. **Intervalle** : l'unité de temps choisie, pas 1 minute.
4. **Déclenchement** : **« Une fois par clôture de barre »** (le signal est confirmé seulement quand la bougie est fermée).
5. **Expiration** : la date la plus lointaine possible.
6. **Message** : efface « Time To Buy ! » et colle ceci, en remplaçant TON_TV_SECRET (et `buy` par `sell` pour l'alerte Sell) :

```
{"secret":"TON_TV_SECRET","signal":"buy","indicateur":"SwingSwiss","ticker":"{{ticker}}","tf":"{{interval}}","prix":{{close}}}
```

7. **Notifications** : coche **URL du webhook** et colle `https://valo-bot.TON-NOM.workers.dev/tradingview`.
8. **Créer**.

Avec Essential (20 alertes), une alerte Buy et une alerte Sell par token, cela fait 10 tokens. La commande `/signaux` montre les 20 derniers signaux reçus. Un même signal reçu deux fois en moins de 10 minutes n'est envoyé qu'une fois.

## 8. Les ordres confirmés sur Telegram (Hyperliquid et Bybit)

Quand un signal arrive (TradingView ou `/simuler`), le bot calcule l'ordre et te le propose avec des boutons **[✅ Hyperliquid] [✅ Bybit] [❌ Ignorer]** :
- **Taille** : 10 $ de marge × 3 par défaut. Change-la avec `/taille 20 x3`. Plafonds de sécurité : 100 $ et ×5.
- **Stop** : sous le dernier creux (achat) ou au-dessus du dernier sommet (vente), entre 1 % et 8 % (`/stop 1 8`).
- **Objectif** : 2 fois le risque (`/objectif 2`).
- **Délai** : sans réponse au bout de 30 minutes (`/delai 30`), la proposition expire.

Quand tu appuies sur un bouton, le bot vérifie que le prix n'a pas trop bougé, puis passe l'ordre **en marge isolée**. **Le stop et l'objectif sont placés chez la plateforme en même temps**, donc ils fonctionnent même si le bot tombe en panne. `/positions` montre tes positions, `/reglages` tes réglages.

**Commence en TESTNET (argent fictif).** Passe en réel seulement quand tout marche.

### Hyperliquid
1. Va sur app.hyperliquid-testnet.xyz (testnet) ou app.hyperliquid.xyz (réel), connecte ton wallet, puis **More → API**.
2. Crée un **API wallet** (clé agent), donne-lui un nom (« valo-bot ») et autorise-le. Copie sa **clé privée**. Cette clé peut trader, mais **ne peut pas retirer tes fonds**.
3. Dans Cloudflare (**Settings → Variables and Secrets**), ajoute :
   - `HL_AGENT_KEY`, de type **Secret** : la clé privée de l'API wallet ;
   - `HL_ACCOUNT`, de type **Text** : l'adresse de ton wallet principal (0x…), pour `/positions` ;
   - `HL_TESTNET`, de type **Text** : `1` pour le testnet. Supprime-la pour passer en réel.

### Bybit
1. Sur testnet.bybit.com (testnet) ou bybit.com (réel) : **Profil → API → Créer une clé**, de type « générée par le système ».
2. Permissions : **Contrats → Ordres et Positions** uniquement, en lecture-écriture. **Ne coche jamais « Retrait »**. Si tu peux, limite la clé à une adresse IP. Sinon, laisse sans restriction (Bybit l'expire alors au bout de 3 mois).
3. Dans les réglages des contrats USDT, choisis le **mode unidirectionnel** (One-Way) et la **marge isolée**.
4. Dans Cloudflare, ajoute `BYBIT_KEY` et `BYBIT_SECRET` (type **Secret**), et `BYBIT_TESTNET` = `1` (type **Text**) pour le testnet.

### Mettre à jour le bot
Recopie le nouveau `worker.js` dans **Edit code**, puis **Deploy**. Rouvre ensuite une fois l'adresse `https://valo-bot.TON-NOM.workers.dev/setup?key=TON_WEBHOOK_SECRET` : c'est ce qui active les boutons.

### Premier essai
Dans Telegram, envoie `/simuler POPCAT buy 240` : tu reçois une proposition avec les boutons. Appuie sur **Hyperliquid** (testnet), puis vérifie avec `/positions` et sur le site du testnet. Fais la même chose avec Bybit.

### Limites connues
- **Bybit bloque les connexions venant des États-Unis.** Si l'ordre Bybit répond « 403 / blocage géographique », c'est que Cloudflare a exécuté le bot depuis un serveur américain. Dis-le-moi, on fera passer Bybit autrement.
- **Le plan gratuit de Cloudflare limite le calcul à 10 ms par exécution.** La signature d'un ordre Hyperliquid est juste à cette limite quand le bot vient de se réveiller. Si un ordre échoue avec une erreur « CPU » ou « exceeded », réessaie. Si ça se répète, le plan Workers payant règle le problème.
- Le bot ne gère pas la sortie au signal inverse : il sort au stop ou à l'objectif. Tu peux toujours fermer une position à la main sur la plateforme.

---

## Utilisation

| Commande | Ce qu'elle fait |
|---|---|
| `/top` | Qui est long ou short en ce moment, chez les 35 traders suivis |
| `/wallets ETH` | Le détail pour un token, avec son financement |
| `/funding` | Les perps où un camp est trop chargé |
| `/pause` · `/reprise` | Couper ou rallumer les alertes |
| `/etat` | L'heure de la dernière lecture |
| `/id` | Ton numéro de conversation (pour le scanner) |
| `/signaux` | Les derniers signaux TradingView reçus |
| `/simuler POPCAT buy 240` | Faux signal pour tester les boutons d'ordre |
| `/positions` | Tes positions ouvertes (Hyperliquid, Bybit) |
| `/reglages` · `/taille 20 x3` · `/stop 1 8` · `/objectif 2` · `/delai 30` | Réglages des ordres |

Le bot t'écrit tout seul dans trois cas :
- **au moins 3 traders** ouvrent ou ferment dans le même sens sur un token en 15 minutes ;
- un perp devient **trop chargé d'un côté** : financement au-dessus de +0,07 %/jour ou en dessous de −0,014 %/jour, mêmes seuils que Valo ;
- chaque matin vers **8 h**, avec un résumé.

Le jour où la liste des traders change, il ne compare pas avec la veille, pour éviter les fausses alertes.

## Si ça ne marche pas

- **Pas de réponse à `/start`** : rouvre l'adresse `/setup?key=...` et vérifie qu'elle affiche « OK ». Vérifie aussi que le token est collé sans espace.
- **`/top` dit « Pas encore de données »** : vérifie le déclencheur (étape 3.6) et la variable `WALLETS_URL`. Dans Cloudflare, l'onglet **Logs** du Worker montre les erreurs.
- **Changer les critères des traders** : en haut de `scripts/select_wallets.py` (taille du compte, gain minimum…).
- **Changer le nombre d'alertes** : en haut de `worker.js`. `DELTA = 3` veut dire « au moins 3 traders » : mets 4 ou 5 pour moins d'alertes.

Ce n'est pas un conseil financier : le bot montre ce que font d'autres traders, pas ce que tu dois faire.
