import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configSchema } from '../src/config/schema.js';
import { consentGrants, googleConsentStates, containerLine } from '../src/rules/helpers.js';
import { revocaNonEseguibile } from '../src/rules/regole/scenari-aggiuntivi.js';
import { consentModePredefinitoConcesso } from '../src/rules/regole/consent-mode-senza-consenso.js';
import { ambienteDiSviluppo, devEnvironmentKind } from '../src/rules/regole/ambienti-di-sviluppo.js';
import { cookieDatiPersonali, personalNameTerm } from '../src/rules/regole/cookie-dati-personali.js';
import type { RuleContext } from '../src/rules/types.js';
import type { RequestRecord, SessionResult } from '../src/types.js';
import { detectPii, maskTypedText, registerTypedValue, setRevealTypedData, setTestData, typedValuesFromUrl } from '../src/util/pii.js';

const SITE = 'https://www.x.test/';
const interaction = { outcome: 'eseguito', detectedCmps: ['onetrust'], bannerVisibleBefore: true, clicked: [], choiceOn: undefined };
const session = (extra: Record<string, unknown>): SessionResult =>
  ({ id: 'S001', site: SITE, scenario: 'nessuna-azione', pages: [SITE], cookies: [], storage: [], requests: [], screenshots: [], har: 'evidenze/S001.har.gz', interaction, errors: [], ...extra }) as unknown as SessionResult;
const ctx = (sessions: SessionResult[]): RuleContext => ({ config: configSchema.parse({ cliente: 'Prova', siti: [{ url: SITE }] }), sessions, blocked: [], declared: [], comparison: [], exit: {} as never });
const req = (extra: Partial<RequestRecord>): RequestRecord =>
  ({ seq: 1, at: '2026-12-07T10:00:00Z', msFromChoice: null, url: 'https://www.google-analytics.com/g/collect?v=2', host: 'www.google-analytics.com', method: 'GET', resourceType: 'ping', party: 'terza', phase: 'prima', stage: 'caricamento', pageUrl: SITE, status: 200, ...extra }) as RequestRecord;

const revoca = (probe: unknown) => session({ scenario: 'revoca', revocation: { outcome: 'eseguita', via: 'api', how: 'click su link "Impostazioni", ma rifiuto non eseguito; revoca simulata via API', remaining: [], ...(probe ? { probe } : {}) } });

test('B.1 revoca da interfaccia: priorità "media" solo se il clic non ha aperto nulla; altrimenti informativa', () => {
  const nothing = { command: 'link "Impostazioni Cookie"', urlBefore: SITE, urlAfter: SITE, uiOpened: [], cmpVisible: false };
  const [a] = revocaNonEseguibile.evaluate(ctx([revoca(nothing)]));
  assert.equal(a.severity, 'media');
  assert.match(a.description, /non è comparsa alcuna finestra/);
  assert.match(a.description, /va confermato a vista/);
  const [b] = revocaNonEseguibile.evaluate(ctx([revoca({ ...nothing, uiOpened: ['#onetrust-pc-sdk'] })]));
  assert.equal(b.severity, 'informativa');
  assert.match(b.description, /limite dello strumento/);
  // dati di una rilevazione precedente: nessuna sonda, nessun giudizio sul sito
  const [c] = revocaNonEseguibile.evaluate(ctx([revoca(null)]));
  assert.equal(c.severity, 'informativa');
  assert.match(c.description, /non contiene la verifica/);
  // la revoca eseguita dal link non genera nulla
  assert.equal(revocaNonEseguibile.evaluate(ctx([session({ scenario: 'revoca', revocation: { outcome: 'eseguita', via: 'link', how: 'x', remaining: [] } })])).length, 0);
});

test('B.2 Consent Mode: stato dei segnali da gcd e gcs', () => {
  assert.deepEqual(googleConsentStates({ gcd: '13t3t3t3t5' }), { ad_storage: 'concesso', analytics_storage: 'concesso', ad_user_data: 'concesso', ad_personalization: 'concesso' });
  assert.deepEqual(googleConsentStates({ gcd: '13p3p3p3p5' }), { ad_storage: 'negato', analytics_storage: 'negato', ad_user_data: 'negato', ad_personalization: 'negato' });
  assert.deepEqual(googleConsentStates({ gcs: 'G110' }), { ad_storage: 'concesso', analytics_storage: 'negato' });
  // codice maiuscolo dopo la lettera di analytics_storage (dati reali): le lettere si leggono per posizione e coincidono con gcs=G101
  assert.deepEqual(googleConsentStates({ gcs: 'G101', gcd: '13q3vPq2q5l1' }), { ad_storage: 'negato', analytics_storage: 'concesso', ad_user_data: 'negato', ad_personalization: 'negato' });
  assert.deepEqual(googleConsentStates(undefined), {});
});

