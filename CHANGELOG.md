# Changelog

## Non rilasciato

- **Campagna su 86 siti reali (dicembre 2026)**: PA, università, editoria, e-commerce, banche, telefonia, sanità, non profit,
  fornitori di CMP. Difetti trovati e corretti (test in `test/campagna-siti-reali.test.ts`).
  - **Pagina d'errore letta come sito**: un 403, 401 o 5xx sulla prima pagina (firewall, limite di richieste) diventava
    «nessun banner e nessuna informativa». Ora la sessione non è valida, il motivo è nel rapporto e gli altri scenari non si
    tentano. Con zero sessioni valide il rapporto dice in apertura che non descrive il sito.
  - **Revoca e rifiuto dal pannello**: «Conferma le mie scelte» si cliccava con le categorie ancora accese, e la chiusura con la
    X valeva come revoca. Ora le categorie si spengono prima di salvare, e la X vale solo se il gestore registra il ritiro.
  - **«Rifiuta e abbonati»**: non si clicca e non si sostituisce con l'API; la scheda dice che il rifiuto gratuito non è
    disponibile, anche quando il banner torna dopo il rifiuto dal pannello.
  - **Riconoscimento del banner**: esclusi menu fissi con la voce «Privacy», finestre con moduli (newsletter, accesso) ed elementi
    fuori schermo; dopo la scelta il banner è «ancora visibile» solo se propone ancora una scelta. Letti i banner fatti di
    componenti annidati (nuovo banner di iubenda) e quelli che chiedono un secondo clic.
  - **Gestori**: nuovo adattatore Axeptio; scelta della sola statistica per iubenda; centro preferenze OneTrust a schede; altri
    testi dei comandi in italiano e inglese; etichette corrette delle categorie.
  - **Consent Mode**: chi riceve solo segnali con consenso negato compare nella Mappa e nelle risposte in breve (prima «non
    osservato», in contraddizione con la scheda). Con la sola statistica accettata, i ping con `ad_storage` negato sono «media» e
    non «alta».
  - **Come riprodurlo**: per la scelta per categoria le istruzioni erano invertite.
  - **Informativa**: scartati il marchio del gestore, i link alla stessa pagina o alla home, i comandi che riaprono la scelta e i
    titoli che contengono «cookie» per caso; accettata quella del gruppo su un altro dominio, se linkata nel piè di pagina.
  - **Scoperta**: se l'indirizzo configurato rimanda alla variante www o a un altro dominio si analizza quello di arrivo, e lo si
    dichiara; prefissi doppi come `/it/it/` riconosciuti.
  - **Fornitori**: un solo nome per la stessa azienda (The Trade Desk, OpenX, Comscore…); riconosciuti Clarity, HubSpot, TikTok,
    Reddit, AdRoll e altri quando scrivono sul dominio del sito.
  - Altri testi: sezioni che si contraddicevano sullo stesso fornitore, HAR non salvato ma citato, forme da email nei corpi
    binari, confronto con un elenco dichiarato che non c'è, scheda per il gestore presente ma banner mai comparso.

- **Correzioni dalla rilettura del rapporto conte.it (13/12/2026).**
  - **Come riprodurlo, per i fatti visti solo a mano** (dati dei moduli): i passi partono dalla pagina dove è stata fatta la
    scelta (può essere un altro sito del dominio), portano al modulo con l'istruzione data all'operatore e non chiedono di
    ricaricare. «Dove» elenca solo le sessioni in cui i dati, o il cookie con il dato, sono stati visti.
  - **Sole risorse scaricate**: il titolo della scheda per fornitore e la sezione dopo la revoca non dicono «attivo».
  - **Dopo la revoca**: se dalle pagine visitate dopo non parte nulla, il titolo dice «sulla pagina in cui si è revocato»;
    l'esempio di una registrazione della sessione è una richiesta di registrazione.
  - Testi: «invio di dati a strumenti pubblicitari», «Meta (Facebook)», titolo sugli strumenti in categoria sempre attiva,
    «1 altra origine», nota sugli screenshot non usati come prova.

- **Momento della scelta e della revoca segnato subito prima del clic.**
  - **Revoca**: il momento era segnato prima di cercare il comando, alcuni secondi prima del clic. Un cookie aggiornato in
    quell'intervallo, con il consenso ancora valido, risultava «riscritto dopo la revoca» con priorità alta. Ora cookie e
    storage si leggono subito prima del clic che ritira il consenso; un tentativo non riuscito non conta come revoca.
  - **Scelta**: un cookie scritto da uno script poco prima del clic su «Rifiuta» risultava scritto dopo il rifiuto. Ciò che
    è scritto per effetto del clic resta «dopo». Se la lettura prima del clic non riesce, la sessione lo dichiara nelle
    anomalie.
  - **Apertura delle preferenze**: ciò che compare dopo averle aperte, prima di scegliere, ha un momento proprio («dopo
    l'apertura delle preferenze»), anche nei passi per riprodurlo. I testi delle rilevazioni già fatte non cambiano.

- **Revisione, ripetizioni, impronta delle prove e siti eseguiti.**
  - **Rapporto rivisto durante un audit**: generarlo cambiava i dati di prova dell'audit in corso (sono comuni a tutto il
    processo). Ora le due operazioni non si sovrappongono: il pulsante è disattivato con il motivo e la bozza della
    revisione si può sempre salvare.
  - **Ripetizione non riuscita**: se la ripetizione di una sessione senza banner, o la sessione di conferma, è bloccata o
    non raggiunge il sito, resta la prima sessione, che è valida; il tentativo è tra le scartate e nelle anomalie.
  - **Impronta delle prove su Windows**: i file di `evidenze/` erano contati due volte e l'impronta in copertina non era
    quella ricalcolabile dal manifest. Per le rilevazioni già fatte il rapporto rivisto riporta quella corretta e lo dice.
  - **Audit su una parte dei siti**: il rapporto rigenerato, rivisto o consegnato elencava anche i siti non visitati. I
    siti eseguiti sono ora in `raccolta.json` (`sitiEseguiti`); per le rilevazioni precedenti valgono quelli della scoperta.

- **Rapporto pronto per la consegna al DPO e al cliente.**
  - **Prima pagina con le risposte in breve**: per ogni sito, tracciamenti attivi prima della scelta, dopo il rifiuto e
    dopo la revoca (con i fornitori e le ripetizioni, collegati alle schede), dati inseriti nei moduli inviati a terzi, e
    cosa non è stato verificato (scenari non eseguiti, siti senza moduli compilati, schede non verificate).
  - **Priorità come proposta tecnica**: accanto a ogni priorità, «Priorità tecnica proposta, qualificazione giuridica a
    cura del DPO»; i riferimenti normativi delle schede sono «norme pertinenti indicate dallo strumento».
  - **«Ripetuto in 3 ripetizioni su 3»** al posto di «confermato automaticamente», che si leggeva come verificato da una
    persona. I `revisione.csv` già compilati con la nota precedente restano validi.
  - **«Non verificato»**: nel rapporto rivisto le schede senza esito o «da verificare» sono segnate così, anche nei fatti
    della Parte A; il rapporto non rivisto lo dichiara in testa.

