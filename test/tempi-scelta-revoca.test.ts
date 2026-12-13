import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type BrowserContext, type Frame, type Page, type Request } from 'playwright';
import { stringify } from 'yaml';
import { Collector } from '../src/browser/collector.js';
import { runSession } from '../src/browser/session.js';
import { Classifier } from '../src/classify/classifier.js';
import type { Gesture } from '../src/cmp/dom.js';
import { performChoice, performClose, performPersonalize, performRevocation } from '../src/cmp/interact.js';
import { rejectOnPreferencesPage } from '../src/cmp/revoke.js';
import { loadConfig } from '../src/config/load.js';
import { onlyAfterPreferences, reproduction } from '../src/report/schede.js';
import { momentScreenshots, stageLabel, stageWhen } from '../src/rules/helpers.js';
import { cookiePrimaDelConsenso } from '../src/rules/regole/cookie-prima-del-consenso.js';
import { richiestaTrackerPrimaDelConsenso, stageBreakdown } from '../src/rules/regole/richiesta-tracker-prima-del-consenso.js';
import { attivazioneDopoRevoca } from '../src/rules/regole/scenari-aggiuntivi.js';
import type { Finding, ScenarioName, SessionResult, Stage } from '../src/types.js';
import { PartyResolver } from '../src/util/domains.js';
import { startFixtureServer } from './fixtures/server.js';

/**
 * Momento della scelta e della revoca: ciò che il sito scrive o invia prima del clic resta "prima"; ciò che scrive per
 * effetto del clic resta "dopo". Sito di prova in fixtures/sites/tempi.test.
 */
let srv: Awaited<ReturnType<typeof startFixtureServer>>;
let browser: Browser;
before(async () => {
  srv = await startFixtureServer();
  browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * 127.0.0.1'] });
});
after(async () => {
  await browser?.close();
  await srv?.close();
});

async function session(scenario: ScenarioName, path: string): Promise<SessionResult> {
  const dir = mkdtempSync(join(tmpdir(), 'scookie-tempi-'));
  mkdirSync(join(dir, 'evidenze'));
  const site = `http://tempi.test:${srv.port}`;
  const cfg = join(dir, 'config.yaml');
  writeFileSync(cfg, stringify({
    cliente: 'Cliente di prova',
    output: join(dir, 'runs'),
    protocollo: { attesaDopoCaricamento: 200, attesaDopoScroll: 100, attesaDopoScelta: 400, pausaTraSessioni: 0, timeoutNavigazione: 15000 },
    siti: [{ url: `${site}/${path}`, banner: { attesa: 2000 } }],
  }));
  const { config } = loadConfig(cfg);
  return runSession(
    browser,
    { id: 'S001', site, siteConfig: config.siti[0], scenario, pageType: 'home', pages: [`${site}/${path}`] },
    { config, runDir: dir, classifier: new Classifier(), userAgent: 'ScookieAudit/test' },
  );
}

const cookie = (s: SessionResult, name: string) => s.cookies.find((c) => c.name === name);
const hit = (s: SessionResult, ev: string) => s.requests.find((r) => r.url.includes(`en=${ev}`));
const renewed = (x: { renewals?: { stage: string }[] } | undefined, stage: string) => !!x?.renewals?.some((r) => r.stage === stage);

