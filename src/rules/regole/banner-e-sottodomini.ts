import { NON_TECHNICAL } from '../../types.js';
import { groupBy, sessionEvidence } from '../helpers.js';
import type { RawFinding, Rule } from '../types.js';
import { nWords, plural } from '../../util/text.js';
import { isMatomo, matomoCookieMode } from '../../classify/firstparty.js';

/** Nessun banner rilevato sulla home di un sito. */
export const bannerAssente: Rule = {
  id: 'banner-assente',
  title: 'Nessun banner di consenso rilevato',
  defaultSeverity: 'informativa',
  defaultNorms: ['garante2021', 'gdpr13'],
  evaluate({ sessions, exit }) {
    const out: RawFinding[] = [];
    // Fuori da UE/SEE, o senza verifica, l'assenza del banner può dipendere dalla geolocalizzazione del CMP.
    const geoCaveat = !exit.verified || exit.inEu === false;
    for (const [site, list] of groupBy(sessions, (s) => s.site)) {
      if (list.some((s) => s.interaction.bannerVisibleBefore)) continue;
      const home = list.find((s) => s.scenario === 'nessuna-azione') ?? list[0];
      const cmps = [...new Set(list.flatMap((s) => s.interaction.detectedCmps))];
      if (cmps.length) {
        // il gestore c'è ma non mostra nulla: spesso per il paese del visitatore. Senza questo rilievo il rapporto
        // parlerebbe di "prima della scelta" su un sito in cui nessuna scelta è stata proposta
        out.push({
          site,
          scenario: null,
          pageUrl: home.pages[0],
          severity: geoCaveat ? 'informativa' : 'media',
          headline: `Il gestore del consenso (${cmps.join(', ')}) è presente, ma il banner non è mai comparso`,
          description:
            `Nelle pagine visitate è stato riconosciuto ${cmps.join(', ')}, ma in nessuna sessione è comparso il banner: al visitatore non è stata proposta alcuna scelta. ` +
            'Le scelte degli altri scenari, se eseguite, sono state date con l\'API del gestore.',
          details: geoCaveat ? [`Attenzione: ${exit.note} Molti gestori mostrano il banner solo a visitatori da UE/SEE: i rilievi di questo sito descrivono ciò che riceve un visitatore da quel paese.`] : [],
          evidence: sessionEvidence(home, ['1-banner']),
        });
        continue;
      }
      // Matomo di prima parte senza cookie e senza dati dell'utente negli hit non conta come tracciamento che richiede
      // un banner: ha un rilievo proprio, con le condizioni da verificare (IP mascherato, nessun incrocio)
      const mode = matomoCookieMode(list);
      const ownCookieless = (r: (typeof list)[number]['requests'][number]) =>
        mode.state === 'senza-cookie' && !mode.userData.length && r.party === 'prima' && !!r.tracker && isMatomo(r.tracker.company);
      const nonTechReqs = list.flatMap((s) => s.requests.filter((r) => r.tracker && NON_TECHNICAL.has(r.tracker.category)));
      const nonTech =
        list.some((s) => [...s.cookies, ...s.storage].some((c) => NON_TECHNICAL.has(c.classification.category))) ||
        nonTechReqs.some((r) => !ownCookieless(r));
      const onlyCookieless = !nonTech && nonTechReqs.length > 0;
      out.push({
        site,
        scenario: null,
        pageUrl: home.pages[0],
        severity: nonTech && !geoCaveat ? 'media' : 'informativa',
        headline: nonTech ? 'Nessun banner di consenso, pur in presenza di tracciamenti' : undefined,
        description:
          `In nessuna delle pagine visitate è stato rilevato un banner o un gestore del consenso.` +
          (nonTech
            ? ' Sono però presenti cookie o richieste di categoria non tecnica (vedi inventario).'
            : onlyCookieless
              ? ' Le sole raccolte non tecniche osservate sono di Matomo di prima parte in modalità senza cookie, senza dati dell\'utente negli hit: sono descritte nel rilievo dedicato, con le condizioni non verificabili dal browser.'
              : ' Non sono stati osservati cookie, archivi o richieste di categoria non tecnica.'),
        details: [
          `Pagine visitate: ${[...new Set(list.flatMap((s) => s.pages))].length}`,
          ...(geoCaveat ? [`Attenzione: ${exit.note} Molti CMP mostrano il banner solo a visitatori da UE/SEE.`] : []),
        ],
        evidence: sessionEvidence(home, ['1-banner']),
      });
    }
    return out;
  },
};

