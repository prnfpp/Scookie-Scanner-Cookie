import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expandFindings } from '../src/report/parts.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { stringify } from 'yaml';
import { loadConfig } from '../src/config/load.js';
import { recordingFile, runAudit, trialOutcome, type RunResult } from '../src/run.js';
import { FIXTURES, startFixtureServer } from './fixtures/server.js';

/**
 * Percorso registrato che non si rigioca (es. un passo che dipende da qualcosa che il sito non ripropone): la prova
 * subito dopo la registrazione lo scopre, si rifà la navigazione una volta, poi le ripetizioni si fanno a mano.
 */
let srv: Awaited<ReturnType<typeof startFixtureServer>>;
let result: RunResult;
let cfgPath: string;
let drives = 0;
const logs: string[] = [];
const url = (host: string, path = '/') => `http://${host}:${srv.port}${path}`;

before(async () => {
  srv = await startFixtureServer();
  const dir = mkdtempSync(join(tmpdir(), 'scookie-prova-percorso-test-'));
  const config = {
    cliente: 'Prova del percorso',
    output: join(dir, 'runs'),
    browser: { hostResolverRules: 'MAP * 127.0.0.1', verificaUscita: 'no' },
    protocollo: { attesaDopoCaricamento: 300, attesaDopoScroll: 200, attesaDopoScelta: 800, pausaTraSessioni: 0, timeoutNavigazione: 15000 },
    scenari: { attivi: ['nessuna-azione'], ripetizioni: 2 },
    report: { pdf: false },
    trackerExtra: join(FIXTURES, 'tracker-test.yaml'),
    siti: [{ url: url('sito-a.test'), soloPagineExtra: true, navigazioneManuale: { istruzioni: 'Apri la scheda del prodotto Alfa', scenari: ['rifiuta'], maxMinuti: 2 } }],
  };
  cfgPath = join(dir, 'config.yaml');
  writeFileSync(cfgPath, stringify(config));
  result = await runAudit(loadConfig(cfgPath), {
    log: (m) => logs.push(m),
    manualDriver: async (page) => {
      drives++;
      await page.locator('#scookie-operatore').waitFor({ state: 'attached', timeout: 10000 });
      // un pulsante che c'è solo in questa visita: il clic si registra, ma nel replay l'elemento non esiste
      await page.evaluate(() => {
        const b = document.createElement('button');
        b.id = `solo-ora-${Math.random().toString(36).slice(2)}`;
        b.textContent = `Vai ${Math.random().toString(36).slice(2, 6)}`;
        b.onclick = () => (location.href = '/prodotti/alfa.html');
        document.body.prepend(b);
      });
      await page.locator('button[id^="solo-ora-"]').click();
      await page.waitForURL(/alfa\.html/);
      await page.waitForTimeout(1000);
      await page.locator('#scookie-operatore >> text=Ho finito').click();
    },
  });
});

after(async () => {
  await srv?.close();
});

test('prova del percorso non riuscita due volte: niente percorso salvato, ripetizioni fatte a mano e contate', () => {
  assert.ok(logs.filter((l) => /prova del percorso NON riuscita/.test(l)).length === 2, logs.join('\n'));
  assert.ok(logs.some((l) => /Rifai la navigazione manuale/.test(l)));
  assert.ok(logs.some((l) => /la ripetizione 2 si fa a mano, adesso \(1 × rifiuta\)/.test(l)), logs.join('\n'));
  // prima navigazione, nuova registrazione, ripetizione 2
  assert.equal(drives, 3);
  assert.ok(!existsSync(recordingFile(cfgPath, url('sito-a.test'))), 'il percorso che non si rigioca non si salva');
  const manual = result.sessions.filter((s) => s.manual && s.site.includes('sito-a.test'));
  assert.deepEqual(manual.filter((s) => s.manual!.repeated).map((s) => s.repeat).sort(), [1, 2]);
  assert.equal(manual.filter((s) => !s.manual!.repeated).length, 1, 'la nuova registrazione resta una navigazione singola');
  assert.ok(!result.sessions.some((s) => s.replay || s.id.startsWith('PROVA_')));
  // le navigazioni fatte come ripetizioni contano: il fatto dopo il rifiuto non è più «manuale singola»
  const f = expandFindings(result.findings).find((x) => x.ruleId === 'attivazione-dopo-rifiuto' && x.site.includes('sito-a.test'));
  assert.ok(f?.repeats && !f.repeats.manual && f.repeats.of === 2, JSON.stringify(f?.repeats));
});

