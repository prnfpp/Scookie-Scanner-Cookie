import { registerTypedEntry, setRevealTypedData, setTestData, type TestEntry } from '../util/pii.js';
import { identitaDiProva } from '../util/identita-prova.js';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parse } from 'yaml';
import type { ExitInfo } from '../browser/exit.js';
import { configSchema, type AuditConfig } from '../config/schema.js';
import type { DiscoveryResult } from '../discovery/discover.js';
import type { ComparisonRow, DeclaredSet, Finding, SessionResult } from '../types.js';
import { detectSeparator, parseCsv, toCsv } from '../util/csv.js';
import { sha256File } from '../util/misc.js';
import { emitReports } from './emit.js';
import { findingKey, type ReportInput, type ReviewEntry, type ReviewOutcome } from './html.js';
import { evidenceFingerprint, FINGERPRINT_RULE } from './impronta.js';
import { autoNote, isAutoNote, triage } from './triage.js';

export const REVIEW_FILE = 'revisione.csv';
/**
 * "verifica" e "motivo": il triage del tool. Le schede "automatica" arrivano con esito confermato e la nota
 * «Ripetuto in 3 ripetizioni su 3, …»; restano da guardare solo le altre, ognuna con il motivo.
 */
const HEADERS = ['scheda', 'chiave', 'regola', 'sito', 'gravita', 'titolo', 'verifica', 'motivo', 'esito', 'nota'];

/** Esiti ammessi nella colonna "esito" (maiuscole e minuscole indifferenti). */
function normalizeOutcome(v: string): ReviewOutcome {
  const s = v.trim().toLowerCase();
  if (!s) return '';
  if (/^(confermat[ao]|ok|vero|si|sì)$/.test(s)) return 'confermato';
  if (/^(falso positivo|falso|fp|no)$/.test(s)) return 'falso positivo';
  if (/^(da verificare|dubbio|\?)$/.test(s)) return 'da verificare';
  throw new Error(`Esito non riconosciuto in ${REVIEW_FILE}: "${v}" (ammessi: confermato, falso positivo, da verificare, oppure vuoto)`);
}

export function readReview(runDir: string): Map<string, ReviewEntry> | null {
  const path = join(runDir, REVIEW_FILE);
  if (!existsSync(path)) return null;
  // Excel salva spesso i CSV in Windows-1252 e, con impostazioni non italiane, con la virgola come separatore
  const buf = readFileSync(path);
  let text = buf.toString('utf8');
  if (text.includes('\uFFFD')) text = new TextDecoder('windows-1252').decode(buf);
  const rows = parseCsv(text, detectSeparator(text));
  const [head, ...data] = rows;
  if (!head) throw new Error(`${REVIEW_FILE} è vuoto`);
  const col = (name: string) => head.findIndex((h) => h.trim().toLowerCase() === name);
  const [iKey, iEsito, iNota] = [col('chiave'), col('esito'), col('nota')];
  if (iKey < 0 || iEsito < 0) throw new Error(`${REVIEW_FILE}: mancano le colonne "chiave" ed "esito"`);
  const out = new Map<string, ReviewEntry>();
  for (const r of data) {
    const key = r[iKey]?.trim();
    if (!key) continue;
    const nota = (iNota >= 0 ? r[iNota] : '')?.trim() ?? '';
    // moduli scritti fino alla 0.1.2: esito copiato da un'altra rilevazione e lasciato com'era. Non vale per questa: la
    // scheda resta da rivedere (l'operatore che l'ha davvero rivista toglie il riferimento o cambia la nota)
    const carried = CARRIED.test(nota) && !CARRIED.exec(nota)![1].includes(basename(runDir));
    out.set(key, carried ? { esito: '', nota: '' } : { esito: normalizeOutcome(r[iEsito] ?? ''), nota });
  }
  return out;
}

/** Nota con cui i moduli fino alla 0.1.2 riportavano il giudizio di un'altra rilevazione. */
const CARRIED = /\(da revisione ([^)]+)\)\s*$/;

/**
 * Revisione dell'esecuzione precedente dello stesso cliente nella stessa cartella dei risultati:
 * i giudizi già dati si riportano sulle schede con la stessa chiave.
 */