test('scelta: cookie, storage e richieste tra l\'apertura delle preferenze e il rifiuto restano "prima della scelta"', async () => {
  const s = await session('rifiuta', 'rinnova.html');
  assert.equal(s.interaction.outcome, 'eseguito', s.interaction.detail);
  assert.equal(s.interaction.layer, 'secondo-livello');
  const ga = cookie(s, '_ga_PROVA');
  assert.equal(ga?.phase, 'prima', JSON.stringify(ga));
  assert.ok(!renewed(ga, 'scelta'));
  const hj = s.storage.find((x) => x.key === '_hjid');
  assert.equal(hj?.phase, 'prima', JSON.stringify(hj));
  assert.equal(hit(s, 'apertura')?.phase, 'prima');
  assert.ok((hit(s, 'apertura')?.msFromChoice ?? 0) < 0);
  // non è più "al caricamento", e nessuno scroll è avvenuto: lo strumento ha aperto le preferenze
  assert.equal(ga?.stage, 'preferenze');
  assert.equal(hj?.stage, 'preferenze');
  assert.equal(hit(s, 'apertura')?.stage, 'preferenze');
  const [f] = cookiePrimaDelConsenso.evaluate({ sessions: [s], comparison: [] } as never).filter((x) => x.subjects?.includes('Google Analytics'));
  assert.match(f.description, /prima di qualsiasi scelta sul banner, ma solo dopo l'apertura delle preferenze del banner/);
  assert.doesNotMatch(JSON.stringify([f.headline, f.description, f.details.filter((d) => /^cookie/.test(d))]), /scroll/);
});

test('scelta, controprova: i cookie scritti dal clic su "Rifiuta" restano "dopo la scelta"', async () => {
  const s = await session('rifiuta', 'entrambi.html');
  assert.equal(s.interaction.outcome, 'eseguito', s.interaction.detail);
  assert.equal(cookie(s, '_fbp')?.phase, 'dopo', 'scritto dal clic');
  assert.ok(renewed(cookie(s, '_ga_PROVA'), 'scelta'), 'scritto all\'apertura, riscritto dal clic');
  assert.ok(renewed(s.storage.find((x) => x.key === '_hjid'), 'scelta'));
  assert.equal(hit(s, 'rifiuta')?.phase, 'dopo');
  assert.ok((hit(s, 'rifiuta')?.msFromChoice ?? -1) >= 0);
});

test('revoca: il rinnovo avvenuto mentre si cerca il comando di rifiuto non è "dopo la revoca"', async () => {
  const s = await session('revoca', 'rinnova.html');
  assert.equal(s.revocation?.outcome, 'eseguita', s.revocation?.how);
  const ga = cookie(s, '_ga_PROVA');
  assert.equal(ga?.stage, 'scelta');
  assert.ok(!renewed(ga, 'revoca'), JSON.stringify(ga?.renewals));
  assert.ok(!renewed(s.storage.find((x) => x.key === '_hjid'), 'revoca'));
  assert.equal(hit(s, 'apertura')?.stage, 'scelta');
  assert.equal(hit(s, 'apertura')?.msFromRevoke, undefined);
  assert.deepEqual(attivazioneDopoRevoca.evaluate({ sessions: [s] } as never), []);
  // i cookie rimasti nel browser restano un fatto
  assert.ok(s.revocation!.remaining.some((r) => r.startsWith('_ga_PROVA')));
});

test('revoca, controprova: cookie e invii provocati dal clic di revoca restano segnalati', async () => {
  const s = await session('revoca', 'entrambi.html');
  assert.equal(s.revocation?.outcome, 'eseguita', s.revocation?.how);
  assert.equal(cookie(s, '_fbp')?.stage, 'revoca');
  assert.ok(renewed(cookie(s, '_ga_PROVA'), 'revoca'));
  assert.ok(renewed(s.storage.find((x) => x.key === '_hjid'), 'revoca'));
  const r = hit(s, 'rifiuta');
  assert.equal(r?.stage, 'revoca');
  assert.ok((r?.msFromRevoke ?? -1) >= 0 && r!.msFromRevoke! < 3000, String(r?.msFromRevoke));
  const out = attivazioneDopoRevoca.evaluate({ sessions: [s] } as never);
  assert.ok(out.some((f) => /_fbp/.test(f.description)), JSON.stringify(out.map((f) => f.headline)));
  assert.ok(out.some((f) => /_ga_PROVA/.test(f.description)));
});

/* ---------------- Collector con un contesto finto ---------------- */

interface FakeCookie { name: string; value: string; expires?: number }
const later = <T>(ms: number, v: T) => new Promise<T>((r) => setTimeout(() => r(v), ms));

function fake() {
  const handlers = new Map<string, ((x: unknown) => void)[]>();
  const state = {
    jar: [] as FakeCookie[],
    local: [] as [string, string][],
    /** Sostituisce la lettura dei cookie o dello storage della pagina (attese, errori). */
    readCookies: null as null | (() => Promise<FakeCookie[]>),
    readLocal: null as null | (() => Promise<[string, string][]>),
    extraFrames: [] as Frame[],
  };
  const full = (c: FakeCookie) => ({ domain: 'sito.test', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax', ...c });
  const frame = {
    isDetached: () => false,
    url: () => 'http://sito.test/',
    page: () => page,
    evaluate: async () => ({ origin: 'http://sito.test', local: await (state.readLocal ? state.readLocal() : Promise.resolve([...state.local])), session: [] }),
  } as unknown as Frame;
  const page = { mainFrame: () => frame, frames: () => [frame, ...state.extraFrames] } as unknown as Page;
  const context = {
    pages: () => [],
    on: (ev: string, h: (x: unknown) => void) => handlers.set(ev, [...(handlers.get(ev) ?? []), h]),
    cookies: async () => (await (state.readCookies ? state.readCookies() : Promise.resolve([...state.jar]))).map(full),
  } as unknown as BrowserContext;
  const collector = new Collector(context, new PartyResolver('sito.test', []), new Classifier());
  const emit = (ev: string, x: unknown) => handlers.get(ev)?.forEach((h) => h(x));
  const request = (path: string) =>
    emit('request', { url: () => `http://sito.test${path}`, method: () => 'GET', resourceType: () => 'image', postData: () => null, frame: () => frame, isNavigationRequest: () => false, serviceWorker: () => null } as unknown as Request);
  const setCookie = (name: string) => emit('response', { request: () => ({}), status: () => 200, url: () => 'http://sito.test/x', headerValues: async () => [`${name}=1; path=/`] });
  const set = (name: string, value: string) => void (state.jar = [...state.jar.filter((c) => c.name !== name), { name, value }]);
  const put = (k: string, v: string) => void (state.local = [...state.local.filter(([x]) => x !== k), [k, v]]);
  const find = (name: string) => collector.results().cookies.find((c) => c.name === name);
  const key = (k: string) => collector.results().storage.find((x) => x.key === k);
  return { state, collector, page, request, setCookie, set, put, find, key };
}

test('Collector: ciò che uno script scrive prima del clic è "prima", ciò che scrive il clic è "dopo"', async () => {
  const f = fake();
  await f.collector.snapshot(f.page);
  f.set('_ga', '1');
  f.put('_hjid', '1');
  assert.deepEqual(await f.collector.beforeChoice(f.page), []);
  f.set('_ga', '2');
  f.set('_fbp', '1');
  f.put('_hjid', '2');
  await f.collector.snapshot(f.page);
  assert.equal(f.find('_ga')?.phase, 'prima');
  assert.deepEqual(f.find('_ga')?.renewals?.map((r) => r.stage), ['scelta'], 'riscritto dal clic');
  assert.equal(f.find('_fbp')?.phase, 'dopo');
  assert.equal(f.key('_hjid')?.phase, 'prima');
  assert.deepEqual(f.key('_hjid')?.renewals?.map((r) => r.stage), ['scelta']);
});

test('Collector: il rinnovo durante il consenso non è "dopo la revoca"; quello successivo al clic sì', async () => {
  const f = fake();
  await f.collector.beforeChoice(f.page);
  f.set('_ga', '1');
  f.put('_hjid', '1');
  await f.collector.snapshot(f.page);
  f.set('_ga', '2');
  f.put('_hjid', '2');
  f.request('/consenso');
  await f.collector.beforeRevoke(f.page);
  await f.collector.snapshot(f.page);
  assert.equal(f.find('_ga')?.renewals, undefined);
  assert.equal(f.key('_hjid')?.renewals, undefined);
  f.set('_ga', '3');
  f.put('_hjid', '3');
  f.request('/revocato');
  await f.collector.snapshot(f.page);
  assert.deepEqual(f.find('_ga')?.renewals?.map((r) => r.stage), ['revoca']);
  assert.deepEqual(f.key('_hjid')?.renewals?.map((r) => r.stage), ['revoca']);
  const [a, b] = f.collector.results().requests;
  assert.equal(a.stage, 'scelta');
  assert.equal(a.msFromRevoke, undefined);
  assert.equal(b.stage, 'revoca');
  assert.ok(b.msFromRevoke! >= 0);
});

test('Collector: un frame bloccato o una lettura fallita non fermano la scelta e vengono dichiarati', async () => {
  const f = fake();
  const stuck = { isDetached: () => false, url: () => 'http://altro.test/', evaluate: () => new Promise(() => {}) } as unknown as Frame;
  f.state.extraFrames = [stuck];
  f.set('_ga', '1');
  f.put('_hjid', '1');
  let t = Date.now();
  assert.deepEqual(await f.collector.beforeChoice(f.page), [], 'un iframe bloccato non nasconde la pagina');
  assert.ok(Date.now() - t < 2500, `${Date.now() - t} ms`);
  assert.equal(f.collector.phase, 'dopo');
  assert.equal(f.find('_ga')?.phase, 'prima');
  assert.equal(f.key('_hjid')?.phase, 'prima');

  const g = fake();
  g.state.readCookies = () => new Promise(() => {});
  g.state.readLocal = () => new Promise(() => {});
  t = Date.now();
  assert.deepEqual(await g.collector.beforeRevoke(g.page), ['storage della pagina', 'cookie']);
  assert.ok(Date.now() - t < 4000, `${Date.now() - t} ms`);
  assert.equal(g.collector.stage, 'revoca');

  const h = fake();
  h.state.readCookies = () => Promise.reject(new Error('contesto chiuso'));
  assert.deepEqual(await h.collector.beforeChoice(h.page), ['cookie']);
  assert.equal(h.collector.phase, 'dopo');
});

test('Collector: la fotografia periodica a cavallo del clic non attribuisce al "dopo" ciò che ha letto prima', async () => {
  const f = fake();
  f.set('_ga', '1');
  f.put('_hjid', '1');
  await f.collector.snapshot(f.page);
  // lettura lenta, iniziata prima della scelta con i valori di allora
  const oldJar = [...f.state.jar, { name: '_fbp', value: 'prima' }];
  f.state.readCookies = () => later(150, oldJar);
  const slow = f.collector.snapshot(f.page);
  f.state.readCookies = null;
  f.set('_ga', '2');
  f.put('_hjid', '2');
  await f.collector.beforeChoice(f.page);
  await slow;
  assert.equal(f.find('_fbp'), undefined, 'lettura non attribuibile: scartata');
  await f.collector.snapshot(f.page);
  assert.equal(f.find('_ga')?.renewals, undefined, 'il valore vecchio letto in ritardo non vale come riscrittura');
  assert.equal(f.find('_ga')?.presentAfterChoice, true);
  assert.equal(f.key('_hjid')?.renewals, undefined);
  // due letture sovrapposte dopo la scelta: la più vecchia, arrivata dopo, non riporta indietro il valore
  const stale = [...f.state.jar];
  f.state.readCookies = () => later(100, stale);
  const first = f.collector.snapshot(f.page);
  f.state.readCookies = null;
  f.set('_gid', '1');
  await f.collector.snapshot(f.page);
  await first;
  await f.collector.snapshot(f.page);
  assert.equal(f.find('_gid')?.phase, 'dopo');
  assert.equal(f.find('_ga')?.renewals, undefined);
});

test('Collector: Set-Cookie prima della scelta resta "prima" anche se la fotografia prima del clic non riesce', async () => {
  const f = fake();
  await f.collector.snapshot(f.page);
  f.setCookie('_ga');
  f.set('_ga', '1');
  await later(5, null);
  f.state.readCookies = () => Promise.reject(new Error('no'));
  await f.collector.beforeChoice(f.page);
  f.state.readCookies = null;
  await f.collector.snapshot(f.page);
  assert.equal(f.find('_ga')?.phase, 'prima');
});

test('Collector: undoChoice e undoRevoke riportano tutto a prima, e la marcatura successiva vale', async () => {
  const f = fake();
  f.set('_ga', '1');
  await f.collector.beforeChoice(f.page);
  f.set('_ga', '2');
  f.set('_fbp', '1');
  f.request('/a');
  await f.collector.snapshot(f.page);
  f.collector.undoChoice();
  assert.equal(f.collector.phase, 'prima');
  assert.equal(f.collector.choiceEpoch, null);
  assert.equal(f.find('_ga')?.renewals, undefined);
  assert.equal(f.find('_ga')?.presentAfterChoice, undefined);
  assert.equal(f.find('_fbp')?.phase, 'prima');
  assert.equal(f.find('_fbp')?.stage, 'caricamento');
  assert.equal(f.collector.results().requests[0].phase, 'prima');

  await f.collector.beforeChoice(f.page);
  f.put('_hjid', '1');
  await f.collector.snapshot(f.page);
  await f.collector.beforeRevoke(f.page);
  f.set('_ga', '3');
  f.set('_gid', '1');
  f.put('_hjid', '2');
  f.request('/b');
  await f.collector.snapshot(f.page);
  assert.equal(f.find('_gid')?.stage, 'revoca');
  f.collector.undoRevoke();
  assert.equal(f.collector.revokeEpoch, null);
  assert.equal(f.collector.stage, 'scelta');
  assert.equal(f.find('_gid')?.stage, 'scelta');
  assert.deepEqual(f.find('_ga')?.renewals?.map((r) => r.stage), ['scelta'], 'riscritto durante il consenso');
  assert.equal(f.key('_hjid')?.renewals, undefined);
  const b = f.collector.results().requests[1];
  assert.equal(b.stage, 'scelta');
  assert.equal(b.msFromRevoke, undefined);
  f.collector.undoRevoke();
  assert.equal(f.collector.stage, 'scelta', 'annullare senza una revoca segnata non fa nulla');

  await f.collector.beforeRevoke(f.page);
  f.request('/c');
  assert.equal(f.collector.results().requests[2].stage, 'revoca');
});

/* ---------------- Gesti: avviso subito prima del clic giusto, in ogni percorso ---------------- */

const bar = (inner: string, attrs = '') => `<div id="cb" role="dialog" aria-label="Cookie" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:20px;border:1px solid #000" ${attrs}>Usiamo i cookie. ${inner}</div>`;
const doc = (body: string) => `<!doctype html><html lang="it"><body style="min-height:1200px"><h1>Pagina</h1><script>window.log = []; const fatto = (x) => { window.log.push(x); };</script>${body}</body></html>`;

/** Apre le pagine indicate (per percorso) e registra, a ogni gesto, cosa era già stato cliccato nella pagina. */
async function onPages(pages: Record<string, string>, start: string, run: (page: Page, seen: string[], log: (label: string) => Promise<void>) => Promise<void>) {
  const ctx = await browser.newContext();
  try {
    await ctx.route('http://gesti.test/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: pages[new URL(r.request().url()).pathname] ?? doc('') }));
    const page = await ctx.newPage();
    await page.goto(`http://gesti.test${start}`);
    const seen: string[] = [];
    const log = async (label: string) => void seen.push(`${label} ${new URL(page.url()).pathname} [${(await page.evaluate(() => (window as unknown as { log: string[] }).log)).join(',')}]`);
    await run(page, seen, log);
  } finally {
    await ctx.close();
  }
}

test('gesti: rifiuto al secondo livello, chiusura, personalizzazione e API', async () => {
  const second = doc(bar('<button onclick="fatto(\'apri\');document.getElementById(\'r\').style.display=\'\'">Impostazioni</button><button id="r" style="display:none" onclick="fatto(\'rifiuta\');this.parentNode.remove()">Rifiuta tutti</button>'));
  await onPages({ '/': second }, '/', async (page, seen, log) => {
    const r = await performChoice(page, 'rifiuta', undefined, 50, 500, (k: Gesture) => log(k));
    assert.equal(r.outcome, 'eseguito', r.detail);
    assert.deepEqual(seen, ['apertura / []', 'scelta / [apri]']);
  });
  await onPages({ '/': second }, '/', async (page, seen, log) => {
    const r = await performChoice(page, 'rifiuta', { preferenze: 'text=Impostazioni', rifiutaNellePreferenze: '#r' } as never, 50, 500, (k) => log(k));
    assert.equal(r.method, 'manuale', r.detail);
    assert.deepEqual(seen, ['apertura / []', 'scelta / [apri]']);
  });
  await onPages({ '/': doc(bar('<button aria-label="Chiudi" onclick="fatto(\'x\');this.parentNode.remove()">×</button>')) }, '/', async (page, seen, log) => {
    assert.equal((await performClose(page, undefined, 50, 500, (k) => log(k))).outcome, 'eseguito');
    assert.deepEqual(seen, ['scelta / []']);
  });
  const toggles = doc(bar('<button onclick="fatto(\'apri\');document.getElementById(\'p\').style.display=\'\'">Impostazioni</button><div id="p" style="display:none"><label><input type="checkbox" onchange="fatto(\'statistica\')"> Statistiche</label><label><input type="checkbox" checked onchange="fatto(\'marketing\')"> Marketing</label><button onclick="fatto(\'salva\');document.getElementById(\'cb\').remove()">Salva preferenze</button></div>'));
  await onPages({ '/': toggles }, '/', async (page, seen, log) => {
    const r = await performPersonalize(page, undefined, 50, 500, (k) => log(k));
    assert.equal(r.outcome, 'eseguito', r.detail);
    assert.deepEqual(seen, ['apertura / []', 'scelta / [apri]'], 'prima del primo interruttore');
  });
  // nessun pulsante di accettazione: ripiego sull'API del gestore
  const api = doc('<script>window.OneTrust = { AllowAll() { fatto(\'api\'); } };</script>');
  await onPages({ '/': api }, '/', async (page, seen, log) => {
    const r = await performChoice(page, 'accetta', undefined, 50, 300, (k) => log(k));
    assert.equal(r.via, 'api', r.detail);
    assert.deepEqual(seen, ['scelta / []']);
  });
  // nessun comando utilizzabile: nessun gesto, quindi nessun momento da annullare
  await onPages({ '/': doc(bar('<a href="/info">Informativa</a>')) }, '/', async (page, seen, log) => {
    assert.equal((await performChoice(page, 'rifiuta', undefined, 50, 300, (k) => log(k))).outcome, 'non-trovato');
    assert.deepEqual(seen, []);
  });
});

test('gesti: un pulsante coperto si attende prima di segnare la scelta, e un avviso che fallisce non la blocca', async () => {
  const covered = doc(bar('<button id="r" onclick="fatto(\'rifiuta\');this.parentNode.remove()">Rifiuta tutti</button>') + '<div id="velo" style="position:fixed;inset:0;z-index:9"></div><script>setTimeout(() => { document.getElementById("velo").remove(); fatto("scoperto"); }, 1800);</script>');
  await onPages({ '/': covered }, '/', async (page, seen, log) => {
    const r = await performChoice(page, 'rifiuta', undefined, 50, 500, async (k) => {
      await log(k);
      throw new Error('raccolta non riuscita');
    });
    assert.equal(r.outcome, 'eseguito', r.detail);
    assert.deepEqual(seen, ['scelta / [scoperto]']);
  });
});

test('gesti: ogni percorso della revoca segna il momento sul rifiuto, non prima', async () => {
  const mark = (seen: string[], log: (l: string) => Promise<void>) => ({ before: () => log('revoca'), undo: (failed: boolean) => void seen.push(failed ? 'annullata' : 'solo aperto') });
  const marks = (seen: string[]) => seen.filter((s, i) => s !== 'annullata' || seen[i - 1]?.startsWith('revoca'));
  const reopen = (inner: string) => `<footer><a href="#" onclick="fatto('comando');document.getElementById('cb').style.display='block';return false">Impostazioni cookie</a></footer>${bar(inner).replace('position:fixed', 'display:none;position:fixed')}`;
  const reject = '<button onclick="fatto(\'rifiuta\');document.getElementById(\'cb\').remove()">Rifiuta tutti</button>';
  // rifiuto che non chiude nulla: il tentativo clicca, ma non riesce
  const broken = '<button onclick="fatto(\'apri\');document.getElementById(\'r\').style.display=\'\'">Preferenze</button><button id="r" style="display:none" onclick="fatto(\'a vuoto\')">Rifiuta tutto</button>';

  // comando della pagina
  await onPages({ '/': doc(reopen(reject)) }, '/', async (page, seen, log) => {
    const r = await performRevocation(page, undefined, 50, 1000, undefined, undefined, undefined, mark(seen, log));
    assert.equal(r.via, 'link', r.how);
    assert.deepEqual(seen, ['revoca / [comando]']);
  });
  // primo tentativo che clicca senza riuscire: annullato; poi la prima pagina del percorso
  await onPages({ '/': doc(reopen(reject)), '/fine': doc(reopen(broken.replace('<button onclick', '<button id="ap" onclick'))) }, '/fine', async (page, seen, log) => {
    const r = await performRevocation(page, undefined, 50, 1000, undefined, undefined, 'http://gesti.test/', mark(seen, log));
    assert.equal(r.otherPage, 'http://gesti.test/', r.how);
    assert.equal(marks(seen).at(-1), 'revoca / [comando]');
    assert.ok(seen.indexOf('annullata') >= 0 && seen.lastIndexOf('annullata') < seen.length - 1, seen.join(' | '));
  });
  // pagina dedicata: banner riaperto
  await onPages({ '/fine': doc(''), '/preferenze-cookies': doc(reopen(reject)) }, '/fine', async (page, seen, log) => {
    const r = await performRevocation(page, undefined, 50, 1000, 'http://gesti.test/preferenze-cookies', undefined, undefined, mark(seen, log));
    assert.equal(r.via, 'pagina', r.how);
    assert.deepEqual(marks(seen), ['revoca /preferenze-cookies [comando]']);
  });
  // pagina dedicata con un modulo proprio del sito
  const form = doc('<div><p>Statistiche</p><label><input type="checkbox" checked onchange="fatto(\'spento\')"> Attivo</label></div><button onclick="fatto(\'salva\')">Salva preferenze</button>');
  await onPages({ '/fine': doc(''), '/preferenze-cookies': form }, '/fine', async (page, seen, log) => {
    const r = await performRevocation(page, undefined, 50, 500, 'http://gesti.test/preferenze-cookies', undefined, undefined, mark(seen, log));
    assert.match(r.how, /proprio modulo di preferenze/);
    assert.deepEqual(marks(seen), ['revoca /preferenze-cookies []']);
    assert.deepEqual(await page.evaluate(() => (window as unknown as { log: string[] }).log), ['spento', 'salva']);
  });
  // banner riaperto con l'API del gestore, poi rifiuto con un click
  const hub = (push: string) => `<script>window._hsp = { push(x) { fatto(x[0]); ${push} } };</script><div id="hs-eu-cookie-confirmation" style="display:none">Cookie <button id="hs-eu-decline-button" onclick="fatto('rifiuta');this.parentNode.style.display='none'">Rifiuta</button></div>`;
  await onPages({ '/': doc(hub("if (x[0] === 'showBanner') document.getElementById('hs-eu-cookie-confirmation').style.display='block';")) }, '/', async (page, seen, log) => {
    const r = await performRevocation(page, undefined, 50, 500, undefined, undefined, undefined, mark(seen, log));
    assert.match(r.how, /banner riaperto con l'API/);
    assert.deepEqual(marks(seen), ['revoca / [showBanner]']);
  });
  // sola API: la riapertura non mostra nulla
  await onPages({ '/': doc(hub('')) }, '/', async (page, seen, log) => {
    const r = await performRevocation(page, undefined, 50, 500, undefined, undefined, undefined, mark(seen, log));
    assert.match(r.how, /revoca simulata/);
    assert.deepEqual(marks(seen), ['revoca / [showBanner]']);
    assert.deepEqual(await page.evaluate(() => (window as unknown as { log: string[] }).log), ['showBanner', 'revokeCookieConsent']);
  });
  // nessun modo di revocare: se qualcosa è stato segnato, è stato annullato
  await onPages({ '/': doc(reopen(broken)) }, '/', async (page, seen, log) => {
    const r = await performRevocation(page, undefined, 50, 1000, undefined, undefined, undefined, mark(seen, log));
    assert.equal(r.outcome, 'non-trovata', r.how);
    assert.deepEqual(marks(seen), ['revoca / [comando,apri]', 'annullata']);
  });
});

test('gesti: interruttori coperti dalla loro grafica o nascosti non allungano l\'attesa dopo la marcatura', async () => {
  const row = (n: string, style: string) => `<div><p>${n}</p><label style="position:relative;display:block;width:60px;height:30px"><input type="checkbox" checked style="${style}" onchange="fatto('${n}')"><span style="position:absolute;inset:0;background:#ccc"></span></label></div>`;
  const form = doc(`${row('Statistiche', 'display:none')}${row('Marketing', 'opacity:0')}${row('Social', 'display:none')}<button onclick="fatto('salva')">Salva preferenze</button>`);
  await onPages({ '/': form }, '/', async (page) => {
    let at = 0;
    const r = await rejectOnPreferencesPage(page, async () => void (at ||= Date.now()));
    const ms = Date.now() - at;
    assert.equal(r.ok, true, r.detail);
    assert.deepEqual(await page.evaluate(() => (window as unknown as { log: string[] }).log), ['Statistiche', 'Marketing', 'Social', 'salva']);
    assert.ok(ms < 2500, `${ms} ms tra la marcatura e il salvataggio`);
  });
});

test('gesti: un pulsante sotto una barra fissa si raggiunge scorrendo; non si clicca mai ciò che lo copre', async () => {
  // pannello che scorre, con "Accetta tutti" fisso in basso sopra "Rifiuta tutti"
  const sticky = doc(`<div id="cb" role="dialog" aria-label="Cookie" style="position:fixed;left:0;bottom:0;width:400px;height:260px;overflow:auto;background:#fff;border:1px solid #000"><p style="height:205px;margin:0">Usiamo i cookie.</p><button style="display:block;height:30px;width:100%" onclick="fatto('rifiuta');document.getElementById('cb').remove()">Rifiuta tutti</button><p style="height:300px;margin:0">Testo.</p><div style="position:sticky;bottom:0;height:60px;background:#eee"><button style="width:100%;height:60px" onclick="fatto('accetta');document.getElementById('cb').remove()">Accetta tutti</button></div></div>`);
  await onPages({ '/': sticky }, '/', async (page, seen, log) => {
    const t = Date.now();
    const r = await performChoice(page, 'rifiuta', undefined, 50, 500, (k) => log(k));
    assert.equal(r.outcome, 'eseguito', r.detail);
    assert.deepEqual(await page.evaluate(() => (window as unknown as { log: string[] }).log), ['rifiuta']);
    assert.deepEqual(seen, ['scelta / []']);
    assert.ok(Date.now() - t < 5000, `${Date.now() - t} ms`);
  });
  // modulo lungo con una barra fissa: tutti gli interruttori spenti, "Accetta tutti" mai toccato
  const rows = Array.from({ length: 16 }, (_, i) => `<div style="height:70px"><p style="margin:0">Cat${i}</p><input type="checkbox" checked aria-label="Cat${i}"></div>`).join('');
  const form = doc(`${rows}<div style="position:fixed;left:0;right:0;bottom:0;height:120px;background:#eee"><button style="width:60%;height:100%" onclick="fatto('accetta')">Accetta tutti</button><button onclick="fatto('salva')">Salva preferenze</button></div>`);
  await onPages({ '/': form }, '/', async (page) => {
    const r = await rejectOnPreferencesPage(page, async () => {});
    assert.equal(r.ok, true, r.detail);
    assert.deepEqual(await page.evaluate(() => (window as unknown as { log: string[] }).log), ['salva']);
    assert.equal(await page.locator('input:checked').count(), 0);
  });
});

test('gesti: banner in un iframe coperto dalla pagina, pulsante disattivato, pulsante che sparisce', async () => {
  const frame = doc('<div>Usiamo i cookie. <button onclick="fatto(\'rifiuta\');parent.postMessage(1, \'*\')">Rifiuta tutti</button></div>');
  const outer = doc(`<iframe src="/cmp" style="position:fixed;left:20px;bottom:10px;width:500px;height:200px;border:5px solid #000"></iframe><div id="velo" style="position:fixed;inset:0;z-index:9"></div><script>addEventListener('message', () => document.querySelector('iframe').remove()); setTimeout(() => { document.getElementById('velo').remove(); fatto('scoperto'); }, 2500);</script>`);
  await onPages({ '/': outer, '/cmp': frame }, '/', async (page, seen, log) => {
    const r = await performChoice(page, 'rifiuta', undefined, 50, 500, (k) => log(k));
    assert.equal(r.outcome, 'eseguito', r.detail);
    assert.deepEqual(seen, ['scelta / [scoperto]']);
  });
  const disabled = doc(bar('<fieldset id="f" disabled><button onclick="fatto(\'rifiuta\');document.getElementById(\'cb\').remove()">Rifiuta tutti</button></fieldset>') + '<script>setTimeout(() => { document.getElementById("f").disabled = false; fatto("attivo"); }, 2000);</script>');
  await onPages({ '/': disabled }, '/', async (page, seen, log) => {
    const r = await performChoice(page, 'rifiuta', undefined, 50, 500, (k) => log(k));
    assert.equal(r.outcome, 'eseguito', r.detail);
    assert.deepEqual(seen, ['scelta / [attivo]']);
  });
  const gone = doc(bar('<button disabled>Rifiuta tutti</button>') + '<script>setTimeout(() => document.getElementById("cb").remove(), 1500);</script>');
  await onPages({ '/': gone }, '/', async (page, seen, log) => {
    const r = await performChoice(page, 'rifiuta', undefined, 50, 500, (k) => log(k));
    assert.notEqual(r.outcome, 'eseguito');
    assert.deepEqual(seen, [], 'nessun clic, nessuna scelta segnata');
  });
});

/** Gestore finto leggibile dallo strumento (cookie di HubSpot): `stato` true = consenso, false = rifiuto. */
const stato = (on: boolean) => `document.cookie='__hs_cookie_cat_pref=1:${on}_2:${on}_3:${on};path=/'`;

test('revoca: un comando che ritira il consenso da solo segna il momento al clic; se apre soltanto, vale il rifiuto', async () => {
  const mark = (seen: string[], log: (l: string) => Promise<void>) => ({ before: () => log('revoca'), undo: (failed: boolean) => void seen.push(failed ? 'annullata' : 'solo aperto') });
  const page1 = (onclick: string) => doc(`<script>window._hsp = [];${stato(true)};</script><footer><a href="#" onclick="fatto('comando');${onclick};document.getElementById('hs-eu-cookie-confirmation').style.display='block';return false">Revoca il consenso ai cookie</a></footer><div id="hs-eu-cookie-confirmation" style="display:none;position:fixed;bottom:0">Cookie <button id="hs-eu-decline-button" onclick="fatto('rifiuta');${stato(false)};this.parentNode.style.display='none'">Rifiuta</button></div>`);
  await onPages({ '/': page1(stato(false)) }, '/', async (page, seen, log) => {
    const r = await performRevocation(page, undefined, 50, 500, undefined, undefined, undefined, mark(seen, log));
    assert.equal(r.outcome, 'eseguita', r.how);
    assert.equal(seen[0], 'revoca / []', 'prima del comando');
    assert.ok(!seen.some((x) => x === 'annullata' || x === 'solo aperto'), seen.join(' | '));
  });
  await onPages({ '/': page1('') }, '/', async (page, seen, log) => {
    const r = await performRevocation(page, undefined, 50, 500, undefined, undefined, undefined, mark(seen, log));
    assert.equal(r.outcome, 'eseguita', r.how);
    assert.deepEqual(seen, ['revoca / []', 'solo aperto', 'revoca / [comando]']);
  });
});

test('revoca: un rifiuto registrato dal gestore resta il momento della revoca anche se il pannello non si chiude', async () => {
  // il pannello resta aperto dopo il rifiuto: il tentativo risulta non riuscito, ma il gestore ha registrato il rifiuto
  const panel = (applies: boolean) => doc(`<script>window._hsp = [];if(!/__hs_cookie/.test(document.cookie)){${stato(true)};}</script><footer><a href="#" onclick="fatto('comando');document.getElementById('cb').style.display='block';return false">Impostazioni cookie</a></footer>${bar('<button onclick="fatto(\'apri\');document.getElementById(\'r\').style.display=\'\'">Preferenze</button><button id="r" style="display:none" onclick="fatto(\'rifiuta\');REJ">Rifiuta tutto</button>').replace('REJ', applies ? stato(false) : '').replace('position:fixed', 'display:none;position:fixed')}`);
  for (const applies of [true, false]) {
    await onPages({ '/': panel(applies) }, '/', async (page, seen, log) => {
      await performRevocation(page, undefined, 50, 800, undefined, undefined, undefined, { before: () => log('revoca'), undo: (failed) => void seen.push(failed ? 'annullata' : 'solo aperto') });
      const i = seen.findIndex((x) => x.startsWith('revoca'));
      assert.equal(seen[i], 'revoca / [comando,apri]');
      assert.equal(seen[i + 1] === 'annullata', !applies, `${applies}: ${seen.join(' | ')}`);
    });
  }
});

test('Collector: intestazioni Set-Cookie arrivate dopo un annullamento, e letture superate di un\'altra scheda', async () => {
  const f = fake();
  await f.collector.beforeChoice(f.page);
  await f.collector.beforeRevoke(f.page);
  f.setCookie('_ga');
  f.collector.undoRevoke();
  f.set('_ga', '1');
  await later(5, null);
  await f.collector.snapshot(f.page);
  assert.equal(f.find('_ga')?.stage, 'scelta');

  // due schede sulla stessa origine: sessionStorage è di ciascuna, e la lettura lenta della prima non va persa
  const tab = (key: string, ms: number) => {
    const fr = { isDetached: () => false, url: () => 'http://sito.test/', page: () => p, evaluate: () => later(ms, { origin: 'http://sito.test', local: [[`l_${key}`, '1']], session: [[`s_${key}`, '1']] }) } as unknown as Frame;
    const p = { mainFrame: () => fr, frames: () => [fr] } as unknown as Page;
    return p;
  };
  const slow = f.collector.snapshot(tab('a', 100));
  await later(20, null);
  await f.collector.snapshot(tab('b', 0));
  await slow;
  for (const k of ['s_a', 's_b', 'l_a', 'l_b']) assert.ok(f.key(k), k);
});

/* ---------------- Stadio "preferenze": passaggi e testi del rapporto ---------------- */

test('Collector: lo stadio "preferenze" non è una scelta, si ripristina e si azzera alla pagina successiva', async () => {
  const f = fake();
  const stageNow = () => f.collector.stage;
  f.collector.beginNavigation('http://sito.test/');
  f.set('_ga', '1');
  await f.collector.beforePreferences(f.page);
  assert.equal(f.find('_ga')?.stage, 'caricamento', 'scritto prima di aprire le preferenze');
  assert.equal(f.collector.phase, 'prima');
  assert.equal(stageNow(), 'preferenze');
  assert.ok(f.collector.visits[0].interactionAt);
  await f.collector.beforeChoice(f.page);
  f.request('/a');
  f.collector.undoChoice();
  assert.equal(stageNow(), 'preferenze', 'scelta non riuscita: le preferenze restano aperte');
  assert.equal(f.collector.results().requests[0].stage, 'preferenze');
  f.collector.markScroll();
  assert.equal(stageNow(), 'scroll', 'conta l\'ultima interazione');
  await f.collector.beforePreferences(f.page);
  f.collector.beginNavigation('http://sito.test/b');
  assert.equal(stageNow(), 'caricamento', 'pagina nuova, nessuna interazione');
  // dopo la scelta o la revoca aprire le preferenze non cambia lo stadio
  await f.collector.beforeChoice(f.page);
  await f.collector.beforePreferences(f.page);
  assert.equal(stageNow(), 'scelta');
  await f.collector.beforeRevoke(f.page);
  f.collector.undoRevoke();
  assert.equal(stageNow(), 'scelta');
});

test('testi: il momento prima della scelta dice ciò che è avvenuto davvero; quelli già in uso non cambiano', () => {
  const when = (...s: Stage[]) => stageWhen(s).when;
  // testi delle rilevazioni precedenti, parola per parola
  assert.equal(when('scroll', 'scroll'), 'prima di qualsiasi scelta sul banner, ma solo dopo lo scroll della pagina e il movimento del mouse');
  assert.equal(stageWhen(['scroll']).lead, 'dopo lo scroll, ');
  for (const mix of [['caricamento'], ['caricamento', 'scroll'], ['caricamento', 'preferenze'], ['scroll', 'preferenze', 'caricamento']] as Stage[][]) {
    assert.equal(when(...mix), 'prima di qualsiasi scelta sul banner, già al caricamento della pagina', mix.join());
    assert.equal(stageWhen(mix).lead, '');
  }
  assert.equal(stageWhen(['scroll'], true).when, 'senza alcun meccanismo di consenso (nessun banner rilevato), ma solo dopo lo scroll della pagina e il movimento del mouse');
  // solo preferenze, e misto
  assert.equal(when('preferenze'), "prima di qualsiasi scelta sul banner, ma solo dopo l'apertura delle preferenze del banner");
  assert.match(when('scroll', 'preferenze'), /in alcuni casi lo scroll .*, in altri l'apertura delle preferenze del banner$/);
  assert.match(stageLabel('preferenze'), /apertura delle preferenze/);
  // screenshot: quello di fine pagina solo se lì l'elemento è comparso con lo scroll
  assert.deepEqual(momentScreenshots(['scroll']), ['1-banner', '3-fine']);
  assert.deepEqual(momentScreenshots(['preferenze']), ['1-banner']);
  assert.deepEqual(momentScreenshots(['scroll', 'preferenze']), ['1-banner', '3-fine']);
  assert.deepEqual(momentScreenshots(['caricamento', 'scroll']), ['1-banner']);
});

const SITE = 'https://www.esempio.test';
const ck = (name: string, stage: Stage) => ({ name, domain: 'esempio.test', path: '/', expires: null, httpOnly: false, secure: false, sameSite: 'Lax', party: 'prima', phase: 'prima', stage, firstSeenUrl: `${SITE}/`, firstSeenAt: '', valuePreview: '', classification: { category: 'statistica', platform: 'Google Analytics', source: 'test' } });
const rq = (seq: number, stage: Stage) => ({ seq, at: '', msFromChoice: null, url: 'https://ads.test/c?x=1', host: 'ads.test', method: 'GET', resourceType: 'image', party: 'terza', phase: 'prima', stage, pageUrl: `${SITE}/`, tracker: { company: 'PubblicitàTest', category: 'marketing' }, status: 200 });
const mk = (id: string, scenario: ScenarioName, cookies: unknown[], requests: unknown[] = []): SessionResult =>
  ({ id, site: SITE, registrableDomain: 'esempio.test', scenario, pageType: 'home', pages: [`${SITE}/`], startedAt: '', endedAt: '', choiceAt: null, cookies, storage: [], requests, har: null, errors: [],
    screenshots: [{ label: '1-banner', file: `${id}_1.png` }, { label: '3-fine', file: `${id}_3.png` }],
    interaction: { method: 'euristica', detectedCmps: [], outcome: scenario === 'nessuna-azione' ? 'non-applicabile' : 'eseguito', layer: null, via: null, detail: '', verification: 'non-applicabile', verificationDetail: '', bannerVisibleBefore: true, bannerVisibleAfter: null } }) as unknown as SessionResult;
const cookieFinding = (...sessions: SessionResult[]) => cookiePrimaDelConsenso.evaluate({ sessions, comparison: [] } as never)[0];
const files = (f: { evidence: { file: string }[] }) => f.evidence.map((e) => e.file);

test('rilievi: solo preferenze, scroll e preferenze, caricamento e preferenze', () => {
  const only = cookieFinding(mk('S2', 'rifiuta', [ck('_ga', 'preferenze')]));
  assert.match(only.headline!, /dopo l'apertura delle preferenze, prima di qualsiasi scelta sul banner/);
  assert.doesNotMatch(JSON.stringify(only), /scroll/);
  assert.deepEqual(files(only), ['S2_1.png']);

  const mixed = cookieFinding(mk('S1', 'nessuna-azione', [ck('_ga', 'scroll')]), mk('S2', 'rifiuta', [ck('_ga', 'preferenze')]));
  assert.match(mixed.headline!, /dopo lo scroll o l'apertura delle preferenze, /);
  assert.ok(mixed.details.some((d) => /^cookie "_ga".*dopo lo scroll.*in altre sessioni dopo l'apertura delle preferenze/.test(d)), mixed.details.join(' | '));
  assert.deepEqual(files(mixed), ['S1_1.png', 'S1_3.png']);

  const load = cookieFinding(mk('S1', 'nessuna-azione', [ck('_ga', 'caricamento')]), mk('S2', 'rifiuta', [ck('_ga', 'preferenze')]));
  assert.match(load.description, /già al caricamento della pagina/);
  assert.ok(load.details.some((d) => /^cookie "_ga".*al caricamento, senza interazioni/.test(d)), load.details.join(' | '));
  assert.doesNotMatch(load.headline!, /preferenze|scroll/);

  const reqs = [rq(1, 'caricamento'), rq(2, 'scroll'), rq(3, 'preferenze')] as unknown as SessionResult['requests'];
  assert.match(stageBreakdown(reqs), /al caricamento: 1, dopo lo scroll e il movimento del mouse: 1, dopo l'apertura delle preferenze: 1/);
  assert.doesNotMatch(stageBreakdown(reqs.slice(0, 2)), /preferenze/, 'rilevazioni precedenti: stesso testo');
  const t = richiestaTrackerPrimaDelConsenso.evaluate({ sessions: [mk('S2', 'rifiuta', [], [rq(1, 'preferenze')])] } as never)[0];
  assert.match(t.description, /^Prima di qualsiasi scelta sul banner, ma solo dopo l'apertura delle preferenze del banner/);
  assert.deepEqual(files(t), ['S2_1.png']);
});

test('scheda: un fatto visto solo con le preferenze aperte si riproduce aprendole, non "senza toccare il banner"', () => {
  const cfg = { protocollo: { attesaDopoCaricamento: 1, attesaDopoScroll: 1, attesaDopoScelta: 1, scroll: true }, scenari: { pagineDopoScelta: 1 } };
  const run = (sessions: SessionResult[]) => {
    const f = { ...cookieFinding(...sessions), id: 'R-001', ruleId: 'cookie-prima-del-consenso' } as unknown as Finding;
    return { f, r: reproduction(f, { config: cfg, sessions, hashes: new Map(), browserVersion: 'x' } as never), only: onlyAfterPreferences(f, sessions) };
  };
  const a = run([mk('S1', 'nessuna-azione', []), mk('S2', 'rifiuta', [ck('_ga', 'preferenze')])]);
  assert.equal(a.only, true);
  assert.match(a.r.steps.join(' '), /apri le preferenze con .* senza scegliere nulla/);
  assert.doesNotMatch(a.r.steps.join(' '), /Non toccare il banner/);
  assert.equal(a.r.when, "dopo l'apertura delle preferenze, prima di qualsiasi scelta");
  assert.match(a.r.cookies ?? '', /_ga/);
  const b = run([mk('S1', 'nessuna-azione', [ck('_ga', 'scroll')]), mk('S2', 'rifiuta', [ck('_ga', 'preferenze')])]);
  assert.equal(b.only, false);
  assert.match(b.r.steps.join(' '), /Non toccare il banner/);
  assert.equal(b.r.when, 'prima di qualsiasi clic');
});
