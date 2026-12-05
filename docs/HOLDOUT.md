# Holdout du jury : la procédure du jour J

Règle 4 : le jury nous note sur des ventes qu'il ne publie qu'au jugement. Trois commandes, dans
cet ordre, **sans toucher au code ni au modèle**. Tout passe par `scripts/holdout.py`
(tables : `sql/holdout.sql`, ticket #25).

On suppose que le holdout est la suite de l'historique : les 28 jours du 2016-05-23 au
2016-06-19, par produit × magasin. **On ne télécharge pas et on ne regarde pas ces jours avant
le jugement.** Nos tables s'arrêtent au 2016-05-22.

## 1. Avant le jugement : la prévision gelée

```bash
export LANGFUSE_TRACING_ENABLED=false
uv run python scripts/holdout.py forecast --run-id holdout-jury --as-of 2016-05-22
```

C'est `hack.forecast.run` tel quel, comme l'API : modèle de `.env` (`TIMESTRAL_MODEL`), `top_n`
50, les trois États. Options : `--states TX`, `--top-n 3` pour un essai court. À lancer **avant**
que le jury publie son fichier : `forecasts.made_at` prouve que la prévision le précède. La
commande refuse un `--run-id` déjà utilisé (elle ne peut donc pas effacer cette preuve) ; elle
écrit aussi le stock simulé du 2016-05-22 (`build_inventory`), comme toute exécution.

## 2. Au jugement : charger le fichier

```bash
uv run python scripts/holdout.py ingest <fichier> --dry-run   # lit et résume, n'écrit rien
uv run python scripts/holdout.py ingest <fichier>
```

Sortie attendue (ici la répétition, voir plus bas) :

```
Forme reconnue : long (une ligne par série et par jour)
  9147 séries, 256116 lignes, 2016-04-25 → 2016-05-22
Écrit dans hackathon.holdout_sales : 256116 lignes.
```

Le fichier va dans `hackathon.holdout_sales`, jamais dans `m5_sales` ni `raw_series`. Par défaut
seuls les jours **après** l'historique (à partir du 2016-05-23) sont gardés : un fichier qui
contient aussi l'historique ne pose pas de problème. Recharger le même fichier ne crée pas de
doublon.

## 3. Noter

```bash
uv run python scripts/holdout.py score --run-id holdout-jury          # --details : chaque série
```

Sortie attendue (répétition : Texas, 27 séries, Timestral-5M) :

```
Holdout — exécution holdout-dryrun-20261205, modèle mistralai/Timestral-5M
  dernier jour vu par le modèle : 2016-04-24 ; jours notés : 2016-04-25 → 2016-05-22
  séries notées : 27 sur 27 prévues ; 756 jours comparés sur 756 prévus
  prévision écrite le 2026-12-05 14:11:40 UTC, avant le chargement du holdout (2026-12-05 14:12:11 UTC)

série                       modèle                       jours    MASE     WQL   couv.      MAE
-----------------------------------------------------------------------------------------------
ENSEMBLE                    mistralai/Timestral-5M         756   1.577   0.289   0.784    6.925
ENSEMBLE                    seasonal_naive                 756   1.957       —       —    8.876

MASE 1.577 contre 1.957 pour le naïf saisonnier 7 jours : mieux que la référence (+19.4 %).
```

La note compare la prévision `live` de 28 jours au holdout, jour par jour et série par série,
avec `hack.backtest.metrics`. La référence est le naïf saisonnier : la dernière semaine avant
`as_of`, répétée. `ENSEMBLE` est la moyenne des séries (même règle que la carte du backtest).
Tout est écrit dans `hackathon.holdout_scores` ; chaque appel ajoute ses lignes :

```sql
SELECT * FROM hackathon.holdout_scores
WHERE run_id = 'holdout-jury' AND series_id = '__all__' ORDER BY scored_at DESC LIMIT 2
```

Seules les séries prévues **et** présentes dans le fichier sont notées ; la ligne « séries
notées : X sur Y » le dit.

## Si la forme du fichier est inattendue

`ingest` reconnaît, en CSV ou Parquet (`id` peut finir par `_evaluation` ou `_validation`) :

| Forme | Colonnes |
|---|---|
| long | `id` ou `series_id` ; `date`, `ts` ou `timestamp` (ou `d` = `d_1942`) ; `sales`, `value` ou `target` |
| large M5 | `id` (ou `item_id` + `store_id`) ; une colonne par jour `d_1942`, `d_1943`, … |
| large sans date | `id` ; `F1` … `F28` : ajouter `--start 2016-05-23` (premier jour du holdout) |
| tableaux (Hugging Face) | `id` ; `timestamp` et `target` en listes, une ligne par série |

Sinon la commande s'arrête, liste les colonnes lues et n'écrit rien. Dans l'ordre :

1. **Autre fenêtre de dates** (« aucune ligne à partir du … ») : le message donne les dates du
   fichier. Relancer `ingest` avec `--since <premier jour>`, puis `forecast` avec un nouveau
   `--run-id` et `--as-of` = la veille de ce jour, puis `score`.
2. **Autres noms de colonnes** : renommer les colonnes dans une copie du fichier (tableur, ou
   `pandas`) vers la forme longue `id, date, sales`. On ne touche pas au code.
3. **Autres identifiants** (`score` dit « aucune vente du holdout ne correspond ») : nos séries
   s'appellent `FOODS_3_090_TX_1` (produit `_` magasin). Réécrire la colonne `id` dans la copie.
4. **Autre maille** (rayon, magasin, total) : non prévu ici. Le dire au jury plutôt que bricoler.

## Répétition du 5 décembre

Bout en bout, sans les données du jury : prévision avec `as_of = 2016-04-24` (Texas, `top_n` 3,
Timestral-5M), les 28 jours suivants exportés de `m5_sales` en CSV long, puis `ingest --since
2016-04-25` et `score`. Les sorties ci-dessus sont celles de cette répétition ; ses lignes
restent dans `holdout_sales` (dates ≤ 2016-05-22, sans effet sur la note du jury). **Non
vérifié** : la forme réelle du fichier du jury, et la durée de la prévision sur le périmètre
complet avec le modèle de la démo.
