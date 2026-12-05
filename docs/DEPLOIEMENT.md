# Déploiement

Où tourne chaque morceau, et comment une fusion sur `main` arrive en ligne.

| Morceau | Où | Adresse | Mise à jour |
|---|---|---|---|
| **Interface (`web/`), adresse de la démo** | serveur de Lucas (VPS), derrière son proxy HTTPS | **`https://amnesia.lucasnicolas.dev`** | automatique : moins de 2 minutes après chaque fusion sur `main` qui touche `web/` |
| API + Timestral (`src/hack/`) | machine avec GPU de Lucas, derrière son proxy HTTPS | `https://api.lucasnicolas.dev/amnesia` | automatique : dans la minute qui suit une fusion sur `main` qui touche le back, sauf pendant qu'une exécution travaille |
| ClickHouse, Langfuse, Mistral | services cloud | voir `.env` | — |

Vérifier l'API : `curl https://api.lucasnicolas.dev/amnesia/health`. La réponse dit quel moteur tourne (`engine`) et si chaque étage est réel ou factice (`stages`).

## L'interface sur le serveur de Lucas (adresse de la démo)

Chaque minute, le serveur regarde `main`. Si `web/` a changé, il construit une nouvelle version à côté de celle en ligne (`npm ci` puis `npm run build`, environ 1 minute), bascule dessus et redémarre. Si la construction échoue, la version en ligne ne bouge pas, et ce commit n'est pas retenté tant qu'un nouveau commit ne change pas `web/`.

- Voir ce qui tourne : `https://amnesia.lucasnicolas.dev` ; le commit en ligne est dans `~/deploy/amnesia-web/current/.commit` sur le serveur.
- Les journaux, côté Lucas : `journalctl --user -u amnesia-web-deploy -n 50` (construction) et `journalctl --user -u amnesia-web -n 50` (serveur).
- Forcer une reconstruction : `~/deploy/amnesia-web/deploy.sh --force`.

### Variables de l'interface

Elles sont dans `~/deploy/amnesia-web/env` sur le serveur, pas dans le dépôt. Les `NEXT_PUBLIC_*` sont figées au moment de la construction : après un changement, il faut forcer une reconstruction.

| Variable | Valeur | Lue par |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | `https://api.lucasnicolas.dev/amnesia` | le navigateur |
| `NEXT_PUBLIC_MOCK` | `0` | le navigateur |
| `LANGFUSE_BASE_URL` | `https://cloud.langfuse.com` | les routes `/api/langfuse/*` (serveur) |
| `LANGFUSE_PUBLIC_KEY` | celle de `.env` | idem |
| `LANGFUSE_SECRET_KEY` | celle de `.env` | idem |

Sans `NEXT_PUBLIC_API_URL`, ou avec `NEXT_PUBLIC_MOCK=1`, l'interface affiche des données factices. Sans les trois variables `LANGFUSE_*`, les pages qui lisent Langfuse (traces, scores, coût) restent vides.

## Les contrôles sur GitHub : le workflow `web`

Fichier : `.github/workflows/web.yml`. Il ne déploie rien : il contrôle le code de `web/`.

- **Quand** : à chaque pull request et à chaque commit sur `main` qui touchent `web/`, ou à la main (onglet Actions → `web` → « Run workflow »).
- **Quoi** : `npm ci`, `npm run lint`, `npm run typecheck`, `npm run build`. La construction se fait sans variable `NEXT_PUBLIC_*` : elle prouve seulement que le code compile.
- **Aucun secret** n'est lu par ce workflow.

Le déploiement sur Vercel a été retiré le 5 décembre : l'offre gratuite limite les envois à 5 000 fichiers par jour, le cinquième déploiement de la journée a dépassé ce quota, et le workflow échouait à chaque commit. L'adresse de la démo est celle du serveur de Lucas. Les secrets `VERCEL_TOKEN`, `VERCEL_ORG_ID` et `VERCEL_PROJECT_ID` du dépôt GitHub ne servent plus.

## L'API

Elle tourne en un seul processus (les exécutions en cours et le modèle Timestral sont gardés en mémoire).

Chaque minute, la machine regarde `main`. Si `src/`, `sql/`, `pyproject.toml` ou `uv.lock` ont changé : `git pull`, `uv sync`, redémarrage, puis contrôle de `/health`.

- **Pas de redémarrage pendant qu'une exécution travaille** (`forecasting`, `state_planning`, `supervising`) : le serveur la marquerait `failed`. La mise à jour attend qu'elle passe en pause ou se termine. Une exécution qui attend une décision humaine ne bloque rien : elle est relue depuis ClickHouse au redémarrage et repart à la décision.
- **Si la nouvelle version ne répond pas**, retour au commit précédent ; ce commit n'est pas retenté tant que `main` ne bouge pas.
- Un commit qui ne touche que la doc ou `web/` ne redémarre pas l'API.
- Côté Lucas : `journalctl --user -u amnesia-autodeploy -n 50` pour le journal, `amnesia-deploy` pour forcer une mise à jour.

**Attention aux API lancées en local** : elles écrivent dans la même table `runs`. Le serveur ne voit pas ces exécutions tant qu'il ne redémarre pas, et à son redémarrage il marque `failed` celles qui étaient en cours (« interrompue par un redémarrage du serveur »).

L'adresse est publique et sans mot de passe, parce que le navigateur l'appelle directement : quiconque la connaît peut lancer une exécution, donc dépenser des crédits Mistral.
