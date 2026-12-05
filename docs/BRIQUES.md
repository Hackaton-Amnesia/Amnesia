# Les briques d'Amnesia et comment elles se branchent

Statut : **proposé** (lot web, 5 déc.). S'appuie sur ce qui existe déjà sur `main` : `api/ports.py`, `harness/tools.py`, `harness/runner.py`, `api/engine.py`, `api/models.py`. Rien ici ne casse un contrat existant : on **ajoute** des types de décision et une couche de connecteurs.

## 1. Les briques, de bas en haut

| # | Brique | Module | Rôle | Contrat |
|---|---|---|---|---|
| 1 | **Données** | `hack.data` + ClickHouse | une base par magasin (`store_*`) + siège (`hq`) + vues nationales | tables §2 |
| 2 | **Chaîne de prévision** | `hack.pipeline` | SQL → Timestral (+ calendrier) → backtest → `signals` | `pipeline.run(run_id, as_of, states)` (port `forecast`) |
| 3 | **Outils** | `hack.harness.tools` (`@tool`) | seule porte des agents vers les données et les décisions | fonctions typées, schéma JSON auto |
| 4 | **Politique** | `hack.policy` (nouveau) | règles métier vérifiées **dans le code** avant toute proposition et avant toute exécution | `check(action) -> list[Violation]` |
| 5 | **Agents** | `hack.agents` + `harness.runner.run_agent` | superviseur, agents d'État, agents de rayon : raisonnent, appellent des outils, sortent du JSON validé | port `agents` |
| 6 | **Moteur** | `hack.api.engine` + `ports` | machine à états de l'exécution, arrêts humains, traces | `RealEngine` |
| 7 | **Exécuteurs** | `hack.connectors` (nouveau) | une décision approuvée → un connecteur, **bac à sable par défaut** | `Connector.execute(action, mode)` |
| 8 | **API + interface** | `hack.api.app`, `web/` | lecture, décisions humaines | `AGENTS.md` §5.4 + `docs/api-graphe.md` |
| — | **Traces** | `hack.tracing` / `Tracer` | Langfuse à chaque niveau | une trace par exécution |

Règle d'or : **une flèche ne saute pas de couche**. Un agent n'appelle jamais ClickHouse ni un connecteur : il appelle un outil ; l'outil passe par la politique ; seule une action approuvée par un humain atteint un exécuteur.

## 2. Les décisions : quatre types

| `kind` | Qui propose | `stage` (arrêt humain) | Payload (en plus de `qty_median`, `qty_q90`, `reason`, `forecast_id`, `reliability`, `proposed_by`) | Exécuteur |
|---|---|---|---|---|
| `transfer` | agent d'État (aidé des agents de rayon) | `state` | `item_id`, `from_store`, `to_store` | WMS : ordre de transfert |
| `order` (achat) | superviseur | `supervisor` | `item_id`, `store_id`, `supplier_id`, `expected_date` | ERP / EDI : bon de commande |
| `list_item` (nouveau produit) | agent de rayon → superviseur | `supervisor` | `item_id` candidat, `store_ids[]`, `dept_id`, `analog_item_ids[]` (produits proches pour prévoir sans historique), `initial_qty_*` | PIM / ERP : référencement + première commande |
| `delist_item` (retrait) | agent de rayon → superviseur | `supervisor` | `item_id`, `store_ids[]`, `reason_code` (ventes faibles, cannibalisation, marge), `clearance_plan` | PIM / ERP : déréférencement + écoulement du stock |

Modèle : `Action.kind: Literal["transfer", "order", "list_item", "delist_item"]` et un payload en **union discriminée** pydantic sur `kind` (une classe par type). Le front ajoute deux cartes ; le graphe montre `list_item` / `delist_item` comme des badges sur le nœud magasin (pas des flux).

### Règles métier (brique Politique, vérifiées deux fois : à la proposition et à l'exécution)
1. **Transfert dans un même État seulement**, jamais pour `FOODS` (chaîne du froid).
2. **Première nécessité jamais retirée** : `delist_item` refusé si `dept_id` est dans `hq.essential_depts` (par défaut tous les `FOODS_*` ; `HOUSEHOLD_1` à trancher, voir questions).
3. **Retrait seulement si la donnée le justifie** : ventes sur 13 semaines sous un seuil, ou prévision Timestral (q90) sous un seuil, et fiabilité `reliable` ou `watch`.
4. **Nouveau produit** : au plus N par rayon et par exécution ; quantité initiale bornée par la capacité de rayon (`catalog.shelf_capacity`) ; prévision à froid à partir des produits analogues, marquée `watch` au mieux.
5. **Chaque quantité cite un `forecast_id`** ; un agent ne calcule rien lui-même.
6. Une violation n'est pas une erreur muette : elle est renvoyée à l'agent comme observation d'outil (il peut corriger) et tracée dans Langfuse.

## 3. Les outils (brique 3), par rôle

