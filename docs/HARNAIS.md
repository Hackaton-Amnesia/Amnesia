# Harness Claude 2

Un harnais de travail pour faire coder plusieurs sessions Claude Code, sur plusieurs machines, dans le même dépôt sans qu'elles se marchent dessus : des règles, des garde-fous qui les font respecter, des agents critiques et quelques outils.

Ce dépôt ne contient que l'outil. Posé à la racine d'un projet, il fonctionne tel quel.

## L'idée en cinq lignes

1. **Tout passe par un ticket.** Un lot de travail = un ticket GitHub + une branche `lot/<nom>` + des dossiers autorisés + une commande de vérification.
2. **Les garde-fous sont des programmes, pas des consignes.** Des crochets (hooks) bloquent le code hors ticket, le code dans le dossier d'un autre lot, les `.env`, les données et les pushs forcés.
3. **« Fini » veut dire « vérification verte collée ».** Une réponse qui annonce un résultat sans sortie de commande est renvoyée.
4. **Les agents se parlent par les tickets.** Un agent n'a pas le droit de modifier le code d'un autre lot : il écrit son besoin en commentaire, et l'autre session le voit à son prochain démarrage.
5. **Un journal commun.** Chaque action d'agent est notée, peut être résumée dans Discord, et l'état du build se lit d'une commande.

## Ce qu'il y a dans le dépôt

| Chemin | Rôle |
|---|---|
| `CLAUDE.md` | Les règles lues par chaque session : les neuf règles de construction et la boucle de travail d'un orchestrateur. La section « Le projet » est à remplir. |
| `CODING_STANDARDS.md`, `GLOSSARY.md` | Les standards lus par la revue de code, et le vocabulaire commun. |
| `.claude/settings.json` | Les permissions (autorisé, demandé, interdit) et le branchement des crochets. |
| `.claude/hooks/debut-session.mjs` | Au démarrage : branche, lot, tickets prêts, tickets en cours, nouveaux commentaires. |
| `.claude/hooks/garde-fou.mjs` | Avant chaque outil : bloque les commandes dangereuses et le code hors ticket ou hors dossier du lot. |
| `.claude/hooks/fin-de-tour.mjs` | À la fin de chaque réponse : lance la vérification si du code a changé, refuse un `.env` prêt à être commité. |
| `.claude/hooks/journal.mjs` | Une ligne par événement (outil, sous-agent, fin de réponse) dans `journal/`. |
| `.claude/agents/` | Six agents critiques : `coupeur` (périmètre), `jury-simule`, `testeur-parcours`, `red-team-agents`, `chasseur-de-wow`, `inspecteur-harnais`. |
| `.claude/skills/` | Dix-sept skills : implémenter un ticket ou un spec, TDD, revue de code, diagnostic de bug, découpe en tickets, PR, recherche, prototype, etc. |
| `tools/lot.mjs` | Lit le ticket d'un lot (dossiers, vérification, bloquants) ; partagé par les autres outils. |
| `tools/verif.mjs` | La vérification du projet (lint, types, tests, plus les commandes déclarées dans le ticket). |
| `tools/fusionner.mjs` | Le seul chemin vers `main` : contrôle le ticket et les dossiers, vérifie, fusionne, pousse, ferme le ticket. |
| `tools/preparer.mjs` | Prépare une machine sans rien demander (crochets git, `.env` depuis les modèles, dépendances). |
| `tools/etat-build.mjs`, `tools/journal-push.mjs` | L'état de chaque lot en une commande, et le résumé envoyé dans Discord. |
| `tools/capture.mjs` | Joue un parcours de démo (`demo/parcours.json`) dans un navigateur et dépose une capture par étape. |
| `.githooks/` | Les mêmes interdits pour tout le monde, avec ou sans Claude Code (pre-commit, pre-push). |
| `.github/ISSUE_TEMPLATE/lot.md` | Le modèle de ticket « Lot ». |
| `docs/equipe.md`, `docs/agents/` | Le mode d'emploi pour les coéquipiers, et comment les agents utilisent les tickets et le glossaire. |

## Mise en route

```
node tools/preparer.mjs        # crochets git, .env depuis .env.example, vérifie gh et git
node tools/etat-build.mjs      # l'état des lots, d'après les tickets
node tools/verif.mjs           # la vérification du projet
```

Il faut Node, `gh` (GitHub CLI) connecté, et les étiquettes de tickets `ready-for-agent`, `in-progress`, `done` et `bloque`. Le résumé Discord demande `DISCORD_WEBHOOK_URL` dans `.env` (jamais commité).

## À adapter à votre projet

- `CLAUDE.md` : la section « Le projet ».
- `.claude/hooks/garde-fou.mjs` : `RESPONSABLES_HARNAIS`, les personnes autorisées à modifier les verrous (valeur de `git config user.name`).
- `tools/verif.mjs` et `tools/preparer.mjs` attendent un sous-projet web dans `track1/` (npm) et un sous-projet Python dans `track2/` (uv) ; l'un ou l'autre peut manquer.
- `tools/lot.mjs` et `.claude/hooks/garde-fou.mjs` : la liste des dossiers libres, hors code.
- `.githooks/pre-commit`, `.gitignore` et les agents `jury-simule`, `testeur-parcours`, `red-team-agents` ont été écrits pour un hackathon Deezer : la règle sur les données et les profils de jury sont à remplacer par les vôtres.

Les skills de `.claude/skills/` viennent pour la plupart des skills publics de Matt Pocock.
