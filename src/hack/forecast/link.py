"""Accès SQL pour les bases magasin.

Le client de l'application (`hack.db`) est essayé en premier. Si `localhost:8123`
refuse, on passe par l'API Query de ClickHouse Cloud avec les clés déjà dans `.env`.
Les secrets ne sont pas recopiés dans les messages d'erreur.
"""

import base64
import json
import os
import socket
import time
import urllib.error
import urllib.request
from http.client import RemoteDisconnected

from hack import db
from hack.config import settings
from hack.forecast.stores import PRED_COLUMNS, insert_sql

_SERVICE: str | None = None


def _redact(text: str) -> str:
    redacted = text
    for name in ("CLICKHOUSE_CLOUD_API_KEY", "CLICKHOUSE_CLOUD_API_SECRET", "CH_PASSWORD"):
        secret = os.getenv(name, "")
        if secret:
            redacted = redacted.replace(secret, "***")
    return redacted


class NativeStore:
    """Le client ClickHouse déjà configuré par `hack.db`."""

    def __init__(self, client) -> None:
        self._client = client

    def command(self, sql: str) -> None:
        self._client.command(sql)

    def query(self, sql: str) -> list[dict]:
        result = self._client.query(sql)
        return [dict(zip(result.column_names, row, strict=True)) for row in result.result_rows]

    def insert(self, table: str, rows: list[dict]) -> None:
        columns = list(PRED_COLUMNS)
        self._client.insert(
            table, [[row[column] for column in columns] for row in rows], column_names=columns
        )


class CloudStore:
    """API `queries.clickhouse.cloud` du service nommé Amnesia."""

    def __init__(self, service_id: str, key: str, secret: str) -> None:
        self._service_id = service_id
        self._token = base64.b64encode(f"{key}:{secret}".encode()).decode()

    def command(self, sql: str) -> None:
        self._post(sql)

    def query(self, sql: str) -> list[dict]:
        payload = self._post(sql)
        rows = payload.get("data") or []
        return rows if isinstance(rows, list) else []

    def insert(self, table: str, rows: list[dict]) -> None:
        self.command(insert_sql(table, rows))

    def _post(self, sql: str) -> dict:
        url = f"https://queries.clickhouse.cloud/service/{self._service_id}/run?format=JSON"
        request = urllib.request.Request(
            url,
            data=json.dumps({"sql": sql}).encode(),
            headers={
                "Authorization": f"Basic {self._token}",
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
            method="POST",
        )
        last_error = "connexion interrompue"
        for attempt in range(3):
            try:
                with urllib.request.urlopen(request, timeout=180) as response:
                    raw = response.read().decode()
                break
            except urllib.error.HTTPError as exc:
                body = exc.read().decode()[:500]
                raise RuntimeError(f"ClickHouse Cloud HTTP {exc.code}: {_redact(body)}") from None
            except (
                urllib.error.URLError,
                RemoteDisconnected,
                TimeoutError,
                ConnectionError,
            ) as exc:
                reason = exc.reason if isinstance(exc, urllib.error.URLError) else exc
                last_error = _redact(str(reason))
                if attempt == 2:
                    raise RuntimeError(f"ClickHouse Cloud injoignable: {last_error}") from None
                time.sleep(1.5 * (attempt + 1))
        else:
            raise RuntimeError(f"ClickHouse Cloud injoignable: {last_error}")
        if not raw.strip():
            return {}
        return json.loads(raw)


def _cloud_service_id(key: str, secret: str) -> str:
    global _SERVICE
    if _SERVICE:
        return _SERVICE
    token = base64.b64encode(f"{key}:{secret}".encode()).decode()
    headers = {"Authorization": f"Basic {token}", "Accept": "application/json"}

    def get(url: str) -> dict:
        request = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)

    orgs = get("https://api.clickhouse.cloud/v1/organizations").get("result") or []
    for org in orgs:
        services = (
            get(f"https://api.clickhouse.cloud/v1/organizations/{org['id']}/services").get("result")
            or []
        )
        for service in services:
            if service.get("name") == "Amnesia" and service.get("id"):
                _SERVICE = str(service["id"])
                return _SERVICE
    raise RuntimeError("service ClickHouse Cloud « Amnesia » introuvable")


def _port_open(host: str, port: int, timeout: float = 1.0) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _native_or_none() -> NativeStore | None:
    # `clickhouse_connect` retente longtemps quand le port est fermé. Un coup d'œil TCP
    # suffit pour basculer sur le cloud.
    if not settings.ch_secure and not _port_open(settings.ch_host, settings.ch_port):
        return None
    try:
        client = db.client()
        client.command("SELECT 1")
    except Exception:  # noqa: BLE001 - le port répond mais la session échoue : on tente le cloud
        return None
    return NativeStore(client)


def store_client():
    """Client SQL des bases magasin : natif si le port répond, sinon le cloud de `.env`."""
    native = _native_or_none()
    if native is not None:
        return native
    key = os.getenv("CLICKHOUSE_CLOUD_API_KEY", "")
    secret = os.getenv("CLICKHOUSE_CLOUD_API_SECRET", "")
    if not key or not secret:
        raise ConnectionError("ClickHouse injoignable et clés cloud absentes")
    return CloudStore(_cloud_service_id(key, secret), key, secret)
