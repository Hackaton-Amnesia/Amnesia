# Plan — Critère 3 : Observabilité et évaluation (20 pts)

> *« Chaque exécution tracée, au moins une évaluation notée, et le coût par exécution. »*

Rédigé le 5 déc. à partir de `main` (6a2e520). Ce document est un plan : il ne contient aucun code fusionné. Les numéros de ligne renvoient à `main`.

**Estimation actuelle : 10–13 / 20** (`docs/ETAT-DES-LIEUX.md` §3). **Cible après ce plan : 17–19 / 20.**

---

## 0. Ce qui est déjà là (à ne pas refaire)

| Acquis | Où | Remarque |
|---|---|---|
| Une trace par exécution, déterministe | `src/hack/api/engine.py:41-43` (`create_trace_id(seed=run_id)`) | `session_id = run_id`, `trace_name = run:<id>`, tag `amnesia` (`engine.py:51`). |
| Un span par étape | `engine.py:174` (forecast), `:190` (state_<X>, `as_type="agent"`), `:217` (supervisor) | Les étapes humaines (`state_approval`, `supervisor_approval`) n'ont **pas** de span, seulement un score. |
| Une génération par appel Mistral, avec tokens | `src/hack/llm.py:20` (`@observe(as_type="generation")`), `:48-55` (`usage_details`) | **Pas de `cost_details`** → 0 $ dans Langfuse. |
| Un span par appel d'outil, un span agent par boucle | `src/hack/harness/runner.py:163` (agent), `:254` (`tool.<nom>`, `as_type="tool"`) | Le coût estimé est rangé en `metadata.cost_usd` (`runner.py:231-238`), Langfuse ne l'additionne pas. |
| Spans Timestral et SQL | `forecast/model.py:30`, `forecast/batch.py:51`, `forecast/run.py:197`, `data/series.py:14`, `data/inventory.py:74` | OK. |
| Score `hil_decision` (catégoriel) à chaque décision | `engine.py:152-154` | ×7 dans Langfuse. |
| Scores `mase`, `coverage_80` **codés** | `engine.py:180-182` **et** `forecast/run.py:143-145` | Codés deux fois (doublon, voir §1). Absents de Langfuse : aucune exécution réelle n'est allée au bout depuis la fusion de #36, ou `read_backtest` a rendu `None`. |
| Coût par exécution côté API | `engine.py:248-259` (`_refresh` → `run.cost_usd` à partir de `agent_outputs` × `harness/pricing.py`) | Vaut 0 tant que les agents sont des stubs : aucun appel Mistral, donc aucun token. |
| Lecture côté interface | `web/src/lib/langfuse-server.ts:446-475` (scores v3), `:513-536` (metrics v2 `totalCost`), `web/src/components/langfuse/langfuse-scores.tsx` | Les scores **numériques** s'affichent déjà en moyenne / min / max : tout nouveau score numérique apparaît sans toucher au web. |

**Conséquence clé** : le coût et les évaluations de décisions dépendent du critère 2 (agents réels). Tant que `run.stages.agents == "stub"`, il n'y a ni génération Mistral, ni coût. Ce plan rend chaque brique prête et honnête dans les deux modes. La démo doit montrer une exécution `agents: real`.

---

## 1. Scores chiffrés par exécution sur la trace du run

### Ce qui manque
- **Doublon** : `mase` et `coverage_80` sont postés par `forecast/run.py:143-145` (`score_current_trace`, valeur brute) puis par `engine.py:181-182` (`create_score`, valeur arrondie). `real_forecast` est appelé dans le span `forecast` du run (`engine.py:174-177`), donc la « trace courante » de `run.py` est bien celle du run : on obtient deux scores par nom.
- **`wql`, `naive_mase`, `n_series`** sont calculés (`forecast/run.py:136-142`, `api/ports.py:157-160`) mais jamais postés.
- **Niveau de service** : rien. Aucun champ `service_level` sur `Action` (`api/models.py:48-73`). AGENTS.md:178 le propose seulement.
- **Taux d'approbation humain** : seules les décisions unitaires sont postées (`engine.py:152`). Aucun agrégat quand l'exécution se termine. Les deux passages à `done` sont `engine.py:164-165` (après la dernière décision du superviseur) et `engine.py:225-226` (rien à approuver).
- Les lignes de `backtests` écrites par la chaîne ont `"trace_id": ""` (`forecast/run.py:122`) : le lien entre ClickHouse et la trace est perdu.

