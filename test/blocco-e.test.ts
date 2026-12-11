import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { configSchema } from '../src/config/schema.js';
import { consolidateByVendor } from '../src/report/consolidate.js';
import { lintTone, runChecks, visibleText, type ControlliInput } from '../src/report/controlli.js';
import { emitReports, surveyId } from '../src/report/emit.js';
import { buildFilters } from '../src/report/filtri.js';
import { quadroOf, renderHtml, type ReportInput } from '../src/report/html.js';
import { momentsOf, summaryItems } from '../src/report/summary.js';
import type { CookieRecord, Finding, RequestRecord, SessionResult } from '../src/types.js';

const SITE = 'https://www.x.test';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const SHOT = 'evidenze/rilievi/R-001_S010_www.x.test_nessuna-azione-r1_1-banner.png';
const ok = { outcome: 'eseguito', detectedCmps: ['onetrust'], bannerVisibleBefore: true, clicked: [], detail: '' };
const session = (id: string, scenario: string, repeat: number, extra: Record<string, unknown> = {}): SessionResult =>
  ({ id, site: SITE, scenario, repeat, pages: [SITE + '/'], cookies: [], storage: [], requests: [], screenshots: [], har: null, interaction: ok, errors: [], ...extra }) as unknown as SessionResult;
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

const analysis = (accept: string[], reject: string[]) => ({ bannerVisible: true, cmp: ['onetrust'], firstLayer: { accept, reject, preferences: ['Personalizza'], close: [], all: [...accept, ...reject, 'Personalizza'] }, policyLink: null, revokeLink: null, preferences: null });

function sessions(): SessionResult[] {
  const ba = analysis(['Accetta tutti'], ['Rifiuta tutti']);
  return [1, 2, 3].flatMap((r) => [
    session(`S0${r}0`, 'nessuna-azione', r, { cookies: [cookie('_hjSessionUser', 'Hotjar')], requests: [request('static.hotjar.com', 'Hotjar')], bannerAnalysis: ba }),
    session(`S0${r}1`, 'rifiuta', r, { interaction: { ...ok, layer: 'primo-livello', clicked: ['"Rifiuta tutti"'] } }),
    session(`S0${r}2`, 'accetta', r, { interaction: { ...ok, layer: 'primo-livello', clicked: ['"Accetta tutti"'] } }),
  ]);
}

function findings(): Finding[] {
  const fs = consolidateByVendor([
    finding('x1', 'Hotjar', 'cookie-prima-del-consenso', { repeats: { seen: 3, of: 3 }, evidenceLevel: 'identificativo', evidence: [{ label: '1-banner', file: SHOT }] }),
    finding('x3', 'Hotjar', 'attivazione-dopo-rifiuto', { scenario: 'rifiuta', repeats: { seen: 1, of: 3 }, evidenceLevel: 'identificativo' }),
    finding('x2', null, 'struttura-banner', { severity: 'informativa', ruleTitle: 'Struttura del banner', description: `${SITE.slice(8)}: accettazione "Accetta tutti"; rifiuto "Rifiuta tutti"; chiusura (X) assente.` }),
    finding('x5', null, 'elementi-non-classificati', {
      severity: 'media',
      scenario: null,
      ruleTitle: 'Elementi non classificati, da valutare',
      description: '2 elementi osservati prima della scelta o dopo il rifiuto non sono riconosciuti dalle fonti di classificazione (1 cookie, 1 dominio di terze parti). Non sono stati valutati dalle altre regole.',
      details: ['cookie "_zz" — scenari: nessuna-azione', 'terza parte unknown.test — scenari: nessuna-azione'],
    }),
  ]).sort((a, b) => ['alta', 'media', 'bassa', 'informativa'].indexOf(a.severity) - ['alta', 'media', 'bassa', 'informativa'].indexOf(b.severity));
  fs.forEach((f, i) => {
    f.id = `R-00${i + 1}`;
    for (const p of f.parts ?? []) p.id = f.id;
  });
  return fs;
}

