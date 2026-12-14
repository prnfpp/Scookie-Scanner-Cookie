import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configSchema } from '../src/config/schema.js';
import { consolidateByVendor } from '../src/report/consolidate.js';
import { placeOf, reproduction } from '../src/report/schede.js';
import { evaluateRules, loadNorms } from '../src/rules/engine.js';
import type { Finding, RequestRecord, SessionResult } from '../src/types.js';
import { setTestData } from '../src/util/pii.js';

/** Correzioni dalla rilettura del rapporto conte.it del 13/12/2026. */
const WWW = 'https://www.x.test';
const APP = 'https://app.x.test';
const config = configSchema.parse({ cliente: 'Prova', siti: [{ url: WWW }, { url: APP }] });
const session = (id: string, scenario: string, extra: Partial<SessionResult> = {}): SessionResult =>
  ({ id, site: APP, registrableDomain: 'x.test', scenario, pageType: 'home', pages: [APP + '/'], startedAt: '', endedAt: '', choiceAt: null, cookies: [], storage: [], requests: [], screenshots: [], har: null, errors: [], interaction: { outcome: 'eseguito', detectedCmps: [], clicked: [], detail: '', method: 'click' }, ...extra }) as unknown as SessionResult;

test('dati dei moduli visti solo a mano: la scheda elenca quelle sessioni e riparte da dove è stata fatta la scelta', () => {
  setTestData([{ tipo: 'targa', valore: 'AA123BB' }]);
  const req = { seq: 1, at: '', msFromChoice: 4000, url: 'https://t.meta.test/p?targa=AA123BB', host: 't.meta.test', method: 'GET', resourceType: 'image', party: 'terza', phase: 'dopo', stage: 'scelta', pageUrl: APP + '/modulo', tracker: { company: 'Meta', category: 'marketing' }, pii: [{ kind: 'targa', masked: 'AA123BB', param: 'targa', test: true }] } as unknown as RequestRecord;
  const manual = session('S2_app.x.test_rifiuta-manuale', 'rifiuta', {
    pages: [APP + '/modulo'],
    requests: [req],
    manual: { instructions: 'Compila il modulo dalla home', pages: [APP + '/modulo'], endedBy: 'operatore', seconds: 60 },
    interaction: { outcome: 'eseguito', detectedCmps: [], clicked: [], detail: '', method: 'click', choiceOn: 'www.x.test' } as unknown as SessionResult['interaction'],
  });
  const sessions = [session('S1_app.x.test_rifiuta-r1', 'rifiuta'), manual];
  const f = evaluateRules({ config, sessions, blocked: [], declared: [], comparison: [], exit: {} as never }, loadNorms()).find((x) => x.ruleId === 'dati-personali-a-terzi')!;
  const ctx = { config, sessions, hashes: new Map<string, string>(), browserVersion: 'Chromium' };
  assert.deepEqual(placeOf(f, ctx).sessions, ['S2']);
  const steps = reproduction(f, ctx).steps.join('\n');
  assert.match(steps, /Vai a https:\/\/www\.x\.test\//);
  assert.match(steps, /Compila il modulo dalla home/);
  assert.doesNotMatch(steps, /ricarica la pagina di partenza/);
  setTestData([]);
});

test('scheda per fornitore: «attivo» non si usa per i momenti con sole risorse scaricate', () => {
  const part = (id: string, ruleId: string, evidenceLevel: string): Finding =>
    ({ id, ruleId, ruleTitle: ruleId, severity: 'media', site: APP, sites: [APP], scenario: null, pageUrl: null, description: '', details: [], evidence: [], norms: [], subjects: ['Hotjar'], evidenceLevel, key: id }) as unknown as Finding;
  const [card] = consolidateByVendor([part('R-1', 'cookie-prima-del-consenso', 'risorsa'), part('R-2', 'attivazione-dopo-rifiuto', 'identificativo'), part('R-3', 'attivazione-dopo-revoca', 'risorsa')]);
  assert.equal(card.headline, 'Hotjar attivo dopo il rifiuto; solo risorse scaricate prima della scelta e dopo la revoca del consenso');
});
