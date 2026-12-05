# Script de démo (5 minutes)

Une tâche qui ne sert aucune étape ci-dessous est coupée. Gelé à **16h00** : ensuite on remplace une étape, on n'en ajoute pas.

Le jury attend cinq choses : un déclencheur, le plan de l'orchestrateur et qui fait quoi, le SQL et l'appel de prévision, la décision avec sa fourchette, la trace Langfuse de cette exécution avec latence et coût.

| # | Durée | Ce qu'on voit | Ce qu'on dit | Ce que le jury coche |
|---|---|---|---|---|
| 1 | 0:00–0:30 | Vue d'ensemble : 3 États, 10 magasins. Une alerte : « rupture prévue dans 3 magasins du Texas d'ici 9 jours ». | « Personne n'a posé de question. Le système a vu le problème venir. » | le déclencheur |
| 2 | 0:30–1:15 | La frise : la chaîne de prévision tourne (requête SQL visible, appel Timestral), puis les 3 agents d'État en parallèle. | « Timestral prévoit, le SQL compare au stock. Trois agents d'État, un superviseur : chacun son périmètre. » | plan, rôles, SQL, Timestral |
| 3 | 1:15–2:00 | Courbe en éventail d'un produit, avec la zone de backtest. Carte : erreur face au naïf, couverture. Un produit marqué « pas fiable ». | « Sur 28 jours cachés au modèle, voici de combien on se trompe. Ici, l'agent dit qu'il ne sait pas. » | backtest, honnêteté |
| 4 | 2:00–3:00 | Vue Texas : l'agent propose un transfert de `TX_1` vers `TX_3`, 310 unités à la médiane, 420 au q90. Le responsable passe à 350 et approuve. Un autre transfert est refusé. | « L'agent propose, l'humain décide, et l'incertitude est à côté du chiffre. » | décision, fourchette, arrêt humain |
| 5 | 3:00–4:00 | Vue superviseur : il a tenu compte du transfert refusé et propose les commandes fournisseur ; la nourriture n'est jamais transférée. Approbation. | « Le superviseur arbitre ce que les États n'ont pas pu régler. Rien n'est parti : tout est dans un bac à sable. » | multi-agents, bac à sable |
| 6 | 4:00–5:00 | La trace Langfuse de cette exécution : étapes, durées, coût total, scores. | « Chaque agent, chaque requête, chaque centime. » | trace, coût, évaluation |

## À dire sans qu'on nous le demande
- **Avant l'événement** : le squelette du dépôt (schéma, enveloppes Timestral, Mistral, ClickHouse, Langfuse, test de bout en bout).
- **Pendant** : la chaîne de prévision par lots, les signaux, les 4 agents, l'API, l'interface.
- **Le stock est simulé** : M5 ne contient que des ventes.

## Plan B
- Wifi ou API lente : `GET /runs/latest` rejoue une exécution déjà calculée, en le disant.
- Timestral trop lent en direct : un seul État en direct, les deux autres déjà calculés.
