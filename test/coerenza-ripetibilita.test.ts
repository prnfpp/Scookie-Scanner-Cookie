import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configSchema } from '../src/config/schema.js';
import { consolidateByVendor } from '../src/report/consolidate.js';
import { runChecks } from '../src/report/controlli.js';
import { buildQuadro, type Quadro } from '../src/report/quadro.js';
import { renderQuadroHtml } from '../src/report/quadro-html.js';
import { summaryItems } from '../src/report/summary.js';
import { blockingErrors } from '../src/run.js';
import { applyTrackingRepeats, findingRepeatsShort } from '../src/report/repeats.js';
import { evaluateRules, loadNorms } from '../src/rules/engine.js';
import { repeatsFor } from '../src/rules/helpers.js';
import type { Category, CookieRecord, Finding, RequestRecord, SessionResult, StorageRecord } from '../src/types.js';

/**
 * Mappa (Parte A §2), fatti principali (§4) e schede (Parte B) leggono la ripetibilità dalla stessa funzione
 * (repeatsFor): sessioni sintetiche che riproducono i casi della rilevazione conte.it del 09/12.
 */
const SITE = 'https://www.x.test';
const ok = { outcome: 'eseguito', detectedCmps: ['onetrust'], bannerVisibleBefore: true, clicked: ['"Rifiuta"'], layer: 'primo-livello', detail: '', method: 'click', verification: 'ok', verificationDetail: '' };
const none = { ...ok, outcome: 'non-applicabile', clicked: [] };

const session = (id: string, scenario: string, repeat: number | null, extra: Partial<SessionResult> = {}): SessionResult =>
  ({ id, site: SITE, registrableDomain: 'x.test', scenario, ...(repeat ? { repeat } : {}), pageType: 'home', pages: [SITE + '/'], startedAt: '', endedAt: '', choiceAt: null, cookies: [], storage: [], requests: [], screenshots: [], har: null, errors: [], interaction: scenario === 'nessuna-azione' ? none : ok, ...extra }) as unknown as SessionResult;

const cookie = (name: string, platform: string, category: Category, phase: 'prima' | 'dopo'): CookieRecord =>
  ({ name, domain: '.x.test', path: '/', expires: null, httpOnly: false, secure: true, sameSite: 'Lax', party: 'prima', phase, stage: phase === 'prima' ? 'caricamento' : 'scelta', firstSeenUrl: SITE + '/', firstSeenAt: '', valuePreview: '', classification: { category, platform, source: 'test' } }) as CookieRecord;

const storage = (key: string, platform: string, category: Category): StorageRecord =>
  ({ origin: SITE, kind: 'localStorage', key, valuePreview: '', party: 'prima', phase: 'prima', stage: 'scroll', firstSeenUrl: SITE + '/', firstSeenAt: '', classification: { category, platform, source: 'test' } }) as StorageRecord;

const request = (url: string, company: string, category: Category, phase: 'prima' | 'dopo', o: Partial<RequestRecord> = {}): RequestRecord =>
  ({ seq: 1, at: '', msFromChoice: phase === 'dopo' ? 5000 : null, url, host: new URL(url).hostname, method: 'GET', resourceType: 'script', party: 'terza', phase, stage: phase === 'prima' ? 'caricamento' : 'scelta', pageUrl: SITE + '/', tracker: { company, category }, ...o }) as unknown as RequestRecord;

// Google Analytics: identificativi in tutti i momenti. Google Ads: solo ccm/collect con ad_storage negato (G101).
// Stonly: storage prima della scelta, dati inviati dopo il rifiuto. Hotjar: solo lo script (e la sua telemetria) nelle
// ripetizioni; un identificativo solo nella navigazione manuale dopo il rifiuto.
const ga = (phase: 'prima' | 'dopo') => cookie('_ga', 'Google Analytics', 'statistica', phase);
const ads = (phase: 'prima' | 'dopo') => request('https://pagead2.googlesyndication.com/ccm/collect?en=page_view&gcs=G101', 'Google Ads', 'marketing', phase, { method: 'POST', resourceType: 'fetch', consentParams: { gcs: 'G101' } });
const stonlyCollect = (phase: 'prima' | 'dopo') => request('https://api.stonly.com/api/v2/event?w=1', 'Stonly', 'statistica', phase, { method: 'POST', resourceType: 'fetch' });
const hotjarScript = (phase: 'prima' | 'dopo') => request('https://static.hotjar.com/c/hotjar-1.js?sv=6', 'Hotjar', 'registrazione-sessioni', phase);
const hotjarTelemetry = request('https://metrics.hotjar.io/', 'Hotjar', 'registrazione-sessioni', 'prima', { method: 'POST', resourceType: 'ping' });

