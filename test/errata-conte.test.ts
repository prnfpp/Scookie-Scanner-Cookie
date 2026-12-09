import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attributeByHost, normalizeDeclared } from '../src/report/attribution.js';
import { kindsText } from '../src/report/summary.js';
import { observedScenario, scenariosLine } from '../src/rules/helpers.js';
import { dataDiProvaCell } from '../src/report/html.js';
import { sottodominiDisomogenei } from '../src/rules/regole/banner-e-sottodomini.js';
import { runChecks } from '../src/report/controlli.js';
import type { Quadro } from '../src/report/quadro.js';
import type { ComparisonRow, DeclaredItem, DeclaredSet, Finding, SessionResult } from '../src/types.js';
import { registerTypedEntry, registerTypedValue, scrubTypedValues, setRevealTypedData, setTestData } from '../src/util/pii.js';

const item = (name: string, domain: string, declaredCategory: string, category: DeclaredItem['category'] = 'marketing', alwaysActive = false): DeclaredItem => ({
  kind: 'cookie',
  name,
  domain,
  declaredCategory,
  category,
  alwaysActive,
  source: 'x',
});

test('errata: i valori digitati non compaiono nella riga "Dati di prova", nemmeno mascherati', () => {
  const html = dataDiProvaCell([{ tipo: 'targa', valore: 'AA123BB' }], [{ tipo: 'nome', valore: 'Fi•••po', etichetta: 'nome' }], true, false);
  assert.doesNotMatch(html, /Fi•••po|operatore ha digitato|non dichiarati tra i dati di prova/);
  assert.match(html, /AA123BB/);
  assert.match(html, /segnaposto/);
});

test('errata: la copia per la consegna toglie i valori digitati in ogni forma, anche con mostraDatiDigitati', () => {
  setTestData([]);
  setRevealTypedData(true);
  registerTypedValue('GA1997', 'input[name="targa"]');
  registerTypedEntry({ tipo: 'nome', valore: 'Filippa', etichetta: 'nome' });
  const b64 = Buffer.from('GA1997-ZZZ').toString('base64');
  const text = `targa=GA1997&t2=ga1997 nome=Filippa n2=Filippa%20 u=https://x.test/moto/GA1997/ ${b64}`;
  const clean = scrubTypedValues(text);
  assert.doesNotMatch(clean, /GA1997|Filippa/i);
  assert.match(clean, /\[targa digitato\]/);
  assert.match(clean, /\[nome digitato\]/);
  // le parole che contengono il nome non si toccano
  assert.equal(scrubTypedValues('Filippanti'), 'Filippanti');
  setTestData([]);
  setRevealTypedData(false);
});

test('errata: elenco OneTrust con voci doppie e colonna "Tipo" (Prima parte / Terze parti) letta come categoria', () => {
  const cmp: DeclaredSet = {
    site: 'https://www.x.test',
    source: 'CMP OneTrust',
    items: [item('_hjSession_xxxxxx', 'app.x.test', 'Cookie di profilazione'), item('_hjSession_xxxxxx', 'app.x.test', 'Cookie di profilazione'), item('_ga', 'x.test', 'Cookie tecnici e analitici', 'tecnico', true)],
  };
  const policy: DeclaredSet = {
    site: 'https://careers.x.test',
    source: 'cookie policy (https://www.x.test/cookie-policy/)',
    items: [item('_hjSession_xxxxxx', 'app.x.test', 'Prima parte', 'sconosciuta'), item('altro', 'y.test', 'Terze parti', 'sconosciuta')],
  };
  const [c, p] = normalizeDeclared([cmp, policy]);
  assert.equal(c.items.length, 2, 'voci identiche contano una volta');
  assert.equal(p.items[0].declaredCategory, 'Cookie di profilazione', 'categoria presa dalla stessa voce nel gestore del consenso');
  assert.equal(p.items[1].declaredCategory, 'categoria non indicata');
  assert.ok(p.items.every((i) => !/parte|parti/i.test(i.declaredCategory)));
});

test('errata: lo stesso elenco pubblicato nel gestore e nella cookie policy non è "due elenchi diversi"', () => {
  const app: DeclaredSet = { site: 'https://app.x.test', source: 'CMP OneTrust', items: [item('_hjSession_xxxxxx', 'app.x.test', 'Cookie di profilazione')] };
  const policy: DeclaredSet = { site: 'https://careers.x.test', source: 'cookie policy (https://www.x.test/cp/)', items: [item('_hjSession_xxxxxx', 'app.x.test', 'Prima parte', 'sconosciuta')] };
  const declared = normalizeDeclared([app, policy]);
  const out = sottodominiDisomogenei.evaluate({ sessions: [], declared, config: { siti: [] } } as never);
  assert.equal(out.filter((f) => /doppia-dichiarazione/.test(f.groupKey ?? '')).length, 0);
  // con una categoria diversa invece sono due dichiarazioni
  const diff: DeclaredSet = { ...policy, items: [item('_hjSession_xxxxxx', 'app.x.test', 'Cookie tecnici', 'tecnico', true)] };
  const out2 = sottodominiDisomogenei.evaluate({ sessions: [], declared: [app, diff], config: { siti: [] } } as never);
  assert.equal(out2.filter((f) => /doppia-dichiarazione/.test(f.groupKey ?? '')).length, 1);
});

