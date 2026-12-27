import { NON_TECHNICAL, type Category } from '../../types.js';
import { activeAfterReject, collectedCount, originLines, cookieActivity, storageActivity, storageLabel, storageVendor, requestBreakdown, cookieVendor, pagesOf, requestVendor, CATEGORY_LABEL, googleConsentSummary, refTo, groupBy, hostsSummary, isAdStorageDenied, isConsentModeDeniedPing, nReq, requestEvidenceLevel, requestExcerpt, sessionEvidence, strongestRequest } from '../helpers.js';
import type { RawFinding, Rule } from '../types.js';
import { nWords, plural } from '../../util/text.js';
import { companyKey } from '../../report/summary.js';


type Revocation = NonNullable<import('../../types.js').SessionResult['revocation']>;
type SessionResult = import('../../types.js').SessionResult;

/** Dopo il clic sul comando si è aperto qualcosa (finestra, pannello, banner o nuova pagina)? */
const probeOpened = (pr: NonNullable<Revocation['probe']>) => pr.uiOpened.length > 0 || pr.cmpVisible || pr.urlAfter !== pr.urlBefore;

/**
 * Come è stato revocato il consenso, per le descrizioni degli altri rilievi. La revoca simulata via API non si ripete in
 * ogni scheda con il racconto dei tentativi: sta una volta sola nel rilievo "revoca non eseguita da interfaccia".
 */
function revocationHow(r: Revocation): string {
  if (r.via === 'api') return `revoca simulata via API, non eseguita da interfaccia: ${refTo('revoca-non-eseguibile', 'revoca')}`;
  // tornati alla prima pagina dopo un comando che non apriva nulla: per chi legge basta dove è riuscita (il tentativo
  // ha la sua scheda); il resoconto completo dei tentativi resta nei dati (sessioni.csv)
  if (r.otherPage && r.probe) return `dal comando ${cmdLabel(r.probe.command)} della prima pagina del percorso, ${r.otherPage}, perché sulla pagina in cui ci si trovava lo stesso comando non apriva nulla: ${refTo('revoca-non-eseguibile', 'revoca')}`;
  return r.how.replace(/\s*\(?Tentativi:[^)]*\)?/g, '');
}

/** Comando come lo vede l'utente: «Impostazioni Cookie», senza il tipo di elemento (link, pulsante) davanti. */
export const cmdLabel = (c: string) => `«${c.replace(/^(?:link|pulsante|bottone|elemento)\s+/i, '').replace(/^["«]|["»]$/g, '')}»`;

