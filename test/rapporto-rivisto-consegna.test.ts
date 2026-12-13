import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configSchema } from '../src/config/schema.js';
import { clientText, INTERNAL_TERMS } from '../src/report/client-text.js';
import { lintTone, runChecks } from '../src/report/controlli.js';
import { evidenceFingerprint, NOT_IN_FINGERPRINT } from '../src/report/impronta.js';
import { quadroOf, renderHtml, type ReportInput, type ReviewEntry } from '../src/report/html.js';
import { buildQuadro } from '../src/report/quadro.js';
import { placeOf, reproduction } from '../src/report/schede.js';
import { alignCauseSeverity, summaryItems } from '../src/report/summary.js';
import { evaluateRules, loadNorms } from '../src/rules/engine.js';
import { dichiaratiNonOsservati } from '../src/rules/regole/confronto-dichiarati.js';
import type { ComparisonRow, DeclaredSet, Finding, SessionResult } from '../src/types.js';

/**
 * Rapporto rivisto pronto per il cliente: le correzioni che prima si facevano a mano (riquadri di revisione, fatti con
 * la stessa causa, priorità, conteggio delle sessioni, termini interni, schede vuote, impronta, tono).
 */
const WWW = 'https://www.x.test';
const APP = 'https://app.x.test';
const ok = { outcome: 'eseguito', detectedCmps: ['OneTrust'], bannerVisibleBefore: true, clicked: [], detail: 'click', method: 'selettore', verification: 'verificato', verificationDetail: '' };
const session = (id: string, site: string, scenario: string, repeat: number, extra: Record<string, unknown> = {}): SessionResult =>
  ({ id, site, scenario, repeat, registrableDomain: 'x.test', pages: [site + '/'], cookies: [], storage: [], requests: [], screenshots: [], har: null, interaction: ok, errors: [], ...extra }) as unknown as SessionResult;
const finding = (id: string, ruleId: string, extra: Partial<Finding> = {}): Finding =>
  ({ id, key: `${ruleId}|${id}`, ruleId, ruleTitle: 'Regola ' + id, severity: 'alta', site: WWW, sites: [WWW], scenario: null, pageUrl: null, description: `descrizione ${id}. Seconda frase.`, headline: `titolo ${id}`, details: [], evidence: [], norms: [], ...extra }) as Finding;

function input(over: Partial<ReportInput> = {}): ReportInput {
  const sessions = over.sessions ?? [1, 2, 3].flatMap((r) => [session(`S0${r}0_www.x.test_nessuna-azione-r${r}`, WWW, 'nessuna-azione', r), session(`S0${r}1_www.x.test_rifiuta-r${r}`, WWW, 'rifiuta', r)]);
  return {
    config: configSchema.parse({ cliente: 'Cliente', siti: [{ url: WWW + '/' }], scenari: { attivi: ['nessuna-azione', 'rifiuta'] } }),
    toolVersion: 'test',
    browserVersion: 'Chromium 1',
    userAgent: 'x',
    startedAt: '2026-12-10T10:00:00Z',
    endedAt: '2026-12-10T10:10:00Z',
    discovery: [],
    sessions,
    declared: [],
    comparison: [],
    findings: [],
    files: [],
    normsPath: 'norme.yaml',
    exit: { verified: true, ip: null, country: 'IT', declared: 'IT', source: 'x', matches: true, inEu: true, note: '' },
    ...over,
  };
}

// --- 1. Riquadri di revisione --------------------------------------------------------------------------------------

