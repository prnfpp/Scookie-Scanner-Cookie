import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { undeclaredFills, type RecordedStep } from '../src/browser/replay.js';
import { performRevocation } from '../src/cmp/interact.js';
import { idRanges } from '../src/report/html.js';
import { quoteWhole } from '../src/rules/regole/confronto-dichiarati.js';
import { revocaNonEseguibile } from '../src/rules/regole/scenari-aggiuntivi.js';
import { revokeFound } from '../src/rules/regole/struttura-banner.js';
import type { SessionResult } from '../src/types.js';
import { identitaDiProva } from '../src/util/identita-prova.js';
import { setTestData, undeclaredPersonal } from '../src/util/pii.js';

const fill = (css: string, text: string, value: string): RecordedStep => ({ type: 'fill', css, text, tag: 'input', value, url: 'https://www.x.test/preventivo' });

test('A2: un dato personale non dichiarato blocca il percorso; dati di prova e date del modulo no', () => {
  setTestData(identitaDiProva());
  try {
    assert.equal(undeclaredPersonal('GA979MD', '#step0__targa targa'), 'targa');
    assert.equal(undeclaredPersonal('AA123BB', '#step0__targa targa'), null, 'targa dell\'identità fittizia');
    assert.equal(undeclaredPersonal('Ermete Valdambrini', 'input[name="nome"] Nome e cognome'), null, 'nome e cognome dichiarati separatamente');
    assert.equal(undeclaredPersonal('Filippa Rossi', 'input[name="nome"] Nome'), 'nome');
    assert.equal(undeclaredPersonal('12/03/1985', '#nascita Data di nascita'), 'data');
    assert.equal(undeclaredPersonal('01/01/1980', '#nascita Data di nascita'), null, 'data dell\'identità fittizia');
    assert.equal(undeclaredPersonal('01/03/2027', '#decorrenza Decorrenza'), null, 'data di decorrenza: non è un dato personale');
    assert.equal(undeclaredPersonal('15000', '#mileage Chilometri'), null);
    const steps = [fill('#step0__targa', 'Targa', 'ga979md'), fill('#mileage', 'Chilometri annui', '15000')];
    const out = undeclaredFills(steps, 'https://www.x.test/');
    assert.equal(out.length, 1);
    assert.match(out[0], /^targa \(campo #step0__targa Targa\)$/);
    assert.doesNotMatch(out.join(' '), /ga979md/i, 'il messaggio non ripete il valore');
    // targa nell'indirizzo di una pagina del sito
    assert.equal(undeclaredFills([{ type: 'click', css: '#ok', text: 'Avanti', tag: 'button', url: 'https://www.x.test/preventivo?targa=GA979MD' }], 'https://www.x.test/').length, 1);
    assert.deepEqual(undeclaredFills([fill('#step0__targa', 'Targa', 'AA123BB')], 'https://www.x.test/'), []);
  } finally {
    setTestData([]);
  }
});

test('B7: la citazione del sito troncata nelle rilevazioni precedenti non finisce a metà parola', () => {
  const cut = 'I cookie analitici, utilizzati in forma aggregata, sono equiparati ai cookie t';
  assert.equal(quoteWhole(cut), 'I cookie analitici, utilizzati in forma aggregata, sono equiparati ai cookie […] (testo letto solo in parte: quello completo è nel centro preferenze del sito)');
  assert.equal(quoteWhole('Testo completo della categoria.'), 'Testo completo della categoria.');
});

test('C3: i numeri riservati agli scenari non eseguiti sono riportati come intervalli', () => {
  const ids = ['S106_www.x.test_rifiuta-r1', 'S107_www.x.test_rifiuta-r2', 'S108_www.x.test_accetta-r1', 'S110_www.x.test_revoca-r1', 'S126_y_chiudi'];
  assert.equal(idRanges(ids), 'S106–S108, S110, S126');
});

const revokeSession = (rev: SessionResult['revocation']): SessionResult =>
  ({ id: 'S050_app.x.test_revoca-r1', site: 'https://app.x.test', scenario: 'revoca', revocation: rev, interaction: { outcome: 'eseguito', detectedCmps: ['OneTrust'], bannerVisibleBefore: true, detail: '' }, cookies: [], storage: [], requests: [], screenshots: [], pages: ['https://app.x.test/'], har: null }) as unknown as SessionResult;

test('C1: revoca riuscita dalla prima pagina del percorso: il comando che non apre nulla resta un fatto, la revoca non è simulata', () => {
  const probe = { command: '«Impostazioni Cookie»', urlBefore: 'https://app.x.test/preventivo/fine', urlAfter: 'https://app.x.test/preventivo/fine', uiOpened: [], cmpVisible: false };
  const s = revokeSession({
    outcome: 'eseguita',
    via: 'link',
    otherPage: 'https://app.x.test/',
    how: 'click su «Impostazioni Cookie», ma rifiuto non eseguito (nessun banner); tornati alla prima pagina del percorso (https://app.x.test/): click su «Impostazioni Cookie», poi rifiuto con «Rifiuta tutti»',
    remaining: [],
    probe,
  });
  const out = revocaNonEseguibile.evaluate({ sessions: [s] } as never);
  assert.equal(out.length, 1);
  assert.equal(out[0].severity, 'media');
  assert.match(out[0].headline!, /non ha aperto alcuna interfaccia .*pagina https:\/\/app\.x\.test\/preventivo\/fine.*dalla prima pagina del percorso la revoca è riuscita/);
  assert.doesNotMatch(out[0].description, /simulat/);
  // il comando usato davvero è quello del clic riuscito
  assert.equal(revokeFound([s], s.site, null)?.text, '«Impostazioni Cookie»');
  // revoca riuscita sulla pagina dell'utente: nessuna scheda
  assert.equal(revocaNonEseguibile.evaluate({ sessions: [revokeSession({ outcome: 'eseguita', via: 'link', how: 'click su «X», poi rifiuto', remaining: [] })] } as never).length, 0);
});

test('C1: se il comando della pagina corrente non apre nulla, la revoca si tenta dalla prima pagina del percorso', async () => {
  const banner = '<div id="cb" role="dialog" aria-label="Cookie" style="display:none;position:fixed;bottom:0;left:0;right:0;background:#fff;padding:20px;border:1px solid #000">Usiamo i cookie. <button id="acc">Accetta tutti</button> <button id="rej" onclick="this.parentNode.style.display=\'none\';document.cookie=\'scelta=no;path=/\'">Rifiuta tutti</button></div>';
  const html = (works: boolean) =>
    `<!doctype html><html lang="it"><body style="min-height:1200px"><h1>Pagina</h1><footer><a href="#" id="pref" onclick="${works ? "document.getElementById('cb').style.display='block';" : ''}return false">Impostazioni cookie</a></footer>${banner}</body></html>`;
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext();
    await ctx.route('http://revoca.test/**', (r) => r.fulfill({ contentType: 'text/html', body: html(!new URL(r.request().url()).pathname.startsWith('/fine')) }));
    const page = await ctx.newPage();
    await page.goto('http://revoca.test/fine');
    const marks: string[] = [];
    const rev = await performRevocation(page, undefined, 300, 2000, undefined, undefined, { page: 'http://revoca.test/', leave: () => marks.push('leave'), arrive: () => marks.push('arrive') });
    assert.equal(rev.outcome, 'eseguita', rev.how);
    assert.equal(rev.via, 'link', rev.how);
    assert.equal(rev.otherPage, 'http://revoca.test/');
    assert.match(rev.how, /tornati alla prima pagina del percorso/);
    // la sonda descrive il primo clic, sulla pagina in cui si trovava l'utente
    assert.equal(rev.probe?.urlBefore, 'http://revoca.test/fine');
    assert.deepEqual(rev.probe?.uiOpened, []);
    assert.deepEqual(marks, ['leave', 'arrive'], 'il cambio di pagina non è "dopo la revoca"');
  } finally {
    await browser.close();
  }
});

test('C2: replay che ritrova il campo dall\'etichetta, riscrive il valore se il modulo reagisce solo ai tasti, e dice dove si ferma', async () => {
  const { replayJourney } = await import('../src/browser/replay.js');
  const pageHtml = `<!doctype html><html lang="it"><body><h1>Preventivo</h1>
<label for="t2">Targa</label><input id="t2" name="targaNuova" autocomplete="off" onkeydown="document.getElementById('sug').style.display='inline-block'">
<button id="sug" style="display:none" onclick="location.href='/passo2'">Fiat Panda</button></body></html>`;
  const step2 = '<!doctype html><html lang="it"><body><h1>Veicolo non riconosciuto</h1><p>Controlla la targa inserita.</p></body></html>';
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext();
    await ctx.route('http://replay.test/**', (r) => r.fulfill({ contentType: 'text/html', body: new URL(r.request().url()).pathname === '/passo2' ? step2 : pageHtml }));
    const page = await ctx.newPage();
    await page.goto('http://replay.test/');
    const collector = { snapshot: async () => {}, currentUrl: '' } as never;
    const steps: RecordedStep[] = [
      { ...fill('#step0__targa', 'Targa', 'AA123BB'), url: 'http://replay.test/' },
      { type: 'click', css: '#sug', text: 'Fiat Panda', tag: 'button', url: 'http://replay.test/' },
      { type: 'fill', css: '#mileage', text: 'Chilometri annui', tag: 'input', value: '15000', url: 'http://replay.test/passo2' },
    ];
    const r = await replayJourney(page, collector, { site: 'http://replay.test/', start: 'http://replay.test/', savedAt: '', fromSession: 'S001', steps });
    assert.equal(r.stepsDone, 2, r.stoppedAt);
    assert.match(r.stoppedAt ?? '', /passo 3 .*elemento non trovato/);
    assert.equal(r.stopPage?.url, 'http://replay.test/passo2');
    assert.match(r.stopPage?.text ?? '', /Veicolo non riconosciuto/);
    assert.ok(r.pages.includes('http://replay.test/passo2'));
  } finally {
    await browser.close();
  }
});

