import Site from '@/api/sites/model';
import Comment from '@/api/comments/model';
import { siteMetaTag, verifyAndCreateSite } from '@/api/sites/controller';
import { deleteRepliesAndVotes } from '@/api/comments/helper';
import { pageViewsByDomain } from '@/api/visitors/controller';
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
  await requireConfirmCode(req);

  const site = req.site!;
  await Site.deleteOne({ _id: site._id });

  res.json({ _id: site._id });
});

/** GET /owner/comments?skip&limit: all comments of the site, newest first (no secrets) */
export const listComments = asyncRoute(async (req, res) => {
  const { domain } = req.site!;
  const { limit, skip } = getPagination(req.query);

  const [comments, total] = await Promise.all([
    Comment.find({ domain })
      .select('-secret')
      .sort({ createdAt: 'desc' })
      .skip(skip)
      .limit(limit),
    Comment.countDocuments({ domain })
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

/** GET /owner/pages: page view counts of the site */
export const listPages = asyncRoute(async (req, res) => {
  res.json(await pageViewsByDomain(req.site!.domain));
});
