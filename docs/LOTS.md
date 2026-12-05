# Les 5 lots

Un lot par personne. Chacun a **son dossier**, sa branche `lot/<nom>` et sa commande de vérification. Les contrats entre lots sont dans `AGENTS.md` §5 : on code contre eux avec des données factices tant que le voisin n'a pas fini, donc **personne n'attend personne**.

| Lot | Dossier | Fichier SQL | Points visés | Pris par |
|---|---|---|---|---|
| `data` | `src/hack/data/` | `sql/data.sql` | ClickHouse à l'échelle (15) | à choisir |
| `forecast` | `src/hack/forecast/` | `sql/pipeline.sql` | prévision (25) | à choisir |
| `agents` | `src/hack/agents/` | — | multi-agents (25) | à choisir |
| `api` | `src/hack/api/` | `sql/api.sql` | observabilité (20) | à choisir |
| `web` | `web/` | — | décision et impact (15), et la démo | à choisir |

La personne du lot `api` tient aussi le rendu : vidéo, lien Langfuse, section « Built during event » du README.
Dès qu'un lot est fini, sa personne rejoint le lot `web` : l'interface est notre priorité.

Pour prendre un lot : écrire son prénom dans le tableau, créer le ticket GitHub en collant le bloc ci-dessous, puis `git switch -c lot/<nom>`.

---

## lot/data — les données et le stock

**Dossier** : `src/hack/data/`, `sql/data.sql` · **Vérification** : `make lint` et `uv run pytest tests/test_data.py -q`

**Ce que ça fait marcher** : les ventes M5 sont dans ClickHouse avec leur hiérarchie, un stock simulé existe pour chaque produit et magasin, et les autres lots obtiennent leurs séries par une requête SQL.

**Coutures** — expose : tables `series_meta`, `inventory`, vue `series_dept_store` ; `data.load_m5()`, `data.build_inventory(as_of)`, `data.select_series(state, cat, as_of, top_n)`. Écrit dans `raw_series` (`source = 'm5'`).

