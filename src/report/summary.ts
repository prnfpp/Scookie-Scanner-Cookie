import type { Finding, Severity } from '../types.js';
import { repeatsShort } from './repeats.js';
import { groupBy } from '../rules/helpers.js';
import { labelled } from '../util/text.js';
import { expandFindings } from './parts.js';

const SEV: Record<Severity, number> = { alta: 3, media: 2, bassa: 1, informativa: 0 };
const STRENGTH: Record<string, number> = { identificativo: 2, raccolta: 1.5, risorsa: 0.5 };

/**
 * Peso di una scheda per l'ordine di verifica: gravità, poi forza della prova e ripetibilità.
 * Un fatto visto 3 volte su 3 con un identificativo scritto pesa più di uno visto in una sola sessione manuale.
 * I dati di prova dell'operatore ritrovati presso un terzo sono una prova diretta: contano come ripetuti.
 */
export function findingScore(f: Finding): number {
  const directProof = f.ruleId === 'dati-personali-a-terzi' && f.severity === 'alta';
  // scheda per fornitore: la ripetibilità della sezione più ripetuta (quella della scheda è la minima, per i testi)
  const repOf = (r: Finding['repeats']) => (!r ? 1 : r.manual ? 0.2 : r.seen / r.of);
  const rep = directProof ? 1 : f.parts?.length ? Math.max(...f.parts.map((p) => repOf(p.repeats))) : repOf(f.repeats);
  return SEV[f.severity] * 10 + (STRENGTH[f.evidenceLevel ?? ''] ?? 1) * 2 + rep * 4 + (directProof ? 5 : 0);
}

export interface SummaryItem {
  title: string;
  findings: Finding[];
  /**
   * Rilievi (sezioni delle schede per fornitore) da cui nasce il punto: solo quelli scelti, non tutte le sezioni della
   * scheda che li contiene. La solidità della prova del punto si legge su questi.
   */
  parts: Finding[];
  severity: Severity;
  score: number;
  /** Ripetibilità della scheda più forte del gruppo. */
  repeats?: string;
  hosts: string[];
  /** Scenari in cui si osserva il fatto, in parole (es. "dopo l'accettazione"); mai vuoto. */
  moments: string[];
}

/** Scenario in parole, per dire sempre in quale momento avviene il fatto. */
const SCENARIO_MOMENT: Record<string, string> = {
  'nessuna-azione': 'arrivo senza scelta',
  rifiuta: 'dopo il rifiuto',
  accetta: "dopo l'accettazione",
  personalizza: 'con il consenso solo alle statistiche',
  revoca: 'dopo la revoca',
  chiudi: 'dopo la chiusura con la X',
};
const SCENARIO_ORDER = ['nessuna-azione', 'rifiuta', 'chiudi', 'personalizza', 'accetta', 'revoca'];
/** Schede che confrontano tutte le sessioni (elenchi dichiarati, elementi non classificati): non hanno un solo scenario. */
const AGGREGATE_MOMENT = 'confronto tra tutte le sessioni';

/** Momenti delle schede, nell'ordine degli scenari; le schede senza scenario contano come confronto tra tutte le sessioni. */
export function momentsOf(fs: Finding[]): string[] {
  // Per le regole che descrivono un momento preciso vale quello (es. un cookie "prima della scelta" visto nella sessione
  // "chiudi", dove la X non c'era, non è "dopo la chiusura"); per le altre, lo scenario della sessione.
  const key = (f: Finding): { order: number; text: string }[] => {
    // gli elementi non classificati sono letti nei soli momenti "prima della scelta" e "dopo il rifiuto" (o senza banner)
    if (f.ruleId === 'elementi-non-classificati') {
      return f.noBanner
        ? [{ order: PHASE_ORDER.indexOf('in assenza di banner'), text: 'in assenza di banner' }]
        : ['prima della scelta', 'dopo il rifiuto'].map((text) => ({ order: PHASE_ORDER.indexOf(text), text }));
    }
    // il segnale di Consent Mode negato si legge sia prima della scelta sia dopo il rifiuto: lo dice il titolo della scheda
    const phase = f.ruleId === 'consent-mode-senza-consenso' && /dopo il rifiuto/.test(f.headline ?? '') ? 'dopo il rifiuto' : PHASE[f.ruleId];
    if (phase) return [{ order: PHASE_ORDER.indexOf(phase), text: phase }];
    // il comando di revoca che non apre nulla è il tentativo di revoca, non un fatto osservato dopo la revoca
    if (f.ruleId === 'revoca-non-eseguibile' || f.ruleId === 'revoca-non-trovata') return [{ order: 10 + SCENARIO_ORDER.indexOf('revoca'), text: 'nel tentativo di revoca' }];
    if (!f.scenario) return [{ order: 99, text: AGGREGATE_MOMENT }];
    return [{ order: 10 + SCENARIO_ORDER.indexOf(f.scenario), text: SCENARIO_MOMENT[f.scenario] ?? f.scenario }];
  };
  const all = new Map(fs.flatMap(key).map((k) => [k.text, k.order] as [string, number]));
  return [...all].sort((a, b) => a[1] - b[1]).map(([t]) => t);
}