test('1: rapporto rivisto senza riquadri; conferme automatiche senza testo; «da verificare» = etichetta «da confermare»', () => {
  const fs = [finding('R-001', 'consent-mode-predefinito-concesso'), finding('R-002', 'consent-mode-predefinito-concesso', { severity: 'media' }), finding('R-003', 'consent-mode-predefinito-concesso', { severity: 'media' }), finding('R-004', 'consent-mode-predefinito-concesso', { severity: 'bassa' })];
  const review = new Map<string, ReviewEntry>([
    ['consent-mode-predefinito-concesso|R-001', { esito: 'confermato', nota: 'Ripetuto in 3 ripetizioni su 3, senza cautele sulla prova.' }],
    ['consent-mode-predefinito-concesso|R-002', { esito: 'confermato', nota: 'visto nel HAR (da revisione 2026-12-01_0900_cliente)' }],
    ['consent-mode-predefinito-concesso|R-003', { esito: 'da verificare', nota: '' }],
    ['consent-mode-predefinito-concesso|R-004', { esito: 'falso positivo', nota: 'identificativo tecnico' }],
  ]);
  const html = renderHtml(input({ findings: fs, review }));
  assert.doesNotMatch(html, /Rapporto rivisto\.|Rapporto non rivisto|non guardat|Non verificato|Revisione\.<\/strong>|Ripetuto in 3 ripetizioni/);
  assert.match(html, /<h2>Natura del documento<\/h2>[\s\S]*Prima della consegna i rilievi sono stati esaminati sulle prove raccolte[^<]*1 rilievo è segnato «da confermare»\. 1 segnalazione giudicata non fondata è elencata in fondo alla Parte B/);
  // nota di una persona senza il rimando interno alla cartella; etichetta discreta solo sulla scheda da confermare
  assert.match(html, /Nota di revisione\.<\/strong> visto nel HAR<\/p>/);
  assert.doesNotMatch(html, /da revisione 2026/);
  const card = (id: string) => html.slice(html.indexOf(`id="${id}"`), html.indexOf('</h3>', html.indexOf(`id="${id}"`)));
  assert.match(card('R-003'), /<span class="unverified">da confermare<\/span>/);
  assert.doesNotMatch(card('R-001'), /da confermare/);
  assert.doesNotMatch(html, /<p class="warn"><strong>(Non verificato|Rapporto rivisto)/);
  // senza revisione il riquadro «Rapporto non rivisto» resta
  assert.match(renderHtml(input({ findings: fs })), /<p class="warn"><strong>Rapporto non rivisto\.<\/strong>/);
  // tutto esaminato: la frase lo dice senza «da confermare»
  const all = new Map([...review].map(([k, v]) => [k, v.esito === 'da verificare' ? { ...v, esito: 'confermato' as const } : v]));
  assert.match(renderHtml(input({ findings: fs, review: all })), /Prima della consegna ogni rilievo è stato esaminato sulle prove raccolte/);
});

// --- 2. Fatti con la stessa causa ----------------------------------------------------------------------------------

const pii = (id: string, vendor: string, moment: 'rifiuto' | 'accettazione', repeats: Finding['repeats']) =>
  finding(id, 'dati-personali-a-terzi', {
    subjects: [vendor],
    scenario: moment === 'rifiuto' ? 'rifiuta' : 'accetta',
    key: `dati-personali-a-terzi|${vendor}|prova|email${moment === 'accettazione' ? '|dopo-accettazione' : ''}|x.test`,
    headline: `I dati inseriti nel modulo (email) arrivano a ${vendor}${moment === 'rifiuto' ? ', anche dopo il rifiuto' : " (osservato dopo l'accettazione)"}`,
    evidenceLevel: 'raccolta',
    repeats,
  });

