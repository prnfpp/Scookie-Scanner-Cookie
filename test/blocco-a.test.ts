import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configSchema } from '../src/config/schema.js';
import { evaluateRules, loadNorms } from '../src/rules/engine.js';
import { summaryItems } from '../src/report/summary.js';
import { firstLayerOf } from '../src/report/banner-layer.js';
import { codiceFiscale, identitaDiProva } from '../src/util/identita-prova.js';
import type { BannerAnalysis, ComparisonRow, Finding, SessionResult } from '../src/types.js';

const row = (site: string, name: string, cat: ComparisonRow['observedCategory']): ComparisonRow => ({
  site, name, domain: 'x.test', kind: 'cookie', status: 'non-dichiarato', declaredCategories: [], declaredAlwaysActive: false, observedCategory: cat, categoryIssue: null, scenarios: ['nessuna-azione'],
});

test('schede su più siti: i numeri nel testo sono quelli di ciascun sito, non del primo', () => {
  const ctx = {
    config: configSchema.parse({ cliente: 'Prova', siti: [{ url: 'https://www.x.test/' }, { url: 'https://app.x.test/' }] }), sessions: [], blocked: [], declared: [], exit: {} as never,
    comparison: [row('https://www.x.test/', 'a', 'tecnico'), row('https://app.x.test/', 'b', 'tecnico'), row('https://app.x.test/', 'c', 'funzionalita'), row('https://app.x.test/', 'd', 'sconosciuta'), row('https://app.x.test/', 'e', 'statistica')],
  };
  const f = evaluateRules(ctx, loadNorms()).find((x) => x.ruleId === 'elementi-non-dichiarati')!;
  // una descrizione per sito, con la ripartizione che somma al totale
  assert.match(f.description, /www\.x\.test: 1 elemento osservato non compare .*: 1 tecnico o di funzionalità/);
  assert.match(f.description, /app\.x\.test: 4 elementi osservati non compaiono .*: 1 di tracciamento, 2 tecnici o di funzionalità, 1 non classificato/);
  assert.equal(f.details.filter((d) => d.startsWith('   ')).length, 5);
});

const analysis = (extra: Partial<BannerAnalysis['firstLayer']>): BannerAnalysis =>
  ({ bannerVisible: true, cmp: [], firstLayer: { accept: [], reject: [], preferences: [], close: [], all: [], ...extra }, policyLink: null, revokeLink: null, preferences: null, prominence: undefined }) as unknown as BannerAnalysis;

test('struttura del banner: il rifiuto rilevato nei comandi e cliccato nello scenario "rifiuta" non è "nessuno"', () => {
  // rilevazione fatta con una regola più stretta: il comando c'è tra quelli rilevati ma non tra i rifiuti
  const a = analysis({ all: ['Informativa Cookie', 'Rifiuta Cookie', 'Accetta Cookie', 'Gestisci Cookie'], accept: ['Accetta Cookie'], preferences: ['Gestisci Cookie'] });
  const s = { site: 'https://x.test', scenario: 'rifiuta', interaction: { outcome: 'eseguito', layer: 'primo-livello', clicked: ['pulsante "Rifiuta Cookie"'] } } as unknown as SessionResult;
  assert.deepEqual(firstLayerOf(a, [], 'https://x.test').reject, ['Rifiuta Cookie']);
  // un testo non standard è un rifiuto se lo scenario lo ha cliccato al primo livello
  const b = analysis({ all: ['Non ora'], accept: [] });
  assert.deepEqual(firstLayerOf(b, [{ ...s, interaction: { ...s.interaction, clicked: ['pulsante "Non ora"'] } } as SessionResult], 'https://x.test').reject, ['Non ora']);
  // un altro sito non conta
  assert.deepEqual(firstLayerOf(b, [s], 'https://altro.test').reject, []);
});

const mk = (id: string, ruleId: string, subject: string, extra: Partial<Finding> = {}): Finding => ({
  id, ruleId, ruleTitle: ruleId, severity: 'alta', site: 'https://www.a.test/', sites: ['https://www.a.test/'], scenario: null, pageUrl: null, description: 'd', details: [], evidence: [], norms: [], subjects: [subject],
  headline: `${ruleId} ${subject}`, evidenceLevel: 'identificativo', repeats: { seen: 3, of: 3 }, ...extra,
});

