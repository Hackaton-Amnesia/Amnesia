// Vérification du projet Amnesia : `make lint` (+ pytest si tests/) à la racine, scripts npm de web/, puis les commandes
// du ticket du lot (ligne **Vérification**, lues par tools/lot.mjs). Code 1 si l'une échoue.
import { execSync, execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { trouverTicket } from './lot.mjs';

const dir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const etapes = []; // [nom, commande, dossier]
let projets = 0;

// Adapté à Amnesia : le Python est à la racine (pyproject.toml, paquet src/hack), l'interface dans web/ (npm).
const web = join(dir, 'web');
if (existsSync(join(web, 'package.json'))) {
  projets++;
  const scripts = JSON.parse(readFileSync(join(web, 'package.json'), 'utf8')).scripts || {};
  const noms = scripts.verifier ? ['verifier'] : ['lint', 'typecheck', 'test', 'build'].filter((s) => scripts[s]);
  if (!noms.length) { console.log('❌ web/package.json sans script lint/typecheck/test/build/verifier : une vérification vide n’est pas verte. Ajoute au moins un script.'); process.exit(1); }
  for (const s of noms) etapes.push([`web · ${s}`, `npm run ${s} --silent`, web]);
}

if (existsSync(join(dir, 'pyproject.toml'))) {
  projets++;
  const avant = etapes.length;
  const make = existsSync(join(dir, 'Makefile')) && /^lint:/m.test(readFileSync(join(dir, 'Makefile'), 'utf8'));
  if (make) etapes.push(['python · make lint', 'make lint', dir]);
  else if (/^\[tool\.ruff/m.test(readFileSync(join(dir, 'pyproject.toml'), 'utf8'))) etapes.push(['python · ruff', 'uv run ruff check .', dir]);
  if (existsSync(join(dir, 'tests'))) etapes.push(['python · pytest', 'uv run pytest -q', dir]);
  if (etapes.length === avant) { console.log('❌ pyproject.toml sans `make lint`, [tool.ruff] ni dossier tests/ : une vérification vide n’est pas verte.'); process.exit(1); }
}

if (!projets) { console.log('Pas de web/package.json ni de pyproject.toml : pas encore de projet à vérifier.'); process.exit(0); }

try {
  const branche = execFileSync('git', ['branch', '--show-current'], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
  if (/^lot\//.test(branche)) {
    const ticket = trouverTicket(branche.slice(4), dir);
    for (const [k, cmd] of (ticket?.verification || []).entries()) etapes.push([`lot ${branche.slice(4)}${k ? ' ' + (k + 1) : ''}`, cmd, dir]);
  }
} catch {}

let ok = true;
for (const [nom, cmd, cwd] of etapes) {
  const debut = Date.now();
  try {
    execSync(cmd, { cwd, stdio: 'pipe', encoding: 'utf8', shell: true, env: { ...process.env, CI: '1', FORCE_COLOR: '0' } });
    console.log(`✅ ${nom} (${((Date.now() - debut) / 1000).toFixed(1)} s)`);
  } catch (e) {
    ok = false;
    const log = `${e.stdout || ''}\n${e.stderr || ''}`.trim().split('\n').slice(-25).join('\n');
    console.log(`❌ ${nom} a échoué :\n${log}`);
    break;
  }
}
process.exit(ok ? 0 : 1);
