import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configSchema } from '../src/config/schema.js';
import { consolidateByVendor } from '../src/report/consolidate.js';
import { renderHtml } from '../src/report/html.js';
import { buildQuadro } from '../src/report/quadro.js';
import { renderQuadroHtml } from '../src/report/quadro-html.js';
import { reproduction, scenarioToReproduce, trunc } from '../src/report/schede.js';
import { companyKey, vendorKey } from '../src/report/summary.js';
import type { CookieRecord, Finding, RequestRecord, SessionResult } from '../src/types.js';

const SITE = 'https://www.x.test';
const interaction = { outcome: 'eseguito', detectedCmps: ['onetrust'], bannerVisibleBefore: true, clicked: [], detail: '' };
const session = (id: string, scenario: string, repeat: number, extra: Record<string, unknown> = {}): SessionResult =>
  ({ id, site: SITE, scenario, repeat, pages: [SITE + '/'], cookies: [], storage: [], requests: [], screenshots: [], har: null, interaction, errors: [], ...extra }) as unknown as SessionResult;
const cookie = (name: string, extra: Partial<CookieRecord> = {}): CookieRecord =>
  ({ name, domain: '.x.test', path: '/', expires: null, httpOnly: false, secure: true, sameSite: 'Lax', party: 'prima', phase: 'prima', stage: 'caricamento', firstSeenUrl: SITE, firstSeenAt: '', valuePreview: '', classification: { category: 'statistica', platform: 'Google Analytics', source: 'test' }, ...extra }) as CookieRecord;
const request = (host: string, company: string, extra: Partial<RequestRecord> = {}): RequestRecord =>
  ({ seq: 1, at: '', msFromChoice: null, url: `https://${host}/collect?v=2`, host, method: 'GET', resourceType: 'ping', party: 'terza', phase: 'prima', stage: 'caricamento', pageUrl: SITE + '/', tracker: { company, category: 'statistica' }, ...extra }) as unknown as RequestRecord;

test('C: lo stack Google è una sola azienda; Meta e Microsoft idem; i contenuti incorporati e gli altri restano separati', () => {
  for (const t of ['Google', 'Google Analytics', 'Google Ads', 'DoubleClick/Google Marketing', 'YouTube']) assert.equal(companyKey(t), 'Google', t);
  assert.equal(companyKey('Facebook'), 'Meta');
  assert.equal(companyKey('Bing / Microsoft'), 'Microsoft');
  assert.equal(companyKey('Google Calendar (contenuti incorporati)'), 'Google Calendar (contenuti incorporati)');
  assert.equal(companyKey('Hotjar'), 'Hotjar');
  // i titoli della sintesi continuano a distinguere gli strumenti
  assert.equal(vendorKey('Google Analytics'), 'Google Analytics');
});

const finding = (id: string, subject: string, ruleId: string, scenario: Finding['scenario'], extra: Partial<Finding> = {}): Finding =>
  ({
    id,
    ruleId,
    ruleTitle: 'Cookie o storage non tecnici prima della scelta',
    severity: 'alta',
    site: SITE,
    sites: [SITE],
    scenario,
    pageUrl: SITE + '/',
    description: `${subject} scrive identificativi. Seconda frase.`,
    headline: `${subject} scrive identificativi nel browser prima di qualsiasi scelta sul banner`,
    details: [],
    evidence: [],
    subjects: [subject],
    norms: [],
    ...extra,
  }) as Finding;

test('C: le schede degli strumenti Google diventano una scheda sola, con una sezione per strumento', () => {
  const fs = [finding('x1', 'Google Analytics', 'cookie-prima-del-consenso', 'nessuna-azione'), finding('x2', 'Google Ads', 'cookie-prima-del-consenso', 'nessuna-azione'), finding('x3', 'DoubleClick/Google Marketing', 'cookie-prima-del-consenso', 'nessuna-azione'), finding('x4', 'Hotjar', 'cookie-prima-del-consenso', 'nessuna-azione')];
  const out = consolidateByVendor(fs);
  const google = out.filter((f) => f.parts?.length && f.subjects?.[0] === 'Google');
  assert.equal(google.length, 1, out.map((f) => `${f.subjects}`).join('|'));
  assert.equal(google[0].parts!.length, 3);
  assert.match(google[0].headline ?? '', /Google \(.*Google Analytics.*\)/);
  assert.deepEqual(new Set(google[0].parts!.map((p) => p.subjects?.[0])), new Set(['Google Analytics', 'Google Ads', 'DoubleClick/Google Marketing']));
  // il resto resta com'è
  assert.ok(out.some((f) => f.subjects?.[0] === 'Hotjar'));
});

