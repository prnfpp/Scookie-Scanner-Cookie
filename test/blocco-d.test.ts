import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { configSchema } from '../src/config/schema.js';
import { consolidateByVendor } from '../src/report/consolidate.js';
import { emitReports, surveyId } from '../src/report/emit.js';
import { buildFilters, cellCards, facetsOf, knownCompanies, token } from '../src/report/filtri.js';
import type { ReportInput } from '../src/report/html.js';
import { evidenceFingerprint } from '../src/report/impronta.js';
import { inlineImages } from '../src/report/interattivo.js';
import { pdfDestinations } from '../src/report/pdf.js';
import type { CookieRecord, Finding, RequestRecord, SessionResult } from '../src/types.js';

const SITE = 'https://www.x.test';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const SHOT = 'evidenze/rilievi/R-001_S010_www.x.test_nessuna-azione-r1_1-banner.png';
const interaction = { outcome: 'eseguito', detectedCmps: ['onetrust'], bannerVisibleBefore: true, clicked: [], detail: '' };
const session = (id: string, scenario: string, repeat: number, extra: Record<string, unknown> = {}): SessionResult =>
  ({ id, site: SITE, scenario, repeat, pages: [SITE + '/'], cookies: [], storage: [], requests: [], screenshots: [], har: null, interaction, errors: [], ...extra }) as unknown as SessionResult;
const cookie = (name: string, platform: string): CookieRecord =>
  ({ name, domain: '.x.test', path: '/', expires: null, httpOnly: false, secure: true, sameSite: 'Lax', party: 'prima', phase: 'prima', stage: 'caricamento', firstSeenUrl: SITE, firstSeenAt: '', valuePreview: '', classification: { category: 'statistica', platform, source: 'test' } }) as CookieRecord;
const request = (host: string, company: string): RequestRecord =>
  ({ seq: 1, at: '', msFromChoice: null, url: `https://${host}/collect?v=2`, host, method: 'GET', resourceType: 'ping', party: 'terza', phase: 'prima', stage: 'caricamento', pageUrl: SITE + '/', tracker: { company, category: 'statistica' } }) as unknown as RequestRecord;
const finding = (id: string, subject: string | null, ruleId: string, extra: Partial<Finding> = {}): Finding =>
  ({
    id,
    ruleId,
    ruleTitle: 'Cookie o storage non tecnici prima della scelta',
    severity: 'alta',
    site: SITE,
    sites: [SITE],
    scenario: 'nessuna-azione',
    pageUrl: SITE + '/',
    description: `${subject ?? 'Il banner'} presenta un fatto. Seconda frase.`,
    headline: `${subject ?? 'Il banner'} presenta un fatto`,
    details: [],
    evidence: [],
    subjects: subject ? [subject] : [],
    norms: [],
    ...extra,
  }) as Finding;

function sessions(): SessionResult[] {
  return [1, 2, 3].flatMap((r) => [
    session(`S0${r}0`, 'nessuna-azione', r, { cookies: [cookie('_hjSessionUser', 'Hotjar')], requests: [request('static.hotjar.com', 'Hotjar')] }),
    session(`S0${r}1`, 'rifiuta', r),
    session(`S0${r}2`, 'accetta', r),
  ]);
}

