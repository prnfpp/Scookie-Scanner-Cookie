import { groupBy, nReq, requestExcerpt, sessionEvidence } from '../helpers.js';
import type { RawFinding, Rule } from '../types.js';
import { hostOf, registrableDomain } from '../../util/domains.js';
import type { RequestRecord, SessionResult } from '../../types.js';

/** Etichetta di sottodominio tipica di un ambiente di sviluppo, collaudo o anteprima (dev, staging, test, qa, uat…). */
const DEV_LABEL = /(^|[.-])(dev|develop|development|devel|staging|stage|stg|test|testing|qa|uat|preprod|pre-prod|preview|sandbox|demo|collaudo|sviluppo)\d*([.-]|$)/;

const PRIVATE_IP = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/;
const LOCAL_NAME = /(^localhost$|\.localhost$|\.local$|\.internal$|\.test$|\.invalid$|\.example$)/;
const TUNNEL = /\.(ngrok\.io|ngrok-free\.app|ngrok\.app|trycloudflare\.com|loca\.lt|localtunnel\.me)$/;

/**
 * Perché l'host sembra un ambiente non di produzione, oppure null. `siteRegs` sono i domini registrabili dei siti
 * esaminati: un nome da ambiente di prova conta se l'host è un sottodominio di un sito esaminato o se contiene il marchio
 * del sito (altrimenti "sandbox.fornitore.com" è l'ambiente di prova di un fornitore, non del sito).
 */
export function devEnvironmentKind(host: string, siteRegs: Set<string>): string | null {
  const h = host.replace(/^\./, '').toLowerCase();
  if (!h) return null;
  if (PRIVATE_IP.test(h) || h === '::1' || LOCAL_NAME.test(h)) return 'indirizzo locale o riservato';
  if (TUNNEL.test(h)) return 'tunnel di sviluppo';
  const reg = registrableDomain(h);
  if (siteRegs.has(reg) && h !== reg && DEV_LABEL.test(h.slice(0, h.length - reg.length - 1))) return 'sottodominio del sito con nome da ambiente di sviluppo o collaudo';
  // host di un altro dominio (es. quello di chi ha realizzato il sito) il cui nome unisce il marchio del sito a una sigla di
  // ambiente di prova (es. "conte-dev.agenzia.it"): "sandbox.fornitore.com" senza il nome del sito non conta
  if (!siteRegs.has(reg) && DEV_LABEL.test(h)) {
    const tokens = new Set(h.split(/[.-]/));
    const brand = [...siteRegs].map((r) => r.split('.')[0]).find((b) => b.length >= 4 && tokens.has(b));
    if (brand) return `host con nome da ambiente di sviluppo o collaudo che contiene il nome del sito ("${brand}"), su un altro dominio (${reg})`;
  }
  return null;
}

/**
 * Richieste o cookie diretti a host con nome da ambiente di sviluppo, collaudo o locale durante la navigazione del sito.
 * Si basa solo sul nome dell'host: lo strumento non sa cosa ci sia dietro.
 */
export const ambienteDiSviluppo: Rule = {
  id: 'ambiente-di-sviluppo',
  title: 'Host con nome da ambiente di sviluppo o collaudo',
  defaultSeverity: 'bassa',
  defaultNorms: ['gdpr5'],
  evaluate({ sessions }) {
    const out: RawFinding[] = [];
    const siteRegs = new Set(sessions.map((s) => registrableDomain(hostOf(s.site))));
    for (const [site, list] of groupBy(sessions, (s) => s.site)) {
      // se è il sito stesso a essere un ambiente di prova (es. localhost, .test), non c'è "produzione" da confrontare
      if (devEnvironmentKind(hostOf(site), siteRegs) || /^(localhost|127\.)/.test(hostOf(site))) continue;
      const siteHost = hostOf(site);
      const byHost = new Map<string, { kind: string; reqs: { s: SessionResult; r: RequestRecord }[]; cookies: Set<string> }>();
      const entry = (host: string, kind: string) => {
        const e = byHost.get(host) ?? { kind, reqs: [], cookies: new Set<string>() };
        byHost.set(host, e);
        return e;
      };
      for (const s of list) {
        for (const r of s.requests) {
          const kind = r.host !== siteHost ? devEnvironmentKind(r.host, siteRegs) : null;
          if (kind) entry(r.host, kind).reqs.push({ s, r });
        }
        for (const c of s.cookies) {
          const host = c.domain.replace(/^\./, '').toLowerCase();
          const kind = host !== siteHost ? devEnvironmentKind(host, siteRegs) : null;
          if (kind) entry(host, kind).cookies.add(c.name);
        }
      }
      if (!byHost.size) continue;
      const hosts = [...byHost].sort((a, b) => b[1].reqs.length - a[1].reqs.length || a[0].localeCompare(b[0]));
      const withReqs = hosts.filter(([, e]) => e.reqs.length);
      const first = withReqs[0]?.[1].reqs[0];
      out.push({
        site,
        scenario: null,
        pageUrl: first?.r.pageUrl ?? null,
        severity: withReqs.length ? 'bassa' : 'informativa',
        groupKey: 'ambiente-sviluppo',
        headline: `Durante la navigazione ${hosts.length === 1 ? 'compare un host' : `compaiono ${hosts.length} host`} con nome da ambiente di sviluppo o collaudo`,
        description:
          `Durante la navigazione ${hosts.length === 1 ? 'compare 1 host' : `compaiono ${hosts.length} host`} il cui nome è tipico di ambienti di sviluppo, collaudo o locali (${hosts.slice(0, 4).map(([h]) => h).join(', ')}${hosts.length > 4 ? ` e altri ${hosts.length - 4}` : ''}). ` +
          'La rilevazione si basa soltanto sul nome dell\'host: lo strumento non verifica cosa ospiti né se contenga dati reali.',
        details: hosts.map(([h, e]) => {
          const reqSessions = new Set(e.reqs.map((x) => x.s.id)).size;
          return `${h} — ${e.kind}${e.reqs.length ? `; ${nReq(e.reqs.length)} in ${reqSessions} ${reqSessions === 1 ? 'sessione' : 'sessioni'} (es. ${e.reqs[0].r.url.slice(0, 160)})` : ''}${e.cookies.size ? `; cookie con questo dominio: ${[...e.cookies].sort().join(', ')}` : ''}`;
        }),
        evidence: first ? sessionEvidence(first.s, ['1-banner']) : [],
        requestExcerpt: first ? requestExcerpt(first.r, first.s) : undefined,
        sessionIds: [...new Set(hosts.flatMap(([, e]) => e.reqs.map((x) => x.s.id)))],
      });
    }
    return out;
  },
};