test('2: dati dei moduli a terzi in un fatto solo; il titolo distingue i momenti; la solidità dice per chi', () => {
  const fs = [
    pii('R-001', 'Meta', 'rifiuto', { seen: 3, of: 3 }),
    pii('R-002', 'Google', 'rifiuto', { seen: 3, of: 3 }),
    pii('R-003', 'TikTok', 'accettazione', { seen: 2, of: 3 }),
    pii('R-004', 'LinkedIn', 'accettazione', { seen: 2, of: 3 }),
    pii('R-005', 'Meta', 'accettazione', { seen: 3, of: 3 }),
  ];
  const items = summaryItems(fs).filter((i) => i.findings.some((f) => f.ruleId === 'dati-personali-a-terzi'));
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "Dati inseriti nei moduli arrivano a Meta e Google dopo il rifiuto; TikTok e LinkedIn solo dopo l'accettazione");
  assert.doesNotMatch(items[0].title, /TikTok[^;]*anche dopo il rifiuto/);
  const q = buildQuadro({ sessions: [], findings: fs, comparison: [], repetitions: 3, scenarios: ['rifiuta', 'accetta'] });
  const fact = q.fatti.find((f) => f.findings.includes('R-001'))!;
  assert.deepEqual(fact.findings, ['R-001', 'R-002', 'R-003', 'R-004', 'R-005']);
  assert.doesNotMatch(fact.solidity, /tutte e 3 le ripetizioni · 2 delle 3/);
  assert.match(fact.solidity, /Meta in tutte e 3 le ripetizioni; Google in tutte e 3 le ripetizioni; TikTok in 2 delle 3 ripetizioni; LinkedIn in 2 delle 3 ripetizioni/);
  // un solo momento per tutti: la frase di sempre
  assert.equal(summaryItems([pii('R-001', 'Meta', 'rifiuto', { seen: 3, of: 3 })])[0].title, 'Dati inseriti nei moduli arrivano a Meta, anche dopo il rifiuto');
});

test('2: fatti visti in una sola ripetizione, la stessa, uniti in un fatto con priorità al massimo media', () => {
  const consent = finding('R-001', 'consent-mode-predefinito-concesso', { headline: 'Google riceve un aggiornamento del consenso a "concesso" prima di qualsiasi scelta', repeats: { seen: 1, of: 3, in: [2] } });
  const ids = finding('R-002', 'cookie-prima-del-consenso', { subjects: ['Google Analytics'], scenario: 'nessuna-azione', headline: 'Identificativi di Google Analytics prima della scelta', evidenceLevel: 'identificativo', description: 'Google Analytics (statistica) scrive identificativi.', repeats: { seen: 1, of: 3, in: [2] } });
  const other = finding('R-003', 'consent-mode-predefinito-concesso', { headline: 'Altro fatto raro', repeats: { seen: 1, of: 3, in: [3] } });
  const items = summaryItems([consent, ids, other]);
  const merged = items.filter((i) => i.findings.some((f) => f.id === 'R-001'));
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].findings.map((f) => f.id), ['R-001', 'R-002']);
  assert.equal(merged[0].severity, 'media');
  assert.match(merged[0].title, /^Osservati insieme in una sola ripetizione su 3 \(www\.x\.test\): Google riceve un aggiornamento/);
  // una ripetizione diversa resta un fatto a sé
  assert.ok(items.some((i) => i.findings.length === 1 && i.findings[0].id === 'R-003'));
  // rilevazioni senza l'indice della ripetizione: si ricava dalla sessione della prova
  const ss = [session('S020_www.x.test_nessuna-azione-r2', WWW, 'nessuna-azione', 2)];
  const strip = (f: Finding) => ({ ...f, repeats: { seen: 1, of: 3 }, requestExcerpt: { sessione: 'S020_www.x.test_nessuna-azione-r2' } });
  const q = buildQuadro({ sessions: ss, findings: [strip(consent), strip(ids)], comparison: [], repetitions: 3, scenarios: ['nessuna-azione'] });
  assert.equal(q.fatti.length, 1);
  assert.equal(q.fatti[0].severity, 'media');
});

// --- 3. Priorità coerenti -------------------------------------------------------------------------------------------

test('3: la scheda-causa («sempre attiva») non ha priorità più bassa delle schede che ne derivano', () => {
  const cause = finding('C', 'categoria-incoerente', { severity: 'media', ruleTitle: 'Strumenti di statistica in una categoria dichiarata sempre attiva', headline: 'Strumenti di statistica nella categoria "Necessari", sempre attiva', subjects: ['Google Analytics'] });
  const card = finding('V', 'tracciamenti-fornitore', {
    severity: 'alta',
    subjects: ['Google'],
    parts: [finding('V', 'cookie-prima-del-consenso', { severity: 'alta', subjects: ['Google Analytics'] }), finding('V', 'attivazione-dopo-rifiuto', { severity: 'alta', subjects: ['Google Ads'] })],
  });
  const unrelated = finding('U', 'categoria-incoerente', { severity: 'media', ruleTitle: 'Strumenti di statistica in una categoria dichiarata sempre attiva', headline: 'x, sempre attiva', subjects: ['Matomo'] });
  alignCauseSeverity([cause, card, unrelated]);
  assert.equal(cause.severity, 'alta');
  assert.ok(cause.details.some((d) => /Priorità allineata a quella dei rilievi sugli stessi strumenti \(Google Analytics\)/.test(d)));
  assert.equal(unrelated.severity, 'media');
  // idempotente
  alignCauseSeverity([cause, card]);
  assert.equal(cause.details.filter((d) => /Priorità allineata/.test(d)).length, 1);
});

