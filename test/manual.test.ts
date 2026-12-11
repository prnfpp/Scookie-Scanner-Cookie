import { expandFindings } from '../src/report/parts.js';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { stringify } from 'yaml';
import type { Collector } from '../src/browser/collector.js';
import { manualJourney } from '../src/browser/manual.js';
import { loadConfig } from '../src/config/load.js';
import { recordingFile, regenerateRun, runAudit, type RunResult } from '../src/run.js';
import { FIXTURES, startFixtureServer } from './fixtures/server.js';

let srv: Awaited<ReturnType<typeof startFixtureServer>>;
let result: RunResult;
let cfgPath: string;
const logs: string[] = [];
const url = (host: string, path = '/') => `http://${host}:${srv.port}${path}`;

before(async () => {
  srv = await startFixtureServer();
  const dir = mkdtempSync(join(tmpdir(), 'scookie-manuale-'));
  const config = {
    cliente: 'Prova navigazione manuale',
    output: join(dir, 'runs'),
    browser: { hostResolverRules: 'MAP * 127.0.0.1', verificaUscita: 'no' },
    protocollo: { attesaDopoCaricamento: 300, attesaDopoScroll: 200, attesaDopoScelta: 800, pausaTraSessioni: 0, timeoutNavigazione: 15000 },
    scenari: { attivi: ['nessuna-azione'], ripetizioni: 2 },
    report: { pdf: false },
    trackerExtra: join(FIXTURES, 'tracker-test.yaml'),
    siti: [
      // sito irraggiungibile (porta chiusa): nessuna criticità deve nascere da sessioni senza pagine
      { url: 'http://spento.test:1/', sitemap: false, seguiLink: false, esplora: 'no' },
      {
        url: url('sito-a.test'),
        soloPagineExtra: true,
        navigazioneManuale: { istruzioni: 'Apri la scheda del prodotto Alfa', scenari: ['rifiuta'], maxMinuti: 2 },
      },
    ],
  };
  cfgPath = join(dir, 'config.yaml');
  writeFileSync(cfgPath, stringify(config));
  // L'operatore simulato: controlla il riquadro, naviga e preme "Ho finito"
  result = await runAudit(loadConfig(cfgPath), {
    log: (m) => logs.push(m),
    manualDriver: async (page) => {
      await page.locator('#scookie-operatore').waitFor({ state: 'attached', timeout: 10000 });
      // azioni vere (clic e campo compilato): vengono registrate per rigiocarle nelle esecuzioni successive
      await page.click('nav >> text=Alfa');
      await page.fill('input[name="targa"]', 'AA123BB');
      await page.locator('input[name="targa"]').blur();
      await page.click('#calcola');
      await page.waitForURL(/beta\.html/);
      await page.waitForTimeout(1500);
      await page.locator('#scookie-operatore >> text=Ho finito').click();
    },
  });
});

after(async () => {
  await srv?.close();
});

