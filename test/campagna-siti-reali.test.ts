import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, type Browser } from 'playwright';
import { stringify } from 'yaml';
import { analyzeBanner, pickPolicyLink } from '../src/cmp/analysis.js';
import { TEXTS, isPreferences, scan } from '../src/cmp/heuristic.js';
import { performChoice, performRevocation } from '../src/cmp/interact.js';
import { Classifier } from '../src/classify/classifier.js';
import { canonicalVendor } from '../src/rules/helpers.js';
import { loadConfig } from '../src/config/load.js';
import { findPolicy } from '../src/declared/find.js';
import { isRevokeUrl } from '../src/cmp/revoke.js';
import { discoverSite, pageType, policyLike } from '../src/discovery/discover.js';
import { launchOptions, runAudit } from '../src/run.js';
import { detectPii } from '../src/util/pii.js';

/* Difetti trovati nella campagna su siti reali del dicembre 2026. Il server risponde a ogni host di prova. */

type Reply = { status: number; body: string; location?: string };
const PAGES: Record<string, (path: string) => Reply> = {
  // firewall aziendale: 403 senza segnali di un sistema anti-bot noto (garanteprivacy.it)
  'firewall.test': () => ({ status: 403, body: '<title>Web Page Blocked</title><h1>Error 403</h1><p>The page cannot be displayed.</p>' }),
  // link "#" con testo da informativa, percorsi inesistenti rimandati alla home, informativa vera con ?page_id=
  'ancora.test': (path) =>
    path === '/'
      ? { status: 200, body: '<h1>Sito</h1><footer><a href="#">Informazioni sui cookie</a><a href="/?page_id=3">Privacy</a></footer>' }
      : path === '/?page_id=3'
        ? { status: 200, body: '<h1>Informativa privacy</h1><p>Trattamento dei dati.</p>' }
        : { status: 302, body: '', location: '/' },
  // informativa del gruppo su un altro dominio, linkata nel piè di pagina (hdblog.it → hdnetwork.it)
  'testata.test': (path) => (path === '/' ? { status: 200, body: `<h1>Testata</h1><a href="http://fornitore.example:${port}/privacy">Privacy del fornitore</a><footer><a href="http://gruppo.example:${port}/cookie-policy">Cookie policy</a></footer>` } : { status: 404, body: '' }),
  'gruppo.example': () => ({ status: 200, body: '<h1>Cookie policy</h1>' }),
  // la home rimanda a un altro dominio, che è il sito vero (musement.com → tuimusement.com)
  'vecchio.test': () => ({ status: 301, body: '', location: `http://nuovo.example:${port}/` }),
  'nuovo.example': (path) => ({ status: 200, body: path === '/' ? '<a href="/chi-siamo">Chi siamo</a>' : 'pagina' }),
  'solo-home.test': (path) => (path === '/' ? { status: 200, body: '<h1>Sito</h1><a href="#">Cookie</a>' } : { status: 302, body: '', location: '/' }),
};

let server: Server;
let port = 0;
let browser: Browser;
const hits: string[] = [];
const url = (host: string) => `http://${host}:${port}/`;
const browserCfg = { hostResolverRules: 'MAP * 127.0.0.1', verificaUscita: 'no' as const };
let dir: string;

