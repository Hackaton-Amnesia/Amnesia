# L'API (lot `api`)

Le serveur que l'interface appelle. Par défaut il tourne en **mode factice** : aucune base, aucune clé, aucun modèle. Les formes de données sont les vraies ; seul le contenu est inventé.

```bash
make install
make api          # http://localhost:8000 — documentation interactive : http://localhost:8000/docs
```

Dans `web/` : `NEXT_PUBLIC_API_URL=http://localhost:8000`.

## Les routes

| Méthode | Route | Ce qu'elle renvoie |
|---|---|---|
| GET | `/health` | `{ok, engine}` |
| POST | `/runs` — corps optionnel `{as_of?, states?}` | `{run_id}` ; l'exécution avance toute seule |
| GET | `/runs` | la liste des exécutions (résumé) |
| GET | `/runs/latest` | la dernière exécution terminée. Il y en a toujours une au démarrage : `demo` |
| GET | `/runs/{run_id}` | l'exécution complète : `status`, `alerts`, `states`, `supervisor`, `actions`, `timeline`, `backtest`, `cost_usd`, `langfuse_trace_url` |
| GET | `/runs/{run_id}/forecast?series_id=&horizon=` | `history`, `forecast` (médiane, q10, q90), `backtest` (réel contre prévu). `horizon` = 28 (jours) ou 91 (13 semaines) |
| POST | `/actions/{action_id}/decision` — `{decision, by, qty?}` | l'action décidée |

Le schéma exact de chaque réponse est dans `/docs` et dans `src/hack/api/models.py`.

## Impact et ratés (`impact`, `backtest.misses`)

Deux blocs de `GET /runs/{run_id}`, calculés sans appel au modèle (`src/hack/api/impact.py`), sur les deux moteurs.

`impact` — ce que les actions approuvées couvrent parmi les alertes de rupture du run :

| Champ | Sens |
|---|---|
| `needs_total` | nombre d'alertes de rupture (`alerts`) |
| `needs_covered` | alertes dont le (magasin, produit) est la cible d'une action approuvée (`executed_sandbox`) avec une quantité > 0. Cible : `to_store` d'un transfert, `store_id` d'une commande |
| `needs_pending`, `needs_rejected` | même règle pour les actions en attente ou refusées (une alerte compte une fois, au meilleur statut) |
| `needs_uncovered` | aucune action, ou seulement une approbation à 0 unité |
| `units_secured` | somme des `qty_decided` approuvées (transferts et commandes ; `briefing` exclu) |
| `units_at_stake_median`, `units_at_stake_q90` | somme des `qty_median` et des `max(qty_q90, qty_median)`, tous statuts |
| `revenue_protected_usd`, `prices_known` | `units_secured` valorisé au dernier prix connu par (magasin, produit) dans `hackathon.m5_prices` (fichier de prix Kaggle M5). `null` et `false` en mode factice ou si la requête échoue : aucun prix inventé |
| `summary` | une phrase en français, prête à afficher |

Le stock reste **simulé** : ces unités et ces dollars mesurent les décisions sur ce stock simulé.

`backtest.misses` — où Timestral fait pire que la référence saisonnière naïve, série par série (table `backtests`) : `n_worse_than_naive`, `share_worse_than_naive` (part des séries comparables), `worst` (au plus 5 : `series_id`, `mase`, `naive_mase`, plus gros écart d'abord). `null` en mode factice et quand il n'y a pas de backtest.

## Le cycle d'une exécution

`forecasting → state_planning → awaiting_state_approval → supervising → awaiting_supervisor_approval → done`

- L'interface **interroge `GET /runs/{id}` toutes les secondes** tant que le statut n'est pas `done`.
- À `awaiting_state_approval`, les transferts sont dans `actions` avec `status = pending` et `stage = state`. L'exécution ne repart que lorsque **tous** sont décidés.
- À `awaiting_supervisor_approval`, même chose pour les commandes (`stage = supervisor`).
- Un transfert refusé revient en commande fournisseur chez le superviseur.

## Décider une action

```bash
curl -X POST localhost:8000/actions/<action_id>/decision \
  -H 'content-type: application/json' \
  -d '{"decision": "edit", "by": "Maria", "qty": 350}'
```

- `approve` : la quantité retenue est la plus grande de `qty_q90` et `qty_median` (un transfert plafonné par le stock du magasin source peut avoir un q90 plus bas que sa médiane).
- `edit` : `qty` est obligatoire.
- `reject` : l'action passe à `rejected`.
- `by` est obligatoire : on sait toujours qui a signé.
- Une action approuvée finit à `executed_sandbox` : rien ne part dans le monde réel.
- Erreurs : `404` identifiant inconnu, `409` action déjà décidée ou `qty` manquant, `422` corps invalide.

## Les vues pour l'interface

Six routes en plus, aux formes proposées par le lot web (`docs/api-graphe.md`). Elles tournent sur les deux moteurs.

| Méthode | Route | Ce qu'elle renvoie |
|---|---|---|
| GET | `/runs/{id}/graph?state=&dept_id=` | `nodes` (un par État, un par magasin, les fournisseurs) et `edges` (une par action). Chaque magasin porte son stock et sa demande |
| GET | `/runs/{id}/stores/{store}?dept_id=` | les 7 rayons du magasin (stock, demande, écart, jours avant rupture, fiabilité) et ses flux entrants et sortants |
| GET | `/runs/{id}/stores/{store}/depts/{dept}` | les produits du rayon ; `series_id` sert à appeler `/forecast` |
| GET | `/runs/{id}/agents` | un appel par étape d'agent : modèle, durée, tokens, coût, lien Langfuse de l'étape |
| POST | `/runs/{id}/agents/{agent}/rerun` `{model}` | factice : l'appel recalculé sur l'autre modèle. Moteur réel : `501` (voir plus bas) |
| GET | `/runs/{id}/trace-graph` | l'arbre de la trace. `source` vaut `langfuse` (agents, appels au modèle, appels d'outils, lien profond par nœud) ou `timeline` si Langfuse ne répond pas |