function sessions(): SessionResult[] {
  return [
    ...[1, 2, 3].flatMap((r) => [
      session(`S0${r}0_www.x.test_nessuna-azione-r${r}`, 'nessuna-azione', r, {
        cookies: [ga('prima')],
        storage: [storage('stonlyAnonymousId', 'Stonly', 'statistica')],
        requests: [ads('prima'), hotjarScript('prima'), ...(r > 1 ? [hotjarTelemetry] : [])],
      }),
      session(`S0${r}1_www.x.test_rifiuta-r${r}`, 'rifiuta', r, {
        cookies: [ga('prima'), ga('dopo')],
        requests: [ads('prima'), ads('dopo'), stonlyCollect('dopo'), hotjarScript('prima'), hotjarScript('dopo')],
      }),
    ]),
    session('S085_www.x.test_rifiuta-manuale', 'rifiuta', null, {
      manual: { instructions: '', pages: [], endedBy: 'operatore', seconds: 60 },
      cookies: [ga('dopo'), cookie('_hjSession_1', 'Hotjar', 'registrazione-sessioni', 'dopo')],
      requests: [ads('dopo'), stonlyCollect('dopo'), hotjarScript('dopo')],
    }),
  ];
}

function pipeline(ss = sessions()): { findings: Finding[]; quadro: Quadro } {
  const config = configSchema.parse({ cliente: 'Prova', siti: [{ url: SITE }], scenari: { ripetizioni: 3 } });
  const raw = evaluateRules({ config, sessions: ss, blocked: [], declared: [], comparison: [], exit: {} as never }, loadNorms());
  applyTrackingRepeats(raw, ss, 3);
  const findings = consolidateByVendor(raw);
  findings.forEach((f, i) => {
    f.id = `R-${String(i + 1).padStart(3, '0')}`;
    for (const p of f.parts ?? []) p.id = f.id;
  });
  const quadro = buildQuadro({ sessions: ss, findings, comparison: [], repetitions: 3, scenarios: ['nessuna-azione', 'rifiuta'] });
  return { findings, quadro };
}
const repErrors = (findings: Finding[], quadro: Quadro, ss = sessions()) => runChecks({ findings, quadro, sessions: ss, files: [], html: '' }).errori.filter((e) => e.id === 'ripetibilita');
const cell = (q: Quadro, vendor: string, moment: 'prima' | 'rifiuta') => q.matrice.rows.find((r) => r.vendor === vendor)!.cells[moment][0];
const factWith = (q: Quadro, re: RegExp) => q.fatti.filter((f) => re.test(f.title));

test('repeatsFor: una ripetizione conta solo con il livello di prova dichiarato; "prima" in tutte le sessioni', () => {
  const ss = sessions();
  const hj = repeatsFor(ss, SITE, 'Hotjar', 'rifiuta', { atLeast: 'identificativo', repetitions: 3 });
  assert.equal(hj.seen, 0);
  assert.ok(hj.manualOnly);
  assert.equal(hj.autoLevel, 'risorsa');
  assert.equal(hj.autoSeen, 3);
  // la telemetria dello script non è una raccolta: prima della scelta Hotjar resta "solo risorse" in tutte le sessioni
  const hjBefore = repeatsFor(ss, SITE, 'Hotjar', 'prima', { repetitions: 3 });
  assert.equal(hjBefore.level, 'risorsa');
  assert.equal(hjBefore.sessions.m, 6, 'prima della scelta: fase "prima" di tutte le sessioni automatiche');
  const ad = repeatsFor(ss, SITE, 'Google Ads', 'rifiuta', { repetitions: 3 });
  assert.deepEqual([ad.level, ad.seen, ad.of, ad.consentModeOnly], ['raccolta', 3, 3, true]);
});

