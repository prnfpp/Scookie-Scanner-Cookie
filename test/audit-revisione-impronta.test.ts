import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { stringify } from 'yaml';
import { loadConfig } from '../src/config/load.js';
import { evidenceFingerprint } from '../src/report/impronta.js';
import { applyReview, readReviewRows } from '../src/report/review.js';
import { loadCollected, regenerateRun, retryId, runAudit, type RunResult } from '../src/run.js';
import type { SessionResult } from '../src/types.js';
import { startUi } from '../src/ui/server.js';
import { sleep } from '../src/util/misc.js';
import { maskTypedText, registerTypedValue, setRevealTypedData, setTestData } from '../src/util/pii.js';

/* ---------- Sito di prova: il comportamento si decide prima di ogni sessione ---------- */

type Mode = 'banner' | 'senza-banner' | 'bloccato' | 'irraggiungibile' | 'sospeso';
let mode: Mode = 'senza-banner';
/** Risposte trattenute in modo "sospeso": l'audit resta in attesa finché non si liberano. */
const held: ServerResponse[] = [];
let site: Server;
let port = 0;

const BANNER = `<div id="cookie-banner" role="dialog" aria-label="Cookie" style="position:fixed;left:0;right:0;bottom:0;background:#fff;border:1px solid #333;padding:30px;z-index:9999">
<p>Usiamo cookie tecnici e, con il tuo consenso, cookie di profilazione di terze parti.</p>
<button onclick="this.parentNode.remove()">Rifiuta tutti</button> <button onclick="this.parentNode.remove()">Accetta tutti</button></div>`;

before(async () => {
  site = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path !== '/') {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return void res.end('non trovato');
    }
    if (mode === 'irraggiungibile') return void req.socket.destroy();
    if (mode === 'sospeso') return void held.push(res);
    if (mode === 'bloccato') {
      res.writeHead(403, { 'content-type': 'text/html; charset=utf-8', 'cf-mitigated': 'challenge' });
      return void res.end('<!doctype html><title>Verifica</title><p>Verifica in corso</p>');
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(`<!doctype html><html lang="it"><head><title>Sito di prova</title></head><body><h1>Sito di prova</h1><p>Contenuto.</p>${mode === 'banner' ? BANNER : ''}</body></html>`);
  });
  await new Promise<void>((ok) => site.listen(0, '127.0.0.1', ok));
  port = (site.address() as AddressInfo).port;
});

after(async () => {
  setTestData([]);
  setRevealTypedData(false);
  for (const r of held) r.destroy();
  site.closeAllConnections();
  await new Promise<void>((ok) => site.close(() => ok()));
});

const siteUrl = (host: string) => `http://${host}:${port}/`;
const baseConfig = (extra: Record<string, unknown> = {}) => ({
  cliente: 'Cliente di prova',
  browser: { hostResolverRules: 'MAP * 127.0.0.1', verificaUscita: 'no' },
  protocollo: { attesaDopoCaricamento: 100, attesaDopoScroll: 100, attesaDopoScelta: 200, pausaTraSessioni: 0, timeoutNavigazione: 15000 },
  campionamento: { maxPagine: 1, esplorazione: { sePaginaMeno: 0 } },
  report: { pdf: false },
  siti: [{ url: siteUrl('uno.test'), sitemap: false, seguiLink: false, banner: { attesa: 500 } }],
  ...extra,
});

type Dati = { sessions: SessionResult[]; sessioniScartate: SessionResult[] };
/** Audit vero in cui ogni sessione trova il sito nel modo indicato da `script` (dal suo id, scritto nel registro). */
async function scripted(scenari: Record<string, unknown>, script: (id: string) => Mode): Promise<{ result: RunResult; dati: Dati; ids: string[]; log: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), 'scookie-ripetute-'));
  const file = join(dir, 'config.yaml');
  writeFileSync(file, stringify(baseConfig({ output: join(dir, 'runs'), scenari: { pagineDopoScelta: 1, ...scenari } })));
  const ids: string[] = [];
  const log: string[] = [];
  mode = 'senza-banner';
  const result = await runAudit(loadConfig(file), {
    log: (m) => {
      log.push(m);
      const id = /^ {2}(S\d{3}_\S+) \(\d+ pagine\)…$/.exec(m)?.[1];
      if (!id) return;
      ids.push(id);
      mode = script(id);
    },
  });
  return { result, ids, log, dati: JSON.parse(readFileSync(join(result.runDir, 'dati.json'), 'utf8')) as Dati };
}

