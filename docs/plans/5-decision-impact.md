# Plan — Critère 5 : Décision et impact (15 pts)

*« Une action qu'un vrai opérateur prendrait, avec l'incertitude juste à côté. »*

Plan de solution, pas de code. Établi le 5 déc. sur `main` (6a2e520). Estimation actuelle 9–11/15 (`docs/ETAT-DES-LIEUX.md:13`). Cible : **13–14/15**. Le seul trou franc est l'impact chiffré (`docs/ETAT-DES-LIEUX.md:61`). L'action réaliste et l'incertitude sont acquises, mais elles restent minces : pas de fournisseur, pas de délai, pas de colis, pas de reçu de bac à sable, et pas de niveau de service.

Lots : `api` = `src/hack/api/`, `web` = `web/`, `forecast` = `src/hack/forecast/`, `data` = `src/hack/data/` + `scripts/stores/`. Personne n'est encore nommé dans `docs/LOTS.md:5-11`, donc les responsables sont désignés par lot.

---

## 0. Ce qui existe et ce qui manque (constat)

| Sujet | Existe | Manque (fichier:ligne) |
|---|---|---|
| Quantités | `qty_median` / `qty_q90` sur chaque action (`src/hack/api/models.py:62-64`), `QtyRange` partout | aucune valeur en $, aucune probabilité de rupture, aucun avant / après |
| Signaux | `signals` : `on_hand`, `demand_median`, `demand_q90`, `gap_*`, `days_to_stockout` (`src/hack/forecast/run.py:159-182`) | pas de prix ; `demand_q90` est la **somme des q90 quotidiens** (`run.py:161`), ce qui donne une borne prudente et non le q90 de la somme ; `on_order` ignoré (le stock lu vient de `hackathon.inventory`, `run.py:73-86`, et non de `store_*.inventory`) |
| Quantiles complets | `forecasts.quantile_levels` / `quantiles` (21 niveaux par pas, `sql/schema.sql:17-36`, écrits par `batch.py:113-114`) | jamais relus par l'API (`ports.py:220-228` ne lit que q10 / q50 / q90) |
| Prix | `hackathon.m5_prices.sell_price` (réel M5), `store_*.sales.unit_price` (`scripts/stores/build_store_dbs.py:389-393`) | jamais lu par l'API ni par la chaîne (`grep sell_price src/` ne renvoie rien) |
| Délais / fournisseurs | `store_*.catalog.lead_time_days`, `store_*.purchase_orders.supplier_id`, `hq.suppliers` (`build_store_dbs.py:95-104`, `scripts/stores/README.md`) | les commandes n'ont ni `supplier_id` ni `expected_date` (`ports.py:97-101`), alors que BRIQUES §2 les prévoit |
| Décision humaine | Approuver / Modifier / Refuser (`web/src/components/decisions/decision-panel.tsx:255-285`, `decision-inspector/human-decision.tsx:146-178`) | « Approuver » signe le **q90 en silence** (`src/hack/api/store.py:220`), ce qui n'apparaît que dans une infobulle (`human-decision.tsx:148-150`) |
| Bac à sable | statut `executed_sandbox` (`store.py:182-186`) | aucun reçu : `actions.execute_sandbox` fait un `print` (`src/hack/actions.py:55-59`) ; l'interface dit seulement « aucun stock réel n'a bougé » (`human-decision.tsx:96-98`) |
| Pilotage | `SteerBox` côté web (`web/src/components/steering/`) | aucune route `/actions/{id}/messages` dans `src/hack/api/app.py` : le front affiche « non disponible » (`web/src/lib/api.ts:268-272`) |
| KPI d'exécution | 4 cartes : ruptures, MASE, couverture, coût (`web/src/components/shared/run-kpi-cards.tsx:28-95`) | pas de carte impact |
| Types d'action | `transfer`, `order`, `briefing` (`models.py:53`) | pas de `delist_item` ni de commande urgente (BRIQUES §2) ; le front ne connaît que transfert / commande (`decisions/decision-utils.ts:6-9`) |
| Niveau de service | médiane = 50 %, q90 = 90 % (texte, `decision-panel.tsx:165-167`) | pas de cible par catégorie, pas de niveau atteint au backtest (#20) |

**Point bloquant transverse** : tant que les agents sont des stubs (`ports.py:59-107`), les actions portent sur des produits figés (`mock.py:40-60`) qui peuvent ne pas figurer dans les `signals` de l'exécution réelle. Le calcul d'impact doit donc 1) marquer « non chiffrable » une action dont la série n'est pas dans `signals`, sans jamais inventer de chiffre, et 2) donner un **impact potentiel calculé sur les seuls signaux** (ce que coûte l'inaction), qui tient même sans agents réels.

