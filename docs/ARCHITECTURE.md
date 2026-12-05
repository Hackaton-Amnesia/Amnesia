# Architecture et pipeline

Tableau blanc éditable (équipe) : https://claude.ai/artifact/DpN5LMRRBFVBVwupxftcy9

```mermaid
flowchart LR
  subgraph SRC[Sources]
    M5[("M5 Walmart<br/>Kaggle + HF<br/>ventes · prix · calendrier")]
    OPEN[/"Données ouvertes (en test)<br/>météo · calendrier · événements"/]
  end

  CH[("ClickHouse Cloud · base hackathon<br/>m5_sales 59 M · prices · calendar<br/>inventory (stock simulé) · splits 80/20<br/>forecasts · backtests · signals · runs<br/>agent_outputs · actions")]

  subgraph CHAIN[Chaîne de prévision — code]
    SQL["1. SQL<br/>séries magasin × catégorie, avant as_of"]
    TS["2. Timestral-123M<br/>28 j + 13 sem., q10–q90"]
    BT["3. Backtest<br/>MASE, couverture vs naïf"]
    SIG["4. Signaux<br/>besoin / excédent + fiabilité"]
  end

  subgraph AG[Agents — Mistral Large 4]
    CA["Agent État CA"]
    TX["Agent État TX"]
    WI["Agent État WI"]
    SUP["Superviseur<br/>commandes fournisseur"]
  end

  H1{{"Humain n°1<br/>responsable d'État<br/>transferts"}}
  H2{{"Humain n°2<br/>responsable national<br/>commandes"}}
  SB["Bac à sable<br/>rien de réel"]

  API["API FastAPI (lot api)<br/>/runs · /actions/{id}/decision<br/>/runs/{id}/graph · /agents · /trace-graph"]
  WEB["Interface web Next.js (lot web)<br/>Logisticien · Directeur de magasin · Opérateur agents<br/>vue graphe des flux"]
  LF(["Langfuse Cloud<br/>1 trace / exécution · scores · coût"])

  M5 -->|chargement| CH
  OPEN -.->|en test| CH
  CH -->|SQL| SQL --> TS --> BT --> SIG
  SIG -->|écrit| CH
  SIG --> CA & TX & WI
  CA & TX & WI -->|transferts proposés| H1
  H1 -->|transferts décidés| SUP
  SUP -->|commandes proposées| H2
  H1 & H2 -->|approuvées| SB
  API <-->|lit / écrit| CH
  WEB <-->|JSON| API
  H1 -.- WEB
  H2 -.- WEB
  API -.->|traces + coût| LF
  AG -.->|générations| LF
  CHAIN -.->|spans| LF
```

## Lecture rapide
- **Les chiffres viennent de ClickHouse et de Timestral**, jamais des agents : un agent lit `signals` / `forecasts` et cite le `forecast_id` de chaque action.
- **Deux arrêts humains** : transferts (par État), puis commandes fournisseur (national). Les actions approuvées passent en `executed_sandbox`.
- **Tout est tracé** : une trace Langfuse par exécution, un span par étape, une génération par appel Mistral ; le coût par exécution s'affiche dans l'interface.
- Détail des contrats : `AGENTS.md` §5 ; extension proposée pour la vue graphe : `docs/api-graphe.md`.