/* ---------- Ripetizioni non riuscite ---------- */

for (const bad of ['bloccato', 'irraggiungibile'] as const) {
  test(`banner assente, ripetizione con sito ${bad}: resta la prima sessione, la ripetizione va tra le scartate`, async () => {
    const { result, dati, ids } = await scripted({ attivi: ['nessuna-azione', 'accetta'], ripetizioni: 2, saltaSenzaBanner: false }, (id) =>
      id.endsWith('_ripetuta') ? bad : id.includes('_accetta') ? 'banner' : 'senza-banner',
    );
    const firsts = dati.sessions.filter((s) => s.scenario === 'nessuna-azione');
    assert.equal(firsts.length, 2);
    assert.ok(firsts.every((s) => !s.blocked && !s.unreachable && !s.retryOf && !s.id.endsWith('_ripetuta')), firsts.map((s) => s.id).join(', '));
    // una ripetizione fallita non si insiste sul sito: le altre sessioni senza banner non si ripetono
    assert.equal(ids.filter((id) => id.endsWith('_ripetuta')).length, 1);
    assert.deepEqual(dati.sessioniScartate.map((s) => s.id), [`${firsts[0].id}_ripetuta`]);
    const retry = dati.sessioniScartate[0];
    assert.ok(bad === 'bloccato' ? retry.blocked : retry.unreachable);
    assert.equal(retry.retryOf, undefined, 'non sostituisce la prima');
    assert.match(retry.errors[0], new RegExp(`^Ripetizione di ${firsts[0].id} .*non riuscita: resta la prima sessione`));
    // il tentativo fallito si legge anche nel rapporto, tra le anomalie della sessione rimasta
    const html = readFileSync(join(result.runDir, 'report.html'), 'utf8');
    assert.ok(html.includes(`la ripetizione ${retry.id} non è riuscita (${bad === 'bloccato' ? 'accesso bloccato da Cloudflare' : 'sito non raggiungibile'})`));
    // le osservazioni della prima sessione entrano nelle regole, la ripetizione fallita no
    assert.ok(result.findings.some((f) => f.ruleId === 'banner-intermittente'));
    assert.ok(!result.findings.some((f) => f.ruleId === 'accesso-bloccato'));
  });
}

test('banner assente, ripetizione riuscita: sostituisce la prima, come prima', async () => {
  const { dati } = await scripted({ attivi: ['nessuna-azione', 'accetta'], saltaSenzaBanner: false }, (id) => (id.endsWith('_ripetuta') || id.includes('_accetta') ? 'banner' : 'senza-banner'));
  const s = dati.sessions.find((x) => x.scenario === 'nessuna-azione')!;
  assert.ok(s.id.endsWith('_ripetuta') && s.interaction.bannerVisibleBefore);
  assert.deepEqual(dati.sessioniScartate.map((x) => x.id), [s.retryOf]);
});

test('sessione di conferma non riuscita: non passa per "nessun banner" e va tra le scartate', async () => {
  const { dati, ids, result } = await scripted({ attivi: ['nessuna-azione', 'accetta'] }, (id) => (id.endsWith('_conferma') ? 'irraggiungibile' : 'senza-banner'));
  const confirm = ids.find((id) => id.endsWith('_conferma'));
  assert.ok(confirm);
  assert.ok(!dati.sessions.some((s) => s.id === confirm));
  const s = dati.sessioniScartate.find((x) => x.id === confirm)!;
  assert.ok(s.unreachable);
  assert.match(s.errors[0], /non riuscita/);
  assert.doesNotMatch(s.errors[0], /nessun banner, come nella prima/);
  assert.ok(readFileSync(join(result.runDir, 'report.html'), 'utf8').includes(`la sessione di conferma ${confirm} non è riuscita (sito non raggiungibile)`));
});

