import { z } from 'zod';
import { TEST_TYPES } from '../util/pii.js';

/** Espressione regolare scritta dall'utente: deve essere valida già al salvataggio, non fallire durante l'audit. */
const regexString = z.string().refine(
  (v) => {
    try {
      new RegExp(v, 'i');
      return true;
    } catch {
      return false;
    }
  },
  { message: 'espressione regolare non valida' },
);

const bannerSchema = z
  .object({
    /** Selettore CSS (o Playwright) del pulsante di rifiuto al primo livello. */
    rifiuta: z.string().optional(),
    /** Selettore del pulsante "accetta tutti". */
    accetta: z.string().optional(),
    /** Selettore del pulsante che apre le preferenze (secondo livello). */
    preferenze: z.string().optional(),
    /** Selettore del pulsante di rifiuto/salvataggio dentro le preferenze. */
    rifiutaNellePreferenze: z.string().optional(),
    /** Selettore dell'iframe che contiene il banner, se c'è. */
    frame: z.string().optional(),
    /** Selettore di un elemento che indica che il banner è visibile. */
    contenitore: z.string().optional(),
    /** Attesa extra (ms) prima di cercare il banner. */
    attesa: z.number().int().nonnegative().optional(),
  })
  .strict();

const siteSchema = z
  .object({
    url: z.url(),
    /** Etichetta leggibile nel report. */
    nome: z.string().optional(),
    /** Legge robots.txt e sitemap.xml per scoprire le pagine. */
    sitemap: z.boolean().default(true),
    /** Segue i link interni della home per scoprire le pagine. */
    seguiLink: z.boolean().default(true),
    /** URL aggiunte a mano (es. step del preventivo). Sempre incluse. */
    pagineExtra: z.array(z.string()).default([]),
    /**
     * Esplorazione con clic (pulsanti, menu, schede) per trovare pagine assenti da sitemap e link:
     * auto = solo se la scoperta trova poche pagine; sempre; no.
     */
    esplora: z.enum(['auto', 'sempre', 'no']).default('auto'),
    /** Se true usa solo la home e le pagine extra. */
    soloPagineExtra: z.boolean().default(false),
    /** Esclude dal campione automatico le pagine vietate da robots.txt (le pagine extra restano). */
    rispettaRobots: z.boolean().default(true),
    /** Pattern (regex sul path) da escludere dal campione. */
    escludi: z.array(regexString).default([]),
    /** URL della cookie policy (documentata nel report). */
    cookiePolicy: z.string().optional(),
    /** File CSV o YAML con l'elenco dichiarato, se non leggibile dal CMP. */
    dichiarati: z.string().optional(),
    /** Selettori manuali del banner: hanno la precedenza su adattatori ed euristica. */
    banner: bannerSchema.optional(),
    /**
     * Navigazione manuale assistita, per i flussi che il tool non sa percorrere (es. preventivo con moduli):
     * il browser si apre visibile, il tool esegue la scelta sul banner e poi l'operatore naviga a mano
     * seguendo le istruzioni, fino al pulsante "Ho finito". Tutto viene registrato come nelle altre sessioni.
     */
    navigazioneManuale: z
      .object({
        istruzioni: z.string().min(1),
        /** Pagina da cui partire (percorso o URL); predefinita: la prima del campione. */
        partenza: z.string().optional(),
        scenari: z.array(z.enum(['nessuna-azione', 'rifiuta', 'accetta'])).min(1).default(['rifiuta', 'accetta']),
        maxMinuti: z.number().positive().max(60).default(10),
        /**
         * Quando chiedere la navigazione: "inizio" (predefinito) le fa tutte prima dell'analisi, così dopo i primi minuti
         * si può lasciare il computer; "al-sito" la chiede solo quando inizia l'analisi di questo sito.
         */
        momento: z.enum(['inizio', 'al-sito']).default('inizio'),
      })
      .strict()
      .optional(),
  })
  .strict();