// --- 4. Conteggio delle sessioni -------------------------------------------------------------------------------------

test('4: navigazione divisa tra due siti contata una volta; scenari non applicabili dichiarati; manuali come ripetizioni', () => {
  const manual = { instructions: 'compila il modulo', pages: [WWW + '/'], endedBy: 'operatore', seconds: 120, repeated: true };
  const sessions = [
    ...[1, 2, 3].map((r) => session(`S0${r}0_www.x.test_nessuna-azione-r${r}`, WWW, 'nessuna-azione', r)),
    ...[1, 2, 3].flatMap((r) => [
      session(`S1${r}0_www.x.test_rifiuta-r${r}`, WWW, 'rifiuta', r, { manual }),
      session(`S1${r}0_app.x.test_rifiuta-r${r}`, APP, 'rifiuta', r, { manual: { ...manual, pages: [APP + '/modulo'] }, attributedFrom: { session: `S1${r}0_www.x.test_rifiuta-r${r}`, site: WWW } }),
    ]),
    ...[1, 2, 3].map((r) => session(`S2${r}0_www.x.test_chiudi-r${r}`, WWW, 'chiudi', r, { interaction: { ...ok, outcome: 'non-trovato' } })),
  ];
  const r = input({ sessions, config: configSchema.parse({ cliente: 'Cliente', siti: [{ url: WWW + '/' }], scenari: { attivi: ['nessuna-azione', 'rifiuta', 'chiudi'] } }) });
  const html = renderHtml(r);
  const how = html.slice(html.indexOf('<h3>Come si contano le sessioni</h3>'), html.indexOf('<h3>Interazione con il banner</h3>'));
  // 3 senza azione + 3 manuali (divise tra www e app) + 3 chiudi = 9, non 12
  assert.match(how, /Le sessioni sono 9 valide/);
  assert.match(how, /3 navigazioni manuali attraversano due siti \(www\.x\.test e app\.x\.test[^)]*\): compaiono su entrambi i siti[^.]*, ma sono contate una volta/);
  assert.match(html, /<b>9<\/b><span>sessioni valide<\/span>/);
  assert.match(html, /Sessioni valide: 9\./);
  assert.match(how, /chiudi: non applicabile su www\.x\.test \(il primo livello del banner non ha una X di chiusura\)/);
  assert.doesNotMatch(how, /Le sessioni manuali non si ripetono/);
  assert.match(how, /le ripetizioni sono navigazioni manuali \(3\)/);
  const res = runChecks({ findings: [], quadro: quadroOf(r, []), sessions, files: [], html });
  assert.ok(!res.errori.some((e) => e.id === 'conteggi'), res.errori.map((e) => e.messaggio).join('\n'));
});

// --- 5. Termini interni ---------------------------------------------------------------------------------------------