- [ ] M5 chargé (cluster de l'événement, ou Hugging Face : voir `docs/DATA.md`) ; le nombre de séries et de lignes est collé dans le ticket
- [ ] `series_meta` remplie : `item_id`, `dept_id`, `cat_id`, `store_id`, `state_id` pour chaque série
- [ ] Vue `series_dept_store` : ventes agrégées par rayon et par magasin (70 séries), **calculées en SQL**
- [ ] `build_inventory(as_of)` : stock simulé, marqué `synthetic`, réglé pour que la démo contienne des ruptures et des excédents (règle écrite dans `docs/DATA.md`)
- [ ] `select_series(...)` ne renvoie rien après `as_of` (test)
- [ ] Une agrégation hebdomadaire en SQL pour l'horizon de 13 semaines

---

## lot/forecast — la chaîne de prévision

**Dossier** : `src/hack/forecast/`, `sql/pipeline.sql` · **Vérification** : `make lint` et `uv run pytest tests/test_forecast.py -q`

**Ce que ça fait marcher** : pour une date donnée, toutes les séries choisies sont prévues par Timestral, le backtest dit de combien on se trompe, et chaque produit de chaque magasin reçoit un signal : besoin, excédent ou rien.

**Coutures** — consomme `data.select_series`, `inventory`. Expose `forecast.run(run_id, as_of, states, top_n)`, `forecast.reliability(...)`, table `signals`. Écrit `forecasts`, `backtests`. Réutilise `hack.backtest` et `forecast_series`.

- [ ] Poids Timestral téléchargés ; la durée d'une prévision de 28 jours sur 100 séries est collée dans le ticket
- [ ] Prévision **par lots** (plusieurs séries par appel), pas une série à la fois
- [ ] Deux horizons : 28 jours (quotidien) et 13 semaines (hebdomadaire)
- [ ] Backtest : les 28 jours avant `as_of` sont cachés, prévus, comparés ; MASE, WQL, couverture q10–q90 dans `backtests`, et le résultat face au naïf saisonnier (7 jours) collé dans le ticket, bon ou mauvais
- [ ] `signals` remplie : demande médiane et q90, stock, écart, `kind`, `days_to_stockout`, `reliability` selon les seuils de `AGENTS.md` §4
- [ ] Scores `mase` et `coverage_80` posés sur la trace Langfuse
- [ ] Timestral depuis le SQL : vérifié le 5 décembre à 13h50, notre service ClickHouse n'a aucune fonction Timestral. On garde l'appel Python ; demander aux mentors seulement si quelqu'un est libre
- [ ] **Piège** : `hack.backtest.run_backtest` a `season=24` par défaut et cache la fin de la série entière. Pour M5 : `season=7` et coupe à `as_of`, sinon le MASE est faux et le backtest voit après `as_of`
- [ ] Une exécution réelle à `as_of = 2016-05-22` gardée en base, et un script qui note ses prévisions contre les ventes du jury dès qu'elles sont chargées (MASE, WQL, couverture, score Langfuse)
- [ ] `pipeline.run` renvoie le texte du SQL de sélection, les paramètres de l'appel Timestral et le nombre de séries prévues sur 30 490 ; `top_n` monté aussi haut que le CPU le permet

---

## lot/agents — les 3 agents d'État et le superviseur

**Dossier** : `src/hack/agents/` · **Vérification** : `make lint` et `uv run pytest tests/test_agents.py -q`

**Ce que ça fait marcher** : chaque agent d'État lit ses signaux et propose des transferts entre ses magasins ; le superviseur lit les trois rapports et propose les commandes fournisseur. Rien n'est exécuté sans approbation.

**Coutures** — consomme `signals`, `forecasts`, `backtests`. Expose `agents.run_state(run_id, state) -> StateReport`, `agents.run_supervisor(run_id) -> SupervisorReport`. Écrit `actions` (`pending`) via `hack.actions.propose`, et `agent_outputs` via `hack.llm.chat`.

- [ ] Les outils du §4 de `AGENTS.md` existent et sont tracés
- [ ] Un agent d'État ne propose que des transferts **dans son État**, et jamais pour `FOODS` (test)
- [ ] Chaque action porte `qty_median`, `qty_q90`, `forecast_id`, `reliability` ; ses quantités se retrouvent par requête dans `signals` (test)
- [ ] Sur un signal `unreliable`, l'agent le dit dans `reason` et propose la quantité prudente
- [ ] Le superviseur tient compte des transferts **approuvés ou refusés** avant de commander
- [ ] Les 3 agents d'État tournent en parallèle ; une sortie JSON invalide est rejouée une fois
- [ ] Développement sur `mistral-small-latest` et un seul État ; le coût d'une exécution complète en `mistral-large-4` est collé dans le ticket
- [ ] `plan_run` : le superviseur ouvre l'exécution par un plan (États, catégories, `top_n`, raison) en `mistral-large-4`, écrit dans `agent_outputs` (`AGENTS.md` §1, point 1)
- [ ] Chaque action porte `service_level` (`median` ou `q90`) et sa raison cite le calendrier quand il compte (outil `get_calendar`) ; la quantité reste celle de `signals`
- [ ] Si le budget manque : agents d'État sur un petit modèle, superviseur toujours en `mistral-large-4`

---

## lot/api — l'orchestration, les traces et le rendu

**Dossier** : `src/hack/api/`, `sql/api.sql` · **Vérification** : `make lint` et `uv run pytest tests/test_api.py -q`

**Ce que ça fait marcher** : une exécution se lance d'un appel, s'arrête aux deux points d'approbation, reprend après décision, et tout se retrouve dans une seule trace Langfuse avec son coût.

**Coutures** — expose les routes de `AGENTS.md` §5.4 et la table `runs`. Consomme `forecast.run`, `agents.run_state`, `agents.run_supervisor`, `hack.actions.decide`.

- [ ] **En premier (30 min)** : toutes les routes répondent avec des données factices réalistes, pour débloquer le lot `web` ; `make api` lance le serveur
- [ ] L'exécution suit les statuts du §3 et ne dépasse jamais un point d'arrêt sans décision
- [ ] `POST /actions/{id}/decision` accepte approuver, modifier (nouvelle quantité), refuser, avec le nom de la personne
- [ ] Une trace Langfuse par exécution, un span par étape ; score `hil_decision` à chaque décision
- [ ] `cost_usd` et `langfuse_trace_url` renvoyés par `GET /runs/{id}` ; `timeline[]` rempli
- [ ] `GET /runs/latest` sert une exécution déjà calculée (plan B si le wifi tombe)
- [ ] Le rendu : vidéo, lien Langfuse, section « Built during event » du README, soumis avant 16h45
- [ ] L'exécution montrée au jury a `stages = {forecast: real, agents: real}` ; `GET /runs/latest` ne doit jamais servir une exécution `stub`
- [ ] L'étape `plan` ouvre la frise ; l'étape de prévision porte `sql` et `forecast_call` (`AGENTS.md` §5.4)
- [ ] Une trace `mistral-large-4` affiche un coût non nul dans Langfuse ; sinon `cost_details` dans `hack.llm.chat`, à voir avec la personne qui tient ce fichier. Prix de `harness/pricing.py` vérifiés

---

## lot/web — l'interface

**Dossier** : `web/` · **Vérification** : `npm run lint && npm run build` dans `web/`

**Ce que ça fait marcher** : un responsable voit en un coup d'œil où les ruptures arrivent, comprend pourquoi l'agent propose chaque action, et approuve, modifie ou refuse.

**Coutures** — consomme uniquement l'API de `AGENTS.md` §5.4 (`NEXT_PUBLIC_API_URL`). Aucune clé secrète dans le navigateur.

- [ ] **Vue d'ensemble** : les 3 États et leurs 10 magasins, avec les alertes (« rupture dans 9 jours ») et un bouton pour lancer une exécution à une date
- [ ] **Vue État** : le rapport de l'agent, les transferts proposés sous forme de cartes (de quel magasin vers lequel, médiane et q90 côte à côte, fiabilité, raison), boutons Approuver / Modifier / Refuser
- [ ] **Vue superviseur** : les commandes fournisseur, mêmes cartes, mêmes boutons
- [ ] **Courbe en éventail** au clic sur un produit : historique, médiane, bande q10–q90, et la zone de backtest (prévu contre réel)
- [ ] **Carte de backtest** toujours visible : MASE, couverture, nombre de séries, face au naïf
- [ ] **Frise des agents** : qui a travaillé, combien de temps, tokens, coût ; coût total de l'exécution ; lien vers la trace Langfuse
- [ ] États vide, chargement et erreur sur chaque écran ; le stock est étiqueté « simulé »
- [ ] Le plan de l'orchestrateur en tête de la frise ; le SQL et l'appel Timestral dépliables sur l'étape de prévision
- [ ] Le niveau de service écrit à côté de chaque quantité (« 310 à 50 %, 420 à 90 % »), et celui que l'agent recommande mis en avant
- [ ] Un bandeau visible quand un étage de l'exécution est `stub`
