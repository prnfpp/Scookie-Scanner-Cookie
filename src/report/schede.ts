import { cmdLabel } from '../rules/regole/scenari-aggiuntivi.js';
import type { AuditConfig } from '../config/schema.js';
import { cookieActivity, cookieVendor, observedScenario, originLines, requestVendor, storageVendor } from '../rules/helpers.js';
import type { Category, Finding, SessionResult } from '../types.js';
import { NON_TECHNICAL } from '../types.js';
import { firstLayerOf } from './banner-layer.js';
import { momentLabel } from './consolidate.js';
import { companyKey } from './summary.js';

/**
 * Parti generate della scheda tecnica (Parte B): come riprodurre il fatto, da dove nasce, dove si è osservato.
 * Tutto si ricava dai dati raccolti e dal protocollo: niente testo scritto a mano per un sito.
 */

export interface SchedaCtx {
  config: AuditConfig;
  sessions: SessionResult[];
  /** Impronta SHA-256 per file di prova (percorso relativo alla cartella della rilevazione). */
  hashes: Map<string, string>;
  browserVersion: string;
  exitCountry?: string;
}

export const hostOf = (s: string) => {
  try {
    return new URL(s).hostname;
  } catch {
    return s;
  }
};

const valid = (s: SessionResult) => !s.blocked && !s.unreachable;

/** Taglia un valore lungo in modo leggibile: sul separatore più vicino, dicendo che il testo completo è altrove. */
export function trunc(text: string, max = 180): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const at = Math.max(cut.lastIndexOf(', '), cut.lastIndexOf(' '), cut.lastIndexOf('&'), cut.lastIndexOf('/'));
  return `${cut.slice(0, at > max * 0.6 ? at : max)}… (testo completo negli allegati)`;
}

/** Sessioni a cui si riferisce un rilievo: stesso sito e, se indicato, stesso scenario. */
export function sessionsOf(f: Finding, sessions: SessionResult[]): SessionResult[] {
  const sites = new Set(f.sites?.length ? f.sites : [f.site]);
  const only = f.sessionIds?.length ? new Set(f.sessionIds) : null;
  return sessions.filter((s) => valid(s) && sites.has(s.site) && (!f.scenario || s.scenario === f.scenario) && (!only || only.has(s.id)));
}

/** Oggetto osservato (strumento) di un rilievo: il fornitore indicato come soggetto. */
const subjectOf = (f: Finding) => f.subjects?.[0] ?? '';

/** Cookie e richieste dello strumento nel momento del rilievo, per dire cosa cercare negli strumenti per sviluppatori. */
export function observables(f: Finding, sessions: SessionResult[]): { cookies: { name: string; domain: string }[]; hosts: string[]; requests: SessionResult['requests'] } {
  const subject = subjectOf(f);
  const list = sessionsOf(f, sessions);
  if (!subject || !list.length) return { cookies: [], hosts: [], requests: [] };
  const revoca = f.scenario === 'revoca';
  const noAction = f.scenario === 'nessuna-azione' || onlyAfterPreferences(f, sessions);
  const pick = <T,>(items: T[], vendorOf: (x: T) => string): T[] => {
    const exact = items.filter((x) => vendorOf(x) === subject);
    return exact.length ? exact : items.filter((x) => companyKey(vendorOf(x)) === companyKey(subject));
  };
  const pii = f.ruleId === 'dati-personali-a-terzi';
  // con il consenso alle statistiche i loro cookie sono ammessi: non sono la prova dell'attivazione oltre la scelta
  const relevant = (c: Category) => NON_TECHNICAL.has(c) && (f.scenario !== 'personalizza' || c !== 'statistica');
  const cookies = pick(
    (pii ? [] : list).flatMap((s) => s.cookies.filter((c) => (f.scenario !== 'personalizza' || relevant(c.classification.category)) && (noAction ? c.phase === 'prima' && NON_TECHNICAL.has(c.classification.category) : cookieActivity(c, revoca ? 'revoca' : 'scelta')))),
    cookieVendor,
  );
  const requests = pick(
    list.flatMap((s) => s.requests.filter((r) => r.tracker && relevant(r.tracker.category) && (!pii || !!r.pii?.length) && (noAction ? r.phase === 'prima' : revoca ? r.stage === 'revoca' : r.phase === 'dopo'))),
    requestVendor,
  );
  const seen = new Map<string, { name: string; domain: string }>();
  for (const c of cookies) seen.set(`${c.name}|${c.domain}`, { name: c.name, domain: c.domain });
  const hostCount = new Map<string, number>();
  for (const r of requests) hostCount.set(r.host, (hostCount.get(r.host) ?? 0) + 1);
  return { cookies: [...seen.values()].slice(0, 8), hosts: [...hostCount].sort((a, b) => b[1] - a[1]).slice(0, 4).map((x) => x[0]), requests };
}