### Ce qui est connu et ce qui ne l'est pas

Chaque bloc de chiffres porte deux drapeaux, à afficher tels quels (« — » quand c'est faux) :

| Drapeau | Vrai quand |
|---|---|
| `stock_known` | le stock vient des bases par magasin (`store_*`, vues `hq.v_*`) quand elles existent, sinon de `hackathon.inventory`. Dans les deux cas c'est un stock **simulé**. `GET /health` dit laquelle sert : `stock_source` = `HqKpis` ou `InventoryKpis` |
| `demand_known` | la demande vient de Timestral, par la table `signals` de la chaîne de prévision |

Sur le moteur réel, tant que la chaîne de prévision n'est pas branchée : **stock connu, demande inconnue** (`demand_median`, `demand_q90` et les écarts valent 0, `demand_known` faux). Aucune demande n'est inventée.

`timeline[]` porte aussi, par étape, `model` et `langfuse_url`.

**Relance d'un agent sur le moteur réel** : pas disponible. `hack.llm.chat` prend son modèle dans `MISTRAL_LARGE_MODEL` pour tout le processus ; choisir un modèle par appel demande d'y ajouter un paramètre.

**Contrôle d'étape** : une décision sur une action qui n'est pas à l'étape en cours renvoie `409`.

## Parler à l'orchestrateur

```bash
curl -X POST localhost:8000/runs/<run_id>/chat -H 'content-type: application/json' \
  -d '{"message": "Où en est le Texas ?", "history": [], "by": "Maria"}'
```

Réponse : `{reply, steps[], model, tokens_in, tokens_out, cost_usd, duration_ms}`. `steps` liste les outils que l'orchestrateur a lus pour répondre.

- Il répond par Mistral (clé `MISTRAL_API_KEY`), avec huit outils **en lecture seule** sur l'exécution : état, alertes, actions, appels d'agents, stock par magasin, rayons, produits, prévision d'un produit.
- **Il ne décide rien** : il n'a aucun outil pour approuver, modifier ou refuser. Les décisions restent sur `POST /actions/{id}/decision`.
- `history` : les tours précédents (`{role: "user" | "assistant", content}`), les 8 derniers sont gardés.
- Chaque question est tracée dans Langfuse sous la trace de l'exécution (étape `chat`), avec ses tokens et son coût.
- `HACK_CHAT_MODEL` choisit le modèle de la conversation. Mesuré le 5 décembre : `mistral-small-latest` répond en 3 s pour 0,001 $ ; `mistral-large-4` réfléchit d'abord et répond en 20 s pour 0,015 $.
- Erreurs : `404` exécution inconnue, `422` message vide, `503` clé Mistral absente, `502` l'agent n'a pas abouti.

## Le moteur réel

```bash
make api-real     # mêmes routes, sur ClickHouse et Langfuse (clés dans .env)
```

Il enchaîne les étapes, s'arrête aux deux validations humaines et écrit tout :

| Quoi | Où |
|---|---|
| Chaque exécution (son état complet) | table `runs` ; les exécutions survivent à un redémarrage du serveur |
| Chaque action et chaque décision | table `actions` : `pending`, puis `approved` et `executed_sandbox`, ou `rejected` |
| Une trace par exécution | Langfuse : `forecast`, `state_CA`, `state_TX`, `state_WI`, `supervisor`, et un score `hil_decision` par décision humaine |
| Tokens et coût par agent | lus dans `agent_outputs`, donc comptés pour tout agent qui passe par `hack.llm.chat` ou le harnais avec le bon `run_id` |

### Ce qui est vrai et ce qui ne l'est pas encore

Deux étapes viennent d'autres lots. Tant que leur module n'existe pas, un **bouchon** les remplace par un contenu de démonstration. Chaque exécution le dit :

```json
"stages": {"forecast": "stub", "agents": "stub"},   // "real" dès que le module est là
"mock": true                                         // vrai tant qu'il reste un bouchon
```

| Étape | Devient réelle quand | Ce que le moteur appelle |
|---|---|---|
| `forecast` | `hack.forecast.run` existe | `forecast.run(run_id, as_of, states=[...])`, puis il lit `signals` (alertes) et `backtests` (scores) |
| `agents` | `hack.agents.run_state` et `run_supervisor` existent | `agents.run_state(run_id, state)` → `StateReport` ; `agents.run_supervisor(run_id)` → `SupervisorReport`. Les actions se proposent par `hack.actions.propose` |

**L'interface doit afficher ce bandeau** quand `mock` est vrai : un contenu de bouchon n'est pas une donnée.
Avec le bouchon de prévision, `backtest` vaut `null` (aucun chiffre de précision inventé) et `/forecast` renvoie `"mock": true`.

Une étape qui plante met l'exécution à `failed`, avec la raison dans `error`.

## Réglages

| Variable | Défaut | Effet |
|---|---|---|
| `HACK_ENGINE` | `mock` | `mock` : tout est factice, aucune dépendance. `real` : le moteur réel ci-dessus |
| `HACK_MOCK_STEP_SECONDS` | `3` | durée de chaque phase automatique en mode factice |