test('sintesi: strumenti attivi senza consenso e strumenti attivi solo dopo il consenso sono punti distinti, con il momento', () => {
  const items = summaryItems([
    mk('R-001', 'categoria-incoerente', 'Google Analytics'),
    mk('R-002', 'cookie-prima-del-consenso', 'Google Analytics', { scenario: 'nessuna-azione' }),
    mk('R-003', 'tecnico-solo-dopo-consenso', 'Dynatrace', { severity: 'media', scenario: 'accetta' }),
    mk('R-004', 'attivazione-dopo-revoca', 'Dynatrace', { severity: 'media', scenario: 'revoca' }),
    mk('R-005', 'tecnico-solo-dopo-consenso', 'Google Analytics', { severity: 'media', scenario: 'accetta' }),
  ]);
  const always = items.find((i) => /attivi prima della scelta/.test(i.title))!;
  const after = items.find((i) => /solo dopo l'accettazione/.test(i.title))!;
  assert.ok(always && after && always !== after);
  assert.doesNotMatch(always.title, /solo dopo/);
  assert.match(always.title, /Google Analytics/);
  assert.doesNotMatch(always.title, /Dynatrace/);
  assert.match(after.title, /Dynatrace/);
  assert.deepEqual(after.findings.map((f) => f.id), ['R-003', 'R-004']);
  // ogni punto dice in quale momento avviene
  assert.ok(items.every((i) => i.moments.length > 0));
  assert.ok(after.moments.includes("dopo l'accettazione") || after.moments.includes('solo dopo il consenso'));
});

test('codice fiscale di prova: algoritmo corretto e identità fittizia coerente', () => {
  assert.equal(codiceFiscale('Rossi', 'Mario', '1980-01-01', 'M', 'H501'), 'RSSMRA80A01H501U');
  const cf = identitaDiProva().find((t) => t.tipo === 'codice fiscale')!.valore;
  assert.equal(cf, codiceFiscale('Valdambrini', 'Ermete', '1980-01-01', 'M', 'H501'));
  assert.match(cf, /^VLDRMT80A01H501[A-Z]$/);
});

test('rigenerazione: identità fittizia predefinita e fine della raccolta arrivano dai dati raccolti, non dalla configurazione né dall\'ora attuale', async () => {
  const { mkdtempSync, readFileSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { regenerateRun } = await import('../src/run.js');
  const { setTestData } = await import('../src/util/pii.js');
  const yaml = 'cliente: Prova\nsiti:\n  - url: https://www.x.test/\n    navigazioneManuale:\n      istruzioni: prova\n';
  const make = (extra: object) => {
    const dir = mkdtempSync(join(tmpdir(), 'scookie-rt-'));
    writeFileSync(
      join(dir, 'raccolta.json'),
      JSON.stringify({ configurazione: { file: 'prova.yaml', contenuto: yaml }, startedAt: '2026-12-07T10:00:00.000Z', endedAt: '2026-12-07T10:30:00.000Z', userAgent: 'ua', browserVersion: 'b', exit: { verified: false, ip: null, country: null, declared: 'IT', source: '', matches: true, inEu: null, note: 'n' }, discovery: [], sessions: [], discarded: [], declared: [], ...extra }),
    );
    return dir;
  };
  try {
    const withIdentity = make({ identitaPredefinita: true });
    await regenerateRun(withIdentity, { pdf: false, log: () => {} });
    const html = readFileSync(join(withIdentity, 'report.html'), 'utf8');
    assert.match(html, /Identità fittizia predefinita dello strumento/);
    assert.ok(identitaDiProva().every((t) => html.includes(t.valore)), 'i dati fittizi sono in chiaro');
    assert.doesNotMatch(html, /Attenzione:<\/strong> i valori digitati/);
    // la fine è quella della raccolta (10:30 UTC = 11:30 CET), non l'ora in cui si rigenera
    assert.match(html, /07\/12\/2026, 11:30:00 CET/);
    assert.equal(JSON.parse(readFileSync(join(withIdentity, 'riepilogo.json'), 'utf8')).durataSec, 1800);
    // senza il flag la configurazione non dichiara dati di prova: nessuna riga e nessuna identità
    const without = make({});
    await regenerateRun(without, { pdf: false, log: () => {} });
    assert.doesNotMatch(readFileSync(join(without, 'report.html'), 'utf8'), /Identità fittizia predefinita/);
  } finally {
    setTestData([]);
  }
});