/** Dopo la revoca del consenso: nuovi cookie o chiavi di storage non tecnici o richieste a tracker. */
export const attivazioneDopoRevoca: Rule = {
  id: 'attivazione-dopo-revoca',
  title: 'Tracciamenti attivi dopo la revoca del consenso',
  defaultSeverity: 'alta',
  defaultNorms: ['gdpr7', 'art122', 'eprivacy53', 'garante2021'],
  evaluate({ sessions }) {
    const out: RawFinding[] = [];
    // Fornitori ancora attivi dopo il rifiuto, per sito: se dopo la revoca succede lo stesso, non è un fatto nuovo.
    const afterReject = activeAfterReject(sessions);
    for (const s of sessions.filter((x) => x.scenario === 'revoca' && x.revocation?.outcome === 'eseguita')) {
      // Momento della revoca e primo caricamento di pagina dopo: ciò che avviene sulla stessa pagina nei primi secondi
      // (scritture e invii già in corso al clic) non prova che lo strumento continui; dopo il cambio di pagina o dopo
      // REVOKE_GRACE_MS sì.
      const atOf = (t: string | undefined) => (t ? Date.parse(t) : NaN);
      const anchor = s.requests.find((r) => r.msFromRevoke != null);
      const revokeAt = anchor ? atOf(anchor.at) - anchor.msFromRevoke! : NaN;
      const navTimes = s.requests.filter((r) => r.afterRevokeNav).map((r) => atOf(r.at)).filter(Number.isFinite);
      const navAt = navTimes.length ? Math.min(...navTimes) : NaN;
      const late = (t: number) => !Number.isFinite(t) || !Number.isFinite(revokeAt) || t >= navAt || t - revokeAt >= REVOKE_GRACE_MS;
      const whenRevoke = (x: { stage?: string; firstSeenAt: string; renewals?: { stage: string; at: string }[] }) => (x.stage === 'revoca' ? atOf(x.firstSeenAt) : atOf(x.renewals?.find((r) => r.stage === 'revoca')?.at));
      // scritti dopo la revoca, oppure già presenti e riscritti dopo la revoca
      const cookiesAll = s.cookies.filter((c) => cookieActivity(c, 'revoca'));
      const cookies = cookiesAll.filter((c) => late(whenRevoke(c)));
      // chiavi di storage con gli stessi criteri dei cookie
      const storesAll = (s.storage ?? []).filter((st) => storageActivity(st, 'revoca'));
      const stores = storesAll.filter((st) => late(whenRevoke(st)));
      const earlyIds = [...cookiesAll.filter((c) => !cookies.includes(c)).map((c) => c.name), ...storesAll.filter((st) => !stores.includes(st)).map((st) => st.key)];
      const reqs = s.requests.filter((r) => r.stage === 'revoca' && r.tracker && NON_TECHNICAL.has(r.tracker.category) && !isConsentModeDeniedPing(r));
      const keys = new Set([...cookies.map(cookieVendor), ...stores.map(storageVendor), ...reqs.map(requestVendor), ...cookiesAll.map(cookieVendor), ...storesAll.map(storageVendor)]);
      for (const key of keys) {
        const cs = cookies.filter((c) => cookieVendor(c) === key);
        const ss = stores.filter((st) => storageVendor(st) === key);
        const ssNew = ss.filter((st) => storageActivity(st, 'revoca') === 'nuovo');
        const ssAgain = ss.filter((st) => storageActivity(st, 'revoca') === 'rinnovato');
        const ids = cs.length + ss.length;
        const early = [...new Set([...cookiesAll.filter((c) => cookieVendor(c) === key && !cs.includes(c)).map((c) => c.name), ...storesAll.filter((st) => storageVendor(st) === key && !ss.includes(st)).map((st) => st.key)])].filter((n) => earlyIds.includes(n));
        const all = reqs.filter((r) => requestVendor(r) === key);
        if (!ids && !all.length && !early.length) continue;
        // Invio residuo (sulla pagina in cui si revoca, es. dati già raccolti inviati alla chiusura della pagina)
        // e nuova raccolta (sulle pagine visitate dopo la revoca) sono fatti di peso diverso.
        const fresh = all.filter((r) => r.afterRevokeNav);
        const residual = all.filter((r) => !r.afterRevokeNav);
        const onlyResidual = !ids && !fresh.length && (residual.length > 0 || early.length > 0);
        const rs = fresh.length ? fresh : all;
        const level = ids ? 'identificativo' : requestEvidenceLevel(rs);
        // se si inviano registrazioni della sessione l'esempio è una di quelle, la più lontana dalla revoca
        const replays = rs.filter((r) => /Session Replay/.test(r.purpose ?? '')).sort((a, b) => (b.msFromRevoke ?? 0) - (a.msFromRevoke ?? 0));
        const sample = replays[0] ?? (rs.length ? strongestRequest(rs) : undefined);
        const onlyResource = !ids && level === 'risorsa';
        // nessun invio dalle pagine visitate dopo: il fatto vale per la pagina in cui si è revocato
        const samePageOnly = !fresh.length && residual.length > 0;
        const viaApi = s.revocation!.via === 'api';
        const sameAsReject = afterReject.get(s.site)?.has(key) ?? false;
        const consentShort = googleConsentSummary(rs).short;
        const parts: string[] = [];
        const newC = cs.filter((c) => cookieActivity(c, 'revoca') === 'nuovo');
        const again = cs.filter((c) => cookieActivity(c, 'revoca') === 'rinnovato');
        if (newC.length) parts.push(`${newC.length === 1 ? 'viene scritto 1 cookie' : `vengono scritti ${newC.length} cookie`} (${newC.map((c) => c.name).join(', ')})`);
        if (again.length) parts.push(`${again.length === 1 ? 'viene riscritto 1 cookie già presente' : `vengono riscritti ${again.length} cookie già presenti`}, con scadenza o valore aggiornati (${again.map((c) => c.name).join(', ')})`);
        if (ssNew.length) parts.push(`${ssNew.length === 1 ? 'viene scritta 1 chiave di storage' : `vengono scritte ${ssNew.length} chiavi di storage`} (${ssNew.map(storageLabel).join(', ')})`);
        if (ssAgain.length) parts.push(`${ssAgain.length === 1 ? 'viene riscritta 1 chiave di storage già presente' : `vengono riscritte ${ssAgain.length} chiavi di storage già presenti`}, con valore diverso (${ssAgain.map(storageLabel).join(', ')})`);
        if (fresh.length) parts.push(`sulle pagine visitate dopo la revoca ${fresh.length === 1 ? 'parte' : 'partono'} ${nReq(fresh.length)} a ${hostsSummary(fresh)}${requestBreakdown(fresh)}`);
        if (residual.length) {
          const first = Math.min(...residual.map((r) => r.msFromRevoke ?? Infinity));
          parts.push(
            `sulla pagina in cui è avvenuta la revoca ${residual.length === 1 ? 'parte' : 'partono'} ${nReq(residual.length)} a ${hostsSummary(residual)}${requestBreakdown(residual)}` +
              (Number.isFinite(first) ? ` (la prima ${first} ms dopo la revoca)` : ''),
          );
        }
        if (early.length) parts.push(`subito dopo la revoca, sulla stessa pagina, ${early.length === 1 ? 'viene aggiornato' : 'vengono aggiornati'} ${early.join(', ')} (scrittura compatibile con un'operazione già in corso al clic)`);
        out.push({
          site: s.site,
          scenario: s.scenario,
          pageUrl: sample?.pageUrl ?? cs[0]?.firstSeenUrl ?? ss[0]?.firstSeenUrl ?? null,
          // Comportamento uguale a quello dopo il rifiuto: la revoca porta allo stato del rifiuto, che però non è
          // conforme; il ritiro del consenso resta senza effetto (art. 7.3 GDPR) e pesa come il mancato blocco al
          // rifiuto, con gli stessi criteri sulla forza della prova. Non si abbassa solo perché il fatto è già descritto.
          // Revoca simulata via API (un utente non può farla): prova più debole.
          // Solo invio residuo: compatibile con dati già raccolti inviati alla chiusura della pagina, prova debole.
          severity: onlyResidual ? 'bassa' : level === 'risorsa' || viaApi ? 'media' : undefined,
          evidenceLevel: level,
          ...(viaApi ? { evidenceCaveat: `osservato dopo una revoca simulata con l'API del gestore del consenso, non eseguita da interfaccia (${refTo('revoca-non-eseguibile', 'revoca')})` } : {}),
          // identificativo e anche dati inviati dopo la revoca: la forza della prova li dichiara entrambi
          ...(ids && collectedCount(all) ? { evidenceExtra: `dati di navigazione inviati al fornitore (${nReq(collectedCount(all))} di raccolta)` } : {}),
          // revoca dal link della pagina o solo via API: casi diversi, schede diverse
          subjects: [key],
          groupKey: `${key}|${s.revocation!.via ?? 'link'}|${sameAsReject}|${onlyResidual}`,
          headline: onlyResidual
            ? `Dopo la revoca, ${key} invia solo dati residui dalla pagina in cui si è revocato`
            : sameAsReject && onlyResource
            ? `Dopo la revoca, ${key} viene ancora scaricato, senza dati inviati né identificativi`
            : sameAsReject
            ? `Dopo la revoca, ${key} resta attivo come dopo il rifiuto: il ritiro del consenso non lo ferma`
            : `Dopo la revoca del consenso${viaApi ? ' (simulata via API)' : ''}, ${companyKey(key) !== key ? `${companyKey(key)} (${key})` : key} ${revokeActions([...newC, ...ssNew.map((st) => ({ name: st.key }))], [...again, ...ssAgain.map((st) => ({ name: st.key }))], rs, level)}${samePageOnly ? ', sulla pagina in cui si è revocato' : ''}${!ids && consentShort ? `, ${consentShort}` : ''}`,
          description:
            `Dopo aver accettato e poi revocato il consenso (${revocationHow(s.revocation!)}), per ${key} ${parts.join(' e ')}.` +
            (onlyResidual
              ? ' Sulle pagine visitate dopo la revoca non parte nulla: è compatibile con l\'invio di dati già raccolti sulla pagina corrente (molti strumenti li inviano alla chiusura o al cambio di pagina), non con una nuova raccolta.'
              : '') +
            (samePageOnly && !onlyResidual ? ' Dalle pagine visitate dopo la revoca non risultano richieste.' : '') +
            (sameAsReject && !onlyResource
              ? ` Lo stesso fornitore risulta attivo anche dopo il rifiuto (${refTo('attivazione-dopo-rifiuto', key)}): dopo la revoca il sito si comporta come dopo il rifiuto, quindi il ritiro del consenso non interrompe il tracciamento. La causa è la stessa e si corregge una volta sola, ma il fatto pesa come quello del rifiuto.`
              : ''),
          details: [
            // in ordine alfabetico: le ripetizioni elencano gli stessi cookie in ordine diverso e la riga si unisce in una
            ...(s.revocation!.remaining.length ? [`Cookie non tecnici ancora presenti subito dopo la revoca: ${[...s.revocation!.remaining].sort((x, y) => x.localeCompare(y)).join(', ')}`] : []),
            ...ssNew.map((st) => `chiave di storage ${storageLabel(st)} — ${st.origin}, scritta dopo la revoca${s.revocation!.otherPage ? '' : ` su ${st.firstSeenUrl}`}`),
            ...ssAgain.map((st) => `chiave di storage ${storageLabel(st)} — ${st.origin}, già presente, riscritta dopo la revoca${s.revocation!.otherPage ? '' : ` su ${st.renewals!.find((r) => r.stage === 'revoca')!.url}`}`),
            ...(pagesOf(all).exitLine ? [pagesOf(all).exitLine!] : []),
            ...originLines(all),
            ...(sample ? [`Richiesta di esempio: ${sample.msFromRevoke != null ? `${sample.msFromRevoke} ms dopo la revoca — ` : ''}${sample.url.slice(0, 200)}`] : []),
          ],
          evidence: sessionEvidence(s, ['4-dopo-revoca', '5-fine-revoca']),
          requestExcerpt: sample ? requestExcerpt(sample, s) : undefined,
        });
      }
    }
    return out;
  },
};

