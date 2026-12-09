import * as cheerio from 'cheerio';
import axios from 'axios';
import dns from 'dns';
import net from 'net';
import http from 'http';
import https from 'https';
import { BadRequestError } from '@/utils';

const REQUEST_TIMEOUT_MS = 5000;
const MAX_CONTENT_LENGTH = 1024 * 1024; // 1MB
const MAX_REDIRECTS = 3;

export class UnsafeUrlError extends BadRequestError {
  constructor(message = 'URL is not allowed') {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

const ipv4ToInt = (ip: string) =>
  ip.split('.').reduce((acc, octet) => (acc << 8) + parseInt(octet, 10), 0) >>> 0;

const inV4Range = (ip: number, base: string, bits: number) => {
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ip & mask) >>> 0 === (ipv4ToInt(base) & mask) >>> 0;
};

const PRIVATE_V4_RANGES: Array<[string, number]> = [
  ['0.0.0.0', 8], // "this" network / unspecified
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local (cloud metadata)
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4] // reserved + broadcast
];

const isPrivateIPv4 = (ip: string) => {
  const n = ipv4ToInt(ip);
  return PRIVATE_V4_RANGES.some(([base, bits]) => inV4Range(n, base, bits));
};

/** Expands an IPv6 address into 8 16-bit groups, or null if unparsable */
const expandIPv6 = (input: string): number[] | null => {
  let ip = input.split('%')[0].toLowerCase();

  // Trailing embedded IPv4 (e.g. ::ffff:127.0.0.1)
  const v4Match = ip.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Match) {
    if (!net.isIPv4(v4Match[1])) return null;
    const n = ipv4ToInt(v4Match[1]);
    ip =
      ip.slice(0, -v4Match[1].length) +
      ((n >>> 16) & 0xffff).toString(16) +
      ':' +
      (n & 0xffff).toString(16);
  }

  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;

  const groups = [
    ...head,
    ...Array(halves.length === 2 ? missing : 0).fill('0'),
    ...tail
  ].map(g => parseInt(g, 16));
  if (groups.length !== 8 || groups.some(g => Number.isNaN(g) || g < 0 || g > 0xffff))
    return null;
  return groups;
};

const isPrivateIPv6 = (ip: string) => {
  const g = expandIPv6(ip);
  if (!g) return true; // unparsable -> refuse

  const embeddedV4 = (hi: number, lo: number) =>
    `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;

  const firstSixZero = g.slice(0, 5).every(x => x === 0);
  // :: and ::1
  if (g.every(x => x === 0)) return true;
  if (g.slice(0, 7).every(x => x === 0) && g[7] === 1) return true;
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
  if (firstSixZero && (g[5] === 0xffff || g[5] === 0)) {
    return isPrivateIPv4(embeddedV4(g[6], g[7]));
  }
  // NAT64 64:ff9b::/96
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every(x => x === 0)) {
    return isPrivateIPv4(embeddedV4(g[6], g[7]));
  }
  // 6to4 2002::/16 embeds an IPv4 address
  if (g[0] === 0x2002) {
    return isPrivateIPv4(embeddedV4(g[1], g[2]));
  }
  if ((g[0] & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((g[0] & 0xffc0) === 0xfec0) return true; // site-local (deprecated) fec0::/10
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast ff00::/8
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x0100 && g.slice(1, 4).every(x => x === 0)) return true; // discard 100::/64
  return false;
};

/** True for private, loopback, link-local, unspecified, multicast and reserved addresses */
export const isPrivateIp = (ip: string) => {
  if (net.isIPv4(ip)) return isPrivateIPv4(ip);
  if (net.isIPv6(ip)) return isPrivateIPv6(ip);
  return true;
};

const stripBrackets = (hostname: string) => hostname.replace(/^\[(.*)\]$/, '$1');

/** Throws UnsafeUrlError unless the hostname resolves only to public addresses */
export const assertPublicHost = async (hostname: string) => {
  const host = stripBrackets(hostname);
  if (!host) throw new UnsafeUrlError();

  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new UnsafeUrlError();
    return;
  }

  let addresses: dns.LookupAddress[];
  try {
    addresses = await dns.promises.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new BadRequestError('Could not resolve website hostname');
  }

  if (!addresses.length || addresses.some(a => isPrivateIp(a.address))) {
    throw new UnsafeUrlError();
  }
};

/**
 * DNS lookup used for the actual connection: re-validates resolved addresses at connect
 * time so DNS rebinding between the pre-check and the request cannot reach private IPs.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const safeLookup: any = (hostname: string, options: any, callback: any) => {
  const opts = typeof options === 'function' ? {} : options || {};
  const cb = typeof options === 'function' ? options : callback;

  dns.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
    if (err) return cb(err);
    const list = addresses as unknown as dns.LookupAddress[];
    if (!list.length || list.some(a => isPrivateIp(a.address))) {
      return cb(new UnsafeUrlError());
    }
    if (opts.all) return cb(null, list);
    return cb(null, list[0].address, list[0].family);
  });
};

const httpAgent = new http.Agent({ lookup: safeLookup });
const httpsAgent = new https.Agent({ lookup: safeLookup });

const assertAllowedUrl = async (url: URL) => {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeUrlError('Only http and https URLs are allowed');
  }
  if (url.username || url.password) {
    throw new UnsafeUrlError();
  }
  await assertPublicHost(url.hostname);
};

/**
 * Fetches the page and returns the content of its `zoomment` meta tag.
 * - only http/https, only public IPs (checked before and at connect time)
 * - redirects are followed manually and only within the same hostname
 * - 5s timeout, 1MB max response
 * Throws UnsafeUrlError (400) for disallowed URLs; returns undefined on fetch/parse errors.
 */
export async function fetchSiteToken(rawUrl: string) {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new BadRequestError('Invalid URL');
  }
  const expectedHostname = url.hostname;

  await assertAllowedUrl(url);

  try {
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      const response = await axios.get(url.href, {
        responseType: 'text',
        maxRedirects: 0,
        timeout: REQUEST_TIMEOUT_MS,
        maxContentLength: MAX_CONTENT_LENGTH,
        proxy: false,
        httpAgent,
        httpsAgent,
        validateStatus: status => status >= 200 && status < 400
      });

      if (response.status >= 300) {
        const location = response.headers.location;
        if (typeof location !== 'string' || !location) return undefined;

        const next = new URL(location, url);
        if (next.hostname !== expectedHostname) {
          // Only same-host redirects (e.g. http -> https, path changes) are followed
          return undefined;
        }
        await assertAllowedUrl(next);
        url = next;
        continue;
      }

      const $ = cheerio.load(String(response.data));

      let token: string | undefined;
      $('meta[name^="zoomment"]').each((index, element) => {
        token = $(element).attr('content');
      });

      return token;
    }
    return undefined;
  } catch (error: unknown) {
    if (error instanceof UnsafeUrlError) throw error;
    const cause = (error as { cause?: unknown })?.cause;
    if (cause instanceof UnsafeUrlError) throw cause;
    console.error('Error fetching or parsing the HTML:', (error as Error)?.message);
    return undefined;
  }
}
