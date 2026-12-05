# Journal des décisions

Une entrée datée par décision, la plus récente en bas.

## 2026-12-05 — Le workflow GitHub `web` ne déploie plus sur Vercel

- **Décision** : `.github/workflows/web.yml` (ancien `web-deploy.yml`) ne garde que les contrôles de `web/` : lint, typecheck, construction. Plus aucun appel à Vercel, plus aucun secret lu.
- **Pourquoi** : le quota d'envoi de l'offre gratuite de Vercel a été dépassé au cinquième déploiement de la journée, et le workflow échouait ensuite à chaque commit sur `main`. L'adresse de la démo est déjà celle du serveur de Lucas, qui se met à jour seul (`docs/DEPLOIEMENT.md`).
- **Reste à faire à la main** : supprimer les secrets `VERCEL_TOKEN`, `VERCEL_ORG_ID` et `VERCEL_PROJECT_ID` du dépôt GitHub, et le projet Vercel `amnesia` s'il ne sert plus.