test('id delle ripetizioni: mai lo stesso di una ripetizione già fatta, anche se non riuscita', () => {
  assert.equal(retryId('S001_x', ['S001_x', 'S002_x_ripetuta']), 'S001_x_ripetuta');
  assert.equal(retryId('S001_x', ['S001_x', 'S001_x_ripetuta']), 'S001_x_ripetuta2');
  assert.equal(retryId('S001_x', ['S001_x_ripetuta', 'S001_x_ripetuta2']), 'S001_x_ripetuta3');
});

/* ---------- Rilevazioni costruite a mano: impronta, siti eseguiti ---------- */

const FAKE_CONFIG = stringify({
  cliente: 'Cliente di prova',
  report: { pdf: false },
  siti: [{ url: 'https://uno.test/' }, { url: 'https://due.test/', cookiePolicy: 'https://policy.test/cookie' }],
});
const discoveryOf = (url: string) => ({ site: new URL(url).origin, sitemapUrls: [], found: 1, byType: {}, sample: [], notes: [] });
const EXIT = { verified: false, ip: null, country: null, declared: 'IT', source: '', matches: true, inEu: null, note: 'n' };

/** Cartella con la sola raccolta (come dopo un errore nella fase finale) e qualche prova. */
function collectedRun(root: string, name: string, extra: Record<string, unknown> = {}): string {
  const dir = join(root, name);
  mkdirSync(join(dir, 'evidenze', 'sotto'), { recursive: true });
  writeFileSync(join(dir, 'evidenze', 'prova.txt'), 'prova uno');
  writeFileSync(join(dir, 'evidenze', 'sotto', 'prova.txt'), 'prova due');
  writeFileSync(
    join(dir, 'raccolta.json'),
    JSON.stringify({ configurazione: { file: 'prova.yaml', contenuto: FAKE_CONFIG }, startedAt: '2026-12-07T10:00:00.000Z', endedAt: '2026-12-07T10:30:00.000Z', userAgent: 'ua', browserVersion: 'b', exit: EXIT, discovery: [], sessions: [], discarded: [], declared: [], ...extra }),
  );
  return dir;
}
const readJson = <T>(dir: string, file: string) => JSON.parse(readFileSync(join(dir, file), 'utf8')) as T;
type Manifest = { sitiEseguiti: string[]; configurazione: { contenuto: string; sha256: string }; file: { path: string; sha256: string }[]; improntaProve: { sha256: string; file: number; calcolo: string } };
const siteRow = (html: string) => /<tr><td>Siti<\/td><td>([^<]*)<\/td>/.exec(html)?.[1];

test('impronta delle prove: uguale a quella ricalcolata dal manifest e dalla regola scritta, su ogni sistema', async () => {
  const dir = collectedRun(mkdtempSync(join(tmpdir(), 'scookie-impronta-')), 'run');
  await regenerateRun(dir, { pdf: false, log: () => {} });
  const m = readJson<Manifest>(dir, 'manifest.json');
  const paths = m.file.map((f) => f.path);
  assert.ok(paths.includes('evidenze/sotto/prova.txt') && paths.every((p) => !p.includes('\\')));
  assert.equal(new Set(paths).size, paths.length, 'ogni file una volta sola');
  assert.deepEqual({ sha256: m.improntaProve.sha256, files: m.improntaProve.file }, evidenceFingerprint(m.file));
  // ricalcolo indipendente, dai file e dalla regola scritta nel manifest
  const excluded = /^(report.*\.(html|pdf)|manifest\.json(\.sha256)?|revisione\.csv|revisione-applicata\.json)$/;
  const lines = paths
    .filter((p) => !excluded.test(p))
    .sort()
    .map((p) => `${p}  ${createHash('sha256').update(readFileSync(join(dir, p))).digest('hex')}\n`);
  assert.equal(m.improntaProve.file, lines.length);
  assert.equal(m.improntaProve.sha256, createHash('sha256').update(lines.join('')).digest('hex'));
});

