# Augmenter M5 : ce qui aide vraiment Timestral (synthèse)

Banc commun (`scripts/augment/common.py`) : 9 séries (État × catégorie, ventes quotidiennes), 8 fenêtres de 28 jours
dans le held-out (après 2015-04-29), Timestral-123M, contexte 1000 jours. Référence sans covariable : **MASE 0,7434 · WQL 0,0596**.

| Famille | Meilleure variante | dMASE | dWQL | Verdict |
|---|---|---|---|---|
| **Calendrier M5** | SNAP (État de la série) + fermé (25/12) + jours fériés fédéraux, en *known* | **−7,3 %** | **−10,8 %** | **Garder** (9/9 séries améliorées) |
| Calendrier scolaire / local | vacances scolaires, rentrée, détaxe TX, chasse WI (dates posées à la main) | −1,5 % | −2,4 % | À valider indicateur par indicateur |
| Durée du jour | calculée (latitude) | −0,7 % | −1,1 % | Bruit probable |
| Météo (ERA5) | toute la météo, *known* = météo réelle (plafond irréaliste) | −2,0 % | −3,0 % | Jeter à 28 j ; piste horizon court (TX_FOODS −8 %) |
| Macro (FRED) | 10 colonnes en *past*, décalage de publication respecté | −0,6 % | −0,9 % | Jeter (bruit) |
| Prix / promos agrégés | État × catégorie | −1,1 % | −1,0 % | Jeter (signal trop plat une fois agrégé) |
| Matchs pro (MLB, NBA, NFL) | jours de match à domicile | +0,8 % | +0,3 % | Jeter |

## Recette retenue (à brancher dans `pipeline.run`, lot forecast #3)
Par série `<ÉTAT>_<CAT>`, covariables futures connues (0/1, quotidiennes), passées à `forecaster.forecast(..., known_covariates=...)` sur contexte + horizon :
1. `snap` = `snap_<ÉTAT>` de `hackathon.m5_calendar`
2. `closed` = 1 le 25 décembre
3. `fed_holiday` = 1 aux dates de `pandas.tseries.holiday.USFederalHolidayCalendar` (dates observées)

## Réserves (à dire honnêtement)
- La recette gagnante a été choisie parmi 13 variantes **sur les mêmes 8 fenêtres** : gain un peu optimiste tant qu'il n'est pas rejoué sur des fenêtres neuves (2014, ou les 28 jours HF de juin 2016).
- `closed` agit surtout sur la fenêtre de Noël. SNAP agit sur FOODS seulement.
- 72 prévisions par variante : un écart < ~1 % est du bruit.

Rapports détaillés : `reports/augment-{calendar-price,local-events,weather,macro}.md`. Scripts et banc d’évaluation (`scripts/augment/`) : bac à sable de Charles, à porter dans `src/hack/pipeline/` par le lot forecast si on garde la recette.
