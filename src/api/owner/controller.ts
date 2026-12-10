import Site from '@/api/sites/model';
import Comment from '@/api/comments/model';
import Visitor from '@/api/visitors/model';
import { siteMetaTag, verifyAndCreateSite } from '@/api/sites/controller';
import { deleteRepliesAndVotes } from '@/api/comments/helper';
import { requireConfirmCode } from '@/api/auth/helper';
import { asyncRoute } from '@/services/express';
import { TSite } from '@/types';
import {
  BadRequestError,
  NotFoundError,
  assertObjectId,
  getPagination,
  optionalString
} from '@/utils';

// All routes here run after scopedToken()/ownerOfTokenDomain(): req.user and
// req.tokenDomain are set (and req.site for ownerOfTokenDomain routes).

const publicSite = (site: TSite) => ({
  _id: site._id,
  domain: site.domain,
  createdAt: site.createdAt
});

/** GET /owner/site: connection state of the token domain for the current user */
export const getSite = asyncRoute(async (req, res) => {
  const user = req.user!;
  const domain = req.tokenDomain!;
  const metaTag = siteMetaTag(user.id);

  const site = await Site.findOne({ domain });

  if (site && String(site.userId) === String(user._id)) {
    res.json({ connected: true, site: publicSite(site), metaTag });
    return;
  }

  res.json({ connected: false, domain, metaTag, ownedByOther: !!site });
});

/** POST /owner/site/connect { url? }: verifies the meta tag and connects the token domain */
export const connectSite = asyncRoute(async (req, res) => {
  const user = req.user!;
  const domain = req.tokenDomain!;
  const rawUrl = optionalString(req.body?.url, 'url') ?? `https://${domain}/`;

  let websiteUrl: URL;
  try {
    websiteUrl = new URL(rawUrl);
  } catch {
    throw new BadRequestError('Invalid URL');
  }
  if (rawUrl.length > 2048) {
    throw new BadRequestError('URL too long');
  }
  if (websiteUrl.protocol !== 'http:' && websiteUrl.protocol !== 'https:') {
    throw new BadRequestError('Only http and https URLs are allowed');
  }
  if (websiteUrl.hostname !== domain) {
    throw new BadRequestError(`URL must be on ${domain}`);
  }

  const site = await verifyAndCreateSite(user.id, websiteUrl);

  res.json({ connected: true, site: publicSite(site), metaTag: siteMetaTag(user.id) });
});

/** DELETE /owner/site { code }: disconnects the site (its comments are kept) */
export const deleteSite = asyncRoute(async (req, res) => {
  await requireConfirmCode(req, 'delete-site');

  const site = req.site!;
  await Site.deleteOne({ _id: site._id });

  res.json({ _id: site._id });
});

const MAX_QUERY_LENGTH = 100;

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Comment bodies are stored HTML-escaped, so search for the escaped form as well
const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** Optional, trimmed, length-capped search text from ?q= */
const searchQuery = (value: unknown) => {
  const q = optionalString(value, 'q')?.trim();
  if (!q) return undefined;
  if (q.length > MAX_QUERY_LENGTH) {
    throw new BadRequestError(`q must be at most ${MAX_QUERY_LENGTH} characters`);
  }
  return q;
};

/**
 * GET /owner/comments?pageId&q&skip&limit: comments of the site, newest first (no secrets).
 * pageId narrows to one page; q searches body, author and email.
 */
export const listComments = asyncRoute(async (req, res) => {
  const { domain } = req.site!;
  const { limit, skip } = getPagination(req.query);
  const pageId = optionalString(req.query.pageId, 'pageId');
  const q = searchQuery(req.query.q);

  const filter: Record<string, unknown> = { domain };
  if (pageId) filter.pageId = pageId;
  if (q) {
    const text = new RegExp(escapeRegex(q), 'i');
    const html = new RegExp(escapeRegex(escapeHtml(q)), 'i');
    filter.$or = [{ body: text }, { body: html }, { author: text }, { email: text }];
  }

  const [comments, total] = await Promise.all([
    Comment.find(filter)
      .select('-secret')
      .sort({ createdAt: 'desc' })
      .skip(skip)
      .limit(limit),
    Comment.countDocuments(filter)
  ]);

  res.json({
    comments,
    total,
    limit,
    skip,
    hasMore: skip + comments.length < total
  });
});

/** DELETE /owner/comments/:id: deletes a comment of the site with its replies and votes */
export const deleteComment = asyncRoute(async (req, res) => {
  const id = assertObjectId(req.params.id, 'comment id');
  const { domain } = req.site!;

  const { deletedCount } = await Comment.deleteOne({ _id: id, domain });
  if (deletedCount === 0) {
    throw new NotFoundError('Comment not found');
  }

  await deleteRepliesAndVotes(id);

  res.json({ _id: id });
});

type PageRow = {
  pageId: string;
  views: number;
  comments: number;
  lastCommentAt: Date | null;
};

/**
 * GET /owner/pages?q&skip&limit: pages of the site with views, comment counts and last
 * comment time, most recently commented first (then most viewed). Totals cover the whole site.
 */
export const listPages = asyncRoute(async (req, res) => {
  const { domain } = req.site!;
  const { limit, skip } = getPagination(req.query);
  const q = searchQuery(req.query.q)?.toLowerCase();

  const [commentStats, viewStats] = await Promise.all([
    Comment.aggregate<{ _id: string; comments: number; lastCommentAt: Date }>([
      { $match: { domain } },
      {
        $group: {
          _id: '$pageId',
          comments: { $sum: 1 },
          lastCommentAt: { $max: '$createdAt' }
        }
      }
    ]),
    Visitor.aggregate<{ _id: string; views: number }>([
      { $match: { domain } },
      { $group: { _id: '$pageId', views: { $sum: 1 } } }
    ])
  ]);

  // Search the path only: every pageId starts with the domain itself
  const pathOf = (pageId: string) =>
    pageId.startsWith(domain) ? pageId.slice(domain.length) || '/' : pageId;

  const rows = new Map<string, PageRow>();
  const row = (pageId: string) => {
    let entry = rows.get(pageId);
    if (!entry) {
      entry = { pageId, views: 0, comments: 0, lastCommentAt: null };
      rows.set(pageId, entry);
    }
    return entry;
  };
  for (const stat of commentStats) {
    Object.assign(row(stat._id), {
      comments: stat.comments,
      lastCommentAt: stat.lastCommentAt
    });
  }
  for (const stat of viewStats) {
    row(stat._id).views = stat.views;
  }

  const all = [...rows.values()];
  const totals = {
    pages: all.length,
    comments: all.reduce((sum, page) => sum + page.comments, 0),
    views: all.reduce((sum, page) => sum + page.views, 0)
  };

  const matching = (
    q ? all.filter(page => pathOf(page.pageId).toLowerCase().includes(q)) : all
  ).sort(
    (a, b) =>
      (b.lastCommentAt?.getTime() ?? 0) - (a.lastCommentAt?.getTime() ?? 0) ||
      b.views - a.views ||
      a.pageId.localeCompare(b.pageId)
  );
  const pages = matching.slice(skip, skip + limit);

  res.json({
    domain,
    pages,
    totals,
    total: matching.length,
    limit,
    skip,
    hasMore: skip + pages.length < matching.length
  });
});
