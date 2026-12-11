import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { join, relative } from 'node:path';
import { loadConfigText } from './config/load.js';
import { identitaDiProva } from './util/identita-prova.js';
import { registerTypedEntry, scrubTypedValues, setTestData, typedTestData, type TestEntry } from './util/pii.js';
import { timestampForPath } from './util/misc.js';
import { findingKey } from './report/html.js';
import { applyReview, readReview, REVIEW_FILE } from './report/review.js';
import { blockingErrors, COLLECTED_FILE, LOG_FILE, loadCollected, regenerateRun, registerTypedFromCollected, type RunResult } from './run.js';

/** File prodotti dal rapporto: nella copia si rifanno (come in "rigenera"). La revisione (revisione.csv) si tiene a parte. */
const DERIVED = /^(report|report-rivisto)(-interattivo)?\.(html|pdf)$|^(dati|riepilogo|manifest|revisione-applicata)\.json$|^manifest\.json\.sha256$|\.csv$|^confronto-.*\.html$/;
const TEXT = /\.(json|har|txt|csv|html)$/i;

export const DELIVERY_NOTE = 'LEGGIMI-CONSEGNA.txt';

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

/**
 * Copia della rilevazione da consegnare al committente: i valori digitati dall'operatore nelle navigazioni manuali e
 * non dichiarati tra i dati di prova sono tolti da raccolta, file di traffico (HAR) e dati, in ogni forma, e il
 * rapporto è rigenerato con un manifest nuovo. La rilevazione originale resta intatta, con le sue impronte.
 * Gli screenshot non si possono ripulire: quelli delle navigazioni manuali e dei percorsi registrati sono elencati
 * nel file LEGGIMI-CONSEGNA.txt, da controllare a vista prima dell'invio.
 */
