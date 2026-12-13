import { sha256 } from '../util/misc.js';

/**
 * Impronta delle prove: un'unica impronta SHA-256 che copre tutti i file della rilevazione tranne i rapporti e i file
 * che li riguardano. Serve perché il PDF porta in copertina un'impronta verificabile, ma il manifest (che elenca anche
 * l'impronta del PDF) non può essere impronta di sé stesso dentro il PDF.
 *
 * Calcolo: righe «percorso␣␣sha256», una per file, ordinate per percorso, ciascuna terminata da a capo; SHA-256 del testo.
 */
export const FINGERPRINT_RULE =
  'SHA-256 dell\'elenco, ordinato per percorso, delle righe «percorso␣␣sha256» di tutti i file della cartella tranne i rapporti (report*.html, report*.pdf), manifest.json, manifest.json.sha256, revisione.csv e revisione-applicata.json';

/**
 * File che non entrano nell'impronta delle prove: i rapporti e le tracce che dipendono da essa. Stessa regola del testo
 * (FINGERPRINT_RULE): ogni report*.html e report*.pdf nella cartella principale, non solo i quattro nomi che lo
 * strumento scrive oggi; i file nelle sottocartelle (evidenze/…) entrano sempre.
 */
export const NOT_IN_FINGERPRINT = /^(report[^/\\]*\.(html|pdf)|manifest\.json(\.sha256)?|revisione\.csv|revisione-applicata\.json)$/;

export function evidenceFingerprint(files: { path: string; sha256: string }[]): { sha256: string; files: number } {
  const list = files.filter((f) => !NOT_IN_FINGERPRINT.test(f.path)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { sha256: sha256(list.map((f) => `${f.path}  ${f.sha256}\n`).join('')), files: list.length };
}