test('GA 3/3 con cookie e Google Ads solo G101: due voci distinte nella solidità del fatto', () => {
  const { quadro } = pipeline();
  const fact = factWith(quadro, /Dopo il rifiuto/).find((f) => /Google Analytics/.test(f.title) || /Google Analytics/.test(f.what))!;
  assert.ok(fact, quadro.fatti.map((f) => f.title).join('\n'));
  assert.match(fact.solidity, /Google Analytics: identificativi, 3\/3/);
  assert.match(fact.solidity, /Google Ads: dati inviati senza cookie pubblicitari \(Consent Mode\), 3\/3/);
  assert.doesNotMatch(fact.solidity, /^Osservato/);
});

test('Stonly 3/3 e Hotjar solo manuale dopo il rifiuto: Stonly non diventa «sola sessione manuale»', () => {
  const { quadro, findings } = pipeline();
  for (const f of quadro.fatti.filter((x) => /Stonly/.test(x.solidity))) {
    assert.doesNotMatch(f.solidity, /Stonly: [^·]*manuale/, f.solidity);
    assert.doesNotMatch(f.solidity, /^Osservato in una sola sessione manuale/, f.solidity);
  }
  // Hotjar dopo il rifiuto è in un punto a sé, da confermare, con ciò che si vede nelle ripetizioni automatiche
  const manual = quadro.fatti.find((f) => /solo nella navigazione manuale/.test(f.title))!;
  assert.ok(manual, quadro.fatti.map((f) => f.title).join('\n'));
  assert.match(manual.solidity, /solo in una sessione manuale, da confermare \(nelle ripetizioni automatiche: solo risorse scaricate, 3\/3\)/);
  // la Mappa dice lo stesso: ● solo manuale, ◐ 3/3 nelle ripetizioni
  const c = cell(quadro, 'Hotjar', 'rifiuta');
  assert.deepEqual([c.state, c.seen, c.manualSeen, c.auto?.state, c.auto?.seen], ['attivo', 0, true, 'risorse', 3]);
  // la colonna osservato della scheda non dichiara «3 su 3» per il momento manuale
  const hotjar = findings.find((f) => f.subjects?.[0] === 'Hotjar')!;
  assert.match(findingRepeatsShort(hotjar), /dopo il rifiuto: manuale singola/);
});

test('Hotjar ◐ prima della scelta: nessun «identificativi» e nessun «riceve dati» per Hotjar', () => {
  const { quadro, findings } = pipeline();
  assert.equal(cell(quadro, 'Hotjar', 'prima').state, 'risorse');
  for (const f of quadro.fatti.filter((x) => /Hotjar/.test(`${x.title} ${x.what} ${x.solidity}`) && x.moments.some((m) => /prima/.test(m)))) {
    assert.doesNotMatch(f.solidity, /Hotjar: identificativi|prova: identificativi/, f.solidity);
  }
  const before = findings.flatMap((f) => f.parts ?? [f]).find((p) => p.subjects?.[0] === 'Hotjar' && p.ruleId === 'richiesta-tracker-prima-del-consenso')!;
  assert.equal(before.evidenceLevel, 'risorsa');
  assert.doesNotMatch(before.headline ?? '', /riceve dati|identificativ/);
});

test('mappa, schede e fatti coerenti: nessun errore di ripetibilità', () => {
  const { quadro, findings } = pipeline();
  assert.deepEqual(repErrors(findings, quadro).map((e) => e.messaggio), []);
});

test('disaccordo forzato mappa ↔ scheda ↔ fatto: runChecks lo ferma come errore', () => {
  // la Mappa dice 1/3 per Stonly dopo il rifiuto, la scheda 3/3
  const a = pipeline();
  cell(a.quadro, 'Stonly', 'rifiuta').seen = 1;
  assert.ok(repErrors(a.findings, a.quadro).some((e) => /Stonly.*dopo il rifiuto.*Mappa dice attivo 1\/3/.test(e.messaggio)), repErrors(a.findings, a.quadro).map((e) => e.messaggio).join('\n'));
  // la scheda dice «identificativi 3/3» per Hotjar dopo il rifiuto, come prima della correzione
  const b = pipeline();
  const hj = b.findings.flatMap((f) => f.parts ?? [f]).find((p) => p.subjects?.[0] === 'Hotjar' && p.ruleId === 'attivazione-dopo-rifiuto')!;
  hj.repeats = { seen: 3, of: 3, level: 'identificativo', perSite: [{ host: 'www.x.test', seen: 3, of: 3, level: 'identificativo' }] };
  assert.ok(repErrors(b.findings, b.quadro).some((e) => /Hotjar/.test(e.messaggio)), 'scheda Hotjar 3/3 contro Mappa solo manuale');
  // un fatto con strumenti diversi riassunto in una frase unica, con «prova: identificativi» per tutti
  const c = pipeline();
  const fact = c.quadro.fatti.find((f) => new Set(f.solidityItems.map((x) => x.tool)).size > 1 && new Set(f.solidityItems.map((x) => x.level)).size > 1)!;
  fact.solidity = 'Osservato in tutte e 3 le ripetizioni; prova: identificativi scritti nel browser.';
  const msgs = repErrors(c.findings, c.quadro).map((e) => e.messaggio).join('\n');
  assert.match(msgs, /una frase unica/);
  assert.match(msgs, /«prova: identificativi» ma .* senza identificativi/);
});