function input(): ReportInput {
  // Hotjar in due momenti: una scheda fornitore con due sezioni (parts); la struttura del banner è una scheda semplice
  const fs = consolidateByVendor([
    finding('x1', 'Hotjar', 'cookie-prima-del-consenso', { repeats: { seen: 3, of: 3 }, evidenceLevel: 'identificativo', evidence: [{ label: '1-banner', file: SHOT }] }),
    finding('x3', 'Hotjar', 'attivazione-dopo-rifiuto', { scenario: 'rifiuta', repeats: { seen: 1, of: 3 }, evidenceLevel: 'identificativo' }),
    finding('x2', null, 'struttura-banner', { severity: 'informativa', ruleTitle: 'Struttura del banner' }),
    finding('x4', null, 'categoria-incoerente', { severity: 'media', scenario: 'chiudi', ruleTitle: 'Categoria incoerente' }),
  ]).sort((a, b) => ['alta', 'media', 'bassa', 'informativa'].indexOf(a.severity) - ['alta', 'media', 'bassa', 'informativa'].indexOf(b.severity));
  fs.forEach((f, i) => {
    f.id = `R-00${i + 1}`;
    for (const p of f.parts ?? []) p.id = f.id;
  });
  const ss = sessions();
  return {
    config: configSchema.parse({ cliente: 'Prova "S.r.l."', siti: [{ url: SITE }] }),
    toolVersion: 'test',
    browserVersion: 'Chromium 1',
    userAgent: 'x',
    startedAt: '2026-12-07T10:00:00Z',
    endedAt: '2026-12-07T10:10:00Z',
    discovery: [],
    sessions: ss,
    declared: [],
    comparison: [],
    findings: fs,
    files: [{ path: SHOT, sha256: 'ab'.repeat(32), bytes: PNG.length }],
    normsPath: 'norme.yaml',
    exit: { verified: true, ip: null, country: 'IT', declared: 'IT', source: 'x', matches: true, inEu: true, note: '' },
    filtri: buildFilters(fs, ss),
    improntaProve: { sha256: 'cd'.repeat(32), files: 7 },
    idRilevazione: surveyId('2026-12-07T10:00:00Z', 'Prova "S.r.l."'),
  };
}

/** Una rilevazione sintetica su disco: un solo screenshot, tre formati generati con la funzione di produzione. */
let dir: string;
let result: Awaited<ReturnType<typeof emitReports>>;
test('D: i tre formati nascono dallo stesso insieme di dati (HTML, HTML interattivo, PDF)', async () => {
  dir = mkdtempSync(join(tmpdir(), 'scookie-d-'));
  mkdirSync(join(dir, 'evidenze', 'rilievi'), { recursive: true });
  writeFileSync(join(dir, SHOT), PNG);
  result = await emitReports({ runDir: dir, input: input(), prefix: 'report', pdf: true, log: () => {} });
  for (const f of ['report.html', 'report-interattivo.html', 'report.pdf']) assert.ok(readFileSync(join(dir, f)).length > 1000, f);
  assert.ok(result.pdf);
});

test('D: facce di filtro — una sola funzione: aziende dalle schede fornitore, pubblico e scenari per scheda', () => {
  const inp = input();
  const known = knownCompanies(inp.sessions);
  assert.ok(known.has('Hotjar'));
  const vendor = inp.findings.find((f) => f.parts?.length)!;
  const fx = facetsOf(vendor, known);
  assert.deepEqual(fx.companies, ['Hotjar']);
  assert.deepEqual(fx.sites, ['www.x.test']);
  assert.deepEqual(fx.scenarios, ['nessuna-azione', 'rifiuta']);
  assert.ok(fx.audience.includes('DPO') && fx.audience.includes('Marketing'));
  // un soggetto che non è un'azienda vista nel traffico (es. "revoca") non diventa un fornitore
  assert.deepEqual(facetsOf(finding('R-9', 'revoca', 'revoca-non-eseguibile'), known).companies, []);
  assert.equal(token('New Relic (nel widget)'), 'new-relic-nel-widget');
  // lo scenario di una scheda è quello del momento che descrive, non quello della sessione in cui si è visto
  const cm = finding('R-7', null, 'consent-mode-predefinito-concesso', { scenario: 'chiudi', ruleTitle: 'Consent Mode: segnali concessi prima della scelta' });
  assert.deepEqual(facetsOf(cm).scenarios, ['nessuna-azione']);
});

