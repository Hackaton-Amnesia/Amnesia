# Travailler à plusieurs sur ce dépôt (à lire en 3 minutes)

Tu clones, tu ouvres Claude Code dans le dossier, et c'est tout. Le harnais fait le reste : au premier démarrage il branche les crochets git, crée `.env` à la racine (outillage) et `track1/.env` (clés de l'application) depuis leurs modèles, installe les dépendances, et t'affiche les tickets prêts.

```bash
git clone <adresse du dépôt>
cd <dossier du dépôt>
claude
```

Il faut sur ta machine : Node 22.18 ou plus, uv pour le Python du track 2 (https://docs.astral.sh/uv/), git avec ton nom (`git config --global user.name "Prénom"`), et `gh` connecté (`gh auth login`, une fois). Si quelque chose manque, le message « Préparation : … » en début de session te dit quoi faire.

## Les règles, en une image
Un **lot** = un **ticket GitHub** + une **branche `lot/<nom>`** + des **dossiers** à toi + une **commande de vérification** + une **étape du script de démo**. Tout le reste en découle :
- Tu ne codes jamais sur `main` ni sans ticket : le garde-fou te bloque, avec le message qui dit quoi faire.
- Tu ne touches pas au dossier d'un autre lot : tu commentes son ticket.
- « Fini » n'existe pas sans `node tools/verif.mjs` vert, sortie collée. Le hook de fin de réponse renvoie Claude sinon.
- On rejoint `main` seulement par `node tools/fusionner.mjs`.
- Les données Deezer (dataset, embeddings, CSV de soumission) restent dans `data/`, ignoré par git : le dépôt est public et le règlement interdit de les redistribuer.
- `.env` : jamais lu par Claude, jamais commité, jamais collé dans le chat. Tu le remplis dans ton éditeur.

Le détail : `CLAUDE.md` (règles et boucle de travail), `GLOSSARY.md` (les mots), `demo/SCRIPT.md` (le critère unique).

## Ta journée, en 5 commandes
1. **Prendre un ticket** (Claude le fait quand tu lui dis « prends le ticket #N ») :
   `gh issue edit N --add-label in-progress --remove-label ready-for-agent --add-assignee @me` puis `git switch -c lot/<nom>`.
2. **Construire** : dis à Claude « implémente le ticket #N » ; il lance ses sous-agents (Opus), coche les critères du ticket avec la preuve, et applique `implement` / `tdd` / `code-review`.
3. **Vérifier** : `node tools/verif.mjs` (Claude le lance tout seul à chaque fin de réponse).
4. **Voir la démo** : `node tools/capture.mjs --demo` joue `demo/parcours.json` et range les captures dans `captures/`. Ce fichier n'existe pas encore : il sera écrit avec le script de démo.
5. **Fusionner** : `node tools/fusionner.mjs` (vert obligatoire ; ferme le ticket).

## Suivre l'équipe
- Discord `#agents` : « État du build » toutes les 10 min, si le webhook est réglé dans `.env` (qui est sur quoi, critères cochés, vérification rouge, lots sans signe de vie, étapes de démo couvertes). Il est publié par une seule machine (`node tools/journal-push.mjs` dans un terminal, avec `ETAT_BUILD=1` dans son `.env`) ; une seule machine le fait. `node tools/etat-build.mjs` l'affiche à la main sur n'importe quelle machine.
- Besoin de quelqu'un ? Commente son ticket, son Claude le voit à sa prochaine session.

## Les agents critiques (dis juste leur nom à Claude)
`coupeur` (coupe ce qui ne sert pas la démo) · `jury-simule` (produit, machine learning, ingénierie Deezer, et l'auditeur) · `testeur-parcours` (joue la démo, casse tout) · `red-team-agents` (attaque l'agent par la donnée) · `chasseur-de-wow` (moments de surprise en moins d'une heure) · `inspecteur-harnais` (audite le harnais).

## Sans Claude Code
Les mêmes règles tiennent par les crochets git : pas de `.env`, pas de données Deezer, pas de fichier de plus de 2 Mo ni de code sur `main` au commit, vérification verte au push. Les tickets se lisent sur GitHub, les commentaires aussi.

## Si ça bloque
- Le garde-fou refuse quelque chose : lis son message, il dit la manip.
- GitHub injoignable : les hooks laissent passer en prévenant ; continue, pousse plus tard.
- Playwright absent pour `capture` : dans `track1/`, sur une branche de lot (il modifie `track1/package.json`), `npm i -D playwright && npx playwright install chromium`.
- Tu es bloqué plus de 15 min sur une décision qui n'est pas la tienne : étiquette `bloque` sur le ticket, commentaire, et prends-en un autre.
