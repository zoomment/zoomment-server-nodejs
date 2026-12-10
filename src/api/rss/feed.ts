/** Minimal RSS 2.0 rendering for a site's comment feed (no extra dependencies). */

export type FeedComment = {
  _id: unknown;
  author: string;
  body: string;
  pageId: string;
  pageUrl: string;
  createdAt: Date;
};

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
};

/** Comment text is stored HTML-escaped; turn entities back into characters. */
export const decodeEntities = (value: string): string =>
  value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const code =
        entity[1].toLowerCase() === 'x'
          ? parseInt(entity.slice(2), 16)
          : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });

// Characters XML 1.0 does not allow, even escaped
// eslint-disable-next-line no-control-regex
const INVALID_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g;

export const escapeXml = (value: string): string =>
  value
    .replace(INVALID_XML, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

/** pageUrl is user-supplied: only http(s) links make it into the feed. */
const safeLink = (url: string, fallback: string): string => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      ? parsed.href
      : fallback;
  } catch {
    return fallback;
  }
};

const pathOf = (pageId: string, domain: string): string =>
  pageId.startsWith(domain) ? pageId.slice(domain.length) || '/' : pageId;

export const renderFeed = (
  domain: string,
  comments: FeedComment[],
  now = new Date()
): string => {
  const siteLink = `https://${domain}/`;
  const items = comments.map(comment => {
    const author = decodeEntities(comment.author || '').trim() || 'Anonymous';
    const title = `${author} on ${pathOf(comment.pageId, domain)}`;
    return [
      '    <item>',
      `      <title>${escapeXml(title)}</title>`,
      `      <link>${escapeXml(safeLink(comment.pageUrl, siteLink))}</link>`,
      // The body is sanitized HTML (a few inline tags); readers render it as HTML
      `      <description>${escapeXml(comment.body || '')}</description>`,
      `      <guid isPermaLink="false">${escapeXml(String(comment._id))}</guid>`,
      `      <pubDate>${new Date(comment.createdAt).toUTCString()}</pubDate>`,
      '    </item>'
    ].join('\n');
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0">',
    '  <channel>',
    `    <title>${escapeXml(`Comments on ${domain}`)}</title>`,
    `    <link>${escapeXml(siteLink)}</link>`,
    `    <description>${escapeXml(`Latest comments on ${domain}`)}</description>`,
    `    <lastBuildDate>${now.toUTCString()}</lastBuildDate>`,
    '    <generator>Zoomment</generator>',
    ...items,
    '  </channel>',
    '</rss>',
    ''
  ].join('\n');
};
