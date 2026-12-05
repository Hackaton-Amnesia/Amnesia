# Déploiement

Où tourne chaque morceau, et comment une fusion sur `main` arrive en ligne.

| Morceau | Où | Adresse | Mise à jour |
|---|---|---|---|
| Interface (`web/`) | Vercel, offre gratuite (Hobby), projet `amnesia` | `https://amnesia-iota.vercel.app` | automatique à chaque fusion sur `main` |
| API + Timestral (`src/hack/`) | machine avec GPU de Lucas, derrière son proxy HTTPS | `https://api.lucasnicolas.dev/amnesia` | à la main : Lucas lance `amnesia-deploy` |
| ClickHouse, Langfuse, Mistral | services cloud | voir `.env` | — |

Vérifier l'API : `curl https://api.lucasnicolas.dev/amnesia/health`. La réponse dit quel moteur tourne (`engine`) et si chaque étage est réel ou factice (`stages`).

## L'interface : le workflow `web`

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

Elle tourne en un seul processus (les exécutions en cours et le modèle Timestral sont gardés en mémoire). Après une fusion sur `main` qui touche `src/`, Lucas lance `amnesia-deploy` : `git pull`, `uv sync`, redémarrage, puis contrôle de `/health`.

L'adresse est publique et sans mot de passe, parce que le navigateur l'appelle directement : quiconque la connaît peut lancer une exécution, donc dépenser des crédits Mistral.
