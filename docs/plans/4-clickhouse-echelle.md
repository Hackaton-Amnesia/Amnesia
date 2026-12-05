# Plan 4 — ClickHouse à l'échelle (15 points)

> Critère : *le SQL fait le gros du travail, beaucoup de séries, prévisions conservées.*
> Fait le 5 déc. sur `main` (6a2e520). Plan seulement : aucun code modifié, rien écrit dans ClickHouse.
> Estimation actuelle (`docs/ETAT-DES-LIEUX.md:12`) : 11–13. Cible : 14–15.

## 0. Constat en une minute

**Combien de séries sont prévues par exécution aujourd'hui ?**

| Paramètre | Valeur | Où |
|---|---|---|
| `top_n` (produits par État × catégorie) | 50, réglable par `HACK_TOP_N` | `src/hack/api/ports.py:127`, défaut aussi `src/hack/forecast/run.py:202`, `src/hack/data/series.py:19` |
| `batch_size` (séries par appel Timestral) | 16, **pas réglable depuis l'API** (`real_forecast` ne le passe pas) | `src/hack/forecast/run.py:205`, `src/hack/api/ports.py:128` |
| Historique lu par série | tout depuis 1970 (`history_days=None`) | `src/hack/data/series.py:48` |
| Appareil | `TIMESTRAL_DEVICE=cpu` par défaut ; GPU possible depuis #30 (`to_numpy`) | `src/hack/config.py:22`, `src/hack/forecast/model.py:14-27` |

Calcul : 50 produits × 3 catégories = 150 produits par État, × magasins de l'État (CA 4, TX 3, WI 3) = **600 + 450 + 450 = 1 500 séries quotidiennes**, soit **4,9 % des 30 490** (le chiffre est déjà dans `AGENTS.md:42`). La chaîne fait **trois passes Timestral** (`run.py:225-281`) : 1 500 en direct à 28 jours, ~1 500 en backtest, 1 500 en hebdomadaire à 13 semaines → environ **4 500 prévisions, ~282 appels de 16 séries**.

Lignes écrites par exécution (N = 1 500) :

| Table | Lignes par série | Total N = 1 500 | Total N = 30 490 |
|---|---|---|---|
| `forecasts` | 36 (28 + préfixes 1 et 7) + 28 backtest + 13 hebdo = 77 | ~115 500 | ~2,35 M |
| `pred_<magasin>_h<horizon>` (40 tables) | 36 + 13 = 49 | ~73 500 | ~1,49 M |
| `backtests` | 2 (Timestral + naïf) | ~3 000 | ~61 000 |
| `signals` | 1 | 1 500 | 30 490 |

**Ce qui est déjà en SQL** : sélection et classement des séries (`LIMIT BY`, `series.py:63-89`), semaines finissant à `as_of` (`series.py:100-113`), stock simulé (`inventory.py:114-141`), vues rayon × magasin (`sql/data.sql:35-74`), vues nationales en moteur Merge (`scripts/stores/build_store_dbs.py:204-208`).

**Ce qui est encore en Python alors que le SQL le ferait mieux** : signaux besoin/excédent et jours avant rupture (`run.py:149-187`), scores de backtest (`run.py:96-146`), découpage par série (`run.py:32-51`, `groupby` pandas), covariables calendrier série par série (`calendar.py:101-143`), agrégats magasin / rayon en trois requêtes séparées (`api/kpis.py:226-253`).

**Ce que le jury ne voit pas** : la frise n'affiche du SQL que si le résumé de l'étape commence par `SELECT` (`web/src/components/agents/format.ts:91-96`). En mode réel, le résumé est `run_id=…, as_of=…, n_series_daily=…` (`ports.py:235-240`, posé par `engine.py:183`) : **le SQL n'apparaît qu'en mode démonstration** (`web/src/lib/mock.ts:564-571`).

**Écart avec l'état des lieux** : `ETAT-DES-LIEUX.md:50` annonce « 10 bases magasin + siège ». Elles ne sont **pas créées sur le service Cloud « Amnesia »** (le script refuse sans `STORES_ALLOW_REMOTE=1`, `build_store_dbs.py:148-158`). Et même créées, l'API ne les lit que si la chaîne de prévision est un bouchon (`api/app.py:34-37`).

---

## Vérifications en lecture seule, avant tout (5 min, n'importe qui)

```sql
-- Volumes et période (59,2 M = 30 490 séries × 1 941 jours, table dense)
SELECT count(), uniqExact(id), min(date), max(date) FROM hackathon.m5_sales;
SELECT count() FROM hackathon.m5_prices;
SELECT count(), uniqExact(series_id) FROM hackathon.raw_series WHERE source = 'm5';
-- Clés de tri réelles (déterminent ce qui est rapide)
SHOW CREATE TABLE hackathon.m5_sales;
SHOW CREATE TABLE hackathon.raw_series;
-- Place et compression de chaque table (servira aussi à la démo, §G)
SELECT table, sum(rows) AS rows,
       formatReadableSize(sum(data_compressed_bytes))   AS on_disk,
       formatReadableSize(sum(data_uncompressed_bytes)) AS raw,
       round(sum(data_uncompressed_bytes) / sum(data_compressed_bytes), 1) AS ratio
FROM system.parts WHERE active AND database = 'hackathon'
GROUP BY table ORDER BY sum(data_compressed_bytes) DESC;
-- Les bases magasin n'existent pas encore : la liste doit être vide
SELECT name FROM system.databases WHERE name = 'hq' OR startsWith(name, 'store_');
```

Si `raw_series` ne contient pas les 30 490 séries (chargement partiel avec `N=`), monter `top_n` ne servira à rien : recharger d'abord (`make data-load`, copie SQL depuis `m5_sales`, `m5.py:81-95`).

---

## A. Montrer le SQL et ses chiffres dans la démo

**Manque**
- Le résumé réel de l'étape `forecast` n'est pas du SQL : `ports.py:235-240`, `engine.py:172-183`. La frise sait déjà l'afficher (`agent-timeline.tsx:279-421`).
- `forecast.run` ne renvoie ni la requête ni ses chiffres : `run.py:283-294`. `forecast_s` ne mesure que la passe directe quotidienne (`run.py:226-239`).
- Aucune requête n'est étiquetée : impossible de retrouver dans `system.query_log` (journal des requêtes du serveur) ce qu'une exécution a coûté.