test('rapporto rivisto di una rilevazione con l\'impronta sbagliata (Windows, versioni precedenti): porta quella verificabile', async () => {
  const dir = collectedRun(mkdtempSync(join(tmpdir(), 'scookie-impronta-')), 'run');
  await regenerateRun(dir, { pdf: false, log: () => {} });
  const m = readJson<Manifest>(dir, 'manifest.json');
  const good = m.improntaProve.sha256;
  const wrong = 'ab'.repeat(32);
  const html = async (improntaProve: object) => {
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...m, improntaProve }));
    return readFileSync((await applyReview(dir, { pdf: false })).html, 'utf8');
  };
  const fixed = await html({ ...m.improntaProve, sha256: wrong, file: 99 });
  // la differenza dal manifest e dal rapporto originale è spiegata, non lasciata al lettore
  assert.match(fixed, new RegExp(`<strong>Impronta delle prove</strong>[^:]*: <code>${good}</code>`));
  assert.ok(fixed.includes(`Il campo improntaProve del manifest e il rapporto originale ne riportano un&#39;altra (${wrong})`));
  // manifest corretto: nessuna nota
  assert.doesNotMatch(await html(m.improntaProve), /ne riportano un/);
  // calcolata con un'altra regola: non si può ricalcolare, resta quella del manifest
  assert.ok((await html({ ...m.improntaProve, sha256: wrong, calcolo: 'altra regola' })).includes(wrong));
});

test('rigenerazione di un audit su una parte dei siti: solo i siti eseguiti, configurazione originale intatta', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scookie-siti-'));
  const uno = 'https://uno.test/';
  const due = 'https://due.test/';
  const cases: [string, Record<string, unknown>, string[]][] = [
    ['campo', { sitiEseguiti: [uno], discovery: [discoveryOf(uno)] }, [uno]],
    // rilevazioni precedenti, senza il campo: valgono i siti della scoperta
    ['scoperta', { discovery: [discoveryOf(uno)] }, [uno]],
    ['tutti', { discovery: [discoveryOf(uno), discoveryOf(due)] }, [uno, due]],
    // nessuna indicazione utilizzabile: tutta la configurazione, come prima
    ['ignoto', {}, [uno, due]],
    ['estraneo', { sitiEseguiti: ['https://altro.test/'] }, [uno, due]],
  ];
  for (const [name, extra, expected] of cases) {
    const dir = collectedRun(root, name, extra);
    const r = await regenerateRun(dir, { pdf: false, log: () => {} });
    const m = readJson<Manifest>(dir, 'manifest.json');
    assert.deepEqual(m.sitiEseguiti, expected, name);
    assert.deepEqual(readJson<{ siti: string[] }>(dir, 'riepilogo.json').siti, expected, name);
    assert.equal(siteRow(readFileSync(join(dir, 'report.html'), 'utf8')), expected.join(', '), name);
    // regola che scorre i siti della configurazione (cookie policy su un altro host)
    assert.equal(r.findings.some((f) => /due\.test/.test(f.site)), expected.includes(due), name);
    assert.equal(m.configurazione.contenuto, FAKE_CONFIG);
    assert.equal(m.configurazione.sha256, createHash('sha256').update(FAKE_CONFIG).digest('hex'));
    const { html } = await applyReview(dir, { pdf: false });
    assert.equal(siteRow(readFileSync(html, 'utf8')), expected.join(', '), `${name}, rapporto rivisto`);
  }
});

