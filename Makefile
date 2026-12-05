.PHONY: up down logs ps install schema smoke approve ch weights lint models api test

up:            ## start Langfuse + ClickHouse (+ postgres/redis/minio)
	docker compose up -d
down:
	docker compose down
logs:
	docker compose logs -f langfuse-web langfuse-worker
ps:
	docker compose ps
install:
	uv sync
schema:
	uv run python -c "from hack import db; db.init_schema(); print('schema ok')"
weights:       ## pre-download all 4 Timestral sizes
	uv run python -c "from hack.forecast import load_model; [load_model(f'mistralai/Timestral-{s}') for s in ('5M','28M','123M','209M')]"
smoke:
	uv run python scripts/smoke_test.py
approve:
	uv run python scripts/approve.py
ch:            ## ClickHouse SQL shell
	docker compose exec clickhouse clickhouse-client --user $$(grep ^CH_USER .env | cut -d= -f2) --password $$(grep ^CH_PASSWORD .env | cut -d= -f2) --database hackathon
lint:
	uv run ruff check src scripts && uv run ruff format --check src scripts
models:        ## list Mistral model ids available to your key (find exact Large 4 id)
	uv run python -c "from hack.llm import client; print(sorted(m.id for m in client().models.list().data if 'large' in m.id or 'timestral' in m.id))"
api:           ## web API on http://localhost:8000 (docs: /docs). Mock data by default (HACK_ENGINE=mock)
	uv run uvicorn hack.api.app:app --reload --port 8000
test:
	uv run pytest -q
