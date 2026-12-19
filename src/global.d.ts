export {};

declare global {
  interface Window {
    /**
     * Set by the inline URL-sanitizer in the root layout: the handed-off payment
     * query (`q`), post-unlock destination (`next`), and prefill-link payload
     * (`d`, e.g. a link shared from the Polaris WhatsApp bot) are lifted out of
     * the URL — so they never reach analytics, the Referer, or browser history —
     * and parked here for the app (Landing / Studio / unlock page) to consume on
     * mount.
     */
    __fofHandoff?: { q: string | null; next: string | null; d: string | null };
    /** Landing prompt typed before the page hydrated (LANDING_EARLY_KEYS). */
    __fofLandingDraft?: string;
    /** Enter was pressed in the landing prompt before the page hydrated. */
    __fofLandingEnter?: boolean;
    /** The landing page has hydrated; the early key script stands down. */
    __fofLandingReady?: boolean;
  }
}
