/**
 * Termini interni dello strumento (nomi degli adattatori, opzioni della configurazione, comandi) che arrivano nel testo
 * del rapporto dai dati raccolti: interazione con il banner, tentativi, percorso della revoca, note della scoperta,
 * fonte della classificazione. Il rapporto è per il cliente: qui diventano parole comuni. I dati (dati.json, CSV)
 * restano come sono.
 */

/** Nome con cui il gestore del consenso si presenta, per id di adattatore (vedi cmp/adapters). */
const CMP_NAMES: Record<string, string> = {
  onetrust: 'OneTrust',
  cookiebot: 'Cookiebot',
  iubenda: 'iubenda',
  didomi: 'Didomi',
  usercentrics: 'Usercentrics',
  cookieyes: 'CookieYes',
  complianz: 'Complianz',
  hubspot: 'HubSpot',
  'vanilla-cookieconsent': 'vanilla-cookieconsent',
  avacy: 'Avacy',
  tcf: 'IAB TCF',
};

const cmpName = (id: string) => CMP_NAMES[id.toLowerCase()] ?? id;

const RULES: [RegExp, string | ((...m: string[]) => string)][] = [
  // «adattatore:onetrust (API)» nel metodo, nell'esito, nei tentativi e nel percorso della revoca
  [/\badattatore:([\w-]+)(\s*\(API\))?/g, (_m, id, api) => `comandi del gestore ${cmpName(id)}${api ? ' (interfaccia di programmazione del gestore)' : ''}`],
  // fonte delle categorie del banner («adattatore OneTrust»)
  [/\badattatore (OneTrust|Cookiebot|iubenda|Didomi|Usercentrics|CookieYes|Complianz|HubSpot|Avacy|vanilla-cookieconsent|IAB TCF v2)\b/g, (_m, n) => `configurazione del gestore ${n}`],
  // fonte della classificazione di cookie e domini
  [/\belenco curato Scookie\b/g, "elenco di classificazione dello strumento"],
  // opzioni della configurazione citate nelle note della scoperta e nei limiti
  [/\s*\((?:opzione\s+)?(?:<code>)?(?:pagineExtra|uaNormale|scenari\.saltaSenzaBanner)(?:<\/code>)?\)/g, ''],
  [/\bcon l'opzione uaNormale\b/g, 'con un browser che non si dichiara automatizzato'],
  // comando di consegna dei file grezzi
  [/la copia prodotta dal comando "consegna", che li toglie/g, 'la copia per la consegna, da cui sono tolti'],
];

/** Testo del rapporto senza termini interni. Va applicato al testo HTML (non agli script dell'HTML interattivo). */
export function clientText(html: string): string {
  return RULES.reduce((t, [re, to]) => t.replace(re, to as never), html);
}

/** Termini interni che non devono comparire nel testo per il cliente (per i test e i controlli). */
export const INTERNAL_TERMS = /adattatore:|elenco curato Scookie|scenari\.saltaSenzaBanner|uaNormale|pagineExtra|comando "consegna"/;