test('percorso salvato in un audit precedente che non si rigioca più: si torna alla navigazione manuale', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scookie-prova-salvato-'));
  const site = url('sito-a.test');
  const config = {
    cliente: 'Prova del percorso salvato',
    output: join(dir, 'runs'),
    browser: { hostResolverRules: 'MAP * 127.0.0.1', verificaUscita: 'no' },
    protocollo: { attesaDopoCaricamento: 300, attesaDopoScroll: 200, attesaDopoScelta: 800, pausaTraSessioni: 0, timeoutNavigazione: 15000 },
    scenari: { attivi: ['nessuna-azione'], ripetizioni: 1 },
    report: { pdf: false },
    trackerExtra: join(FIXTURES, 'tracker-test.yaml'),
    siti: [{ url: site, soloPagineExtra: true, navigazioneManuale: { istruzioni: 'Apri la scheda del prodotto Alfa', scenari: ['rifiuta'], maxMinuti: 2 } }],
  };
  const path = join(dir, 'config.yaml');
  writeFileSync(path, stringify(config));
  const rec = recordingFile(path, site);
  mkdirSync(dirname(rec), { recursive: true });
  // percorso di un sito cambiato: il pulsante registrato non c'è più
  writeFileSync(rec, JSON.stringify({ site, start: site, savedAt: '2026-11-01T10:00:00.000Z', fromSession: 'S001', steps: [{ type: 'click', css: '#non-esiste-piu', text: 'Non esiste più', tag: 'button', url: site }] }));
  const out: string[] = [];
  let driven = 0;
  const r = await runAudit(loadConfig(path), {
    log: (m) => out.push(m),
    manualDriver: async (page) => {
      driven++;
      await page.locator('#scookie-operatore').waitFor({ state: 'attached', timeout: 10000 });
      await page.click('nav >> text=Alfa');
      await page.waitForURL(/alfa\.html/);
      await page.waitForTimeout(1000);
      await page.locator('#scookie-operatore >> text=Ho finito').click();
    },
  });
  assert.ok(out.some((l) => /il percorso salvato di sito-a\.test non si rigioca più/.test(l)), out.join('\n'));
  assert.equal(driven, 1);
  assert.ok(r.sessions.some((s) => s.manual));
  // la nuova navigazione si prova e, riuscita, sostituisce il percorso salvato
  assert.ok(out.some((l) => /Percorso registrato \(1 passi\) provato e salvato/.test(l)), out.join('\n'));
  assert.ok(r.sessions.some((s) => s.replay && s.replay.stepsDone === 1));
});

test('esito della prova: percorso completo ed entrato nel sito, altrimenti il motivo', () => {
  const replay = (o: object) => ({ errors: [], replay: { pages: ['https://app.x.test/a'], stepsDone: 3, stepsTotal: 3, seconds: 1, ...o } }) as never;
  assert.deepEqual(trialOutcome(replay({}), 'https://app.x.test/'), { ok: true });
  assert.match((trialOutcome(replay({ stoppedAt: 'passo 3 (click su "Procedi"): elemento non trovato', stopPage: { url: '', text: 'Inserisci la targa' } }), 'https://app.x.test/') as { reason: string }).reason, /passo 3.*Inserisci la targa/);
  assert.match((trialOutcome(replay({ pages: ['https://www.x.test/'] }), 'https://app.x.test/') as { reason: string }).reason, /non entra mai in app\.x\.test/);
});
