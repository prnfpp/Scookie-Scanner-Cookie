import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LaunchOptions } from 'playwright';
import { maskTypedText } from '../util/pii.js';
import { slug, timestampForPath } from '../util/misc.js';
import { runChecks, type ControlliResult } from './controlli.js';
import { findingKey, fmt, quadroOf, renderHtml, type ReportInput } from './html.js';
import { inlineImages } from './interattivo.js';
import { renderPdf, type PdfMeta, type PdfResult } from './pdf.js';

/** ID della rilevazione: ricavato dai dati (inizio e titolare), uguale al nome della cartella originale e conservato dalle copie rigenerate. */
export function surveyId(startedAt: string, cliente: string): string {
  return `${timestampForPath(new Date(startedAt))}_${slug(cliente, 40)}`;
}

export interface EmitResult {
  html: string;
  interattivo: string;
  pdf: PdfResult | null;
  controlli: ControlliResult;
}

/**
 * Scrive i tre formati del rapporto dallo stesso `ReportInput` (cioè dagli stessi dati di dati.json):
 * HTML, HTML interattivo autonomo e PDF con copertina e indice. Nessuna logica di contenuto sta qui.
 * `prefix` è "report" oppure "report-rivisto".
 */
export async function emitReports(o: {
  runDir: string;
  input: ReportInput;
  prefix: 'report' | 'report-rivisto';
  pdf: boolean;
  launch?: LaunchOptions;
  log: (m: string) => void;
}): Promise<EmitResult> {
  const { runDir, input, prefix } = o;
  const id = input.idRilevazione ?? surveyId(input.startedAt, input.config.cliente);
  const full: ReportInput = { ...input, idRilevazione: id };
  const htmlPath = join(runDir, `${prefix}.html`);
  // Controlli di coerenza: la prima stesura serve a controllare, la seconda porta l'esito (errori in cima, appendice 3) e
  // viene controllata a sua volta, perché è il file che si consegna.
  const excluded = input.review ? input.findings.filter((f) => input.review!.get(findingKey(f))?.esito === 'falso positivo') : [];
  const kept = input.findings.filter((f) => !excluded.includes(f));
  const check = (html: string) => runChecks({ findings: kept, excluded, quadro: quadroOf(full, kept), sessions: input.sessions, files: input.files, html, declared: input.declared, comparison: input.comparison });
  const first = check(maskTypedText(renderHtml(full)));
  const html = maskTypedText(renderHtml({ ...full, controlli: first }));
  const controlli = check(html);
  // l'esito pubblicato nel rapporto è quello della prima stesura; quello valido per il file consegnato è il secondo
  const final: ControlliResult = { eseguiti: controlli.eseguiti, errori: controlli.errori, avvisi: controlli.avvisi };
  writeFileSync(htmlPath, html);
  const interPath = join(runDir, `${prefix}-interattivo.html`);
  const inl = inlineImages(maskTypedText(renderHtml({ ...full, controlli: first, interactive: true })), runDir);
  writeFileSync(interPath, inl.html);
  if (inl.missing.length) o.log(`HTML interattivo: ${inl.missing.length} immagini non trovate, restano collegate alla cartella (${inl.missing.slice(0, 3).join(', ')}).`);
  for (const e of final.errori) o.log(`CONTROLLO DI COERENZA NON RIUSCITO [${e.id}]: ${e.messaggio}`);
  for (const w of final.avvisi.slice(0, 5)) o.log(`Controllo del tono: ${w.messaggio}`);
  let pdf: PdfResult | null = null;
  if (o.pdf) {
    try {
      const sites = [...new Set(input.sessions.map((s) => s.site))].map((s) => {
        try {
          return new URL(s).hostname;
        } catch {
          return s;
        }
      });
      const meta: PdfMeta = {
        id,
        cliente: input.config.cliente,
        committente: input.config.committente,
        sottotitolo: input.config.report.sottotitolo,
        siti: sites,
        rilevazione: fmt(input.startedAt),
        rigenerato: input.regeneratedAt ? fmt(input.regeneratedAt) : undefined,
        rivisto: !!input.review,
        toolVersion: input.toolVersion,
        toolCommit: input.toolCommit,
        improntaProve: input.improntaProve?.sha256 ?? 'non calcolata',
        fileProve: input.improntaProve?.files ?? 0,
        browser: input.browserVersion,
      };
      pdf = await renderPdf({ htmlPath, pdfPath: join(runDir, `${prefix}.pdf`), meta, launch: o.launch, log: o.log });
    } catch (e) {
      o.log(`PDF non generato: ${(e as Error).message.split('\n')[0]}`);
    }
  }
  return { html: htmlPath, interattivo: interPath, pdf, controlli: final };
}
