import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeDeclared } from '../src/report/attribution.js';
import { dataDiProvaCell } from '../src/report/html.js';
import { sottodominiDisomogenei } from '../src/rules/regole/banner-e-sottodomini.js';
import type { DeclaredItem, DeclaredSet } from '../src/types.js';
import { registerTypedEntry, registerTypedValue, scrubTypedValues, setRevealTypedData, setTestData } from '../src/util/pii.js';

const item = (name: string, domain: string, declaredCategory: string, category: DeclaredItem['category'] = 'marketing', alwaysActive = false): DeclaredItem => ({
  kind: 'cookie',
  name,
  domain,
  declaredCategory,
  category,
  alwaysActive,
  source: 'x',
});

test('errata: i valori digitati non compaiono nella riga "Dati di prova", nemmeno mascherati', () => {
  const html = dataDiProvaCell([{ tipo: 'targa', valore: 'AA123BB' }], [{ tipo: 'nome', valore: 'Fi•••po', etichetta: 'nome' }], true, false);
  assert.doesNotMatch(html, /Fi•••po|operatore ha digitato|non dichiarati tra i dati di prova/);
  assert.match(html, /AA123BB/);
  assert.match(html, /segnaposto/);
});

test('errata: la copia per la consegna toglie i valori digitati in ogni forma, anche con mostraDatiDigitati', () => {
  setTestData([]);
  setRevealTypedData(true);
  registerTypedValue('GA1997', 'input[name="targa"]');
  registerTypedEntry({ tipo: 'nome', valore: 'Filippa', etichetta: 'nome' });
  const b64 = Buffer.from('GA1997-ZZZ').toString('base64');
  const text = `targa=GA1997&t2=ga1997 nome=Filippa n2=Filippa%20 u=https://x.test/moto/GA1997/ ${b64}`;
  const clean = scrubTypedValues(text);
  assert.doesNotMatch(clean, /GA1997|Filippa/i);
  assert.match(clean, /\[targa digitato\]/);
  assert.match(clean, /\[nome digitato\]/);
  // le parole che contengono il nome non si toccano
  assert.equal(scrubTypedValues('Filippanti'), 'Filippanti');
  setTestData([]);
  setRevealTypedData(false);
});

test('errata: elenco OneTrust con voci doppie e colonna "Tipo" (Prima parte / Terze parti) letta come categoria', () => {
  const cmp: DeclaredSet = {
    site: 'https://www.x.test',
    source: 'CMP OneTrust',
    items: [item('_hjSession_xxxxxx', 'app.x.test', 'Cookie di profilazione'), item('_hjSession_xxxxxx', 'app.x.test', 'Cookie di profilazione'), item('_ga', 'x.test', 'Cookie tecnici e analitici', 'tecnico', true)],
  };
  const policy: DeclaredSet = {
    site: 'https://careers.x.test',
    source: 'cookie policy (https://www.x.test/cookie-policy/)',
    items: [item('_hjSession_xxxxxx', 'app.x.test', 'Prima parte', 'sconosciuta'), item('altro', 'y.test', 'Terze parti', 'sconosciuta')],
  };
  const [c, p] = normalizeDeclared([cmp, policy]);
  assert.equal(c.items.length, 2, 'voci identiche contano una volta');
  assert.equal(p.items[0].declaredCategory, 'Cookie di profilazione', 'categoria presa dalla stessa voce nel gestore del consenso');
  assert.equal(p.items[1].declaredCategory, 'categoria non indicata');
  assert.ok(p.items.every((i) => !/parte|parti/i.test(i.declaredCategory)));
});

test('errata: lo stesso elenco pubblicato nel gestore e nella cookie policy non è "due elenchi diversi"', () => {
  const app: DeclaredSet = { site: 'https://app.x.test', source: 'CMP OneTrust', items: [item('_hjSession_xxxxxx', 'app.x.test', 'Cookie di profilazione')] };
  const policy: DeclaredSet = { site: 'https://careers.x.test', source: 'cookie policy (https://www.x.test/cp/)', items: [item('_hjSession_xxxxxx', 'app.x.test', 'Prima parte', 'sconosciuta')] };
  const declared = normalizeDeclared([app, policy]);
  const out = sottodominiDisomogenei.evaluate({ sessions: [], declared, config: { siti: [] } } as never);
  assert.equal(out.filter((f) => /doppia-dichiarazione/.test(f.groupKey ?? '')).length, 0);
  // con una categoria diversa invece sono due dichiarazioni
  const diff: DeclaredSet = { ...policy, items: [item('_hjSession_xxxxxx', 'app.x.test', 'Cookie tecnici', 'tecnico', true)] };
  const out2 = sottodominiDisomogenei.evaluate({ sessions: [], declared: [app, diff], config: { siti: [] } } as never);
  assert.equal(out2.filter((f) => /doppia-dichiarazione/.test(f.groupKey ?? '')).length, 1);
});
