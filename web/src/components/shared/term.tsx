'use client';

// Jargon explained once, everywhere: <Term id="mase">MASE</Term> renders the word with a dotted
// underline; hovering (or focusing) it opens a HoverCard with a plain-French definition.
// <TermHelp id="..."/> is the icon-only variant (ⓘ) for places where the word is already plain.

import { CircleHelpIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { cn } from '@/lib/utils';

export interface GlossaryEntry {
  /** Title shown in the card. */
  title: string;
  /** 1–2 concrete sentences, plain French. */
  body: string;
  /** Optional concrete example (shown muted). */
  example?: string;
}

export const GLOSSARY = {
  mediane: {
    title: 'Médiane',
    body: 'La quantité la plus probable : la vraie demande a une chance sur deux d’être au-dessus, une sur deux d’être en dessous.',
    example: '« 310 (médiane) » : on vise 310 unités dans le cas typique.',
  },
  q90: {
    title: 'q90 (quantile 90)',
    body: 'Une quantité prudente : la vraie demande ne la dépasse qu’une fois sur dix. Prendre le q90, c’est se couvrir contre une bonne surprise de ventes.',
    example: '« 310 · 420 » = 310 à la médiane, 420 au q90.',
  },
  couverture: {
    title: 'Couverture q10–q90',
    body: 'Part des jours où la vraie demande tombe dans la fourchette prévue (entre le q10 et le q90). Une fourchette honnête couvre environ 80 % des jours : cible entre 70 et 90 %.',
  },
  mase: {
    title: 'MASE (erreur face au naïf)',
    body: 'L’erreur de la prévision divisée par celle du naïf saisonnier. En dessous de 1, on fait mieux que « refaire la même semaine que l’an dernier » ; 0,82 = 18 % d’erreur en moins.',
  },
  naif: {
    title: 'Naïf saisonnier',
    body: 'La prévision la plus simple possible : on suppose que chaque jour se vend comme le même jour de la semaine précédente. C’est la référence à battre.',
  },
  fiabilite: {
    title: 'Fiabilité de la prévision',
    body: 'Verdict calculé dans le code, pas par le modèle, à partir du backtest : « fiable » si la prévision bat le naïf saisonnier ET si la fourchette couvre 70–90 % des jours ; « à surveiller » si une seule condition tient ; « pas fiable » si aucune.',
  },
  fiable: {
    title: 'Fiable',
    body: 'Sur les 28 jours cachés du backtest, la prévision bat le naïf saisonnier (MASE < 1) et la vraie demande tombe dans la fourchette q10–q90 entre 70 et 90 % du temps.',
  },
  a_surveiller: {
    title: 'À surveiller',
    body: 'Une seule des deux conditions tient (battre le naïf saisonnier, ou une fourchette bien calibrée). À vérifier avant d’engager de grosses quantités.',
  },
  pas_fiable: {
    title: 'Pas fiable',
    body: 'Ni l’une ni l’autre : la prévision ne bat pas le naïf saisonnier et sa fourchette couvre mal la vraie demande. L’agent le dit et reste prudent.',
  },
  backtest: {
    title: 'Backtest',
    body: 'On cache au modèle les 28 derniers jours avant la date rejouée, on lui demande de les prévoir, puis on compare à ce qui s’est vraiment vendu. C’est ce qui dit de combien on se trompe.',
  },
  signal: {
    title: 'Signal (besoin / excédent)',
    body: 'Comparaison automatique stock contre demande prévue sur 28 jours. « Besoin » : le stock ne couvrira pas la demande ; « excédent » : il en reste trop, de quoi aider un autre magasin.',
  },
  besoin: {
    title: 'Besoin',
    body: 'Le stock du magasin ne couvrira pas la demande prévue sur 28 jours : rupture probable sans transfert ni commande.',
  },
  excedent: {
    title: 'Excédent',
    body: 'Le magasin a plus de stock que la demande prévue sur 28 jours : il peut en céder à un magasin du même État.',
  },
  jours_rupture: {
    title: 'Jours avant rupture',
    body: 'Nombre de jours avant que le stock simulé tombe à zéro si la demande suit la médiane. En rouge sous 14 jours ; « > 28 j » = pas de rupture sur l’horizon prévu.',
  },
  transfert: {
    title: 'Transfert',
    body: 'Déplacer du stock d’un magasin en excédent vers un magasin en besoin, toujours dans le même État. Proposé par l’agent d’État ; l’alimentaire n’est jamais transféré.',
  },
  commande: {
    title: 'Commande fournisseur',
    body: 'Achat auprès du fournisseur quand aucun transfert ne suffit (ou pour l’alimentaire). Proposée par le superviseur après les décisions sur les transferts.',
  },
  bac_a_sable: {
    title: 'Bac à sable',
    body: 'Une copie isolée du système où les actions approuvées sont « exécutées ». Rien de réel ne part : aucun camion, aucune commande.',
  },
  arret_humain: {
    title: 'Arrêt humain',
    body: 'Point où l’exécution s’arrête et attend une signature : n° 1 pour les transferts, n° 2 pour les commandes fournisseur. L’agent propose, l’humain approuve, modifie ou refuse.',
  },
  snap: {
    title: 'SNAP',
    body: 'Programme américain d’aide alimentaire. Les jours de versement font monter les ventes d’alimentaire : la prévision en tient compte.',
  },
  stock_simule: {
    title: 'Stock simulé',
    body: 'Le jeu de données M5 (Walmart) ne contient que des ventes, pas de stock. Le stock de départ est donc généré ; les ventes et les prévisions, elles, sont réelles.',
  },
  as_of: {
    title: 'Date rejouée (« aujourd’hui »)',
    body: 'On rejoue le passé : le système fait comme si on était ce jour-là et ne voit aucune donnée après. Cela permet de vérifier ensuite ce qui s’est vraiment passé.',
  },
  agent_etat: {
    title: 'Agent d’État',
    body: 'Un agent IA par État (Californie, Texas, Wisconsin). Il lit les signaux de ses magasins et propose des transferts entre eux. Il ne voit que son périmètre.',
  },
  superviseur: {
    title: 'Superviseur',
    body: 'L’agent qui arbitre au niveau national : il lit les rapports des agents d’État et les transferts décidés, puis propose les commandes fournisseur.',
  },
  agent_rayon: {
    title: 'Agent de rayon',
    body: 'Un agent spécialisé sur un rayon (ex. Maison 1). Il apporte le détail produit aux agents d’État.',
  },
  langfuse: {
    title: 'Langfuse',
    body: 'L’outil de traçage : chaque appel d’agent, chaque requête, sa durée et son coût y sont enregistrés. Un lien ouvre la trace de cette exécution.',
  },
  timestral: {
    title: 'Timestral',
    body: 'Le modèle de prévision de séries temporelles. Il donne, pour chaque produit et magasin, une demande future sous forme de fourchette (q10, médiane, q90).',
  },
  wql: {
    title: 'WQL',
    body: 'Erreur moyenne sur toute la fourchette (q10, médiane, q90), pondérée par les volumes. Plus c’est bas, mieux c’est.',
  },
  execution: {
    title: 'Exécution',
    body: 'Un passage complet du système pour une date rejouée : prévision, agents d’État, validation des transferts, superviseur, validation des commandes.',
  },
} satisfies Record<string, GlossaryEntry>;

export type TermId = keyof typeof GLOSSARY;

function TermCard({ id }: { id: TermId }) {
  const entry: GlossaryEntry = GLOSSARY[id];
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-semibold text-foreground">{entry.title}</span>
      <p className="text-sm leading-relaxed text-muted-foreground">{entry.body}</p>
      {entry.example && <p className="text-xs text-muted-foreground/80">{entry.example}</p>}
    </div>
  );
}

