import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { summarizeInitiator } from '../src/browser/collector.js';
import { replayJourney, type RecordedPath } from '../src/browser/replay.js';
import { configSchema } from '../src/config/schema.js';
import { evaluateRules, loadNorms } from '../src/rules/engine.js';
import { originLines } from '../src/rules/helpers.js';
import type { ComparisonRow, RequestRecord, SessionResult } from '../src/types.js';
import { setTestData } from '../src/util/pii.js';

/** Correzioni dalla revisione esterna del rapporto conte.it del 10/12/2026. */
const APP = 'https://app.x.test';
const WWW = 'https://www.x.test';
const ok = { outcome: 'eseguito', detectedCmps: ['onetrust'], bannerVisibleBefore: true, clicked: ['"Accetta"'], layer: 'primo-livello', detail: '', method: 'click', verification: 'ok', verificationDetail: '' };
const session = (id: string, site: string, scenario: string, extra: Partial<SessionResult> = {}): SessionResult =>
  ({ id, site, registrableDomain: 'x.test', scenario, pageType: 'home', pages: [site + '/'], startedAt: '', endedAt: '', choiceAt: null, cookies: [], storage: [], requests: [], screenshots: [], har: null, errors: [], interaction: ok, ...extra }) as unknown as SessionResult;
const config = configSchema.parse({ cliente: 'Prova', siti: [{ url: WWW }, { url: APP }] });