export async function deliverRun(runDir: string, o: { pdf?: boolean; log?: (m: string) => void } = {}): Promise<RunResult & { scrubbed: number; screenshots: string[] }> {
  const log = o.log ?? ((m: string) => console.log(m));
  const src = runDir.replace(/[\\/]+$/, '');
  const collected = loadCollected(src);
  const loaded = loadConfigText(collected.configurazione.contenuto, collected.configurazione.file);
  setTestData(collected.identitaPredefinita ? identitaDiProva() : loaded.config.datiDiProva);
  registerTypedFromCollected(collected);
  // valori registrati nella rilevazione originale (dati.json), anche quelli ricavati da regole di allora
  if (existsSync(join(src, 'dati.json'))) {
    try {
      const d = JSON.parse(readFileSync(join(src, 'dati.json'), 'utf8')) as { datiDigitati?: TestEntry[] };
      for (const e of d.datiDigitati ?? []) registerTypedEntry(e);
    } catch {
      // dati.json illeggibile: bastano i valori ricavati dalla raccolta
    }
  }
  const typed = typedTestData();
  const declaredData = collected.identitaPredefinita ? identitaDiProva() : loaded.config.datiDiProva;
  const target = `${src}_consegna-${timestampForPath()}`;
  mkdirSync(target, { recursive: true });
  let scrubbed = 0;
  const screenshots: string[] = [];
  let review: string | null = null;
  const manualSessions = new Set([...collected.sessions, ...collected.discarded].filter((s) => s.manual || s.replay).map((s) => s.id));
  for (const file of walk(src)) {
    const rel = relative(src, file);
    const name = rel.split(/[\\/]/).pop() ?? rel;
    if (rel === REVIEW_FILE) {
      // i giudizi dell'operatore: la rigenerazione riscrive il modulo, si rimettono dopo (ripuliti come gli altri file)
      review = scrubTypedValues(readFileSync(file, 'utf8'));
      continue;
    }
    // il registro dell'audit è di lavoro, non si consegna
    if (DERIVED.test(name) || rel.startsWith(join('evidenze', 'rilievi')) || name === COLLECTED_FILE || name === '.DS_Store' || rel === LOG_FILE) continue;
    const dest = join(target, rel);
    mkdirSync(join(dest, '..'), { recursive: true });
    if (/\.har\.gz$/i.test(name)) {
      const text = gunzipSync(readFileSync(file)).toString('utf8');
      const clean = scrubTypedValues(text);
      if (clean !== text) scrubbed++;
      writeFileSync(dest, gzipSync(clean));
    } else if (TEXT.test(name)) {
      const text = readFileSync(file, 'utf8');
      const clean = scrubTypedValues(text);
      if (clean !== text) scrubbed++;
      writeFileSync(dest, clean);
    } else {
      copyFileSync(file, dest);
      if (/\.(png|jpe?g|webp)$/i.test(name) && [...manualSessions].some((id) => name.startsWith(`${id}_`))) screenshots.push(rel);
    }
  }
  const raw = JSON.stringify(collected);
  const cleanCollected = scrubTypedValues(raw);
  if (cleanCollected !== raw) scrubbed++;
  writeFileSync(join(target, COLLECTED_FILE), cleanCollected);
  writeFileSync(
    join(target, DELIVERY_NOTE),
    [
      `Copia per la consegna della rilevazione ${relative(join(src, '..'), src)}.`,
      `Valori inseriti dall'operatore e non dichiarati tra i dati di prova tolti dai file: ${typed.length} (sostituiti da segnaposto come «[targa digitato]»). File modificati: ${scrubbed}.`,
      'Il rapporto e il manifest sono rigenerati su questi file: le impronte sono diverse da quelle della rilevazione originale, che resta nello studio.',
      screenshots.length
        ? `Screenshot da controllare a vista prima dell'invio (navigazioni manuali e percorsi registrati: possono mostrare i moduli compilati):\n${screenshots.map((s) => `  - ${s}`).join('\n')}`
        : 'Nessuno screenshot di navigazioni manuali o percorsi registrati.',
      '',
    ].join('\n'),
  );
  log(`Copia per la consegna in ${target}: ${typed.length} valori digitati tolti da ${scrubbed} file.`);
  const r = await regenerateRun(target, { pdf: o.pdf, log });
  if (review !== null) writeFileSync(join(target, REVIEW_FILE), review);
  const judged = review !== null ? [...(readReview(target)?.entries() ?? [])].filter(([, e]) => e.esito) : [];
  if (judged.length) {
    // rapporto rivisto della copia: stessi giudizi della rilevazione originale, sui dati ripuliti
    const keys = new Set(r.findings.map(findingKey));
    const lost = judged.filter(([k]) => !keys.has(k)).length;
    if (lost) log(`Attenzione: ${lost} giudizi della revisione non corrispondono a nessuna scheda della copia (regole cambiate dalla rilevazione originale?): controllare il rapporto rivisto.`);
    const rv = await applyReview(target, { pdf: o.pdf });
    log(`Rapporto rivisto della copia: ${rv.html}`);
  }
  // Verifica finale: nessun file di testo della copia (HAR compresi, rapporti rigenerati compresi) contiene ancora un
  // valore digitato, in nessuna forma. Se ne resta uno la copia non si consegna: la cartella cambia nome e il comando fallisce.
  setTestData(declaredData);
  for (const e of typed) registerTypedEntry(e);
  const leaks = walk(target).filter((f) => {
    if (/\.har\.gz$/i.test(f)) {
      const t = gunzipSync(readFileSync(f)).toString('utf8');
      return scrubTypedValues(t) !== t;
    }
    if (!TEXT.test(f)) return false;
    const t = readFileSync(f, 'utf8');
    return scrubTypedValues(t) !== t;
  });
  if (leaks.length) {
    const blocked = `${target}_NON-CONSEGNARE`;
    renameSync(target, blocked);
    throw new Error(`Copia per la consegna NON valida: ${leaks.length} file contengono ancora valori digitati (${leaks.slice(0, 5).map((f) => relative(target, f)).join(', ')}${leaks.length > 5 ? ', …' : ''}). La cartella è stata rinominata in ${blocked}: non va consegnata.`);
  }
  // Difetto dello strumento (ripetibilità incoerente tra Mappa, fatti e schede): la copia non si consegna.
  const blocking = blockingErrors(r.controlli);
  if (blocking.length) {
    const blocked = `${target}_NON-CONSEGNARE`;
    renameSync(target, blocked);
    throw new Error(`Copia per la consegna NON valida: ${blocking.length} ${blocking.length === 1 ? 'controllo di ripetibilità non riuscito' : 'controlli di ripetibilità non riusciti'} nel rapporto (difetto dello strumento, da segnalare): ${blocking.slice(0, 3).join(' · ')}${blocking.length > 3 ? ' · …' : ''}. La cartella è stata rinominata in ${blocked}: non va consegnata.`);
  }
  log(`Verifica della copia: nessun valore digitato nei file di testo e negli HAR (PDF e screenshot esclusi: gli screenshot vanno guardati, il PDF è generato dallo stesso HTML verificato).`);
  return { ...r, scrubbed, screenshots };
}
