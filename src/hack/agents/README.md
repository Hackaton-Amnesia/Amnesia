# Lot agents — les 3 agents d'État et le superviseur

Ticket : #4 · Code : `src/hack/agents/` · Tests : `tests/test_agents.py` · Fusionné par la PR #43 · Codé pendant le hackathon (5 décembre 2026).

Quatre agents Mistral transforment les signaux de stock en propositions de transferts et de commandes. Rien ne part sans un humain : chaque proposition est une action `pending`.

## Le principe : le modèle choisit, le code compte

Mistral désigne quoi transférer ou commander, et entre quels magasins. **Toutes les quantités sont calculées par le code** à partir de la table `signals`. Une quantité écrite par le modèle n'est jamais lue.

## Le déroulé

1. La chaîne de prévision (lot forecast) écrit les `signals` : besoin ou excédent par magasin et par article.
2. `run_states` lance les 3 agents d'État (CA, TX, WI) **en parallèle**. Chacun propose des transferts entre ses magasins.
3. **Arrêt humain n°1** : le responsable d'État approuve, modifie ou refuse chaque transfert.
4. `run_supervisor` calcule les besoins restants et propose les commandes fournisseur.
5. **Arrêt humain n°2** : le responsable national décide des commandes.
6. Les actions approuvées sont « exécutées » dans le bac à sable, sans rien toucher de réel.

## Les garde-fous

| Règle | Comment le code l'applique |
| --- | --- |
| Transferts dans l'État seulement | l'agent ne lit que les signaux de son État ; une paire avec un magasin d'un autre État est écartée |
| Jamais de transfert `FOODS` | catégorie filtrée (chaîne du froid) ; le besoin part au superviseur |
| Quantités tirées de `signals` | transfert = min(besoin du receveur, excédent du donneur), à la médiane et au q90 |
| Prudence sur un signal `unreliable` | quantité plafonnée à stock − 7 jours de demande, et la raison le dit |
| Transferts déjà décidés | le superviseur retranche les approuvés ; un refusé laisse le besoin ouvert ; un en attente ne compte pas |
| Réponse illisible | JSON invalide rejoué une fois ; au 2ᵉ échec, erreur écrite dans `agent_outputs`, les autres États continuent |
| Données ≠ consignes | les signaux sont donnés au modèle comme données, et le prompt le dit |

## Exemple (tiré des tests)

CA_3 manque de 310 unités de `HOUSEHOLD_1_118` (420 au q90) ; CA_1 en a 520 de trop (480 au q90). Le faux Mistral du test propose 9999 unités. L'agent propose **310 à la médiane, 420 au q90**, et écarte dans la même réponse un transfert `FOODS` et un transfert depuis le Texas.

## Le code

| Fonction | Fichier | Rôle |
| --- | --- | --- |
| `run_state(run_id, state)` | `__init__.py` | agent d'un État : signaux → Mistral → paires vérifiées → transferts `pending` → rapport |
| `run_states(run_id, states)` | `__init__.py` | les 3 États en parallèle |
| `run_supervisor(run_id)` | `__init__.py` | besoins restants après transferts décidés → commandes `pending` |
| `propose_transfer`, `propose_order` | `tools.py` | calcul des quantités et écriture de l'action |
| `get_signals`, `get_forecast`, `get_backtest`, `write_report` | `tools.py` | lectures ClickHouse, rapport dans `agent_outputs` |
| `query_rows(table, **where)` | `tools.py` | seule porte vers ClickHouse : tables connues, valeurs en paramètres |

Chaque agent et chaque outil est tracé dans Langfuse. L'API utilise ces fonctions dès qu'elles existent (`src/hack/api/ports.py`, mode `real`).

## Vérifier

```
make lint
uv run pytest tests/test_agents.py -q
```

Les tests tournent sans réseau : une fausse base en mémoire et un faux Mistral (`tests/fixtures/agents/`).

## Limites connues

- Pas encore lancé sur la vraie base ClickHouse ni avec le vrai Mistral ; le coût d'une exécution en `mistral-large-4` reste à mesurer.
- Le stock de sécurité de 7 jours est un choix du lot, à valider par l'équipe (`SAFETY_STOCK_DAYS` dans `tools.py`).
- La suite (candidats classés par argent en jeu, registre de stock, budget et niveau de service, briefing) est décrite dans #4 ; l'évaluation dans #27.