/** Sottodomini dello stesso dominio con CMP diversi, banner presenti solo in parte, policy su altri domini. */
export const sottodominiDisomogenei: Rule = {
  id: 'sottodomini-disomogenei',
  title: 'Gestione del consenso diversa tra sottodomini',
  defaultSeverity: 'bassa',
  defaultNorms: ['garante2021', 'gdpr13'],
  evaluate({ sessions, config, declared }) {
    const out: RawFinding[] = [];
    // Lo stesso sito descritto in due elenchi dichiarati diversi (es. il CMP di www elenca cookie di un sottodominio
    // che ha un proprio banner e una propria informativa).
    for (const target of declared) {
      // senza un elenco proprio non ci sono "due dichiarazioni": c'è solo quella dell'altro sito
      if (!target.source) continue;
      const host = new URL(target.site).hostname;
      const about = (i: { domain?: string }) => !!i.domain && (i.domain.replace(/^\./, '') === host || i.domain.endsWith(`.${host}`));
      // altri elenchi (con fonte diversa) che contengono voci di questo sito; elenchi identici contano una volta
      const others = declared.filter((o) => o !== target && o.source && o.source !== target.source && o.items.some(about));
      const bySource = groupBy(others, (o) => o.source!);
      if (!bySource.size) continue;
      for (const [source, sites] of bySource) {
        const items = [...new Map(sites[0].items.filter(about).map((i) => [`${i.name}|${i.domain}`, i])).values()];
        // le stesse voci, con la stessa categoria, anche nell'elenco del sito: è la stessa dichiarazione pubblicata
        // in due posti (es. l'elenco OneTrust incorporato nella cookie policy), non due dichiarazioni diverse
        const same = (a: { name: string; domain?: string; category: string }, b: typeof a) =>
          a.name.toLowerCase() === b.name.toLowerCase() && (a.domain ?? '').replace(/^\./, '') === (b.domain ?? '').replace(/^\./, '') && a.category === b.category;
        if (items.every((i) => target.items.some((t) => same(i, t)))) continue;
        out.push({
          site: target.site,
          scenario: null,
          pageUrl: null,
          severity: 'bassa',
          groupKey: `doppia-dichiarazione|${source}`,
          headline: `Per ${host} esistono due elenchi dichiarati diversi`,
          description:
            `L'elenco dichiarato ${source} (usato da ${sites.map((o) => o.site).join(', ')}) contiene ${items.length === 1 ? '1 voce' : `${items.length} voci`} relative a ${host}, ` +
            `che però usa un proprio elenco (${target.source ?? 'nessun elenco leggibile'}). Per lo stesso sito esistono quindi due dichiarazioni diverse.`,
          details: items.slice(0, 15).map((i) => `${i.name} (${i.domain}) — categoria dichiarata: ${i.declaredCategory || '—'}`),
          evidence: [],
        });
      }
    }
    for (const [domain, list] of groupBy(sessions, (s) => s.registrableDomain)) {
      // solo le sessioni in cui banner e gestore sono stati osservati sul sito stesso (non una scelta fatta altrove)
      const bySite = groupBy(list.filter((s) => !s.interaction.choiceOn), (s) => s.site);
      if (bySite.size < 2) continue;
      const profile = [...bySite].map(([site, ss]) => ({
        site,
        cmps: [...new Set(ss.flatMap((s) => s.interaction.detectedCmps).filter((c) => c !== 'IAB TCF v2'))].sort(),
        banner: ss.some((s) => s.interaction.bannerVisibleBefore),
      }));
      const signatures = new Set(profile.map((p) => `${p.banner}|${p.cmps.join(',')}`));
      if (signatures.size < 2) continue;
      // una scheda per sito con la stessa chiave: il motore le riunisce in una sola, con tutti i siti (pagine da aprire,
      // sessioni in «Dove») invece del solo nome di dominio, che non è una pagina
      for (const p of profile) {
        const first = bySite.get(p.site)!.find((s) => s.scenario === 'nessuna-azione') ?? bySite.get(p.site)![0];
        out.push({
          site: p.site,
          scenario: null,
          pageUrl: first.pages[0] ?? null,
          groupKey: `disomogenei|${domain}`,
          headline: `I siti del dominio ${domain} non gestiscono il consenso nello stesso modo`,
          description: `I siti del dominio ${domain} non gestiscono il consenso nello stesso modo: banner e gestore del consenso cambiano da un sito all'altro.`,
          details: [`${p.site}: banner ${p.banner ? 'visibile' : 'non rilevato'}; gestore del consenso: ${p.cmps.join(', ') || 'nessuno'}`],
          evidence: sessionEvidence(first, ['1-banner']),
        });
      }
    }
    for (const site of config.siti) {
      if (!site.cookiePolicy) continue;
      const policyHost = new URL(site.cookiePolicy, site.url).hostname;
      const siteHost = new URL(site.url).hostname;
      if (policyHost !== siteHost) {
        out.push({
          site: new URL(site.url).origin,
          scenario: null,
          pageUrl: site.cookiePolicy,
          severity: 'informativa',
          description: `La cookie policy indicata per ${siteHost} è pubblicata su un altro host (${policyHost}).`,
          details: [`Cookie policy: ${site.cookiePolicy}`],
          evidence: [],
        });
      }
    }
    return out;
  },
};