/**
 * A jargon word with a dotted underline and a HoverCard definition.
 * `<Term id="mase">MASE</Term>`; children default to the glossary title.
 */
export function Term({
  id,
  children,
  className,
}: {
  id: TermId;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <HoverCard openDelay={150} closeDelay={80}>
      <HoverCardTrigger asChild>
        <span
          tabIndex={0}
          className={cn('term focus-visible:rounded-sm focus-visible:outline-2', className)}
        >
          {children ?? GLOSSARY[id].title}
        </span>
      </HoverCardTrigger>
      <HoverCardContent className="z-[1200] w-80 p-3.5" side="top" align="start">
        <TermCard id={id} />
      </HoverCardContent>
    </HoverCard>
  );
}

/** Icon-only help (ⓘ) opening the same definition, or custom content. */
export function TermHelp({
  id,
  children,
  label = 'Explication',
  className,
}: {
  id?: TermId;
  /** Custom card content (instead of a glossary entry). */
  children?: ReactNode;
  label?: string;
  className?: string;
}) {
  return (
    <HoverCard openDelay={100} closeDelay={80}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className={cn(
            'inline-flex size-4 shrink-0 cursor-help items-center justify-center rounded-full text-muted-foreground/70 transition-colors hover:text-primary focus-visible:outline-2',
            className,
          )}
          onClick={(e) => e.stopPropagation()}
        >
          <CircleHelpIcon className="size-3.5" />
        </button>
      </HoverCardTrigger>
      <HoverCardContent className="z-[1200] w-80 p-3.5" side="top" align="start">
        {id ? <TermCard id={id} /> : children}
      </HoverCardContent>
    </HoverCard>
  );
}