const TRACKING = ['cookie-prima-del-consenso', 'richiesta-tracker-prima-del-consenso', 'consent-mode-senza-consenso', 'attivazione-dopo-rifiuto', 'attivazione-dopo-chiusura', 'attivazione-dopo-revoca', 'personalizzazione-non-rispettata', 'tecnico-solo-dopo-consenso'];
const DECLARED_TECH = ['categoria-incoerente', 'tecnico-solo-dopo-consenso'];
const CONSENT_SIGNALS = ['consenso-concesso-dopo-rifiuto', 'consent-mode-predefinito-concesso'];
const BANNER = ['evidenza-asimmetrica', 'struttura-banner', 'rifiuto-non-al-primo-livello', 'categorie-preattivate', 'categorie-non-presentate', 'revoca-non-trovata'];
const PHASE: Record<string, string> = {
  'cookie-prima-del-consenso': 'prima della scelta',
  'richiesta-tracker-prima-del-consenso': 'prima della scelta',
  'consent-mode-senza-consenso': 'prima della scelta',
  'consent-mode-predefinito-concesso': 'prima della scelta',
  'attivazione-dopo-rifiuto': 'dopo il rifiuto',
  'attivazione-dopo-chiusura': 'dopo la chiusura con la X',
  'attivazione-dopo-revoca': 'dopo la revoca',
  'personalizzazione-non-rispettata': 'con il consenso solo alle statistiche',
  'tecnico-solo-dopo-consenso': 'solo dopo il consenso',
};
const PHASE_ORDER = ['prima della scelta', 'in assenza di banner', 'dopo il rifiuto', 'dopo la chiusura con la X', 'dopo la revoca', 'con il consenso solo alle statistiche', 'solo dopo il consenso'];

