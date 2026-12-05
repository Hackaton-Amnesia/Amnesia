// Joue le parcours de démo (demo/parcours.json) dans un navigateur automatique (Playwright) et dépose
// une capture par étape dans captures/, plus captures/rapport.json (erreurs console, durée par étape).
// Usage : node tools/capture.mjs            (URL de demo/parcours.json)
//         node tools/capture.mjs --url http://localhost:3000 --demo   (--demo ajoute ?demo=1 : graine fixe, IA en cache)
//         node tools/capture.mjs --via http://localhost:3331   (le navigateur reste sur l'adresse du parcours, localhost:3000,
//           mais chaque requête part vers ce serveur avec l'hôte d'origine : pour une machine où le port 3000 est pris ;
//           certaines routes, comme la voix, n'acceptent que l'hôte localhost:3000)
// Sans Playwright : explique quoi installer, ne plante pas. Les agents (testeur-parcours, jury-simule) regardent ensuite les images.
import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const dir = process.cwd();
const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
let parcours;
try { parcours = JSON.parse(readFileSync(join(dir, 'demo', 'parcours.json'), 'utf8')); }
catch { console.log('demo/parcours.json manquant ou invalide : écris le parcours à partir de demo/SCRIPT.md avant de capturer (format : { url, etapes: [...] }, lu plus bas dans ce script).'); process.exit(0); }
if (!parcours.etapes?.length) { console.log('demo/parcours.json n’a aucune étape : remplis-le à partir de demo/SCRIPT.md.'); process.exit(0); }

// Playwright vit dans track1/node_modules (le seul projet npm du dépôt) : on le charge depuis là.
let chromium;
try { ({ chromium } = createRequire(join(dir, 'track1', 'package.json'))('playwright')); }
catch { console.log('Playwright absent. Installe-le une fois, dans track1/ et sur une branche lot/ (il modifie track1/package.json) : npm i -D playwright && npx playwright install chromium'); process.exit(0); }

const base = (opt('--url') || parcours.url || 'http://localhost:3000').replace(/\/$/, '');
const demo = args.includes('--demo') ? '?demo=1' : '';
const out = join(dir, 'captures');
mkdirSync(out, { recursive: true });
const rapport = { base, debut: new Date().toISOString(), etapes: [], erreurs: [] };

const navigateur = await chromium.launch();
const page = await navigateur.newPage({ viewport: { width: 1280, height: 800 } });
const via = opt('--via')?.replace(/\/$/, '');
if (via) {
  const hote = new URL(base).host;
  await page.route((u) => u.origin === new URL(base).origin, async (route) => {
    const req = route.request();
    const rep = await route.fetch({ url: via + req.url().slice(base.length), headers: { ...req.headers(), host: hote } }).catch(() => null);
    if (rep) await route.fulfill({ response: rep }); else await route.abort();
  });
}
// Erreurs console retenues : celles du produit lui-même (pas favicon, pas les domaines tiers).
// absents_attendus (demo/parcours.json) : chemins dont le 404 est prévu (fichier local ignoré par git, avec un repli) ;
// seul le 404 de ces chemins exacts est ignoré, tout autre échec de chargement reste une erreur.
const attendus = new Set(parcours.absents_attendus || []);
const absentAttendu = (m) => { try { return /status of 404/.test(m.text()) && attendus.has(new URL(m.location().url).pathname); } catch { return false; } };
page.on('console', (m) => { if (m.type() === 'error' && !/favicon|ERR_BLOCKED_BY_CLIENT|googletagmanager|analytics/i.test(m.text()) && !absentAttendu(m)) rapport.erreurs.push({ etape: rapport.etapes.length, texte: m.text().slice(0, 300) + (m.location().url ? ` (${m.location().url.slice(0, 160)})` : '') }); });
page.on('pageerror', (e) => rapport.erreurs.push({ etape: rapport.etapes.length, texte: String(e.message).slice(0, 300) }));

for (const [k, e] of parcours.etapes.entries()) {
  const n = e.n ?? k + 1;
  const debut = Date.now();
  const r = { n, nom: e.nom, ok: true };
  try {
    for (const a of e.actions || []) {
      if (a.goto) await page.goto(base + a.goto + demo, { waitUntil: 'domcontentloaded', timeout: a.timeout || 20000 }); // pas networkidle : un flux SSE/WebSocket ne se tait jamais
      if (a.click) await page.click(a.click, { timeout: a.timeout || 10000 });
      if (a.fill) await page.fill(a.fill.selector, a.fill.texte, { timeout: a.timeout || 10000 });
      if (a.attendre) await page.waitForSelector(a.attendre, { timeout: a.timeout || 30000 });
      if (a.pause) await page.waitForTimeout(a.pause);
      if (a.touche) await page.keyboard.press(a.touche);
      if (a.avance) {
        // l'image d'un canvas change entre deux relevés espacés de ms (une animation ou une vidéo qui avance)
        const image = () => page.$eval(a.avance.selector, (c) => c.toDataURL('image/jpeg', 0.5));
        const avant = await image(); await page.waitForTimeout(a.avance.ms || 3000);
        if ((await image()) === avant) throw new Error(`${a.avance.selector} n'avance pas en ${a.avance.ms || 3000} ms`);
      }
      // script : code joué dans la page (par exemple un micro simulé) ; vrai : expression attendue vraie (une promesse est
      // attendue), relue toutes les 250 ms jusqu'au délai, pour ce qu'aucun sélecteur ne montre (dz.demo, l'adresse).
      if (a.script) await page.evaluate(a.script);
      if (a.vrai) {
        const fin = Date.now() + (a.timeout || 10000);
        while (!(await page.evaluate(a.vrai).catch(() => false))) {
          if (Date.now() > fin) throw new Error(`reste faux : ${a.vrai.slice(0, 120)}`);
          await page.waitForTimeout(250);
        }
      }
      if (a.api) { const rep = await page.request.fetch(base + a.api); r.api = { statut: rep.status(), corps: (await rep.text()).slice(0, 200) }; }
    }
    const fichier = join(out, `${String(n).padStart(2, '0')}-${(e.nom || 'etape').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`);
    await page.screenshot({ path: fichier, fullPage: false });
    r.capture = fichier;
  } catch (err) { r.ok = false; r.erreur = String(err.message).split('\n')[0].slice(0, 200); }
  r.ms = Date.now() - debut;
  rapport.etapes.push(r);
  console.log(`${r.ok ? '✅' : '❌'} étape ${n} ${e.nom || ''} (${r.ms} ms)${r.erreur ? ' : ' + r.erreur : ''}`);
}
await navigateur.close();
rapport.fin = new Date().toISOString();
writeFileSync(join(out, 'rapport.json'), JSON.stringify(rapport, null, 1));
console.log(`${rapport.erreurs.length} erreur(s) console · rapport : captures/rapport.json`);
process.exit(rapport.etapes.every((e) => e.ok) && !rapport.erreurs.length ? 0 : 1);