/** Scenario da riprodurre: quello del momento della scheda ("prima della scelta" si riproduce senza toccare il banner), altrimenti lo scenario della sessione. */
export function scenarioToReproduce(f: Finding): Finding['scenario'] {
  const m = momentLabel(f);
  if (/prima della scelta|in assenza di banner/i.test(m)) return 'nessuna-azione';
  if (/dopo il rifiuto/i.test(m)) return 'rifiuta';
  if (/dopo la chiusura/i.test(m)) return 'chiudi';
  if (/dopo la revoca/i.test(m)) return 'revoca';
  if (/dopo l.accettazione/i.test(m)) return 'accetta';
  return f.scenario;
}

/** Fatto precedente alla scelta visto solo dopo l'apertura delle preferenze: senza aprirle non si riproduce. */
export function onlyAfterPreferences(f: Finding, sessions: SessionResult[]): boolean {
  const subject = f.subjects?.[0];
  if (!subject || scenarioToReproduce(f) !== 'nessuna-azione') return false;
  const mine = (vendor: string) => companyKey(vendor) === companyKey(subject);
  const sites = new Set(f.sites?.length ? f.sites : [f.site]);
  // tutti gli scenari del sito: se in un'altra sessione compare al caricamento o con lo scroll, si riproduce così
  const stages = sessions.filter((s) => valid(s) && sites.has(s.site)).flatMap((s) => [
    ...s.cookies.filter((c) => c.phase === 'prima' && NON_TECHNICAL.has(c.classification.category) && mine(cookieVendor(c))),
    ...(s.storage ?? []).filter((st) => st.phase === 'prima' && NON_TECHNICAL.has(st.classification.category) && mine(storageVendor(st))),
    ...s.requests.filter((r) => r.phase === 'prima' && r.tracker && NON_TECHNICAL.has(r.tracker.category) && mine(requestVendor(r))),
  ]).map((x) => x.stage);
  return stages.length > 0 && stages.every((x) => x === 'preferenze');
}