/**
 * Revoca non eseguita da interfaccia: lo strumento ha dovuto simulare la revoca con l'API del gestore del consenso, cosa che
 * un utente non può fare. Il fatto può dipendere dal sito (il comando non apre nulla) o dallo strumento (l'interfaccia si
 * apre ma non è stata usata): la sonda sul clic distingue i due casi. Con la sonda negativa il rilievo è "media", negli altri
 * casi "informativa": un'unica osservazione automatica non basta per dire che l'utente non può revocare.
 */
export const revocaNonEseguibile: Rule = {
  id: 'revoca-non-eseguibile',
  title: 'Revoca non eseguita da interfaccia',
  defaultSeverity: 'informativa',
  defaultNorms: ['gdpr7', 'garante2021'],
  evaluate({ sessions }) {
    const out: RawFinding[] = [];
    // revoca simulata via API, oppure riuscita solo dalla prima pagina del percorso dopo che sulla pagina dell'utente il
    // comando non ha aperto nulla (il comando di quella pagina resta un fatto)
    const otherOk = (x: SessionResult) => x.revocation?.via === 'link' && !!x.revocation.otherPage && !!x.revocation.probe && !probeOpened(x.revocation.probe);
    for (const s of sessions.filter((x) => x.scenario === 'revoca' && x.revocation?.outcome === 'eseguita' && (x.revocation.via === 'api' || otherOk(x)))) {
      const r = s.revocation!;
      const pr = r.probe;
      const opened = !!pr && probeOpened(pr);
      if (r.via === 'link') {
        out.push({
          site: s.site,
          scenario: s.scenario,
          pageUrl: pr!.urlBefore,
          severity: 'media',
          subjects: ['revoca'],
          groupKey: 'nessuna-interfaccia-altra-pagina',
          headline: `Il comando ${cmdLabel(pr!.command)} non ha aperto alcuna interfaccia per revocare il consenso (pagina ${pr!.urlBefore}); dalla prima pagina del percorso la revoca è riuscita`,
          description: `Nello scenario "revoca" è stato cliccato il comando ${cmdLabel(pr!.command)} sulla pagina ${pr!.urlBefore}, in cui si trovava l'utente: dopo il clic non è comparsa alcuna finestra, pannello o pagina del gestore del consenso (stesso indirizzo, nessun elemento nuovo riconosciuto, nessun banner visibile). Tornati alla prima pagina del percorso (${r.otherPage}), il comando ha aperto l'interfaccia e il consenso è stato revocato con un clic, come farebbe un utente: i comportamenti osservati dopo la revoca hanno quindi prova piena. Il fatto riguarda la pagina indicata: chi si trova lì non può revocare da quel comando e deve cambiare pagina. Va confermato a vista in un browser normale.`,
          details: [`Percorso della revoca: ${r.how}`, `Indirizzo prima/dopo il clic: ${pr!.urlBefore} / ${pr!.urlAfter}`],
          evidence: sessionEvidence(s, ['4a-dopo-clic', '4-dopo-revoca']).filter((e) => !e.file.endsWith('.har')),
        });
        continue;
      }
      const state = !pr ? 'senza-sonda' : opened ? 'interfaccia-aperta' : 'nessuna-interfaccia';
      const cmd = pr?.command ? cmdLabel(pr.command) : '';
      const headline =
        state === 'nessuna-interfaccia'
          ? `Il comando ${cmd} non ha aperto alcuna interfaccia per revocare il consenso${pr?.urlBefore ? ` (pagina ${pr.urlBefore})` : ''}`
          : state === 'interfaccia-aperta'
            ? 'La revoca da interfaccia non è stata eseguita dallo strumento (si è aperta un\'interfaccia, non usata)'
            : /^nessun (comando|link)/.test(r.how)
              ? 'Nessun comando trovato per revocare il consenso: la revoca è stata simulata via API'
              : 'La revoca da interfaccia non è stata verificata (simulata via API)';
      const description =
        state === 'nessuna-interfaccia'
          ? `Nello scenario "revoca" è stato cliccato il comando ${cmd}${pr?.urlBefore ? ` sulla pagina ${pr.urlBefore}` : ''}: dopo il clic non è comparsa alcuna finestra, pannello o pagina del gestore del consenso (stesso indirizzo, nessun elemento nuovo riconosciuto, nessun banner visibile). Lo strumento non ha potuto rifiutare da interfaccia e ha simulato la revoca con l'API del gestore, cosa che un utente non può fare. Il risultato riguarda questa pagina e questa esecuzione automatica: lo stesso comando su altre pagine del sito può comportarsi diversamente, e va confermato a vista, aprendo il comando in un browser normale. I comportamenti osservati dopo la revoca valgono per una revoca simulata e hanno una prova più debole.`
          : state === 'interfaccia-aperta'
            ? `Nello scenario "revoca" è stato cliccato il comando ${cmd} e dopo il clic si è aperta un'interfaccia (${pr!.uiOpened.join(', ') || (pr!.urlAfter !== pr!.urlBefore ? 'nuova pagina' : 'banner del gestore')}), ma lo strumento non è riuscito a usarla per rifiutare e ha simulato la revoca con l'API del gestore. È un limite dello strumento, non un fatto sul sito: il rilievo non dice che l'utente non possa revocare. I comportamenti osservati dopo la revoca valgono per una revoca simulata e hanno una prova più debole.`
            : /^nessun (comando|link)/.test(r.how)
              ? `Nello scenario "revoca" lo strumento non ha trovato nella pagina un comando per riaprire la scelta e ha simulato la revoca con l'API del gestore, cosa che un utente non può fare. Il comando può avere un testo non riconosciuto: va cercato a vista. I comportamenti osservati dopo la revoca valgono per una revoca simulata e hanno una prova più debole.`
              : `Nella sessione registrata la revoca da interfaccia non è stata eseguita e lo strumento ha simulato la revoca con l'API del gestore, cosa che un utente non può fare. La sessione non contiene la verifica di cosa si apre dopo il clic sul comando: non si può dire se sia un limite dello strumento o del sito (rigenerare la rilevazione con la versione corrente per distinguerlo). I comportamenti osservati dopo la revoca valgono per una revoca simulata e hanno una prova più debole.`;
      out.push({
        site: s.site,
        scenario: s.scenario,
        // la pagina è quella del clic sul comando, non la prima della sessione
        pageUrl: pr?.urlBefore ?? s.pages[0],
        // un singolo esito automatico negativo non basta per "alta": media, da confermare a vista
        severity: state === 'nessuna-interfaccia' ? 'media' : 'informativa',
        subjects: ['revoca'],
        groupKey: state,
        headline,
        description,
        details: [`Percorso della revoca: ${r.how}`, ...(pr ? [`Indirizzo prima/dopo il clic: ${pr.urlBefore} / ${pr.urlAfter}`] : [])],
        evidence: sessionEvidence(s, ['4a-dopo-clic', '4-dopo-revoca']).filter((e) => !e.file.endsWith('.har')),
      });
    }
    return out;
  },
};