**Solution**
1. Étiqueter chaque requête de la chaîne avec le réglage `log_comment` (texte libre recopié dans `query_log`) : `db.client().query_df(sql, parameters=…, settings={"log_comment": f"amnesia:{run_id}:select_series"})`. Même chose pour les insertions (`db.insert_rows`, `db.py:66-70`) et `build_inventory`.
2. `select_series` garde son texte SQL dans `df.attrs["sql"]` ; `run()` le renvoie dans `result["sql"]` avec `n_series_daily`, `forecast_s`, `elapsed_s`.
3. Après la chaîne, une requête lit le coût réel dans `query_log` :

```sql
-- Sur ClickHouse Cloud, query_log est par réplique : clusterAllReplicas.
-- Le journal est vidé toutes les ~7 s : SYSTEM FLUSH LOGS avant, ou relire 10 s plus tard.
SELECT splitByChar(':', log_comment)[3]          AS step,
       count()                                    AS queries,
       sum(read_rows)                             AS rows_read,
       formatReadableSize(sum(read_bytes))        AS bytes_read,
       sum(written_rows)                          AS rows_written,
       round(sum(query_duration_ms) / 1000, 2)    AS seconds,
       formatReadableSize(max(memory_usage))      AS peak_memory
FROM clusterAllReplicas('default', system.query_log)
WHERE event_date >= yesterday()
  AND type = 'QueryFinish'
  AND startsWith(log_comment, concat('amnesia:', {run_id:String}, ':'))
GROUP BY step
ORDER BY seconds DESC;
```

4. `_summary` (`ports.py:235`) produit `"<SQL de select_series> — 1 500 séries prévues en 42 s (Timestral 209M, GPU) · 2,9 M lignes lues en 0,8 s · 189 000 lignes écrites"`. Le séparateur ` — ` est celui que `splitSql` attend (`format.ts:93`).

**Responsable** : lot forecast (étiquettes, `result["sql"]`) + lot api (`_summary`, lecture `query_log`). Coordination par commentaire de ticket (règle 4 de `CLAUDE.md`).
**Effort** : 20 min (version courte) ; 60 min (complète).
**Impact jury** : fort. C'est l'étape 2 de `demo/SCRIPT.md:10` (« requête SQL visible ») et la preuve chiffrée « le SQL fait le travail ».
**Risques** : requête longue (~40 lignes) dans la frise → elle se replie déjà (bouton SQL). `query_log` en retard de quelques secondes → afficher d'abord les chiffres Python, compléter à la relecture. Droits `SYSTEM FLUSH LOGS` peut-être refusés → attendre 10 s.

- **Version 20 minutes** : `result["sql"]` + `_summary` qui commence par le SQL et finit par « N séries en X s ». Pas de `query_log`.
- **Version complète** : trois étapes dans la frise (`sql_select`, `timestral`, `signals_sql`) au lieu d'une (`engine.py:172`), chacune avec ses lignes lues / écrites et sa durée tirées de `query_log` ; même tableau posé en métadonnée sur la trace Langfuse.

---

## B. Passer de 1 500 à des milliers de séries

**Manque**
- `top_n=50` figé dans l'environnement par défaut (`ports.py:127`) ; `batch_size=16` non exposé (`ports.py:128`, `run.py:205`).
- Historique complet (~1 913 jours) tiré en format long dans pandas (`series.py:48`, `series.py:115`) puis redécoupé par `groupby` (`run.py:32-51`) : à 30 490 séries, ~58 M lignes en mémoire Python, intenable.
- Covariables calculées série par série (`calendar.py:128-142`) alors qu'elles sont identiques pour toutes les séries d'un État à dates égales.
- Insertions ligne à ligne en dictionnaires (`batch.py:86-142`, `db.py:66-70`), une insertion par lot de 16 séries et par table `pred_*` (`stores.py:62-75`) : à 30 490 séries, ~2 000 petites insertions → risque « too many parts » (trop de fragments à fusionner, ClickHouse ralentit puis refuse les insertions).
- Backtest sur toutes les séries : une passe Timestral entière de plus.
- Aucun débit mesuré dans le dépôt (le critère de `docs/LOTS.md` « durée d'une prévision de 28 jours sur 100 séries » n'a pas de chiffre collé).

**Solution**

Séries par exécution selon `top_n` (le SQL plafonne par catégorie : FOODS 1 437, HOUSEHOLD 1 047, HOBBIES 565 produits) :

| `top_n` | Séries quotidiennes | Part des 30 490 |
|---|---|---|
| 50 | 1 500 | 4,9 % |
| 200 | 6 000 | 19,7 % |
| 500 | 15 000 | 49,2 % |
| ≥ 1 437 | 30 490 | 100 % |