- **Correzioni dalla revisione esterna del rapporto conte.it (10/12/2026).**
  - **Percorso registrato, campi con maschera** (causa del replay fermo al passo 3 su conte.it): la data di nascita
    della home usa Inputmask, che scrive il valore con eventi non dell'utente; il registratore li scartava e il percorso
    non conteneva la data, così il sito mostrava l'avviso «Inserisci la targa… e la data di nascita». Ora il campo si
    segna come compilato dai tasti premuti (o dall'incolla) e il valore si registra all'uscita. Nel replay, se il campo
    non contiene il valore inserito tutto insieme, lo si riscrive un tasto alla volta. **I percorsi registrati prima di
    questa correzione vanno registrati di nuovo.**
  - **Prova del percorso registrato**: subito dopo le navigazioni manuali, e prima di salvarlo, il percorso si rigioca
    una volta mentre l'operatore è al computer. Se si ferma: passo, testo della pagina e schermata nel registro, e una
    nuova navigazione per registrarlo di nuovo; se anche questa non si rigioca, il percorso non si salva e le
    ripetizioni si fanno a mano subito, contate come ripetizioni (`manual.repeated`). Un percorso salvato in un audit
    precedente si prova all'inizio: se non si rigioca più si torna alla navigazione manuale.
  - **Percorso registrato**: con più elementi uguali (es. una copia nascosta per dispositivi mobili) si usa quello
    visibile, non il primo nel codice della pagina. Se l'elemento manca, il motivo dice se è nascosto o assente e se la
    pagina è rimasta su un sito diverso da quello della registrazione (il passo precedente non ha portato avanti).
  - **Anomalie delle sessioni mai entrate nel loro sito** (es. il percorso interrotto su www): restano nella colonna
    `errori` di `sessioni.csv`, prima sparivano con la sessione originale.
  - **Origine delle richieste (Initiator)**: lo script che ha avviato ogni richiesta, con la catena fino allo script che
    lo ha caricato (es. il contenitore GTM), è letto dal protocollo di Chromium: colonna `avviata_da` di
    `richieste.csv` e sezione «Da dove nasce» delle schede. Gli identificativi GTM si cercano anche negli script.
  - **Revoca come il rifiuto**: la priorità non scende più a «bassa»; la revoca che non interrompe il tracciamento
    pesa come il mancato blocco al rifiuto (art. 7.3 GDPR).
  - **Dati del modulo solo dopo l'accettazione**: scheda distinta da quella del rifiuto, con testo e norme propri
    (art. 5 e 6 GDPR: minimizzazione e base giuridica, non consenso ai cookie). Caso `dopoAccettazione` in `norme.yaml`.
  - **Elementi tecnici solo dopo il consenso**: la scheda nomina il sito e dice se su un altro sito dello stesso
    dominio lo stesso elemento compare già prima della scelta (es. FPGSID su www e su app).

- **Ripetibilità coerente, Parte A completa, storage dopo la scelta, revisione con triage (rilevazione conte.it 09/12/2026).**
  - **Una sola fonte di ripetibilità** (`repeatsFor`) per Mappa, fatti principali, schede e colonna «osservato» di
    `rilievi.csv`: una ripetizione conta solo se ha il livello di prova dichiarato; «prima della scelta» in tutte le
    sessioni automatiche; i pezzi visti solo nella navigazione manuale escono dai fatti «3/3» e hanno un punto proprio.
    Solidità della prova strumento per strumento; identificativo meno ripetuto dei dati inviati: si dicono entrambe.
  - **Controlli di ripetibilità** (errori): Mappa, fatti e schede devono dire la stessa cosa; «identificativi» solo con
    un cookie o una chiave nei dati. Un loro errore è un difetto dello strumento: `run` e `rigenera` escono con codice 2,
    `consegna` non produce la copia (`…_NON-CONSEGNARE`).
  - **Parte A completa**: tutti i fatti per esteso (non più 8), tutte le aziende nella Mappa (non più 14), tutte le
    discrepanze, i limiti, le norme di ogni fatto e le schede per ruolo; nessun limite di pagine.
  - **Storage dopo la scelta**: dopo rifiuto, chiusura con la X, revoca e scelta per categoria le chiavi di storage
    contano come i cookie (nuove o riscritte: identificativo; solo rimaste: priorità bassa). La raccolta registra per lo
    storage presenza dopo la scelta e riscrittura (colonna `dopo_la_scelta` di `storage.csv`).
  - **Revisione con triage**: `revisione.csv` ha le colonne `verifica` e `motivo`; le schede con prova ripetuta in tutte
    le ripetizioni automatiche e senza cautele arrivano confermate automaticamente (distinte nel rapporto rivisto), le
    altre restano da guardare con il motivo e, nelle schede per fornitore, strumento, momento e sito.
  - Telemetria degli script (metrics.hotjar.io) non conta come raccolta di dati.
  - **Navigazione manuale ripetibile dal primo audit**: il percorso registrato si rigioca già nella stessa esecuzione,
    in ogni ripetizione, e i percorsi rigiocati contano come ripetizioni automatiche (prima valevano come «sessione
    singola»). Il percorso si salva e si rigioca anche con valori personali non dichiarati (scelta dell'operatore:
    segnaposto nel rapporto, tolti dalla consegna). Triage: i dati personali che coincidono con quelli inseriti durante
    la navigazione sono certi e non vanno guardati.

- **Correzioni dalla revisione del rapporto conte.it (08/12/2026).**
  - **Dati di prova e consegna**: i valori digitati dall'operatore e non dichiarati non compaiono più nel rapporto,
    nemmeno mascherati in parte (segnaposto «[targa digitato]»), e la riga «Dati di prova» non li elenca. Nuovo comando
    `consegna`: copia della rilevazione con HAR, raccolta e dati ripuliti (in chiaro, negli indirizzi, in base64, come
    hash), rapporto e manifest rigenerati; la rilevazione originale resta intatta. Gli screenshot delle navigazioni
    manuali sono elencati in `LEGGIMI-CONSEGNA.txt` da controllare a vista.
  - **Elenco dichiarato**: le voci OneTrust ripetute (Cookies e FirstPartyCookies) contano una volta; «Prima parte» /
    «Terze parti» della cookie policy non sono categorie; la Mappa riporta la categoria dichiarata anche per i fornitori
    senza cookie osservati (es. Hotjar); nessuna «doppia dichiarazione» quando la cookie policy incorpora lo stesso elenco.
    Raccolta della descrizione dei gruppi OneTrust, citata nella scheda della categoria sempre attiva.
  - **Sessioni e scenari**: la parte di una sessione attribuita a un altro sito ne prende il nome (anche nelle copie delle
    prove); gli scenari in cui la scelta non c'è stata contano come arrivo senza scelta e non compaiono tra gli scenari
    delle prove; sito senza banner: scenari «non applicabili» e didascalie «pagina all'arrivo: nessun banner».
  - **Testi**: tipi di strumento nel fatto «sempre attivi» secondo le schede; revoca circoscritta alla pagina del clic e
    detta «tentativo di revoca»; tolto «la revoca impedisce nuovi trattamenti»; titoli dopo la revoca precisi (cookie
    riscritto, Session Replay); FPID2/FPLC/FPGSID a Google Analytics e `pagead2…/ccm/` a Google Ads; Stonly
    (identificativo anonimo, `/stat`) come statistica; host da ambiente di sviluppo solo nella sua scheda; «Limiti in
    breve» con percorso registrato interrotto, ripetizione unica e browser automatico.
  - **Controlli di coerenza** nuovi: voci dichiarate ripetute o non osservate oltre il totale, prove da sessioni di un
    altro sito, scenari mai eseguiti tra quelli osservati.

- **Rapporto, coerenza dei dati (blocco A del rifacimento).**
  - Una scheda che riunisce più siti descrive ciascun sito con i suoi numeri (prima valeva la descrizione del primo sito
    con i dettagli di tutti: es. "1 elemento non dichiarato" sopra un elenco di 4). Gli elementi non dichiarati sono
    ripartiti in tracciamento, tecnici o di funzionalità, non classificati, e la somma torna.
  - "Struttura del banner": i comandi si riclassificano alla generazione del rapporto con le regole attuali e con ciò che
    gli scenari hanno cliccato; "Rifiuta Cookie" è riconosciuto come rifiuto (la regola ammetteva solo "Rifiuta i cookie").
    Vale anche rigenerando rilevazioni passate. Dimensioni e colore del pulsante restano non recuperabili dai dati vecchi.
  - Sintesi: ogni punto dice in quale momento avviene il fatto; gli strumenti attivi senza consenso e quelli che compaiono
    solo dopo il consenso sono punti distinti.
  - Orari con il fuso (CET/CEST), nota sugli orari UTC dei file; la rigenerazione mantiene la fine della raccolta.
  - Schede per fornitore: il sito in ogni riga dei momenti. Metodo: spiegazione di come si contano le sessioni.
  - **Dati di prova**: i valori digitati dall'operatore e non dichiarati compaiono mascherati nel rapporto, con avviso
    (`report.mostraDatiDigitati` per mostrarli); identità fittizia predefinita per le navigazioni manuali senza
    `datiDiProva`. Nei file HAR e in `dati.json` i valori digitati restano in chiaro.
- **Rapporto a due livelli (blocco C del rifacimento).** Il rapporto si legge in due modi: Parte A (il quadro, al massimo
  5 pagine) e Parte B (schede tecniche), più quattro appendici (inventario, metodo e perimetro, limiti e anomalie,
  integrità e allegati). Sostituiscono le sezioni "In breve", 1 Sintesi, 3 Rilievi e i riferimenti a numeri di sezione.
  - **Parte A**: scenari (con quelli non applicabili e il motivo), **mappa aziende × momenti** con simboli (● ◐ ○ –) e
    ripetibilità per sito in ogni cella, categoria dichiarata nel banner, screenshot del banner e tabella dichiarato /
    osservato, fatti principali con schema fisso (cosa succede, perché è rilevante, solidità della prova, chi deve
    guardarlo, schede), percorsi di lettura per ruolo, limiti in breve, glossario. Testo da modelli di frase scelti in
    base ai dati; i dati sono in `dati.json` (voce `quadro`).
  - **Parte B**: una scheda per fatto o causa con sette parti fisse (fatto, come riprodurlo, da dove nasce, dove, forza e
    ripetibilità, prove con impronte, riferimenti normativi). "Come riprodurlo" segue il *momento* della scheda (un cookie
    "prima della scelta" visto nella sessione "chiudi" si riproduce senza toccare il banner) e indica cosa guardare in
    DevTools. "Da dove nasce" usa i dati disponibili (contenuto incorporato, identificativi di contenitore, pagina) e
    dichiara quando l'origine non è ricavabile dai dati raccolti.
  - **Stack per azienda**: Google Analytics, Google Ads, DoubleClick e il resto di Google sono una scheda sola con una
    sottosezione per strumento (lo stesso per Meta e Microsoft). **Cambia la numerazione R-xxx e le chiavi di confronto
    nel tempo di queste schede** (le chiavi ora sono per azienda): il confronto con rilevazioni precedenti le vede come
    nuove/non più osservate.
  - Valori lunghi (indirizzi di raccolta, elenchi) abbreviati nel testo, completi negli allegati.
- **Formati di uscita (blocco D del rifacimento).** Tre formati dallo stesso insieme di dati, con la stessa funzione
  di generazione (`src/report/emit.ts`), anche per `rigenera` e per la revisione (`report-rivisto.*`).
  - **PDF con copertina e indice**: copertina (titolare, siti, data, ID della rilevazione, versione dello strumento,
    browser, impronta delle prove), indice con i numeri di pagina reali (due passate; il numero stampato si controlla
    contro le destinazioni scritte nel PDF) e segnalibri, intestazione con l'ID della rilevazione e "Pagina N di M"
    (margin box del CSS di stampa: serve Chromium 131 o successivo, il Chromium incluso lo è). Parte A, Parte B e
    ogni appendice cominciano su una pagina nuova; una scheda che sta in una pagina non si spezza, una più lunga comincia
    su una pagina nuova; righe di tabella, figure e fatti non si spezzano. Se la Parte A supera 5 pagine lo dice il log
    e `manifest.json` (`pdf.pagineParteA`). Il PDF non usa più i margini fissi di Playwright.
  - **`report-interattivo.html`**: file unico, offline, senza risorse esterne (immagini incorporate). Filtri per sito,
    fornitore, scenario, priorità e pubblico (schede, fatti principali, righe della mappa), tabelle ordinabili, mappa
    con le celle collegate alla scheda dell'azienda (il collegamento c'è anche nel PDF), prove ripiegate.
  - **Impronta delle prove** in copertina al posto dell'impronta del manifest: il manifest elenca anche il PDF, quindi
    il PDF non può contenere l'impronta del manifest. `manifest.json` ha ora `improntaProve` (con la regola di calcolo),
    `idRilevazione` (da inizio e titolare, uguale in una copia rigenerata), `rapporti` e `pdf` (pagine, pagine della
    Parte A, indice coerente). `dati.json` ha `idRilevazione` e `filtri` (le dimensioni di filtro di ogni scheda).
  - `rigenera --copia` toglie anche `report-interattivo.html` della cartella originale; l'interfaccia ha il collegamento
    "Interattivo".