const hostOf = (s: string) => {
  try {
    return new URL(s).hostname;
  } catch {
    return s;
  }
};
const listIt = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} e ${xs[xs.length - 1]}`);

/** I momenti di un gruppo di schede, per un titolo ("prima della scelta e dopo il rifiuto"); i momenti sono sempre quelli delle schede. */
function whenOf(fs: Finding[]): string {
  const ms = momentsOf(fs)
    .filter((m) => m !== AGGREGATE_MOMENT)
    .map((m) => (m === 'arrivo senza scelta' ? 'prima della scelta' : m === 'solo dopo il consenso' ? 'dopo il consenso' : m));
  return ms.length ? listIt([...new Set(ms)]) : 'prima della scelta o dopo il rifiuto';
}

function item(title: string, fs: Finding[]): SummaryItem {
  const best = [...fs].sort((a, b) => findingScore(b) - findingScore(a))[0];
  return {
    title,
    findings: [...fs].sort((a, b) => a.id.localeCompare(b.id)),
    parts: [...fs],
    severity: best.severity,
    score: findingScore(best),
    repeats: best.repeats ? repeatsShort(best.repeats) : undefined,
    hosts: [...new Set(fs.flatMap((f) => (f.sites?.length ? f.sites : [f.site]).map(hostOf)))],
    moments: momentsOf(fs),
  };
}

/** Titolo di una scheda senza l'elenco dei siti in coda (aggiunto quando la scheda riunisce più siti): la sintesi lo riporta già. */
function stripHosts(f: Finding): string {
  const hosts = [...new Set((f.sites?.length ? f.sites : [f.site]).map(hostOf))];
  const tail = ` (${hosts.join(', ')})`;
  const h = f.headline ?? f.ruleTitle;
  return hosts.length > 1 && h.endsWith(tail) ? h.slice(0, -tail.length) : h;
}

const phasesOf = (fs: Finding[]) => PHASE_ORDER.filter((p) => fs.some((f) => PHASE[f.ruleId] === p));

/** Fornitore canonico: lo stesso fornitore con nomi diversi nelle fonti (es. "Bing / Microsoft" e "Microsoft") conta una volta. */
const ALIASES: [RegExp, string][] = [[/\bbing\b|\bmicrosoft\b/i, 'Microsoft'], [/^you ?tube$/i, 'Google']];
export function vendorKey(subject: string): string {
  for (const [re, name] of ALIASES) if (re.test(subject)) return name;
  return subject;
}

/**
 * Azienda a cui appartiene uno strumento: Google Analytics, Google Ads, DoubleClick e il resto dello stack Google sono la
 * stessa azienda (una sola scheda, con una sezione per strumento); lo stesso per Meta e Microsoft. Gli altri restano come sono.
 * `vendorKey` distingue solo i nomi diversi dello stesso strumento.
 */
const COMPANIES: [RegExp, string][] = [
  [/google|doubleclick|youtube|gstatic|firebase/i, 'Google'],
  [/facebook|\bmeta\b|instagram/i, 'Meta'],
  [/\bbing\b|microsoft|clarity/i, 'Microsoft'],
];
export function companyKey(subject: string): string {
  // un contenuto incorporato ("Google Calendar (contenuti incorporati)") è un'altra cosa dallo stack di tracciamento
  if (/contenut[io] incorporat/i.test(subject)) return subject;
  for (const [re, name] of COMPANIES) if (re.test(subject)) return name;
  return vendorKey(subject);
}

/** Prova debole: solo risorse scaricate (script, contenuti), nessuna raccolta osservata. */
const weak = (f: Finding) => f.evidenceLevel === 'risorsa';
/** Fatto osservato in meno della metà delle ripetizioni automatiche. */
const rare = (f: Finding) => !!f.repeats && !f.repeats.manual && f.repeats.of > 1 && f.repeats.seen / f.repeats.of < 0.5;
/**
 * Fatto di tracciamento osservato solo nella navigazione manuale (in nessuna ripetizione automatica, su nessun sito):
 * non entra nei punti con fatti ripetuti, ma in un punto proprio "da confermare".
 */
const manualOnly = (f: Finding) => TRACKING.includes(f.ruleId) && !!f.repeats?.manual;

/** Segnale di consenso riportato nel titolo della scheda (es. "con ad_storage negato…"), se c'è. */
const consentNote = (f: Finding) => /, (con (?:ad_storage|consenso|segnali)[^,]*(?:, cioè [^,]*)?)$/.exec(f.headline ?? '')?.[1];

/** Elenco dei fornitori di un gruppo di schede, con il segnale di consenso quando è lo stesso in tutte le schede del fornitore. */
function vendors(fs: Finding[]): string {
  const by = new Map<string, Finding[]>();
  for (const f of fs) for (const s of (f.subjects ?? []).slice(0, 1)) by.set(vendorKey(s), [...(by.get(vendorKey(s)) ?? []), f]);
  return listIt(
    [...by].map(([v, list]) => {
      const notes = [...new Set(list.map(consentNote))];
      // precisazione sul fornitore uguale in tutte le sue schede (es. Matomo "di prima parte, senza cookie")
      const sub = [...new Set(list.map((f) => f.subjectNote))];
      const name = v === 'Facebook' ? 'Meta (Facebook)' : v;
      const v2 = sub.length === 1 && sub[0] ? `${name} ${sub[0]}` : name;
      return notes.length === 1 && notes[0] ? `${v2} (${notes[0]})` : v2;
    }),
  );
}

const MARKETING = /marketing|pubblicit|social/i;

/** Momento dei fatti "prima della scelta": senza banner nel sito non c'è una scelta da fare. */
function beforeText(fs: Finding[]): string {
  if (fs.length && fs.every((f) => f.noBanner)) return 'senza alcun meccanismo di consenso (nessun banner rilevato)';
  if (fs.some((f) => f.noBanner)) return 'prima della scelta sul banner o in assenza di banner';
  return 'prima di qualsiasi scelta sul banner';
}

/**
 * Sintesi per causa: le schede che derivano dallo stesso fatto diventano un punto solo, con i fornitori coinvolti.
 * - dati personali verso terzi (sempre per primi: sono la prova più diretta);
 * - segnali di consenso concesso dopo il rifiuto;
 * - strumenti dichiarati tecnici "sempre attivi" ma di statistica o registrazione;
 * - identificativi e raccolte pubblicitarie prima della scelta; statistica e registrazione prima della scelta;
 * - tracciamenti dopo il rifiuto, dopo la chiusura con la X, dopo la revoca;
 * - il banner;
 * - le altre schede di priorità alta o media, una per punto.
 * Non si mescolano forze di prova diverse: le schede con sole risorse scaricate e quelle osservate in meno della metà
 * delle ripetizioni restano fuori dai punti principali e vanno in coda.
 */
export function summaryItems(input: Finding[]): SummaryItem[] {
  // le schede per fornitore si leggono momento per momento; i punti rimandano alla scheda che li contiene
  const findings = expandFindings(input);
  const card = new Map(input.map((f) => [f.id, f]));
  const toCards = (fs: Finding[]) => [...new Map(fs.map((f) => [f.id, card.get(f.id) ?? f])).values()];
  const items: SummaryItem[] = [];
  const used = new Set<Finding>();
  const take = (fs: Finding[]) => fs.forEach((f) => used.add(f));
  const free = (f: Finding) => !used.has(f);
  const boost = (it: SummaryItem, n: number) => ({ ...it, score: it.score + n });

  const pii = findings.filter((f) => f.ruleId === 'dati-personali-a-terzi' && f.severity !== 'informativa');
  if (pii.length) {
    const certain = pii.filter((f) => f.severity === 'alta');
    const base = certain.length ? certain : pii;
    const who = vendors(base) || 'terze parti';
    const isReject = (f: Finding) => /dopo il rifiuto/.test(f.headline ?? '');
    const afterReject = base.some(isReject);
    const replay = base.some((f) => /Session Replay/.test(f.headline ?? ''));
    // fornitori diversi in momenti diversi: il titolo dice chi riceve i dati anche dopo il rifiuto e chi solo dopo
    // l'accettazione, invece di attribuire a tutti il momento più grave
    const rejWho = vendors(base.filter(isReject));
    const vk = (f: Finding) => vendorKey((f.subjects ?? [])[0] ?? '');
    const rejKeys = new Set(base.filter(isReject).map(vk));
    const onlyAfter = vendors(base.filter((f) => !isReject(f) && !rejKeys.has(vk(f))));
    const split = afterReject && rejWho && onlyAfter ? `Dati inseriti nei moduli arrivano a terzi: a ${rejWho} anche dopo il rifiuto; a ${onlyAfter} dopo l'accettazione` : '';
    items.push(
      boost(
        item(
          certain.length
            ? `${split || `Dati inseriti nei moduli arrivano a ${who}${afterReject ? ', anche dopo il rifiuto' : ''}`}${replay ? ' (anche nella registrazione della sessione)' : ''}`
            : `Valori che possono essere dati personali (dai moduli) inviati a ${who}${afterReject ? ', anche dopo il rifiuto' : ''}: da verificare`,
          pii,
        ),
        100,
      ),
    );
    take(pii);
  }

  // ripetuto: un punto a sé; visto in poche ripetizioni o in una sola navigazione manuale: va con i fatti da confermare
  const granted = findings.filter((f) => f.ruleId === 'consenso-concesso-dopo-rifiuto' && !rare(f) && !f.repeats?.manual);
  if (granted.length) {
    items.push(boost(item('Dopo il rifiuto, Google riceve "consenso pubblicitario concesso"', granted), 50));
    take(granted);
  }

  // Strumenti dichiarati tecnici e "sempre attivi": si separano i comportamenti opposti. Gli strumenti attivi anche senza
  // consenso (prima della scelta, dopo il rifiuto o la chiusura) sono una causa; quelli che compaiono solo dopo
  // l'accettazione, e restano dopo la revoca, un'altra.
  const declaredTech = new Set(findings.filter((f) => DECLARED_TECH.includes(f.ruleId)).flatMap((f) => (f.subjects ?? []).map(vendorKey)));
  if (declaredTech.size) {
    const WITHOUT_CONSENT = new Set(['prima della scelta', 'dopo il rifiuto', 'dopo la chiusura con la X']);
    const isTrackingOf = (f: Finding) => TRACKING.includes(f.ruleId) && f.ruleId !== 'tecnico-solo-dopo-consenso' && !weak(f) && !rare(f) && !manualOnly(f) && (f.subjects ?? []).some((x) => declaredTech.has(vendorKey(x)));
    const vendorOf = (f: Finding) => vendorKey((f.subjects ?? [])[0] ?? '');
    const tracking = findings.filter((f) => free(f) && isTrackingOf(f));
    const withoutConsentVendors = new Set(tracking.filter((f) => WITHOUT_CONSENT.has(PHASE[f.ruleId] ?? '')).map(vendorOf));
    const allAfter = findings.filter((f) => free(f) && f.ruleId === 'tecnico-solo-dopo-consenso');
    // un fornitore già attivo senza consenso non compare due volte: i suoi elementi "solo dopo il consenso" restano nella
    // sua scheda e nello stesso punto, senza aggiungere il momento "solo dopo il consenso" alla frase
    const attached = allAfter.filter((f) => withoutConsentVendors.has(vendorOf(f)));
    const onlyAfter = allAfter.filter((f) => !withoutConsentVendors.has(vendorOf(f)));
    const afterOnlyVendors = new Set(onlyAfter.map(vendorOf));
    // a) attivi senza consenso: incoerenza di categoria e tracciamenti dei fornitori attivi anche senza consenso
    const always = [...findings.filter((f) => free(f) && f.ruleId === 'categoria-incoerente'), ...tracking.filter((f) => !afterOnlyVendors.has(vendorOf(f))), ...attached];
    if (always.length) {
      const names = [...new Set(always.flatMap((f) => (f.subjects ?? []).map(vendorKey)).filter((v) => declaredTech.has(v) && (withoutConsentVendors.has(v) || !afterOnlyVendors.has(v))))];
      const phases = phasesOf(always.filter((f) => f.ruleId !== 'categoria-incoerente' && f.ruleId !== 'tecnico-solo-dopo-consenso'));
      // gli elementi che compaiono solo dopo il consenso dicono il contrario di "attivi senza consenso": restano nelle
      // loro schede ma non sono citati da questo punto
      const shownAlways = always.filter((f) => f.ruleId !== 'tecnico-solo-dopo-consenso');
      const alwaysItem = item(`Strumenti ${kindsText(shownAlways)} in una categoria dichiarata tecnica e sempre attiva (${listIt(names)})${phases.length ? `: attivi ${listIt(phases)}` : ''}`, shownAlways);
      // il momento "solo dopo il consenso" è di un altro comportamento: non entra nella riga di contesto di questo punto
      items.push({ ...alwaysItem, moments: momentsOf(shownAlways) });
      take(always);
    }
    // b) compaiono solo dopo il consenso: elementi dichiarati tecnici e tracciamenti degli stessi fornitori
    const after = [...onlyAfter, ...tracking.filter((f) => afterOnlyVendors.has(vendorOf(f)) && free(f))];
    if (after.length) {
      const names = [...new Set(onlyAfter.map(vendorOf))];
      const persists = after.some((f) => f.ruleId === 'attivazione-dopo-revoca') || onlyAfter.some((f) => /restano dopo la revoca|anche nella sessione con revoca/i.test(`${f.headline ?? ''} ${f.description}`));
      const afterItem = item(`Elementi dichiarati tecnici e "sempre attivi" che compaiono solo dopo l'accettazione del consenso (${listIt(names)})${persists ? ' e restano dopo la revoca' : ''}`, after);
      // il titolo dice "restano dopo la revoca": il momento entra anche nel testo del fatto (lo dice la scheda, non la regola)
      items.push(persists && !afterItem.moments.includes('dopo la revoca') ? { ...afterItem, moments: [...afterItem.moments, 'dopo la revoca'] } : afterItem);
      take(after);
    }
  }

  const before = findings.filter((f) => free(f) && ['cookie-prima-del-consenso', 'richiesta-tracker-prima-del-consenso'].includes(f.ruleId) && !weak(f) && !rare(f) && !manualOnly(f));
  const isMkt = (f: Finding) => MARKETING.test(f.description) && !/\((statistica|registrazione sessioni)/.test(f.description);
  const mkt = before.filter(isMkt);
  if (mkt.length) {
    const ids = mkt.some((f) => f.evidenceLevel === 'identificativo');
    items.push(item(labelled(`${ids ? 'Identificativi e invio di dati a strumenti pubblicitari' : 'Invio di dati a strumenti pubblicitari'} ${beforeText(mkt)}`, vendors(mkt)), mkt));
    take(mkt);
  }
  const stats = before.filter((f) => !isMkt(f));
  if (stats.length) {
    // il titolo nomina solo ciò che c'è: statistica, registrazione delle sessioni o entrambe
    const rec = stats.some((f) => /registrazione sessioni/.test(f.description));
    const st = stats.some((f) => !/registrazione sessioni/.test(f.description));
    const what = rec && st ? 'Statistica e registrazione delle sessioni' : rec ? 'Registrazione delle sessioni' : 'Statistica';
    items.push(item(labelled(`${what} ${beforeText(stats)}`, vendors(stats)), stats));
    take(stats);
  }

  // Senza fornitori identificati il punto non lascia un elenco vuoto dopo i due punti: usa il testo alternativo
  for (const [rule, label, empty] of [
    ['attivazione-dopo-rifiuto', 'Dopo il rifiuto restano attivi', 'Dopo il rifiuto restano attivi strumenti non tecnici'],
    ['attivazione-dopo-chiusura', 'Dopo la chiusura del banner con la X sono attivi', 'Dopo la chiusura del banner con la X sono attivi strumenti non tecnici'],
    ['attivazione-dopo-revoca', 'Dopo la revoca del consenso restano attivi', 'Dopo la revoca del consenso restano attivi strumenti non tecnici'],
    ['personalizzazione-non-rispettata', 'Con il consenso alle sole statistiche sono attivi anche', 'Con il consenso alle sole statistiche sono attivi anche strumenti di altre categorie'],
  ] as const) {
    // identificativi solo rimasti nel browser, invii residui, comportamento uguale al rifiuto (priorità bassa): non sono
    // strumenti che «restano attivi», e la Mappa non li dà per attivi
    const fs = findings.filter((f) => free(f) && f.ruleId === rule && f.severity !== 'bassa' && !weak(f) && !rare(f) && !manualOnly(f));
    if (!fs.length) continue;
    items.push(item(labelled(label, vendors(fs), empty), fs));
    take(fs);
  }

  const banner = findings.filter((f) => free(f) && BANNER.includes(f.ruleId) && (f.severity === 'alta' || f.severity === 'media'));
  if (banner.length) {
    items.push(item(`Banner: ${banner.map((f) => stripHosts(f)).filter((t, i, a) => a.indexOf(t) === i).slice(0, 3).join('; ')}`, banner));
    take(banner);
  }

  // Fatti osservati solo nella navigazione manuale: un punto a sé, da confermare, invece di abbassare i fatti ripetuti
  const manualOnes = findings.filter((f) => free(f) && f.ruleId !== 'tecnico-solo-dopo-consenso' && f.headline && (manualOnly(f) || (!!f.repeats?.manual && f.ruleId === 'consenso-concesso-dopo-rifiuto')));
  if (manualOnes.length) {
    items.push(boost(item(labelled(`Osservato solo nella navigazione manuale, ${whenOf(manualOnes)}, da confermare`, vendors(manualOnes)), manualOnes), -10));
    take(manualOnes);
  }

  // Prove più deboli o fatti poco ripetuti: restano in sintesi ma in coda, separati dagli altri
  const weakOnes = findings.filter((f) => free(f) && TRACKING.includes(f.ruleId) && weak(f));
  if (weakOnes.length) {
    const who = vendors(weakOnes);
    items.push(boost(item(`Script e contenuti scaricati ${who ? `da ${who} ` : ''}${weakOnes.every((f) => f.noBanner) ? 'in assenza di banner' : whenOf(weakOnes)}, senza raccolta di dati osservata`, weakOnes), -15));
    take(weakOnes);
  }
  // Fatti poco ripetuti con la stessa ripetibilità (es. 1 su 3): di norma nascono nelle stesse sessioni, quindi sono un
  // punto solo, non uno per scheda; mai più che a priorità media, finché una nuova visita non li conferma
  const rareOnes = findings.filter((f) => free(f) && f.headline && rare(f));
  for (const fs of groupBy(rareOnes, (f) => `${f.repeats!.seen}/${f.repeats!.of}`).values()) {
    const { seen, of } = fs[0].repeats!;
    const what = [...new Set(fs.map(stripHosts))];
    // un titolo breve: cosa (segnali di consenso, identificativi o dati) e di chi; il dettaglio è nelle schede
    const signals = fs.some((f) => CONSENT_SIGNALS.includes(f.ruleId));
    const tracking = fs.filter((f) => TRACKING.includes(f.ruleId));
    const parts = [signals ? 'Google riceve segnali di consenso "concesso"' : '', tracking.length ? `${tracking.some((f) => f.evidenceLevel === 'identificativo') ? 'identificativi e dati inviati' : 'dati inviati'} a ${vendors(tracking) || 'strumenti non tecnici'}` : ''].filter(Boolean);
    const title = what.length === 1 ? `${what[0]} (osservato in ${seen} su ${of} ripetizioni)` : `Solo in ${seen} ripetizion${seen === 1 ? 'e' : 'i'} su ${of}, ${whenOf(fs)}: ${parts.length ? parts.join('; ') : what[0]}`;
    const it = boost(item(title, fs), -20);
    items.push(it.severity === 'alta' ? { ...it, severity: 'media' } : it);
    take(fs);
  }

  // Nessun banner: se i tracciamenti dello stesso sito sono già in sintesi "senza alcun meccanismo di consenso", l'assenza
  // del banner è la stessa causa e si aggiunge a quel punto invece di farne uno a sé
  for (const f of findings.filter((x) => free(x) && x.ruleId === 'banner-assente')) {
    const host = hostOf(f.site);
    const target = items.find((it) => it.findings.some((x) => x.noBanner && TRACKING.includes(x.ruleId)) && it.hosts.includes(host));
    if (!target) continue;
    target.findings = [...target.findings, f].sort((a, b) => a.id.localeCompare(b.id));
    take([f]);
  }

  for (const f of findings) if (free(f) && f.headline && (f.severity === 'alta' || f.severity === 'media')) items.push(item(stripHosts(f), [f]));

  return items
    .filter((i) => i.severity === 'alta' || i.severity === 'media')
    .sort((a, b) => b.score - a.score)
    .map((i) => ({ ...i, findings: toCards(i.findings) }));
}

/**
 * Tipi di strumento davvero osservati nelle schede di un punto (statistica, pubblicità, registrazione delle sessioni),
 * letti dalla categoria che le descrizioni riportano: il titolo non nomina tipi che non ci sono.
 */
export function kindsText(fs: Finding[]): string {
  const text = fs.flatMap((f) => [f, ...(f.parts ?? [])]).map((f) => `${f.description} ${f.details.join(' ')}`).join(' ');
  const kinds = [
    /statistic/i.test(text) ? 'statistica' : '',
    /marketing|pubblicit/i.test(text) ? 'pubblicità' : '',
    /registrazione (delle )?sessioni|session replay|heatmap/i.test(text) ? 'registrazione delle sessioni' : '',
  ].filter(Boolean);
  if (!kinds.length) return 'non tecnici';
  return `di ${kinds.length === 1 ? kinds[0] : `${kinds.slice(0, -1).join(', ')} o ${kinds[kinds.length - 1]}`}`;
}