/** Revoca non eseguibile o cookie non tecnici rimasti dopo la revoca. */
export const esitoRevoca: Rule = {
  id: 'esito-revoca',
  title: 'Revoca del consenso',
  defaultSeverity: 'bassa',
  defaultNorms: ['gdpr7', 'garante2021'],
  evaluate({ sessions }) {
    const out: RawFinding[] = [];
    for (const s of sessions.filter((x) => x.scenario === 'revoca' && x.revocation)) {
      const r = s.revocation!;
      if (r.outcome === 'non-trovata') {
        out.push({
          site: s.site,
          scenario: s.scenario,
          pageUrl: s.pages[0],
          groupKey: 'non-trovata',
          headline: 'Dopo aver accettato, non è stato trovato un modo per revocare il consenso dalla pagina',
          description: `Dopo l'accettazione non è stato possibile revocare il consenso dalla pagina: ${r.how}.`,
          details: [],
          evidence: sessionEvidence(s, ['3-fine', '4-dopo-revoca']).filter((e) => !e.file.endsWith('.har')),
        });
      } else if (r.remaining.length) {
        out.push({
          site: s.site,
          scenario: s.scenario,
          pageUrl: s.pages[0],
          severity: 'informativa',
          groupKey: `cookie-rimasti|${r.via ?? 'link'}`,
          // "scritti durante il consenso" sarebbe falso per i cookie già presenti prima di qualsiasi scelta
          description: (() => {
            const before = new Set(s.cookies.filter((c) => c.phase === 'prima').map((c) => `${c.name} (${c.domain})`));
            const pre = r.remaining.filter((x) => before.has(x)).length;
            const n = r.remaining.length;
            const origin = pre === n ? (n === 1 ? ', già scritto prima di qualsiasi scelta sul banner' : ', tutti già scritti prima di qualsiasi scelta sul banner') : pre ? `, di cui ${pre} già ${plural(pre, 'scritto', 'scritti')} prima di qualsiasi scelta sul banner` : `, ${plural(n, 'scritto', 'scritti')} durante il consenso`;
            return `Dopo la revoca (${revocationHow(r)}) restano nel browser ${nWords(n, 'cookie non tecnico presente', 'cookie non tecnici presenti')} prima della revoca${origin}. Quanto il browser scrive o invia dopo la revoca è descritto nelle schede dei singoli fornitori.`;
          })(),
          details: r.remaining,
          evidence: sessionEvidence(s, ['4-dopo-revoca']).filter((e) => !e.file.endsWith('.har')),
        });
      }
    }
    return out;
  },
};

