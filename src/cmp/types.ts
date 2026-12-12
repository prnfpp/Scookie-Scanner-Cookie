import type { Frame, Page } from 'playwright';
import type { ChoiceLayer, DeclaredItem } from '../types.js';
import type { OnGesture } from './dom.js';

export type Choice = 'rifiuta' | 'accetta';

export interface ChoiceResult {
  ok: boolean;
  layer: ChoiceLayer | null;
  via: 'click' | 'api' | null;
  detail: string;
  /** Elementi cliccati, in ordine, con la loro descrizione (es. pulsante "Impostazioni", poi pulsante "Rifiuta tutti"). */
  clicked?: string[];
}

export interface ConsentCheck {
  /** true = lo stato corrisponde alla scelta, false = incoerente, null = non determinabile. */
  consistent: boolean | null;
  detail: string;
}

/**
 * Adattatore per un gestore del consenso noto.
 * Ogni adattatore è un modulo a sé: per aggiungerne uno basta crearlo e registrarlo in registry.ts.
 */
export interface CmpAdapter {
  id: string;
  name: string;
  /** True se il CMP è presente sulla pagina (API JavaScript o elementi DOM). */
  detect(page: Page): Promise<boolean>;
  /** True se il banner del CMP è visibile (elementi del banner visibili sullo schermo). */
  bannerVisible(page: Page): Promise<boolean>;
  /**
   * Visibilità del banner letta dallo stato del CMP (es. classi che il gestore mette al banner mostrato o chiuso).
   * Ha la precedenza sugli altri controlli: true/false = deciso dal gestore, null = stato non leggibile.
   */
  isBannerVisible?(page: Page): Promise<boolean | null>;
  /**
   * Esegue la scelta. In modalità "click" usa i pulsanti reali (come farebbe l'utente);
   * in modalità "api" chiama l'API del CMP, usata solo come ultimo ripiego.
   * Ritorna null se l'adattatore non supporta la modalità (es. TCF, che espone solo lo stato).
   * Ogni adattatore deve attendere `gesture` subito prima di ogni click e di ogni chiamata all'API che cambia il consenso.
   */
  choose(page: Page, choice: Choice, mode: 'click' | 'api', gesture?: OnGesture): Promise<ChoiceResult | null>;
  /** Stato del consenso letto dal CMP, da registrare come evidenza. */
  consentState(page: Page): Promise<unknown>;
  /** Verifica che lo stato registrato dopo la scelta corrisponda alla scelta. */
  checkConsent(state: unknown, choice: Choice): ConsentCheck;
  /** Elenco dichiarato letto dal CMP, se disponibile. */
  declared?(page: Page): Promise<DeclaredItem[] | null>;
  /** Selettori della X di chiusura del banner del gestore. */
  closeSelectors?: string[];
  /** Categorie del secondo livello lette dagli interruttori del gestore (pannello delle preferenze aperto). */
  categories?(page: Page): Promise<{ label: string; checked: boolean; disabled: boolean }[] | null>;
  /** Riapre il banner con l'API del CMP (es. HubSpot showBanner), per poi rifiutare con un click. */
  reopen?(page: Page): Promise<boolean>;
}

export type FrameLike = Page | Frame;
