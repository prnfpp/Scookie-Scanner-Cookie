import type { TestEntry } from './pii.js';

/** Codice del cognome (consonanti, poi vocali, poi X) o del nome (con la regola delle 4 consonanti). */
function cfLetters(word: string, isName: boolean): string {
  const w = word.normalize('NFD').replace(/[^A-Za-z]/g, '').toUpperCase();
  const cons = w.replace(/[AEIOU]/g, '');
  const vow = w.replace(/[^AEIOU]/g, '');
  if (isName && cons.length >= 4) return cons[0] + cons[2] + cons[3];
  return (cons + vow + 'XXX').slice(0, 3);
}

const ODD = [1, 0, 5, 7, 9, 13, 15, 17, 19, 21, 2, 4, 18, 20, 11, 3, 6, 8, 12, 14, 16, 10, 22, 25, 24, 23];

/** Codice fiscale (con carattere di controllo) per nome, cognome, data di nascita (aaaa-mm-gg), sesso e codice catastale. */
export function codiceFiscale(cognome: string, nome: string, nascita: string, sesso: 'M' | 'F', catastale: string): string {
  const [y, m, d] = nascita.split('-').map(Number);
  const base =
    cfLetters(cognome, false) + cfLetters(nome, true) + String(y % 100).padStart(2, '0') + 'ABCDEHLMPRST'[m - 1] + String(sesso === 'F' ? d + 40 : d).padStart(2, '0') + catastale.toUpperCase();
  let sum = 0;
  [...base].forEach((ch, i) => {
    const idx = /\d/.test(ch) ? Number(ch) : ch.charCodeAt(0) - 65;
    sum += i % 2 === 0 ? ODD[idx] : idx;
  });
  return base + String.fromCharCode(65 + (sum % 26));
}

/**
 * Nome e cognome sono inventati e rari (non compaiono nelle pagine ordinarie dei siti, dove una parola comune come
 * "Mario" farebbe scattare falsi riconoscimenti di dati personali nelle richieste degli strumenti di statistica).
 * Identità di prova fittizia predefinita, per le navigazioni manuali quando la configurazione non dichiara dati di
 * prova: i valori sono inventati (indirizzo di un dominio riservato agli esempi, targa e data di fantasia) e il codice
 * fiscale è calcolato in modo coerente, così il sito lo accetta. Nessun dato di una persona reale.
 */
export function identitaDiProva(): TestEntry[] {
  return [
    { tipo: 'nome', valore: 'Ermete', etichetta: 'nome' },
    { tipo: 'nome', valore: 'Valdambrini', etichetta: 'cognome' },
    { tipo: 'data', valore: '01/01/1980', etichetta: 'data di nascita' },
    { tipo: 'codice fiscale', valore: codiceFiscale('Valdambrini', 'Ermete', '1980-01-01', 'M', 'H501') },
    { tipo: 'targa', valore: 'AA123BB' },
    { tipo: 'email', valore: 'ermete.valdambrini@example.org' },
  ];
}
