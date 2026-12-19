import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Outfit } from "next/font/google";
import Script from "next/script";
import "./globals.css";
import { AnalyticsProvider } from "@/components/AnalyticsProvider";
import { VercelWebAnalytics } from "@/components/VercelWebAnalytics";
import { gaDisableBootstrap } from "@/lib/analytics-optout";
import { THEME_BOOT_SCRIPT } from "@/lib/state/themeBoot";
import { AUTHOR_NAME, AUTHOR_URL, COMMUNITY_NAME } from "@/lib/site";

// Brand fonts, per fintechnorth BRAND.md: Outfit (300/400/600) is the display
// and UI face, JetBrains Mono (400) the signal mono (numbers, tags, step
// counts). next/font/google self-hosts both at build time, so the page makes
// no runtime request to Google. globals.css reads --font-outfit / --font-jbmono.
const outfit = Outfit({
  variable: "--font-outfit",
  subsets: ["latin"],
  weight: ["300", "400", "600"],
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jbmono",
  subsets: ["latin"],
  weight: ["400"],
  display: "swap",
});

// One locked name everywhere: title tag, OG title, Twitter title.
const TITLE = "Flow of Funds, by Fintech North";
const DESCRIPTION =
  "How money moves, drawn. Describe a payment and get an editable diagram that keeps approval, money movement and settlement apart. Typical flows, simplified, drawn by AI: check the details. An independent project by Fintech North.";
const KEYWORDS = [
  "flow of funds",
  "flow of funds diagram",
  "payment flow diagram",
  "Canadian payments",
  "Interac",
  "Lynx",
  "Real-Time Rail",
  "card settlement",
  "sponsor bank",
  "FBO account",
  "fintech",
  "Fintech North",
];

// Canonical public host is flows.fintechnorth.ca (note the plural). Pin it so
// canonical, OG, and Twitter URLs are always the real domain — never the
// VERCEL_PROJECT_PRODUCTION_URL (which is a *.vercel.app host and must not show
// up in any share/OG copy). metadataBase also makes the OpenGraph image resolve
// to an absolute URL so link previews (WhatsApp, iMessage, Slack) render. Dev
// falls back to localhost.
const SITE_URL =
  process.env.NODE_ENV === "production"
    ? "https://flows.fintechnorth.ca"
    : "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: TITLE,
  description: DESCRIPTION,
  applicationName: "Flow of Funds",
  keywords: KEYWORDS,
  authors: [{ name: AUTHOR_NAME, url: AUTHOR_URL }],
  creator: AUTHOR_NAME,
  publisher: COMMUNITY_NAME,
  alternates: { canonical: "https://flows.fintechnorth.ca" },
  // Browser-tab + PWA identity: the Fintech North Polaris mark (crimson North
  // Star + charcoal nodes), shipped from the brand kit. The SVG favicon
  // (public/icon.svg) is preferred by modern browsers; the brand favicon.ico
  // (src/app/favicon.ico, Next's file convention) is auto-linked as the legacy
  // fallback, so we only declare the SVG here to avoid a duplicate .ico <link>.
  // apple-touch-icon is the white Polaris-flow tile in public/ (the tool's daylight
  // world, vs the community site's dark tile). The whole icon set is generated from
  // assets/icons/*.master.svg by scripts/gen-icons.sh. The manifest
  // (public/manifest.webmanifest) carries the maskable PWA icons; it,
  // apple-touch-icon, and these icons are whitelisted past the gate in
  // middleware.ts.
  icons: {
    icon: [{ url: "/icon.svg", type: "image/svg+xml" }],
    apple: "/apple-touch-icon.png",
  },
  manifest: "/manifest.webmanifest",
  // Do NOT set metadata.robots here; the robots route is owned separately.
  // Share cards: the default card is the file-based app/opengraph-image.tsx
  // (a coin on a payer-to-payee path), inherited by every route without its
  // own; /share/[hash] renders a per-diagram card. No `images` here on purpose:
  // an explicit config image would shadow the file convention. Twitter/X falls
  // back to og:image when twitter:image is absent. Pages with their own
  // openGraph reference the route explicitly via DEFAULT_OG_IMAGE (_og/brand).
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    type: "website",
    url: "https://flows.fintechnorth.ca",
    siteName: "Flow of Funds, by Fintech North",
    locale: "en_CA",
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
  },
};

// Mobile viewport: device-width so the layout fits the screen; viewportFit cover
// activates env(safe-area-inset-*) on notched phones; interactiveWidget
// resizes-content shrinks the layout viewport when the on-screen keyboard opens
// (so a fixed bottom sheet stays above it). NO maximumScale/userScalable — pinch
// zoom is a deliberate accessibility requirement for the wide diagrams.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  // Browser toolbar tint: the canvas token in each theme (--canvas in
  // globals.css: #F4F5F7 light, #0a0a0f dark). Follows the system scheme, as
  // the meta tag can only; the in-app toggle changes the page, not the toolbar.
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F4F5F7" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0a0f" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Google Analytics 4 is env-gated: with no measurement ID there is no GA
  // script at all.
  const gaMeasurementId = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID;
  const gaGuard = gaMeasurementId ? gaDisableBootstrap(gaMeasurementId) : null;

  return (
    <html
      lang="en-CA"
      className={`${outfit.variable} ${jetbrainsMono.variable} h-full antialiased`}
      // The theme boot script sets data-theme before hydration.
      suppressHydrationWarning
    >
      <head>
        {/* Theme before first paint: the stored ⋯-menu choice, else the system
            setting. Inline and synchronous so there is no light flash on a
            dark system. See lib/state/theme.ts. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body className="h-full">
        {/* Privacy: lift the handed-off payment query (?q=), the prefill-link
            payload (?d=, e.g. a link shared from the Polaris WhatsApp bot), and
            the post-unlock destination (?next=) OUT of the URL before anything
            else runs — so a sensitive payment scenario never reaches
            analytics, the Referer header, or browser history. Stashed on
            window.__fofHandoff for the app to consume. beforeInteractive
            guarantees this runs ahead of any app script. */}
        <Script id="fof-url-sanitizer" strategy="beforeInteractive">
          {`(function(){try{var u=new URL(window.location.href);var s=u.searchParams;var q=s.get('q'),n=s.get('next'),d=s.get('d');if(q===null&&n===null&&d===null)return;window.__fofHandoff={q:q,next:n,d:d};s.delete('q');s.delete('next');s.delete('d');var qs=s.toString();window.history.replaceState(null,'',u.pathname+(qs?'?'+qs:'')+u.hash);}catch(e){}})();`}
        </Script>
        <AnalyticsProvider>{children}</AnalyticsProvider>
        <VercelWebAnalytics />
        {/* GA4 library only. Consent (analytics storage granted, ads denied),
            config (no Google signals, no ad personalization, no automatic
            page_view) and sanitized page_view events are queued on dataLayer
            by initAnalytics in src/lib/analytics.ts; gtag.js drains that queue
            in order once it loads. The bootstrap sets GA's kill switch before
            the library arrives on localhost, preview hosts, webdriver and
            ?notrack=1. */}
        {gaMeasurementId ? (
          <>
            {gaGuard ? (
              <Script id="fof-ga-guard" strategy="beforeInteractive">
                {gaGuard}
              </Script>
            ) : null}
            <Script
              id="fof-gtag"
              strategy="afterInteractive"
              src={`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(gaMeasurementId)}`}
            />
          </>
        ) : null}
      </body>
    </html>
  );
}
