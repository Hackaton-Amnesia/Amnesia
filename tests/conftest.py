"""Les tests écrivent dans une base à part, jamais dans `hackathon`.

Chaque lancement a SA base (`hackathon_test_<utilisateur>_<pid>`) : plusieurs personnes peuvent
lancer les tests en même temps sur le ClickHouse partagé sans supprimer la base des autres.
Pour imposer un nom : `CH_TEST_DATABASE`.

Hôte et mot de passe : ceux de `.env`, ou `CH_HOST`/`CH_PORT`/`CH_PASSWORD` dans l'environnement.
Sans ClickHouse joignable, les tests qui en ont besoin sont sautés.

Les tests n'envoient rien à Langfuse : le client est coupé ici, avant tout import de `hack`. Il est
unique par processus, donc le couper plus tard (dans un fichier de test) n'a plus d'effet.
"""

import getpass
import os
import re

os.environ["LANGFUSE_TRACING_ENABLED"] = "false"

_user = re.sub(r"[^a-z0-9]", "", getpass.getuser().lower())[:16] or "x"
os.environ["CH_DATABASE"] = (
    os.environ.get("CH_TEST_DATABASE") or f"hackathon_test_{_user}_{os.getpid()}"
)