function input(over: Partial<ReportInput> = {}): ReportInput {
  const fs = findings();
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
    improntaProve: { sha256: 'cd'.repeat(32), files: 1 },
    idRilevazione: surveyId('2026-12-07T10:00:00Z', 'Prova "S.r.l."'),
    ...over,
  };
}

/** I dati e l'HTML del rapporto, come li riceve il controllo alla generazione. */
function checkInput(r: ReportInput, html = renderHtml(r)): ControlliInput {
  return { findings: r.findings, quadro: quadroOf(r, r.findings), sessions: r.sessions, files: r.files, html };
}
const ids = (r: ReturnType<typeof runChecks>) => r.errori.map((e) => e.id);

test('E: un rapporto coerente non produce errori e conta le verifiche eseguite', () => {
  const res = runChecks(checkInput(input()));
  assert.deepEqual(res.errori, [], res.errori.map((e) => e.messaggio).join('\n'));
  assert.ok(res.eseguiti > 20, `verifiche eseguite: ${res.eseguiti}`);
});

test('E: i numeri nel testo devono coincidere con gli elenchi (totale, ripartizione, elementi elencati)', () => {
  const base = input();
  const withDesc = (description: string, details?: string[]) => {
    const r = input();
    const f = r.findings.find((x) => x.ruleId === 'elementi-non-classificati')!;
    f.description = description;
    if (details) f.details = details;
    return runChecks(checkInput(r));
  };
  // il testo dice 5, l'elenco ne riporta 2
  const a = withDesc('5 elementi osservati prima della scelta non sono riconosciuti dalle fonti di classificazione (1 cookie, 4 domini di terze parti).');
  assert.ok(ids(a).includes('conteggi'), 'totale diverso dall\'elenco');
  // il totale è giusto ma la ripartizione non lo somma
  const b = withDesc('2 elementi osservati prima della scelta non sono riconosciuti dalle fonti di classificazione (1 cookie, 3 domini di terze parti).');
  assert.ok(ids(b).includes('conteggi'), 'ripartizione che non somma');
  // il testo dice una cosa diversa dalle sessioni valide e dalle schede
  const html = renderHtml(base).replace(/Sessioni valide: \d+/, 'Sessioni valide: 99');
  assert.ok(ids(runChecks(checkInput(base, html))).includes('conteggi'), 'sessioni valide');
  const kpi = renderHtml(base).replace(/(<div class="kpi"><b>)\d+(<\/b><span>rilievi<\/span>)/, '$17$2');
  assert.ok(ids(runChecks(checkInput(base, kpi))).includes('conteggi'), 'rilievi in breve');
  // controprova: le stesse regole, con i numeri giusti, non scattano
  assert.deepEqual(withDesc('2 elementi osservati prima della scelta non sono riconosciuti dalle fonti di classificazione (1 cookie, 1 dominio di terze parti).').errori, []);
});

