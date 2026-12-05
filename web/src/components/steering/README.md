# steering — parler aux agents, réviser leurs propositions

Pilotage en texte libre (issue #5) : l’humain écrit à l’agent qui a proposé une décision, l’agent
répond en texte et, si le message demande un changement, produit une **proposition révisée** qui
remplace l’ancienne (`superseded` → `superseded_by`, la nouvelle porte `supersedes` + `instruction`,
reste `pending` et repasse par la validation humaine).

| Export | Rôle |
|---|---|
| `SteerBox({ actionId, onRevised?, by?, className? })` | fil de conversation + zone de saisie + suggestions + carte « avant → après » |
| `SupersededNote({ action, onOpen?, className? })` | « Remplacée par la proposition révisée → » / « Révision de … à la demande de Maria : “…” » ; rien sinon |
| `AgentInstructionsEditor({ agent, by? })` | consignes permanentes d’un agent (déjà branché : onglet « Consignes » de la console) |
| `RevisionCard`, `revisionDiff`, `STEERING_STATUS_LABELS`, `STEERABLE_AGENTS` | briques réutilisables |

Les deux composants lisent l’exécution courante via `useRunContext()` : ils doivent être rendus sous
`RunProvider` (c’est le cas de toute l’app).

## Brancher dans l’inspecteur de décision

```tsx
import { SteerBox, SupersededNote } from '@/components/steering';

// dans DecisionInspector, sous l’en-tête de l’action :
<SupersededNote action={action} onOpen={(id) => openInspector(id)} />

// une section « Parler à l’agent » (après la justification / la décision humaine) :
<SteerBox actionId={action.action_id} onRevised={(newId) => openInspector(newId)} />
```

- `onRevised(newId)` est appelé par « Voir la nouvelle décision » (carte de révision) et par
  « Continuer sur la nouvelle proposition » (quand l’action affichée est remplacée) : il suffit d’y
  rouvrir l’inspecteur sur `newId`.
- Importer depuis `@/components/steering` (pas de cycle : `steering` importe `AgentBadge` depuis
  `@/components/decision-inspector/agent-badge` directement, jamais l’index de l’inspecteur).
- Le fil est partagé entre une action et ses révisions : l’inspecteur ouvert sur `act_tx_001_r1`
  montre toute la conversation depuis `act_tx_001`.
- La saisie se désactive d’elle-même, raison affichée : action décidée, remplacée, pas son étape
  (`decisionBlocker`), ou API sans pilotage (`NotAvailableError`).
- Une action `superseded` ne doit plus proposer Approuver / Refuser : `decisionBlocker` le fait déjà
  (« Déjà décidée : remplacée. »).

## Données

Hooks (`@/hooks/queries`) : `useAgentThread(actionId)`, `useSendAgentMessage(runId)`,
`useReviseAction(runId)`, `useAgentInstructions(agent)`, `usePutAgentInstructions()`. Une révision
invalide la run et ses vues dérivées (graphe, magasins, agents, trace).

API (`@/lib/api`) : `sendAgentMessage`, `getAgentThread`, `reviseAction`, `getAgentInstructions`,
`putAgentInstructions`. En mode réel, routes proposées (`POST/GET /actions/{id}/messages`,
`POST /actions/{id}/decision {decision:"revise"}`, `GET/PUT /agents/{agent}/instructions`) ; un
404 / 405 / 501 (422 pour `revise`) lève `NotAvailableError` → « Pilotage pas encore disponible côté
API », sans planter.

En mode factice, l’agent est un analyseur d’intentions déterministe (`src/lib/mock.ts`, section
« Steering mock ») : quantité (moitié, ±x %, « 250 unités »), magasin source / destination (même
État seulement, jamais d’alimentaire en transfert), passage en commande, urgent, niveau de service
(q90 → ≈ q95), stock de sécurité à la source ou à la destination, questions (pourquoi / combien /
fiabilité), sinon révision prudente −15 %.