function previousReview(runDir: string, cliente: string): { run: string; review: Map<string, ReviewEntry> } | null {
  const parent = dirname(runDir);
  const candidates = readdirSync(parent)
    .filter((n) => n !== basename(runDir) && n < basename(runDir) && existsSync(join(parent, n, REVIEW_FILE)) && existsSync(join(parent, n, 'manifest.json')))
    .filter((n) => {
      try {
        return (JSON.parse(readFileSync(join(parent, n, 'manifest.json'), 'utf8')) as { cliente?: string }).cliente === cliente;
      } catch {
        return false;
      }
    })
    .sort()
    .reverse();
  for (const run of candidates) {
    try {
      const review = readReview(join(parent, run));
      if (review && [...review.values()].some((e) => e.esito)) return { run, review };
    } catch {
      // revisione non leggibile: si passa alla precedente
    }
  }
  return null;
}

/** Scrive il modulo di revisione: una riga per scheda, con esito e nota da compilare (in Excel o in un editor). */
export function writeReviewTemplate(runDir: string, findings: Finding[], cliente: string): { prefilled: number; from: string | null; auto: number; toLook: number } {
  const prev = previousReview(runDir, cliente);
  let prefilled = 0;
  let autoConfirmed = 0;
  const rows = findings.map((f) => {
    // scheda per fornitore: se la revisione precedente aveva le schede per momento e tutte hanno lo stesso esito, vale quello
    let old = prev?.review.get(findingKey(f));
    if (!old?.esito && prev && f.parts?.length) {
      const olds = f.parts.map((p) => prev.review.get(findingKey(p))).filter((e): e is ReviewEntry => !!e?.esito);
      if (olds.length && olds.every((e) => e.esito === olds[0].esito)) old = { esito: olds[0].esito, nota: [...new Set(olds.map((e) => e.nota).filter(Boolean))].join(' / ') };
    }
    // un giudizio dato da una persona su un'altra rilevazione (altre sessioni, altre prove) non conferma né esclude le
    // schede di questa: si riporta come promemoria nel motivo, con l'esito da ridare
    const human = !!old?.esito && !isAutoNote(old.nota);
    if (human) prefilled++;
    const t = triage(f);
    const auto = t.verifica === 'automatica';
    if (auto) autoConfirmed++;
    return [
      f.id,
      findingKey(f),
      f.ruleTitle,
      f.site,
      f.severity,
      f.headline ?? f.description.slice(0, 200),
      t.verifica,
      human ? `${t.motivo}${t.motivo ? ' · ' : ''}Nella revisione ${prev!.run}: ${old!.esito}${old!.nota ? ` («${old!.nota}»)` : ''}` : t.motivo,
      auto ? 'confermato' : '',
      auto ? `${autoNote(t.ripetizioni ?? 0)}.` : '',
    ];
  });
  writeFileSync(join(runDir, REVIEW_FILE), toCsv(HEADERS, rows));
  return { prefilled, from: prefilled ? prev!.run : null, auto: autoConfirmed, toLook: findings.length - autoConfirmed };
}

export interface ReviewRow {
  scheda: string;
  chiave: string;
  regola: string;
  sito: string;
  gravita: string;
  titolo: string;
  verifica: string;
  motivo: string;
  esito: ReviewOutcome;
  nota: string;
}

function readRawRows(runDir: string): string[][] {
  const path = join(runDir, REVIEW_FILE);
  if (!existsSync(path)) throw new Error(`Nella cartella manca ${REVIEW_FILE}`);
  const buf = readFileSync(path);
  let text = buf.toString('utf8');
  if (text.includes('\uFFFD')) text = new TextDecoder('windows-1252').decode(buf);
  return parseCsv(text, detectSeparator(text));
}

/** Righe del modulo di revisione, per la revisione dall'interfaccia. */
export function readReviewRows(runDir: string): ReviewRow[] {
  const [head, ...data] = readRawRows(runDir);
  if (!head) return [];
  const col = (n: string) => head.findIndex((h) => h.trim().toLowerCase() === n);
  const get = (r: string[], n: string) => (col(n) >= 0 ? (r[col(n)] ?? '').trim() : '');
  return data.map((r) => ({
    scheda: get(r, 'scheda'),
    chiave: get(r, 'chiave'),
    regola: get(r, 'regola'),
    sito: get(r, 'sito'),
    gravita: get(r, 'gravita'),
    titolo: get(r, 'titolo'),
    verifica: get(r, 'verifica'),
    motivo: get(r, 'motivo'),
    esito: normalizeOutcome(get(r, 'esito')),
    nota: get(r, 'nota'),
  }));
}