- **Controlli di coerenza alla generazione (blocco E del rifacimento).** A ogni generazione (`run`, `rigenera`,
  revisione) il rapporto controlla sé stesso (`src/report/controlli.ts`): i numeri nel testo contro gli elenchi
  (totale, ripartizione, sessioni valide, schede), il banner contro gli scenari eseguiti (la scheda "Struttura del
  banner" non può dare per assente un comando che uno scenario ha usato, la tabella degli scenari non può dire
  "eseguito" ciò che non lo è), scenario e ripetibilità di ogni fatto principale, ogni scheda e ogni collegamento
  citati, ogni prova citata (deve essere tra i file con impronta). Un controllo non riuscito non ferma la
  generazione e non cambia il codice di uscita: compare in un riquadro in cima al rapporto, nel log, nell'appendice 3
  e in `manifest.json` (`controlli`: verifiche eseguite, errori, avvisi). Le parole di giudizio o di consiglio nei
  testi generati sono avvisi sul tono (appendice 3), non errori.
  - Corretto da questi controlli: nella sintesi, il fatto sugli elementi non classificati non diceva in quale
    momento avviene; ora dice "prima della scelta e dopo il rifiuto" (o "in assenza di banner").
    Un secondo sito (Cookiebot) ne ha mostrati altri due, anch'essi corretti: il segnale di Consent Mode negato "dopo il
    rifiuto" era descritto "prima della scelta", e il punto sulle prove deboli diceva sempre "prima della scelta o dopo
    il rifiuto" anche per schede di altri momenti. Titolo e testo dei fatti principali sono ora controllati l'uno
    contro l'altro.
  - Lettura in parole semplici della Parte A: "e altri 1 riferimenti" diventa "e un altro riferimento"; glossario con
    DPO e primo/secondo livello del banner; la legenda spiega "solo manuale" e che la revoca simulata via API è un
    comando dato al gestore del consenso e non un clic.
  - `test/blocco-e.test.ts`: casi di errore per ciascun controllo, tono, esito alla generazione e **istantanea** del
    testo di un rapporto sintetico (`test/snapshots/report-sintetico.txt`; per aggiornarla dopo una modifica voluta:
    `SCOOKIE_UPDATE_SNAPSHOT=1 npm test`, poi rileggere la differenza).
