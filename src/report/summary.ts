import type { Finding, Severity } from '../types.js';
import { repeatsShort } from './repeats.js';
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
const BANNER = ['evidenza-asimmetrica', 'struttura-banner', 'rifiuto-non-al-primo-livello', 'categorie-preattivate', 'categorie-non-presentate', 'revoca-non-trovata'];
const PHASE: Record<string, string> = {
  'cookie-prima-del-consenso': 'prima della scelta',
  'richiesta-tracker-prima-del-consenso': 'prima della scelta',
  'consent-mode-senza-consenso': 'prima della scelta',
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
      const v2 = sub.length === 1 && sub[0] ? `${v} ${sub[0]}` : v;
      return notes.length === 1 && notes[0] ? `${v2} (${notes[0]})` : v2;
    }),
  );
}

/** Momento in cui i dati dei moduli arrivano al fornitore, dalla scheda: dopo il rifiuto, solo dopo l'accettazione, altro. */
const piiMoment = (f: Finding): 'rifiuto' | 'accettazione' | '' =>
  /dopo il rifiuto/.test(f.headline ?? '') || f.scenario === 'rifiuta' ? 'rifiuto' : (f.key ?? '').includes('|dopo-accettazione') ? 'accettazione' : '';

/**
 * Destinatari dei dati dei moduli, per momento: «Meta e Google dopo il rifiuto; TikTok solo dopo l'accettazione». Un
 * fornitore visto dopo il rifiuto sta solo in quel gruppo; un solo momento per tutti si dice in coda.
 */
