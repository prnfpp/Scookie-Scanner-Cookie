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

test('tono: il testo citato dal sito non conta', () => {
  assert.equal(lintTone('Il sito descrive la categoria così: «cookie che devono essere sempre attivi».').length, 0);
  assert.equal(lintTone('La categoria "Strettamente necessari" dice: “devono restare attivi”.').length, 0);
  assert.ok(lintTone('Si consiglia di rimuovere il cookie.').length > 0);
});

const f = (id: string, over: Partial<Finding>): Finding =>
  ({ id, ruleId: 'attivazione-dopo-rifiuto', ruleTitle: '', severity: 'alta', site: 'https://www.x.test', scenario: 'rifiuta', pageUrl: null, description: 'x (marketing)', details: [], evidence: [], norms: [], sites: ['https://www.x.test'], ...over }) as Finding;

test('fatti visti in 1 ripetizione su 3: un punto solo, al massimo priorità media', () => {
  const rare = { seen: 1, of: 3 };
  const items = summaryItems([
    f('R-001', { headline: 'Google riceve un consenso concesso prima della scelta', ruleId: 'consent-mode-aggiornato', repeats: rare }),
    f('R-002', { headline: 'Google scrive identificativi prima della scelta', ruleId: 'cookie-prima-del-consenso', scenario: 'nessuna-azione', evidenceLevel: 'identificativo', subjects: ['Google'], repeats: rare }),
  ]);
  const one = items.filter((i) => i.findings.some((x) => x.id === 'R-001' || x.id === 'R-002'));
  assert.equal(one.length, 1);
  assert.equal(one[0].severity, 'media');
  assert.match(one[0].title, /^In 1 ripetizione su 3: .*da confermare$/);
});

test('dati dei moduli: il titolo distingue chi li riceve dopo il rifiuto e chi solo dopo l\'accettazione', () => {
  const pii = (id: string, who: string, headline: string) => f(id, { ruleId: 'dati-personali-a-terzi', subjects: [who], headline });
  const [it] = summaryItems([
    pii('R-001', 'Google Ads', 'Dati del modulo a Google Ads, anche dopo il rifiuto'),
    pii('R-002', 'Dynatrace', 'Dati del modulo a Dynatrace'),
  ]);
  assert.match(it.title, /a Google Ads anche dopo il rifiuto; a Dynatrace dopo l'accettazione/);
});
