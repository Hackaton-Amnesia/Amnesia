# État des lieux face à la grille (100 points)

Fait le 5 déc. à partir de `main` (51eb8f3), des PR ouvertes et des données Langfuse. ✅ acquis · 🟡 partiel · ❌ manquant.

**Mise à jour : la chaîne Timestral est fusionnée (#28, #30, paquet `hack.forecast`).** **Blocage restant : les agents tournent en mode démonstration** (`src/hack/agents` absent ; `run.stages.agents` = `stub`, affiché comme tel dans l'interface).

| Critère | Points | État | Estimation actuelle |
|---|---|---|---|
| Prévision et prescription | 25 | 🟡 | 10–14 |
| Conception multi-agents | 25 | 🟡 | 12–16 |
| Observabilité et évaluation | 20 | 🟡 | 10–13 |
| ClickHouse à l'échelle | 15 | ✅ | 11–13 |
| Décision et impact | 15 | 🟡 | 9–11 |

---

## 1. Prévision et prescription (25) — *backtest sur données cachées, décisions validées par un expert, honnêteté sur les ratés*
| Attendu | État | Preuve |
|---|---|---|
| Backtest sur une fenêtre jamais vue | 🟡 | Code de backtest dans le moteur (28 j avant `as_of`, MASE / WQL / couverture contre le naïf saisonnier) **mais `backtest = None` tant que la chaîne réelle n'est pas branchée**. Hors moteur : banc d'essai + split 80/20 + validation sur 14 fenêtres neuves (PR #12, `reports/augment-summary.md`). |
| Held-out du jury | 🟡 | Plan dans #25 (ingestion séparée, prévision gelée, score). Rien de codé. |
| Prescription chiffrée | 🟡 | Médiane + q90 à chaque action. **Niveau de service explicite absent** (#20). |
| Validé par un expert | ✅ | Deux arrêts humains (transferts, commandes), décisions tracées (`hil_decision` ×7 dans Langfuse). |
| Honnêteté sur les ratés | ✅ | Règle de fiabilité dans le code (fiable / à surveiller / pas fiable), affichée partout ; l'agent le dit dans sa raison. |

**À faire** : fusionner la chaîne Timestral (#31 / #28) → backtest réel + covariables calendrier (−5,7 % MASE validé, #13) ; afficher « où on s'est trompé » (séries pires que le naïf) ; niveau de service (#20).

## 2. Conception multi-agents (25) — *rôles et passages de relais clairs, agents qui s'arrêtent et demandent avant tout risque*
| Attendu | État | Preuve |
|---|---|---|
| Rôles clairs | ✅ | 3 agents d'État + superviseur, chaîne de prévision en code (`AGENTS.md`, schéma `docs/ARCHITECTURE.md`, briques `docs/BRIQUES.md` PR #19). |
| Passages de relais | ✅ | Moteur : forecasting → state_planning → approbation → supervising → approbation → done ; un transfert refusé est repris en commande par le superviseur. |
| S'arrêter et demander | ✅ | Arrêts humains bloquants ; actions `pending` ; bac à sable. Pilotage en texte libre (révision sur consigne, scores `steering` ×4). |
| Agents réels (Mistral + outils) | ❌ | Harnais d'outils fusionné (#9 : `@tool`, boucle bornée, budget), **mais le lot agents (#4) n'est pas sur `main`** : agents de démonstration. |

**À faire** : fusionner le lot agents (#4) sur le harnais #9, au moins un agent d'État réel (Texas) pour la démo ; politique vérifiée dans le code (`docs/BRIQUES.md` §2).

## 3. Observabilité et évaluation (20) — *chaque exécution tracée, au moins une évaluation notée, le coût par exécution*
| Attendu | État | Preuve |
|---|---|---|
| Chaque exécution tracée | ✅ | Une trace Langfuse par exécution (`session_id = run_id`), spans par étape ; onglet « Langfuse (en direct) » dans `/agents`. |
| Au moins une évaluation notée | 🟡 | Scores catégoriels `hil_decision`, `steering`. **Aucun score chiffré (MASE, couverture) : arrive avec la chaîne réelle.** |
| Coût par exécution | 🟡 | `cost_usd` dans l'API et l'interface, **mais 0 $ dans Langfuse : les modèles Mistral n'y ont pas de prix**. |

**À faire (rapide)** : Langfuse → Settings → Models → ajouter `mistral-large-4` et `mistral-small-latest` avec leur prix au million de tokens (5 min, sans code) ; poster `mase` et `coverage_80` en scores numériques par exécution.

## 4. ClickHouse à l'échelle (15) — *le SQL fait le gros du travail, beaucoup de séries, prévisions conservées*
| Attendu | État | Preuve |
|---|---|---|
| Beaucoup de séries | ✅ | 59,2 M lignes de ventes (30 490 séries produit × magasin), prix, calendrier ; 10 bases magasin + siège (PR #18, lues par l'API depuis #22). |
| SQL qui travaille | ✅ | Sélection des séries en SQL (`select_series`), vues nationales en moteur Merge, agrégats rayon × magasin, split 80/20 en vues. |
| Prévisions conservées | ✅ | Table `forecasts` (quantiles, `made_at`, taille du modèle, `purpose`), `backtests`, `signals`, `actions`. |

**À faire** : montrer une requête SQL dans la démo (la frise des agents l'affiche déjà) ; chiffre « N séries prévues en X s » à l'écran.

## 5. Décision et impact (15) — *une action qu'un vrai opérateur prendrait, l'incertitude juste à côté*
| Attendu | État | Preuve |
|---|---|---|
| Action réaliste | ✅ | Transferts entre magasins d'un même État (jamais d'alimentaire), commandes fournisseur ; noms de magasins et produits crédibles. |
| Incertitude à côté | ✅ | Médiane et q90 sur chaque carte, arc et décision ; courbe en éventail ; fiabilité. |
| Impact chiffré | ❌ | Pas encore d'indicateur « ruptures évitées / unités sauvées / chiffre d'affaires protégé ». |

**À faire** : KPI d'impact par exécution (ruptures évitées si toutes les actions sont approuvées, en unités et en $ via `sell_price`).

---

## Priorités d'ici le rendu
| # | Action | Gain | Qui |
|---|---|---|---|
| 1 | Brancher la chaîne Timestral fusionnée (#28) dans le moteur → backtest réel, scores MASE / couverture dans Langfuse | critères 1 et 3 | lot forecast + api |
| 2 | Agents réels (#4), au moins le Texas | critère 2 | lot agents |
| 3 | Prix des modèles Mistral dans Langfuse (coût ≠ 0) | critère 3 | n'importe qui, 5 min |
| 4 | Fusionner la suite du lot web (noms, décisions compactes, graphes épurés) ; trancher #29 | démo | lot web |
| 5 | KPI d'impact | critère 5 | lot api + web |
| 6 | Held-out (#25), niveau de service (#20) | critère 1 | lot forecast |

PR ouvertes à trancher : #31 / #28 (prévision), #29 (carte sans tuiles), #19 (briques), #18 (bases par magasin, déjà utilisé par l'API).