test('identificativo 1/3 con dati inviati 3/3: la scheda e il fatto dicono entrambe le ripetibilità', () => {
  // come Google Ads prima della scelta su conte.it: cookie FPAU in una ripetizione, ccm/collect G101 in tutte
  const ss = sessions();
  ss.find((s) => s.id.startsWith('S010_'))!.cookies.push(cookie('FPAU', 'Google Ads', 'marketing', 'prima'));
  const { findings, quadro } = pipeline(ss);
  const part = findings.flatMap((f) => f.parts ?? [f]).find((p) => p.subjects?.[0] === 'Google Ads' && p.ruleId === 'cookie-prima-del-consenso')!;
  assert.deepEqual(part.repeats?.perSite?.[0].also, { level: 'raccolta', seen: 3, of: 3, consentModeOnly: true });
  assert.match(findingRepeatsShort(part), /^1 su 3 identificativi; dati inviati senza cookie pubblicitari \(Consent Mode\) 3 su 3$/);
  const fact = quadro.fatti.find((f) => f.solidityItems.some((x) => x.tool === 'Google Ads' && x.momentId === 'prima'))!;
  assert.match(fact.solidity, /Google Ads: identificativi, 1\/3; dati inviati senza cookie pubblicitari \(Consent Mode\), 3\/3/);
  assert.deepEqual(repErrors(findings, quadro, ss).map((e) => e.messaggio), []);
});

