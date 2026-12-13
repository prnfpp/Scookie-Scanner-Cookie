import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clientText } from '../src/report/html.js';
import { lintTone } from '../src/report/controlli.js';
import { NOT_IN_FINGERPRINT } from '../src/report/impronta.js';
import { summaryItems } from '../src/report/summary.js';
import type { Finding } from '../src/types.js';

// Rapporto consegnabile senza ritocchi a mano: niente nomi interni, fatti con la stessa causa riuniti, impronta coerente.

test('clientText: i nomi interni dei metodi diventano descrizioni', () => {
  const t = clientText('adattatore:onetrust (API) · adattatore:onetrust · euristica: «Rifiuta» · elenco curato Scookie');
  assert.doesNotMatch(t, /adattatore:|euristica:|Scookie/);
  assert.match(t, /API di OneTrust/);
  assert.match(t, /comandi del banner OneTrust/);
  assert.match(t, /riconoscimento dei testi: «Rifiuta»/);
  assert.match(t, /elenco di domini curato/);
});

test('impronta: ogni report*.html e report*.pdf resta fuori, come dice la regola', () => {
  for (const p of ['report.html', 'report-rivisto.pdf', 'report-consegna.html', 'report-rivisto-interattivo.html']) assert.match(p, NOT_IN_FINGERPRINT);
  for (const p of ['dati.json', 'evidenze/report.html', 'LEGGIMI-CONSEGNA.txt']) assert.doesNotMatch(p, NOT_IN_FINGERPRINT);
});

test('tono: il testo citato dal sito tra «» non conta', () => {
  assert.equal(lintTone('Il sito descrive la categoria così: «cookie che devono essere sempre attivi».').length, 0);
  assert.ok(lintTone('Si consiglia di rimuovere il cookie.').length > 0);
});

const f = (id: string, over: Partial<Finding>): Finding =>
  ({ id, ruleId: 'attivazione-dopo-rifiuto', ruleTitle: '', severity: 'alta', site: 'https://www.x.test', scenario: 'rifiuta', pageUrl: null, description: 'x (marketing)', details: [], evidence: [], norms: [], sites: ['https://www.x.test'], ...over }) as Finding;

test('fatti visti in 1 ripetizione su 3: un punto solo, al massimo priorità media', () => {
  const rare = { seen: 1, of: 3 };
  const items = summaryItems([
    f('R-001', { headline: 'Google riceve un aggiornamento del consenso a "concesso" prima di qualsiasi scelta', ruleId: 'consent-mode-predefinito-concesso', scenario: 'nessuna-azione', repeats: rare }),
    // consenso concesso dopo il rifiuto visto una volta: va con gli altri, non in un punto ad alta priorità
    f('R-003', { headline: 'Google riceve "consenso pubblicitario concesso" dopo il rifiuto', ruleId: 'consenso-concesso-dopo-rifiuto', repeats: rare }),
    f('R-002', { headline: 'Google scrive identificativi prima della scelta', ruleId: 'cookie-prima-del-consenso', scenario: 'nessuna-azione', evidenceLevel: 'identificativo', subjects: ['Google'], repeats: rare }),
  ]);
  const one = items.filter((i) => i.findings.some((x) => ['R-001', 'R-002', 'R-003'].includes(x.id)));
  assert.equal(one.length, 1);
  assert.equal(one[0].findings.length, 3);
  assert.equal(one[0].severity, 'media');
  assert.equal(one[0].title, 'Solo in 1 ripetizione su 3, prima della scelta e dopo il rifiuto: Google riceve segnali di consenso "concesso"; identificativi e dati inviati a Google');
});

test('dati dei moduli: il titolo distingue chi li riceve dopo il rifiuto e chi solo dopo l\'accettazione', () => {
  const pii = (id: string, who: string, headline: string) => f(id, { ruleId: 'dati-personali-a-terzi', subjects: [who], headline });
  const [it] = summaryItems([
    pii('R-001', 'Google Ads', 'Dati del modulo a Google Ads, anche dopo il rifiuto'),
    pii('R-002', 'Dynatrace', 'Dati del modulo a Dynatrace'),
  ]);
  assert.match(it.title, /a Google Ads anche dopo il rifiuto; a Dynatrace dopo l'accettazione/);
});

test('note di revisione: di lavoro, salvo il testo dopo «Nel rapporto:»; il motivo di un\'esclusione sempre', async () => {
  const { publicNote } = await import('../src/report/html.js');
  assert.equal(publicNote('Da verificare con reparto marketing che sia così.'), '');
  assert.equal(publicNote('controllato sul HAR. Nel rapporto: verificato sul file di traffico della sessione S086.'), 'verificato sul file di traffico della sessione S086.');
  assert.equal(publicNote('richiesta di un altro dominio', true), 'richiesta di un altro dominio');
  assert.equal(publicNote('Ripetuto in 3 ripetizioni su 3, senza cautele sulla prova.', true), '');
});

test('scelta non riuscita: la sessione non porta prove di «prima della scelta» e l\'aggiornamento a concesso è segnalato', async () => {
  const { setAsideFailedAttempts } = await import('../src/report/tentativi.js');
  const req = { phase: 'prima', consentParams: { gcd: '13r3r3r2r5l1' }, url: 'https://www.google.com/ccm/collect', host: 'www.google.com' };
  const s = (id: string, scenario: string, outcome: string, banner = true) =>
    ({ id, scenario, interaction: { outcome, bannerVisibleBefore: banner }, cookies: [{ name: '_ga', phase: 'prima' }], storage: [], requests: [req] }) as never;
  const { sessions, notes } = setAsideFailedAttempts([s('S001', 'nessuna-azione', 'non-applicabile'), s('S018', 'personalizza', 'non-trovato'), s('S019', 'chiudi', 'non-trovato', false)]);
  const [a, b, c] = sessions as unknown as { cookies: { phase: string }[]; requests: { phase: string }[] }[];
  assert.equal(a.cookies[0].phase, 'prima');
  assert.equal(b.cookies[0].phase, 'dopo');
  assert.equal(b.requests[0].phase, 'dopo');
  // banner mai comparso: nessun tentativo, la visita resta come quella senza azione
  assert.equal(c.cookies[0].phase, 'prima');
  assert.equal(notes.length, 1);
  assert.match(notes[0], /^S018 \(personalizza, scelta non riuscita\): Google riceve un aggiornamento del consenso a "concesso"/);
});