/** Accettata solo la categoria statistica: partono comunque marketing, social o registrazione sessioni. */
export const personalizzazioneNonRispettata: Rule = {
  id: 'personalizzazione-non-rispettata',
  title: 'Attivazioni oltre le categorie scelte',
  defaultSeverity: 'alta',
  defaultNorms: ['art122', 'eprivacy53', 'garante2021', 'gdpr4_11', 'gdpr7'],
  evaluate({ sessions }) {
    const out: RawFinding[] = [];
    const notAllowed = (c: Category) => NON_TECHNICAL.has(c) && c !== 'statistica';
    const afterReject = activeAfterReject(sessions);
    for (const s of sessions.filter((x) => x.scenario === 'personalizza' && x.interaction.outcome === 'eseguito')) {
      const cookies = s.cookies.filter((c) => c.phase === 'dopo' && notAllowed(c.classification.category));
      const reqs = s.requests.filter((r) => r.phase === 'dopo' && r.tracker && notAllowed(r.tracker.category) && !isConsentModeDeniedPing(r));
      const stores = (s.storage ?? []).filter((st) => st.phase === 'dopo' && notAllowed(st.classification.category));
      // La scelta per categoria è accertata solo se lo stato registrato dal gestore la conferma
      const verified = s.interaction.verification === 'verificato';
      const groups = groupBy([...cookies.map((c) => ({ key: cookieVendor(c), cat: c.classification.category })), ...stores.map((st) => ({ key: storageVendor(st), cat: st.classification.category })), ...reqs.map((r) => ({ key: requestVendor(r), cat: r.tracker!.category }))], (x) => x.key);
      for (const [key, items] of groups) {
        const cs = cookies.filter((c) => cookieVendor(c) === key);
        const rs = reqs.filter((r) => requestVendor(r) === key);
        const ss = stores.filter((st) => storageVendor(st) === key);
        const level = cs.length || ss.length ? 'identificativo' : requestEvidenceLevel(rs);
        // Attivo anche dopo il rifiuto: non è un'attivazione "oltre le categorie scelte", è lo stesso comportamento
        const sameAsReject = afterReject.get(s.site)?.has(key) ?? false;
        const label = `${key} (${CATEGORY_LABEL[items[0].cat]})`;
        // solo ping con ad_storage negato (gcs=G10x), nessun identificativo: Google riceve dati ma dichiarando il consenso
        // pubblicitario negato, come nei ping dopo il rifiuto (stessa priorità di quella regola)
        const adsDenied = level === 'raccolta' && rs.filter((r) => requestEvidenceLevel([r]) === 'raccolta').every(isAdStorageDenied);
        const what = [cs.length ? `cookie ${cs.map((c) => c.name).join(', ')}` : '', ss.length ? `${ss.length === 1 ? 'chiave di storage' : 'chiavi di storage'} ${ss.map(storageLabel).join(', ')}` : '', rs.length ? `${nReq(rs.length)} a ${hostsSummary(rs)}${requestBreakdown(rs)}` : ''].filter(Boolean).join('; ');
        out.push({
          site: s.site,
          scenario: s.scenario,
          pageUrl: s.pages[0],
          // Stesso comportamento del rifiuto: già nei rilievi del rifiuto, qui solo come conferma.
          // Scelta non verificata sullo stato del gestore o solo risorse scaricate: prova più debole.
          severity: sameAsReject ? 'bassa' : level === 'risorsa' && !verified ? 'bassa' : level === 'risorsa' || !verified || adsDenied ? 'media' : undefined,
          evidenceLevel: level,
          subjects: [key],
          groupKey: `${key}|${sameAsReject}|${verified}`,
          headline: sameAsReject
            ? `Accettando solo la statistica, ${label} si comporta come dopo il rifiuto`
            : verified
              ? adsDenied
                ? `Accettando solo la statistica, ${label} riceve dati con il consenso pubblicitario negato (Consent Mode), senza cookie`
                : `Accettando solo la statistica, ${label} si attiva comunque`
              : `Dopo una scelta per categoria non verificata, ${label} risulta attivo`,
          description:
            `Dopo aver accettato solo la categoria statistica (${s.interaction.detail}), si attiva ${label}: ${what}.` +
            (adsDenied ? ' Le richieste di raccolta dichiarano ad_storage negato (gcs=G10x): partono senza cookie pubblicitari, ma trasmettono dati della navigazione.' : '') +
            (verified ? '' : ` La scelta non è stata verificata sullo stato registrato dal gestore del consenso (${s.interaction.verification}): non è accertato che sia stata accettata la sola statistica, il fatto va letto con questa cautela.`) +
            (sameAsReject ? ` Lo stesso fornitore risulta attivo anche dopo il rifiuto (${refTo('attivazione-dopo-rifiuto', key, items[0].cat)}): è lo stesso comportamento del rifiuto, non un'attivazione legata alle categorie scelte.` : ''),
          details: [`Verifica dello stato del consenso: ${s.interaction.verification} — ${s.interaction.verificationDetail}`],
          evidence: sessionEvidence(s, ['2-dopo-scelta', '3-fine']),
          requestExcerpt: rs.length ? requestExcerpt(strongestRequest(rs), s) : undefined,
        });
      }
    }
    return out;
  },
};