test('Parte A completa: tutti i punti della sintesi sono fatti per esteso, con i controlli di ripetibilità', () => {
  const { findings, quadro } = pipeline();
  assert.equal(quadro.fatti.length, summaryItems(findings).length);
  // con più di 8 fatti: tutti per esteso, numerazione continua
  const base = quadro.fatti[0];
  const many = Array.from({ length: 11 }, (_, k) => ({ ...base, n: k + 1 }));
  const html = renderQuadroHtml({ ...quadro, fatti: many }, { sites: ['www.x.test'], repetitions: 3, validSessions: 7, banners: [], vendorCard: new Map(), roleLinks: { DPO: [], Marketing: [], Sviluppo: [] } });
  assert.equal((html.match(/<div class="fact /g) ?? []).length, 11);
  assert.match(html, /id="fatto-11"/);
  // i controlli valgono per ogni fatto, anche oltre l'ottavo
  const wrong = { ...quadro.fatti.find((f) => new Set(f.solidityItems.map((x) => x.level)).size > 1)!, n: 12 };
  wrong.solidity = 'Osservato in tutte e 3 le ripetizioni; prova: identificativi scritti nel browser.';
  const bad = repErrors(findings, { ...quadro, fatti: [...quadro.fatti, wrong] });
  assert.ok(bad.some((e) => /^Fatto 12\b/.test(e.messaggio)), bad.map((e) => e.messaggio).join('\n'));
});

test('errori di ripetibilità: bloccano consegna e codice di uscita; gli altri errori no', () => {
  const ripet = { id: 'ripetibilita', livello: 'errore' as const, messaggio: 'Stonly, dopo il rifiuto: la scheda dice 3/3, la Mappa dice attivo 1/3.' };
  const prove = { id: 'prove', livello: 'errore' as const, messaggio: 'Prova citata ma non tra i file con impronta.' };
  assert.deepEqual(blockingErrors({ eseguiti: 2, errori: [prove], avvisi: [] }), []);
  assert.deepEqual(blockingErrors({ eseguiti: 2, errori: [prove, ripet], avvisi: [] }), [ripet.messaggio]);
  assert.deepEqual(blockingErrors(undefined), []);
});

test('storage dopo il rifiuto: chiave nuova o riscritta = identificativo (priorità come i cookie); chiave rimasta = priorità bassa', () => {
  const ss = sessions();
  const rej = ss.filter((s) => s.scenario === 'rifiuta' && s.repeat);
  // Stonly: chiave scritta dopo il rifiuto in tutte le ripetizioni
  for (const s of rej) s.storage.push({ ...storage('stonlySession', 'Stonly', 'statistica'), phase: 'dopo', stage: 'scelta' });
  // Mixpanel: chiave scritta prima della scelta, ancora presente e riscritta dopo; Clarity: solo rimasta
  for (const s of rej) {
    s.storage.push({ ...storage('mp_id', 'Mixpanel', 'statistica'), presentAfterChoice: true, renewals: [{ stage: 'scelta', at: '', url: SITE + '/b' }] });
    s.storage.push({ ...storage('_clck', 'Clarity', 'statistica'), presentAfterChoice: true });
  }
  const { findings, quadro } = pipeline(ss);
  const parts = findings.flatMap((f) => f.parts ?? [f]).filter((p) => p.ruleId === 'attivazione-dopo-rifiuto');
  const of = (tool: string) => parts.filter((p) => p.subjects?.[0] === tool);
  const stonly = of('Stonly');
  assert.equal(stonly.length, 1);
  assert.equal(stonly[0].evidenceLevel, 'identificativo');
  assert.match(stonly[0].description, /viene scritta 1 chiave di storage \(localStorage stonlySession\)/);
  assert.match(stonly[0].headline ?? '', /scrivere identificativi nel browser e ricevere dati/);
  assert.notEqual(stonly[0].severity, 'bassa');
  const mp = of('Mixpanel');
  assert.equal(mp.length, 1);
  assert.match(mp[0].description, /viene riscritta 1 chiave di storage già presente/);
  assert.notEqual(mp[0].severity, 'bassa');
  const clarity = of('Clarity');
  assert.equal(clarity.length, 1);
  assert.equal(clarity[0].severity, 'bassa');
  assert.match(clarity[0].description, /restano nel browser elementi non tecnici di Clarity .*: 1 chiave di storage \(localStorage _clck\)/);
  // Mappa: Stonly e Mixpanel attivi 3/3 dopo il rifiuto con identificativi; schede, Mappa e fatti coerenti
  assert.equal(cell(quadro, 'Stonly', 'rifiuta').level, 'identificativo');
  assert.equal(cell(quadro, 'Mixpanel', 'rifiuta').seen, 3);
  assert.deepEqual(repErrors(findings, quadro, ss).map((e) => e.messaggio), []);
});

test('storage dopo la revoca e nella scelta per categoria: chiavi con gli stessi criteri dei cookie', () => {
  const rev = session('S050_www.x.test_revoca-r1', 'revoca', 1, {
    revocation: { outcome: 'eseguita', via: 'link', how: 'link', remaining: [] },
    storage: [{ ...storage('hjid', 'Hotjar', 'registrazione-sessioni'), phase: 'dopo', stage: 'revoca' }],
  });
  const pers = session('S060_www.x.test_personalizza-r1', 'personalizza', 1, {
    interaction: { ...ok, verification: 'verificato', via: 'click', bannerVisibleAfter: false } as never,
    storage: [{ ...storage('fbq', 'Facebook', 'marketing'), phase: 'dopo', stage: 'scelta' }, { ...storage('_ga_x', 'Google Analytics', 'statistica'), phase: 'dopo', stage: 'scelta' }],
  });
  const config = configSchema.parse({ cliente: 'Prova', siti: [{ url: SITE }] });
  const raw = evaluateRules({ config, sessions: [rev, pers], blocked: [], declared: [], comparison: [], exit: {} as never }, loadNorms());
  const r = raw.find((f) => f.ruleId === 'attivazione-dopo-revoca' && f.subjects?.[0] === 'Hotjar')!;
  assert.equal(r.evidenceLevel, 'identificativo');
  assert.match(r.description, /viene scritta 1 chiave di storage \(localStorage hjid\)/);
  const p = raw.filter((f) => f.ruleId === 'personalizzazione-non-rispettata');
  assert.deepEqual(p.map((f) => f.subjects?.[0]), ['Facebook'], 'la statistica scelta non conta');
  assert.match(p[0].description, /chiave di storage localStorage fbq/);
});