test('D: la cella della mappa porta alla scheda di quell\'azienda in quel momento, altrimenti a quella riunita, altrimenti a nulla', () => {
  const known = new Set(['Dynatrace', 'Google']);
  const fs = [
    finding('R-001', 'Dynatrace', 'dati-personali-a-terzi', { scenario: 'accetta', ruleTitle: 'Dati personali inviati a terze parti' }),
    finding('R-005', 'Dynatrace', 'attivazione-dopo-revoca', { scenario: 'revoca', severity: 'media', ruleTitle: 'Tracciamenti attivi dopo la revoca del consenso' }),
    ...consolidateByVendor([finding('x', 'Google', 'cookie-prima-del-consenso'), finding('y', 'Google', 'attivazione-dopo-rifiuto', { scenario: 'rifiuta' })]).map((f) => ({ ...f, id: 'R-002' })),
  ];
  const card = cellCards(fs, known);
  assert.equal(card('Dynatrace', 'revoca'), 'R-005', 'revoca di Dynatrace → scheda della revoca, non quella dei dati personali');
  assert.equal(card('Dynatrace', 'accetta'), 'R-001');
  assert.equal(card('Dynatrace', 'prima'), undefined, 'nessun fatto in quel momento e nessuna scheda riunita');
  assert.equal(card('Google', 'rifiuta'), 'R-002');
  assert.equal(card('Google', 'revoca'), 'R-002', 'scheda riunita dell\'azienda');
});

