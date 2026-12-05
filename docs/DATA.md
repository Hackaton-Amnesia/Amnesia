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

- arrondi à l'unité supérieure (`ceil(ventes × couverture / 28)`) ; colonne `cover_days` gardée dans `inventory` pour l'expliquer.

Pourquoi ces tranches : une enseigne n'a pas la moitié de son catalogue en rupture. Les ruptures restent une minorité. Deux magasins d'un même État tirent des couvertures indépendantes pour un même produit, ce qui crée des transferts possibles ; le reste part en commande fournisseur.

**Ce que la prévision décide, et ce qu'elle ne décide pas.** Besoin, stock sain ou excédent : c'est d'abord le tirage qui le fixe. Un produit de la tranche saine a entre 0 % et 50 % de stock au-dessus de ses ventes des 28 derniers jours : à la médiane, la prévision ne le fait basculer en besoin que si elle annonce une hausse de cet ordre, donc surtout pour les couvertures de 28 à 31 jours. La prévision décide en revanche des **quantités** (médiane et q90), du **nombre de jours avant rupture**, et le q90 fait apparaître un déficit sur une partie de la tranche saine. Ne pas dire au jury que « la prévision choisit les ruptures ».

Mesuré à `as_of = 2016-04-24`, sur les 50 produits les plus vendus par État et par catégorie (HOBBIES et HOUSEHOLD, 1 000 séries) : 146 ruptures, dont 55 ont un magasin en excédent pour le même produit dans le même État (CA 24, TX 12, WI 19).

Limites à connaître : un produit sans vente sur les 28 jours a un stock de 0 (il n'entre pas dans le `top_n` de `select_series`, donc il ne produit pas de signal). Aucun stock ne couvre 13 semaines : sur l'horizon de 91 jours, l'écart se lit comme une quantité à commander, pas comme une alerte de rupture. Le tirage est indépendant d'une date à l'autre : deux `as_of` voisins montrent des stocks sans rapport (c'est un instantané par date, pas une simulation qui s'écoule) ; ne pas montrer deux dates proches côte à côte.

## 2 bis. Ce que le lot `data` expose

| Objet | Ce que c'est |
|---|---|
| `series_meta` | une ligne par série : `level = 'item'` (`FOODS_3_090_CA_3`) ou `'dept'` (`FOODS_3_CA_3`), avec `item_id`, `dept_id`, `cat_id`, `store_id`, `state_id`. Remplie en SQL depuis les ids de `raw_series`. |
| `inventory` | stock simulé par `store_id`, `item_id`, `as_of`. À lire avec `FINAL` (ReplacingMergeTree) |
| vue `series_dept_store` | ventes quotidiennes rayon × magasin (70 séries), agrégées en SQL |
| vues `series_weekly`, `series_dept_store_weekly` | ventes par semaine du lundi (exploration, interface) |
| `data.load_m5(limit_items_per_store=None)` | copie M5 dans `raw_series` depuis la table `m5_sales` de la base partagée (ou, à défaut, depuis Hugging Face par `url()`), tout en SQL ; `N` = les N produits les plus vendus de chaque catégorie, les mêmes dans les 10 magasins |
| `data.build_inventory(as_of, force=False)` | le stock simulé ci-dessus. **Si un stock existe déjà pour `as_of`, il est gardé tel quel** : la chaîne peut l'appeler au début de chaque exécution, y compris sur une date choisie par le jury. `force=True` le reconstruit (nouveau stock écrit d'abord, ancien effacé ensuite) |
| `data.select_series(state, cat, as_of, top_n, level='item', freq='D')` | format long, rien après `as_of`. Les `top_n` produits les plus vendus **par État et par catégorie** (ventes des magasins de l'État additionnées, sur les 28 jours avant `as_of`), renvoyés pour **tous les magasins de l'État** : un transfert n'est proposable que si le magasin donneur a lui aussi une prévision. `freq='W'` : semaines complètes qui finissent exactement à `as_of` (horizon 13 semaines) |

Commandes : `make data-schema` (tables et vues), `make data-load` (M5 complet), `make data-load N=50` (sous-ensemble pour développer), `make data-inventory AS_OF=2016-04-24` (stock, gardé s'il existe ; `FORCE=1` le reconstruit).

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
