# Le harnais d'outils (lot `harness`)

Il fait tourner un agent Mistral jusqu'au bout : il présente les outils au modèle, exécute ceux que le modèle appelle, lui renvoie les résultats, recommence, puis valide la réponse finale. Chaque étape est tracée dans Langfuse.

Pour écrire un agent, il suffit de trois choses : **des outils**, **la forme de la réponse**, **des consignes**.

```python
from pydantic import BaseModel
from hack import db
from hack.harness import run_agent, tool


class StateReport(BaseModel):          # 1. la forme de la réponse
    state: str
    summary: str
    transfers: list[str]


@tool                                   # 2. un outil = une fonction typée avec une docstring
def get_signals(state: str, kind: str = "need") -> list[dict]:
    """Signaux de besoin ou d'excédent des magasins d'un État. kind : need ou surplus."""
    res = db.client().query("SELECT ... WHERE state_id = {s:String}", parameters={"s": state})
    return [dict(zip(res.column_names, row, strict=True)) for row in res.result_rows]


result = run_agent(                     # 3. les consignes
    name="state_agent_TX",
    run_id=run_id,
    system="Tu es le planificateur des stocks du Texas. ...",
    user="Voici la date du jour : 2016-04-24. Propose les transferts.",
    tools=[get_signals],
    output_model=StateReport,
)
result.output        # un StateReport validé
result.steps         # chaque appel d'outil : nom, arguments, résultat ou erreur, durée
result.tokens_in, result.tokens_out, result.cost_usd, result.duration_ms
```

Un exemple complet qui tourne sur la vraie base : `scripts/harness_demo.py`.

## Écrire un bon outil

- **La docstring est lue par le modèle** : dites ce que l'outil renvoie et le format des arguments (`store_id` comme `TX_1`). Sans docstring, `@tool` refuse la fonction.
- **Les types de la signature font le schéma** : un argument sans valeur par défaut est obligatoire.
- **Renvoyez des données simples** (listes, dictionnaires, nombres, texte). Au-delà de 12 000 caractères le résultat est coupé : agrégez en SQL plutôt que de renvoyer des milliers de lignes.
- **Une erreur ne casse rien** : si l'outil lève une exception, le modèle reçoit `ERREUR : ...` et peut se corriger.
- **Pour proposer une action**, l'outil appelle `hack.actions.propose(...)` et renvoie l'`action_id`. Un outil ne doit jamais exécuter une action réelle.

## Ce que le harnais garantit

| Situation | Ce qui se passe |
|---|---|
| Le modèle appelle un outil inconnu | refusé, la liste des outils disponibles lui est renvoyée |
| Arguments invalides | refusés, l'erreur de validation lui est renvoyée |
| Réponse finale invalide | une seule relance avec l'erreur, puis `InvalidOutput` |
| Le modèle tourne en rond | `MaxStepsExceeded` après `max_steps` appels (8 par défaut) |
| L'agent consomme trop | `BudgetExceeded` au-delà de `max_total_tokens` (60 000 par défaut) |

Les trois erreurs héritent de `AgentError`.

## Dans Langfuse

```
<votre trace>
└─ state_agent_TX            (agent)
   ├─ mistral.chat           (génération : tokens)
   ├─ tool.get_signals       (outil : arguments, résultat, durée)
   └─ mistral.chat
```

Appelez `run_agent` depuis une fonction décorée `@observe` (voir `hack.tracing`) pour que tous les agents d'une exécution soient dans la même trace.

## Modèle et coût

- Le modèle est celui de `MISTRAL_LARGE_MODEL` dans `.env`. **Pour développer** : `MISTRAL_LARGE_MODEL=mistral-small-latest`. Pour la démo : `mistral-large-4`.
- `result.cost_usd` est une **estimation** à partir des prix de `src/hack/harness/pricing.py`, relevés sur des listes publiques le 5 décembre : à vérifier sur mistral.ai/pricing avant de citer un chiffre au jury. Modèle sans prix connu : `None`.
- Mesuré le 5 décembre, un agent avec un appel d'outil : environ 0,0002 $ sur `mistral-small-latest`, 0,002 $ sur `mistral-large-4`.

## Tester sans réseau

`run_agent(..., llm=faux_modele)` : `faux_modele(messages, outils)` renvoie un `LLMReply`. Voir `tests/test_harness.py`.