export const configSchema = z
  .object({
    /** Nome del cliente: il titolare dei siti verificati (dà il nome alle cartelle delle esecuzioni). */
    cliente: z.string(),
    /**
     * Chi ha commissionato la verifica, se diverso dal titolare dei siti (es. lo studio legale del cliente).
     * Nel rapporto: "Committente" è questo valore; "Titolare dei siti verificati" è il cliente.
     */
    committente: z.string().optional(),
    /** Cartella in cui creare le esecuzioni. */
    output: z.string().default('./runs'),
    browser: z
      .object({
        headless: z.boolean().default(true),
        locale: z.string().default('it-IT'),
        timezone: z.string().default('Europe/Rome'),
        viewport: z
          .object({ width: z.number().int(), height: z.number().int() })
          .default({ width: 1366, height: 900 }),
        /** Testo aggiunto allo user agent standard per dichiarare l'audit. */
        userAgentSuffix: z.string().default('ScookieAudit/0.1'),
        /** User agent completo (sostituisce quello standard). */
        userAgent: z.string().optional(),
        /**
         * Esecuzione di controllo: user agent come quello di un browser normale (senza "HeadlessChrome" e senza
         * la dichiarazione dell'audit) e navigator.webdriver a false, come in un browser non automatizzato. Serve a verificare se sistemi anti-bot o verifiche alterano i risultati;
         * il report lo indica. Da usare insieme a headless: false.
         */
        uaNormale: z.boolean().default(false),
        /** Paese da cui deve partire la navigazione (codice ISO a 2 lettere). Viene verificato all'avvio. */
        paeseUscita: z.string().length(2).default('IT'),
        /**
         * Verifica del paese di uscita: avvisa (default) segnala la differenza nel report,
         * blocca interrompe l'esecuzione, no disattiva la verifica.
         */
        verificaUscita: z.enum(['avvisa', 'blocca', 'no']).default('avvisa'),
        /** Servizio che restituisce ip= e loc= (formato /cdn-cgi/trace di Cloudflare). */
        servizioUscita: z.string().default('https://www.cloudflare.com/cdn-cgi/trace'),
        /** Proxy opzionale, es. per uscire da un paese specifico. */
        proxy: z.string().optional(),
        /**
         * Browser da usare: chromium (incluso), chrome o msedge (installati sul computer).
         * Con headless: false il browser è visibile: alcuni siti protetti da sistemi anti-bot si comportano
         * diversamente con i browser "senza finestra". Lo user agent continua a dichiarare l'audit.
         */
        canale: z.enum(['chromium', 'chrome', 'msedge']).default('chromium'),
        /** Percorso dell'eseguibile Chromium, se diverso da quello di Playwright. */
        executablePath: z.string().optional(),
        /** Solo per test: regole di risoluzione host di Chromium. */
        hostResolverRules: z.string().optional(),
      })
      .strict()
      .default({
        headless: true,
        canale: 'chromium',
        uaNormale: false,
        locale: 'it-IT',
        timezone: 'Europe/Rome',
        viewport: { width: 1366, height: 900 },
        userAgentSuffix: 'ScookieAudit/0.1',
        paeseUscita: 'IT',
        verificaUscita: 'avvisa',
        servizioUscita: 'https://www.cloudflare.com/cdn-cgi/trace',
      }),
    /** Protocollo di osservazione: identico per ogni pagina e sessione. */
    protocollo: z
      .object({
        timeoutNavigazione: z.number().int().positive().default(45000),
        /**
         * Durata massima di una sessione: oltre, viene interrotta e i dati raccolti fin lì restano nel report, con la
         * sessione segnata come incompleta. È il minimo: per i percorsi lunghi (es. "revoca", che visita le pagine due
         * volte) il tetto cresce con il numero di visite previste, e una sessione fermata si ripete una volta con il doppio.
         */
        timeoutSessione: z.number().int().positive().default(300000),
        attesaDopoCaricamento: z.number().int().nonnegative().default(4000),
        scroll: z.boolean().default(true),
        attesaDopoScroll: z.number().int().nonnegative().default(2000),
        attesaDopoScelta: z.number().int().nonnegative().default(4000),
        /** Pausa tra una sessione e l'altra (navigazione lenta). */
        pausaTraSessioni: z.number().int().nonnegative().default(3000),
      })
      .strict()
      .default({
        timeoutNavigazione: 45000,
        timeoutSessione: 300000,
        attesaDopoCaricamento: 4000,
        scroll: true,
        attesaDopoScroll: 2000,
        attesaDopoScelta: 4000,
        pausaTraSessioni: 3000,
      }),
    scenari: z
      .object({
        /**
         * percorso: "nessuna azione" su ogni pagina; "rifiuta" e "accetta" una volta per sito
         * partendo dalla home e navigando le altre pagine del campione.
         * per-pagina: tutti e tre gli scenari su ogni pagina campionata.
         */
        modalita: z.enum(['percorso', 'per-pagina']).default('percorso'),
        /** Pagine da visitare dopo la scelta (minimo 1). */
        pagineDopoScelta: z.number().int().min(1).default(3),
        /**
         * Quante volte ripetere ogni scenario (1-3), ciascuna con un profilo browser nuovo: le schede dicono
         * in quante esecuzioni su quante il fatto si è osservato. Il tempo dell'audit si moltiplica.
         */
        ripetizioni: z.number().int().min(1).max(3).default(1),
        /**
         * Scenari da eseguire. personalizza = accetta solo la categoria statistica (per i CMP che lo consentono in modo
         * affidabile); revoca = accetta, poi revoca il consenso dal link nella pagina e rifiuta.
         */
        attivi: z
          .array(z.enum(['nessuna-azione', 'rifiuta', 'accetta', 'personalizza', 'revoca', 'chiudi']))
          .default(['nessuna-azione', 'rifiuta', 'accetta', 'personalizza', 'revoca', 'chiudi']),
        /**
         * Se in nessuna sessione "nessuna azione" valida di un sito compare un banner o un gestore del consenso (anche
         * riconosciuto dall'euristica), gli scenari con scelta (rifiuta, accetta, personalizza, revoca, chiudi) per quel
         * sito non si eseguono: senza banner non c'è una scelta da fare e le sessioni ripeterebbero "nessuna azione".
         * Con una sola sessione "nessuna azione" se ne fa prima una di conferma. Se il banner compare anche una sola
         * volta, gli scenari si eseguono tutti.
         */
        saltaSenzaBanner: z.boolean().default(true),
      })
      .strict()
      .default({ modalita: 'percorso', pagineDopoScelta: 3, ripetizioni: 1, attivi: ['nessuna-azione', 'rifiuta', 'accetta', 'personalizza', 'revoca', 'chiudi'], saltaSenzaBanner: true }),
    campionamento: z
      .object({
        /** Pagine per tipo nel primo giro di campionamento; se i tipi sono pochi, il campione si completa fino a maxPagine. */
        perTipo: z.number().int().positive().default(2),
        maxPagine: z.number().int().positive().default(15),
        /** Numero massimo di URL lette dalle sitemap. */
        maxUrlSitemap: z.number().int().positive().default(5000),
        /** Tipi di pagina: nome -> regex sul path. Il primo che corrisponde vince. */
        tipi: z.record(z.string(), regexString).default({}),
        /** Limiti dell'esplorazione con clic. In modalità auto parte se si trovano meno di "sePaginaMeno" pagine. */
        esplorazione: z
          .object({
            sePaginaMeno: z.number().int().nonnegative().default(5),
            profondita: z.number().int().min(1).max(4).default(2),
            maxClic: z.number().int().positive().default(40),
            maxPagine: z.number().int().positive().default(25),
            maxSecondi: z.number().int().positive().default(240),
          })
          .strict()
          .default({ sePaginaMeno: 5, profondita: 2, maxClic: 40, maxPagine: 25, maxSecondi: 240 }),
      })
      .strict()
      .default({
        perTipo: 2,
        maxPagine: 15,
        maxUrlSitemap: 5000,
        tipi: {},
        esplorazione: { sePaginaMeno: 5, profondita: 2, maxClic: 40, maxPagine: 25, maxSecondi: 240 },
      }),
    /** Domini (registrabili) da considerare di prima parte oltre a quello del sito. */
    dominiPropri: z.array(z.string()).default([]),
    /** File YAML con norme e collegamento regole -> norme. */
    norme: z.string().optional(),
    /** File YAML aggiuntivo di domini tracker (si somma all'elenco incluso). */
    trackerExtra: z.string().optional(),
    /**
     * Dati di prova inseriti dall'operatore nei moduli durante le navigazioni manuali: elenco di tipo e valore
     * (es. { tipo: email, valore: test@esempio.it }, { tipo: data, valore: 01/01/1990, etichetta: data di nascita }). Il tool li riconosce
     * nelle richieste come prova certa, li riporta in chiaro (sono fittizi o concordati) e distingue i valori che
     * soltanto somigliano a dati personali.
     */
    datiDiProva: z
      .union([
        z.array(
          z
            .object({
              tipo: z.enum(TEST_TYPES),
              valore: z.string().min(1),
              etichetta: z.string().optional(),
            })
            .strict(),
        ),
        // formato precedente, con un campo per tipo: convertito nell'elenco
        z
          .object({ targa: z.string().optional(), dataNascita: z.string().optional(), email: z.string().optional(), codiceFiscale: z.string().optional(), telefono: z.string().optional() })
          .strict()
          .transform((o) =>
            (
              [
                ['targa', o.targa, undefined],
                ['data', o.dataNascita, 'data di nascita'],
                ['email', o.email, undefined],
                ['codice fiscale', o.codiceFiscale, undefined],
                ['telefono', o.telefono, undefined],
              ] as const
            )
              .filter(([, v]) => v)
              .map(([tipo, valore, etichetta]) => ({ tipo, valore: valore!, ...(etichetta ? { etichetta } : {}) })),
          ),
      ])
      .optional(),
    report: z
      .object({
        pdf: z.boolean().default(true),
        /**
         * Corpi delle risposte nei file HAR: tutti, testo (solo risposte testuali fino a 512 KB) o nessuno.
         * I corpi delle richieste (dati inviati ai terzi) restano sempre.
         */
        harContenuti: z.enum(['tutti', 'testo', 'nessuno']).default('testo'),
        /**
         * HAR compressi (.har.gz) e, per le sessioni non citate nelle schede, senza corpi delle risposte:
         * la cartella si consegna più facilmente. Su Mac un doppio clic sul .gz restituisce il .har.
         */
        harCompressi: z.boolean().default(true),
        /**
         * Una scheda per fornitore e dominio con una sezione per momento (prima della scelta, dopo il rifiuto, dopo la X,
         * dopo la revoca), invece di una scheda per ogni momento. Il confronto tra rilevazioni abbina comunque i momenti.
         */
        raggruppaPerFornitore: z.boolean().default(true),
        /**
         * I valori che l'operatore digita nelle navigazioni manuali e che non sono dichiarati in datiDiProva non si sanno
         * fittizi: nel rapporto restano mascherati (nei file HAR e in dati.json sono in chiaro). Con true compaiono in chiaro.
         */
        mostraDatiDigitati: z.boolean().default(false),
        /** Sottotitolo del rapporto (es. "Verifica post-intervento su esempio.it e sottodomini"). */
        sottotitolo: z.string().optional(),
        /** Testo libero da includere nella sezione "Limiti". */
        noteLimiti: z.array(z.string()).default([]),
      })
      .strict()
      .default({ pdf: true, harContenuti: 'testo', harCompressi: true, raggruppaPerFornitore: true, mostraDatiDigitati: false, noteLimiti: [] }),
    siti: z.array(siteSchema).min(1),
  })
  .strict()
  .superRefine((cfg, ctx) => {
    // Ogni sito è identificato dal suo host: due voci sullo stesso host si sommerebbero (sessioni, dichiarati, confronto)
    const seen = new Map<string, number>();
    cfg.siti.forEach((s, i) => {
      let host: string;
      try {
        host = new URL(s.url).host.toLowerCase();
      } catch {
        return;
      }
      const first = seen.get(host);
      if (first !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['siti', i, 'url'],
          message: `${host} è già presente (sito ${first + 1}): ogni host va indicato una volta sola; le altre sezioni dello stesso host (es. /en/) si aggiungono tra le pagine da includere sempre (pagineExtra)`,
        });
      } else seen.set(host, i);
    });
  });

export type AuditConfig = z.infer<typeof configSchema>;
export type SiteConfig = z.infer<typeof siteSchema>;
export type BannerConfig = z.infer<typeof bannerSchema>;
