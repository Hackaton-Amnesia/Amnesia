// Prépare la machine d'un coéquipier, sans rien lui demander. Lancé par le hook de début de session (idempotent, rapide),
// ou à la main : node tools/preparer.mjs
// 1) crochets git du dépôt (.githooks) ; 2) .env et web/.env créés depuis leurs modèles s'ils manquent ; 3) dépendances npm si package.json
// et pas de node_modules ; 4) vérifie gh (GitHub CLI) et git user.name, et dit quoi faire si ça manque. Jamais de valeur de .env affichée.
import { execSync } from 'node:child_process';
import { existsSync, copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const run = (cmd) => execSync(cmd, { cwd: dir, encoding: 'utf8', stdio: 'pipe', shell: true }).trim();
const notes = [];

// 1) crochets git
try {
  if (run('git config core.hooksPath') !== '.githooks') { run('git config core.hooksPath .githooks'); notes.push('crochets git branchés (.githooks)'); }
} catch { try { run('git config core.hooksPath .githooks'); notes.push('crochets git branchés (.githooks)'); } catch {} }

// 1 bis) crochets exécutables (git ignore un crochet sans le bit x sur macOS et Linux)
try { if (process.platform !== 'win32') run('chmod +x .githooks/pre-commit .githooks/pre-push'); } catch {}

// 2) .env : créés depuis leurs modèles. `.env` (outillage, facultatif) reste fermé ; `web/.env` (clés de l'application)
//    s'ouvre dans l'éditeur pour que l'humain le remplisse, jamais dans le chat.
if (!existsSync(join(dir, '.env')) && existsSync(join(dir, '.env.example'))) copyFileSync(join(dir, '.env.example'), join(dir, '.env'));
const t1 = join(dir, 'web');
if (!existsSync(join(t1, '.env')) && existsSync(join(t1, '.env.example'))) {
  copyFileSync(join(t1, '.env.example'), join(t1, '.env'));
  notes.push('web/.env créé depuis son modèle : remplis-le dans ton éditeur (il vient de s’ouvrir), ou remplace-le par le .env de « Mes accès équipe »');
  const ouvrir = process.platform === 'win32' ? ['code .env', 'notepad .env'] : process.platform === 'darwin' ? ['code .env', 'open -e .env'] : ['code .env', 'xdg-open .env'];
  for (const c of ouvrir) { try { execSync(c, { cwd: t1, stdio: 'ignore', shell: true, timeout: 5000 }); break; } catch {} }
}

// 3) dépendances
if (existsSync(join(t1, 'package.json')) && !existsSync(join(t1, 'node_modules'))) {
  try { execSync('npm ci --no-audit --no-fund --silent', { cwd: t1, stdio: 'pipe', shell: true }); notes.push('dépendances npm installées (web)'); }
  catch (e) { notes.push(`npm ci a échoué dans web : ${String(e.message).split('\n')[0].slice(0, 100)}`); }
}
// 3 bis) Python (racine) : environnement créé par uv s'il manque
if (existsSync(join(dir, 'pyproject.toml')) && !existsSync(join(dir, '.venv'))) {
  try { execSync('uv sync --quiet', { cwd: dir, stdio: 'pipe', shell: true }); notes.push('environnement Python créé (.venv)'); }
  catch { notes.push('uv absent ou en échec : installe uv (https://docs.astral.sh/uv/) puis `uv sync`'); }
}

// 4) identité et GitHub
try { if (!run('git config user.name')) notes.push('git ne connaît pas ton nom : git config --global user.name "Prénom" ; git config --global user.email "mail"'); }
catch { notes.push('git ne connaît pas ton nom : git config --global user.name "Prénom" ; git config --global user.email "mail"'); }
let ghInstalle = true;
try { run('gh --version'); } catch { ghInstalle = false; notes.push('GitHub CLI absent : installe `gh` (https://cli.github.com), sinon les tickets ne sont pas lus'); }
if (ghInstalle) { try { run('gh auth status'); } catch { notes.push('GitHub CLI non connecté : lance `gh auth login` (navigateur), sinon les tickets ne sont pas lus'); } }
// web/ : Node 22.18 conseillé (lecture de .env et exécution directe du TypeScript)
try { const [M, m] = run('node -v').replace(/^v/, '').split('.').map(Number); if (M < 22 || (M === 22 && m < 18)) notes.push(`Node ${M}.${m} trop ancien : il faut Node 22.18 ou plus`); } catch {}

if (notes.length) console.log('Préparation : ' + notes.join(' · '));
else console.log('Préparation : tout est en place.');
