"""Les tests écrivent dans une base à part (`hackathon_test`), jamais dans `hackathon`.

Hôte et mot de passe : ceux de `.env`, ou `CH_HOST`/`CH_PORT`/`CH_PASSWORD` dans l'environnement.
Sans ClickHouse joignable, les tests qui en ont besoin sont sautés.
"""

import os

os.environ["CH_DATABASE"] = os.environ.get("CH_TEST_DATABASE", "hackathon_test")
