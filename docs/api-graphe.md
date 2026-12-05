# Proposition : extension de l'API pour la vue graphe des flux (lot web → lot api)

Statut : **proposé** par le lot `web` (#6), à valider par le lot `api` (#5). Rien ici ne remplace `AGENTS.md` §5.4 : ce sont des routes **en plus**, en lecture, sauf la relance d'un agent.

## Pourquoi
L'interface a trois publics :
- **Logisticien** : tous les sites, un graphe national des flux (magasins, fournisseurs, transferts, commandes). On clique sur un flux pour décider.
- **Directeur de magasin** : son magasin, ses flux entrants et sortants, ses rayons (`dept_id`), puis les produits d'un rayon.
- **Opérateur des agents** : la liste des appels d'agents d'une exécution, leur coût, la relance d'un agent, et le graphe d'exécution issu de la trace Langfuse.

Le graphe est la vue centrale. Toutes les routes ci-dessous renvoient des **nœuds et arêtes prêts à afficher** : le front ne recalcule rien (règle « les chiffres viennent de ClickHouse »).

## Routes proposées

| Méthode | Route | Réponse | Source |
|---|---|---|---|
| GET | `/runs/{run_id}/graph?state=&dept_id=` | `FlowGraph` | `signals` + `actions` |
| GET | `/runs/{run_id}/stores/{store_id}?dept_id=` | `StoreSummary` | `signals` agrégés par rayon + `actions` |
| GET | `/runs/{run_id}/stores/{store_id}/depts/{dept_id}` | `DeptItems` | `signals` par produit |
| GET | `/runs/{run_id}/agents` | `AgentCall[]` | `agent_outputs` + `runs` |
| POST | `/runs/{run_id}/agents/{agent}/rerun` `{model}` | `AgentCall` | relance `agents.run_state` ou `run_supervisor` |
| GET | `/runs/{run_id}/trace-graph` | `TraceGraph` | table `trace_nodes` (voir Langfuse) |

Les décisions restent sur la route existante `POST /actions/{action_id}/decision` : chaque arête du graphe porte son `action_id`.

## Formes (JSON)

```jsonc
// FlowGraph
{ "nodes": [
    { "id": "TX_1", "type": "store", "label": "TX_1", "state_id": "TX", "store_id": "TX_1",
      "kpis": { "on_hand": 4120, "demand_median": 3890, "demand_q90": 4410, "days_to_stockout": null, "n_alerts": 0 },
      "status": "surplus" },
    { "id": "supplier", "type": "supplier", "label": "Fournisseurs", "kpis": { … }, "status": "ok" } ],
  "edges": [
    { "id": "act_123", "source": "TX_1", "target": "TX_3", "kind": "transfer", "action_id": "act_123",
      "item_id": "HOUSEHOLD_1_118", "dept_id": "HOUSEHOLD_1", "cat_id": "HOUSEHOLD",
      "qty_median": 310, "qty_q90": 420, "reliability": "reliable", "status": "pending",
      "reason": "…", "proposed_by": "state_agent_TX" },
    { "id": "act_456", "source": "supplier", "target": "CA_3", "kind": "order", … } ] }

// StoreSummary
{ "store_id": "TX_3", "state_id": "TX",
  "depts": [ { "dept_id": "HOUSEHOLD_1", "cat_id": "HOUSEHOLD", "on_hand": 820, "demand_median": 1130,
               "demand_q90": 1290, "gap_median": -310, "gap_q90": -470, "days_to_stockout": 9,
               "reliability": "reliable", "n_items_at_risk": 4 } ],
  "incoming": [ FlowEdge… ], "outgoing": [ FlowEdge… ] }

// DeptItems
{ "store_id": "TX_3", "dept_id": "HOUSEHOLD_1",
  "items": [ { "item_id": "HOUSEHOLD_1_118", "series_id": "HOUSEHOLD_1_118_TX_3", "on_hand": 40,
               "demand_median": 75, "demand_q90": 96, "days_to_stockout": 9,
               "reliability": "reliable", "kind": "need" } ] }

// AgentCall
{ "agent": "state_agent_TX", "step": "state_planning", "status": "done", "model": "mistral-large-4",
  "started_at": "…", "duration_ms": 8420, "tokens_in": 5120, "tokens_out": 830, "cost_usd": 0.041,
  "summary": "2 transferts proposés, 1 besoin non couvert", "langfuse_observation_url": "https://cloud.langfuse.com/project/<p>/traces/<t>?observation=<o>" }

// TraceGraph
{ "trace_id": "…", "langfuse_trace_url": "…",
  "nodes": [ { "id": "<observation_id>", "parent_id": null, "name": "run", "type": "span", "latency_ms": 41200, "status": "ok", "langfuse_url": "…" },
             { "id": "…", "parent_id": "<run>", "name": "state_agent_TX", "type": "span", "agent": "state_agent_TX", … },
             { "id": "…", "parent_id": "<state_agent_TX>", "name": "mistral.chat", "type": "generation", "model": "mistral-large-4",
               "latency_ms": 3100, "tokens_in": 2400, "tokens_out": 410, "cost_usd": 0.018, "status": "ok", "langfuse_url": "…" },
             { "id": "…", "parent_id": "<state_agent_TX>", "name": "propose_transfer", "type": "tool", … } ] }
```

## Langfuse dans le graphe : ce qu'on propose
**Ne pas relire Langfuse pour dessiner le graphe.** On écrit nous-mêmes un nœud par observation au moment où on la crée, et Langfuse reste la source de vérité pour le détail :

1. Dans chaque fonction tracée (`@observe`), après l'appel : `langfuse.get_current_observation_id()` et `trace_id()` donnent les identifiants. On insère une ligne dans une table `trace_nodes` (`run_id, trace_id, observation_id, parent_id, name, type, agent, model, started_at, latency_ms, tokens_in, tokens_out, cost_usd, status`). C'est quelques lignes dans `hack/tracing.py` (décorateur enveloppant `observe`), à discuter avec qui tient `tracing.py`.
2. `GET /runs/{id}/trace-graph` = un `SELECT` sur `trace_nodes`. Rapide, marche même si Langfuse est lent, et chaque nœud porte son lien profond : `{LANGFUSE_HOST}/project/{project_id}/traces/{trace_id}?observation={observation_id}`.
3. Le coût total vient toujours de Langfuse (règle §5.5) ; `trace_nodes.cost_usd` sert à l'affichage par nœud.

Pourquoi : l'API de lecture de Langfuse v4 a changé (certaines routes `/api/public/traces` sont refusées en mode « events only »), et la latence d'ingestion rend un graphe « en direct » peu fiable pendant la démo.

## Ce que le front fait en attendant
Le lot `web` code contre ces formes avec des données factices (`web/src/lib/mock.ts`, `NEXT_PUBLIC_MOCK=1`). Quand une route existe pour de vrai, il suffit de la brancher : les types sont dans `web/src/lib/types.ts`, section « Proposed API extension ».
