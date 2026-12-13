import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyReview, readReview, readReviewRows, writeReviewRows, writeReviewTemplate } from '../src/report/review.js';
import { isAutoNote, triage } from '../src/report/triage.js';
import type { Finding } from '../src/types.js';

/**
 * Triage della revisione: le schede con la prova ripetuta in tutte le ripetizioni automatiche e senza cautele arrivano
 * confermate automaticamente; le altre restano da guardare con il motivo (dove guardare, nelle schede per fornitore).
 */
const SITE = 'https://www.a.test';
const f = (id: string, ruleId: string, repeats: Finding['repeats'], o: Partial<Finding> = {}): Finding =>
  ({ id, key: `${ruleId}|${id}`, ruleId, ruleTitle: 'Regola ' + id, severity: 'alta', site: SITE, sites: [SITE], scenario: null, pageUrl: null, description: 'descrizione ' + id, details: [], evidence: [], norms: [], headline: 'titolo ' + id, repeats, ...o }) as Finding;

const solid = f('R-001', 'consent-mode-predefinito-concesso', { seen: 3, of: 3, perSite: [{ host: 'www.a.test', seen: 3, of: 3 }] });
const rare = f('R-002', 'consent-mode-predefinito-concesso', { seen: 1, of: 3, perSite: [{ host: 'www.a.test', seen: 1, of: 3 }] });
// dati personali: certi se coincidono con quelli inseriti durante la navigazione, da guardare se riconosciuti per forma
const piiTyped = f('R-003', 'dati-personali-a-terzi', { seen: 3, of: 3 }, { key: 'dati-personali-a-terzi|Google Ads|prova|targa|a.test' });
const pii = f('R-007', 'dati-personali-a-terzi', { seen: 3, of: 3 }, { key: 'dati-personali-a-terzi|Google Ads|forma|targa|a.test' });
const cookieTyped = f('R-008', 'cookie-dati-personali', { seen: 3, of: 3 }, { details: ['cookie "PLATE_NUMBER" (a.test) — prima parte, dopo la scelta, riconosciuto: targa (dato di prova); valore (mascherato): [t••o]'] });
const caveat = f('R-004', 'attivazione-dopo-revoca', { seen: 3, of: 3 }, { evidenceCaveat: 'osservato dopo una revoca simulata via API' });
// scheda per fornitore: Stonly 3/3 prima della scelta, solo manuale dopo il rifiuto su app
const vendor = f('R-005', 'tracciamenti-fornitore', { seen: 1, of: 1, manual: true }, {
  parts: [
    f('R-005', 'cookie-prima-del-consenso', { seen: 3, of: 3, perSite: [{ host: 'www.a.test', seen: 3, of: 3 }] }, { subjects: ['Stonly'] }),
    f('R-005', 'attivazione-dopo-rifiuto', { seen: 3, of: 3, perSite: [{ host: 'www.a.test', seen: 3, of: 3 }, { host: 'app.a.test', seen: 1, of: 1, manual: true }] }, { subjects: ['Stonly'] }),
  ],
});
const once = f('R-006', 'cookie-prima-del-consenso', undefined);

test('triage: confermata solo con prova ripetuta in tutte le ripetizioni e senza cautele; il motivo dice dove guardare', () => {
  assert.deepEqual(triage(solid), { verifica: 'automatica', motivo: 'osservato in tutte le 3 ripetizioni automatiche, senza cautele sulla prova', ripetizioni: 3 });
  assert.equal(triage(rare).verifica, 'da guardare');
  assert.match(triage(rare).motivo, /alcune ripetizioni \(1 su 3\)/);
  // dati personali: conta il comportamento del sito; i valori inseriti durante la navigazione sono certi
  assert.equal(triage(piiTyped).verifica, 'automatica');
  assert.equal(triage(cookieTyped).verifica, 'automatica');
  assert.match(triage(pii).motivo, /solo per il nome del parametro o per la forma/);
  assert.match(triage(caveat).motivo, /cautela: osservato dopo una revoca simulata via API/);
  assert.equal(triage(once).verifica, 'da guardare');
  // scheda per fornitore: solo la sezione debole, con strumento, momento e sito
  assert.equal(triage(vendor).motivo, 'osservato solo nella navigazione manuale: per confermarlo va ripetuta la navigazione (Stonly, dopo il rifiuto, app.a.test)');
});