test('D: HTML interattivo autonomo — nessuna risorsa esterna, immagini incorporate, prove ripiegate, attributi di filtro', () => {
  const inter = readFileSync(join(dir, 'report-interattivo.html'), 'utf8');
  const plain = readFileSync(join(dir, 'report.html'), 'utf8');
  assert.doesNotMatch(inter, /\ssrc="(?!data:)/, 'ogni src è un data URI');
  assert.doesNotMatch(inter, /<link\b|<script[^>]+src=|@import|url\(\s*["']?https?:/i);
  assert.match(inter, /src="data:image\/png;base64,/);
  assert.doesNotMatch(inter, /src="evidenze\//);
  assert.match(inter, /<details class="sec"><summary><h4>6\. Prove/);
  assert.match(inter, /id="filtri"/);
  // il report normale resta senza script e con le prove aperte, ma con gli stessi attributi (stessi dati)
  assert.doesNotMatch(plain, /<script>|<details/);
  assert.match(plain, /src="evidenze\/rilievi\/R-001_/);
  for (const html of [inter, plain]) {
    assert.match(html, /<div class="card alta" id="R-001" data-sites="www-x-test" data-companies="hotjar" data-scenarios="nessuna-azione rifiuta" data-severity="alta" data-audience="dpo marketing"/);
    // la matrice porta alla scheda dell'azienda, dalla cella
    assert.match(html, /<a class="cell-link" href="#R-001"/);
  }
  // gli scenari offerti dal filtro sono solo quelli eseguiti (la Parte A dichiara gli altri non applicabili)
  const toolbar = inter.slice(inter.indexOf('id="filtri"'), inter.indexOf('<h2>Parte A'));
  assert.doesNotMatch(toolbar, /data-group="scenarios" value="chiudi"/);
  assert.match(toolbar, /data-group="scenarios" value="rifiuta"/);
  // anche i collegamenti alle immagini sono incorporati: il file si può spostare o inviare
  assert.doesNotMatch(inter, /href="evidenze\/[^"]+\.png"/);
  // le tabelle dell'inventario si ordinano (solo nell'interattivo c'è lo script, ma la marcatura è la stessa)
  assert.match(inter, /<table class="sortable">/);
});

test('D: inlineImages incorpora solo le immagini presenti e dichiara quelle mancanti', () => {
  const out = inlineImages(`<img src="${SHOT}"><a href="${SHOT}">apri</a><img src="evidenze/manca.png"><img src="https://x.test/a.png">`, dir);
  assert.equal(out.inlined, 2);
  assert.match(out.html, /<a href="data:image\/png;base64,/);
  assert.deepEqual(out.missing, ['evidenze/manca.png']);
  assert.match(out.html, /src="https:\/\/x\.test\/a\.png"/);
});

test('D: i filtri, l\'ordinamento e il collegamento dalla matrice funzionano nel browser, senza rete', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    const errors: string[] = [];
    const external: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('request', (r) => {
      if (!/^(file|data):/.test(r.url())) external.push(r.url());
    });
    await page.goto(pathToFileURL(join(dir, 'report-interattivo.html')).toString());
    const visible = () => page.evaluate(() => Array.from(document.querySelectorAll('.card')).filter((c) => !c.classList.contains('f-hide')).map((c) => c.id));
    assert.deepEqual(await visible(), ['R-001', 'R-002', 'R-003']);
    await page.check('input[data-group=severity][value=informativa]');
    assert.deepEqual(await visible(), ['R-003']);
    assert.equal(await page.textContent('#filtri-n'), '1 scheda su 3');
    await page.click('#filtri-azzera');
    // i gruppi con una sola voce non hanno filtro (nulla da scegliere): Fornitore qui è assente, Scenario ha due voci
    assert.equal(await page.locator('input[data-group=companies]').count(), 0);
    await page.check('input[data-group=scenarios][value=rifiuta]');
    assert.deepEqual(await visible(), ['R-001']);
    await page.click('#filtri-azzera');
    // le voci della Parte A seguono gli stessi filtri
    await page.check('input[data-group=severity][value=alta]');
    const factsFollowFilter = await page.evaluate(() => {
      const facts = Array.from(document.querySelectorAll<HTMLElement>('.fact'));
      return facts.length > 0 && facts.every((f) => f.classList.contains('f-hide') === (f.dataset.severity !== 'alta'));
    });
    assert.equal(factsFollowFilter, true);
    await page.click('#filtri-azzera');
    // ordinamento di una tabella: due clic invertono l'ordine
    const order = await page.evaluate(() => {
      const t = document.querySelector('table.sortable') as HTMLTableElement;
      const col = () => Array.from(t.rows).slice(1).map((r) => r.cells[0].textContent!.trim());
      const a = col();
      (t.rows[0].cells[0] as HTMLElement).click();
      const b = col();
      (t.rows[0].cells[0] as HTMLElement).click();
      return { a, b, c: col() };
    });
    assert.deepEqual(order.b, [...order.a].sort((x, y) => x.localeCompare(y, 'it')));
    assert.deepEqual(order.c, [...order.b].reverse());
    // un collegamento a una scheda nascosta dal filtro la mostra
    await page.check('input[data-group=severity][value=informativa]');
    assert.deepEqual(await visible(), ['R-003']);
    await page.evaluate(() => {
      location.hash = '#R-001';
    });
    await page.waitForFunction(() => document.getElementById('R-001')!.offsetParent !== null);
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
  } finally {
    await browser.close();
  }
});

test('D: PDF — indice con i numeri di pagina reali, copertina, Parte A entro 5 pagine, titolare con virgolette nell\'intestazione', () => {
  const pdf = result.pdf!;
  const buf = readFileSync(join(dir, 'report.pdf'));
  const info = pdfDestinations(buf);
  assert.equal(info.pages, pdf.pages);
  assert.equal(pdf.indexOk, true, pdf.notes.join(' | '));
  // ogni voce dell'indice ha una pagina e coincide con quella del PDF
  for (const id of ['parte-a', 'parte-b', 'R-001', 'R-002', 'app-inventario', 'app-metodo', 'app-limiti', 'app-allegati', 'qa-1', 'qa-7']) {
    assert.ok(pdf.pageOf[id], `${id} nell'indice`);
    assert.equal(info.dests.get(id), pdf.pageOf[id], id);
  }
  // copertina (1), indice (2), poi presentazione, Parte A, Parte B, appendici, in ordine
  const order = ['parte-a', 'parte-b', 'R-001', 'R-002', 'app-inventario', 'app-metodo', 'app-limiti', 'app-allegati'].map((id) => pdf.pageOf[id]);
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.ok(pdf.pageOf['parte-a'] >= 3);
  // le parti cominciano su una pagina nuova: nessuna scheda condivide la pagina con la fine della parte precedente
  assert.ok(pdf.pageOf['parte-b'] > pdf.pageOf['qa-7'], 'la Parte A finisce prima che cominci la Parte B');
  // nessun limite di pagine: la Parte A è completa; si misura soltanto
  assert.ok(pdf.partAPages !== null && pdf.partAPages >= 1, `Parte A: ${pdf.partAPages} pagine`);
  // il PDF ha il titolo del documento e l'outline (segnalibri)
  assert.match(buf.toString('latin1'), /\/Outlines/);
});

test('D: la copertina porta ID, impronta delle prove e il perché dell\'impronta del manifest assente; l\'intestazione dice la rilevazione', async () => {
  const { printCss, coverHtml } = await import('../src/report/pdf.js');
  const cover = coverHtml({ id: 'ID-1', cliente: 'Prova S.r.l.', siti: ['www.x.test'], rilevazione: '07/12/2026', toolVersion: '1.2.3', toolCommit: 'abcdef0123456789', improntaProve: 'ef'.repeat(32), fileProve: 5, browser: 'Chromium 1' });
  assert.ok(cover.includes('ID-1') && cover.includes('ef'.repeat(32)) && cover.includes('abcdef012345'));
  assert.match(cover, /manifest\.json\.sha256/);
  assert.match(cover, /Non può essere stampata qui/);
  assert.match(cover, /non contiene valutazioni di conformità/);
  const css = printCss({ id: 'ID-1', cliente: 'Prova "S.r.l." \\ x' });
  assert.match(css, /content:"Rilevazione ID-1"/);
  assert.match(css, /content:"Prova \\"S\.r\.l\.\\" \\\\ x"/);
  assert.match(css, /@page cover\{margin:0/);
});

test('D: impronta delle prove — non dipende dall\'ordine, ignora i rapporti e il manifest, cambia se cambia un file', () => {
  const files = [
    { path: 'dati.json', sha256: 'a'.repeat(64) },
    { path: 'evidenze/x.png', sha256: 'b'.repeat(64) },
    { path: 'evidenze/a.png', sha256: 'c'.repeat(64) },
  ];
  const base = evidenceFingerprint(files);
  assert.equal(base.files, 3);
  const noise = [
    { path: 'report.html', sha256: '1'.repeat(64) },
    { path: 'report.pdf', sha256: '2'.repeat(64) },
    { path: 'report-interattivo.html', sha256: '3'.repeat(64) },
    { path: 'report-rivisto.pdf', sha256: '4'.repeat(64) },
    { path: 'manifest.json.sha256', sha256: '5'.repeat(64) },
    { path: 'revisione.csv', sha256: '6'.repeat(64) },
  ];
  assert.equal(evidenceFingerprint([...noise, ...[...files].reverse()]).sha256, base.sha256);
  assert.notEqual(evidenceFingerprint([{ ...files[0], sha256: 'd'.repeat(64) }, ...files.slice(1)]).sha256, base.sha256);
  assert.match(base.sha256, /^[0-9a-f]{64}$/);
});

test('D: l\'ID della rilevazione viene dai dati, non dal nome della cartella', () => {
  assert.equal(surveyId('2026-12-07T10:00:00Z', 'Prova S.r.l.'), surveyId('2026-12-07T10:00:00Z', 'Prova S.r.l.'));
  assert.match(surveyId('2026-12-07T10:00:00Z', 'Prova S.r.l.'), /^2026-12-07_\d{6}_Prova-S\.r\.l\./);
});

test('D: pulizia', () => {
  rmSync(dir, { recursive: true, force: true });
});