---

## 1. KPI d'impact par exécution

### Ce qui manque
- Aucun champ d'impact dans `Run` (`models.py:117-135`) ni dans `Action` (`models.py:48-73`).
- Aucun prix dans `SignalsKpis` (`src/hack/api/kpis.py:212-253`).
- Aucune carte dans `run-kpi-cards.tsx:28-95`.

### Définitions (le calcul exact)

Pour chaque série *i* (magasin *s*, produit *k*) de `signals` de l'exécution (horizon 28 j) :

| Symbole | Source |
|---|---|
| `S_i` | `signals.on_hand` (même stock que celui qu'a vu l'agent : cohérence obligatoire) |
| `D50_i`, `D90_i` | `signals.demand_median`, `signals.demand_q90` |
| `p_i` | `m5_prices.sell_price` du magasin et du produit pour la semaine `wm_yr_wk` de `as_of` (via `m5_calendar`) ; à défaut, dernier prix connu avant cette semaine (`argMax(sell_price, wm_yr_wk)`) |
| `c_i` | coût unitaire **supposé** = `p_i × (1 − marge_cat)`, avec FOODS 25 %, HOUSEHOLD 35 %, HOBBIES 40 % (**hypothèse**, affichée comme telle) |
| `Q_i(τ)` | courbe cumulée sur 28 j : pour chaque niveau τ des 21 quantiles, somme des quantiles quotidiens (`sumForEach(quantiles)` sur les 28 pas `live`) |

Une action *a* de quantité `q_a` : `q_a = qty_decided` si l'action est décidée, sinon `qty_q90` (c'est ce que signe « Approuver », `store.py:220`). Les actions `rejected` ou `superseded` comptent pour 0. La cible est `to_store` (transfert) ou `store_id` (commande). La source est `from_store` (transfert).

`S'_i = S_i + Σ q_a (cible = i) − Σ q_a (source = i)`

Trois scénarios, chacun calculé à la médiane **et** au q90 :
- **Ne rien faire** : `S'_i = S_i`.
- **Si vous signez tout** : toutes les actions non refusées, à `qty_q90`.
- **Signé** : seulement les actions `executed_sandbox` / `approved`, à `qty_decided`.

