import { createHmac } from "node:crypto";
import { isIP } from "node:net";

/**
 * Rate-limit keys for client IPs (security review H2 + retention/privacy).
 *
 * Two steps:
 *  1. networkKeyForIp: collapse the address to the network one client controls.
 *     A single IPv6 subscriber usually controls a whole /64 (2^64 addresses), so
 *     keying on the full address would let one client mint fresh buckets per
 *     request. IPv6 keys are the /64 prefix; IPv4 (and IPv4-mapped IPv6) stay
 *     per /32. Anything unparseable is kept as-is (the "unknown" shared bucket
 *     from clientIp() fails safe).
 *  2. ipRateKey: a ONE-WAY hash of that network key, so no raw IP (or /64) is
 *     ever stored in fof.rate_counters, Upstash, or memory. HMAC-SHA256 keyed
 *     with a server secret, truncated to 24 hex chars (96 bits: collisions are
 *     negligible at any realistic number of networks). Keys stay stable per
 *     network for as long as the secret is unchanged, so limits behave exactly
 *     as before; rotating the secret simply starts every bucket fresh.
 *
 * Secret: CRON_SECRET, else FOF_ADMIN_SECRET (both server-only, never sent to
 * the browser). If neither is set (local dev, tests), a fixed app salt is used
 * and a one-time warning is logged: the key is still not the raw IP, but it is
 * then guessable by anyone who has this source, so production should always
 * have one of the two secrets set.
 */

const KEY_PREFIX = "ip_";
const KEY_HEX_CHARS = 24;
const FALLBACK_SALT = "fof-ratekey-fallback-salt-v1";
const DOMAIN = "fof-ratekey-v1:";

let warnedFallback = false;

function hashSecret(): string {
  const s = process.env.CRON_SECRET?.trim() || process.env.FOF_ADMIN_SECRET?.trim();
  if (s) return s;
  if (!warnedFallback) {
    warnedFallback = true;
    console.warn(
      "[ipkey] neither CRON_SECRET nor FOF_ADMIN_SECRET is set; rate-limit IP keys use a fixed app salt",
    );
  }
  return FALLBACK_SALT;
}

/**
 * Rate-limit key for a client IP: a stable one-way hash of its /32 (IPv4) or
 * /64 (IPv6) network. Never contains the IP. Format: `ip_` + 24 hex chars.
 */
export function ipRateKey(ip: string): string {
  const mac = createHmac("sha256", hashSecret()).update(DOMAIN + networkKeyForIp(ip)).digest("hex");
  return KEY_PREFIX + mac.slice(0, KEY_HEX_CHARS);
}

/** True for a literal IPv4 / IPv6 address (brackets and %zone suffix allowed). */
export function looksLikeIp(s: string): boolean {
  const raw = s.trim().replace(/^\[|\]$/g, "").split("%")[0];
  return isIP(raw) !== 0;
}

/**
 * The PLAIN network key (IPv4 as-is, IPv6 /64). Not a storage key: always hash
 * it with ipRateKey. Exported for tests.
 */
export function networkKeyForIp(ip: string): string {
  const raw = ip.trim().replace(/^\[|\]$/g, "").split("%")[0];
  if (!raw) return "unknown";
  if (!raw.includes(":")) return raw; // IPv4 or "unknown": /32
  const mapped = raw.match(/^(?:0{0,4}:){0,5}(?:0{0,4}:)?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (mapped) return mapped[1];
  const groups = expandIPv6(raw);
  if (!groups) return raw.toLowerCase();
  return `${groups.slice(0, 4).join(":")}::/64`;
}

/** Expand an IPv6 literal to 8 lowercase, unpadded hextets, or null. */
function expandIPv6(addr: string): string[] | null {
  let a = addr.toLowerCase();
  // Embedded dotted IPv4 tail (e.g. 64:ff9b::1.2.3.4) -> two hextets.
  const v4 = a.match(/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [b1, b2, b3, b4] = v4.slice(1).map(Number);
    if ([b1, b2, b3, b4].some((b) => b > 255)) return null;
    a = a.slice(0, -v4[0].length) + `${((b1 << 8) | b2).toString(16)}:${((b3 << 8) | b4).toString(16)}`;
  }
  const halves = a.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const groups = [...head, ...Array(fill).fill("0"), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16).toString(16));
}