### Solution concrète
1. **Un seul endroit qui poste les scores de prévision : le moteur.** Supprimer `forecast/run.py:143-145` (lot forecast) *ou* le garder et supprimer `engine.py:180-182`. On garde le moteur parce que c'est lui qui connaît `run.trace_id` et qu'il marche aussi pour un backtest relu depuis ClickHouse. Rendre `Tracer.score` idempotent en passant `score_id=f"{run.run_id}-{name}"` à `create_score` (`engine.py:57`), pour les scores d'exécution uniquement, pas pour `hil_decision`. Une relance écrase au lieu de dupliquer.
2. **Compléter les scores de prévision** à `engine.py:180-182` :
   - `mase`, `wql`, `coverage_80` (déjà là), `naive_mase`, `mase_vs_naive = mase / naive_mase` (moins de 1 = Timestral bat le naïf : c'est **le** chiffre à montrer), `n_series_backtest`.
   - Commentaire du score : `f"{n_series} séries, horizon {horizon_days} j, fenêtre jamais vue"`.
3. **Niveau de service (prévision)** : dans `forecast/run.py:_score_backtests` (`:103-129`), calculer pour chaque série `sl_q90 = mean(actual <= q[:, levels.index(0.9)])` et `sl_median = mean(actual <= median)`. On obtient le **taux de service réellement atteint sur la fenêtre cachée si on stocke à q90** (nominal 0,90) ou à la médiane (nominal 0,50). Les ajouter au `summary` (`:136-142`), **pas** au dict de `metrics()`. `db.insert_rows` (`db.py:66-70`) insère toutes les clés du dict comme colonnes, et `backtests` n'a pas ces colonnes (`sql/schema.sql:56-74`) : une clé en plus casse l'insertion. Les remonter à l'API : `BacktestSummary` (`api/models.py:108-114`) prend `service_level_q90: float | None = None`, `read_backtest` (`ports.py:139-160`) ne peut pas le relire depuis la table, donc le passer par `ForecastOutcome` depuis le `dict` rendu par `forecast.run` (`out["backtest"]`). Score : `service_level_q90`.
4. **Fin d'exécution : `_finish(run)`** (nouveau helper dans `engine.py`, appelé aux deux endroits où `run.status = "done"`, `:164` et `:226`). Il poste :
   - `hil_approval_rate` = approuvées / décidées, `hil_edit_rate`, `hil_reject_rate`, sans les `briefing`. Commentaire : `"7 décisions : 5 approuvées, 1 modifiée, 1 refusée"`.
   - `cost_usd` (= `run.cost_usd` après `_refresh`), `tokens_total`, `duration_s` (`updated_at - created_at`, pauses humaines comprises, le dire dans le commentaire), `n_actions`.
   - Le résumé de la trace : un dernier span `run.summary` avec `span.update_trace(output={...scores, stages, cost_usd}, metadata={"stages": run.stages})`. La trace a alors une sortie lisible en haut de page dans Langfuse.
   - Tout passe par `self.tracer.score` et `self.tracer.span` : le `NullTracer` des tests (`tests/test_engine.py:14-30`) n'a pas besoin de changer, et `tracer.scores` permet d'écrire le test d'abord.
5. **Marquer réel ou stub dans la trace** : `engine.py:51`, ajouter `tags=["amnesia", f"forecast:{run.stages['forecast']}", f"agents:{run.stages['agents']}"]`. Le jury filtre les exécutions réelles en un clic, et aucune trace stub ne passe pour réelle.
6. **Petit correctif de lien** : `forecast/run.py:122` → `"trace_id": trace_id()` (importer depuis `hack.tracing`).

### Qui · effort · impact
| | |
|---|---|
| Qui | lot **api** (`engine.py`, `models.py`, `ports.py`) ; lot **forecast** (`run.py` : doublon, `service_level_q90`, `trace_id`) |
| Effort | 20 min (version 20 min) · 45 min (complète, avec tests) |
| Impact jury | **Fort.** C'est « au moins une évaluation notée » au sens strict : des chiffres sur chaque trace, comparés à une référence. `mase_vs_naive` et `service_level_q90` parlent au jury métier. |
| Risques | Une exécution réelle doit aller au bout pour que les scores existent : prévoir `HACK_TOP_N=10` pour un essai rapide. `read_backtest` filtre `isFinite(mase)` (`ports.py:150`) : séries trop courtes → `None` → aucun score, ce qui est honnête mais doit se voir (écrire « backtest indisponible » dans le résumé). Changer `BacktestSummary` = contrat avec le web : champ optionnel seulement. |

**Version 20 minutes** : supprimer le doublon `run.py:143-145`, ajouter `wql`, `naive_mase`, `mase_vs_naive` à `engine.py:180-182`, `_finish` avec `hil_approval_rate` + `cost_usd`, tags réel/stub.
**Version complète** : en plus `score_id` idempotent, `service_level_q90/median` de bout en bout, `update_trace` avec la sortie de l'exécution, `trace_id` dans `backtests`, tests dans `tests/test_engine.py` (noms des scores postés en mode stub et en mode backtest factice).

---

## 2. Évaluation des décisions des agents (règles, puis juge LLM en option)

### Ce qui manque
Aucune évaluation des **actions proposées**. Les règles métier existent sur papier (`docs/BRIQUES.md` §2 « Règles métier » : 1 transfert dans un même État, jamais `FOODS` ; 5 chaque quantité cite un `forecast_id` ; 6 une violation est tracée dans Langfuse), mais rien ne les vérifie ni ne les note. Les stubs écrivent `forecast_id: "stub"` (`ports.py:65`, `:100`).

### Solution concrète A — évaluateur à règles (prioritaire, déterministe, 0 $)
- Nouveau module `src/hack/api/evals.py` (dossier du lot api), fonction pure `check_action(action: Action, known_forecast_ids: set[str] | None) -> list[str]` qui rend les codes de violation :
  - `R1_cross_state` : `kind == "transfer"` et `from_store.split("_")[0] != to_store.split("_")[0]` (ou `!= state_id`).
  - `R1_food_transfer` : `kind == "transfer"` et `cat_id == "FOODS"`.
  - `R5_no_forecast_id` : `forecast_id` vide ou `"stub"` ; en version complète, absent de `known_forecast_ids` (requête `SELECT DISTINCT toString(forecast_id) FROM forecasts WHERE run_id = …`, une méthode de plus sur `ClickHouseStore`, qui rend `None` en `MemoryStore`).
  - `Q_bounds` : `qty_median <= 0` ou `qty_median > qty_q90`.
  - `Q_edit_drift` (informatif) : décision `edit` avec `|qty_decided - qty_median| / qty_median > 50 %`.
  - `SL_missing` (souple) : `payload.get("service_level") not in {"median", "q90"}`. Ce sera la mesure de la règle « niveau de service » d'AGENTS.md:39 dès que le lot agents l'écrit.
  - `REASON_empty` : `len(reason) < 20`.
- Appel dans le moteur juste après les propositions, **avant** l'arrêt humain : `engine.py:200` (après `_refresh`, étape state) et `engine.py:224` (après `_refresh`, superviseur). Helper `_evaluate(run, stage)` qui poste :
  - `policy_compliance` (NUMERIC, part d'actions sans violation dure, `SL_missing` exclu) — score d'exécution, `score_id` par étape (`{run_id}-policy-{stage}`) ;
  - `policy_violation` (CATEGORICAL, valeur = code) **une fois par action fautive**, commentaire `"{action_id} {kind} {item_id} : {détail}"`.
- En mode stub, `R5` échoue sur toutes les actions, donc `policy_compliance = 0`. **C'est voulu** : c'est exact, et le tag `agents:stub` l'explique. Ne pas maquiller.
- Option interface (lot web, 15 min) : afficher la violation sur la carte d'action. Les données sont déjà lues par `langfuse-scores.tsx`.

### Solution concrète B — juge LLM (option, si les agents réels tournent)
- **B1, sans code (à tester 10 min)** : Langfuse → *Evaluators* → *LLM-as-a-Judge*, connexion LLM « OpenAI-compatible » sur `https://api.mistral.ai/v1` avec `mistral-small-latest`, évaluateur sur les observations `as_type=agent` dont le nom commence par `state_` ou `supervisor`, critère : « la raison s'appuie-t-elle sur la prévision (médiane, q90, fiabilité) et la quantité est-elle cohérente ? » → score `judge_rationale` 0–1. Risques : Langfuse demande un modèle qui gère la sortie structurée ou les appels d'outil, la compatibilité Mistral n'est pas garantie, et la clé Mistral serait stockée dans Langfuse (demander l'accord de l'équipe).
- **B2, en code (40 min)** : `src/hack/api/judge.py`. Un appel `hack.llm.chat(json_mode=True, agent="judge", run_id=…)` par lot d'actions, avec en entrée `{kind, item_id, qty_median, qty_q90, reliability, reason}` + le signal ClickHouse correspondant (`demand_median`, `on_hand`, `days_to_stockout`), et en sortie `{"grounded":0|1, "cites_uncertainty":0|1, "qty_coherent":0|1, "comment":…}` par action. Score `judge_rationale` (moyenne) + commentaire. Lancé en arrière-plan (`self._pool.submit`) pour ne pas retarder l'arrêt humain. **Seulement si `run.stages["agents"] == "real"`** : juger un texte de démonstration n'a pas de sens. Prérequis : `llm.chat` n'accepte pas de modèle (`llm.py:32` impose `settings.mistral_model`), ajouter `model: str | None = None`. Le coût du juge part dans `agent_outputs` (agent `judge`) mais n'est pas compté dans `run.cost_usd`, car `_refresh` ne somme que les agents présents dans la frise (`engine.py:252-258`) : ouvrir une étape `judge` dans la frise, ou l'additionner à part.

### Qui · effort · impact
| | |
|---|---|
| Qui | lot **api** (A, B2) ; n'importe qui avec l'accès Langfuse (B1) ; lot **agents** pour écrire `service_level` et de vrais `forecast_id` |
| Effort | A : 25 min (20 min) · 40 min (complète, avec contrôle des `forecast_id` en base + tests). B1 : 10–20 min. B2 : 40 min. |
| Impact jury | **Fort pour A.** Il montre que la politique est *vérifiée* et *notée*, ce qui sert aussi le critère 2 (« agents qui s'arrêtent avant tout risque »). B ajoute l'effet « LLM-as-judge » attendu par un jury IA, mais seulement si les agents sont réels. |
| Risques | Les identifiants de magasin doivent suivre `TX_1` (M5) : vérifier sur `STORES` (`api/mock.py`). Le juge LLM coûte et peut se tromper : le présenter comme un second avis, pas comme une vérité. |

**Version 20 minutes** : `evals.py` avec R1 (×2), R5 (vide ou `"stub"`), `Q_bounds` ; `policy_compliance` + `policy_violation` postés à `engine.py:200` et `:224`.
**Version complète** : en plus le contrôle d'existence des `forecast_id` en base, `SL_missing`, `Q_edit_drift` au moment de la décision (`engine.py:151`), tests unitaires purs sur `check_action`, juge B2 sur les exécutions réelles.

---

## 3. Coût par exécution

### Ce qui manque
1. **Langfuse n'a pas de prix pour les modèles Mistral** → `totalCost = 0` sur chaque génération, donc 0 $ dans le graphique de coût (`langfuse-cost-chart.tsx:48`, `:74`) et dans les sessions (`langfuse-server.ts:395`).
2. **`llm.py:48-55` n'envoie pas `cost_details`**, seulement `usage_details`.
3. **Prix de `harness/pricing.py:11-14` non alignés sur la page officielle.** Le fichier donne `mistral-large-4 = (1.36, 4.18)`. La page officielle consultée le 5 déc. (docs.mistral.ai/inference/pricing) affiche **Mistral Large 4 : 0,70 $ en entrée / 0,07 $ entrée en cache / 2,10 $ en sortie par million de tokens** et **Mistral Small 4 : 0,15 $ / 0,60 $**. Les agrégateurs se contredisent : 1,36 / 4,18 est cité comme tarif « standard » après une promotion de lancement, et la FAQ de mistral.ai/pricing indique 0,5 / 1,5 pour « Mistral Large » sans version. **→ Retenir 0,70 / 2,10 (source officielle), à confirmer par la personne qui tient le compte Mistral (console → Usage / Billing).**
4. **Correspondance du nom de modèle** : `llm.py:49` envoie `resp.model or settings.mistral_model`. Si l'API renvoie un identifiant daté (ex. `mistral-large-26xx`), `pricing.cost_usd` ne trouve pas `mistral-large-4` par préfixe (`pricing.py:25`), rend `None`, et le moteur affiche 0 (`engine.py:257`, `or 0.0`) sans rien signaler. Même risque pour l'expression régulière Langfuse. **À vérifier sur une génération réelle avant de saisir les prix.**
5. Les prix saisis dans Langfuse ne s'appliquent qu'aux générations **reçues après** leur création : les traces passées restent à 0 $.

### Solution concrète (deux voies, à faire toutes les deux : l'une rattrape l'autre)
**Voie 1, sans code (5–10 min, n'importe qui avec l'accès au projet « Amnesia »)** : Langfuse → *Settings* → *Models* → *Add model definition* :

| Model name | Match pattern (regex) | Unit | Input price | Output price | Statut du prix |
|---|---|---|---|---|---|
| `mistral-large-4` | `(?i)^(mistral[-_/])?mistral-large-(4|latest|26\d\d).*$` | TOKENS | 0,70 $ / 1M (= `0.0000007` par token) | 2,10 $ / 1M (= `0.0000021`) | officiel 5 déc., **à confirmer** |
| `mistral-small-latest` | `(?i)^(mistral[-_/])?mistral-small(-latest|-4|-26\d\d)?.*$` | TOKENS | 0,15 $ / 1M (= `0.00000015`) | 0,60 $ / 1M (= `0.0000006`) | officiel (Small 4), **à confirmer** |

- Selon la version de l'interface, le prix se saisit **par token** ou **par million** : vérifier l'unité affichée avant de valider.
- Ajuster l'expression régulière au `model` réellement vu sur une génération : ouvrir une trace → génération `mistral.chat` → champ *Model*.
- Contrôle : relancer une exécution réelle (ou un appel `hack.llm.chat` isolé) → la génération affiche un coût non nul, l'onglet « Langfuse (en direct) » de `/agents` affiche le coût (`langfuse-server.ts:513-536`).

**Voie 2, en code (15 min, lot api / titulaire de `llm.py`, voir `docs/LOTS.md:96`)** :
- `harness/pricing.py` : ajouter `cost_breakdown(model, tin, tout) -> dict | None` qui rend `{"input": …, "output": …}` (même table, même règle « None plutôt qu'un chiffre inventé ») ; mettre à jour `DEFAULT_PRICES` aux prix officiels confirmés ; ajouter une clé de repli `"mistral-large": (0.70, 2.10)` pour que les identifiants datés trouvent un prix ; corriger la date du commentaire (`pricing.py:3-4`).
- `llm.py:48-55` : `cost_details=cost_breakdown(model, usage.prompt_tokens, usage.completion_tokens)` dans `update_current_generation` (accepté par le SDK `langfuse>=3`, `pyproject.toml:9`). Le coût envoyé par le code **prime** sur le prix Langfuse et marche même si l'expression régulière ne correspond pas.
- `engine.py:257` : si `cost_usd(...)` rend `None`, journaliser `log.warning("pas de prix pour %s", model)` au lieu d'un 0 silencieux.
- Bonus (1 ligne) : `cost_usd` posté en score à la fin de l'exécution (§1 point 4). Le coût par exécution est alors lisible dans la liste des scores et dans un dataset, même si l'agrégat Langfuse se trompe.

### Qui · effort · impact
| | |
|---|---|
| Qui | Voie 1 : n'importe qui avec l'accès Langfuse. Voie 2 : lot api (titulaire de `llm.py`). Prix : la personne qui a la console Mistral. |
| Effort | Voie 1 : 5–10 min · Voie 2 : 15 min · Vérification sur une exécution réelle : 10 min |
| Impact jury | **Fort et littéral** : « le coût par exécution » est l'un des trois attendus. 0 $ à l'écran fait perdre le point devant le jury. |
| Risques | Prix faux cités au jury → afficher « estimation, tarifs publics du 5 déc. » à côté du chiffre. Pas d'agents réels → pas de génération → coût toujours 0 (dépend du critère 2). Le cache d'entrée (0,07 $) n'est pas compté : surestimation légère, acceptable. |

**Version 20 minutes** : voie 1 + `cost_details` dans `llm.py` avec les prix actuels de `pricing.py` corrigés.
**Version complète** : en plus `cost_breakdown` testé (`tests/test_harness.py`), repli par préfixe, avertissement si le prix manque, prix confirmés sur la console, mention « estimation » dans l'interface.

---

## 4. Chaque appel d'agent et d'outil est un span, avec son usage

### Ce qui manque
- Les spans d'agent du harnais portent tokens et coût en **métadonnées** (`runner.py:232-240`) : Langfuse ne les agrège pas. Ce n'est pas grave tant que les générations enfants ont `usage_details` + `cost_details` (§3), puisque Langfuse somme les générations au niveau de la trace.
- **Le harnais ouvre son span `agent` hors de la trace du run** si `run_agent` n'est pas appelé dans un `Tracer.span` : `runner.py:163` utilise `start_as_current_observation` sans `trace_context`. Dans le moteur, `ports.state` est appelé dans `with self.tracer.span(...)` (`engine.py:190-193`), donc le contexte est hérité **dans le même thread**. Le lot agents ne doit pas relancer de threads à l'intérieur de `run_state` sans propager le contexte OpenTelemetry (sinon une trace orpheline par sous-agent).
- Les étapes humaines n'ont pas de span : le temps d'attente n'apparaît pas dans la trace.
- `views.fetch_observations` filtre `fromStartTime` à aujourd'hui minuit (`api/views.py:208`) : une exécution d'hier (le plan B `GET /runs/latest`) perd son arbre de trace et retombe sur la frise. À corriger par `run.created_at.date()`.

### Solution concrète
1. Vérification (10 min, lot api) : ouvrir la trace d'une exécution réelle et contrôler l'arbre `forecast` → `forecast.run` → `timestral.forecast`/`data.select_series` ; `state_TX` → `state_agent_TX` (agent) → `mistral.chat` (génération, tokens, coût) + `tool.*` ; `supervisor` → idem. Toute observation hors de cet arbre = bug de contexte à remonter au lot agents.
2. Spans humains (15 min, lot api) : à la fermeture de l'étape `*_approval` (`engine.py:158`), créer un span `human.state_approval` avec `start_time = step.started_at`, `end_time = now`, sortie = décomptes approuvé / modifié / refusé. Le jury voit la pause humaine dans la frise Langfuse.
3. `views.py:208` : `fromStartTime` = date de création de l'exécution (2 min).
4. Contrat pour le lot agents (rappel dans le ticket #4) : toujours passer par `harness.run_agent` / `hack.llm.chat`, jamais par un client Mistral direct, sinon pas de génération tracée.

| | |
|---|---|
| Qui | lot api (2, 3) ; lot agents (respect du contrat) |
| Effort | 10 min (vérification) · 25 min (complète) |
| Impact jury | Moyen : « chaque exécution tracée » est déjà acquis, ceci évite qu'un trou se voie en direct. |
| Risques | Threads sans contexte → traces orphelines ; arbre vide pour `/runs/latest` après minuit. |

**Version 20 minutes** : vérification sur une trace réelle + correctif `views.py:208`.
**Version complète** : spans humains, test de non-régression qui vérifie qu'un `run_agent` dans un `Tracer.span` ne crée qu'une trace.

---

## 5. Dataset Langfuse des exécutions passées (option)

### Ce qui manque
Aucun dataset. Aucune façon de comparer deux versions (modèle, prompt, `top_n`) sur les mêmes `as_of`.

### Solution concrète
- **20 minutes** : `scripts/lf_dataset.py` (ou commande `make lf-dataset`). Il lit les exécutions `done` et `stages.forecast == "real"` dans le store ClickHouse (`store.load_runs()`), puis appelle `langfuse.create_dataset(name="amnesia-runs")` et, pour chaque exécution, `langfuse.create_dataset_item(dataset_name="amnesia-runs", input={"as_of": …, "states": […]}, expected_output={"mase": …, "coverage_80": …, "policy_compliance": 1.0}, source_trace_id=run.trace_id, metadata={"run_id": …, "stages": …})`. Finir par `langfuse.flush()` (indispensable dans un script court). Le dataset apparaît dans l'interface Langfuse avec un lien vers chaque trace source.
- **Complète (60 min+)** : `scripts/lf_regress.py` relance le moteur en `inline=True` pour chaque item (`with item.run(run_name=f"{model}-{date}")`), poste les mêmes scores, et la vue *Dataset runs* de Langfuse compare les versions côte à côte. Coûteux en CPU (Timestral) : `HACK_TOP_N=10`, 2–3 `as_of`. Bon candidat pour noter le **held-out du jury** (#25) : un item `as_of = 2016-05-22` dont `expected_output` se remplit quand les ventes cachées arrivent.

| | |
|---|---|
| Qui | lot api, ou lot forecast pour la régression |
| Effort | 20 min · 60 min+ |
| Impact jury | Faible à moyen : de l'« évaluation sérieuse » en plus, rarement regardé en 5 min de démo. À faire seulement si le reste est vert. |
| Risques | Script court sans `flush()` → rien n'arrive. Relances Timestral trop lentes pendant la démo. |

---

## 6. Contrôle de fin (critère d'acceptation, 10 min)

Une exécution **réelle** (`stages = {forecast: real, agents: real}`, à défaut `forecast: real`) jusqu'à `done`, puis dans Langfuse, sur sa trace :
- [ ] scores `mase`, `wql`, `coverage_80`, `mase_vs_naive`, `service_level_q90` : **une seule fois chacun** ;
- [ ] `policy_compliance` (×2 étapes), `policy_violation` éventuels, `hil_decision` ×N, `hil_approval_rate`, `cost_usd` ;
- [ ] coût total de la trace **> 0 $** et égal (à l'arrondi près) à `GET /runs/{id}.cost_usd` ;
- [ ] tags `forecast:real`, `agents:real` ; sortie de trace remplie ;
- [ ] l'onglet « Langfuse (en direct) » de `/agents` affiche scores et coût ;
- [ ] lien de cette trace dans le README (section « Built during event ») et dans la vidéo.

---

## 7. Tableau de priorités (environ 2 h restantes)

| # | Action | Qui | Effort | Gain estimé | Dépend de |
|---|---|---|---|---|---|
| 1 | **Prix Mistral dans Langfuse** (Settings → Models, §3 voie 1) après lecture du `model` exact sur une génération | n'importe qui avec l'accès Langfuse | 10 min | +2 à 3 pts (coût ≠ 0) | une génération réelle pour vérifier |
| 2 | **`cost_details` dans `llm.py`** + `cost_breakdown` + prix officiels et repli `mistral-large` dans `pricing.py` (§3 voie 2) | lot api | 15 min | sécurise le point 1 | — |
| 3 | **Scores d'exécution** : supprimer le doublon, ajouter `wql` / `naive_mase` / `mase_vs_naive`, `_finish` avec `hil_approval_rate` + `cost_usd`, tags réel/stub (§1, version 20 min) | lot api (+ 1 ligne lot forecast) | 20 min | +2 pts (« évaluation notée » chiffrée) | — |
| 4 | **Évaluateur à règles** `policy_compliance` / `policy_violation` (§2 A, version 20 min) | lot api | 25 min | +1 à 2 pts (et critère 2) | — |
| 5 | **Exécution réelle de bout en bout + contrôle §6**, capture et lien pour le README | lot api | 15 min | conditionne 1 à 4 | chaîne réelle ; agents réels pour le coût |
| 6 | `service_level_q90` + `trace_id` dans `backtests` (§1 points 3 et 6) | lot forecast | 15 min | +0,5 pt (et critère 1, niveau de service) | — |
| 7 | Correctif `views.py:208` + spans humains (§4) | lot api | 15 min | robustesse démo | — |
| 8 | *Option* juge LLM B2 (ou B1 sans code) | lot api | 40 min (B1 : 15) | +0,5 à 1 pt | agents réels |
| 9 | *Option* dataset `amnesia-runs` (version 20 min) | lot api | 20 min | +0,5 pt | exécutions réelles en base |

**Chemin critique (environ 1 h 40)** : 1 → 2 → 3 → 4 → 5, avec 6 et 7 en parallèle chez une deuxième personne. 8 et 9 seulement s'il reste du temps après une exécution réelle validée.

**Ce qui ne dépend pas de nous** : sans agents réels (critère 2), le coût Mistral reste 0 et le juge LLM n'a rien à juger. Dans ce cas, montrer au jury `cost_usd` calculé sur l'appel du superviseur ou d'un seul agent d'État réel (Texas), et dire honnêtement que le reste est en démonstration (tag `agents:stub`, `policy_compliance = 0` sur `R5`).

---

### Sources des prix (consultées le 5 déc. 2026)
- Page officielle : <https://docs.mistral.ai/inference/pricing> (Large 4 : 0,70 / 0,07 cache / 2,10 ; Small 4 : 0,15 / 0,60, par million de tokens)
- <https://mistral.ai/pricing> (FAQ : « Mistral Large » 0,5 / 1,5, version non précisée)
- Agrégateurs contradictoires (1,36 / 4,18 « standard » après promotion de lancement) : <https://www.usagepricing.com/blueprint/activity/mistral-ai-2026-10-22-large-4-sale-ends>, <https://pricepertoken.com/pricing-page/model/mistral-ai-mistral-large-4>, <https://computeprices.com/providers/mistral/models/mistral-large-4>