test('5: nessun termine interno dello strumento nel testo per il cliente', () => {
  const sessions = [
    session('S010_www.x.test_nessuna-azione-r1', WWW, 'nessuna-azione', 1, {
      cookies: [{ name: '_ga', domain: '.x.test', party: 'prima', phase: 'prima', stage: 'caricamento', expires: null, firstSeenUrl: WWW, classification: { category: 'statistica', platform: 'Google Analytics', source: 'elenco curato Scookie' } }],
    }),
    session('S011_www.x.test_rifiuta-r1', WWW, 'rifiuta', 1, { interaction: { ...ok, method: 'adattatore:onetrust (API)', detail: 'scelta non eseguita. Tentativi: adattatore:onetrust: nessun pulsante | euristica: nessun testo' } }),
  ];
  const discovery = [{ site: WWW, sitemapUrls: [], found: 1, byType: {}, sample: [{ url: WWW + '/', type: 'home', source: 'x' }], notes: ['Nessuna pagina scoperta automaticamente (es. applicazione web o pagina di accesso): indicare le pagine chiave in "Pagine da includere sempre" (pagineExtra).'], skippedChoice: { sessions: 3, ids: ['S012'] } }];
  const html = renderHtml(input({ sessions, discovery: discovery as never }));
  assert.doesNotMatch(html.replace(/<script>[\s\S]*<\/script>/, ''), INTERNAL_TERMS);
  assert.match(html, /comandi del gestore OneTrust/);
  assert.match(html, /elenco di classificazione dello strumento/);
  assert.equal(clientText('Metodo: adattatore:didomi; percorso della revoca: adattatore:onetrust (API)'), 'Metodo: comandi del gestore Didomi; percorso della revoca: comandi del gestore OneTrust (interfaccia di programmazione del gestore)');
  const res = runChecks({ findings: [], quadro: quadroOf(input({ sessions }), []), sessions, files: [], html: '<p>Tentativi: adattatore:onetrust</p>' });
  assert.ok(res.avvisi.some((a) => a.id === 'termini-interni'));
});

// --- 6. Schede vuote o generiche ------------------------------------------------------------------------------------

test('6: «Gestione del consenso diversa tra sottodomini» indica i siti veri, con passi e «Dove» non vuoti', () => {
  const sessions = [
    session('S010_www.x.test_nessuna-azione-r1', WWW, 'nessuna-azione', 1, { pages: [WWW + '/home'] }),
    session('S020_app.x.test_nessuna-azione-r1', APP, 'nessuna-azione', 1, { pages: [APP + '/login'], interaction: { ...ok, detectedCmps: [], bannerVisibleBefore: false, outcome: 'non-gestito' } }),
  ];
  const config = configSchema.parse({ cliente: 'Cliente', siti: [{ url: WWW + '/' }, { url: APP + '/' }] });
  const f = evaluateRules({ config, sessions, blocked: [], declared: [], comparison: [], exit: {} as never }, loadNorms()).find((x) => x.ruleId === 'sottodomini-disomogenei')!;
  assert.ok(f, 'scheda prodotta');
  assert.deepEqual([...f.sites].sort(), [APP, WWW]);
  assert.match(f.description, /www\.x\.test mostra il banner \(gestore OneTrust\); app\.x\.test non mostra alcun banner/);
  assert.doesNotMatch(f.description, /Lo stesso si osserva anche su/);
  const ctx = { config, sessions, hashes: new Map(), browserVersion: 'Chromium 1' };
  const steps = reproduction({ ...f, id: 'R-001' }, ctx).steps;
  assert.ok(!steps.some((s) => s === 'Vai a x.test.'), steps.join('\n'));
  assert.ok(steps.some((s) => s.includes(WWW + '/home') && s.includes(APP + '/login')), steps.join('\n'));
  const where = placeOf({ ...f, id: 'R-001' }, ctx);
  assert.deepEqual(where.sites.sort(), ['app.x.test', 'www.x.test']);
  assert.ok(where.sessions.length === 2 && where.pages.length > 0);
});