Indicateurs, pour X dans {D50, D90} :
- **Unités perdues** `L_i = max(0, X_i − S'_i)` ; **unités servies en plus** = `Σ_i (L_i^avant − L_i^après)`. La somme peut être négative sur un magasin source, et c'est voulu : un transfert qui crée une rupture à la source se voit.
- **Ruptures évitées** = `#{i : S_i < X_i et S'_i ≥ X_i}` ; **ruptures créées** = l'inverse (sources).
- **CA protégé** = `Σ_i p_i × (L_i^avant − L_i^après)`.
- **Stock immobilisé en fin d'horizon** (à la médiane) = `Σ_i c_i × max(0, S'_i − D50_i)`, donné avant / après avec la différence.
- **Coût d'exécution** (**hypothèses**) : transfert = 35 $ + 0,10 $/unité ; commande = 15 $ fixe + `c_i × q` d'achat ; commande urgente = achat × 1,20.
- **Probabilité de rupture** `P_i = 1 − interp(S'_i ; Q_i(τ) → τ)`, bornée à « > 1 − τ_min » et « < 1 − τ_max » hors de la grille ; elle est donnée avant / après (voir §3).

Exemple chiffré, qui sert de test unitaire (Given / When / Then) :
> Austin (TX_3), « Désodorisant » : S = 40, D50 = 120, D90 = 170, p = 4,97 $. Transfert de 130 u depuis Waco (TX_1 : S = 400, D50 = 150, D90 = 210).
> Après : S'(TX_3) = 170, donc L50 passe de 80 à 0 et L90 de 130 à 0. Unités servies en plus : **+80 (médiane) / +130 (q90)**. CA protégé : **397,60 $ / 646,10 $**. Rupture évitée aux deux niveaux. Source : S'(TX_1) = 270 ≥ 210, aucune rupture créée. Transport : 35 + 13 = **48 $**. Stock immobilisé TX_3 : (170 − 120) × 3,23 = 161,50 $.

### Où se fait chaque calcul
| Couche | Quoi | Fichier |
|---|---|---|
| **SQL** (ClickHouse) | une requête `IMPACT_BASE` par exécution : `signals` ⨝ prix (`m5_prices` ⨝ `m5_calendar` sur `wm_yr_wk`) ⨝ courbe cumulée (`SELECT series_id, any(quantile_levels), sumForEach(quantiles) FROM forecasts WHERE run_id = … AND purpose = 'live' GROUP BY forecast_id, series_id HAVING count() = 28`). Une ligne par série : `S, D50, D90, p, cat, days_to_stockout, levels[], cum_q[]` | nouveau `src/hack/api/impact.py` (la requête en chaîne, comme `kpis.py`) |
| **API** (Python pur) | `impact.compute(base_rows, actions) -> Impact` : agrégats des 3 scénarios, impact par action, phrase pour le jury. Fonction pure, testée sur `MemoryStore` avec l'exemple ci-dessus | `impact.py` ; appel dans `RealEngine._refresh` (`engine.py:248-259`) ; `base_rows` mis en cache par `run_id`, car ils ne changent plus après `forecasting` |
| **Modèle** | `Run.impact: Impact \| None` ; `Action.impact: ActionImpact \| None` (`units_served_median/q90`, `revenue_protected_median/q90`, `p_stockout_before/after`, `cost_usd`, `priced: bool`) ; `Impact.assumptions` (marges, coûts, origine du prix) | `models.py:48-73`, `:117-135` |
| **Mock** | même forme à partir des fixtures, `mock=True` | `src/hack/api/mock.py`, `web/src/lib/mock.ts` |
| **UI** | 5ᵉ carte « Impact » : avant décision, « Si vous signez tout : 17 ruptures évitées sur 23 · 9,8 k$ protégés (7,1–12,4 k$) » ; après décision, « Signé ». Ligne d'impact dans chaque décision (§4) | `run-kpi-cards.tsx:28-95`, `decision-panel.tsx:154-168` |

### Version 20 minutes
API : la requête SQL **sans** la courbe cumulée (prix + `signals` seulement), puis le calcul déterministe à la médiane et au q90 pour les scénarios « ne rien faire » et « signé ». Aucun coût, aucune probabilité. Web : une carte avec 3 chiffres (ruptures évitées, unités servies, CA protégé, chacun « médiane – q90 ») et la mention « prix M5 réels, stock simulé ». Environ 35 min API + 15 min web, à ramener à 20 min si l'on saute les tests au-delà du cas chiffré.

### Version complète
Les trois scénarios ; la courbe cumulée, qui permet l'**espérance** des ventes perdues `E[(D − x)+] ≈ Σ_j w_j · max(0, Q(τ_j) − x)` (intégration trapézoïdale sur la grille des τ) au lieu des deux points médiane / q90 ; le stock immobilisé ; les coûts logistiques ; les ruptures créées aux sources ; le délai d'arrivée (les unités demandées avant l'arrivée de la commande restent perdues : `L = demande médiane entre days_to_stockout et lead_time`). Environ 90 min API + 40 min web.

- **Responsable** : lot `api` (calcul) + lot `web` (carte).
- **Impact jury** : très fort. C'est le seul ❌ du critère, et cela donne la phrase de fin de démo.
- **Risques** : (1) les séries des actions stub absentes de `signals` donnent un impact vide, d'où `priced=false` et le compte « N actions non chiffrées » à afficher ; (2) les prix manquent pour certaines semaines (produit pas encore référencé), d'où le repli `argMax` et sinon l'exclusion ; (3) `demand_q90` surestime (somme de q90), d'où l'étiquette « q90 cumulé (prudent) » ; (4) le stock simulé, à dire (déjà dans `Run.stock_source`).

---

## 2. Réalisme des actions

### Ce qui manque
- Commandes sans fournisseur, délai, date ni colis (`ports.py:97-101`, `models.py:59-61`).
- Pas de commande urgente, pas de déréférencement (`models.py:53`).
- Pas de comparaison de coût transfert / commande dans les options écartées (`web/src/components/decision-inspector/story.ts:562-600`, qui ne compare que les excédents).
- Le délai simulé existe pourtant : FOODS 2–3 j, HOBBIES 4–6 j, HOUSEHOLD 5–7 j (`build_store_dbs.py:26`), avec les fournisseurs fictifs (`:95-104`) et la **grève TX HOUSEHOLD** au 2016-04-24, qui est notre `DEFAULT_AS_OF` (`mock.py:32`, `scripts/stores/README.md`).

### Solution : enrichir dans l'API (`impact.py` ou `enrich.py`), pas dans les agents
Les agents sont des stubs. L'enrichissement côté API marche avec les deux ports, et les agents réels n'auront qu'à remplir les mêmes champs.

| Champ (ajouté au `payload`, sans migration) | Source | Repli si `hq` absent |
|---|---|---|
| `supplier_id`, `supplier_name` | `argMax(supplier_id, order_date) FROM hq.v_purchase_orders WHERE store_id, item_id` ; nom dans `hq.suppliers` | premier fournisseur de la catégorie (`SUPPLIERS`) |
| `lead_time_days` | `hq.v_catalog.lead_time_days` | milieu de `LEAD_TIME[cat]` |
| `expected_date` | `as_of + lead_time_days` | idem |
| `arrives_before_stockout` | `lead_time_days ≤ days_to_stockout` | — |
| `overdue_pos` | `count() FROM hq.v_purchase_orders WHERE expected_date < as_of AND (received_date IS NULL OR received_date > as_of)` | 0 |
| `pack_size`, `qty_cases` | **hypothèse** FOODS 12, HOUSEHOLD 6, HOBBIES 4 ; `qty_rounded = ceil(q / pack) × pack`, MOQ = 1 colis | — |
| `urgent`, `surcharge_pct` | si `arrives_before_stockout = false` : option « commande urgente J+1, +20 % » | — |
| `cost_usd` | formules du §1 | — |

UI :
- Dans `DecisionPanel` et l'inspecteur, une ligne « Fournisseur · J+6 (arrivée le 30/04) · 35 colis de 12 ».
- Un badge rouge « arrive après la rupture (J+4) » quand la commande normale est trop lente, avec le bouton/option « commande urgente ».
- Une alerte « 3 commandes en retard chez Brightline Home Goods (grève) » sur les actions TX HOUSEHOLD.
- Dans les options écartées (`story.ts:562`), le coût comparé : « Transfert depuis Waco : 48 $, J+1 · Commande : 412 $ d'achat, J+6 ».
- `Modifier` avertit si la quantité n'est pas un multiple du colis (`decision-panel.tsx:217-253`), sans bloquer.

**Commande urgente** : pas de nouveau `kind`. On garde `kind="order"` avec `payload.urgent=true` ; le stub superviseur (`ports.py:83-107`) la propose quand `lead_time > days_to_stockout`.

**Déréférencement (`delist_item`)** : nouveau `kind` dans `models.py:53`, `store.py:32` (étape `supervisor`), `decision-utils.ts:6-9` et `:38-41`, plus le type front. Candidat tiré en SQL : rayon non essentiel (hors `FOODS_*`, la règle front `FIRST_NECESSITY_CATS` est déjà à `story.ts:443`), ventes 13 semaines sous un seuil, couverture > 56 j, fiabilité ≠ `unreliable`. Exécuteur : reçu PIM en bac à sable.

### Version 20 minutes
Fournisseur, délai, `expected_date`, `arrives_before_stockout`, arrondi au colis, en repli constant (sans lire `hq`). Affichage d'une ligne et d'un badge « arrive après la rupture ». Environ 15 min API + 10 min web.

### Version complète
Lecture `hq` (vrais délais par produit, retards de la grève), commande urgente proposée par le stub superviseur, coût comparé dans les options écartées, `delist_item` de bout en bout (SQL du candidat, politique, carte, reçu PIM). Environ 60 min API + 45 min web, dont `delist_item` à lui seul 50 min au total.

- **Responsable** : lot `api` (enrichissement, stub superviseur) + lot `web` (affichage) ; lot `data` pour confirmer que `hq` est sur le service Cloud.
- **Impact jury** : fort. « J+6 alors que la rupture est à J+4, donc commande urgente » est exactement ce que fait un opérateur ; la grève TX rend la démo crédible.
- **Risques** : (1) `hq` n'est peut-être pas sur le Cloud (le README parle de Docker local, alors que l'état des lieux dit « lu par l'API depuis #22 »), à vérifier par `HqKpis.available()` ; d'où le repli constant ; (2) les colis et les coûts sont inventés et doivent porter l'étiquette « hypothèse » ; (3) `delist_item` touche le contrat de 3 lots, à ne lancer que s'il reste plus de 45 min.

---

## 3. L'incertitude à côté de chaque chiffre

### Ce qui manque
- Médiane + q90 partout : acquis.
- Pas de niveau de service cible / atteint (#20).
- Pas de probabilité de rupture.
- Pas de contrefactuel « si on ne fait rien ». Les données sont dans `signals`, mais rien ne les affiche par action, et `buildKeyFacts` (`story.ts:126-158`) ne montre que stock / besoin / excédent.

### 3a. Probabilité de rupture à partir des quantiles
`P(rupture sur 28 j) = P(D > S')`. On lit `τ* = interp(S', Q(τ))` sur la courbe cumulée du §1, puis `P = 1 − τ*`.
- **Hypothèse dite au jury** : sommer les quantiles pas à pas suppose les jours parfaitement corrélés. La courbe est donc plus large que la vraie, ce qui rend la probabilité prudente (elle surestime la rupture quand le stock est haut). C'est écrit en infobulle.
- **Où** : SQL pour `cum_q` (`sumForEach`), Python pour l'interpolation (`numpy.interp`), UI pour l'affichage « Risque de rupture : 87 % → 6 % si vous signez ».
- **Version 20 minutes** : seulement « avant / après » sur l'action ouverte, aucun agrégat. Version complète : nombre de ruptures **attendues** de l'exécution = `Σ P_i`, avant / après, dans la carte impact.

### 3b. Niveau de service : cible et atteint
- **Cible** par catégorie, constante dans `impact.py` (`SERVICE_LEVELS = {FOODS: 0.95, HOUSEHOLD: 0.95, HOBBIES: 0.90}`), sans table `hq.service_levels` pour l'instant. La quantité au niveau de service est `max(0, Q_i(SL) − S_i)`, arrondie au colis. Elle est affichée à côté de la médiane et du q90 : « cible 95 % : 372 u ».
- **Atteint au backtest** : part des jours où la vente réelle est ≤ au quantile SL prévu (interpolé par jour), sur les 28 jours cachés. Requête SQL : `forecasts` (`purpose='backtest'`, 28 pas) ⨝ `raw_series` sur `(series_id, ts)`, puis `avg(actual <= q_SL)` groupé par catégorie. Servi dans `Run.service_level: [{cat, target, achieved, n_series}]`. UI : dans la carte backtest / couverture, « FOODS : cible 95 % · tenu 93 % ».
- **Avant de coder** : une requête pour lire `quantile_levels`. Si le plus haut niveau est 0,90 ou 0,95, une cible de 98 % est illisible : on plafonne et on l'écrit.
- **Version 20 minutes** : « niveau de service atteint » seulement pour le q90 (part des jours ≤ q90, 1 requête SQL), affiché « q90 tenu X % des jours (nominal 90 %) ». Environ 15 min API + 5 min web. Version complète : cibles par catégorie, quantité au niveau de service, curseur de niveau de service dans l'inspecteur qui recalcule quantité, probabilité et CA côté client à partir de `cum_q` (servi par action). Environ 45 min API + 40 min web.
- **Recouvrement avec le critère 1** : #20 sert aussi la prescription. Le faire une fois, côté `api`, et le citer dans les deux critères.

### 3c. Contrefactuel « si on ne fait rien »
C'est le scénario « ne rien faire » du §1, affiché :
- dans la carte impact : « Sans rien faire : 23 ruptures, 3 400 u perdues (2 600–4 900), 14,2 k$ de CA » ;
- dans chaque décision : « Sans cette action : rupture à Austin dans 4 j, 80–130 u perdues, 398–646 $ ».

Il ne demande pas d'agents réels, puisqu'il se calcule sur `signals` seul. **C'est le chiffre à montrer même si l'étage agents reste en stub.**

- **Responsable** : lot `api` (SQL + calcul) ; lot `web` (affichage) ; lot `forecast` consulté pour les niveaux de quantiles.
- **Impact jury** : fort. « L'incertitude juste à côté » passe de « deux nombres » à « une probabilité et un niveau de service mesuré ».
- **Risques** : l'hypothèse de comonotonie (à dire) ; le décalage entre `demand_q90` (somme des q90) et `Q(0.9)` (identique par construction, donc cohérent) ; le niveau atteint mesuré sur `top_n` séries seulement (à préciser : « sur N séries »).

---

## 4. Le parcours de l'opérateur dans l'interface

### Ce qui manque
1. « Approuver » signe le q90 sans le dire (`store.py:220`, visible seulement dans l'infobulle `human-decision.tsx:148-150`), alors que le script de démo dit « 310 à la médiane, 420 au q90 » (`demo/SCRIPT.md`, étape 4).
2. Aucun retour chiffré quand on modifie la quantité (`decision-panel.tsx:217-253`).
3. Aucun reçu de bac à sable (`human-decision.tsx:96-98`, `decision-panel.tsx:287-289`, `actions.py:55-59`).
4. Pilotage : l'interface est prête, la route API absente (`app.py`, aucune route `/actions/{id}/messages`).
5. Pas de vue « ce qui serait parti » pour l'exécution entière (BRIQUES §4-5 : `hq.connector_log`).

### Solution
- **Bouton explicite** : « Approuver 420 u (q90) ». Avec le niveau de service (§3b) : « Approuver 372 u (cible 95 %) ». Front seul : `human-decision.tsx:152-158`, `decision-panel.tsx:256-264`, `decision-card.tsx:180-188`.
- **Ligne d'impact sous la quantité** (`decision-panel.tsx:154-168`, `story.ts:126-158` pour l'inspecteur) : « Risque de rupture 87 % → 6 % · +80 à +130 u servies · 398–646 $ protégés · transport 48 $ ». En mode `Modifier`, recalcul en direct côté client à partir de `action.impact.cum_q`, `S`, `D50`, `D90`, `p` servis par l'API. Exemple : « à 350 u : risque 11 % ».
- **Reçu de bac à sable** : dans `_apply_decision` (`store.py:207-221`), quand l'action passe à `executed_sandbox`, écrire `payload["receipt"]`. Il ne faut aucune migration : le payload JSON est déjà réécrit par `ClickHouseStore.decide` (`store.py:180`). Contenu :
  - transfert (connecteur `wms_sandbox`) : `{document: "TRANSFER_ORDER", number: "TO-TX-20160424-0007", from, to, item, qty, cases, pickup: as_of+1, eta: as_of+2, cost_usd, mode: "sandbox", sent: false}` ;
  - commande (connecteur `erp_edi850_sandbox`) : `{document: "ORDERS (EDI 850)", po_number, supplier, ship_to, lines: [{item, qty, pack, unit_cost}], requested_delivery, urgent, total_usd, mode: "sandbox", sent: false}`.

  UI : bloc repliable « Ce qui serait parti » dans `human-decision.tsx` (à la place du texte des lignes 96-98) et dans `DecisionPanel`, en tableau lisible avec un lien « JSON ». Le badge « Bac à sable : rien n'a été envoyé » reste.
- **Journal de l'exécution** (version complète) : `hack/connectors/` + table `hq.connector_log` (BRIQUES §4), et une liste « Journal du bac à sable » sur la page logistique une fois l'exécution `done`. Le span Langfuse `connector.execute` sert le critère 3.
- **Pilotage** : hors du périmètre direct de ce critère. Laisser la boîte se désactiver d'elle-même (c'est déjà le cas) et ne pas la montrer en démo tant que la route n'existe pas. Version complète : la route côté lot `agents` / `api` (`POST /actions/{id}/messages` → révision `superseded`).
- **Optionnel** : « Approuver toutes les actions fiables » (un bouton par étape). C'est un geste d'opérateur réel, à faire en 10 min front si le temps reste.

### Version 20 minutes
Bouton explicite (5 min), reçu dans le payload avec un affichage brut repliable (10 min API + 10 min web), ligne d'impact statique sans recalcul (repose sur le §1).

### Version complète
Recalcul en direct en mode Modifier, reçus en tableau, `hack.connectors` + `hq.connector_log` + journal de l'exécution + span Langfuse, approbation groupée, pilotage branché. Environ 50 min API + 60 min web.

- **Responsable** : lot `web` (bouton, affichage, recalcul) ; lot `api` (reçu, connecteurs).
- **Impact jury** : fort. La règle 5 (« rien ne touche le monde réel ») devient **visible** : le jury voit le bon de commande qui *aurait* été envoyé.
- **Risques** : le reçu doit reprendre exactement la quantité signée (`qty_decided`) ; les noms fournisseurs portent « (fictitious) » dans les données (`build_store_dbs.py:96-103`), à garder ; pas de faux numéro EDI qui ressemble à un vrai partenaire.

---

## 5. La phrase d'impact pour le jury

Générée par l'API (`Impact.headline`) à partir des vrais chiffres de l'exécution, pour que l'interface, la vidéo et l'oral disent la même chose :

> « Le 24 avril 2016, sans qu'on lui pose de question, Amnesia a vu venir **[23] ruptures** ; en signant **[9] actions** en deux minutes, le responsable en évite **[17]**, sert **[1 760 à 2 610] unités** de plus et protège **[7,1 à 12,4] k$** de chiffre d'affaires pour **[410] $** de transport, et rien n'est parti : chaque bon de commande est dans le bac à sable. »

Les crochets sont remplis par l'API. **Ne rien citer qui ne sorte pas de l'exécution montrée.** À ajouter à `demo/SCRIPT.md` étape 5 (fin) et au README, avec la mention « prix M5 réels, stock simulé, coûts logistiques supposés ».

- **Version 20 minutes** : lire les chiffres de la carte impact après l'exécution de démo et coller la phrase à la main dans le script (5 min). Version complète : `Impact.headline` servi et affiché en tête de la vue d'ensemble une fois l'exécution `done`.

---

## 6. Tableau priorisé (environ 2 h, deux personnes en parallèle : `api` et `web`)

| # | Action | Lot | Effort | Gain jury | Dépend de | Version |
|---|---|---|---|---|---|---|
| 1 | **KPI d'impact** : SQL `signals` ⨝ `m5_prices`, calcul « ne rien faire » / « signé » à la médiane et au q90, `Run.impact`, test unitaire chiffré (§1) | api | 35 min | ★★★ seul ❌ du critère | — | 20 min+ |
| 2 | **Carte « Impact »** dans `RunKpiCards` + contrefactuel « sans rien faire » (§1, §3c) | web | 20 min | ★★★ | 1 (mock d'abord) | 20 min |
| 3 | **Bouton explicite** « Approuver 420 u (q90) » partout (§4) | web | 5 min | ★★ lève une ambiguïté visible en démo | — | complète |
| 4 | **Reçu de bac à sable** dans `payload.receipt` + bloc « Ce qui serait parti » (§4) | api 15 + web 15 | 30 min | ★★★ règle 5 rendue visible | — | 20 min |
| 5 | **Réalisme commande** : fournisseur, délai, `expected_date`, colis, badge « arrive après la rupture » (repli constant) (§2) | api 15 + web 10 | 25 min | ★★ | — | 20 min |
| 6 | **Ligne d'impact par action** + probabilité de rupture avant / après (courbe `sumForEach`) (§3a, §4) | api 20 + web 15 | 35 min | ★★★ « incertitude juste à côté » | 1 | 20 min |
| 7 | **Niveau de service atteint** au backtest pour le q90 (« tenu X % des jours ») (§3b) | api 15 + web 5 | 20 min | ★★ (sert aussi le critère 1, #20) | — | 20 min |
| 8 | Phrase d'impact dans `demo/SCRIPT.md` et le README (§5) | api (rendu) | 5 min | ★★ | 1 | 20 min |
| 9 | Commande urgente proposée par le stub superviseur + coût transfert / commande dans les options écartées (§2) | api 15 + web 20 | 35 min | ★★ | 5 | complète |
| 10 | Lecture `hq` (vrais délais, retards de la grève TX) (§2) | api | 25 min | ★★ | confirmation lot data | complète |
| — | *Couper si le temps manque* : `delist_item`, curseur de niveau de service, `hq.connector_log`, pilotage, espérance trapézoïdale | | | | | |

**Ordre conseillé** : `api` fait 1 → 4 (côté API) → 5 → 6 → 7 → 8 (environ 110 min). `web` fait 3 → 2 (contre le mock) → 4 (côté web) → 5 → 6 → 7 (environ 70 min), puis 9 si le temps reste. Point de synchro à +40 min : brancher la carte sur l'API réelle.

**Garde-fous** :
- Toute valeur inventée (marge, coût logistique, colis) porte l'étiquette « hypothèse » dans l'interface, et l'API l'expose dans `Impact.assumptions`.
- Une action non chiffrable s'affiche « non chiffrée », jamais 0 $.
- Le test unitaire de `impact.compute` (exemple chiffré du §1) passe avant la fusion.
- `make lint` et `make smoke` doivent être verts.