const emptyQuadro = { scenari: [], matrice: { moments: [], rows: [], omitted: 0 }, fatti: [], limiti: [], discrepanze: [], discrepanzeAltre: 0 } as unknown as Quadro;
const baseSession = (id: string, site: string, scenario: string, outcome = 'eseguito'): SessionResult =>
  ({ id, site, scenario, interaction: { outcome, detectedCmps: ['OneTrust'], bannerVisibleBefore: true, detail: '' }, cookies: [], storage: [], requests: [], screenshots: [], pages: [site], har: null }) as unknown as SessionResult;
const finding = (over: Partial<Finding>): Finding => ({ id: 'R-001', ruleId: 'x', ruleTitle: 'x', severity: 'media', site: 'https://www.x.test', scenario: null, pageUrl: null, description: '', details: [], evidence: [], sites: ['https://www.x.test'], norms: [], ...over });

test('errata: i controlli di coerenza fermano voci doppie, «Prima parte» come categoria e non osservati oltre il totale', () => {
  const doubled: DeclaredSet = { site: 'https://www.x.test', source: 'CMP OneTrust', items: [item('a', 'x.test', 'Cookie tecnici e analitici'), item('a', 'x.test', 'Cookie tecnici e analitici'), item('b', 'x.test', 'Prima parte', 'sconosciuta')] };
  const comparison = ['a', 'a', 'b', 'c', 'd'].map((name) => ({ site: 'https://www.x.test', name, domain: '', kind: 'cookie', status: 'dichiarato-non-osservato', declaredCategories: [], declaredAlwaysActive: false, observedCategory: null, categoryIssue: null, scenarios: [] })) as unknown as ComparisonRow[];
  const r = runChecks({ findings: [], quadro: emptyQuadro, sessions: [], files: [], html: '', declared: [doubled], comparison });
  const msgs = r.errori.filter((e) => e.id === 'dichiarati').map((e) => e.messaggio).join(' | ');
  assert.match(msgs, /voci ripetute identiche/);
  assert.match(msgs, /non osservate su 2 voci/);
  assert.match(msgs, /indica la parte/);
});

test('errata: i controlli di coerenza fermano prove di un altro sito e scenari mai eseguiti tra quelli osservati', () => {
  const sessions = [baseSession('S001_www.x.test_rifiuta', 'https://www.x.test', 'rifiuta'), baseSession('S029_app.x.test_rifiuta', 'https://app.x.test', 'rifiuta'), baseSession('S030_www.x.test_chiudi', 'https://www.x.test', 'chiudi', 'non-trovato')];
  const f = finding({
    evidence: [{ label: '1-banner', file: 'evidenze/rilievi/R-001_S029_app.x.test_rifiuta_1-banner.png' }],
    details: ['Scenari: rifiuta, chiudi'],
  });
  const r = runChecks({ findings: [f], quadro: emptyQuadro, sessions, files: [{ path: 'evidenze/rilievi/R-001_S029_app.x.test_rifiuta_1-banner.png' }], html: '' });
  const ids = r.errori.map((e) => `${e.id}: ${e.messaggio}`).join(' | ');
  assert.match(ids, /prove: R-001: la prova .*S029_app\.x\.test_rifiuta.*app\.x\.test/);
  assert.match(ids, /scenari: R-001: tra gli scenari osservati compare chiudi/);
});

test('errata: una sessione mai entrata sul sito di partenza prende il nome del sito a cui è attribuita', () => {
  const s = {
    ...baseSession('S029_app.x.test_rifiuta-percorso', 'https://app.x.test', 'rifiuta'),
    registrableDomain: 'x.test',
    pages: ['https://www.x.test/'],
    replay: { pages: ['https://www.x.test/', 'https://www.x.test/preventivo'], stepsDone: 4, stepsTotal: 70, seconds: 1, recordedAt: '', fromSession: 'S085' },
    errors: [],
  } as unknown as SessionResult;
  const { sessions } = attributeByHost([baseSession('S001_www.x.test_nessuna-azione', 'https://www.x.test', 'nessuna-azione'), s]);
  const moved = sessions.find((x) => x.attributedFrom?.session === 'S029_app.x.test_rifiuta-percorso')!;
  assert.equal(moved.site, 'https://www.x.test');
  assert.equal(moved.id, 'S029_www.x.test_rifiuta-percorso');
  assert.ok(!sessions.some((x) => x.id.startsWith('S029_app')));
});