function piiWho(fs: Finding[]): string {
  const of = (m: string) => fs.filter((f) => piiMoment(f) === m);
  const vendorsOf = (list: Finding[]) => new Set(list.flatMap((f) => (f.subjects ?? []).slice(0, 1).map(vendorKey)));
  const rej = vendorsOf(of('rifiuto'));
  const other = new Set([...vendorsOf(of(''))].filter((v) => !rej.has(v)));
  const acc = new Set([...vendorsOf(of('accettazione'))].filter((v) => !rej.has(v) && !other.has(v)));
  const several = [rej, other, acc].filter((x) => x.size).length > 1;
  const before = of('').every((f) => f.scenario === 'nessuna-azione');
  const groups = [
    rej.size ? `${listIt([...rej])}${several ? ' dopo il rifiuto' : ', anche dopo il rifiuto'}` : '',
    other.size ? `${listIt([...other])}${several && before ? ' prima della scelta' : ''}` : '',
    acc.size ? `${listIt([...acc])}${several ? ' solo dopo l\'accettazione' : ', solo dopo l\'accettazione'}` : '',
  ].filter(Boolean);
  return groups.join('; ');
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
export function summaryItems(input: Finding[], o: { repetitionOf?: (f: Finding) => number | undefined } = {}): SummaryItem[] {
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
    const replay = base.some((f) => /Session Replay/.test(f.headline ?? ''));
    // tutte le schede sono un fatto solo (stessa causa: i moduli passano i dati a terzi); il titolo dice per chi in quale
    // momento, senza «anche dopo il rifiuto» per i fornitori visti solo dopo l'accettazione
    const head = certain.length ? 'Dati inseriti nei moduli arrivano a' : 'Valori che possono essere dati personali (dai moduli) inviati a';
    const tail = `${replay ? ' (anche nella registrazione della sessione)' : ''}${certain.length ? '' : ': da verificare'}`;
    items.push(boost(item(`${head} ${piiWho(base) || 'terze parti'}${tail}`, pii), 100));
    take(pii);
  }

  const granted = findings.filter((f) => f.ruleId === 'consenso-concesso-dopo-rifiuto');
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
      const alwaysItem = item(`Strumenti dichiarati tecnici e "sempre attivi" ma ${kindsText(shownAlways)} (${listIt(names)})${phases.length ? `: attivi ${listIt(phases)}` : ''}`, shownAlways);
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
    items.push(item(labelled(`${ids ? 'Identificativi e raccolte pubblicitarie' : 'Raccolte pubblicitarie'} ${beforeText(mkt)}`, vendors(mkt)), mkt));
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
    const fs = findings.filter((f) => free(f) && f.ruleId === rule && !weak(f) && !rare(f) && !manualOnly(f));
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
  const manualOnes = findings.filter((f) => free(f) && f.ruleId !== 'tecnico-solo-dopo-consenso' && manualOnly(f));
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
  // Fatti visti in una sola ripetizione, e nella stessa ripetizione dello stesso sito (es. consenso Google aggiornato a
  // «concesso» prima della scelta e identificativi Google scritti nelle stesse sessioni): un punto solo, al massimo «media»
  const repOf = (f: Finding) => (f.repeats?.in?.length === 1 ? f.repeats.in[0] : o.repetitionOf?.(f));
  const once = findings.filter(
    (f) => free(f) && !!f.repeats && !f.repeats.manual && f.repeats.of > 1 && f.repeats.seen === 1 && (f.severity === 'alta' || f.severity === 'media') && (!!f.headline || TRACKING.includes(f.ruleId)) && (f.sites?.length ?? 1) <= 1 && repOf(f) !== undefined,
  );
  const sameRep = new Map<string, Finding[]>();
  for (const f of once) {
    const k = `${hostOf(f.site)}|${repOf(f)}|${f.repeats!.of}`;
    sameRep.set(k, [...(sameRep.get(k) ?? []), f]);
  }
  for (const g of sameRep.values()) {
    if (g.length < 2) continue;
    const titles = [...new Set(g.map(stripHosts))];
    const it = item(`Osservati insieme in una sola ripetizione su ${g[0].repeats!.of} (${hostOf(g[0].site)}): ${titles.join('; ')}`, g);
    const capped = it.severity === 'alta';
    items.push({ ...boost(it, -20 - (capped ? 10 : 0)), severity: capped ? 'media' : it.severity });
    take(g);
  }
  const rareOnes = findings.filter((f) => free(f) && TRACKING.includes(f.ruleId) && rare(f));
  for (const f of rareOnes) {
    items.push(boost(item(`${stripHosts(f)} (osservato in ${f.repeats!.seen} su ${f.repeats!.of} esecuzioni)`, [f]), -20));
    take([f]);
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

/** Regole dei tracciamenti che una categoria «sempre attiva» con strumenti non tecnici spiega: attivi senza consenso. */
const CAUSED_BY_ALWAYS_ACTIVE = new Set(['cookie-prima-del-consenso', 'richiesta-tracker-prima-del-consenso', 'attivazione-dopo-rifiuto', 'attivazione-dopo-chiusura', 'attivazione-dopo-revoca', 'personalizzazione-non-rispettata']);
const SEV_ORDER: Severity[] = ['alta', 'media', 'bassa', 'informativa'];

/**
 * Priorità coerenti tra causa ed effetti: la scheda «Strumenti di … in una categoria dichiarata sempre attiva» spiega
 * perché gli stessi strumenti sono attivi prima della scelta o dopo il rifiuto, quindi non può avere priorità più bassa
 * delle schede che ne derivano (stessi strumenti, stesso sito). Si alza alla più alta tra quelle, e la scheda lo dice.
 * Modifica le schede ricevute e le restituisce; idempotente.
 */
export function alignCauseSeverity(findings: Finding[]): Finding[] {
  const flat = findings.flatMap((f) => (f.parts?.length ? f.parts.map((p) => ({ card: f, p })) : [{ card: f, p: f }]));
  const hosts = (f: Finding) => new Set((f.sites?.length ? f.sites : [f.site]).map(hostOf));
  for (const cause of findings) {
    if (cause.ruleId !== 'categoria-incoerente' || !/sempre attiva/.test(`${cause.ruleTitle} ${cause.headline ?? ''}`) || !cause.subjects?.length) continue;
    const tools = new Set(cause.subjects.map(vendorKey));
    const where = hosts(cause);
    const effects = flat.filter(
      ({ card, p }) => card !== cause && CAUSED_BY_ALWAYS_ACTIVE.has(p.ruleId) && tools.has(vendorKey(p.subjects?.[0] ?? '')) && [...hosts(p)].some((h) => where.has(h)),
    );
    if (!effects.length) continue;
    const top = SEV_ORDER[Math.min(...effects.map(({ p }) => SEV_ORDER.indexOf(p.severity)))];
    if (SEV_ORDER.indexOf(top) >= SEV_ORDER.indexOf(cause.severity)) continue;
    cause.severity = top;
    const note = `Priorità allineata a quella dei rilievi sugli stessi strumenti (${listIt([...tools])}) attivi senza consenso, che questa categoria spiega.`;
    if (!cause.details.includes(note)) cause.details = [...cause.details, note];
  }
  return findings;
}