/**
 * Cosa fa il fornitore dopo la revoca, in parole precise: scrive identificativi nuovi, riscrive quelli già presenti
 * (nominandoli se sono pochi), invia la registrazione della sessione, riceve dati o è solo caricato.
 */
/** Scritture e invii sulla pagina della revoca entro questo tempo dal clic: residui di operazioni già in corso. */
const REVOKE_GRACE_MS = 3000;

function revokeActions(newC: { name: string }[], again: { name: string }[], rs: { purpose?: string }[], level: string): string {
  // lo stesso nome come cookie e come chiave di storage (es. rxvt) si nomina una volta
  const names = (cs: { name: string }[]) => {
    const ns = [...new Set(cs.map((c) => c.name))];
    return ns.length <= 3 ? ` (${ns.join(', ')})` : '';
  };
  const acts: string[] = [];
  const uniq = (cs: { name: string }[]) => [...new Map(cs.map((c) => [c.name, c])).values()];
  newC = uniq(newC);
  again = uniq(again);
  if (newC.length) acts.push(`scrive ${newC.length === 1 ? 'un nuovo identificativo' : `${newC.length} nuovi identificativi`}${names(newC)}`);
  if (again.length) acts.push(`riscrive ${again.length === 1 ? "l'identificativo già presente" : `${again.length} identificativi già presenti`}${names(again)}`);
  if (rs.some((r) => /Session Replay|registrazione della sessione/i.test(r.purpose ?? ''))) acts.push('invia la registrazione della sessione (Session Replay)');
  else if (!acts.length) acts.push(level === 'raccolta' ? 'continua a ricevere dati' : 'continua a essere caricato');
  return acts.length > 1 ? `${acts.slice(0, -1).join(', ')} e ${acts[acts.length - 1]}` : acts[0];
}