/** Aggiorna esito e nota delle righe indicate (per chiave) e riscrive il modulo. */
export function writeReviewRows(runDir: string, updates: { chiave: string; esito: string; nota: string }[]): ReviewRow[] {
  const rows = readReviewRows(runDir);
  for (const u of updates) {
    const r = rows.find((x) => x.chiave === u.chiave);
    if (!r) continue;
    r.esito = normalizeOutcome(u.esito ?? '');
    r.nota = String(u.nota ?? '').slice(0, 500);
  }
  writeFileSync(join(runDir, REVIEW_FILE), toCsv(HEADERS, rows.map((r) => HEADERS.map((h) => r[h as keyof ReviewRow]))));
  return rows;
}

interface Manifest {
  strumento: { versione: string; commit?: string | null };
  inizio: string;
  fine: string;
  ambiente: { browser: string; userAgent: string; userAgentManuale?: string; uscita: ExitInfo };
  configurazione: { contenuto: string; file?: string; sha256?: string };
  norme: { file: string };
  file: { path: string; sha256: string; bytes: number }[];
  idRilevazione?: string;
  improntaProve?: { sha256: string; file: number; calcolo?: string };
}

/**
 * Configurazione con i soli siti su cui l'audit è stato eseguito: il testo salvato con la rilevazione è quello intero,
 * anche quando l'audit ne ha visitata una parte. Le rilevazioni senza l'elenco usano i siti della scoperta, che si fa
 * per ogni sito eseguito. Senza un'indicazione utilizzabile la configurazione resta com'è.
 */
export function executedConfig(config: AuditConfig, run: { sitiEseguiti?: string[]; discovery?: { site: string }[] }): AuditConfig {
  // ogni sito è identificato dal suo host, unico nella configurazione (vedi configSchema)
  const host = (u: string) => (URL.canParse(u) ? new URL(u).host : u);
  for (const list of [run.sitiEseguiti ?? [], (run.discovery ?? []).map((d) => d.site)]) {
    const hosts = new Set(list.map(host));
    const siti = config.siti.filter((s) => hosts.has(host(s.url)));
    if (siti.length) return { ...config, siti };
  }
  return config;
}

/**
 * Impronta delle prove di una rilevazione, per la copertina del rapporto rivisto. Le rilevazioni fatte su Windows fino
 * alla 0.1.2 hanno nel manifest un'impronta sbagliata (prove contate due volte): se la regola è quella attuale si
 * ricalcola dall'elenco dei file, così è sempre quella verificabile. Con un'altra regola resta quella del manifest.
 */
function fingerprintOf(m: Manifest): { sha256: string; files: number } {
  const saved = m.improntaProve;
  return saved && saved.calcolo !== FINGERPRINT_RULE ? { sha256: saved.sha256, files: saved.file } : evidenceFingerprint(m.file);
}

/** Da dire nel rapporto rivisto (Limiti) quando l'impronta ricalcolata non è quella del manifest e del primo rapporto. */
const wrongFingerprintNote = (saved: string, good: string) =>
  `L'impronta delle prove riportata in questo rapporto rivisto (${good}) è ricalcolata dall'elenco dei file di manifest.json. Il campo improntaProve del manifest e il rapporto originale ne riportano un'altra (${saved}), sbagliata per un difetto delle versioni precedenti dello strumento su Windows, che contavano due volte i file delle prove. Le impronte dei singoli file nel manifest sono corrette.`;

/**
 * Applica la revisione: genera report-rivisto.html (e .pdf) dai dati dell'esecuzione, con l'esito di ogni scheda
 * e i falsi positivi spostati in coda. Report, dati e prove originali non vengono toccati.
 * Imposta i dati di prova del processo (util/pii.ts) su quelli di questa rilevazione: non va chiamata mentre nello stesso
 * processo è in corso un audit (l'interfaccia lo impedisce).
 */