/** Passi per portare un browser pulito nello stato descritto dal rilievo, e cosa guardare. */
export function reproduction(f: Finding, ctx: SchedaCtx): { steps: string[]; cookies: string | null; hosts: string[]; when: string } {
  const { config } = ctx;
  const p = config.protocollo;
  const list = sessionsOf(f, ctx.sessions);
  // fatto visto solo in navigazioni a mano (o nel loro percorso rigiocato): si riproduce da dove sono partite, che può
  // essere un altro sito del dominio (la scelta si fa lì)
  const byHand = list.length && list.every((s) => s.manual || s.replay) ? list[0] : undefined;
  const choiceOn = byHand?.interaction.choiceOn === 'un altro sito' ? undefined : byHand?.interaction.choiceOn;
  const start = choiceOn ? `https://${choiceOn}/` : list.find((s) => !s.manual && s.pages[0])?.pages[0] ?? list.find((s) => s.pages[0])?.pages[0] ?? f.pageUrl ?? f.site;
  const ba = ctx.sessions.find((s) => valid(s) && s.site === f.site && s.bannerAnalysis)?.bannerAnalysis;
  const fl = ba ? firstLayerOf(ba, ctx.sessions.filter(valid), f.site) : undefined;
  const scenario = scenarioToReproduce(f);
  const prefsOnly = onlyAfterPreferences(f, ctx.sessions);
  const cmd = (xs?: string[]) => (xs?.length ? `«${xs[0]}»` : 'il comando corrispondente del banner');
  const manual = !!f.repeats?.manual;
  const steps: string[] = [`Apri un profilo di browser nuovo e vuoto (finestra anonima o profilo temporaneo, senza estensioni; la rilevazione è stata fatta con ${ctx.browserVersion}, va bene un Chrome o Chromium recente)${ctx.exitCountry ? `, con uscita di rete nel paese ${ctx.exitCountry}` : ''}.`];
  steps.push('Apri gli strumenti per sviluppatori (F12): Network con «Preserve log» e cache disattivata; tieni aperta anche Application → Cookies.');
  steps.push(`Vai a ${start}.`);
  const wait = `Attendi la fine del caricamento e ${p.attesaDopoCaricamento} ms${p.scroll ? `; scorri fino in fondo alla pagina e attendi altri ${p.attesaDopoScroll} ms` : ''}.`;
  const after = byHand
    ? `Dopo la scelta attendi ${p.attesaDopoScelta} ms.`
    : `Dopo la scelta attendi ${p.attesaDopoScelta} ms, ricarica la pagina di partenza e visita le stesse pagine, fino a ${config.scenari.pagineDopoScelta}.`;
  switch (scenario) {
    case 'nessuna-azione':
      if (prefsOnly) {
        steps.push(`Sulla prima pagina, prima di scorrere, apri le preferenze con ${cmd(fl?.preferences)} e attendi qualche secondo, senza scegliere nulla: né accettare, né rifiutare, né salvare, né chiudere.`);
      } else steps.push('Non toccare il banner: né accettare, né rifiutare, né chiudere.', wait);
      break;
    case 'rifiuta':
      steps.push(`Sulla prima pagina, prima di scorrere, clicca ${cmd(fl?.reject)} (rifiuto di tutto).`, after);
      break;
    case 'accetta':
      steps.push(`Sulla prima pagina, prima di scorrere, clicca ${cmd(fl?.accept)} (accettazione di tutto).`, after);
      break;
    case 'personalizza':
      steps.push(`Apri le preferenze con ${cmd(fl?.preferences)}, lascia attiva solo la categoria statistica, oltre a quelle non modificabili, e conferma.`, after);
      break;
    case 'chiudi':
      steps.push(`Chiudi il banner con la X${fl?.close.length ? ` (${fl.close.map((c) => `«${c}»`).join(', ')})` : ''}, senza scegliere.`, after);
      break;
    case 'revoca': {
      const rv = list.find((s) => s.revocation)?.revocation;
      steps.push(
        `Clicca ${cmd(fl?.accept)} (accettazione di tutto) e visita una o due pagine.`,
        `Riapri la scelta dal comando che il sito mette a disposizione${rv?.probe?.command ? ` (${cmdLabel(rv.probe.command)})` : ' (di solito nel piè di pagina)'} e ritira il consenso${rv?.via === 'api' ? '. Nella rilevazione la revoca è stata simulata con l\'API del gestore del consenso: in un browser reale l\'esito può essere diverso' : ''}.`,
        'Ricarica la pagina e visita le stesse pagine.',
      );
      break;
    }
    default:
      steps.push(
        scenario
          ? 'Ripeti la sequenza dello scenario indicato nella sezione «Dove».'
          : byHand
            ? 'Fai una scelta qualsiasi sul banner (il fatto si osserva con scelte diverse).'
            : // fatto che nasce dal confronto tra sessioni o siti: non c'è una scelta da ripetere
            `Senza toccare il banner, apri la prima pagina di ${(f.sites?.length ?? 0) > 1 ? 'ciascuno dei siti indicati, ognuno in un profilo nuovo,' : 'questo sito'} e confronta con quanto descritto nel fatto e nei dettagli.`,
      );
  }
  if (byHand) {
    const instr = byHand.manual?.instructions;
    const host = hostOf(byHand.site);
    // sul secondo sito la scelta può averla applicata lo strumento: si dice, non si dà per scontato che valga da sola
    const there = byHand.manual?.otherBanners?.find((b) => b.host === host && b.outcome === 'eseguito');
    const carried = !choiceOn
      ? ''
      : there
        ? `. Nella rilevazione, arrivando su ${host}, lo strumento ha applicato la stessa scelta (${there.method ?? 'banner del sito'}): se lì ricompare il banner, rifai la stessa scelta`
        : `. Controlla che su ${host} la scelta risulti ancora registrata`;
    steps.push(
      `Dalla pagina di partenza compila il modulo come nella rilevazione${instr ? ` (istruzione data all'operatore: «${instr}»)` : ''}, con dati fittizi, e prosegui nei passaggi successivi${choiceOn ? ` fino alle pagine di ${host} indicate in «Dove»` : ''}${carried}.`,
    );
  } else if (f.ruleId === 'dati-personali-a-terzi') {
    const form = f.pageUrl ? ` (nella rilevazione: ${trunc(f.pageUrl, 110)})` : '';
    steps.push(`Dalla pagina di partenza raggiungi il modulo${form} seguendo il percorso indicato in «Dove», compila i campi indicati in «Prove» con dati fittizi e prosegui al passo successivo.`);
  }
  if (manual) steps.push('Il fatto è stato osservato in una navigazione manuale: i passi esatti dell\'operatore sono nelle pagine elencate in «Dove» e nell\'appendice «Metodo e perimetro».');
  const obs = observables(f, ctx.sessions);
  // senza un soggetto (es. segnali di Consent Mode) l'indirizzo della richiesta di esempio indica dove guardare
  const excerptHost = typeof f.requestExcerpt?.url === 'string' ? hostOf(f.requestExcerpt.url) : '';
  const hosts = obs.hosts.length ? obs.hosts : excerptHost ? [excerptHost] : [];
  const cookies = obs.cookies.length ? obs.cookies.map((c) => `${c.name}${c.domain ? ` (${c.domain})` : ''}`).join(', ') : null;
  const when = prefsOnly ? "dopo l'apertura delle preferenze, prima di qualsiasi scelta" : scenario === 'nessuna-azione' ? 'prima di qualsiasi clic' : scenario === 'revoca' ? 'dopo la revoca' : 'dopo la scelta';
  return { steps, cookies, hosts, when };
}

/** "Da dove nasce": ciò che i dati raccolti dicono sull'origine; se non dicono nulla, lo si dichiara. */
export function origin(f: Finding, ctx: SchedaCtx): string[] {
  const obs = observables(f, ctx.sessions);
  const lines = originLines(obs.requests);
  const pages = [...new Set(obs.requests.map((r) => r.pageUrl).filter(Boolean))].slice(0, 3);
  if (pages.length) lines.push(`Le richieste partono da ${pages.length === 1 ? 'questa pagina' : 'queste pagine'}: ${pages.map((u) => trunc(u, 110)).join('; ')}`);
  if (!lines.length) lines.push(obs.requests.length ? ORIGIN_UNAVAILABLE : ORIGIN_NO_REQUESTS);
  return lines;
}

/** Testi di «Da dove nasce» quando i dati non dicono l'origine: in una scheda con più parti valgono solo se nessuna parte la dice. */
export const ORIGIN_UNAVAILABLE =
  'Script all\'origine non disponibile per queste richieste (rilevazione fatta prima che Scookie registrasse l\'origine, contenuto incorporato in un altro processo o richiesta senza script all\'origine). Per ricavarlo: strumenti per sviluppatori → Network → colonna «Initiator» della richiesta indicata.';
export const ORIGIN_NO_REQUESTS =
  'Nessuna richiesta di rete collegata a questo fatto: per cookie e archivi il browser non registra chi li ha scritti. Per ricavarlo: strumenti per sviluppatori → Network, intestazione Set-Cookie della risposta (cookie scritto dal server); oppure Sources → ricerca in tutti i file (Ctrl+Maiusc+F) del nome del cookie (cookie scritto da uno script).';

/** "Dove": siti, pagine, scenari e sessioni in cui il fatto è stato osservato. */
export function placeOf(f: Finding, ctx: SchedaCtx): { sites: string[]; scenarios: string[]; pages: string[]; sessions: string[] } {
  const list = sessionsOf(f, ctx.sessions);
  const obs = observables(f, ctx.sessions);
  const sessionIds = list.map((s) => s.id.split('_')[0]);
  const pages = [...new Set([f.pageUrl, ...obs.requests.map((r) => r.pageUrl)].filter((x): x is string => !!x))].slice(0, 5);
  return { sites: [...new Set((f.sites?.length ? f.sites : [f.site]).map(hostOf))], scenarios: f.scenario ? [f.scenario] : [...new Set(list.map(observedScenario))], pages, sessions: sessionIds };
}