| Outil | Agent de rayon | Agent d'État | Superviseur |
|---|---|---|---|
| `get_stock(store_id, item_id, as_of)` | ✓ | ✓ | ✓ (vue nationale) |
| `get_sales(series_id, days)` | ✓ | ✓ | ✓ |
| `get_signals(state, kind, dept_id?)` | ✓ | ✓ | ✓ |
| `forecast(series_id, horizon)` (Timestral + calendrier) | ✓ | ✓ | ✓ |
| `find_analogs(item_id or dept_id)` | ✓ | | ✓ |
| `simulate_transfer(item, from, to, qty)` | | ✓ | |
| `assortment_health(store_id, dept_id)` (rotation, ventes nulles, couverture) | ✓ | | ✓ |
| `propose_transfer(...)` | | ✓ | |
| `propose_order(...)` | | | ✓ |
| `propose_list_item(...)` / `propose_delist_item(...)` | ✓ (brouillon) | | ✓ (définitif) |
| `write_note` / `read_notes` | ✓ | ✓ | ✓ |

Chaque agent se connecte à ClickHouse avec **son rôle** (`role_rayon_agent`, `role_state_agent_<xx>`, `role_agent_writer`) : même si un outil est mal écrit, la base refuse ce qui sort du périmètre.

## 4. Les connecteurs (brique 7)

Interface unique :
```python
class Connector(Protocol):
    name: str                      # "erp_odoo", "wms", "slack", ...
    handles: set[str]              # kinds d'action qu'il exécute, ou {"read"} / {"notify"}
    def execute(self, action: Action, mode: Literal["sandbox", "live"] = "sandbox") -> Receipt: ...
```
- `mode="sandbox"` par défaut : le connecteur **écrit ce qu'il aurait envoyé** dans `hq.connector_log` (requête, cible, réponse simulée) et renvoie un `Receipt`. Règle 5 du hackathon respectée par construction.
- `live` exige : action `approved` + variable d'environnement explicite par connecteur + un span Langfuse. Désactivé pour le hackathon.
- Registre : `CONNECTORS = {kind: connector}`, choisi comme les ports (`real` si configuré, sinon sandbox), et listé dans `run.stages`.

| Famille | Connecteur | Sens | Sert à |
|---|---|---|---|
| **Sources** | Caisse / POS (bases `store_*`) | lecture | ventes |
| | WMS (stock, réceptions) | lecture | stock, commandes en cours |
| | ERP (SAP S/4, Odoo) : catalogue, fournisseurs, bons de commande | lecture | délais, fournisseurs, prix d'achat |
| | EDI fournisseurs (avis d'expédition ASN / DESADV) | lecture | retards de livraison (la grève TX !) |
| | Plan promo et prix | lecture | covariables futures connues |
| | Calendrier (SNAP, fériés, scolaire) | lecture | covariables (−5,7 % MASE validé) |
| | Météo (Open-Meteo) | lecture | horizon court seulement |
| | E-commerce (commandes en ligne, retrait magasin) | lecture | demande additionnelle |
| **Exécuteurs** | WMS : ordre de transfert | écriture (sandbox) | `transfer` |
| | ERP / EDI 850 (ORDERS) : bon de commande | écriture (sandbox) | `order` |
| | PIM / référentiel produit | écriture (sandbox) | `list_item`, `delist_item` |
| **Validation et alertes** | Slack / Teams (boutons Approuver / Refuser) | notification + décision | arrêts humains hors de l'interface |
| | E-mail | notification | récapitulatif d'exécution |
| | Jira / ServiceNow | ticket (sandbox) | rupture non couverte, litige fournisseur |
| **Observabilité** | Langfuse | écriture | traces, scores, coût, prompts versionnés |
| | ClickHouse | lecture / écriture | tout le reste |

Pour la démo : **POS, WMS, calendrier en lecture réelle (nos bases)** ; **WMS, ERP, PIM, Slack en sandbox** avec leur journal visible dans l'interface (« ce qui serait parti »).

## 5. Le câblage, en une exécution

```
POST /runs ─► Engine
  ├─ port forecast ─► pipeline.run ─► signals (hq)            [span Langfuse]
  ├─ port agents
  │    ├─ agents de rayon (rayons en alerte) ─ outils ─► notes, brouillons list/delist
  │    ├─ agents d'État ×3 ─ outils ─► policy.check ─► actions transfer (pending)
  │    │     └─ ARRÊT HUMAIN n°1 (interface ou Slack) ─► decide ─► connecteur WMS (sandbox)
  │    └─ superviseur ─ outils ─► policy.check ─► actions order / list_item / delist_item (pending)
  │          └─ ARRÊT HUMAIN n°2 ─► decide ─► connecteurs ERP / PIM (sandbox)
  └─ done : coût lu dans Langfuse, journal des connecteurs dans hq.connector_log
```

## 6. Qui fait quoi (proposition, à valider)
- **lot data (#2)** : bases `store_*` + `hq` + vues + rôles (prototype prêt : voir l'issue dédiée), `hq.essential_depts`.
- **lot forecast (#3)** : covariables calendrier ; prévision à froid par analogues pour `list_item`.
- **lot agents (#4)** : agents de rayon, nouveaux outils, sorties `list_item` / `delist_item`.
- **lot api (#5)** : `Action.kind` étendu + payload discriminé, `hack.policy`, `hack.connectors` + `connector_log`.
- **lot web (#6)** : cartes des 4 décisions, badges assortiment sur le graphe, journal « ce qui serait parti ».

## Questions ouvertes
1. Première nécessité : `FOODS_*` seulement, ou aussi `HOUSEHOLD_1` (entretien / hygiène) ?
2. `list_item` : candidats tirés d'où ? (produits vendus dans d'autres magasins du même État mais absents de celui-ci : le plus crédible avec M5).
3. Les arrêts humains passent-ils aussi par Slack pour la démo, ou seulement par l'interface ?