test('B.2 Consent Mode: predefinito concesso (t, u, v) e concesso da aggiornamento (r, n) sono fatti distinti', () => {
  assert.deepEqual(consentGrants({ gcd: '13q3vPq2q5l1' }), [{ signal: 'analytics_storage', how: 'predefinito' }]);
  assert.deepEqual(consentGrants({ gcd: '13r3vPr2r5l1' }).map((g) => `${g.signal}:${g.how}`), ['ad_storage:aggiornamento', 'analytics_storage:predefinito', 'ad_user_data:aggiornamento', 'ad_personalization:aggiornamento']);
  assert.deepEqual(consentGrants({ gcs: 'G110' }), [{ signal: 'ad_storage', how: 'non distinguibile' }]);
  const def = session({ requests: [req({ consentParams: { gcs: 'G101', gcd: '13q3vPq2q5l1' } })] });
  const upd = session({ id: 'S002', requests: [req({ consentParams: { gcs: 'G111', gcd: '13r3vPr2r5l1' } })] });
  const out = consentModePredefinitoConcesso.evaluate(ctx([def, upd]));
  assert.equal(out.length, 2);
  const a = out.find((f) => /analytics_storage concesso per impostazione predefinita/.test(f.headline ?? ''))!;
  assert.match(a.description, /valore predefinito.*"concesso"/);
  const b = out.find((f) => /aggiornamento del consenso a "concesso"/.test(f.headline ?? ''))!;
  assert.match(b.description, /non ne conosce l'origine/);
  // tutti negati o non impostati: nessun rilievo; dopo la scelta: nemmeno
  assert.equal(consentModePredefinitoConcesso.evaluate(ctx([session({ requests: [req({ consentParams: { gcs: 'G100', gcd: '13p3p3p2p5l1' } })] })])).length, 0);
  assert.equal(consentModePredefinitoConcesso.evaluate(ctx([session({ requests: [req({ phase: 'dopo', consentParams: { gcs: 'G111', gcd: '13v3v3v2v5l1' } })] })])).length, 0);
});

test('B.3 ambienti di sviluppo: solo host del sito con nome da ambiente di prova, locali o tunnel', () => {
  const regs = new Set(['conte.it']);
  assert.ok(devEnvironmentKind('staging.conte.it', regs));
  assert.ok(devEnvironmentKind('api-dev.conte.it', regs));
  assert.ok(devEnvironmentKind('test2.conte.it', regs));
  assert.ok(devEnvironmentKind('localhost', regs));
  assert.ok(devEnvironmentKind('192.168.1.20', regs));
  assert.ok(devEnvironmentKind('abc.ngrok-free.app', regs));
  // dominio di un'agenzia con il marchio del sito e la sigla dev (caso reale: immagini caricate da conte-dev.5adesign.it)
  assert.match(devEnvironmentKind('conte-dev.5adesign.it', regs) ?? '', /contiene il nome del sito \("conte"\)/);
  // non lo sono: sito, applicazione, parole che contengono la sigla, ambiente di prova di un fornitore
  for (const h of ['www.conte.it', 'app.conte.it', 'devops.conte.it', 'attest.conte.it', 'sandbox.stripe.com', 'www.google-analytics.com', 'dev.5adesign.it', 'conte-casa.5adesign.it']) assert.equal(devEnvironmentKind(h, regs), null, h);
});

test('B.3 ambienti di sviluppo: richiesta verso staging in produzione e sito che è esso stesso un ambiente di prova', () => {
  const s = session({ site: 'https://www.conte.it/', requests: [req({ host: 'staging.conte.it', url: 'https://staging.conte.it/api/x', party: 'prima' }), req({ host: 'www.conte.it', url: 'https://www.conte.it/' })] });
  const out = ambienteDiSviluppo.evaluate(ctx([s]));
  assert.equal(out.length, 1);
  assert.equal(out[0].severity, 'bassa');
  assert.match(out[0].details[0], /^staging\.conte\.it — sottodominio del sito/);
  // un sito che gira su un indirizzo di prova non ha una "produzione" da confrontare
  assert.equal(ambienteDiSviluppo.evaluate(ctx([session({ site: 'https://www.x.test/', requests: [req({ host: 'dev.x.test', url: 'https://dev.x.test/' })] })])).length, 0);
});

test('B.4 cookie con possibili dati personali: nome, valore riconosciuto, valore sempre mascherato', () => {
  assert.equal(personalNameTerm('PLATE_NUMBER'), 'plate');
  assert.equal(personalNameTerm('userEmail'), 'email');
  assert.equal(personalNameTerm('codice_fiscale'), 'codicefiscale');
  for (const n of ['_ga', '__cf_bm', 'session_id', 'OptanonConsent', 'emailing']) assert.equal(personalNameTerm(n), null, n);
  const cookie = (name: string, value: string, extra = {}) => ({ name, domain: 'www.x.test', path: '/', expires: null, httpOnly: false, secure: true, sameSite: 'Lax', party: 'prima', phase: 'prima', stage: 'caricamento', firstSeenUrl: SITE, firstSeenAt: '', valuePreview: value, classification: { category: 'sconosciuta', source: 'nessuna' }, ...extra });
  const s = session({ cookies: [cookie('PLATE_NUMBER', 'AB••••CD', { piiKinds: ['targa'] }), cookie('user_email', 'abc'), cookie('_ga', 'GA1.1.123'), cookie('legacy', 'a•••@x.it')] });
  const out = cookieDatiPersonali.evaluate(ctx([s]));
  const byValue = out.find((f) => f.groupKey === 'valore')!;
  const byName = out.find((f) => f.groupKey === 'nome')!;
  assert.equal(byValue.severity, 'media');
  assert.equal(byName.severity, 'bassa');
  // targa riconosciuta + rilevazione precedente (solo la maschera nell'anteprima)
  assert.equal(byValue.details.length, 2);
  assert.ok(byValue.details.some((d) => /PLATE_NUMBER.*targa.*AB••••CD/.test(d)));
  assert.ok(byValue.details.some((d) => /legacy.*tipo non registrato/.test(d)));
  assert.equal(byName.details.length, 1);
  assert.match(byName.details[0], /user_email/);
});

test('B.4 la raccolta riconosce il tipo di dato dal nome e dalla forma del valore', () => {
  assert.ok(detectPii('user_email=mario.rossi@example.org').some((h) => h.kind === 'email'));
});

test('B.5 origine: identificativi di contenitore e misurazione letti dall\'indirizzo', () => {
  const line = containerLine([req({ url: 'https://www.googletagmanager.com/gtm.js?id=GTM-ABC1234' }), req({ url: 'https://region1.google-analytics.com/g/collect?v=2&tid=G-ABCDEF1234' })]);
  assert.match(line!, /GTM-ABC1234 \(contenitore Google Tag Manager\), G-ABCDEF1234 \(misurazione Google Analytics 4\)/);
  assert.equal(containerLine([req({ url: 'https://example.org/x' })]), null);
});

test('dati digitati nel percorso dell\'indirizzo: riconosciuti e mascherati ovunque nel rapporto (passaggio finale)', () => {
  setTestData(undefined);
  const own = (h: string) => h.endsWith('x.test');
  const vals = typedValuesFromUrl('https://app.x.test/preventivo/quotazione/moto/GA1997/1997-11-09', own);
  assert.deepEqual(vals.map((v) => v.value), ['GA1997', '1997-11-09']);
  // la data di un articolo recente non è una data di nascita; altri domini non contano
  assert.equal(typedValuesFromUrl('https://www.x.test/blog/2024-05-01/articolo', own).length, 0);
  assert.equal(typedValuesFromUrl('https://altro.test/moto/GA1997/', own).length, 0);
  for (const v of vals) registerTypedValue(v.value, v.hint, v.field);
  const text = 'pagina https://app.x.test/preventivo/quotazione/moto/GA1997/1997-11-09 targa ga1997, nato il 09/11/1997, codificato GA1997%20 e %47A1997';
  const masked = maskTypedText(text);
  assert.doesNotMatch(masked, /GA1997|1997-11-09|09\/11\/1997/i);
  assert.match(masked, /preventivo\/quotazione\/moto\/\[targa digitato\]\//);
  // con report.mostraDatiDigitati restano in chiaro
  setRevealTypedData(true);
  assert.equal(maskTypedText(text), text);
  setRevealTypedData(false);
  setTestData(undefined);
});
