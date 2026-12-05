# Plans de solution face à la grille (5 déc.)

Un plan par critère : ce qui manque (fichier:ligne), la solution, le lot responsable, l'effort, l'impact jury, une version 20 minutes et une version complète, puis un tableau de priorités.

| Critère | Points | Plan | Action n°1 |
|---|---|---|---|
| Prévision et prescription | 25 | [1-prevision-prescription.md](1-prevision-prescription.md) | lancer 2 exécutions réelles (démo 2016-04-24 + figée 2016-05-22 pour le held-out) |
| Multi-agents | 25 | [2-multi-agents.md](2-multi-agents.md) | pousser la branche `lot/agents` (#4, 14 tests verts) et rendre `hack.agents` réel |
| Observabilité et évaluation | 20 | [3-observabilite-evaluation.md](3-observabilite-evaluation.md) | prix Mistral dans Langfuse (10 min, sans code), puis `cost_details` et scores par exécution |
| ClickHouse à l'échelle | 15 | [4-clickhouse-echelle.md](4-clickhouse-echelle.md) | montrer le vrai SQL dans la frise ; 1 500 → 6 000 séries |
| Décision et impact | 15 | [5-decision-impact.md](5-decision-impact.md) | KPI d'impact par exécution (ruptures évitées, CA protégé) |