/**
 * Banner comparso in alcune sessioni e non in altre dello stesso sito, anche dopo la ripetizione automatica.
 * Spesso dipende da script del CMP che non si caricano: per l'utente significa nessun banner in quella visita.
 */
export const bannerIntermittente: Rule = {
  id: 'banner-intermittente',
  title: 'Banner non sempre presente',
  defaultSeverity: 'bassa',
  defaultNorms: ['garante2021', 'gdpr13'],
  evaluate({ sessions }) {
    const out: RawFinding[] = [];
    for (const [site, list] of groupBy(sessions, (s) => s.site)) {
      const without = list.filter((s) => !s.interaction.bannerVisibleBefore);
      if (!without.length || without.length === list.length) continue;
      out.push({
        site,
        scenario: null,
        pageUrl: without[0].pages[0],
        description:
          `Il banner non è comparso in ${nWords(without.length, 'sessione', 'sessioni')} su ${list.length}` +
          `${without.some((s) => s.retryOf) ? ', anche dopo una ripetizione automatica' : ''}. Nelle altre sessioni lo stesso sito lo mostra.`,
        details: without.map((s) => {
          const failed = [...new Set(s.requests.filter((r) => r.failure).map((r) => `${r.host} (${r.failure})`))];
          return `${s.id} (${s.scenario}, ${s.pages[0]})${failed.length ? ` — richieste senza risposta: ${failed.slice(0, 5).join(', ')}` : ''}`;
        }),
        evidence: sessionEvidence(without[0], ['1-banner']),
      });
    }
    return out;
  },
};

/** Navigazione intercettata da un sistema anti-bot: le sessioni non sono valide e i dati non descrivono il sito. */
export const accessoBloccato: Rule = {
  id: 'accesso-bloccato',
  title: 'Accesso bloccato da un sistema anti-bot',
  defaultSeverity: 'informativa',
  defaultNorms: [],
  evaluate({ sessions, blocked }) {
    const out: RawFinding[] = [];
    for (const [site, list] of groupBy(blocked, (s) => s.site)) {
      const total = list.length + sessions.filter((s) => s.site === site).length;
      const providers = [...new Set(list.map((s) => s.blocked!.provider))];
      const all = list.length === total;
      out.push({
        site,
        scenario: null,
        pageUrl: list[0].blocked!.url,
        headline: `${list.length === total ? 'Sito non analizzabile' : `${nWords(list.length, 'sessione', 'sessioni')} su ${total} non ${plural(list.length, 'valida', 'valide')}`}: accesso bloccato da ${providers.join(', ')}`,
        description:
          `${nWords(list.length, 'sessione', 'sessioni')} su ${total} ${plural(list.length, 'è stata intercettata', 'sono state intercettate')} da ${providers.join(', ')} con una pagina di verifica anti-bot. ` +
          (all
            ? 'Il sito non è stato analizzabile: nessun rilievo è stato ricavato da queste sessioni.'
            : 'Queste sessioni sono escluse dalle regole: i rilievi del sito derivano solo dalle sessioni valide.') +
          ' Il tool non tenta di aggirare questi sistemi; si può ripetere l\'audit con il browser visibile o in un altro momento.',
        details: list.map((s) => `${s.id} (${s.scenario}) — ${s.blocked!.signal} su ${s.blocked!.url}`),
        evidence: sessionEvidence(list[0], ['1-banner']),
      });
    }
    return out;
  },
};