- **Nuovi rilievi (blocco B del rifacimento).** Solo fatti osservati, collegati alle norme; nessun giudizio di conformità.
  - `revoca-non-eseguibile`: dopo il clic sul comando di revoca della pagina, una sonda registra cosa si è aperto
    (interfaccia nuova, banner, nuova pagina) e uno screenshot. La priorità è media solo se non si apre nulla; se si apre
    un'interfaccia che lo strumento non riesce a usare è un limite dello strumento (informativa); sulle rilevazioni
    precedenti, senza sonda, resta informativa. La revoca simulata via API si racconta una volta sola e le altre schede
    rimandano a questa.
  - `consent-mode-predefinito-concesso`: segnali di Consent Mode concessi nelle richieste a Google prima di qualsiasi
    scelta (prima del primo tentativo di scelta, anche fallito). Due fatti distinti, letti da `gcd`: concesso
    nell'impostazione predefinita (lettere t, u, v) e concesso da un aggiornamento senza alcuna scelta (r, n). Con il solo
    `gcs` l'origine non è distinguibile e lo si dice.
  - **Decodifica di `gcd`**: il codice che segue la lettera può essere una lettera maiuscola (`13q3vPq2q5l1`): prima il
    parametro finiva in "formato non documentato". Le prime due lettere coincidono con `gcs` in tutte le richieste
    raccolte; le altre due si leggono per posizione e il rapporto lo dichiara.
  - `ambiente-di-sviluppo`: richieste o cookie verso host con nome da ambiente di sviluppo o collaudo, locale o tunnel:
    sottodomini del sito esaminato e host di altri domini che uniscono il marchio del sito a una sigla di ambiente (es.
    `conte-dev.agenzia.it`, un'immagine caricata da una pagina di produzione). Si basa solo sul nome dell'host.
  - `cookie-dati-personali`: cookie e chiavi di storage con valore riconosciuto come dato personale o nome che lo
    richiama (es. `PLATE_NUMBER`); i valori restano mascherati. La raccolta registra ora i tipi riconosciuti (`piiKinds`).
    Il valore di un cookie il cui nome richiama un dato personale è mascherato già alla raccolta e in `cookie.csv`.
  - Revoca simulata via API: le schede dei fatti osservati dopo la revoca portano la dicitura "Prova più debole" nella riga
    della forza della prova.
  - **Dati digitati: passaggio finale di mascheratura.** I valori digitati dall'operatore e non dichiarati (anche
    dentro un indirizzo, in qualsiasi forma di data o targa, codificati) sono sostituiti dalla versione mascherata in tutto
    `report.html` e in tutti i CSV; prima restavano in chiaro negli indirizzi. Si riconoscono anche targa e data di nascita
    scritte nel percorso dell'indirizzo (`/preventivo/moto/GA1997/1997-11-09`, anno fino al 2008) e, rigenerando,
    nelle pagine visitate a mano di rilevazioni precedenti. Restano in chiaro `dati.json`, `raccolta.json` e i file HAR.
  - Origine delle richieste: oltre al contenuto incorporato (iframe), le schede riportano gli identificativi di contenitore
    e misurazione letti dagli indirizzi (GTM-…, G-…). Lo stack di chiamata (chi ha caricato lo script) non è nei dati
    raccolti con HAR: richiederebbe una nuova raccolta con il protocollo di debug del browser.
- **Pannelli di preferenze estesi (TCF) non riconosciuti** (es. gazzetta.it: 1240 fornitori, oltre 16.000 caratteri
  visibili): il limite di 5.000 caratteri usato per riconoscere il banner escludeva il pannello vero, lasciando come
  unico candidato un elemento estraneo senza pulsanti. Il limite è ora 20.000 caratteri.
- **"Rifiuta" che non rifiuta nulla, su un pay-or-consent wall.** Alcuni pannelli trattano "Rifiuta tutto" come un
  interruttore collettivo che non chiude da solo il banner: serve un salvataggio a parte, a volte raggiungibile solo
  passando per un'offerta a pagamento (es. gazzetta.it: "Salva e abbonati", 9,99€/anno). Scookie ora verifica che il
  banner si chiuda davvero dopo "Rifiuta tutto"; se resta aperto e l'unico salvataggio rimanda a un pagamento o
  abbonamento, non lo clicca (non esegue mai acquisti) e riporta l'esito reale invece di un falso "rifiuto eseguito".
- **Pulsanti trasparenti sopra l'etichetta** (es. Amazon: `<input type="submit" value="Rifiuta">` con opacità 0.01
  dentro un riquadro visibile): ora l'euristica li legge e li clicca. Prima li scartava come invisibili e su amazon.it
  il rifiuto non veniva eseguito.
- **Nuovo adattatore Avacy** (OIL.js, `window.AVACY`). Esegue accetta, rifiuta e revoca. Il rifiuto dal centro
  preferenze passa per "Disattiva tutto" e poi "Salva". La revoca passa dallo scudo fluttuante e dal suo link "Preferenze
  sui cookie". Verifica lo stato con finalità TCF, terze parti dell'editore e segnali Consent Mode.
- **Avacy, scenario personalizza ("solo statistica").** Attivi solo gli strumenti analitici per dati aggregati
  (Consent Mode `analytics_storage`, finalità TCF 1, 8 e 9, terze parti di statistica come Google Analytics). Spenti
  pubblicità, profilazione e le altre terze parti, compresa Microsoft Clarity che registra le singole sessioni.
  La verifica legge lo stato registrato da Avacy.
- **"Accetta cookie"** è riconosciuto come accettazione dall'euristica (prima valeva solo "Accetta i cookie").
- **"Maggiori informazioni" apre le preferenze solo se è un pulsante**, non un link a un'altra pagina.
- **Informativa ospitata dal gestore del consenso** (api.avacy.eu, iubenda.com): vale come informativa del sito.
  Se il banner ha sia "Privacy Policy" sia "Cookie Policy", si usa la cookie policy.

Terza verifica della rilevazione (navigazioni manuali corrette, tre ripetizioni).

- **Navigazione manuale: il riquadro con le istruzioni e "Ho finito" tornava a comparire.** Un apostrofo nel testo del
  riquadro rompeva lo script iniettato nella pagina. Se il riquadro non si può mostrare, l'audit ora lo scrive nel registro.
- **Interrompi:** dopo un arresto forzato non si può avviare un nuovo lavoro finché il vecchio non è davvero finito.
- **Indirizzi con codifica `%` non valida:** risposta 400 invece di un errore del programma.
- **Nomi digitati: solo parola intera.** Un nome o cognome di prova breve (es. "Test", "Rosa") non scatta più dentro altre
  parole degli indirizzi (`/ab-testing/`, `/prosa-e-poesia`), che producevano un falso "dati inseriti arrivano a…".
- **CSV: i numeri negativi restano numeri** (millisecondi dalla scelta); la protezione dalle formule vale solo per i testi.
- **Interruzione durante l'attesa della connessione:** il pulsante "Interrompi" ferma subito anche questa attesa.

- **Dati dell'operatore nell'indirizzo delle pagine.** Durante una navigazione manuale, i valori con nome di dato
  personale negli indirizzi delle pagine del sito (es. `/preventivo?dataNascita=…&targa=…`, aperto dal modulo della
  home) valgono come dati di prova anche quando il campo non li ha consegnati come testo digitato (calendari, campi
  composti): la data di nascita del preventivo ora è riconosciuta come dato di prova, non solo la targa. Vale anche
  per i percorsi registrati e per "rigenera" (`manual.urlValues`).
- **Pagina di preferenze con pulsanti non standard.** Il comando "Salva preferenze" può essere un elemento qualsiasi
  reso cliccabile dal sito (es. `<div class="button">`), non solo un `<button>`: prima la pagina di canegatto.esempio.it
  risultava "senza pulsante per salvare" e la revoca passava all'API del gestore.
- **Sintesi**: anche nel punto sul banner l'elenco dei siti non è più ripetuto.

Seconda verifica della rilevazione con navigazioni manuali e gestori diversi tra sottodomini.

- **Interfaccia più chiara.** Sezioni **Clienti · Audit · Rapporti**, con percorso (Clienti › cliente, Rapporti ›
  revisione) e una sola azione primaria per schermata, il passo successivo consigliato. La scheda Audit mostra la
  percentuale da qualsiasi sezione e, senza audit in corso, una schermata che spiega cosa fare. Primo avvio guidato
  in tre passi; card dei clienti con **Configura e avvia** e **Apri l'ultimo rapporto**. Configurazione: indirizzo
  controllato quando si lascia il campo (`https://` aggiunto se manca), passi completi con ✓, intestazione del
  rapporto e dati di prova raccolti in sezioni facoltative, avviso prima di uscire con modifiche non salvate.
  Pulsanti con stato di attesa (niente doppi invii), elenchi con segnaposto durante il caricamento, avviso se Scookie
  non risponde con riconnessione automatica, errori che dicono anche come risolvere e restano visibili finché non
  li chiudi, conferme nella finestra dell'interfaccia. Rapporti filtrabili per cliente, con legenda della priorità
  di verifica; revisione con barra di avanzamento e filtro "solo da valutare".
- **Rapporto: "In breve".** In apertura del rapporto un riquadro con i numeri principali (rilievi per priorità, siti,
  sessioni valide), i tre fatti da cui iniziare con il rimando ai rilievi e l'indice cliccabile; ogni rilievo ha un
  collegamento di ritorno alla sintesi (nascosto in stampa).