test('audit su una parte dei siti: i siti eseguiti sono nella raccolta e restano dopo la rigenerazione', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scookie-parziale-'));
  const file = join(dir, 'config.yaml');
  const opts = { sitemap: false, seguiLink: false, banner: { attesa: 300 } };
  const [uno, due] = [siteUrl('uno.test'), siteUrl('due.test')];
  writeFileSync(file, stringify(baseConfig({ output: join(dir, 'runs'), scenari: { attivi: ['nessuna-azione'] }, siti: [{ url: uno, ...opts }, { url: due, ...opts }] })));
  mode = 'senza-banner';
  const r = await runAudit(loadConfig(file), { onlySites: [uno], log: () => {} });
  const collected = loadCollected(r.runDir);
  assert.deepEqual(collected.sitiEseguiti, [uno]);
  assert.equal(collected.configurazione.contenuto, readFileSync(file, 'utf8'));
  const m = readJson<Manifest>(r.runDir, 'manifest.json');
  assert.deepEqual({ sha256: m.improntaProve.sha256, files: m.improntaProve.file }, evidenceFingerprint(m.file));
  const again = await regenerateRun(r.runDir, { copy: true, pdf: false, log: () => {} });
  assert.deepEqual(readJson<Manifest>(again.runDir, 'manifest.json').sitiEseguiti, [uno]);
  assert.equal(siteRow(readFileSync(join(again.runDir, 'report.html'), 'utf8')), uno);
});

/* ---------- Revisione e lavoro in corso ---------- */