test('E: la struttura del banner non contraddice gli scenari eseguiti', () => {
  const r = input();
  // la scheda dice "rifiuto nessuno" ma lo scenario "rifiuta" è stato eseguito con un comando di rifiuto
  const ba = analysis(['Accetta tutti'], []);
  for (const s of r.sessions) if (s.scenario === 'nessuna-azione') (s as { bannerAnalysis?: unknown }).bannerAnalysis = ba;
  const structure = r.findings.find((f) => f.ruleId === 'struttura-banner')!;
  structure.description = 'www.x.test: accettazione "Accetta tutti"; rifiuto nessuno; chiusura (X) assente.';
  // rifiuto eseguito solo nelle preferenze: "rifiuto nessuno" al primo livello è esatto, nessun errore
  for (const s of r.sessions) if (s.scenario === 'rifiuta') s.interaction = { ...s.interaction, layer: 'secondo-livello', clicked: [] } as SessionResult['interaction'];
  assert.deepEqual(runChecks(checkInput(r)).errori.filter((e) => e.id === 'banner'), []);
  // rifiuto eseguito con un comando del primo livello: la scheda non può dire "rifiuto nessuno"
  for (const s of r.sessions) if (s.scenario === 'rifiuta') s.interaction = { ...s.interaction, layer: 'primo-livello', clicked: ['"Rifiuta tutti"'] } as SessionResult['interaction'];
  const res = runChecks(checkInput(r));
  assert.ok(res.errori.some((e) => e.id === 'banner' && /rifiuto/.test(e.messaggio)), res.errori.map((e) => e.messaggio).join('\n'));
  // la tabella degli scenari non può dire "eseguito" per ciò che non è stato eseguito
  const r2 = input();
  for (const s of r2.sessions) if (s.scenario === 'accetta') s.interaction = { ...s.interaction, outcome: 'non-applicabile' } as SessionResult['interaction'];
  const q = quadroOf(r2, r2.findings);
  const row = q.scenari.find((x) => x.scenario === 'accetta')!;
  row.sites[0].state = 'eseguito';
  row.sites[0].sessions = 3;
  const res2 = runChecks({ ...checkInput(r2), quadro: q });
  assert.ok(ids(res2).includes('scenari'));
});

