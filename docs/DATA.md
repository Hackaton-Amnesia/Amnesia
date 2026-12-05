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

Règle proposée (à ajuster par le lot `data`) : stock à la date `as_of` = ventes moyennes des 28 derniers jours × un nombre de jours de couverture tiré au hasard par produit et magasin, entre 3 et 45 jours, avec une graine fixe. Une couverture courte donne une rupture à venir, une longue donne un excédent : la démo contient les deux.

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