test('navigazione manuale: registrata come una sessione, con le pagine percorse dall\'operatore', () => {
  const s = result.sessions.find((x) => x.manual)!;
  assert.ok(s, 'sessione manuale presente');
  assert.equal(s.scenario, 'rifiuta');
  assert.equal(s.interaction.outcome, 'eseguito');
  assert.equal(s.manual!.endedBy, 'operatore');
  assert.ok(s.manual!.pages.some((p) => p.endsWith('/prodotti/alfa.html')), s.manual!.pages.join(', '));
  // il tracciamento dopo il rifiuto durante la navigazione manuale è rilevato come nelle sessioni automatiche
  assert.ok(expandFindings(result.findings).some((f) => f.ruleId === 'attivazione-dopo-rifiuto' && f.scenario === 'rifiuta'));
  const html = readFileSync(join(result.runDir, 'report.html'), 'utf8');
  assert.match(html, /Navigazione manuale<\/strong> — sessione .*-manuale, scenario "rifiuta", conclusa dall'operatore/);  // il registro dell'audit resta nella cartella della rilevazione, con le stesse righe mostrate a schermo
  const registro = readFileSync(join(result.runDir, 'registro.txt'), 'utf8');
  assert.match(registro, /Percorso registrato \(\d+ passi\) salvato/);
  assert.match(registro, /^Revisione: /m);
  assert.ok(!(JSON.parse(readFileSync(join(result.runDir, 'manifest.json'), 'utf8')).file as { path: string }[]).some((f) => f.path === 'registro.txt'));
});

test('percorso della navigazione manuale rigiocato già nella stessa esecuzione: i fatti diventano ripetibili', () => {
  const replays = result.sessions.filter((x) => x.replay && x.site.includes('sito-a.test'));
  assert.deepEqual(replays.map((x) => [x.scenario, x.repeat]).sort(), [['rifiuta', 1], ['rifiuta', 2]]);
  for (const s of replays) assert.equal(s.replay!.stepsDone, 3, s.replay!.stoppedAt);
  // il tracciamento dopo il rifiuto visto nella navigazione manuale è ripetuto dai percorsi: non più «solo manuale»
  const f = expandFindings(result.findings).find((x) => x.ruleId === 'attivazione-dopo-rifiuto' && x.site.includes('sito-a.test'))!;
  assert.ok(f.repeats && !f.repeats.manual, JSON.stringify(f.repeats));
  assert.equal(f.repeats!.of, 2);
  assert.ok(logs.some((l) => /Percorso registrato \(3 passi\) salvato .*si rigioca in automatico 2 volte in questa esecuzione/.test(l)), logs.join('\n'));
});

test('navigazioni manuali eseguite prima delle sessioni automatiche', () => {
  const iManual = logs.findIndex((l) => /Navigazioni manuali \(1\)/.test(l));
  const iAuto = logs.findIndex((l) => /sessioni automatiche/.test(l));
  assert.ok(iManual >= 0 && iAuto > iManual, logs.join('\n'));
});

test('sito irraggiungibile: sessioni non valide, nessuna criticità, avviso nel report', () => {
  const ss = result.sessions.filter((x) => x.site.includes('spento.test'));
  assert.ok(ss.length && ss.every((x) => x.unreachable));
  assert.ok(!expandFindings(result.findings).some((f) => f.sites.some((x) => x.includes('spento.test'))));
  assert.match(readFileSync(join(result.runDir, 'report.html'), 'utf8'), /Pagine non caricate\.<\/strong>/);
  assert.match(readFileSync(join(result.runDir, 'report.html'), 'utf8'), /Nessun dato per spento\.test/);
});

test('ripetizioni: ogni scenario due volte, le schede dicono in quante è stato osservato', () => {
  const a = result.sessions.filter((x) => x.site.includes('sito-a.test') && x.scenario === 'nessuna-azione');
  assert.deepEqual(a.map((x) => x.repeat).sort(), [1, 2]);
  const f = expandFindings(result.findings).find((x) => x.ruleId === 'cookie-prima-del-consenso' && x.site.includes('sito-a.test'))!;
  assert.equal(f.repeats?.seen, 2);
  assert.equal(f.repeats?.of, 2);
  assert.ok(!f.repeats?.manual);
  assert.match(readFileSync(join(result.runDir, 'report.html'), 'utf8'), /Osservato in 2 su 2 esecuzioni/);
});

test('riquadro "Ho finito": formattato e cliccabile con CSP restrittiva e finestra modale del sito', async () => {
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext();
    await ctx.route('http://csp.test/**', (r) =>
      r.fulfill({
        contentType: 'text/html',
        headers: { 'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self'; require-trusted-types-for 'script'" },
        body: '<!doctype html><body><h1>CSP</h1><dialog id=d><p>Modale</p></dialog><script>document.getElementById("d").showModal()</script></body>',
      }),
    );
    const page = await ctx.newPage();
    await page.goto('http://csp.test/');
    let external: (() => void) | null = null;
    const collector = { snapshot: async () => {}, currentUrl: '' } as unknown as Collector;
    const journey = manualJourney(page, collector, { instructions: 'Prova <b>fittizia</b>', maxMs: 30000 }, undefined, (f) => (external = f ?? external));
    const btn = page.locator('#scookie-operatore >> text=Ho finito');
    await btn.waitFor();
    assert.equal(await btn.evaluate((b) => getComputedStyle(b).backgroundColor), 'rgb(52, 199, 89)');
    assert.ok(await page.locator('#scookie-operatore >> text=Prova <b>fittizia</b>').count(), 'istruzioni come testo');
    assert.ok(external, 'chiusura disponibile anche per l\'interfaccia');
    await btn.click({ timeout: 5000 });
    assert.equal((await journey).endedBy, 'operatore');
  } finally {
    await browser.close();
  }
});

test('navigazione manuale: schede aperte dal sito, pagina di errore e ritorno indietro', async () => {
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext();
    await ctx.route('http://schede.test/**', (r) => {
      const u = new URL(r.request().url());
      if (u.pathname === '/') return r.fulfill({ contentType: 'text/html', body: '<!doctype html><body><a id="nuova" href="/seconda" target="_blank">Apri</a> <a id="rotto" href="/manca">Rotto</a></body>' });
      if (u.pathname === '/seconda') return r.fulfill({ contentType: 'text/html', body: '<!doctype html><body><h1>Seconda</h1></body>' });
      return r.fulfill({ status: 404, contentType: 'text/html', body: '<!doctype html><body>404</body>' });
    });
    const page = await ctx.newPage();
    await page.goto('http://schede.test/');
    const collector = { snapshot: async () => {}, currentUrl: '' } as unknown as Collector;
    const journey = manualJourney(page, collector, { instructions: 'Prova', maxMs: 30000, siteHost: 'altro.test' });
    await page.locator('#scookie-operatore').waitFor({ state: 'attached' });
    // il riquadro avvisa che la pagina non è sul sito del controllo
    assert.ok(await page.locator('#scookie-operatore >> text=/non su altro\\.test/').count());
    // pagina sbagliata (404), poi indietro con il pulsante del browser
    await page.click('#rotto');
    await page.waitForURL(/manca/);
    await page.goBack();
    await page.waitForTimeout(500);
    // link in una nuova scheda: la navigazione continua lì; chiudere la prima scheda non chiude la sessione
    const [tab] = await Promise.all([ctx.waitForEvent('page'), page.click('#nuova')]);
    await tab.waitForLoadState();
    await page.close();
    await tab.locator('#scookie-operatore >> text=Ho finito').click({ timeout: 10000 });
    const out = await journey;
    assert.equal(out.endedBy, 'operatore');
    assert.ok(out.pages.some((p) => p.endsWith('/seconda')), out.pages.join(', '));
    assert.equal(out.extraTabs, 1);
    assert.deepEqual(out.errorPages?.map((e) => e.status), [404]);
    assert.ok(out.steps.some((st) => st.type === 'indietro'), JSON.stringify(out.steps));
    assert.equal(out.lastPage, tab);
  } finally {
    await browser.close();
  }
});