/** Tre ripetizioni di ogni scenario: Google scrive un cookie prima della scelta (3/3) e dopo il rifiuto (1/3), Hotjar solo dopo l'accettazione. */
function sessions(): SessionResult[] {
  const out: SessionResult[] = [];
  for (const r of [1, 2, 3]) {
    out.push(session(`S0${r}0`, 'nessuna-azione', r, { cookies: [cookie('_ga')] }));
    out.push(session(`S0${r}1`, 'rifiuta', r, { cookies: r === 1 ? [cookie('_ga', { phase: 'dopo', stage: 'scelta' })] : [] }));
    out.push(
      session(`S0${r}2`, 'accetta', r, {
        requests: [request('static.hotjar.com', 'Hotjar', { phase: 'dopo', stage: 'scelta', url: 'https://static.hotjar.com/c/hotjar.js', method: 'GET', resourceType: 'script' })],
        cookies: [cookie('_hjSessionUser', { phase: 'dopo', stage: 'scelta', classification: { category: 'statistica', platform: 'Hotjar', source: 'test' } })],
      }),
    );
  }
  return out;
}

test('C: matrice aziende × momenti con ripetibilità per cella e scenari non applicabili', () => {
  const q = buildQuadro({ sessions: sessions(), findings: [], comparison: [], repetitions: 3, scenarios: ['nessuna-azione', 'rifiuta', 'accetta', 'personalizza'] });
  const google = q.matrice.rows.find((r) => r.vendor === 'Google')!;
  assert.ok(google, q.matrice.rows.map((r) => r.vendor).join());
  assert.deepEqual({ state: google.cells.prima[0].state, seen: google.cells.prima[0].seen, of: google.cells.prima[0].of }, { state: 'attivo', seen: 3, of: 3 });
  assert.deepEqual({ state: google.cells.rifiuta[0].state, seen: google.cells.rifiuta[0].seen, of: google.cells.rifiuta[0].of }, { state: 'attivo', seen: 1, of: 3 });
  // dopo l'accettazione Google non c'è: non osservato (0/3); la revoca non è stata eseguita: non verificabile
  assert.equal(google.cells.accetta[0].state, 'non-osservato');
  assert.equal(google.cells.revoca[0].state, 'non-verificabile');
  const hotjar = q.matrice.rows.find((r) => r.vendor === 'Hotjar')!;
  assert.equal(hotjar.cells.accetta[0].state, 'attivo');
  assert.equal(hotjar.cells.prima[0].state, 'non-osservato');
  // le righe con attività dove non dovrebbe essercene vengono per prime
  assert.equal(q.matrice.rows[0].vendor, 'Google');
  // lo scenario non eseguito è dichiarato, con il motivo
  const pers = q.scenari.find((s) => s.scenario === 'personalizza')!;
  assert.notEqual(pers.sites[0].state, 'eseguito');
  assert.ok(q.limiti.some((l) => /Momenti non verificati/.test(l)), q.limiti.join('|'));
});

test('C: la sessione manuale non conta come ripetizione e si dice', () => {
  const ss = [...sessions().filter((s) => s.scenario !== 'accetta'), session('S900', 'accetta', 1, { manual: { pages: [], seconds: 90, endedBy: 'operatore', instructions: '' }, cookies: [cookie('_ga', { phase: 'dopo', stage: 'scelta' })] })];
  const q = buildQuadro({ sessions: ss, findings: [], comparison: [], repetitions: 3, scenarios: ['nessuna-azione', 'rifiuta', 'accetta'] });
  const g = q.matrice.rows.find((r) => r.vendor === 'Google')!;
  assert.equal(g.cells.accetta[0].manual, true);
  assert.equal(g.cells.accetta[0].state, 'attivo');
});

