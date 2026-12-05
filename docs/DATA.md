# Les données

Aucune donnée dans git. Tout vit dans ClickHouse ; une copie locale éventuelle va dans `data/` (ignoré).

## 1. Walmart M5

| | |
|---|---|
| Contenu | ventes quotidiennes en unités, 3 049 produits × 10 magasins = **30 490 séries** |
| Période | 29 janvier 2011 → 19 juin 2016 (1 941 jours), environ 48 M de lignes |
| Hiérarchie | 3 catégories (`FOODS`, `HOBBIES`, `HOUSEHOLD`), 7 rayons, 10 magasins (`CA_1`–`CA_4`, `TX_1`–`TX_3`, `WI_1`–`WI_3`), 3 États |
| Où | préchargé sur le cluster ClickHouse partagé de l'événement (accès : mentors) |
| Source | `huggingface.co/datasets/autogluon/chronos_datasets`, configuration `m5` |

Schéma de la source Hugging Face (vérifié le 5 décembre) : **une ligne par série**, les valeurs en tableaux.

| Colonne | Exemple |
|---|---|
| `id` | `FOODS_1_001_CA_1` |
| `timestamp` (liste de dates) | `2011-01-29`, `2011-01-30`, … |
| `target` (liste de nombres) | `3.0, 0.0, 0.0, 1.0, 4.0`, … |
| `item_id`, `dept_id`, `cat_id`, `store_id`, `state_id` | `001`, `FOODS_1`, `FOODS`, `CA_1`, `CA` |

Attention : dans cette source, `item_id` vaut `001` ; l'identifiant complet du produit est `dept_id` + `_` + `item_id` (`FOODS_1_001`).

Les produits sont **anonymes** : pas de « pommes », seulement des codes.

Au niveau produit × magasin, il y a beaucoup de zéros et le naïf est dur à battre. On prévoit donc à deux mailles :
- **rayon × magasin** (70 séries, agrégées en SQL) : le backtest lisible et la vue d'ensemble ;
- **produit × magasin**, pour les `top_n` produits les plus vendus de chaque magasin et catégorie : les signaux et les actions.

Chargement depuis Hugging Face si le cluster partagé ne suffit pas (remplacer `<fichier>` par les fichiers Parquet du dossier `m5/` du dataset) :

```sql
INSERT INTO hackathon.raw_series (series_id, ts, value, source)
SELECT id, toDateTime64(t, 3, 'UTC'), v, 'm5'
FROM url('https://huggingface.co/datasets/autogluon/chronos_datasets/resolve/main/m5/<fichier>.parquet', 'Parquet')
ARRAY JOIN timestamp AS t, target AS v;
```

## 2. Le stock simulé

M5 ne contient pas de stock. On en génère un, marqué `source = 'synthetic'`, et **on le dit au jury**.

Règle retenue (lot `data`, `hack.data.build_inventory(as_of)`, calculée entièrement en SQL) :

- stock à `as_of` = ventes moyennes des **28 jours finissant à `as_of`** × **jours de couverture** ;
- jours de couverture tirés par produit × magasin **× date** avec `h = cityHash64(series_id, as_of, 42)`. La graine `42` est fixe : le même `as_of` donne toujours le même stock, un autre `as_of` donne un autre tirage ;
- `h % 100` choisit une tranche (`COVER_BANDS` dans `hack/data/inventory.py`), `intDiv(h, 100)` la position dans la tranche :

| Part des produits × magasins | Couverture | Ce que ça donne sur l'horizon de 28 jours |
|---|---|---|
| 15 % | 3 à 21 jours | rupture à venir : un besoin |
| 65 % | 28 à 42 jours | stock sain, qui couvre l'horizon de peu |
| 20 % | 56 à 90 jours | excédent net, 2 à 3 fois l'horizon |

- arrondi à l'unité supérieure ; colonne `cover_days` gardée dans `inventory` pour l'expliquer.

Pourquoi ces tranches : une enseigne n'a pas la moitié de son catalogue en rupture. Les ruptures restent une minorité ; la tranche saine est juste au-dessus de l'horizon, donc c'est la prévision (une hausse attendue, un q90 large) qui décide si un produit bascule en besoin, pas le tirage. Deux magasins d'un même État tirent des couvertures indépendantes pour un même produit, ce qui crée des transferts possibles : un besoin trouve un excédent dans le même État environ une fois sur trois (deux autres magasins) à une fois sur deux (trois autres magasins) ; le reste part en commande fournisseur.

Limites à connaître : un produit sans vente sur les 28 jours a un stock de 0 (il n'entre pas dans le `top_n` de `select_series`, donc il ne produit pas de signal). Aucun stock ne couvre 13 semaines : sur l'horizon de 91 jours, l'écart se lit comme une quantité à commander, pas comme une alerte de rupture.

## 2 bis. Ce que le lot `data` expose

| Objet | Ce que c'est |
|---|---|
| `series_meta` | une ligne par série : `level = 'item'` (`FOODS_3_090_CA_3`) ou `'dept'` (`FOODS_3_CA_3`), avec `item_id`, `dept_id`, `cat_id`, `store_id`, `state_id`. Remplie en SQL depuis les ids de `raw_series`. |
| `inventory` | stock simulé par `store_id`, `item_id`, `as_of` |
| vue `series_dept_store` | ventes quotidiennes rayon × magasin (70 séries), agrégées en SQL |
| vues `series_weekly`, `series_dept_store_weekly` | ventes par semaine du lundi (exploration, interface) |
| `data.load_m5(limit_items_per_store=None)` | copie M5 dans `raw_series` depuis la table `m5_sales` de la base partagée (ou, à défaut, depuis Hugging Face par `url()`), tout en SQL ; `N` = les N produits les plus vendus de chaque catégorie, les mêmes dans les 10 magasins |
| `data.build_inventory(as_of)` | le stock simulé ci-dessus |
| `data.select_series(state, cat, as_of, top_n, level='item', freq='D')` | format long, rien après `as_of`. `top_n` produits par magasin classés sur les 28 jours avant `as_of`. `freq='W'` : semaines complètes qui finissent exactement à `as_of` (horizon 13 semaines) |

Commandes : `make data-schema` (tables et vues), `make data-load` (M5 complet), `make data-load N=50` (sous-ensemble pour développer).

## 3. Les fichiers de la compétition Kaggle (`calendar.csv`, `sell_prices.csv`)

Les règles de la compétition « M5 Forecasting – Accuracy » réservent ces données à un usage non commercial (compétition, recherche, enseignement) et interdisent de les transmettre à quelqu'un qui n'a pas accepté les règles.

- **Jamais dans le dépôt**, ni dans Discord.
- Chaque personne qui les télécharge accepte les règles avec son propre compte Kaggle.
- Savoir si le hackathon entre dans ce cadre : **demander à un mentor avant de s'en servir**.
- On n'en a pas besoin pour la démo. Sans les prix, les actions sont en unités, pas en dollars.

## 4. Nos services

| Service | État le 5 décembre | Usage |
|---|---|---|
| ClickHouse Cloud « Amnesia » (eu-central-1) | créé, en veille | notre base `hackathon` |
| Cluster partagé de l'événement | accès à demander aux mentors | M5 préchargé |
| Langfuse cloud, projet « Amnesia » | clés vérifiées | traces et scores ; son lien fait partie du rendu |
| Mistral | clé vérifiée, `mistral-large-4` disponible, 40 $ de crédits | agents |

Hôtes et mots de passe : dans `.env`, jamais ici.
