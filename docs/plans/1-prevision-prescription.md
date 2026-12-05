# Plan 1 — Prévision et prescription (25 points)

> Grille : *« Forecast and prescription quality — a held-out backtest, expert-approved calls, honesty about the misses. »*
> Rédigé le 5 déc. sur `main` @ `6a2e520` (après la fusion de #36). Plan de solution, pas de code. Chaque « manque » cite `fichier:ligne` sur ce commit.

## 0. Ce qui a changé depuis `docs/ETAT-DES-LIEUX.md`

`ETAT-DES-LIEUX.md:20` dit « `backtest = None` tant que la chaîne réelle n'est pas branchée ». **Ce n'est plus vrai dans le code** : depuis #36, `ports.real_forecast` appelle `forecast.run` puis `read_backtest(run_id)` (`src/hack/api/ports.py:119-136`, `:139-160`), et le moteur pose les scores `mase` et `coverage_80` sur la trace (`src/hack/api/engine.py:180-182`). Le backtest réel existe donc **dès qu'une exécution tourne avec `stages.forecast = "real"`**, c'est-à-dire quand `import hack.forecast` réussit (Timestral, torch, poids : `ports.py:263`). Sinon le moteur bascule sur le bouchon sans bruit, à part un avertissement dans le journal (`ports.py:250`).

Il reste à **prouver** ce backtest (une exécution réelle gardée en base), à le **rendre lisible** et **honnête**, puis à couvrir le held-out du jury, le niveau de service et la validation par un expert.

---

## G1. Backtest réel branché dans le moteur et visible

**Ce qui manque aujourd'hui**
- Aucune exécution réelle n'est prouvée en base. À vérifier : `SELECT run_id, model_name, count() FROM hackathon.backtests GROUP BY run_id, model_name`.
- Les chiffres par série affichés ne sont pas ceux de la base. Le panneau série recalcule le MASE dans le navigateur (`web/src/components/charts/backtest-metrics.ts:1`, `:17-41`, appelé par `forecast-sheet.tsx:49`), avec seulement 120 jours d'historique (`ports.py:191-193`). La chaîne, elle, calcule l'échelle sur tout l'historique (`src/hack/forecast/run.py:106-107`) et en tire le verdict de fiabilité (`run.py:129`, `signals.py:22-30`). Un juré peut donc lire **deux MASE différents pour la même série**.
- À l'horizon 13 semaines, l'adaptateur additionne le backtest quotidien en semaines (`web/src/lib/adapters.ts:393`), puis `computeBacktestMetrics` applique un décalage saisonnier de 7 à une série hebdomadaire : ce MASE est faux.
- `BacktestCard` (`web/src/components/overview/backtest-card.tsx`) n'est importée nulle part. Seule `RunKpiCards` affiche le backtest, et seulement sur `/logistique` (`logistique-view.tsx:149`).
- `mase` et `coverage_80` sont scorés deux fois sur la même trace : dans `forecast.run` (`run.py:143-145`, moyenne en Python) et dans le moteur (`engine.py:180-182`, moyenne en SQL avec un filtre `isFinite(mase)` différent).

**Solution**
1. **Exécution réelle maintenant** (aucun code). `HACK_ENGINE=real make api-real`, vérifier que `GET /health` renvoie `stages.forecast == "real"`, puis `POST /runs {"as_of":"2016-04-24","states":["TX"]}` pour la démo. Régler `HACK_TOP_N` (`ports.py:127`) selon le CPU ou le GPU (la branche GPU est fusionnée, #30).
2. **Scores par série dans l'API.** Dans `real_series` (`ports.py:175`), ajouter une requête `SELECT model_name, mase, wql, coverage_80 FROM {T}.backtests WHERE run_id = {r:String} AND series_id = {s:String}` et renvoyer `scores: {mase, naive_mase, wql, coverage_80}`. Ajouter le champ facultatif `scores: dict[str, float] | None = None` au modèle `Forecast` (`models.py:169-179`). Côté web, `ForecastResponse` (`types.ts:230`) et l'adaptateur le transmettent, et `BacktestSummary` (`forecast-sheet.tsx:42`) affiche `data.scores` quand il est présent. `computeBacktestMetrics` ne sert plus qu'au mode mock (MAE et biais restent calculés côté client).
3. **Toujours visible.** Monter `RunKpiCards` (ou `BacktestCard`) sur la page d'accueil et dans la vue État, avec « N séries sur 30 490 ».
4. **Un seul score.** Supprimer `run.py:143-145` (le lot forecast) et garder celui du moteur, qui lit la base.

**Lots** : forecast/api pour l'exécution, api (`ports.py`, `models.py`), web (`forecast-sheet.tsx`, `adapters.ts`, `types.ts`).
**Effort** : 15 min humaines pour lancer l'exécution (le calcul tourne en fond), 15 min api, 20 min web, 5 min forecast.
**Impact jury** : « *held-out backtest* » vu à l'écran, avec le même chiffre partout (rule 4, démo étape 3 `demo/SCRIPT.md:11`).
**Risques** : si le moteur tourne en bouchon, le backtest est `None`, donc la carte affiche « en cours ». À vérifier avant la démo. Le temps de calcul : le backtest double les appels Timestral (`run.py:250-260`), il faut baisser `HACK_TOP_N` si c'est trop lent.
- **Version 20 min** : exécution réelle lancée et gardée, `/health` vérifié, `RunKpiCards` montée sur l'accueil.
- **Version complète** : scores par série servis par l'API, MASE hebdomadaire corrigé, score Langfuse dédoublonné.

---

## G2. Held-out du jury (#25)

**Ce qui manque aujourd'hui**
- Rien n'est codé : pas de table `holdout_actuals`, pas de `make holdout` ni de `make score-holdout`. `purpose = 'holdout'` est déclaré (`sql/schema.sql:32`) mais jamais écrit.
- La date par défaut est `2016-04-24` (`src/hack/api/mock.py:32`, utilisée par `engine.py:117`) : aucune exécution n'est figée au `2016-05-22`, comme le demande `AGENTS.md:40`.
- `backtests` n'a pas de colonne `purpose` (`schema.sql:56-74`) et `schema.sql` ne doit pas bouger (`AGENTS.md` §7). Autre piège : `db.insert_rows` prend les clés du dict comme noms de colonnes (`src/hack/db.py:66-70`), donc toute clé en trop fait échouer l'insertion.
- La configuration n'est pas figée : le modèle vient de `settings.timestral_model` et `top_n` de la variable d'environnement `HACK_TOP_N` (`ports.py:127`).

**Solution**
1. **Prévision figée, sans code.** Lancer `POST /runs {"as_of":"2016-05-22","states":["CA","TX","WI"]}`. Ses lignes `forecasts` (`purpose='live'`, 28 pas) couvrent du 2016-05-23 au 2016-06-19, soit exactement le held-out présumé (d_1942 à d_1969), et `made_at` prouve que la prévision précède la publication. Committer `holdout/frozen.json` avant 16:45 avec `run_id`, `as_of`, `model_name`, `top_n`, `covariates: ["snap","closed","fed_holiday"]`, `made_at`, le SHA git et `n_series`. Ne **jamais** relancer ce `run_id` : `_clear_run` efface ses lignes (`run.py:63-70`). Le moteur tire un nouvel identifiant à chaque exécution (`engine.py:114`), donc pas de risque tant qu'on passe par l'API.
2. **Table séparée** dans `sql/pipeline.sql` (fichier du lot forecast, appliqué par `forecast.init_schema()`, `schema.py:17-20`) :
   ```sql
   CREATE TABLE IF NOT EXISTS {db}.holdout_actuals
   (series_id LowCardinality(String), ts DateTime64(3, 'UTC'), value Float64,
    source LowCardinality(String), ingested_at DateTime64(3, 'UTC') DEFAULT now64(3))
   ENGINE = ReplacingMergeTree(ingested_at) ORDER BY (series_id, ts);
   ```
   `select_series` ne lit que `raw_series` (`src/hack/data/series.py:68`) : la prévision ne voit jamais cette table.
3. **`src/hack/forecast/holdout.py`**
   - `ingest(path)` accepte deux formats. Le format large M5 : `id`, `d_1942…`, avec `id` débarrassé du suffixe `_evaluation` ou `_validation` pour retrouver `FOODS_3_090_CA_3` ; la date vaut 2011-01-29 + (N−1) jours, ce qui donne bien d_1941 = 2016-05-22. Le format long : `series_id` ou `id`, `date`, `sales` ou `value`.
   - `score(run_id)` lit les prévisions à 28 pas, sans les copies préfixes h1 et h7 (`batch.py:81`) :
     ```sql
     SELECT series_id, toDate(ts) AS d, median, quantile_levels, quantiles FROM {T}.forecasts
     WHERE run_id = {r:String} AND purpose = 'live' AND forecast_id IN (
       SELECT forecast_id FROM {T}.forecasts WHERE run_id = {r:String} AND purpose = 'live'
       GROUP BY forecast_id HAVING count() = 28)
     ```
     Elle les joint à `holdout_actuals`, lit l'historique `raw_series` jusqu'à `as_of` pour l'échelle, et réutilise `hack.backtest.metrics(actual, median, history, 7, quantiles, levels)` avec le naïf `np.resize(history[-7:], 28)`, comme `run.py:107-109`. Les lignes vont dans `backtests` avec `run_id = "holdout:" + run_id` : `read_backtest("holdout:" + run_id)` (`ports.py:139`) fonctionne alors tel quel, sans changer le schéma. Le score part sur la trace de l'exécution : `langfuse.create_score(trace_id=<runs.trace_id>, name="holdout_mase", value=…, data_type="NUMERIC")`, même appel que `engine.py:57-59`, avec `trace_id` lu dans `runs` (`sql/api.sql:11`).
4. **Makefile** (fichier partagé, on ajoute des lignes) : `holdout: FILE=…` et `score-holdout: RUN=…`.
5. **Répétition aujourd'hui** sur notre 20 % interne : exécution réelle à `as_of = 2015-04-28` (coupure `splits` au 2015-04-29), `ingest` depuis la vue `m5_sales_test` limitée aux 28 jours, puis `score`. Résultat collé dans #25.
6. **Affichage** : ajouter `holdout: BacktestSummary | None = None` à `Run` (`models.py:117-135`), rempli dans `get_run` par `read_backtest("holdout:" + run_id)`. Le web réutilise `BacktestCard` avec le titre « Held-out du jury ».

**Lots** : forecast (`holdout.py`, `pipeline.sql`), data (formats d'ingestion), api (`Run.holdout`), web (carte).
**Effort** : 15 min pour l'étape 1, 50 min pour les étapes 2 à 4, 20 min pour la répétition (hors calcul), 20 min pour l'affichage.
**Impact jury** : « *a holdout we only release at judging time* », noté **sans toucher au code ni au modèle** (`AGENTS.md:19`, règle 4).
**Risques**
- Le format et le niveau du jury sont inconnus : d'où les deux formats acceptés, et la question à poser aux organisateurs (#25 « À trancher »).
- Nous ne prévoyons que `top_n` produits par État et catégorie, environ 1 500 séries sur 30 490 avec `top_n=50`. Il faut le dire. Si le jury note des agrégats, prévoir aussi les 70 séries rayon × magasin : `select_series(level="dept")` existe, mais `run._select` code `level="item"` en dur (`run.py:56`).
- **Ne pas charger** le test privé M5 de Hugging Face (#25).
- Le code doit être sur `main` **avant 16:45**, sinon « sans retouche » ne tient plus.
- **Version 20 min** : exécution figée au 2016-05-22 lancée et `holdout/frozen.json` committé, avec la phrase « prévision faite le 5 déc. à HH:MM, `run_id` X ».
- **Version complète** : table, `ingest` et `score`, cibles Makefile, répétition sur 2015-04-28, carte Held-out et score Langfuse.

---

## G3. Niveau de service explicite (#20)

**Ce qui manque aujourd'hui**
- `service_level` n'apparaît nulle part dans `src/` ni dans `web/src/` (vérifié par `grep`). Il n'existe que comme proposition (`AGENTS.md:39`, `:178` ; `docs/LOTS.md:74`, `:116`).
- Un « approuver » retient **implicitement le q90** : `payload["qty_decided"] = … payload.get("qty_q90")` (`src/hack/api/store.py:220`). L'expert valide donc un niveau de service qu'on ne lui a pas montré.
- `signals` ne porte que la médiane et le q90 (`run.py:160-161`, `sql/pipeline.sql:36-37`), alors que `forecasts` garde tous les quantiles (`schema.sql:30-31`).
- Aucun « niveau de service atteint » au backtest.

**Solution**
1. **Nommer et choisir.** Dans `src/hack/forecast/signals.py`, ajouter `SERVICE_LEVELS = {"FOODS": "q90", "HOUSEHOLD": "q90", "HOBBIES": "median"}` (à trancher) et `service_level_for(cat_id)`. Les agents, et en attendant les bouchons (`ports.py:63-66`, `:98-101`), écrivent `"service_level"` dans le payload. `Action.payload` le transmet déjà (`models.py:73`).
2. **Approuver = le niveau recommandé.** `store.py:220` devient `qty if decision == "edit" else payload["qty_q90" if payload.get("service_level", "q90") == "q90" else "qty_median"]`.
3. **Niveau atteint au backtest, en SQL** (nouvelle `read_service_levels(run_id)` dans `ports.py`, résultat ajouté à `BacktestSummary` en champs facultatifs `sl_q90_achieved`, `sl_median_achieved`, `fill_rate_q90`) :
   ```sql
   SELECT avg(actual <= q90) AS sl_q90, avg(actual <= med) AS sl_median,
          sum(least(actual, q90)) / sum(actual) AS fill_rate_q90
   FROM (
     SELECT f.series_id, sum(r.value) AS actual, sum(f.median) AS med,
            sum(f.quantiles[arrayFirstIndex(x -> abs(x - 0.9) < 1e-4, f.quantile_levels)]) AS q90
     FROM (SELECT series_id, toDate(ts) AS d, median, quantiles, quantile_levels
           FROM {T}.forecasts WHERE run_id = {r:String} AND purpose = 'backtest') AS f
     INNER JOIN (SELECT series_id, toDate(ts) AS d, value FROM {T}.raw_series FINAL
                 WHERE series_id IN (SELECT series_id FROM {T}.forecasts WHERE run_id = {r:String})) AS r
       ON r.series_id = f.series_id AND r.d = f.d
     GROUP BY f.series_id)
   ```
   Cette requête dit : « si on avait stocké la quantité q90 sur les 28 jours cachés, X % des couples produit × magasin n'auraient pas été en rupture ». Le web l'affiche en « cible 90 % · atteint X % ».
4. **Affichage** : `QtyRange` (`web/src/components/shared/qty-range.tsx`) écrit « 310 à 50 % · 420 à 90 % » et met en avant le niveau recommandé (`LOTS.md:116`).

**Lots** : forecast (`signals.py`), api (`store.py`, `ports.py`, `models.py`), web (`qty-range.tsx`, la carte), agents (raison citant le calendrier, `LOTS.md:74`).
**Effort** : 10 min pour l'étape 1, 5 min pour l'étape 2, 20 min pour l'étape 3, 15 min pour l'étape 4.
**Impact jury** : « *prescription quality* » et le sujet du track (« *at what service level* »), avec une prescription **mesurée** et pas seulement affichée.
**Risques**
- La somme de q90 quotidiens dépasse le q90 de la somme sur 28 jours : le niveau atteint sortira au-dessus de 90 %. C'est prudent, mais à dire.
- La quantité vient bien de Timestral (règle 1) : on choisit un quantile, on ne le calcule pas.
- Sur les données réelles, vérifier que les `quantile_levels` en Float32 contiennent bien 0,9 ; `batch.py:36-38` l'exige déjà.
- **Version 20 min** : étapes 1 et 2, plus le libellé « à 50 % / à 90 % » dans `QtyRange`.
- **Version complète** (#20) : la requête « atteint », une cible par catégorie dans `hq.service_levels`, l'interpolation entre les 21 niveaux (`np.interp`, car `Forecast.quantile(level)` n'accepte que les niveaux exacts, `timestral/forecaster.py:53-57`), le délai et les commandes en cours (`on_order` déjà lu par `HqKpis`, `kpis.py:178-206`), et le masquage des jours en rupture par `observation_mask` (argument de `TimestralForecaster.forecast`).

---

## G4. Covariables calendrier branchées

**Ce qui manque aujourd'hui**
- **C'est déjà branché** : `forecast_batch` passe `known_covariates` (SNAP de l'État, fermeture le 25/12, jours fériés fédéraux) à Timestral (`src/hack/forecast/batch.py:74-76`, `calendar.py:101-143`), en prévision live comme en backtest (`run.py:237`, `:259`, `:280`). La recette est validée sur 14 fenêtres neuves : −5,7 % de MASE, −7,5 % de WQL (#13). `ETAT-DES-LIEUX.md:26` la croit encore à faire.
- Mais c'est invisible. Le résultat de `forecast.run` ne dit pas quelles covariables ont servi (`run.py:283-294`), et le résumé de l'étape ne garde que les 6 premières clés scalaires (`ports.py:235-240`) : une clé ajoutée à la fin n'apparaîtra pas. `forecast_call` (`AGENTS.md` §5.4) n'est rempli nulle part.
- La dégradation est silencieuse : `load_m5_calendar` renvoie `None` sur toute exception (`calendar.py:32-33`), et le canal SNAP passe alors à 0 sans alerte. Les canaux fermeture et jours fériés, eux, restent actifs (`calendar.py:74-75`).
- Dans #13, la case « brancher dans `pipeline.run` » n'est pas cochée, et la phrase pour le jury n'est pas dans `demo/SCRIPT.md`.

**Solution**
1. Dans `run.py:283`, ajouter **en tête** du dict `"covariates": "snap+closed+fed_holiday"` et `"calendar_loaded": calendar is not None`, plus un `log.warning` quand le calendrier vaut `None`. La sortie part déjà dans le span Langfuse (`run.py:295`).
2. Cocher #13 et ajouter la phrase à l'étape 3 de `SCRIPT.md` : « le calendrier SNAP et les jours fériés réduisent l'erreur de 6 % sur 14 fenêtres jamais vues ».
3. Version complète, une **ablation dans l'exécution** : un paramètre `covariates: bool = True` dans `forecast_batch` (`known = … if covariates else None`), une seconde passe de backtest écrite sous `model_name = f"{model_name}+nocal"`. **Attention** : `read_backtest` agrège tout ce qui n'est pas `seasonal_naive` (`ports.py:146-149`), il faut donc filtrer sur le modèle principal, sinon les moyennes se mélangent.

**Lot** : forecast (et api pour le filtre de `read_backtest`).
**Effort** : 10 min pour les étapes 1 et 2, 45 min pour l'ablation (et le temps de backtest doublé).
**Impact jury** : la « *forecast quality* » s'appuie sur un gain chiffré et validé hors échantillon, visible dans la trace.
**Risques** : un checkpoint sans covariables connues lève `ValueError` (`timestral/forecaster.py:217-218`). La chaîne échoue alors bruyamment, ce qui est le bon comportement. Timestral a peut-être vu M5 à l'entraînement (#13) : l'écart avec et sans covariables reste valable, puisque c'est le même modèle des deux côtés.
- **Version 20 min** : étapes 1 et 2.
- **Version complète** : ablation `+nocal` affichée à côté du MASE (« sans calendrier : 0,71 → avec : 0,67 »).

---

## G5. « Honnêteté sur les ratés » : montrer où l'on fait pire que le naïf

**Ce qui manque aujourd'hui**
- L'API ne renvoie que des moyennes (`ports.py:139-160`) et aucune liste de séries ratées, alors que `backtests` a une ligne Timestral **et** une ligne `seasonal_naive` par série (`run.py:111-124`).
- **Affirmation trompeuse à l'écran** : « X % d'erreur en moins que le naïf » est calculé par `1 − MASE` (`web/src/components/shared/run-kpi-cards.tsx:49-52`, `backtest-card.tsx:38-40`). Or le MASE est rapporté à l'erreur du naïf **sur l'historique**, pas sur la fenêtre cachée. La comparaison juste est `mase / naive_mase` : `naive_mase` est déjà renvoyé (`models.py:114`, typé dans `types.ts:178`) mais l'interface ne s'en sert pas.
- La moyenne arithmétique du MASE (`ports.py:147`) est tirée par quelques séries intermittentes : aucune médiane, aucune part de séries gagnantes.
- Biais de sélection non dit : les produits sont classés sur les 28 jours qui finissent à `as_of` (`series.py:23`, `:29-30`, `:47`), c'est-à-dire **la fenêtre même du backtest**. Le modèle ne voit rien de plus, mais l'échantillon est choisi sur la période notée.
- Ce qui est acquis : le verdict de fiabilité dans le code (`signals.py:22-30`), affiché partout (`badges.tsx`, `UnreliableNotice` dans `forecast-sheet.tsx:102-113`).

**Solution**
1. **SQL des ratés**, dans une nouvelle `read_misses(run_id)` de `ports.py`, sans jointure :
   ```sql
   SELECT series_id,
          anyIf(mase, model_name != 'seasonal_naive') AS mase_model,
          anyIf(mase, model_name = 'seasonal_naive')  AS mase_naive,
          anyIf(coverage_80, model_name != 'seasonal_naive') AS coverage
   FROM {T}.backtests WHERE run_id = {r:String}
   GROUP BY series_id
   HAVING isFinite(mase_model) AND isFinite(mase_naive)
   ORDER BY mase_model - mase_naive DESC
   ```
   Il en sort `n_beats_naive`, `share_beats_naive`, `median_mase`, `skill = 1 − avg(mase_model) / avg(mase_naive)`, `worst` (les 5 pires) et la part gagnante par catégorie (`splitByChar('_', series_id)[1]`). Le tout va dans `BacktestSummary` en champs facultatifs, ce qui ne demande ni nouvelle route ni changement du mock.
2. **Corriger le texte** de `run-kpi-cards.tsx:49-52` et `backtest-card.tsx:38-40` : afficher `skill` et « bat le naïf sur 412 / 600 séries (69 %) ».
3. **Carte « Où on s'est trompé »** sous `RunKpiCards` (`logistique-view.tsx:149`) : les 5 pires séries avec MASE modèle, MASE naïf et badge de fiabilité ; un clic ouvre `ForecastSheet` (`forecast-sheet.tsx`, props `seriesId`).
4. **Score Langfuse** `share_beats_naive` (NUMERIC), à côté de `engine.py:180-182`.
5. **Démo, étape 3** (`SCRIPT.md:11`) : « Ici on fait pire que le naïf : MASE 1,4 contre 0,9. Le code l'a marqué *pas fiable*, l'agent propose la quantité prudente. » Dire aussi le biais de sélection.

**Lots** : api (`ports.py`, `models.py`, `engine.py`), web (`run-kpi-cards.tsx`, nouvelle carte), forecast pour l'option de classement décalé.
**Effort** : 20 min pour l'étape 1, 10 min pour l'étape 2, 30 min pour l'étape 3, 5 min pour l'étape 4, 5 min pour l'étape 5.
**Impact jury** : « *honesty about the misses* » mot pour mot, et le SQL fait le travail (bonus critère 4).
**Risques** : si `skill` sort négatif, il faut l'afficher quand même : c'est précisément ce que la grille récompense. Corriger le biais de classement demande un paramètre de fin de fenêtre dans `select_series` (lot data, 15 min) et change la liste des séries : à faire **après** la démo, ou seulement à dire.
- **Version 20 min** : étape 1 côté API, étape 2, et la requête montrée dans ClickHouse pendant la démo.
- **Version complète** : étapes 1 à 5, plus la part gagnante par catégorie.

---

## G6. Décisions validées par un expert

**Ce qui manque aujourd'hui**
- Les arrêts humains sont en place : une décision n'est acceptée qu'au bon statut (`engine.py:144-166`, `:147-149`), et le score `hil_decision` est catégoriel (`engine.py:152-154`).
- Mais les décisions validées sont **des bouchons** tant que le lot agents n'est pas sur `main` (`ETAT-DES-LIEUX.md:5`). Les actions portent alors `forecast_id: "stub"` (`ports.py:65`, `:100`) et leurs quantités ne sortent pas de `signals`.
- Aucune mesure agrégée de la validation (taux d'approbation, ampleur des modifications).
- `DecisionIn` n'a pas de champ de commentaire (`models.py:147-150`) : le *pourquoi* de l'expert est perdu.
- L'expert ne voit pas le niveau de service qu'il valide (`store.py:220`, cf. G3).
- Rien ne vérifie après coup que les décisions approuvées étaient **justes**.

**Solution**
1. **Mesurer la validation.** Dans `RealEngine.decide`, à la clôture d'une étape (`engine.py:157-165`), calculer sur `run.actions` de cette étape le nombre d'approbations, de modifications et de refus, puis `edit_delta = moyenne(|qty_decided − qty_recommandée| / qty_recommandée)`. Poser `tracer.score(run, "approval_rate", x)` et `tracer.score(run, "edit_delta_pct", y)` (NUMERIC, `engine.py:55-59`). Le web affiche « Validé par Marie : 7 approuvées, 1 modifiée (+13 %), 1 refusée ».
2. **Garder le pourquoi** : ajouter `comment: str = ""` à `DecisionIn`, l'écrire dans `payload["decision_comment"]` (`store.py:211`) et dans le commentaire du score `hil_decision`.
3. **Backtest de la prescription** (version complète). Pour une exécution à `as_of = 2016-04-24`, les ventes des 28 jours suivants existent dans `raw_series`. Pour chaque action décidée, comparer `on_hand + qty_decided` du magasin receveur (`inventory`, `run.py:73-86`) aux ventes réelles de `as_of + 1` à `as_of + 28` : « rupture évitée oui ou non », en unités et en dollars via `m5_prices`. Score `stockouts_avoided`. Cela sert aussi le KPI d'impact du critère 5 (`ETAT-DES-LIEUX.md:61`).
4. **Relecture humaine, sans code** : une personne au profil opérations note 10 décisions de 1 à 5 avec l'annotation manuelle de Langfuse (score `expert_review`) sur la trace de l'exécution de démo.
5. **Dépendance** : agents réels (#4) pour qu'au moins le Texas propose des actions réelles avant le gel de 16:00. C'est une priorité du critère 2.

**Lots** : api (`engine.py`, `models.py`, `store.py`), web (panneau de décision), agents (#4), n'importe qui pour l'étape 4.
**Effort** : 20 min pour l'étape 1, 10 min pour l'étape 2, 45 min pour l'étape 3, 10 min pour l'étape 4.
**Impact jury** : « *expert-approved calls* » chiffré (taux, modifications, justification) et, en version complète, des décisions **vérifiées contre la réalité**.
**Risques** : un taux d'approbation calculé sur des actions bouchons ne vaut rien. Il faut l'étiqueter comme tel ou attendre les agents réels. La règle « stock + quantité ≥ ventes » ignore le délai de livraison, à dire.
- **Version 20 min** : étapes 1 et 2.
- **Version complète** : étapes 1 à 4, avec des agents réels.

---

## Tableau priorisé (environ 2 h, gel de la démo à 16:00, rendu à 16:45)

Ordre de passage : d'abord ce qui doit tourner en fond (le calcul), puis ce qui rapporte le plus de mots de la grille par minute. Le held-out doit être **sur `main` avant 16:45**.

| # | Action | Gap | Lot | Min | Ce que le jury coche |
|---|---|---|---|---|---|
| 1 | Lancer **maintenant** deux exécutions réelles : démo `2016-04-24` (TX) et **figée `2016-05-22`** (3 États). Committer `holdout/frozen.json`. Vérifier `/health` | G1, G2 | forecast + api | 15 (+ calcul en fond) | backtest réel, held-out figé |
| 2 | SQL des ratés + `skill = mase / naive_mase` dans `BacktestSummary`, correction du « % d'erreur en moins » | G5 | api 20, web 10 | 30 | *honesty about the misses* |
| 3 | `holdout.py` (`ingest`, `score`) + `holdout_actuals` + cibles Makefile + répétition sur `2015-04-28` | G2 | forecast (+ data) | 70 | *held-out*, « sans retouche » |
| 4 | Carte « Où on s'est trompé » (5 pires, clic vers la courbe) + score `share_beats_naive` | G5 | web 30, api 5 | 35 | honnêteté, visible |
| 5 | `service_level` dans le payload, approuver = niveau recommandé, « à 50 % / à 90 % » | G3 | forecast 10, api 5, web 15 | 30 | *prescription quality* |
| 6 | Niveau de service **atteint** au backtest (SQL) : « cible 90 % · atteint X % » | G3 | api 20, web 10 | 30 | prescription mesurée |
| 7 | `approval_rate`, `edit_delta_pct` + `comment` dans `DecisionIn` | G6 | api 25, web 10 | 35 | *expert-approved calls* |
| 8 | Scores par série servis par `/forecast` (un seul MASE partout) | G1 | api 15, web 20 | 35 | cohérence des chiffres |
| 9 | Covariables visibles dans la sortie et la trace, #13 coché, phrases ajoutées à `SCRIPT.md` étape 3 | G4, G5 | forecast | 15 | *forecast quality* |
| 10 | Mettre à jour `ETAT-DES-LIEUX.md` §1 (backtest branché, covariables faites) | — | n'importe qui | 5 | — |

**En parallèle** : la personne forecast prend 1, 3 et 9 (environ 100 min). La personne api prend 2, 4 (api), 5, 6, 7 et 8 (environ 90 min). La personne web prend 2, 4, 5, 6, 7 et 8 côté web (environ 95 min).

**Coupé si le temps manque** (dans cet ordre) : 8, la carte Held-out de l'interface (dire la phrase et montrer `frozen.json`), l'ablation calendrier, le backtest de la prescription (G6.3), l'interpolation des quantiles et `observation_mask` (#20 complet).

## Phrases pour le jury (vraies une fois les actions 1 à 6 faites)
- « Sur 28 jours cachés au modèle, Timestral bat le naïf saisonnier sur X % des séries, et voici les cinq où il fait pire : le code les a marquées *pas fiables*. »
- « La prévision du held-out a été faite le 5 décembre à HH:MM, `run_id` X, avant toute publication. `make score-holdout` la note sans toucher au code. »
- « Chaque quantité est nommée par son niveau de service. Si l'on avait stocké le q90, X % des produits n'auraient pas été en rupture sur la fenêtre cachée. »
- « Le calendrier SNAP et les jours fériés réduisent l'erreur de 6 % sur 14 fenêtres jamais vues. »