test('C: i fatti principali seguono lo schema fisso e citano solo schede esistenti', () => {
  const f = finding('R-001', 'Hotjar', 'attivazione-dopo-rifiuto', 'rifiuta', { norms: [{ key: 'a', title: 'Art. 122 Codice Privacy', reference: 'x' }] as Finding['norms'], repeats: { seen: 3, of: 3 }, evidenceLevel: 'identificativo' });
  const q = buildQuadro({ sessions: sessions(), findings: [f], comparison: [], repetitions: 3, scenarios: ['nessuna-azione', 'rifiuta', 'accetta'] });
  assert.equal(q.fatti.length, 1);
  const x = q.fatti[0];
  assert.deepEqual(x.findings, ['R-001']);
  assert.match(x.why, /Art\. 122 Codice Privacy/);
  assert.doesNotMatch(x.why, /conforme|illecit|viola|dovrebbe|deve /i, 'nessun giudizio nel perché è rilevante');
  assert.match(x.solidity, /tutte e 3 le ripetizioni/);
  assert.ok(x.audience.length > 0);
  // niente nomi di cookie nel testo del fatto
  assert.doesNotMatch(x.what, /_ga|_hj|FPID/);
});

test('C: la Parte A contiene tutte le sette parti, simboli oltre ai colori e link alle schede', () => {
  const f = finding('R-001', 'Hotjar', 'attivazione-dopo-rifiuto', 'rifiuta', { repeats: { seen: 3, of: 3 }, evidenceLevel: 'identificativo' });
  const q = buildQuadro({ sessions: sessions(), findings: [f], comparison: [], repetitions: 3, scenarios: ['nessuna-azione', 'rifiuta', 'accetta'] });
  const html = renderQuadroHtml(q, { sites: ['www.x.test'], repetitions: 3, validSessions: 9, banners: [], vendorCard: new Map([['Hotjar', 'R-001']]), roleLinks: { DPO: ['R-001'], Marketing: ['R-001'], Sviluppo: [] } });
  for (const n of ['1. Cosa abbiamo verificato', '2. Mappa', '3. Cosa dichiara il sito', '4. I fatti principali', '5. Percorsi di lettura', '6. Limiti in breve', '7. Glossario']) assert.ok(html.includes(n), n);
  for (const sym of ['●', '○', '–']) assert.ok(html.includes(sym), sym);
  assert.match(html, /href="#R-001"/);
  for (const term of ['Cookie di prima e di terza parte', 'Consent Mode', 'Registrazione delle sessioni', 'Tagging lato server', 'CMP']) assert.ok(html.includes(term), term);
});

test('C: "Come riprodurlo" segue il momento della scheda, non lo scenario della sessione in cui si è visto', () => {
  const ss = sessions();
  const config = configSchema.parse({ cliente: 'Prova', siti: [{ url: SITE }] });
  const ctx = { config, sessions: ss, hashes: new Map<string, string>(), browserVersion: 'x' };
  // un cookie "prima della scelta" visto nella sessione "chiudi" si riproduce senza toccare il banner
  const f = finding('x', 'Google', 'cookie-prima-del-consenso', 'chiudi');
  assert.equal(scenarioToReproduce(f), 'nessuna-azione');
  const r = reproduction(f, ctx);
  assert.ok(r.steps.some((s) => /Non toccare il banner/.test(s)), r.steps.join('|'));
  assert.ok(!r.steps.some((s) => /Chiudi il banner/.test(s)));
  const r2 = reproduction(finding('y', 'Hotjar', 'attivazione-dopo-rifiuto', 'rifiuta'), ctx);
  assert.ok(r2.steps.some((s) => /rifiuto di tutto/.test(s)));
});

test('C: i valori lunghi si abbreviano in modo leggibile e dichiarano dove sta il testo completo', () => {
  const long = `https://www.google-analytics.com/g/collect?${'a=1&'.repeat(80)}`;
  const t = trunc(long, 120);
  assert.ok(t.length < long.length);
  assert.match(t, /testo completo negli allegati/);
  assert.equal(trunc('breve', 120), 'breve');
});

