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

- `approve` : la quantité retenue est `qty_q90`.
- `edit` : `qty` est obligatoire.
- `reject` : l'action passe à `rejected`.
- `by` est obligatoire : on sait toujours qui a signé.
- Une action approuvée finit à `executed_sandbox` : rien ne part dans le monde réel.
- Erreurs : `404` identifiant inconnu, `409` action déjà décidée ou `qty` manquant, `422` corps invalide.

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
| `forecast` | `hack.pipeline.run` existe | `pipeline.run(run_id, as_of, states=[...])`, puis il lit `signals` (alertes) et `backtests` (scores) |
| `agents` | `hack.agents.run_state` et `run_supervisor` existent | `agents.run_state(run_id, state)` → `StateReport` ; `agents.run_supervisor(run_id)` → `SupervisorReport`. Les actions se proposent par `hack.actions.propose` |

**L'interface doit afficher ce bandeau** quand `mock` est vrai : un contenu de bouchon n'est pas une donnée.
Avec le bouchon de prévision, `backtest` vaut `null` (aucun chiffre de précision inventé) et `/forecast` renvoie `"mock": true`.

Une étape qui plante met l'exécution à `failed`, avec la raison dans `error`.

## Réglages

| Variable | Défaut | Effet |
|---|---|---|
| `HACK_ENGINE` | `mock` | `mock` : tout est factice, aucune dépendance. `real` : le moteur réel ci-dessus |
| `HACK_MOCK_STEP_SECONDS` | `3` | durée de chaque phase automatique en mode factice |