test('E: ogni riga della sintesi ha scenario e ripetibilità, e rimanda a una scheda', () => {
  const r = input();
  const clean = runChecks(checkInput(r));
  assert.deepEqual(clean.errori, []);
  const q = quadroOf(r, r.findings);
  assert.ok(q.fatti.length > 0);
  for (const f of q.fatti) {
    assert.match(f.what, /(prima|dopo|all'arrivo|assenza di banner|con il consenso)/i, `Fatto ${f.n}: momento`);
    assert.ok(f.solidity.length > 0 && f.findings.length > 0);
  }
  // un fatto senza momento, senza ripetibilità e senza scheda viene segnalato tre volte
  q.fatti[0] = { ...q.fatti[0], what: 'Si osserva su www.x.test.', solidity: 'ritenuto probabile', findings: [] };
  const res = runChecks({ ...checkInput(r), quadro: q });
  assert.equal(res.errori.filter((e) => e.id === 'sintesi').length, 3, res.errori.map((e) => e.messaggio).join('\n'));
});

test('E: gli elementi non classificati dicono in quale momento vengono osservati', () => {
  const unk = (extra: Partial<Finding> = {}) => finding('R-1', null, 'elementi-non-classificati', { scenario: null, ...extra });
  assert.deepEqual(momentsOf([unk()]), ['prima della scelta', 'dopo il rifiuto']);
  assert.deepEqual(momentsOf([unk({ noBanner: true })]), ['in assenza di banner']);
});

test('E: il momento nel titolo di un fatto è lo stesso del testo "Cosa succede"', () => {
  // Consent Mode negato: lo stesso rilievo si legge prima della scelta o dopo il rifiuto, e lo dice il titolo della scheda
  const cm = (headline: string) => finding('R-1', 'Google', 'consent-mode-senza-consenso', { scenario: 'rifiuta', headline });
  assert.deepEqual(momentsOf([cm('Google riceve segnali di Consent Mode con consenso negato o non impostato dopo il rifiuto')]), ['dopo il rifiuto']);
  assert.deepEqual(momentsOf([cm('Google riceve segnali di Consent Mode con consenso negato o non impostato prima della scelta')]), ['prima della scelta']);
  // il punto sulle prove deboli nomina i momenti delle schede, non un elenco fisso
  const weak = finding('R-2', 'Hotjar', 'personalizzazione-non-rispettata', { scenario: 'personalizza', evidenceLevel: 'risorsa' });
  const [it] = summaryItems([weak]);
  assert.match(it.title, /con il consenso solo alle statistiche/);
  assert.doesNotMatch(it.title, /prima della scelta/);
  // il controllo segnala titolo e testo che dicono momenti diversi
  const r = input();
  const q = quadroOf(r, r.findings);
  q.fatti[0] = { ...q.fatti[0], title: 'Google riceve segnali dopo il rifiuto', what: 'Si osserva prima della scelta, su www.x.test.' };
  const res = runChecks({ ...checkInput(r), quadro: q });
  assert.ok(res.errori.some((e) => e.id === 'sintesi' && /dopo il rifiuto/.test(e.messaggio)), res.errori.map((e) => e.messaggio).join('\n'));
});

test('E: ogni rilievo e ogni prova citati esistono; la prova deve stare tra i file con impronta', () => {
  const r = input();
  const html = renderHtml(r);
  // rilievo inesistente, nel testo e in un collegamento
  const bad = html.replace('</body>', '<p>Vedi R-077 e <a href="#R-088">la scheda</a>.</p></body>');
  const res = runChecks(checkInput(r, bad));
  assert.ok(res.errori.some((e) => e.id === 'rimandi' && /R-077/.test(e.messaggio)));
  assert.ok(res.errori.some((e) => e.id === 'rimandi' && /R-088/.test(e.messaggio)));
  // rilievo escluso dalla revisione: il rimando non porta a una scheda
  const ex = finding('R-050', 'Altro', 'cookie-prima-del-consenso');
  const res2 = runChecks({ ...checkInput(r, html.replace('</body>', '<p>Vedi R-050.</p></body>')), excluded: [ex] });
  assert.ok(res2.errori.some((e) => e.id === 'rimandi' && /escluso/.test(e.messaggio)));
  // prova citata ma non tra i file con impronta (nel testo, anche in un attributo con virgolette)
  const orphan = 'evidenze/rilievi/R-001_S999_www.x.test_prova-orfana.png';
  const res3 = runChecks(checkInput(r, html.replace('</body>', `<p><a href="${orphan}">prova</a> e (${orphan}.)</p></body>`)));
  const proofs = res3.errori.filter((e) => e.id === 'prove');
  assert.equal(proofs.length, 1, proofs.map((e) => e.messaggio).join('\n'));
  assert.ok(proofs[0].messaggio.endsWith('prova-orfana.png'), 'il nome del file non include residui dell\'HTML');
  // una prova citata dal rilievo stesso e non in elenco
  const r4 = input();
  r4.findings[0].evidence = [{ label: 'x', file: 'evidenze/rilievi/non-in-manifest.png' }];
  assert.ok(runChecks(checkInput(r4)).errori.some((e) => e.id === 'prove' && /non-in-manifest/.test(e.messaggio)));
  // una prova con "&" nel nome (HAR di un host con parametri) è riconosciuta se è in elenco
  const r5 = input();
  r5.files.push({ path: 'evidenze/a&b.har', sha256: 'ef'.repeat(32), bytes: 1 });
  assert.deepEqual(runChecks(checkInput(r5, renderHtml(r5).replace('</body>', '<p>evidenze/a&amp;b.har</p></body>'))).errori, []);
});

test('E: tono — nessun giudizio e nessun consiglio nei testi generati; le frasi che negano il giudizio sono ammesse', () => {
  for (const frase of ['Il sito non è conforme alla norma.', 'È una violazione.', 'La situazione è grave.', 'Si raccomanda di rimuovere il cookie.', 'Il banner dovrebbe offrire il rifiuto.']) {
    assert.ok(lintTone(frase).length >= 1, frase);
  }
  for (const frase of ['Il rapporto non contiene valutazioni di conformità né indicazioni correttive.', 'Non è una valutazione di conformità.', 'Si osserva un cookie impostato prima della scelta.', 'Il sito descrive così la categoria: «garantiscono la sicurezza contro condotte illecite».']) {
    assert.deepEqual(lintTone(frase), [], frase);
  }
  // avviso nel testo di una scheda: compare tra gli avvisi, non tra gli errori
  const r = input();
  r.findings[0].description = 'Il sito è in violazione e si raccomanda di intervenire.';
  const res = runChecks(checkInput(r));
  assert.deepEqual(res.errori, []);
  assert.ok(res.avvisi.length >= 1 && res.avvisi.every((a) => a.id === 'tono'));
});

test('E: i controlli girano alla generazione: avviso in cima al rapporto, log e valore di ritorno', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scookie-e-'));
  mkdirSync(join(dir, 'evidenze', 'rilievi'), { recursive: true });
  writeFileSync(join(dir, SHOT), PNG);
  const lines: string[] = [];
  const good = await emitReports({ runDir: dir, input: input(), prefix: 'report', pdf: false, log: (l) => lines.push(l) });
  assert.deepEqual(good.controlli.errori, []);
  assert.ok(!/Controlli di coerenza non superati/i.test(readFileSync(good.html, 'utf8')), 'nessun avviso quando è tutto coerente');
  // un rilievo con una prova che non è tra i file: errore in cima, nel log e nel risultato; il rapporto viene comunque scritto
  const r = input();
  r.findings[0].evidence = [{ label: 'x', file: 'evidenze/rilievi/mancante.png' }];
  const bad = await emitReports({ runDir: dir, input: r, prefix: 'report-rivisto', pdf: false, log: (l) => lines.push(l) });
  assert.ok(bad.controlli.errori.some((e) => e.id === 'prove'));
  assert.ok(existsSync(join(dir, 'report-rivisto.html')) && existsSync(join(dir, 'report-rivisto-interattivo.html')));
  const text = visibleText(readFileSync(bad.html, 'utf8'));
  assert.match(text.slice(0, text.indexOf('Parte A')), /Controlli di coerenza/);
  assert.ok(lines.some((l) => /CONTROLLO DI COERENZA NON RIUSCITO \[prove\]/.test(l)));
  // anche l'appendice 3 riporta l'esito dei controlli
  assert.match(text, /Controlli di coerenza alla generazione/);
});

// --- istantanea del rapporto di riferimento ------------------------------------------------------------------------

const SNAP = join(process.cwd(), 'test', 'snapshots', 'report-sintetico.txt');

/** Il testo visibile del rapporto sintetico: stabile tra una generazione e l'altra, quindi confrontabile riga per riga. */
function snapshotText(): string {
  return visibleText(renderHtml(input()))
    // l'ID della rilevazione porta l'ora locale del computer (UTC sul runner di CI): qui conta che ci sia, non l'ora
    .replace(/\d{4}-\d{2}-\d{2}_\d{6}_/g, 'AAAA-MM-GG_HHMMSS_')
    .replace(/\s+(?=(?:Parte [AB] —|Appendice \d))/g, '\n\n')
    .replace(/(?<=[.:;)])\s+(?=[A-ZÈ«"])/g, '\n')
    .trim()
    .concat('\n');
}

test('E: istantanea — il testo del rapporto sintetico non cambia senza che qualcuno lo veda', () => {
  const now = snapshotText();
  if (process.env.SCOOKIE_UPDATE_SNAPSHOT === '1' || !existsSync(SNAP)) {
    mkdirSync(dirname(SNAP), { recursive: true });
    writeFileSync(SNAP, now);
    if (process.env.SCOOKIE_UPDATE_SNAPSHOT !== '1') return;
  }
  const before = readFileSync(SNAP, 'utf8');
  if (before !== now) {
    const a = before.split('\n');
    const b = now.split('\n');
    const i = a.findIndex((l, k) => l !== b[k]);
    assert.fail(`Il testo del rapporto è cambiato alla riga ${i + 1}.\n  prima:  ${a[i] ?? '(fine)'}\n  adesso: ${b[i] ?? '(fine)'}\nSe la modifica è voluta: SCOOKIE_UPDATE_SNAPSHOT=1 npm test e rileggi la differenza di test/snapshots/report-sintetico.txt.`);
  }
});