test('C: il rapporto ha Parte A, Parte B con schede a sette parti e quattro appendici, in quest\'ordine', () => {
  const fs = consolidateByVendor([finding('R-001', 'Hotjar', 'cookie-prima-del-consenso', 'nessuna-azione', { repeats: { seen: 3, of: 3 }, evidenceLevel: 'identificativo' })]);
  fs.forEach((f, i) => {
    f.id = `R-00${i + 1}`;
    for (const p of f.parts ?? []) p.id = f.id;
  });
  const config = configSchema.parse({ cliente: 'Prova', siti: [{ url: SITE }] });
  const html = renderHtml({
    config,
    toolVersion: 'test',
    browserVersion: 'x',
    userAgent: 'x',
    startedAt: '2026-12-07T10:00:00Z',
    endedAt: '2026-12-07T10:10:00Z',
    discovery: [],
    sessions: sessions(),
    declared: [],
    comparison: [],
    findings: fs,
    files: [],
    normsPath: 'norme.yaml',
    exit: { verified: true, ip: null, country: 'IT', declared: 'IT', source: 'x', matches: true, inEu: true, note: '' },
  });
  const at = ['Parte A — Il quadro', 'Parte B — Schede tecniche', 'Appendice 1 —', 'Appendice 2 —', 'Appendice 3 —', 'Appendice 4 —'].map((h) => html.indexOf(`<h2>${h}`));
  assert.ok(at.every((i) => i > 0), at.join());
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'ordine delle parti');
  const card = html.slice(html.indexOf('id="R-001"'), html.indexOf('<h2>Appendice 1'));
  const heads = [...card.matchAll(/<h4>(\d)\. ([^<]+)<\/h4>/g)].map((m) => `${m[1]} ${m[2]}`);
  assert.deepEqual(heads, ['1 Fatto', '2 Come riprodurlo', '3 Da dove nasce', '4 Dove', '5 Forza della prova e ripetibilità', '6 Prove', '7 Riferimenti normativi']);
  // nessun riferimento a numeri di sezione che non esistono più
  assert.doesNotMatch(html, /sezione [1-6]\b/);
});

test('C: prove della scheda: hash anche per i HAR compressi, una sola immagine per sito e scenario, didascalie che dicono cosa mostra l\'immagine', () => {
  const f = finding('R-001', 'Hotjar', 'attivazione-dopo-rifiuto', 'rifiuta', {
    id: 'R-001',
    repeats: { seen: 3, of: 3 },
    evidenceLevel: 'identificativo',
    evidence: [
      { label: '2-dopo-scelta', file: 'evidenze/rilievi/R-001_S016_www.x.test_rifiuta-r1_2-dopo-scelta.png' },
      { label: '2-dopo-scelta', file: 'evidenze/rilievi/R-001_S036_www.x.test_rifiuta-r2_2-dopo-scelta.png' },
      { label: 'HAR sessione S016', file: 'evidenze/S016_www.x.test_rifiuta-r1.har' },
    ],
  });
  const sha = 'ab12cd34'.repeat(8);
  const config = configSchema.parse({ cliente: 'Prova', siti: [{ url: SITE }] });
  const html = renderHtml({
    config,
    toolVersion: 'test',
    browserVersion: 'Chromium 1',
    userAgent: 'x',
    startedAt: '2026-12-07T10:00:00Z',
    endedAt: '2026-12-07T10:10:00Z',
    discovery: [],
    sessions: sessions(),
    declared: [],
    comparison: [],
    findings: [f],
    files: [
      { path: 'evidenze/S016_www.x.test_rifiuta-r1.har.gz', sha256: sha, bytes: 10 },
      { path: 'evidenze/rilievi/R-001_S016_www.x.test_rifiuta-r1_2-dopo-scelta.png', sha256: 'ff'.repeat(32), bytes: 10 },
    ],
    normsPath: 'norme.yaml',
    exit: { verified: true, ip: null, country: 'IT', declared: 'IT', source: 'x', matches: true, inEu: true, note: '' },
  });
  const card = html.slice(html.indexOf('id="R-001"'), html.indexOf('<h2>Appendice 1'));
  assert.ok(card.includes(sha), 'impronta del file compresso');
  assert.ok(card.includes('S016_www.x.test_rifiuta-r1.har.gz'));
  assert.equal((card.match(/<img /g) ?? []).length, 1, 'una immagine per sito e scenario');
  assert.match(card, /la pagina subito dopo la scelta sul banner/);
  assert.match(card, /Il fatto non si vede nell(?:'|&#39;)immagine/);
  assert.match(card, /Altri screenshot equivalenti/);
  // il browser della rilevazione è nominato nei passi
  assert.match(card, /la rilevazione è stata fatta con Chromium 1/);
});

test('C: nei testi della Parte A i nomi tecnici di Consent Mode diventano parole semplici', async () => {
  const { plain } = await import('../src/report/quadro.js');
  assert.equal(plain('Google riceve il segnale analytics_storage concesso'), 'Google riceve il segnale consenso alla statistica concesso');
  assert.doesNotMatch(plain('ad_storage e ad_user_data e ad_personalization'), /_/);
});