test('interfaccia: la revisione non si applica durante un audit, e un audit non parte durante una revisione', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scookie-ui-revisione-'));
  const [clientsDir, runsDir] = [join(root, 'clienti'), join(root, 'runs')];
  mkdirSync(clientsDir);
  mkdirSync(runsDir);
  // configurazione della rilevazione da rivedere: mostra in chiaro i dati digitati, a differenza dell'audit in corso
  const reviewed = collectedRun(runsDir, '2026-12-07_1000_cliente-rivisto', {
    configurazione: {
      file: 'rivisto.yaml',
      contenuto: stringify({ cliente: 'Cliente rivisto', report: { mostraDatiDigitati: true }, datiDiProva: [{ tipo: 'targa', valore: 'ZZ999ZZ' }], siti: [{ url: 'https://due.test/', cookiePolicy: 'https://policy.test/cookie' }] }),
    },
  });
  const name = '2026-12-07_1000_cliente-rivisto';
  await regenerateRun(reviewed, { pdf: false, log: () => {} });
  const [row] = readReviewRows(reviewed);
  assert.ok(row, 'almeno una scheda da rivedere');
  const pending = '2026-12-07_1100_da-generare';
  collectedRun(runsDir, pending, { configurazione: { file: 'p.yaml', contenuto: FAKE_CONFIG.replace('pdf: false', 'pdf: true') } });
  writeFileSync(join(clientsDir, 'prova.yaml'), stringify(baseConfig()));

  // tempo di attesa dell'arresto azzerato: un lavoro che non risponde subito è "interrotto" ma ancora in esecuzione
  let quits = 0;
  const ui = await startUi({ clientsDir, runsDir, port: 0, log: () => {}, stopGraceMs: 0, onQuit: () => quits++ });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(ui.url);
    const cookie = (await page.context().cookies()).find((c) => c.name === 'scookie')!;
    const call = async (path: string, body?: unknown) => {
      const r = await fetch(new URL(path, ui.url), { method: body ? 'POST' : 'GET', headers: { 'x-scookie': '1', cookie: `scookie=${cookie.value}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: r.status, body: (await r.json()) as { errore?: string; status?: string; attivo?: boolean } | null };
    };
    const review = () => call('/api/revisione', { esecuzione: name });
    const draft = (nota: string) => call(`/api/revisione/${name}`, { righe: [{ chiave: row.chiave, esito: 'confermato', nota }] });
    const until = async (what: string, ok: () => Promise<boolean> | boolean) => {
      for (let k = 0; k < 600; k++) {
        if (await ok()) return;
        await sleep(50);
      }
      assert.fail(`attesa scaduta: ${what}`);
    };
    const idle = () => until('lavoro fermo', async () => !(await call('/api/lavoro')).body?.attivo);

    // 1. audit in corso, fermo in attesa del sito
    mode = 'sospeso';
    assert.equal((await call('/api/avvia', { file: 'prova.yaml' })).status, 202);
    await until('audit in attesa del sito', () => held.length > 0);
    registerTypedValue('AB123CD', 'targa');
    const refused = await review();
    assert.equal(refused.status, 409);
    assert.match(refused.body?.errore ?? '', /in corso/);
    assert.ok(!existsSync(join(reviewed, 'report-rivisto.html')));
    assert.equal(maskTypedText('targa AB123CD'), 'targa [targa digitato]', 'lo stato dell\'audit in corso è intatto');
    // la bozza si salva comunque
    assert.equal((await draft('bozza durante l\'audit')).status, 200);
    assert.equal(readReviewRows(reviewed)[0].nota, 'bozza durante l\'audit');

    // 2. stessa cosa nella pagina: pulsanti disattivati con il motivo, bozza attiva
    await page.click('#tab-esecuzioni');
    const card = page.locator(`#runs button[data-revisione="${name}"]`);
    await page.waitForFunction((n) => (document.querySelector(`#runs button[data-revisione="${n}"]`) as HTMLButtonElement | null)?.disabled === true, name);
    assert.match((await card.getAttribute('title')) ?? '', /in corso/);
    await page.click(`#runs [data-open-run="${name}"]`);
    await page.waitForFunction(() => (document.querySelector('#rev-apply') as HTMLButtonElement).disabled);
    assert.match((await page.getAttribute('#rev-apply', 'title')) ?? '', /in corso/);
    assert.equal(await page.isDisabled('#rev-save'), false);
    await page.uncheck('#rev-only-open'); // la scheda ha già un esito: il filtro la nasconde
    await page.locator('.rev-nota').first().fill('bozza dalla pagina');
    await page.click('#rev-save');
    await page.waitForSelector('text=Bozza della revisione salvata.');
    assert.equal(readReviewRows(reviewed)[0].nota, 'bozza dalla pagina');
    assert.equal(await page.isDisabled('#rev-apply'), true, 'il salvataggio non riattiva il pulsante');

    assert.equal((await call('/api/interrompi', {})).status, 202);
    await idle();
    for (const r of held.splice(0)) r.destroy();
    await page.waitForFunction(() => !(document.querySelector('#rev-apply') as HTMLButtonElement).disabled, undefined, { timeout: 15000 });
    assert.equal(await page.getAttribute('#rev-apply', 'title'), '');

    // 3. lavoro dato per interrotto ma ancora in esecuzione (la rigenerazione non si ferma durante il PDF)
    assert.equal((await call('/api/rigenera', { esecuzione: pending })).status, 202);
    assert.equal((await call('/api/interrompi', {})).status, 202);
    await until('lavoro dato per fermo', async () => (await call('/api/lavoro')).body?.status === 'interrotto');
    assert.equal((await call('/api/lavoro')).body?.attivo, true);
    assert.equal((await review()).status, 409);
    await idle();

    // 4. revisione in corso (il PDF richiede tempo): nessun lavoro parte, nessuna seconda revisione
    const running = review();
    await until('revisione in corso', () => existsSync(join(reviewed, 'report-rivisto.html')));
    const before = readdirSync(runsDir).length;
    for (const [path, body] of [['/api/avvia', { file: 'prova.yaml' }], ['/api/rigenera', { esecuzione: pending, copia: true }], ['/api/scopri', { file: 'prova.yaml' }], ['/api/revisione', { esecuzione: name }], ['/api/esci', {}]] as const) {
      const r = await call(path, body);
      assert.equal(r.status, 409, path);
      assert.match(r.body?.errore ?? '', /rapporto rivisto/, path);
    }
    assert.equal(readdirSync(runsDir).length, before);
    assert.equal((await running).status, 200);
    assert.equal(quits, 0);

    // 5. una revisione non riuscita non blocca i lavori successivi
    writeFileSync(join(reviewed, 'dati.json'), '{');
    assert.equal((await review()).status, 422);
    mode = 'senza-banner';
    assert.equal((await call('/api/scopri', { file: 'prova.yaml' })).status, 202);
    await idle();
  } finally {
    await browser.close();
    (ui.server as Server).closeAllConnections();
    await ui.close();
  }
});
