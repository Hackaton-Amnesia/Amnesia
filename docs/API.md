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

## Réglages

| Variable | Défaut | Effet |
|---|---|---|
| `HACK_ENGINE` | `mock` | seul `mock` existe pour l'instant ; le moteur réel viendra derrière les mêmes routes |
| `HACK_MOCK_STEP_SECONDS` | `3` | durée de chaque phase automatique en mode factice |
