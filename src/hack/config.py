"""Settings loaded from .env (project root)."""

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[2]
load_dotenv(ROOT / ".env")


def _bool(name: str, default: str = "false") -> bool:
    return os.getenv(name, default).strip().lower() in {"1", "true", "yes"}


@dataclass(frozen=True)
class Settings:
    mistral_api_key: str = os.getenv("MISTRAL_API_KEY", "")
    mistral_model: str = os.getenv("MISTRAL_LARGE_MODEL", "mistral-large-4").split("#")[0].strip()
    timestral_model: str = os.getenv("TIMESTRAL_MODEL", "mistralai/Timestral-209M")
    timestral_device: str = os.getenv("TIMESTRAL_DEVICE", "cpu")
    ch_host: str = os.getenv("CH_HOST", "localhost")
    ch_port: int = int(os.getenv("CH_PORT", "8123"))
    ch_user: str = os.getenv("CH_USER", "default")
    ch_password: str = os.getenv("CH_PASSWORD", "")
    ch_database: str = os.getenv("CH_DATABASE", "hackathon")
    ch_secure: bool = _bool("CH_SECURE")


settings = Settings()