export async function applyReview(runDir: string, opts: { pdf?: boolean } = {}): Promise<{ html: string; pdf: string | null; review: Map<string, ReviewEntry> }> {
  const review = readReview(runDir);
  if (!review) throw new Error(`Nella cartella ${runDir} manca ${REVIEW_FILE}`);
  const dati = JSON.parse(readFileSync(join(runDir, 'dati.json'), 'utf8')) as {
    discovery: DiscoveryResult[];
    sessions: SessionResult[];
    declared: DeclaredSet[];
    comparison: ComparisonRow[];
    findings: Finding[];
    noteAttribuzione?: string[];
    datiDigitati?: TestEntry[];
    idRilevazione?: string;
  };
  const m = JSON.parse(readFileSync(join(runDir, 'manifest.json'), 'utf8')) as Manifest;
  const fullConfig = configSchema.parse(parse(m.configurazione.contenuto));
  // dati di prova di questa rilevazione (non dell'ultima eseguita in questo processo): il rapporto rivisto maschera i
  // valori digitati come il rapporto originale
  let raccolta: { identitaPredefinita?: boolean; sitiEseguiti?: string[] } = {};
  try {
    raccolta = JSON.parse(readFileSync(join(runDir, 'raccolta.json'), 'utf8')) as typeof raccolta;
  } catch {
    // raccolta.json assente o illeggibile (rilevazioni vecchie): valgono i dati di prova della configurazione
  }
  const defaultIdentity = !!raccolta.identitaPredefinita;
  const config = executedConfig(fullConfig, { sitiEseguiti: raccolta.sitiEseguiti, discovery: dati.discovery });
  setTestData(defaultIdentity ? identitaDiProva() : config.datiDiProva);
  setRevealTypedData(config.report.mostraDatiDigitati);
  for (const e of dati.datiDigitati ?? []) registerTypedEntry(e);
  const improntaProve = fingerprintOf(m);
  const differs = !!m.improntaProve && m.improntaProve.sha256 !== improntaProve.sha256;
  const reportInput: ReportInput = {
    config: differs ? { ...config, report: { ...config.report, noteLimiti: [...config.report.noteLimiti, wrongFingerprintNote(m.improntaProve!.sha256, improntaProve.sha256)] } } : config,
    configFile: m.configurazione.file,
    configSha256: m.configurazione.sha256,
    toolCommit: m.strumento.commit ?? null,
    toolVersion: m.strumento.versione,
    browserVersion: m.ambiente.browser,
    userAgent: m.ambiente.userAgent,
    userAgentManual: m.ambiente.userAgentManuale,
    startedAt: m.inizio,
    endedAt: m.fine,
    discovery: dati.discovery,
    sessions: dati.sessions,
    declared: dati.declared,
    comparison: dati.comparison,
    findings: dati.findings,
    attributionNotes: dati.noteAttribuzione,
    typedData: dati.datiDigitati,
    // senza, il rapporto rivisto perdeva la riga "Dati di prova" del metodo, che dichiara fittizi i valori in chiaro
    defaultIdentity,
    files: m.file.filter((f) => f.path.startsWith('evidenze/')),
    normsPath: m.norme.file,
    exit: m.ambiente.uscita,
    review,
    idRilevazione: dati.idRilevazione ?? m.idRilevazione,
    improntaProve,
  };
  // stessi tre formati del rapporto (HTML, HTML interattivo, PDF), dagli stessi dati di dati.json
  const emitted = await emitReports({ runDir, input: reportInput, prefix: 'report-rivisto', pdf: opts.pdf !== false, log: (m2) => console.log(m2) });
  const htmlPath = emitted.html;
  const pdfPath = emitted.pdf ? join(runDir, 'report-rivisto.pdf') : null;
  // Traccia della revisione: impronte del modulo compilato e dei report rivisti
  const files = [REVIEW_FILE, 'report-rivisto.html', 'report-rivisto-interattivo.html', ...(pdfPath ? ['report-rivisto.pdf'] : [])];
  const traccia = { applicata: new Date().toISOString(), file: await Promise.all(files.map(async (f) => ({ path: f, sha256: await sha256File(join(runDir, f)) }))) };
  writeFileSync(join(runDir, 'revisione-applicata.json'), JSON.stringify(traccia, null, 2));
  return { html: htmlPath, pdf: pdfPath, review };
}
