"""Shapes exchanged with the web UI. Contract: AGENTS.md section 5.4."""

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

RunStatus = Literal[
    "forecasting",
    "state_planning",
    "awaiting_state_approval",
    "supervising",
    "awaiting_supervisor_approval",
    "done",
    "failed",
]
Reliability = Literal["reliable", "watch", "unreliable"]
ActionStatus = Literal["pending", "approved", "rejected", "executed_sandbox"]
Decision = Literal["approve", "edit", "reject"]


class RunCreate(BaseModel):
    as_of: date | None = None
    states: list[Literal["CA", "TX", "WI"]] | None = None


class RunCreated(BaseModel):
    run_id: str


class Alert(BaseModel):
    state_id: str
    store_id: str
    cat_id: str
    item_id: str
    series_id: str
    days_to_stockout: int
    reliability: Reliability


class Need(BaseModel):
    store_id: str
    item_id: str
    qty_median: float
    qty_q90: float


class Action(BaseModel):
    action_id: str
    run_id: str
    # "briefing": the supervisor's note to the human (lot agents). Read and acknowledged like a
    # decision; it carries no quantity and draws no flow.
    kind: Literal["transfer", "order", "briefing"]
    stage: Literal["state", "supervisor"]
    state_id: str
    item_id: str
    cat_id: str
    series_id: str
    from_store: str | None = None  # transfers only
    to_store: str | None = None  # transfers only
    store_id: str | None = None  # orders only: the store that receives the goods
    qty_median: float
    qty_q90: float
    qty_decided: float | None = None  # what the human signed off
    reason: str
    forecast_id: str
    reliability: Reliability
    proposed_by: str
    status: ActionStatus = "pending"
    decision: Decision | None = None
    decided_by: str = ""
    decided_at: datetime | None = None
    payload: dict = {}  # everything the agent wrote, including fields this API does not know yet


class StateReport(BaseModel):
    model_config = ConfigDict(extra="allow")  # the agents lot may add fields: pass them through

    state: str
    summary: str
    alerts: list[Alert] = []
    transfers: list[str] = []  # action ids
    unmet_needs: list[Need] = []


class SupervisorReport(BaseModel):
    model_config = ConfigDict(extra="allow")  # briefing, ruptures_acceptees, budget...

    summary: str
    orders: list[str] = []  # action ids
    notes: str = ""


class TimelineStep(BaseModel):
    step: str
    agent: str
    status: Literal["running", "waiting_human", "done"]
    started_at: datetime
    duration_ms: int | None = None
    tokens_in: int = 0
    tokens_out: int = 0
    cost_usd: float = 0.0
    summary: str = ""
    model: str = ""  # model that ran this step, when one did
    langfuse_url: str | None = None  # deep link to this step in the Langfuse trace


class SeriesMiss(BaseModel):
    series_id: str
    mase: float  # Timestral
    naive_mase: float  # référence saisonnière naïve, même série, même run


class BacktestMisses(BaseModel):
    """Où la prévision a fait pire que la référence naïve : l'honnêteté sur les ratés."""

    n_worse_than_naive: int = 0
    share_worse_than_naive: float | None = None  # None quand aucune série n'est comparable
    worst: list[SeriesMiss] = []  # au plus 5, les plus gros écarts d'abord


class BacktestSummary(BaseModel):
    horizon_days: int
    n_series: int
    mase: float  # below 1 = better than the seasonal-naive baseline
    wql: float
    coverage_80: float  # share of actuals inside q10..q90, nominal 0.80
    naive_mase: float = 1.0
    misses: BacktestMisses | None = None  # None = pas encore calculé pour ce run


class Impact(BaseModel):
    """Ce que les actions approuvées couvrent. Calculé dans hack.api.impact, sans modèle."""

    needs_total: int = 0  # alertes de rupture du run
    needs_covered: int = 0  # ciblées par une action approuvée (executed_sandbox)
    needs_pending: int = 0
    needs_rejected: int = 0
    needs_uncovered: int = 0  # aucune action
    units_secured: float = 0.0  # somme des qty_decided approuvées (transferts et commandes)
    units_at_stake_median: float = 0.0  # somme des qty_median, tous statuts
    units_at_stake_q90: float = 0.0  # somme des max(qty_q90, qty_median), tous statuts
    revenue_protected_usd: float | None = None  # None quand le prix est inconnu
    prices_known: bool = False  # prix M5 (Kaggle) lus dans m5_prices
    summary: str = ""


class Run(BaseModel):
    run_id: str
    as_of: date
    status: RunStatus
    created_at: datetime
    updated_at: datetime
    alerts: list[Alert] = []
    states: dict[str, StateReport] = {}
    supervisor: SupervisorReport | None = None
    actions: list[Action] = []
    timeline: list[TimelineStep] = []
    backtest: BacktestSummary | None = None
    impact: Impact | None = None
    cost_usd: float = 0.0
    langfuse_trace_url: str | None = None
    stock_source: str = "synthetic"  # M5 has no inventory: stock levels are simulated
    mock: bool = False  # true when at least one stage below is a stub
    stages: dict[str, str] = {}  # forecast / agents -> "real" | "stub"
    trace_id: str | None = None
    error: str | None = None  # set when status = failed


class RunSummary(BaseModel):
    run_id: str
    as_of: date
    status: RunStatus
    created_at: datetime
    n_alerts: int
    n_pending: int


class DecisionIn(BaseModel):
    decision: Decision
    by: str = Field(min_length=1, description="Name of the human who decides")
    qty: float | None = Field(default=None, gt=0, description="Required when decision = edit")


class Points(BaseModel):
    ts: list[date]
    value: list[float]


class Fan(BaseModel):
    ts: list[date]
    median: list[float]
    q10: list[float]
    q90: list[float]


class BacktestWindow(Fan):
    actual: list[float]


class Forecast(BaseModel):
    series_id: str
    horizon_days: int
    step: Literal["day", "week"]
    made_at: datetime
    model_size: str
    forecast_id: str
    history: Points
    forecast: Fan
    backtest: BacktestWindow  # the last 28 days before as_of, hidden from the model
    mock: bool = False  # true = placeholder curve, not a Timestral forecast


class InstructionsIn(BaseModel):
    """PUT /agents/{agent}/instructions (issue #5): standing instructions for one agent."""

    text: str = Field(max_length=4000)
    by: str = Field(min_length=1, description="Name of the human who writes them")