test('revisione.csv: conferme automatiche precompilate, rapporto rivisto le distingue, i giudizi di una persona vincono', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scookie-triage-'));
  const findings = [solid, rare, vendor];
  const run = (name: string) => {
    const d = join(root, name);
    mkdirSync(d);
    writeFileSync(join(d, 'dati.json'), JSON.stringify({ discovery: [], sessions: [], declared: [], comparison: [], findings }));
    writeFileSync(
      join(d, 'manifest.json'),
      JSON.stringify({
        cliente: 'Cliente', strumento: { versione: '0.1.2' }, inizio: '2026-12-10T10:00:00Z', fine: '2026-12-10T10:30:00Z',
        ambiente: { browser: 'Chromium', userAgent: 'UA', uscita: { verified: true, ip: '1.2.3.4', country: 'IT', declared: 'IT', source: 'x', matches: true, inEu: true, note: '' } },
        configurazione: { contenuto: 'cliente: Cliente\nsiti:\n  - url: https://www.a.test/\n' }, norme: { file: 'norme.yaml' }, file: [],
      }),
    );
    return d;
  };
  const a = run('2026-12-10_0900_cliente');
  const t = writeReviewTemplate(a, findings, 'Cliente');
  assert.deepEqual({ auto: t.auto, toLook: t.toLook, prefilled: t.prefilled }, { auto: 1, toLook: 2, prefilled: 0 });
  const rows = readReviewRows(a);
  assert.deepEqual(rows.map((r) => [r.scheda, r.verifica, r.esito]), [['R-001', 'automatica', 'confermato'], ['R-002', 'da guardare', ''], ['R-005', 'da guardare', '']]);
  assert.ok(isAutoNote(rows[0].nota));
  assert.match(rows[0].nota, /^Ripetuto in 3 ripetizioni su 3, senza cautele sulla prova\.$/);
  // la persona guarda le due schede: una confermata, una falso positivo; il modulo riscritto tiene verifica e motivo
  writeReviewRows(a, [{ chiave: rare.key!, esito: 'falso positivo', nota: 'una sola ripetizione, non riprodotto' }, { chiave: vendor.key!, esito: 'confermato', nota: 'navigazione ripetuta' }]);
  assert.match(readFileSync(join(a, 'revisione.csv'), 'utf8'), /scheda;chiave;regola;sito;gravita;titolo;verifica;motivo;esito;nota/);
  assert.equal(readReviewRows(a)[1].verifica, 'da guardare');
  const r = await applyReview(a, { pdf: false });
  const html = readFileSync(r.html, 'utf8');
  // nessun riquadro di revisione: una frase neutra nella natura del documento, le note delle persone nelle schede
  assert.doesNotMatch(html, /Rapporto rivisto\.|non guardat|Non è stato guardato|onfermat[oi] automaticamente/);
  assert.match(html, /Prima della consegna i rilievi sono stati esaminati sulle prove raccolte\. Un rilievo non accertato è escluso, con il motivo, in fondo alla Parte B\./);
  // le note di revisione sono di lavoro: nel rapporto solo il testo dopo «Nel rapporto:»
  assert.doesNotMatch(html, /navigazione ripetuta/);
  assert.doesNotMatch(html, /Ripetuto in 3 ripetizioni su 3, senza cautele/);
  // esecuzione successiva: i giudizi della persona restano un promemoria (altre prove), le conferme automatiche si
  // rifanno dal triage
  const b = run('2026-12-11_0900_cliente');
  const pre = writeReviewTemplate(b, findings, 'Cliente');
  assert.equal(pre.prefilled, 2);
  assert.equal(pre.auto, 1);
  assert.equal(readReview(b)!.get(rare.key!)!.esito, '');
  assert.match(readReviewRows(b).find((x) => x.chiave === rare.key)!.motivo, /Nella revisione 2026-12-10_0900_cliente: falso positivo/);
});