- **Navigazione manuale con lo user agent del browser con finestra.** La finestra delle navigazioni manuali usava lo
  user agent letto dal browser senza finestra ("HeadlessChrome"). Alcuni siti rispondono diversamente: su un sito
  HubSpot CMS l'indirizzo con la barra finale, che per un browser comune rimanda alla pagina giusta (301), per
  "HeadlessChrome" risponde 404 ("404 predicted at edge"), e il percorso del modulo finiva su una pagina di errore.
  Ora lo user agent si legge dal browser con finestra (resta la dichiarazione dell'audit, salvo `uaNormale`) ed è
  riportato nel metodo e nel manifest (`userAgentManuale`). Le pagine di errore della navigazione manuale ricordano
  che la differenza può dipendere dallo user agent dello strumento.
- **Revoca: nessuna API nascosta.** Durante la revoca il rifiuto non ripiega più in silenzio sull'API del gestore
  (prima una revoca "dalla pagina di gestione dei cookie" poteva essere in realtà una chiamata API): la revoca
  simulata via API resta l'ultimo tentativo, dichiarato come tale.
- **Revoca da una pagina di preferenze propria del sito.** Se la pagina di gestione dei cookie non riapre il banner
  ma ha un modulo proprio (interruttori, "On/Off", "Salva preferenze"), il tool spegne le categorie modificabili e
  salva, senza mai accettare; poi legge cosa registra il gestore del consenso e lo scrive nel rilievo (es. "HubSpot
  registra ancora il consenso: la pagina non risulta collegata al gestore del consenso").
- **Una scheda per fornitore.** I rilievi dello stesso fornitore sullo stesso dominio prima della scelta, dopo il
  rifiuto, dopo la X, dopo la revoca e con il consenso alle sole statistiche formano una scheda sola
  (`tracciamenti-fornitore`), con la tabella dei momenti e una sezione per momento (testo, prove, ripetibilità e
  priorità propri); la priorità della scheda è la più alta. Sintesi, rimandi "vedi R-xxx" e confronto tra
  rilevazioni lavorano momento per momento (il confronto abbina anche rilevazioni fatte prima di questa modifica);
  la revisione già data alle schede per momento si riporta sulla scheda del fornitore se l'esito è lo stesso.
  Opzione `report.raggruppaPerFornitore` (predefinita `true`).

Correzioni dopo la verifica di tre rilevazioni reali (due siti WordPress senza banner e un sito assicurativo con due
gestori del consenso, sottodomini e navigazioni manuali). Ogni voce vale per qualsiasi sito.

- **Un host che rimanda al sito è lo stesso sito.** Le pagine viste su un host che appartiene a un sito della
  rilevazione (con o senza `www`, o quello a cui porta la home) sono attribuite a quel sito: prima `esempio.it` che
  rimanda a `www.esempio.it` diventava un "sito non incluso nella configurazione" a parte, con rilievi propri.
- **Banner e gestore visti altrove.** Quando la scelta è fatta su un altro sito e la navigazione prosegue (es. scelta
  su www, modulo su app), banner e gestore di quella scelta non descrivono il sito di arrivo (`interaction.choiceOn`):
  `sottodomini-disomogenei` e `categorie-non-presentate` non li usano più per quel sito.
- **Dati digitati dall'operatore.** Per ogni campo vale l'ultimo valore: le correzioni e le date digitate una cifra
  alla volta (0002-05-01, 0020-05-01…) non restano tra i dati di prova; le date con anno non plausibile sono
  scartate e quelle scritte con spazi ("09 / 05 / 1997") sono riconosciute. I campi che non emettono l'evento
  "change" dell'utente (campi con maschera) si registrano all'uscita dal campo, all'invio del modulo o all'uscita
  dalla pagina.
- **`dati-personali-a-terzi`**: il testo nomina come dati di prova solo quelli che lo sono; gli altri valori trovati
  nelle stesse richieste sono indicati a parte come da verificare. Lo stesso valore non compare due volte nei dettagli.
- **Navigazione manuale "probabilmente incompleta"**: si valuta sull'intera navigazione, non sulla parte attribuita
  a un sito, e non basta che sia durata meno di un minuto: una sola pagina, oppure fino a 3 pagine in meno di 45 s.
- **Scenario "chiudi"**: se la chiusura del banner coincide con il comando di rifiuto (es. "Continua senza
  accettare") i Limiti lo dicono, invece di "il banner non ha una X di chiusura".
- **Testi**: "1 terza parte non classificata viene contattata"; nella sintesi l'elenco dei siti non è più ripetuto.

Correzioni dopo la revisione completa del codice.

- **Dati di prova nei percorsi rigiocati.** I valori dei campi di un percorso registrato valgono come dati di prova
  anche quando il percorso si rigioca in automatico (prima solo nella navigazione manuale): il secondo audit riconosce
  gli stessi dati del primo. Vale anche per `rigenera` sulle nuove rilevazioni (`replay.fills`).
- **Campi riservati mai registrati.** Password, codici monouso e dati di carta non si registrano più (né nel percorso,
  né nei dati, né nel promemoria a schermo). Un percorso con un campo riservato non si salva e non si rigioca: la
  navigazione manuale va ripetuta. I percorsi registrati in precedenza che contengono una password vanno eliminati
  ("Registra di nuovo").
- **Dati di prova con hash o in base64.** Email, telefono, nome e data di prova si riconoscono anche come SHA-256,
  SHA-1, MD5 (esadecimale o base64) e in base64, con le normalizzazioni dei fornitori (minuscolo, prefisso
  internazionale). Il rilievo indica la codifica, es. "email (hash SHA-256)". I parametri con nome di hash
  (`sha256_email_address`, `hashed_email`, `em`…) e valore a forma di hash sono segnalati come "email con hash" da
  verificare. I dati di prova si cercano in tutto il corpo delle richieste (prima solo nei primi 20.000 caratteri).
- **Avvio dall'icona (Mac).** Il browser si segna come installato solo se l'installazione riesce; se la versione
  appena scaricata non si installa o non compila si torna alla precedente e quella versione non viene più riprovata
  (`.scookie-salta`); `package-lock.json` riscritto dal ripiego `npm install` viene ripristinato, così gli
  aggiornamenti successivi non sono saltati. Aggiunto il controllo automatico su GitHub (build e test a ogni push).
- **Configurazione.** Due siti sullo stesso host sono rifiutati al salvataggio (si sommavano nel rapporto); le
  espressioni regolari di `escludi` e `campionamento.tipi` si verificano al salvataggio.
- **Sessioni fermate dal tetto di durata.** Il tetto cresce con le visite previste dal percorso (`timeoutSessione` è
  il minimo); una sessione fermata si ripete una volta con il tetto doppio; se resta parziale è segnata
  (`truncated`), compare tra i limiti del rapporto, nel riepilogo e nell'elenco delle esecuzioni.
- **File HAR.** I corpi si registrano in file separati e il file HAR si compone a fine sessione con i soli corpi
  previsti da `harContenuti`: video e immagini grandi non passano più dalla memoria. Con `tutti` i corpi binari
  oltre 20 MB sono omessi.
- **Momento dei cookie.** Per i cookie scritti da una risposta (intestazione `Set-Cookie`) il momento è quello della
  risposta, non quello della lettura successiva: un cookie scritto poco prima della scelta non risulta più "dopo la
  scelta".
- **`ip-a-terze-parti`**: chiave stabile (servizi coinvolti) invece del testo della scheda; le schede dei sottodomini
  dello stesso dominio si uniscono. La revisione già data a queste schede va riportata una volta a mano.
- **Prestazioni.** Conteggio dei tipi di pagina lineare (con 5000 URL di sitemap bloccava il programma per ~18 s per
  sito); espressioni dell'elenco dei fornitori compilate una volta; l'elenco delle esecuzioni legge `riepilogo.json`
  invece di `manifest.json`.
- **Interfaccia.** Il paese di uscita è evidenziato se diverso da quello dichiarato nella configurazione, non se
  diverso dall'Italia.


Correzioni dopo la verifica manuale di una rilevazione su un sito WordPress senza banner con un lettore Spotify
incorporato e Matomo senza cookie. Ogni voce vale per qualsiasi sito.

- **Un fatto, un rilievo.** Le richieste di raccolta di un fornitore che ha già scritto cookie o storage non tecnici
  prima della scelta non producono più un rilievo `richiesta-tracker-prima-del-consenso` separato anche quando sono di
  terza parte (prima valeva solo per l'endpoint sul dominio del sito): sono riportate nel rilievo
  `cookie-prima-del-consenso` come dati inviati, con il momento (al caricamento / dopo lo scroll), la natura delle
  richieste e il contenuto incorporato da cui partono. Nella sintesi, `banner-assente` si aggiunge al punto sui
  tracciamenti "senza alcun meccanismo di consenso" dello stesso sito invece di formare un punto a sé.
- **Categorie per elemento.** Se gli elementi di un rilievo hanno categorie diverse (es. `sp_t` marketing,
  `sp_landing` statistica, `sentryReplaySession` registrazione sessioni) il testo le elenca una per una invece di
  usare la categoria del primo.
- **Sentry.** Il collettore legge i tipi degli elementi dell'envelope (`envelopeItems`): con `replay_event` o
  `replay_recording` la richiesta è classificata come registrazione della sessione (Session Replay), non come
  statistica. La nota delle voci Sentry in `data/trackers.yaml` precisa che il monitoraggio degli errori non è una
  statistica di navigazione. Vale per le nuove raccolte (il corpo non è conservato nelle rilevazioni precedenti).
- **Matomo di prima parte senza cookie: priorità predefinita bassa.** `regole.richiesta-tracker-prima-del-consenso.primaParteSenzaCookie.gravita`
  in `config/norme.yaml` passa da `alta` a `bassa`: con IP mascherato e senza incroci le Linee guida del Garante
  assimilano questi analytics ai cookie tecnici. Il rilievo resta, con le condizioni non verificabili dal browser.
- **"Nessun banner" con il solo Matomo senza cookie.** `banner-assente` non sale più a priorità media "pur in presenza
  di tracciamenti" quando le sole raccolte non tecniche sono di Matomo di prima parte senza cookie e senza dati
  dell'utente negli hit: resta informativo e rimanda al rilievo dedicato. Contano anche gli archivi locali (storage)
  non tecnici, non solo i cookie.
- **Totali con la media per sessione.** Accanto ai conteggi delle richieste (es. "560 richieste di raccolta") il testo
  indica in quante sessioni e la media per sessione.
- **Nuova regola `ip-a-terze-parti`** (informativa, art. 6 e 13 GDPR, da validare): Google Fonts e Gravatar caricati
  direttamente dalle pagine del sito, che ricevono IP e pagina del visitatore a ogni caricamento. Le risorse dei
  contenuti incorporati non contano.

## 0.1.2 — 2026-11-04

Correzioni dopo la verifica manuale di due rilevazioni su siti WordPress senza banner, con Matomo ospitato sul sito.
Ogni voce vale per qualsiasi sito; i fatti restano rilievi, cambia come sono descritti, classificati e ordinati.

- **Fix 1 — testi coerenti quando il banner non c'è.** Se in nessuna sessione valida del sito compare un banner o un
  gestore del consenso, rilievi e sintesi dicono "senza alcun meccanismo di consenso (nessun banner rilevato)" invece
  di "prima di qualsiasi scelta sul banner" (il momento "al caricamento / dopo lo scroll" resta). La riga "Scenari"
  elenca solo gli scenari eseguiti; quelli con scelta in cui il banner non c'era sono indicati come "non eseguiti
  (nessun banner)" e non contano nella ripetibilità ("k su N"). Il titolo del rilievo sulle richieste dipende dalla
  parte: "Richieste di tracciamento di prima parte…", "…di prima e terza parte…", "Richieste a terze parti…", con
  "in assenza di banner" al posto di "prima della scelta"; la tabella "Rilievi per tipo" usa lo stesso titolo. Le
  colonne dell'inventario "Prima della scelta" diventano "Senza banner".
- **Fix 2 — "non applicabile" al posto di 0.** Nell'inventario la colonna "Dopo rifiuto" distingue tre casi: un
  numero (o "sì", "rinnovato", "ancora presente") se l'elemento è stato osservato; 0 (o "no") se il rifiuto è stato
  eseguito e l'elemento non è comparso; "n/a" se il rifiuto non è stato eseguito (nessun banner, comando non trovato,
  sessioni non valide). Una nota sotto ogni tabella lo spiega. Nei CSV nessuna cella vuota per questi casi:
  `cookie.csv` e `richieste.csv` hanno la colonna `esito_scelta` (`eseguita`, `non-applicabile (nessun banner)`,
  `non-applicabile (nessuna-azione)`, `non-applicabile (scelta non eseguita: …)`), `ms_dalla_scelta` vale
  `non-applicabile` senza scelta, e `confronto-dichiarati.csv` ha `osservato_dopo_rifiuto` (`sì`, `no`,
  `non-applicabile`) e valori espliciti per categoria osservata, differenza di categoria e scenari.
- **Fix 3 — momento calcolato per pagina, raccolte separate dagli script.** Lo stadio "dopo lo scroll" restava attivo
  anche sulle pagine successive della sessione: negli scenari con scelta senza banner (e in ogni percorso di più
  pagine prima della scelta) tutte le richieste dopo la prima pagina finivano "dopo lo scroll", compreso il pageview
  che parte al caricamento. Ora "al caricamento" vuol dire prima della prima interazione simulata (mouse o rotella)
  *su quella pagina* e lo stadio torna "al caricamento" a ogni nuova pagina; gli invii all'uscita tengono il momento
  della pagina che si lascia; il primo movimento del mouse, che porta il cursore sopra la pagina, non conta come
  interazione. Le sessioni registrano le visite (`visits`: pagina, inizio, prima interazione) e ogni richiesta la sua
  visita (`visit`). I testi non sommano più raccolte e script: "N richieste di raccolta dati (al caricamento: X,
  dopo lo scroll: Y); M download di script o risorse (…)". Nuovo controllo di coerenza nelle anomalie: per uno
  strumento di pageview (statistica di prima parte, Matomo/Piwik) le raccolte "al caricamento" non possono superare
  le pagine visitate. Nuovo `scripts/conta-richieste.mjs` per contare, pagina per pagina, le richieste di una
  rilevazione e il momento assegnato, dai dati e dal HAR. Il momento si ricalcola solo con una nuova raccolta: in
  `rigenera` restano i momenti registrati.
- **Fix 4 — niente scenari con scelta se non c'è nessun CMP.** Le sessioni "nessuna azione" di un sito si eseguono
  per prime; se in nessuna di quelle valide (né nelle navigazioni manuali) compare un banner o un gestore del consenso,
  anche solo riconosciuto dall'euristica, gli scenari rifiuta, accetta, personalizza, revoca e chiudi non si eseguono
  per quel sito. Con una sola sessione "nessuna azione" se ne fa prima una di conferma (se il banner compare, la prima
  è sostituita come nelle altre ripetizioni). Se il banner si vede anche una sola volta, si eseguono tutti gli scenari
  come prima (regola `banner-intermittente`). Nei Limiti una sola riga: "scenari con scelta non eseguiti: nessun
  banner rilevato in N sessioni"; il perimetro lo indica accanto agli scenari. Anche nelle rilevazioni precedenti
  rigenerate, per i siti senza banner, i Limiti hanno una riga sola invece di una per scenario. Opzione
  `scenari.saltaSenzaBanner` (predefinita `true`) nello schema, in `config/esempio.yaml` e nell'interfaccia (Opzioni
  → avanzate); l'avanzamento toglie dal totale le sessioni saltate e la stima della durata indica quanto dura un
  audit di siti senza banner. Su un sito senza banner l'audit passa da circa 6 × 3 sessioni a quelle "nessuna azione".
- **Fix 5 — Spotify, Sentry, Gravatar e risorse dei temi classificati.** In `data/trackers.yaml`: lettore Spotify
  incorporato (`open.spotify.com/embed…`, `embed-cdn.spotifycdn.com`, `image-cdn-*.spotifycdn.com`, `encore.scdn.co`,
  `apresolve.spotify.com`, servizi `*-spclient.spotify.com`) come "Spotify (contenuto incorporato)"; la telemetria del
  lettore (`*-spclient.spotify.com` con percorsi `/gabo-receiver-service/`, `/melody/`, `/event-service/`) come
  statistica; Sentry (`ingest.sentry.io`, `ingest.us.sentry.io`, `ingest.de.sentry.io`) come monitoraggio di errori e
  prestazioni; Gravatar (Automattic) con la nota sull'hash dell'email dell'autore; `themes.muffingroup.com` come risorsa
  del tema servita dal server dello sviluppatore. I domini delle voci accettano un modello con `*`. In
  `data/cookies.yaml`: `sp_t` (identificativo del dispositivo e del visitatore, circa 1 anno) come marketing,
  `sp_landing` come statistica da valutare, `sentryReplaySession` come registrazione delle sessioni; l'elenco curato
  prevale su Open Cookie Database e la fonte si legge "elenco curato Scookie". Nuova opzione `raggruppa` delle voci:
  tutto ciò che parte dal documento di un contenuto incorporato (richieste, anche verso altri fornitori, e storage) è
  riunito sotto di lui, con "Sentry, caricato da Spotify (contenuto incorporato)" nella natura delle richieste e
  nell'inventario, come per il widget di Google Calendar. Così un lettore che, senza banner o prima della scelta,
  scrive un identificativo o invia telemetria e Session Replay produce i rilievi `cookie-prima-del-consenso` e
  `richiesta-tracker-prima-del-consenso` con la stessa priorità di un video YouTube non bloccato, non
  `elementi-non-classificati`. Le classificazioni si riapplicano con `rigenera`.
- **Fix 6 — Matomo senza cookie.** Per Matomo/Piwik ospitato sul sito lo stato dei cookie si determina dai fatti:
  "senza cookie" se nessun cookie `_pk_*` o `MATOMO_SESSID` è scritto, il parametro `_id` degli hit è vuoto o assente
  e, come prova accessoria, la pagina ha `disableCookies` nella configurazione `_paq` oppure il tracker risponde
  `hasCookies() === false` a fine pagina (lettura nuova, `statsProbe`; nelle rilevazioni precedenti i comandi `_paq` si
  leggono, se possibile, dalle pagine salvate nel HAR); "con cookie" se sono scritti `_pk_id`/`_pk_ses`; altrimenti
  "non determinabile". Nessuna qualificazione ("tecnico", "esente"): il rilievo dice "Matomo di prima parte, in
  modalità senza cookie", la forza della prova resta "dati di navigazione inviati", i dettagli elencano i fatti e gli
  eventuali parametri con dati dell'utente (`uid`, `_cvar`, `dimensionN` con valore), e il nuovo campo "Condizioni
  rilevanti non verificabili dal browser" elenca mascheramento dell'IP, conservazione, incroci con altre fonti e
  titolarità del server. La priorità non cambia da sola: nuova chiave
  `regole.richiesta-tracker-prima-del-consenso.primaParteSenzaCookie.gravita` in `config/norme.yaml`, con lo stesso
  valore della regola, da decidere a cura del legale. Inventario: colonna "Cookie" nella tabella degli strumenti sul
  dominio del sito; sintesi: "Matomo di prima parte, senza cookie"; `dati.json`: `statoCookie` per sito.
- **Fix 7 — informative scritte come testo e informativa assente.** Se l'elenco non viene dal gestore o da un file,
  la cookie policy si cerca nell'ordine: indirizzo in configurazione, link nel banner, pagina "cookie" scoperta, link
  nella pagina iniziale (piè di pagina, menu) con "cookie", "privacy", "informativa" o "note legali" nel testo o
  nell'indirizzo e link `rel="privacy-policy"`, percorsi comuni (`/privacy-policy/`, `/cookie-policy/`, `/privacy/`,
  `/informativa-privacy/`, `/informativa-cookie/`, `/cookie/`), URL della sitemap con quelle parole. Vale solo una
  risposta 200 sullo stesso sito, con lo stato reale letto dal browser (una pagina d'errore con il piè di pagina non
  conta). Il rapporto dice quale pagina è stata usata e come è stata trovata, e conserva tutti i tentativi con lo
  stato e lo screenshot del piè di pagina. Senza tabelle leggibili si estrae una dichiarazione testuale: sezione sui
  cookie, fornitori noti nominati (dall'elenco dei domini e alias come Google Analytics, YouTube, Facebook), affermazioni
  tipiche ("solo cookie tecnici", "nessun cookie di profilazione", "nessun cookie per il tracciamento", "cookie di
  terze parti"), ciascuno con una citazione di al massimo ~200 caratteri. Il riquadro "Elenco dichiarato" mostra
  "testuale (N fornitori citati)"; la sezione 4 ha il confronto testuale per fornitore ("osservato e citato",
  "osservato, non citato", "citato, non osservato") e, per le affermazioni, i cookie e gli storage non tecnici
  osservati; nuovo `confronto-testuale.csv`. Nuova regola `informativa-assente` (priorità media, art. 13 GDPR e Linee
  guida cookie del Garante 2021, da validare): nessuna pagina di informativa raggiungibile e nessun banner, con i
  percorsi provati, il loro stato e il piè di pagina come prove. `link-informativa-assente` resta per il banner senza
  link. Ricerca e lettura richiedono una nuova raccolta: con `rigenera` non si fanno.

- **Sessioni bloccate da iframe non caricati.** Un iframe con `loading="lazy"` sotto la piega (es. un player Spotify
  o YouTube incorporato) resta senza documento finché non entra in vista: le letture su di lui (storage, scansione del
  banner, `count`/`isVisible`) restavano in attesa per sempre, e ogni sessione si fermava al tetto di 5 minuti con
  dati parziali (cookie e storage non letti). Questi frame ora si saltano, e ogni lettura di un frame ha un tempo
  massimo. Su un sito con un iframe così una sessione passa da circa 5 minuti a circa 30 secondi. Quando una sessione
  viene interrotta dal tetto di durata, il registro lo dice subito ("ATTENZIONE: sessione interrotta…").
- **Pulsante "Interrompi l'audit".** Nella scheda Audit in corso, con conferma: chiude subito il browser (ogni attesa
  in corso termina) e ferma l'audit entro pochi secondi, in qualsiasi fase prima del rapporto. La cartella resta con un
  file `INTERROTTO.txt` e senza rapporto, perché i dati sono parziali. Se qualcosa non risponde neppure alla chiusura
  del browser, dopo 30 secondi l'audit si considera fermo comunque, così si può avviarne un altro o chiudere Scookie.
  Le attese del ripristino della connessione si fermano anch'esse. Nuovo comando `POST /api/interrompi`.

## 0.1.1 — 2026-11-02

Correzioni dopo la verifica manuale di una rilevazione su un sito con Complianz. Ogni voce vale per qualsiasi sito
con lo stesso gestore o, dove indicato, per qualsiasi gestore.

- **Visibilità reale del banner (R-004, R-005, R-011).** Una sola funzione decide se il banner è visibile, prima e
  dopo la scelta e alla pagina successiva. Ha la precedenza lo stato del gestore (`isBannerVisible`; per Complianz:
  classe `cmplz-show` senza `cmplz-dismissed`/`cmplz-hidden`); il ripiego generico richiede un elemento con area,
  almeno in parte nella finestra, non trasparente e senza antenati nascosti o `aria-hidden`. Il riconoscimento
  generico si usa solo se nessun gestore ha deciso. I rilievi riportano l'esito reale ("banner chiuso" / "banner
  ancora visibile"); il controllo "il banner ricompare" vale per tutti gli scenari con scelta; `sessioni.csv` ha le
  colonne `banner_visibile_dopo_scelta` e `banner_alla_pagina_successiva`.
- **Perimetro dell'analisi del banner (R-006, R-007, R-013).** Comandi, interruttori, categorie e misure si leggono
  solo dentro il contenitore del gestore (elenco in `src/cmp/containers.ts`) e negli iframe del gestore (indirizzo di
  un CMP noto o iframe sovrapposto alla pagina). Gli iframe di contenuti incorporati in linea (calendari, video, mappe)
  non sono più trattati come banner. Celle di griglia, opzioni e schede non sono interruttori di categoria. Complianz
  legge le categorie da `input[data-category]` del banner; la categoria con "Sempre attivo" (`.cmplz-always-active`)
  è attiva e non modificabile anche se l'input non ha l'attributo `disabled`. Oltre 12 "categorie" l'analisi è dichiarata non affidabile
  nei Limiti e il rilievo `categorie-preattivate` non si produce. La X si riconosce anche dall'etichetta "Chiudi la
  finestra di dialogo" e dai selettori di chiusura dell'adattatore; se lo scenario "chiudi" ha usato la X, la struttura
  del banner non può dire "X assente".
- **Scenario "personalizza" con Complianz (R-006).** Nuovo personalizzatore: "Visualizza le preferenze", attiva solo
  `cmplz_statistics`, disattiva marketing e preferenze, "Salva preferenze"; verifica dai cookie `cmplz_*` (atteso
  `cmplz_statistics=allow`, le altre `deny` o assenti). Per qualsiasi gestore, se la scelta non risulta verificata il
  rilievo `personalizzazione-non-rispettata` esce con priorità abbassata e lo dichiara nel testo. Un fornitore attivo
  anche dopo il rifiuto è accorpato ("stesso comportamento del rifiuto, vedi R-xxx", priorità bassa), come già per la
  revoca. I rimandi "vedi R-xxx" tra rilievi si risolvono dopo la numerazione.
- **Comando di revoca trovato anche dopo la scelta (R-010, coerenza con R-009/R-012/R-013).** Il comando per rivedere
  la scelta si cerca anche alla prima pagina dopo la scelta in tutti gli scenari con scelta (`revokeAfterChoice`),
  nella pagina e negli iframe del gestore. Complianz: `.cmplz-manage-consent` e varianti `manage-consent-*`. Se il
  comando è stato trovato dopo la scelta, o lo scenario "revoca" ha riaperto le preferenze con un comando della pagina
  (non via API), `revoca-non-trovata` non scatta e la struttura del banner dice "trovato", quale comando e se è
  visibile solo dopo la scelta.
- **Tracciamento di prima parte dopo il rifiuto e dopo la X (falso negativo Matomo).** Il classificatore riconosce gli
  endpoint di raccolta anche per percorso e parametri su qualsiasi host (`dominio: "*"` con `percorsi`/`parametri` in
  `data/trackers.yaml`): Matomo/Piwik `matomo.php`, `piwik.php`, `matomo.js`, e hit con `idsite=` e `rec=1`, anche via
  `sendBeacon`/`fetch keepalive`. I cookie `_pk_*` sono attribuiti a Matomo (`data/cookies.yaml`). Il raccoglitore
  registra se un cookie presente prima della scelta c'è ancora dopo (`presentAfterChoice`) e se è stato riscritto
  (valore o scadenza cambiati: `renewals`, anche dopo la revoca). Le regole dopo il rifiuto, la X e la revoca contano
  i cookie riscritti come attività; i cookie soltanto rimasti sono un fatto distinto di priorità bassa. Prima della
  scelta gli hit di prima parte dello stesso fornitore dei cookie sono accorpati nel rilievo sui cookie, la cui forza
  della prova dichiara anche i dati inviati. Inventario: colonna "Dopo rifiuto" con "sì", "rinnovato" o "ancora
  presente" e tabella delle raccolte sul dominio del sito. Le classificazioni si riapplicano con `rigenera`; i dati
  sui cookie riscritti esistono solo nelle rilevazioni fatte con la 0.1.1.
- **Attribuzione delle richieste alla pagina giusta (R-004, R-005, R-009).** La pagina di una richiesta è il documento
  principale che ospita il frame che l'ha generata, letto al momento della richiesta (`request.frame()`), non l'URL
  verso cui si sta navigando. Le richieste partite da un documento che si sta lasciando (tra l'inizio della navigazione
  e il commit della nuova pagina, o da un frame già staccato) sono marcate `sentOnExit` ("inviata all'uscita"):
  restano attribuite alla pagina che ospita il contenuto e i rilievi le elencano a parte ("Invii all'uscita dalla
  pagina"). `richieste.csv` ha la colonna `inviata_all_uscita`. Per le rilevazioni già raccolte, `rigenera` ricostruisce
  il frame di origine dal campo `_frameref` del file HAR e riattribuisce le richieste degli iframe partite all'uscita
  dalla pagina che li ospitava (quelle del frame principale restano come registrate).
- **Domini non classificati (R-008).** `data/trackers.yaml`: accessiBe (`acsbapp.com`, `acswapp.com`) come widget di
  accessibilità di terza parte, categoria funzionalità, con nota "da valutare se raccoglie dati"; Google Calendar
  appuntamenti (`calendar.google.com` solo per `/calendar/appointments/`, `calendar-pa.clients6.google.com`) come
  contenuto incorporato di Google. Dopo la verifica sui HAR (frame di origine e contenuto): `jnn-pa.googleapis.com`,
  `yt3.ggpht.com` (lettore YouTube) e `lh3.googleusercontent.com` funzionalità; `www.google.com/js/th/` e
  `csp.withgoogle.com` tecnici; `play.google.com/log` (telemetria dei contenuti incorporati) statistica. Le
  classificazioni si riapplicano con `rigenera`.
- **Testi del rapporto.** Nuova `src/util/text.ts` (`plural`, `nWords`, `labelled`) usata nei template e nelle regole
  con numeri: niente più "1 categoria risulta già attive", "attiva e modificabili", "1 sessioni non hanno potuto…",
  "1 sessioni su 3", "1 chiavi", "1 voci", "1 rilievi" ecc. La sintesi non lascia elenchi vuoti dopo i due punti:
  il rilievo `personalizzazione-non-rispettata` ora indica il fornitore e, se l'elenco resta vuoto, il punto usa un
  testo alternativo. Test di regola aggiunti in `test/correzioni-0.1.1.test.ts` per i casi generali dei fix 2–5.
- **Accorpamento dei fornitori nei rilievi dopo la scelta.** Cookie e richieste dello stesso contenuto incorporato con
  nomi diversi nelle fonti (cookie "Youtube" di Open Cookie Database, richieste "Google" dell'elenco dei domini) sono
  un solo fornitore nei rilievi dopo il rifiuto, la X, la revoca e la personalizzazione e nella sintesi. Le categorie
  diverse dello stesso fornitore restano schede distinte.
- **Seconda verifica del rapporto.**
  - Contenuti incorporati: ogni richiesta registra il documento dell'iframe che l'ha inviata (`frameUrl`; per le
    rilevazioni precedenti `rigenera` lo ricostruisce dal HAR). Se l'iframe è un contenuto riconosciuto dello stesso
    fornitore, la richiesta è attribuita a quel contenuto (es. il log di `play.google.com` inviato dal widget di Google
    Calendar è di "Google Calendar (contenuti incorporati)", non un terzo tracker di Google); i rilievi lo indicano.
  - Raccolte e script contati a parte nei rilievi ("8 richieste (4 di raccolta dati, 4 di script o risorse)") e
    nella tabella degli strumenti sul dominio del sito, con la colonna "Tipo".
  - Dopo la revoca la forza della prova dichiara anche i dati inviati, come dopo il rifiuto.
  - Cookie rimasti dopo la revoca: "presenti prima della revoca", con quanti erano già scritti prima di qualsiasi scelta.
  - Testi: non si toglie più lo spazio davanti ai nomi che iniziano con il punto (".youtube.com",
    ".cmplz-manage-consent"); elementi non classificati senza voci a zero; titolo della sintesi con le sole categorie
    osservate.
