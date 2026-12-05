# Déploiement

Où tourne chaque morceau, et comment une fusion sur `main` arrive en ligne.

| Morceau | Où | Adresse | Mise à jour |
|---|---|---|---|
| **Interface (`web/`), adresse de la démo** | serveur de Lucas (VPS), derrière son proxy HTTPS | **`https://amnesia.lucasnicolas.dev`** | automatique : moins de 2 minutes après chaque fusion sur `main` qui touche `web/` |
| Interface, copie sur Vercel | Vercel, offre gratuite (Hobby), projet `amnesia` | `https://amnesia-iota.vercel.app` | bloquée jusqu'au 6 décembre après-midi (quota d'envoi, voir plus bas) |
| API + Timestral (`src/hack/`) | machine avec GPU de Lucas, derrière son proxy HTTPS | `https://api.lucasnicolas.dev/amnesia` | automatique : dans la minute qui suit une fusion sur `main` qui touche le back, sauf pendant qu'une exécution travaille |
| ClickHouse, Langfuse, Mistral | services cloud | voir `.env` | — |

Vérifier l'API : `curl https://api.lucasnicolas.dev/amnesia/health`. La réponse dit quel moteur tourne (`engine`) et si chaque étage est réel ou factice (`stages`).

## L'interface sur le serveur de Lucas (adresse de la démo)

Chaque minute, le serveur regarde `main`. Si `web/` a changé, il construit une nouvelle version à côté de celle en ligne (`npm ci` puis `npm run build`, environ 1 minute), bascule dessus et redémarre. Si la construction échoue, la version en ligne ne bouge pas, et ce commit n'est pas retenté tant qu'un nouveau commit ne change pas `web/`.

- Voir ce qui tourne : `https://amnesia.lucasnicolas.dev` ; le commit en ligne est dans `~/deploy/amnesia-web/current/.commit` sur le serveur.
- Les journaux, côté Lucas : `journalctl --user -u amnesia-web-deploy -n 50` (construction) et `journalctl --user -u amnesia-web -n 50` (serveur).
- Forcer une reconstruction : `~/deploy/amnesia-web/deploy.sh --force`.

Les mêmes variables que sur Vercel (tableau plus bas) sont dans `~/deploy/amnesia-web/env` sur le serveur.

## Le quota de Vercel

L'offre gratuite accepte 5 000 envois de fichiers par jour, et chaque déploiement envoie environ 1 090 fichiers. Le 5 décembre, le cinquième déploiement a dépassé ce quota : Vercel refuse tout envoi pendant 24 heures, et le workflow `web` échoue à l'étape « Deploy » jusque-là. La version de 14h54 reste en ligne sur `amnesia-iota.vercel.app`.

## L'interface sur Vercel : le workflow `web`

Fichier : `.github/workflows/web-deploy.yml`. Il se lance à chaque commit qui arrive sur `main`, et sur les pull requests qui touchent `web/`.

1. `npm ci`, `npm run lint`, `npm run typecheck`.
2. `vercel pull` récupère les réglages et les variables du projet Vercel.
3. `vercel build` construit le site dans GitHub Actions, puis `vercel deploy --prebuilt` l'envoie.

- **Tout commit sur `main`** (fusion ou push), quels que soient les fichiers touchés : déploiement en production.
- **Pull request** : déploiement d'aperçu. Son adresse est dans le résumé du job, onglet Actions.
- **À la main** : onglet Actions → `web` → « Run workflow ».

Pourquoi pas le branchement Git de Vercel : le dépôt est privé et appartient à une organisation, ce que l'offre gratuite ne sait pas suivre. La CLI n'a pas cette limite.

### Secrets du dépôt GitHub

| Secret | Ce que c'est |
|---|---|
| `VERCEL_TOKEN` | jeton du compte Vercel qui porte le projet |
| `VERCEL_ORG_ID` | identifiant du compte Vercel |
| `VERCEL_PROJECT_ID` | identifiant du projet Vercel |

S'il en manque un, le workflow s'arrête à l'étape « Check Vercel secrets », avec une erreur qui le dit.

### Variables du projet Vercel

Elles se règlent dans Vercel (Settings → Environment Variables), pas dans le dépôt. Les `NEXT_PUBLIC_*` sont figées au moment de la construction : après un changement, il faut relancer le workflow.

| Variable | Valeur | Lue par |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | `https://api.lucasnicolas.dev/amnesia` | le navigateur |
| `NEXT_PUBLIC_MOCK` | `0` | le navigateur |
| `LANGFUSE_BASE_URL` | `https://cloud.langfuse.com` | les routes `/api/langfuse/*` (serveur) |
| `LANGFUSE_PUBLIC_KEY` | celle de `.env` | idem |
| `LANGFUSE_SECRET_KEY` | celle de `.env` | idem |

Sans `NEXT_PUBLIC_API_URL`, ou avec `NEXT_PUBLIC_MOCK=1`, l'interface affiche des données factices.

## L'API

Elle tourne en un seul processus (les exécutions en cours et le modèle Timestral sont gardés en mémoire).

Chaque minute, la machine regarde `main`. Si `src/`, `sql/`, `pyproject.toml` ou `uv.lock` ont changé : `git pull`, `uv sync`, redémarrage, puis contrôle de `/health`.

- **Pas de redémarrage pendant qu'une exécution travaille** (`forecasting`, `state_planning`, `supervising`) : le serveur la marquerait `failed`. La mise à jour attend qu'elle passe en pause ou se termine. Une exécution qui attend une décision humaine ne bloque rien : elle est relue depuis ClickHouse au redémarrage et repart à la décision.
- **Si la nouvelle version ne répond pas**, retour au commit précédent ; ce commit n'est pas retenté tant que `main` ne bouge pas.
- Un commit qui ne touche que la doc ou `web/` ne redémarre pas l'API.
- Côté Lucas : `journalctl --user -u amnesia-autodeploy -n 50` pour le journal, `amnesia-deploy` pour forcer une mise à jour.

**Attention aux API lancées en local** : elles écrivent dans la même table `runs`. Le serveur ne voit pas ces exécutions tant qu'il ne redémarre pas, et à son redémarrage il marque `failed` celles qui étaient en cours (« interrompue par un redémarrage du serveur »).

L'adresse est publique et sans mot de passe, parce que le navigateur l'appelle directement : quiconque la connaît peut lancer une exécution, donc dépenser des crédits Mistral.