before(async () => {
  server = createServer((req, res) => {
    const host = (req.headers.host ?? '').split(':')[0];
    if (req.headers.accept?.includes('text/html')) hits.push(`${host}${req.url}`);
    const r = PAGES[host]?.(req.url ?? '/') ?? { status: 404, body: 'non trovato' };
    res.writeHead(r.status, { 'content-type': 'text/html; charset=utf-8', ...(r.location ? { location: r.location } : {}) });
    res.end(`<!doctype html><html lang="it"><body>${r.body}</body></html>`);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  port = (server.address() as AddressInfo).port;
  dir = mkdtempSync(join(tmpdir(), 'scookie-campagna-'));
  mkdirSync(join(dir, 'evidenze'));
  const file = join(dir, 'b.yaml');
  writeFileSync(file, stringify({ cliente: 'x', browser: browserCfg, siti: [{ url: url('ancora.test') }] }));
  browser = await chromium.launch(launchOptions(loadConfig(file).config));
});

after(async () => {
  await browser?.close();
  server.closeAllConnections();
  await new Promise<void>((ok) => server.close(() => ok()));
});

test('pagina 403 di un firewall: il sito non è analizzato e non si scrive che mancano banner e informativa', async () => {
  const file = join(dir, 'firewall.yaml');
  writeFileSync(
    file,
    stringify({
      cliente: 'Prova',
      output: join(dir, 'runs'),
      browser: browserCfg,
      protocollo: { attesaDopoCaricamento: 100, attesaDopoScroll: 100, attesaDopoScelta: 100, pausaTraSessioni: 0 },
      campionamento: { maxPagine: 1, esplorazione: { sePaginaMeno: 0 } },
      report: { pdf: false },
      siti: [{ url: url('firewall.test'), sitemap: false, seguiLink: false, banner: { attesa: 300 } }],
    }),
  );
  const r = await runAudit(loadConfig(file), { log: () => {} });
  assert.equal(r.sessions.length, 1, 'non si insiste con gli altri scenari');
  assert.match(r.sessions[0].unreachable ?? '', /HTTP 403/);
  assert.deepEqual(r.findings.map((f) => f.ruleId).filter((id) => /banner|informativa/.test(id)), []);
});

const search = (host: string) => findPolicy(browser, { site: url(host).replace(/\/$/, ''), known: [], sitemap: [], userAgent: 'prova', locale: 'it-IT', runDir: dir, shotName: host });

test('informativa: un link "#" o un percorso rimandato alla home non è un\'informativa', async () => {
  const a = await search('ancora.test');
  assert.equal(a.url, `${url('ancora.test')}?page_id=3`);
  const h = await search('solo-home.test');
  assert.equal(h.url, null);
});

test('link all\'informativa nel banner: non il marchio del gestore', () => {
  const brand = { text: 'Cookiebot di Usercentrics - si apre in una nuova scheda', href: 'https://www.cookiebot.com/it/cosa-significa-powered-by-cookiebot/' };
  const policy = { text: 'Leggi la nostra Cookie Policy', href: 'https://www.sito.test/cookie-policy/' };
  assert.equal(pickPolicyLink([brand, policy]), policy);
  assert.equal(pickPolicyLink([brand]), undefined);
  const hosted = { text: 'cookie policy', href: 'https://www.iubenda.com/privacy-policy/123/cookie-policy' };
  assert.equal(pickPolicyLink([hosted]), hosted);
});

/* ---------- Banner: riconoscimento e scelta ---------- */

async function open(html: string) {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const page = await ctx.newPage();
  await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="it"><body>${html}</body></html>` }));
  await page.goto('http://pagina.test/');
  return page;
}
const BAR = (inner: string) => `<div id="bar" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:20px"><p>Usiamo cookie tecnici e, con il consenso, di profilazione.</p>${inner}</div>`;
/** Pannello di preferenze come quello di Lavazza: titolo comune, etichette con aria-describedby, solo "Conferma selezione". */
const PANEL = `
<div id="panel" style="display:none;position:fixed;top:50px;left:50px;width:600px;background:#fff;padding:20px"><h2>Impostazione cookie</h2>
  <div><p id="t1">Cookie tecnici necessari</p><input type="checkbox" checked aria-describedby="t1"></div>
  <div><p id="t2">Cookie analitici</p><input id="an" type="checkbox" aria-describedby="t2"></div>
  <div><p id="t3">Cookie di profilazione</p><input id="ad" type="checkbox" aria-describedby="t3"></div>
  <button onclick="window.stato=[an.checked,ad.checked];panel.style.display='none';document.getElementById('bar')?.remove()">Conferma selezione</button></div>`;
const SITE = `${BAR(`<button onclick="window.stato=[true,true];an.checked=ad.checked=true;bar.remove()">Accetta tutto</button><button onclick="panel.style.display='block'">Gestisci le tue preferenze</button>`)}${PANEL}
<footer><a href="#" onclick="panel.style.display='block';return false">Impostazioni cookie</a></footer>`;

test('categorie: ogni interruttore ha la sua etichetta, non il titolo del pannello', async () => {
  const page = await open(SITE);
  const a = await analyzeBanner(page, [], async () => {});
  assert.deepEqual(a.preferences?.toggles.map((t) => t.label), ['Cookie tecnici necessari', 'Cookie analitici', 'Cookie di profilazione']);
  await page.context().close();
});

test('revoca dal pannello: si spengono le categorie prima di salvare, non si riconferma il consenso', async () => {
  const page = await open(SITE);
  await performChoice(page, 'accetta', undefined, 100, 500);
  assert.deepEqual(await page.evaluate('window.stato'), [true, true]);
  const r = await performRevocation(page, undefined, 100, 500);
  assert.equal(r.outcome, 'eseguita', r.how);
  assert.equal(r.via, 'link');
  assert.deepEqual(await page.evaluate('window.stato'), [false, false]);
  assert.match(r.how, /disattivazione di "Cookie analitici"/);
  assert.doesNotMatch(r.how, /tecnici/);
  await page.context().close();
});

test('rifiuto dalle preferenze con categorie già accese: si spengono prima di salvare', async () => {
  const page = await open(SITE.replace('id="an" type', 'checked id="an" type'));
  const r = await performChoice(page, 'rifiuta', undefined, 100, 500);
  assert.equal(r.layer, 'secondo-livello', r.detail);
  assert.deepEqual(await page.evaluate('window.stato'), [false, false]);
  await page.context().close();
});

test('non sono il banner: menu fisso con "Privacy", riquadro fuori schermo, avviso che parla di cookie dopo la scelta', async () => {
  const menu = await open('<header style="position:sticky;top:0"><nav><a href="/p">Privacy resources</a><a href="/c">Cookie</a></nav></header>');
  assert.equal((await scan(menu)).banner, false);
  const off = await open('<div style="position:fixed;left:-900px;top:0;width:400px">Newsletter e privacy, consenso <button>Accetta</button></div>');
  assert.equal((await scan(off)).banner, false);
  const wall = await open(BAR(`<button onclick="bar.innerHTML='Hai rifiutato i cookie: <a href=/abbonati>Abbonati</a>'">Rifiuta tutto</button>`));
  const r = await performChoice(wall, 'rifiuta', undefined, 100, 500);
  assert.equal(r.bannerVisibleAfter, false);
  for (const p of [menu, off, wall]) await p.context().close();
});

test('tra più riquadri il banner è quello con i comandi di consenso', async () => {
  const page = await open(`<div role="dialog">Accedi. Privacy <a href="/pw">Password dimenticata?</a></div>${BAR('<button>Rifiuta tutto</button><button>Accetta cookie</button>')}`);
  assert.deepEqual((await scan(page)).candidates.map((c) => c.text), ['Rifiuta tutto', 'Accetta cookie']);
  await page.context().close();
});

test('testi dei comandi visti sui siti della campagna', () => {
  for (const t of ['Consenti solo i cookie tecnici', 'Accetta solo i cookie necessari', 'Essential only', 'No, thanks', 'I decline', 'Rifiuta e chiudi']) assert.match(t, TEXTS.reject);
  for (const t of ['Sì, accetto', 'Consent and continue', 'Ok for me', "That's ok"]) assert.match(t, TEXTS.accept);
  for (const t of ['Consenti solo i cookie tecnici', 'Accept only necessary', 'Accetta selezionati']) assert.doesNotMatch(t, TEXTS.accept);
  for (const t of ['Necessary', 'Essential']) assert.doesNotMatch(t, TEXTS.reject);
  for (const t of ['Configura i Cookie', 'SELEZIONA I COOKIES', 'Mostra dettagli', 'Preferences', 'Let me choose']) assert.ok(isPreferences({ text: t }), t);
  assert.ok(!isPreferences({ text: 'Scopri di più', href: 'https://www.sito.test/cookie-policy' }));
  assert.ok(!isPreferences({ text: 'Consent Management Platform' }));
});

/* ---------- Scoperta e dati ---------- */

test('home che rimanda a un altro dominio: si analizza quello di arrivo e lo si dichiara', async () => {
  const file = join(dir, 'v.yaml');
  writeFileSync(file, stringify({ cliente: 'x', browser: browserCfg, siti: [{ url: url('vecchio.test'), sitemap: false, esplora: 'no' }] }));
  const { config } = loadConfig(file);
  const d = await discoverSite(browser, config.siti[0], config, 'prova');
  assert.equal(new URL(d.site).hostname, 'nuovo.example');
  assert.ok(d.sample.some((p) => p.url.endsWith('/chi-siamo')));
  assert.match(d.notes[0], /rimanda a nuovo\.example/);
});

test('tipi di pagina con prefisso paese e lingua (/it/it/…)', () => {
  assert.equal(pageType('https://www.sito.test/it/it/', {}), 'home');
  assert.equal(pageType('https://www.sito.test/it/it/cat/divani-1/', {}), 'cat');
  assert.equal(pageType('https://www.sito.test/it/blog/articolo', {}), 'blog');
});

test('corpi binari: una forma da email tra byte non è un dato personale', () => {
  assert.deepEqual(detectPii('%\u0012^+\ufffdP.@analytics.google.\u000e70'), []);
  assert.equal(detectPii('q=mario.rossi@esempio.it&x=1')[0].kind, 'email');
});

test('"Rifiuta e abbonati" del gestore non è un rifiuto: non si clicca e non si simula con l\'API', async () => {
  const page = await open(`<script>window.OneTrust={RejectAll(){window.api=true}}</script><div id="onetrust-banner-sdk" style="position:fixed;bottom:0;padding:20px">Usiamo cookie <button class="onetrust-close-btn-handler" onclick="window.pagato=true">Rifiuta e abbonati</button><button id="onetrust-accept-btn-handler">Accetto</button></div>`);
  const r = await performChoice(page, 'rifiuta', undefined, 100, 500);
  assert.equal(r.outcome, 'non-trovato', r.detail);
  assert.match(r.detail, /offerta a pagamento.*Rifiuta e abbonati/);
  assert.deepEqual(await page.evaluate('[window.pagato, window.api]'), [undefined, undefined]);
  await page.context().close();
});

test('pagina per rivedere la scelta: conta il nome della pagina, non un articolo o un prodotto sul consenso', () => {
  for (const p of ['/preferenze-cookies', '/it/cookie-settings/', '/privacy-center.html']) assert.ok(isRevokeUrl(`https://x.test${p}`), p);
  for (const p of ['/product/shopify-cookie-consent/', '/das-beste-cookie-consent-tool/']) assert.ok(!isRevokeUrl(`https://x.test${p}`), p);
});

test('revoca: chiudere il pannello con la X non ritira il consenso', async () => {
  const page = await open(`${BAR('<button onclick="bar.remove()">Accetta tutto</button>')}<div id="w" style="display:none;position:fixed;top:0">Il tuo consenso ai cookie è attivo <button aria-label="Chiudi" onclick="w.remove()">×</button></div>
<footer><a href="#" onclick="w.style.display='block';return false">Impostazioni cookie</a></footer>`);
  await performChoice(page, 'accetta', undefined, 100, 500);
  const r = await performRevocation(page, undefined, 100, 500);
  assert.equal(r.outcome, 'non-trovata', r.how);
  await page.context().close();
});

test('altri testi dei comandi', () => {
  for (const t of ['Revoca consenso', 'Revochi il suo consenso', 'Accetta cookie tecnici', 'X Continua senza accettare', 'Rifiuta i cookie non tecnici']) assert.match(t, TEXTS.reject);
  assert.match('Salva e continua', TEXTS.preferencesSave);
  assert.equal(pickPolicyLink([{ text: 'Modifica le tue scelte sui Cookies', href: 'https://x.test/a' }]), undefined);
});

test('banner fatto di componenti con shadow DOM annidati (nuovo banner di iubenda)', async () => {
  const page = await open(`<x-w></x-w><script>
    const sh = (el, html) => { el.attachShadow({ mode: 'open' }).innerHTML = html; return el.shadowRoot; };
    const r = sh(document.querySelector('x-w'), '<div role="alertdialog" style="position:fixed;bottom:0;width:600px;height:200px"><x-t></x-t><x-f></x-f></div>');
    sh(r.querySelector('x-t'), '<p>Noi e terze parti utilizziamo cookie, con il tuo consenso.</p>');
    sh(r.querySelector('x-f'), '<button>Rifiuta</button><button>Accetta</button>');
  </script>`);
  const r = await scan(page);
  assert.equal(r.banner, true);
  assert.deepEqual(r.candidates.map((c) => c.text), ['Rifiuta', 'Accetta']);
  await page.context().close();
});

test('informativa: "cookie" dentro un titolo non basta', () => {
  assert.ok(!policyLike('/cookies-il-segreto-per-preparare-i-biscotti-perfetti'));
  for (const t of ['/cookie/', '/it/cookies.html', '/cookie-policy', 'Informazioni sui cookie', '/privacy-e-note-legali', 'Cookie']) assert.ok(policyLike(t), t);
});

test('informativa del gruppo su un altro dominio: vale se è nel piè di pagina, e il dominio si dichiara', async () => {
  const r = await search('testata.test');
  assert.equal(r.url, `http://gruppo.example:${port}/cookie-policy`);
  assert.match(r.how ?? '', /altro dominio: gruppo\.example/);
});

test('fornitori con più nomi: uno solo; cookie di strumenti diffusi sul dominio del sito riconosciuti', () => {
  assert.equal(canonicalVendor('The Tradedesk'), canonicalVendor('The Trade Desk'));
  assert.equal(canonicalVendor('eu-u.openx.net'), 'OpenX');
  assert.equal(canonicalVendor('ComScore'), canonicalVendor('Comscore'));
  const c = new Classifier();
  assert.equal(c.classifyName('_clck', '.sito.test').category, 'statistica');
  assert.equal(c.classifyName('hubspotutk', '.sito.test').platform, 'HubSpot');
  assert.equal(c.classifyName('_iub_previous_preference_id', '.sito.test').category, 'tecnico');
});