test('6: «Elementi dichiarati ma non osservati» per un sito senza banner non conta la cookie policy di un altro sito', () => {
  const declared: DeclaredSet[] = [{ site: APP, source: 'cookie policy', items: [], policy: { url: WWW + '/cookie-policy', how: 'link', tried: [] } }];
  const row = (name: string, domain: string): ComparisonRow => ({ site: APP, name, domain, kind: 'cookie', status: 'dichiarato-non-osservato', declaredCategories: ['Statistica'], declaredAlwaysActive: false, observedCategory: null, categoryIssue: null, scenarios: [] });
  const ctx = (comparison: ComparisonRow[]) => ({ comparison, declared, sessions: [], config: {} as never, blocked: [], exit: {} as never });
  // voci di www (e del dominio comune) nell'informativa di www: non sono la dichiarazione di app
  assert.deepEqual(dichiaratiNonOsservati.evaluate(ctx([row('_ga', '.x.test'), row('OptanonConsent', 'www.x.test')])), []);
  const out = dichiaratiNonOsservati.evaluate(ctx([row('_ga', '.x.test'), row('app_pref', 'app.x.test')]));
  assert.equal(out.length, 1);
  assert.match(out[0].description, /^1 elemento dell'elenco dichiarato \(cookie policy, pagina di x\.test: contate solo le voci con il dominio di app\.x\.test\)/);
  // elenco del sito stesso: tutte le voci contano, come prima
  const own: DeclaredSet[] = [{ site: APP, source: 'cookie policy', items: [], policy: { url: APP + '/cookie', how: 'link', tried: [] } }];
  assert.match(dichiaratiNonOsservati.evaluate({ ...ctx([row('_ga', '.x.test'), row('app_pref', 'app.x.test')]), declared: own })[0].description, /^2 elementi/);
});

// --- 7. Impronta delle prove ----------------------------------------------------------------------------------------

test('7: impronta delle prove: esclusi tutti i report*.html e report*.pdf, come dice il testo della regola', () => {
  for (const p of ['report.html', 'report.pdf', 'report-rivisto.html', 'report-rivisto-interattivo.html', 'report-confronto.html', 'report-vecchio.pdf', 'manifest.json', 'revisione.csv']) assert.ok(NOT_IN_FINGERPRINT.test(p), p);
  for (const p of ['evidenze/report.html', 'dati.json', 'report.csv', 'rapporto.html']) assert.ok(!NOT_IN_FINGERPRINT.test(p), p);
  const files = [{ path: 'dati.json', sha256: 'a' }, { path: 'report-copia.html', sha256: 'b' }];
  assert.deepEqual(evidenceFingerprint(files), evidenceFingerprint([files[0]]));
});

// --- 8. Tono e citazioni del sito -----------------------------------------------------------------------------------

test('8: il controllo del tono ignora le citazioni del sito anche senza «»', () => {
  const site = 'Questi cookie sono necessari al funzionamento del sito e non possono essere disattivati: è necessario che restino attivi per garantire la sicurezza.';
  const text = `Il sito descrive così la categoria nel centro preferenze: ${site} La descrizione va confrontata con quanto osservato.`;
  assert.ok(lintTone(text).length > 0, 'senza i testi del sito la frase viene segnalata');
  assert.deepEqual(lintTone(text, [site]), []);
  // testo accorciato nel rapporto (ultima parola tagliata) e virgolette tipografiche
  assert.deepEqual(lintTone(`Descrizione: ${site.slice(0, 120).replace(/\s+\S*$/, '')} […]`, [site]), []);
  assert.deepEqual(lintTone('Il sito scrive “è necessario accettare per continuare”.'), []);
  // le parole del rapporto restano controllate
  assert.ok(lintTone(`${text} Si raccomanda di rivedere la categoria.`, [site]).length > 0);
  // in runChecks i testi del sito vengono dagli elenchi dichiarati
  const f = finding('R-001', 'categoria-incoerente', { headline: 'Strumenti di statistica nella categoria "Necessari", sempre attiva', description: text });
  const declared: DeclaredSet[] = [{ site: WWW, source: 'CMP OneTrust', items: [{ kind: 'cookie', name: '_ga', declaredCategory: 'Necessari', category: 'tecnico', alwaysActive: true, source: 'cmp:onetrust', categoryText: site }] as never }];
  const r = input({ findings: [f] });
  const res = runChecks({ findings: [f], quadro: quadroOf(r, [f]), sessions: r.sessions, files: [], html: renderHtml(r), declared });
  assert.ok(!res.avvisi.some((a) => a.id === 'tono' && /R-001/.test(a.messaggio)), res.avvisi.map((a) => a.messaggio).join('\n'));
});