test('C2b: replay che salta il clic su una finestra comparsa solo durante la registrazione e prosegue', async () => {
  const { replayJourney } = await import('../src/browser/replay.js');
  const pageHtml = `<!doctype html><html lang="it"><body><h1>Preventivo</h1>
<label for="t">Targa</label><input id="t" name="targa">
<div id="modale" style="display:none"><a class="kl-modal-btn" aria-label="Procedi" href="#">Procedi</a></div>
<button id="avanti" onclick="location.href='/passo2'">Avanti</button></body></html>`;
  const step2 = '<!doctype html><html lang="it"><body><h1>Dati del veicolo</h1></body></html>';
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext();
    await ctx.route('http://replay.test/**', (r) => r.fulfill({ contentType: 'text/html', body: new URL(r.request().url()).pathname === '/passo2' ? step2 : pageHtml }));
    const page = await ctx.newPage();
    await page.goto('http://replay.test/');
    const collector = { snapshot: async () => {}, currentUrl: '' } as never;
    const steps: RecordedStep[] = [
      { type: 'fill', css: '#t', text: 'Targa', tag: 'input', value: 'AA123BB', url: 'http://replay.test/' },
      { type: 'click', css: 'a.kl-modal-btn[aria-label="Procedi"]', text: 'Procedi', tag: 'a', url: 'http://replay.test/' },
      { type: 'click', css: '#avanti', text: 'Avanti', tag: 'button', url: 'http://replay.test/' },
    ];
    const r = await replayJourney(page, collector, { site: 'http://replay.test/', start: 'http://replay.test/', savedAt: '', fromSession: 'S001', steps });
    assert.equal(r.stoppedAt, undefined);
    assert.equal(r.stepsDone, 3);
    assert.equal(r.skipped?.length, 1);
    assert.match(r.skipped![0], /passo 2 .*Procedi.*non comparso/);
    assert.ok(r.pages.includes('http://replay.test/passo2'));
  } finally {
    await browser.close();
  }
});