test('percorso manuale registrato e rigiocato in automatico nella prova successiva', async () => {
  const rec = recordingFile(cfgPath, url('sito-a.test'));
  assert.ok(existsSync(rec), 'percorso salvato accanto alla configurazione');
  const path = JSON.parse(readFileSync(rec, 'utf8')) as { steps: { type: string; value?: string }[] };
  assert.deepEqual(path.steps.map((s) => s.type), ['click', 'fill', 'click']);
  assert.equal(path.steps[1].value, 'AA123BB');
  // seconda esecuzione: nessun operatore, il percorso si rigioca in ogni ripetizione
  const second = await runAudit(loadConfig(cfgPath), { log: () => {} });
  const replays = second.sessions.filter((s) => s.replay);
  assert.equal(replays.length, 2);
  assert.ok(!second.sessions.some((s) => s.manual), 'nessuna sessione manuale');
  for (const s of replays) {
    assert.equal(s.replay!.stepsDone, 3, s.replay!.stoppedAt);
    assert.ok(s.pages.some((p) => /beta\.html\?targa=/.test(p)), s.pages.join(', '));
  }
  assert.match(readFileSync(join(second.runDir, 'report.html'), 'utf8'), /Percorso registrato<\/strong>/);
});

test('rapporto rigenerato dai dati raccolti: dopo un errore nella fase finale e in copia', async () => {
  // rilevazione interrotta dopo la raccolta: restano raccolta.json e le prove, non il rapporto
  const broken = `${result.runDir}_interrotta`;
  cpSync(result.runDir, broken, { recursive: true });
  for (const f of ['report.html', 'manifest.json', 'manifest.json.sha256', 'dati.json']) rmSync(join(broken, f), { force: true });
  const r1 = await regenerateRun(broken, { pdf: false, log: () => {} });
  assert.equal(r1.runDir, broken);
  assert.equal(r1.findings.length, result.findings.length);
  assert.match(readFileSync(join(broken, 'report.html'), 'utf8'), /Rapporto rigenerato<\/strong>/);
  // con il rapporto già presente serve la copia: l'originale non si tocca
  await assert.rejects(regenerateRun(result.runDir, { pdf: false, log: () => {} }), /--copia/);
  const before = readFileSync(join(result.runDir, 'report.html'), 'utf8');
  const r2 = await regenerateRun(result.runDir, { copy: true, pdf: false, log: () => {} });
  assert.notEqual(r2.runDir, result.runDir);
  assert.ok(existsSync(join(r2.runDir, 'report.html')) && existsSync(join(r2.runDir, 'manifest.json')));
  // D: la copia ha il suo HTML interattivo (non quello della cartella originale) e conserva l'ID della rilevazione
  assert.ok(existsSync(join(r2.runDir, 'report-interattivo.html')));
  const idOf = (d: string) => (JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8')) as { idRilevazione: string }).idRilevazione;
  assert.equal(idOf(r2.runDir), idOf(result.runDir));
  assert.equal(readFileSync(join(result.runDir, 'report.html'), 'utf8'), before);
});

test('dati digitati: né il rapporto rivisto né la copia per la consegna li contengono, e la consegna tiene la revisione', async () => {
  const { readdirSync } = await import('node:fs');
  const { gunzipSync } = await import('node:zlib');
  const { applyReview, readReview, readReviewRows, writeReviewRows } = await import('../src/report/review.js');
  const { deliverRun } = await import('../src/consegna.js');
  const { setRevealTypedData, setTestData } = await import('../src/util/pii.js');
  const TYPED = /AA123BB|AA%20?123%20?BB/i;
  const read = (f: string) => (f.endsWith('.gz') ? gunzipSync(readFileSync(f)) : readFileSync(f)).toString('utf8');
  const files = (d: string) => readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
  // AA123BB è la targa dell'identità fittizia predefinita (dichiarata, in chiaro): senza identità predefinita la stessa
  // rilevazione la ha come valore digitato dall'operatore e non dichiarato
  const dir = `${result.runDir}_digitati`;
  cpSync(result.runDir, dir, { recursive: true });
  for (const f of readdirSync(dir)) if (f !== 'raccolta.json' && f !== 'evidenze') rmSync(join(dir, f), { recursive: true, force: true });
  const raccolta = JSON.parse(readFileSync(join(dir, 'raccolta.json'), 'utf8')) as { identitaPredefinita?: boolean };
  raccolta.identitaPredefinita = false;
  writeFileSync(join(dir, 'raccolta.json'), JSON.stringify(raccolta));
  await regenerateRun(dir, { pdf: false, log: () => {} });
  assert.ok((JSON.parse(readFileSync(join(dir, 'dati.json'), 'utf8')) as { datiDigitati: { valore: string }[] }).datiDigitati.some((e) => e.valore === 'AA123BB'));
  assert.doesNotMatch(read(join(dir, 'report.html')), TYPED, 'il rapporto originale la maschera');
  // il valore digitato c'è davvero nelle prove grezze (altrimenti il test non dimostra nulla)
  assert.ok(files(dir).some((f) => /\.har(\.gz)?$/.test(f) && TYPED.test(read(f))), 'HAR con la targa digitata');
  const key = readReviewRows(dir)[0].chiave;
  writeReviewRows(dir, [{ chiave: key, esito: 'falso positivo', nota: 'visto con targa AA123BB' }]);
  // come in un processo nuovo o nell'interfaccia dopo l'audit di un altro cliente: dati di prova vuoti o diversi
  setTestData([]);
  setRevealTypedData(true);
  try {
    await applyReview(dir, { pdf: false });
    for (const f of ['report-rivisto.html', 'report-rivisto-interattivo.html']) assert.doesNotMatch(read(join(dir, f)), TYPED, f);
    setTestData([]);
    setRevealTypedData(true);
    const r = await deliverRun(dir, { pdf: false, log: () => {} });
    const leaks = files(r.runDir).filter((f) => !/\.(png|jpe?g|webp)$/i.test(f) && TYPED.test(read(f)));
    assert.deepEqual(leaks, [], 'nessun file della consegna contiene la targa');
    // la revisione arriva nella copia, con il suo rapporto rivisto
    assert.equal(readReview(r.runDir)!.get(key)?.esito, 'falso positivo');
    assert.ok(existsSync(join(r.runDir, 'report-rivisto.html')), 'rapporto rivisto nella consegna');
  } finally {
    setTestData([]);
    setRevealTypedData(false);
  }
});