test('dati inseriti nel modulo visti solo dopo l\'accettazione: scheda distinta, senza le norme sul consenso ai cookie', () => {
  setTestData([{ tipo: 'targa', valore: 'AA123BB' }]);
  const req = (company: string): RequestRecord =>
    ({ seq: 1, at: '', msFromChoice: 4000, url: `https://t.${company}.test/p?targa=AA123BB`, host: `t.${company}.test`, method: 'GET', resourceType: 'image', party: 'terza', phase: 'dopo', stage: 'scelta', pageUrl: `${APP}/preventivo?targa=AA123BB`, tracker: { company, category: 'marketing' }, pii: [{ kind: 'targa', masked: 'AA123BB', param: 'targa', test: true }] }) as unknown as RequestRecord;
  const ss = [session('S1_app.x.test_accetta-manuale', APP, 'accetta', { requests: [req('Meta')] }), session('S2_app.x.test_rifiuta-manuale', APP, 'rifiuta', { requests: [req('Google Ads')] })];
  const fs = evaluateRules({ config, sessions: ss, blocked: [], declared: [], comparison: [], exit: {} as never }, loadNorms()).filter((f) => f.ruleId === 'dati-personali-a-terzi');
  const meta = fs.find((f) => f.subjects?.includes('Meta'))!;
  const ads = fs.find((f) => f.subjects?.includes('Google Ads'))!;
  assert.match(meta.headline ?? '', /dopo l'accettazione/);
  assert.match(meta.description, /minimizzazione dei dati e la base giuridica/);
  assert.deepEqual(meta.norms.map((n) => n.key), ['gdpr5', 'gdpr6']);
  assert.equal(meta.severity, 'alta');
  assert.match(ads.headline ?? '', /anche dopo il rifiuto/);
  assert.ok(ads.norms.some((n) => n.key === 'garante2021'));
  setTestData([]);
});

test('revoca con lo stesso comportamento del rifiuto: la priorità non scende a "bassa"', () => {
  const ga = (stage: 'scelta' | 'revoca') =>
    ({ name: '_ga', domain: '.x.test', path: '/', expires: null, httpOnly: false, secure: true, sameSite: 'Lax', party: 'prima', phase: 'dopo', stage, firstSeenUrl: WWW + '/', firstSeenAt: '', valuePreview: '', classification: { category: 'statistica', platform: 'Google Analytics', source: 'test' } });
  const rev = { outcome: 'eseguita', via: 'link', how: 'click su "Gestisci"', remaining: [] };
  const ss = [session('S1_www.x.test_rifiuta', WWW, 'rifiuta', { cookies: [ga('scelta')] as never }), session('S2_www.x.test_revoca', WWW, 'revoca', { cookies: [ga('revoca')] as never, revocation: rev as never })];
  const f = evaluateRules({ config, sessions: ss, blocked: [], declared: [], comparison: [], exit: {} as never }, loadNorms()).find((x) => x.ruleId === 'attivazione-dopo-revoca')!;
  assert.ok(f, 'scheda della revoca');
  assert.equal(f.severity, 'alta');
  assert.match(f.headline ?? '', /resta attivo come dopo il rifiuto: il ritiro del consenso non lo ferma/);
});

test('elemento tecnico solo dopo il consenso: la scheda dice il sito e che su un altro sito compare prima della scelta', () => {
  const row = (site: string, scenarios: ComparisonRow['scenarios']): ComparisonRow => ({ site, name: 'FPGSID', domain: 'x.test', kind: 'cookie', status: 'dichiarato', declaredCategories: ['Cookie tecnici e analitici'], declaredAlwaysActive: true, observedCategory: 'statistica', categoryIssue: null, scenarios });
  const ss = [session('S1_app.x.test_rifiuta', APP, 'rifiuta'), session('S2_www.x.test_rifiuta', WWW, 'rifiuta')];
  const fs = evaluateRules({ config, sessions: ss, blocked: [], declared: [], comparison: [row(APP, ['accetta', 'revoca']), row(WWW, ['nessuna-azione', 'rifiuta', 'accetta'])], exit: {} as never }, loadNorms()).filter((f) => f.ruleId === 'tecnico-solo-dopo-consenso');
  assert.equal(fs.length, 1);
  assert.match(fs[0].description, /^Su app\.x\.test, 1 elemento dichiarato/);
  assert.match(fs[0].description, /Il fatto riguarda solo app\.x\.test: .*FPGSID su www\.x\.test/);
});

test('Initiator: script all\'origine, dal più interno al contenitore, e identificativo GTM nella catena', () => {
  const init = summarizeInitiator({
    type: 'script',
    stack: {
      callFrames: [
        { url: 'https://www.google-analytics.com/analytics.js', functionName: 'send', lineNumber: 41 },
        { url: '', functionName: '', lineNumber: 0 },
      ],
      parent: { callFrames: [{ url: 'https://www.googletagmanager.com/gtm.js?id=GTM-ABC123', functionName: 'tag', lineNumber: 9 }] },
    },
  })!;
  assert.deepEqual(init.scripts, ['https://www.google-analytics.com/analytics.js', 'https://www.googletagmanager.com/gtm.js?id=GTM-ABC123']);
  assert.equal(init.fn, 'send');
  assert.equal(init.line, 42);
  assert.equal(summarizeInitiator({ type: 'other' }), undefined);
  const r = { url: 'https://www.google-analytics.com/g/collect?v=2', initiator: init } as unknown as RequestRecord;
  const lines = originLines([r, { url: 'https://x.test/a' } as unknown as RequestRecord]);
  assert.match(lines[0], /^Avviate da \(Initiator\) \(origine disponibile per 1 richieste su 2\): https:\/\/www\.google-analytics\.com\/analytics\.js \(funzione send, riga 42\) ← https:\/\/www\.googletagmanager\.com\/gtm\.js\?id=GTM-ABC123/);
  assert.ok(lines.some((l) => /GTM-ABC123 \(contenitore Google Tag Manager\)/.test(l)));
});

test('percorso registrato: con due pulsanti uguali si clicca quello visibile, non il primo nascosto', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<div style="display:none"><button onclick="document.title='nascosto'">Procedi</button></div><div><button onclick="document.title='visibile'">Procedi</button></div>`);
    const path: RecordedPath = { site: 'https://x.test/', start: 'https://x.test/', savedAt: '', fromSession: 'S1', steps: [{ type: 'click', css: 'div:nth-of-type(1) > button', text: 'Procedi', tag: 'button', url: 'https://x.test/' }] };
    const collector = { currentUrl: '', snapshot: async () => {} } as never;
    const r = await replayJourney(page, collector, path);
    assert.equal(r.stepsDone, 1, r.stoppedAt);
    assert.equal(await page.title(), 'visibile');
  } finally {
    await browser.close();
  }
});

test('registratore: campo con maschera (valore scritto dalla libreria, eventi non dell\'utente) registrato all\'uscita', async () => {
  const { RECORDER } = await import('../src/browser/replay.js');
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext();
    const rec: { type: string; css: string; value?: string }[] = [];
    await ctx.exposeBinding('__scookieRec', (_s, x) => void rec.push(x));
    await ctx.addInitScript(RECORDER);
    const page = await ctx.newPage();
    // come Inputmask: il tasto è bloccato e il valore lo scrive lo script, con un evento "input" sintetico
    // pagina servita come documento vero: il registratore si inietta a ogni nuovo documento (setContent non lo è)
    await page.route('https://x.test/', (r) => r.fulfill({ contentType: 'text/html', body: html }));
    const html = `<input id="data"><input id="altro"><script>
      const d = document.getElementById('data'); let digits = '';
      d.addEventListener('keydown', (e) => { if (/^\\d$/.test(e.key)) { e.preventDefault(); digits += e.key; d.value = digits.replace(/^(\\d{2})(\\d{0,2})(\\d{0,4}).*/, (m, a, b, c) => [a, b, c].filter(Boolean).join('/')); d.dispatchEvent(new Event('input', { bubbles: true })); } });
    </script>`;
    await page.goto('https://x.test/');
    await page.locator('#data').click();
    await page.keyboard.type('01011980');
    await page.locator('#altro').click();
    await page.waitForTimeout(200);
    assert.deepEqual(rec.filter((r) => r.type === 'fill').map((r) => [r.css, r.value]), [['#data', '01/01/1980']]);
  } finally {
    await browser.close();
  }
});

test('replay: un campo che non accetta il valore inserito tutto insieme si riscrive un tasto alla volta', async () => {
  const { sameTyped } = await import('../src/browser/replay.js');
  assert.ok(sameTyped('01/01/1980', '01-01-1980'));
  assert.ok(!sameTyped('__/__/____', '01/01/1980'));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    // il campo accetta solo cifre digitate: un valore inserito tutto insieme viene svuotato
    await page.setContent(`<input id="data"><script>
      const d = document.getElementById('data');
      d.addEventListener('input', (e) => { if (e.inputType !== 'insertText') d.value = ''; });
    </script>`);
    const path: RecordedPath = { site: 'https://x.test/', start: 'https://x.test/', savedAt: '', fromSession: 'S1', steps: [{ type: 'fill', css: '#data', text: '', tag: 'input', value: '01/01/1980', url: 'https://x.test/' }] };
    const r = await replayJourney(page, { currentUrl: '', snapshot: async () => {} } as never, path);
    assert.equal(r.stepsDone, 1);
    assert.equal(await page.locator('#data').inputValue(), '01/01/1980');
  } finally {
    await browser.close();
  }
});
