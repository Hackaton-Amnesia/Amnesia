"""Lot data : ventes M5 dans ClickHouse, hiérarchie, stock simulé, sélection des séries."""

from hack.data.inventory import build_inventory
from hack.data.m5 import M5_URL, build_series_meta, init_schema, load_m5, stats
from hack.data.series import as_of_bounds, select_series

__all__ = [
    "M5_URL",
    "as_of_bounds",
    "build_inventory",
    "build_series_meta",
    "init_schema",
    "load_m5",
    "select_series",
    "stats",
]