test('errata: riga «Scenari» e titolo del fatto «sempre attivi» dicono solo ciò che è avvenuto', () => {
  const done = baseSession('S1', 'https://www.x.test', 'rifiuta');
  const notDone = baseSession('S2', 'https://www.x.test', 'personalizza', 'non-trovato');
  assert.equal(scenariosLine([done, notDone], false), 'Scenari: rifiuta');
  assert.equal(observedScenario(notDone), 'nessuna-azione');
  // senza banner si dice perché la scelta non c'è stata
  assert.match(scenariosLine([notDone], true), /personalizza non eseguito \(nessun banner\)/);
  const ga = finding({ description: 'per Google Analytics (statistica) vengono riscritti 2 cookie' });
  assert.equal(kindsText([ga]), 'di statistica');
  assert.equal(kindsText([ga, finding({ description: 'Hotjar: registrazione delle sessioni' })]), 'di statistica o registrazione delle sessioni');
});

test('consegna: tolto anche il codice fiscale che il sito calcola dai dati digitati, non quello dei dati dichiarati', async () => {
  const { codiceFiscale } = await import('../src/util/identita-prova.js');
  const cf = codiceFiscale('Rossi', 'Mario', '1985-03-12', 'M', 'H501');
  const text = `{"cf":"${cf}","lower":"${cf.toLowerCase()}","t":0.1985031234,"altro":"BNCLRA90A41F205X"}`;
  setTestData([]);
  setRevealTypedData(true);
  registerTypedEntry({ tipo: 'nome', valore: 'Mario Rossi' });
  registerTypedEntry({ tipo: 'data', valore: '1985-03-12' });
  const clean = scrubTypedValues(text);
  assert.ok(!clean.toUpperCase().includes(cf), clean);
  assert.match(clean, /\[codice fiscale calcolato dai dati digitati\]/);
  assert.match(clean, /BNCLRA90A41F205X/, 'codici fiscali di altri restano');
  // dati dichiarati tra i dati di prova: il codice fiscale resta
  setTestData([{ tipo: 'nome', valore: 'Mario Rossi' }, { tipo: 'data', valore: '1985-03-12' }]);
  assert.ok(scrubTypedValues(text).includes(cf));
  setTestData([]);
  setRevealTypedData(false);
});

test('controllo 8: le prove di una parte attribuita a un altro sito (file con il nome della sessione di partenza) non sono errori', () => {
  const start = baseSession('S010_www.x.test_rifiuta', 'https://www.x.test', 'rifiuta');
  const part = { ...baseSession('S010_app.y.test_rifiuta', 'https://app.y.test', 'rifiuta'), attributedFrom: { session: start.id, site: start.site } } as SessionResult;
  const f = finding({ site: 'https://app.y.test', sites: ['https://app.y.test'], evidence: [{ label: 'HAR', file: `evidenze/har/${start.id}.har.gz` }] });
  const r = runChecks({ findings: [f], quadro: emptyQuadro, sessions: [start, part], files: [{ path: `evidenze/har/${start.id}.har.gz` }], html: '' });
  assert.deepEqual(r.errori.filter((e) => e.id === 'prove'), []);
  // una prova di un sito estraneo resta un errore
  const g = finding({ site: 'https://z.test', sites: ['https://z.test'], evidence: [{ label: 'HAR', file: `evidenze/har/${start.id}.har.gz` }] });
  assert.equal(runChecks({ findings: [g], quadro: emptyQuadro, sessions: [start, part], files: [{ path: `evidenze/har/${start.id}.har.gz` }], html: '' }).errori.filter((e) => e.id === 'prove').length, 1);
});


test('consegna: la pulizia non tocca le cifre dentro altri numeri (il JSON resta valido) e toglie il telefono anche con il prefisso', () => {
  setTestData([]);
  registerTypedEntry({ tipo: 'data', valore: '12/03/1985' });
  registerTypedEntry({ tipo: 'telefono', valore: '333 1234567' });
  const har = JSON.stringify({ t: 0.1985031234, d: 'nascita=19850312&x=1985-03-12', p: ['+393331234567', '00393331234567', 'tel=3331234567', 'n=13331234567'] });
  const clean = scrubTypedValues(har);
  const o = JSON.parse(clean) as { t: number; d: string; p: string[] };
  assert.equal(o.t, 0.1985031234);
  assert.doesNotMatch(o.d, /1985/);
  assert.deepEqual(o.p.slice(0, 3).map((x) => /3331234567/.test(x)), [false, false, false]);
  assert.equal(o.p[3], 'n=13331234567', 'numero diverso che contiene le stesse cifre');
  setTestData([]);
});