1. **Mesurer d'abord** : `forecast.run(..., top_n=10, batch_size=256)` sur GPU, lire `n_series_daily / forecast_s` = débit D (séries/s). Durée d'une exécution ≈ (2 N + taille de l'échantillon de backtest) / D. Choisir `top_n` pour que la chaîne tienne en moins de 2 min pendant la démo (ou tourner en avance et rejouer l'exécution stockée).
2. **Réglages** : `HACK_BATCH_SIZE` lu dans `real_forecast` (256–1 024 sur GPU), `TIMESTRAL_DEVICE=cuda`, `history_days=1000` (le banc d'essai de `reports/augment-summary.md` utilise 1 000 jours de contexte).
3. **Le SQL renvoie une ligne par série avec ses tableaux**, au lieu du format long :

```sql
-- Une ligne par série : 30 490 lignes au lieu de ~30 M. Lue en Arrow, la matrice
-- (séries × jours) se reconstruit par reshape, sans groupby pandas.
SELECT m.series_id, m.state_id, m.store_id, m.cat_id, m.dept_id, m.item_id,
       arrayMap(p -> p.1, arraySort(groupArray((toDate(r.ts), r.value)))) AS days,
       arrayMap(p -> p.2, arraySort(groupArray((toDate(r.ts), r.value)))) AS values
FROM (
    SELECT series_id, ts, argMax(value, ingested_at) AS value   -- dédoublonnage sans FINAL
    FROM hackathon.raw_series
    WHERE source = 'm5'
      AND ts >= {lo:DateTime64(3, 'UTC')} AND ts < {hi:DateTime64(3, 'UTC')}
    GROUP BY series_id, ts
) AS r
INNER JOIN (SELECT * FROM hackathon.series_meta FINAL WHERE level = 'item') AS m USING series_id
WHERE (m.state_id, m.item_id) IN ( /* classement LIMIT BY actuel, series.py:72-86 */ )
GROUP BY m.series_id, m.state_id, m.store_id, m.cat_id, m.dept_id, m.item_id;
```

4. **Backtest sur un échantillon fixe** (`cityHash64(series_id) % 20 = 0`, ~5 %, au moins 1 500 séries) : la passe la plus chère disparaît presque, le score reste représentatif. Le dire à l'écran.
5. **Covariables** : calculer une fois par (État, dernière date, longueur) et recopier.
6. **Insertions en colonnes** : accumuler les tableaux numpy puis `client.insert(table, data=cols, column_names=…, column_oriented=True)` par tranche de 100 000 lignes ; ou `settings={"async_insert": 1, "wait_for_async_insert": 1}` pour que le serveur regroupe.
7. **À l'écran** : « 6 000 séries prévues sur 30 490 en X s (Timestral-209M, GPU) ». Le compteur existe déjà côté données (`n_series_daily`).

**Responsable** : lot forecast (1–6), lot web (7). Le GPU : la personne qui a fait #30.
**Effort** : 30 min (version courte) ; 2 h (complète).
**Impact jury** : fort. « Beaucoup de séries » est un tiers du critère, et le track demande chaque produit de chaque magasin.
**Risques** : mémoire GPU avec des lots de 1 024 séries × 1 000 jours × 3 canaux (redescendre à 256 si erreur) ; durée de la démo (préparer l'exécution à l'avance) ; à 30 490 séries, le backtest complet est trop long : échantillonner ; davantage de séries « pas fiables » (produits peu vendus, demande intermittente) — c'est honnête, le montrer.

- **Version 20 minutes** : `HACK_TOP_N=200`, `HACK_BATCH_SIZE` câblé, `history_days=1000`, GPU ; une exécution de 6 000 séries lancée avant la démo ; le chiffre affiché.
- **Version complète** : tableaux par série en Arrow, backtest échantillonné, covariables en cache, insertions en colonnes, puis 30 490 séries.

---

## C. Signaux (et backtest) calculés en SQL

**Manque** : `_inventory` charge tout le stock dans un dictionnaire Python (`run.py:73-86`) ; `_signals` additionne les médianes, calcule l'écart, le type et les jours avant rupture en boucle (`run.py:149-187`, `signals.py:39-57`). Les scores de backtest sont en numpy (`run.py:96-146`, `backtest.py:11-38`).

**Solution** : une seule instruction `INSERT … SELECT` remplace `_signals`. `arrayCumSum` (somme cumulée d'un tableau) et `arrayFirstIndex` donnent le premier jour où la demande cumulée dépasse le stock, exactement comme `days_to_stockout` (`signals.py:48-57`).

```sql
INSERT INTO hackathon.signals
    (run_id, state_id, store_id, cat_id, item_id, series_id, horizon_days,
     demand_median, demand_q90, on_hand, gap_median, gap_q90, kind,
     days_to_stockout, reliability, forecast_id)
SELECT
    f.run_id, m.state_id, m.store_id, m.cat_id, m.item_id, f.series_id, 28,
    arraySum(f.med)                     AS demand_median,
    arraySum(f.q90)                     AS demand_q90,
    ifNull(i.on_hand, 0)                AS stock,
    stock - demand_median               AS gap_median,
    stock - demand_q90                  AS gap_q90,
    multiIf(gap_median < 0, 'need', gap_median > 0, 'surplus', 'ok') AS kind,
    if(stock <= 0, toUInt16(0),
       nullIf(toUInt16(arrayFirstIndex(c -> c > stock,
                                       arrayCumSum(arrayMap(x -> greatest(x, 0), f.med)))), 0))
                                        AS days_to_stockout,   -- NULL : pas de rupture sur 28 j
    ifNull(b.reliability, 'unreliable') AS reliability,
    f.forecast_id
FROM (
    SELECT run_id, series_id, forecast_id,
           arrayMap(p -> p.2, arraySort(groupArray((step, median)))) AS med,
           arrayMap(p -> p.2, arraySort(groupArray(
               (step, quantiles[indexOf(quantile_levels, toFloat32(0.9))])))) AS q90
    FROM hackathon.forecasts
    WHERE run_id = {run_id:String} AND purpose = 'live'
    GROUP BY run_id, series_id, forecast_id
    HAVING count() = 28              -- écarte les préfixes 1 et 7 jours (même série, autre forecast_id)
) AS f
INNER JOIN (SELECT * FROM hackathon.series_meta FINAL WHERE level = 'item') AS m USING series_id
LEFT JOIN (
    SELECT store_id, item_id, on_hand FROM hackathon.inventory FINAL
    WHERE as_of = {as_of:Date} AND source = 'synthetic'
) AS i ON i.store_id = m.store_id AND i.item_id = m.item_id
LEFT JOIN (
    SELECT series_id,
           multiIf(mase < 1 AND coverage_80 BETWEEN 0.7 AND 0.9, 'reliable',
                   mase < 1 OR  coverage_80 BETWEEN 0.7 AND 0.9, 'watch', 'unreliable') AS reliability
    FROM hackathon.backtests
    WHERE run_id = {run_id:String} AND model_name != 'seasonal_naive'
) AS b USING series_id
SETTINGS join_use_nulls = 1;
```

Backtest recalculé en SQL (contrôle croisé du numpy, mêmes formules que `backtest.py:19-37`) :

```sql
WITH bt AS (
    SELECT f.series_id AS series_id, f.median AS median, f.quantile_levels AS lv, f.quantiles AS qs,
           f.quantiles[indexOf(f.quantile_levels, toFloat32(0.1))] AS q10,
           f.quantiles[indexOf(f.quantile_levels, toFloat32(0.9))] AS q90,
           a.value AS y
    FROM hackathon.forecasts AS f
    INNER JOIN (SELECT series_id, ts, argMax(value, ingested_at) AS value
                FROM hackathon.raw_series WHERE source = 'm5' GROUP BY series_id, ts) AS a
        ON a.series_id = f.series_id AND a.ts = f.ts
    WHERE f.run_id = {run_id:String} AND f.purpose = 'backtest'
),
scale AS (   -- dénominateur du MASE : moyenne de |y_t − y_{t−7}| sur le contexte
    SELECT series_id, avg(abs(value - prev7)) AS s
    FROM (
        SELECT series_id, value, row_number() OVER w AS rn,
               lagInFrame(value, 7) OVER (PARTITION BY series_id ORDER BY ts
                                          ROWS BETWEEN 7 PRECEDING AND CURRENT ROW) AS prev7
        FROM hackathon.raw_series
        WHERE source = 'm5' AND series_id IN (SELECT series_id FROM bt)
          AND ts < {cutoff:DateTime64(3, 'UTC')}
        WINDOW w AS (PARTITION BY series_id ORDER BY ts)
    ) WHERE rn > 7 GROUP BY series_id
)
SELECT series_id,
       avg(abs(y - median))                       AS mae,
       avg(abs(y - median)) / any(scale.s)        AS mase,
       avg(y >= q10 AND y <= q90)                 AS coverage_80,
       2 * sum(arraySum(arrayMap((q, l) -> if(y >= q, l * (y - q), (1 - l) * (q - y)), qs, lv)))
         / (length(any(lv)) * sum(abs(y)))        AS wql
FROM bt LEFT JOIN scale USING series_id
GROUP BY series_id;
```

**Responsable** : lot forecast.
**Effort** : 25 min (signaux) ; +30 min (backtest SQL en contrôle croisé).
**Impact jury** : fort. « Timestral prévoit, le SQL compare au stock » est la phrase du script de démo (`demo/SCRIPT.md:10`) ; aujourd'hui c'est Python qui compare.
**Risques** : la règle de fiabilité vit dans le code (`signals.py:22-30`, `AGENTS.md` §4) : la recopier en SQL crée deux sources de vérité → garder Python comme référence et vérifier l'égalité en test (`tests/test_forecast.py`). Comparaison flottante `indexOf(quantile_levels, toFloat32(0.9))` : vérifier qu'elle trouve le niveau (sinon `arrayFirstIndex(l -> abs(l - 0.9) < 1e-6, …)`).

- **Version 20 minutes** : l'`INSERT … SELECT` des signaux remplace `_signals` ; un test compare les deux sur l'exécution de test existante.
- **Version complète** : backtest en SQL aussi, écrit dans `backtests` ; Python ne fait plus que l'appel Timestral.

---

## D. Agrégation hiérarchique produit → rayon → magasin → État → national

**Manque** : `SignalsKpis` envoie trois requêtes séparées pour magasin, rayon et produit (`api/kpis.py:226-253`) ; aucune vue nationale des prévisions ; la vue `series_dept_store` refait la jointure sur toutes les ventes à chaque lecture (`sql/data.sql:35-47`).

**Solution** : `GROUPING SETS` (plusieurs niveaux de regroupement calculés en une seule lecture de la table) et `ROLLUP` (tous les niveaux d'une hiérarchie, du plus fin au total).

```sql
-- Tous les niveaux en une requête. grouping(x) = 0 quand x fait partie du niveau
-- (comportement standard, réglage force_grouping_standard_compatibility = 1 par défaut).
SELECT
    multiIf(grouping(dept_id) = 0,  'rayon',
            grouping(store_id) = 0, 'magasin',
            grouping(state_id) = 0, 'État', 'national') AS niveau,
    state_id, store_id, dept_id,
    count()                         AS n_series,
    sum(on_hand)                    AS on_hand,
    sum(demand_median)              AS demand_median,
    sum(demand_q90)                 AS demand_q90_borne_haute,   -- somme de q90 ≠ q90 de la somme
    sum(gap_median)                 AS gap_median,
    countIf(kind = 'need')          AS n_besoins,
    countIf(kind = 'surplus')       AS n_excedents,
    min(days_to_stockout)           AS premiere_rupture
FROM (
    SELECT *, arrayStringConcat(arraySlice(splitByChar('_', item_id), 1, 2), '_') AS dept_id
    FROM hackathon.signals
    WHERE run_id = {run_id:String} AND horizon_days = 28
)
GROUP BY GROUPING SETS ((state_id, store_id, dept_id), (state_id, store_id), (state_id), ())
ORDER BY niveau, state_id, store_id, dept_id;
```

```sql
-- Démonstration de volume : les 59,2 M lignes de ventes et le chiffre d'affaires (prix M5),
-- tous les niveaux en une passe. Sert aussi le KPI d'impact en $ du critère 5.
SELECT substring(s.store_id, 1, 2) AS state_id, s.store_id, s.cat_id, s.dept_id,
       sum(s.sales)                      AS units,
       round(sum(s.sales * p.sell_price)) AS revenue_usd
FROM hackathon.m5_sales AS s
INNER JOIN hackathon.m5_calendar AS c ON c.date = s.date
LEFT JOIN hackathon.m5_prices AS p
       ON p.store_id = s.store_id AND p.item_id = s.item_id AND p.wm_yr_wk = c.wm_yr_wk
WHERE s.date > toDate({as_of:Date}) - 28 AND s.date <= {as_of:Date}
GROUP BY ROLLUP(state_id, s.store_id, s.cat_id, s.dept_id);
```

**Responsable** : lot api (`SignalsKpis` en une requête, mise en cache par exécution) ; lot data (requête de volume).
**Effort** : 20 min (version courte) ; 45 min (complète).
**Impact jury** : moyen à fort : c'est l'exemple d'école du « SQL qui travaille », visible si la requête est montrée.
**Risques** : additionner des q90 surestime la q90 du total (les erreurs ne sont pas parfaitement corrélées) → l'étiqueter « borne haute » ; ne pas présenter une fausse précision. `grouping()` : vérifier le sens sur un petit cas avant d'afficher.

- **Version 20 minutes** : la requête `GROUPING SETS` sert `stores()` et `depts()` depuis un seul résultat en cache ; la requête `ROLLUP` sur 59,2 M lignes est jouée une fois et son temps (`query_log`) cité.
- **Version complète** : niveau national dans l'interface ; prévisions agrégées par rayon depuis la table de §F ; cohérence hiérarchique annoncée honnêtement (somme des médianes, pas de réconciliation).

---

## E. Features glissantes et tri des séries en SQL (fonctions de fenêtre)

**Manque** : le choix des séries ne regarde que les meilleures ventes des 28 derniers jours (`series.py:72-86`). Aucune feature (moyenne mobile, accélération, intermittence) n'est calculée, ni en SQL ni ailleurs. `AGENTS.md:38` propose un plan du superviseur fondé sur « un tableau agrégé en SQL » qui n'existe pas.

**Solution** : un profil par série calculé en SQL, puis un tri « à risque » qui complète les meilleures ventes. Les fonctions de fenêtre (`OVER (PARTITION BY … ORDER BY …)`, calcul ligne par ligne sur une fenêtre glissante) donnent les features quotidiennes.

```sql
-- Features quotidiennes par série (fenêtre glissante), 120 jours avant as_of
SELECT id AS series_id, date, sales,
       avg(sales)       OVER w7   AS ma7,
       avg(sales)       OVER w28  AS ma28,
       stddevPop(sales) OVER w28  AS sd28,
       sales - lagInFrame(sales, 7) OVER w8 AS diff7
FROM hackathon.m5_sales
WHERE date > toDate({as_of:Date}) - 120 AND date <= {as_of:Date}
WINDOW w7  AS (PARTITION BY id ORDER BY date ROWS BETWEEN 6 PRECEDING AND CURRENT ROW),
       w28 AS (PARTITION BY id ORDER BY date ROWS BETWEEN 27 PRECEDING AND CURRENT ROW),
       w8  AS (PARTITION BY id ORDER BY date ROWS BETWEEN 7 PRECEDING AND CURRENT ROW);
```

```sql
-- Tri des 30 490 séries : couverture du stock, accélération, intermittence
WITH toDate({as_of:Date}) AS d
SELECT s.id AS series_id, s.store_id, s.item_id, s.cat_id,
       avgIf(s.sales, s.date > d - 7)               AS ma7,
       avgIf(s.sales, s.date > d - 28)              AS ma28,
       ma7 / nullIf(ma28, 0)                        AS acceleration,   -- > 1,3 : la demande s'emballe
       countIf(s.sales = 0) / count()               AS part_jours_sans_vente,
       any(i.on_hand) / greatest(ma28, 0.1)         AS jours_de_couverture
FROM hackathon.m5_sales AS s
LEFT JOIN (SELECT store_id, item_id, on_hand FROM hackathon.inventory FINAL
           WHERE as_of = {as_of:Date}) AS i
       ON i.store_id = s.store_id AND i.item_id = s.item_id
WHERE s.date > d - 90 AND s.date <= d
GROUP BY s.id, s.store_id, s.item_id, s.cat_id
ORDER BY jours_de_couverture ASC, acceleration DESC
LIMIT {n:UInt32};
```

**Responsable** : lot data (requêtes, fonction `rank_series(as_of, n)`), lot agents (le superviseur lit le tableau pour son plan, si son lot avance).
**Effort** : 30 min (version courte) ; 60 min (complète).
**Impact jury** : moyen. Montre que le SQL décide quoi prévoir, pas seulement qu'il lit.
**Risques** : changer la sélection change le contenu de la démo (autres produits, autres alertes) → ne l'ajouter qu'**en plus** des meilleures ventes (union), pas à la place ; `m5_sales` peut ne pas être trié par date (voir `SHOW CREATE`), la requête lit alors toute la table — acceptable (une seule passe), mais à mesurer.

- **Version 20 minutes** : la requête de tri, jouée et affichée (combien de séries ont moins de 7 jours de couverture), sans changer la chaîne.
- **Version complète** : `select_series` prend l'union « meilleures ventes ∪ à risque » ; le tableau sert d'entrée au plan du superviseur.

---

## F. Vues matérialisées pour les agrégats quotidiens

**Manque** : `series_dept_store` et `series_dept_store_weekly` sont des vues simples (recalculées à chaque lecture, jointure sur toutes les ventes, et **sans dédoublonnage** de `raw_series`, `sql/data.sql:35-74`) ; aucune vue matérialisée (table remplie automatiquement à chaque insertion dans la table source) sur les prévisions.

**Point d'attention** : dans `forecasts`, les préfixes 1 et 7 jours sont recopiés sous un autre `forecast_id` (`batch.py:81-99`) ; additionner `forecasts` par date **compte deux ou trois fois** les 7 premiers jours. Il faut une colonne qui dise la longueur (`horizon_steps`) avant toute agrégation.

**Solution**

```sql
-- 1. Ventes rayon × magasin × jour, figées en table (m5_sales ne change plus)
CREATE TABLE hackathon.sales_dept_store_daily
(
    dept_id LowCardinality(String), store_id LowCardinality(String),
    state_id LowCardinality(String), date Date, units UInt64
)
ENGINE = SummingMergeTree
PARTITION BY toYear(date)
ORDER BY (store_id, dept_id, date);

-- Vue matérialisée : les ventes ajoutées plus tard (held-out du jury, #25) s'agrègent seules
CREATE MATERIALIZED VIEW hackathon.mv_sales_dept_store_daily TO hackathon.sales_dept_store_daily AS
SELECT dept_id, store_id, substring(store_id, 1, 2) AS state_id, date, toUInt64(sales) AS units
FROM hackathon.m5_sales;

-- Remplissage initial, une fois (une vue matérialisée ne voit que les nouvelles insertions)
INSERT INTO hackathon.sales_dept_store_daily
SELECT dept_id, store_id, substring(store_id, 1, 2), date, sum(sales) FROM hackathon.m5_sales
GROUP BY dept_id, store_id, date;

-- 2. Prévisions agrégées rayon × magasin × jour, par exécution
ALTER TABLE hackathon.forecasts ADD COLUMN IF NOT EXISTS horizon_steps UInt16 DEFAULT 0;

CREATE TABLE hackathon.forecast_dept_daily
(
    run_id String, purpose LowCardinality(String),
    store_id LowCardinality(String), dept_id LowCardinality(String), ts Date,
    n_series UInt64, median Float64
)
ENGINE = SummingMergeTree
ORDER BY (run_id, purpose, store_id, dept_id, ts);

CREATE MATERIALIZED VIEW hackathon.mv_forecast_dept_daily TO hackathon.forecast_dept_daily AS
SELECT run_id, purpose,
       concat(splitByChar('_', series_id)[4], '_', splitByChar('_', series_id)[5]) AS store_id,
       concat(splitByChar('_', series_id)[1], '_', splitByChar('_', series_id)[2]) AS dept_id,
       toDate(ts) AS ts, toUInt64(1) AS n_series, median
FROM hackathon.forecasts
WHERE horizon_steps = 28;     -- uniquement les prévisions complètes, pas les préfixes
```

Lecture : `SELECT … FROM hackathon.sales_dept_store_daily` (≈ 70 séries × 1 941 jours = 136 000 lignes) au lieu d'une jointure sur 59 M lignes.

**Responsable** : lot data (ventes), lot forecast (`horizon_steps` écrit par `batch.py`, vue des prévisions).
**Effort** : 20 min (version courte) ; 50 min (complète).
**Impact jury** : moyen ; le chiffre « 136 000 lignes lues au lieu de 59 M » se montre bien à côté de §A.
**Risques** : une vue matérialisée ne s'applique qu'aux insertions futures (d'où le remplissage initial) ; `SummingMergeTree` ne fusionne qu'à terme : toujours lire avec `sum()`/`GROUP BY`. Écrire dans ClickHouse Cloud : à faire par une seule personne, après accord.

- **Version 20 minutes** : la table des ventes rayon × magasin + son remplissage + sa vue matérialisée ; `series_dept_store` relit la table.
- **Version complète** : `horizon_steps` dans `forecasts`, vue matérialisée des prévisions, l'interface lit les agrégats.

---

## G. Conserver les prévisions et backtests : moteurs, tri, partitions, TTL, compression

**Manque**
- `forecasts` : `MergeTree ORDER BY (series_id, made_at, step)`, ni partition, ni codec, ni TTL (`sql/schema.sql:17-36`). L'API la lit par `run_id` + `series_id` (`ports.py:179-185`) : `series_id` est bien en tête, mais `run_id` n'est pas indexé.
- `backtests` : `ORDER BY (series_id, created_at)` (`schema.sql:56-74`) mais lu par `run_id` (`ports.py:139-153`) → lecture de toute la table à chaque exécution.
- `_clear_run` lance **trois mutations `ALTER … DELETE` synchrones** au début de chaque exécution (`run.py:63-70`), alors que l'API crée toujours un `run_id` neuf (`engine.py:114`) : coût qui grandit avec l'historique, pour rien.
- 40 tables `pred_<magasin>_h<horizon>` créées à la volée (`stores.py:11-60`) : beaucoup de petites tables, pas de lecture d'ensemble.
- Personne ne montre ce qui est conservé (lignes, taux de compression).

**Solution**

```sql
-- En place, sans migration (s'applique aux nouveaux fragments, les anciens à la fusion)
ALTER TABLE hackathon.forecasts
    MODIFY COLUMN made_at     DateTime64(3, 'UTC') CODEC(Delta, ZSTD(1)),
    MODIFY COLUMN ts          DateTime64(3, 'UTC') CODEC(Delta, ZSTD(1)),
    MODIFY COLUMN context_end DateTime64(3, 'UTC') CODEC(Delta, ZSTD(1)),
    MODIFY COLUMN median      Float64 CODEC(Gorilla, ZSTD(1)),
    MODIFY COLUMN quantiles   Array(Float64) CODEC(ZSTD(3)),
    ADD INDEX IF NOT EXISTS idx_run run_id TYPE bloom_filter(0.01) GRANULARITY 4;
ALTER TABLE hackathon.forecasts MATERIALIZE INDEX idx_run;

ALTER TABLE hackathon.backtests ADD INDEX IF NOT EXISTS idx_run run_id TYPE bloom_filter(0.01) GRANULARITY 1;
ALTER TABLE hackathon.backtests MATERIALIZE INDEX idx_run;

-- Lecture d'ensemble des 40 tables d'historique par magasin (moteur Merge)
CREATE TABLE hackathon.all_predictions AS hackathon.pred_CA_1_h28
ENGINE = Merge(hackathon, '^pred_');
```

Table cible (version complète, migration par `INSERT … SELECT` puis `EXCHANGE TABLES`, échange atomique de deux tables) :

```sql
CREATE TABLE hackathon.forecasts_v2
(
    forecast_id     UUID,
    run_id          String,
    series_id       LowCardinality(String),
    made_at         DateTime64(3, 'UTC') CODEC(Delta, ZSTD(1)),
    model_name      LowCardinality(String),
    model_size      LowCardinality(String),
    context_end     DateTime64(3, 'UTC') CODEC(Delta, ZSTD(1)),
    context_length  UInt32 CODEC(T64, ZSTD(1)),
    horizon_steps   UInt16,                                  -- 28, 13, 7 ou 1
    step            UInt16 CODEC(Delta, ZSTD(1)),
    ts              DateTime64(3, 'UTC') CODEC(Delta, ZSTD(1)),
    median          Float32 CODEC(Gorilla, ZSTD(1)),
    quantile_levels Array(Float32) CODEC(ZSTD(3)),           -- identique à chaque ligne : ZSTD l'écrase
    quantiles       Array(Float32) CODEC(ZSTD(3)),
    purpose         LowCardinality(String),                  -- live | backtest | holdout | smoke
    trace_id        String CODEC(ZSTD(3)),
    INDEX idx_run run_id TYPE bloom_filter(0.01) GRANULARITY 4
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(made_at)
ORDER BY (purpose, series_id, made_at, horizon_steps, step)
-- On garde tout ce qui compte ; seuls les essais techniques expirent,
-- et les vieux fragments sont recompressés plus fort.
TTL toDateTime(made_at) + INTERVAL 7 DAY DELETE WHERE purpose = 'smoke',
    toDateTime(made_at) + INTERVAL 30 DAY RECOMPRESS CODEC(ZSTD(9));

INSERT INTO hackathon.forecasts_v2
SELECT forecast_id, run_id, series_id, made_at, model_name, model_size, context_end, context_length,
       toUInt16(count() OVER (PARTITION BY forecast_id)) AS horizon_steps,
       step, ts, median, quantile_levels, arrayMap(x -> toFloat32(x), quantiles), purpose, trace_id
FROM hackathon.forecasts;
EXCHANGE TABLES hackathon.forecasts AND hackathon.forecasts_v2;
```

À montrer dans la démo : la requête `system.parts` de la section « Vérifications » (lignes conservées par table, taille sur disque, taux de compression), et le nombre d'exécutions gardées (`SELECT uniqExact(run_id), count() FROM hackathon.forecasts`).

`_clear_run` : ne rien supprimer quand le `run_id` est neuf (une requête `count()` avant), ou passer en suppression légère `DELETE FROM … WHERE run_id = …` (marque les lignes sans réécrire les fragments).

**Responsable** : lot data (DDL, `system.parts`), lot forecast (`_clear_run`, `horizon_steps`), lot api (affichage des chiffres de stockage).
**Effort** : 20 min (version courte) ; 60 min (complète).
**Impact jury** : moyen. « Prévisions conservées » est déjà acquis ; ici on le rend **visible et argumenté** (pourquoi ce tri, ces codecs, ce que coûte un an de prévisions).
**Risques** : `ALTER … MODIFY COLUMN` et `MATERIALIZE INDEX` sont des mutations sur une table partagée : une seule personne, hors démo. La migration `EXCHANGE TABLES` casse le code qui écrit pendant l'échange : à faire hors exécution. `Float32` réduit la précision des quantiles (sans effet sur des ventes unitaires). Ne **jamais** mettre de TTL de suppression sur `live` ou `backtest` : le critère dit « conservées ».

- **Version 20 minutes** : `_clear_run` conditionnel, index `bloom_filter` sur `run_id` des deux tables, table `all_predictions` en Merge, requête `system.parts` affichée.
- **Version complète** : `forecasts_v2` partitionnée, codecs, TTL, `horizon_steps`, puis les 40 tables `pred_*` remplacées par une table `predictions` unique (ou une par base magasin, voir §I).

---

## H. Projections et index de saut

**Manque** : `raw_series` est triée par `(series_id, ts)` (`schema.sql:5-14`). Les requêtes « tous les produits sur les 28 derniers jours » (`window_sales_sql`, `inventory.py:49-60`, utilisée par le classement de `select_series` et par `build_inventory`) filtrent sur `ts` seul : **elles lisent les 59 M lignes**. Un index minmax sur `ts` n'aiderait pas : chaque bloc de 8 192 lignes couvre ~4 séries sur toute la période.

**Solution** : une projection (copie de la table triée autrement, tenue à jour par ClickHouse, choisie automatiquement par l'optimiseur).

```sql
-- ReplacingMergeTree : depuis 24.8, une projection exige ce réglage
ALTER TABLE hackathon.raw_series MODIFY SETTING deduplicate_merge_projection_mode = 'rebuild';
ALTER TABLE hackathon.raw_series ADD PROJECTION p_by_ts (SELECT * ORDER BY ts, series_id);
ALTER TABLE hackathon.raw_series MATERIALIZE PROJECTION p_by_ts SETTINGS mutations_sync = 1;

-- Avant / après : lignes lues par le classement des 28 jours
EXPLAIN indexes = 1
SELECT series_id, sum(value) FROM hackathon.raw_series
WHERE source = 'm5' AND ts >= '2016-03-28' AND ts < '2016-04-25'
GROUP BY series_id;
```

Attendu : ~0,85 M lignes lues (28 jours × 30 490 séries) au lieu de 59 M, à confirmer dans `query_log` (`read_rows`). Chiffre à citer : « le classement lit 70 fois moins de lignes ».

**Responsable** : lot data.
**Effort** : 15 min (+ le temps de matérialisation sur le Cloud, quelques minutes).
**Impact jury** : moyen ; c'est le genre de détail qu'un juge ClickHouse remarque, surtout avec le chiffre avant/après.
**Risques** : double l'espace de `raw_series` ; `FINAL` désactive les projections (le `raw_series AS r FINAL` de `series.py:68` n'en profitera pas — le classement et `build_inventory`, eux, si) ; mutation lourde sur table partagée : une personne, hors démo.

- **Version 20 minutes** : la projection + la mesure avant/après dans `query_log`, chiffre noté pour la démo.
- **Version complète** : remplacer aussi le `FINAL` de `series.py:68` par `argMax` pour profiter de la projection ; index `bloom_filter` sur `run_id` (§G) et `set(3)` sur `signals.kind` si les lectures par type deviennent fréquentes.

---

## I. Créer les bases magasin sur le Cloud, sans risque

**Manque** : les 11 bases (`store_ca_1` … `store_wi_3`, `hq`) n'existent pas sur « Amnesia ». Le script supprime puis recrée (`DROP DATABASE … SYNC`, `build_store_dbs.py:161-172`) et refuse hors `localhost` sans `STORES_ALLOW_REMOTE=1` (`build_store_dbs.py:148-158`). `rbac.sql` n'a jamais tourné sur un serveur (`scripts/stores/README.md:58-63`). Et l'API ne lit ces bases que si la prévision est un bouchon (`api/app.py:34-37`) : une fois la chaîne réelle branchée, **personne ne les lit**.

**Solution (procédure)**
1. **Lecture seule d'abord** : la liste `system.databases` doit être vide pour `hq` et `store_*` (sinon le `DROP` détruirait quelque chose) ; `m5_sales` = 59 181 090 lignes (dense, sinon l'assertion de `build_store_dbs.py:248` échoue) ; `m5_prices` et `m5_calendar` présentes ; `SHOW GRANTS` montre `CREATE DATABASE`.
2. **Accord de l'équipe** sur le canal (le README l'exige, `README.md:70`), une seule personne lance, depuis la machine au meilleur débit montant (le stock simulé, ~50 M lignes au total, part du poste en Arrow, `build_store_dbs.py:349-352` ; les ventes, elles, sont copiées côté serveur par `INSERT … SELECT`, `build_store_dbs.py:387-395`) :
   `STORES_ALLOW_REMOTE=1 uv run python scripts/stores/build_store_dbs.py`
   Désactiver la mise en veille du service Cloud pendant l'opération. Durée : ~30 s en local selon le README ; sur le Cloud, compter plusieurs minutes (estimation, dépend du réseau).
3. `uv run python scripts/stores/sanity_checks.py` (lecture seule : volumes, total = `m5_sales`, identité de stock).
4. Rôles : `clickhouse client --secure … --multiquery < scripts/stores/rbac.sql` (sur le Cloud, l'utilisateur `default` gère les accès, `README.md:71`), puis `rbac_check.py` pour la démonstration autorisé / refusé.
5. **Faire servir les bases** : `_inventory` (`run.py:73-86`) lit `hq.v_inventory` à `as_of` quand elle existe :
   ```sql
   SELECT store_id, item_id, on_hand, on_order
   FROM hq.v_inventory
   WHERE date = {as_of:Date};
   ```
   La vue `hq.v_inventory` fédère les 10 bases par le moteur Merge : une requête, dix systèmes magasin.
6. Corriger `ETAT-DES-LIEUX.md:50` une fois fait.

**Responsable** : lot data (la personne de PR #18), avec l'accord de l'équipe.
**Effort** : 25 min dont ~15 d'attente (étapes 1–4) ; +20 min pour l'étape 5.
**Impact jury** : moyen. Rend vraie une affirmation de l'état des lieux ; illustre « une base par magasin, une vue nationale » et les droits minimaux par agent.
**Risques** : `rbac_check.py` crée 4 utilisateurs (`CREATE USER OR REPLACE`, mot de passe aléatoire jamais affiché) et ne les supprime pas → les supprimer après (`DROP USER u_…`) ; le Cloud peut refuser un mot de passe trop simple (`token_urlsafe` n'a pas toujours de caractère spécial) ; l'étape 5 change le stock donc les signaux : rejouer la démo et vérifier qu'il reste des besoins **et** des excédents (le stock simulé de `hackathon.inventory` a été réglé pour ça, `inventory.py:17-21`, pas celui des bases magasin).

- **Version 20 minutes** : étapes 1 à 3, et la requête fédérée `hq.v_inventory` montrée telle quelle.
- **Version complète** : étapes 4 et 5 ; les prévisions par magasin écrites dans `store_xx.predictions` au lieu des 40 tables `pred_*` (une base = un magasin, jusqu'au bout), `hq.all_predictions` en Merge.

---

## Ce qu'on dit au jury (30 secondes)

« Le SQL trie les 30 490 séries et choisit N en X ms. Timestral prévoit N séries en Y s sur GPU. Le SQL compare la demande au stock et écrit les besoins et excédents ; les agrégats rayon, magasin, État sortent d'une seule requête `GROUPING SETS`. Tout est gardé : Z lignes de prévisions et de backtests, compressées W fois, relisibles exécution par exécution. » Les X, Y, Z, W viennent de `query_log` et `system.parts`, jamais inventés.

---

## Priorités pour les ~2 h restantes

Travail en parallèle par lot. Les écritures dans ClickHouse Cloud (§F, G, H, I) : **une seule personne, annoncées sur le canal, jamais pendant une exécution de démo**. Gel à T − 30 min pour rejouer `demo/SCRIPT.md`.

| # | Action (version) | Qui | Min | Pourquoi d'abord |
|---|---|---|---|---|
| 1 | **A** — le vrai SQL de `select_series` et « N séries en X s » dans la frise (20 min) | lot forecast + lot api | 25 | Étape 2 du script de démo ; aujourd'hui seul le mode démonstration affiche du SQL |
| 2 | **B** — `HACK_BATCH_SIZE`, `history_days=1000`, GPU, `top_n=200` → 6 000 séries ; débit mesuré ; « 6 000 / 30 490 » à l'écran (20 min) | lot forecast (+ lot web pour l'affichage) | 35 | Un tiers du critère ; 4,9 % des séries aujourd'hui |
| 3 | **I** — bases magasin sur le Cloud, étapes 1–3 (20 min) | lot data | 25 (15 d'attente) | L'état des lieux l'annonce déjà ; une lecture fédérée à montrer |
| 4 | **C** — signaux en `INSERT … SELECT` à la place de `_signals` (20 min) | lot forecast | 25 | « Le SQL compare au stock » devient vrai |
| 5 | **G** — `_clear_run` conditionnel, `bloom_filter` sur `run_id`, `all_predictions`, chiffres `system.parts` (20 min) | lot data + lot forecast | 20 | Prévisions conservées, visibles et chiffrées ; supprime trois mutations par exécution |
| 6 | **A** complète — lignes lues / écrites par étape depuis `query_log` | lot api | 25 | La preuve chiffrée du « SQL qui travaille » |
| 7 | **D** — `GROUPING SETS` pour les KPI, `ROLLUP` sur 59,2 M lignes mesuré (20 min) | lot api + lot data | 20 | Exemple d'école, réutilisable pour le KPI d'impact (critère 5) |
| 8 | **H** — projection `ts` sur `raw_series`, avant / après | lot data | 15 | Chiffre « 70× moins de lignes lues », si le temps le permet |
| 9 | **F** — table + vue matérialisée rayon × magasin × jour (20 min) | lot data | 20 | Si le temps le permet |
| — | **E**, `forecasts_v2`, backtest en SQL, insertions en colonnes, 30 490 séries | — | — | Après le rendu, ou si une personne se libère tôt |

Total des lignes 1–5 : ~130 min de travail réparties sur trois ou quatre personnes, soit environ 45 min d'horloge ; les lignes 6–9 remplissent le reste avant le gel.
