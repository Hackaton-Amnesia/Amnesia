# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues. Use the `gh` CLI for all operations.

## Conventions

- **Create an issue**: `gh issue create --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: `gh issue view <number> --json number,title,body,labels,comments`.
- **List issues**: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**: `gh issue create --parent <parent> ...`, or `gh issue edit <parent> --add-sub-issue <child>` afterwards (`gh` 2.94+). Older `gh`: `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>` (database id: `gh api repos/<owner>/<repo>/issues/<n> --jq .id`, not the `#number`). Without sub-issues, put `Part of #<parent>` at the top of the child body.
- **Comment on an issue**: `gh issue comment <number> --body "..."`
- **Apply / remove labels**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **Close**: `gh issue close <number> --comment "..."`

Infer the repo from `git remote -v`; `gh` does this automatically when run inside a clone.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## Conventions Hack Deezer (priment sur ce qui précède)

- Un ticket = un lot. Modèle `.github/ISSUE_TEMPLATE/lot.md` : **Lot** `lot/<nom>`, **Dossiers**, **Étape de démo**, **Vérification**, **Coutures**, critères à cocher, **Bloqué par**.
- Étiquettes : `ready-for-agent` (prêt), `in-progress` (pris : `gh issue edit <n> --add-label in-progress --add-assignee @me`), `bloque` (attend un humain, dire pourquoi en commentaire), `done` (posée par `tools/fusionner.mjs` à la fusion, qui ferme aussi le ticket).
- Un besoin sur un autre lot = un commentaire sur SON ticket, jamais une modification de son code.
- Chaque critère coché s'accompagne d'un commentaire avec la sortie de commande qui le prouve.
