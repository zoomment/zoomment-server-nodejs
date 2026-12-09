import Visitor from './model';
import Site from '@/api/sites/model';
import { asyncRoute } from '@/services/express';
import {
  ForbiddenError,
  parseOrThrow,
  requiredString,
  domainFromPageId,
  getFingerprint,
  isDuplicateKeyError
} from '@/utils';
import { z } from 'zod';

/** Page view counts grouped by pageId, sorted by most viewed first */
export const pageViewsByDomain = async (domain: string) => {
  const pages = await Visitor.aggregate([
    { $match: { domain } },
    { $group: { _id: '$pageId', count: { $sum: 1 } } },
    { $sort: { count: -1 } },
    { $project: { pageId: '$_id', count: 1, _id: 0 } }
  ]);
  return { domain, pages };
};

const visitorSchema = z.object({
  pageId: z.string('Page ID is required').min(1, 'Page ID is required').max(2048)
});

export const track = asyncRoute(async (req, res) => {
  // Validate input
  const { pageId } = parseOrThrow(visitorSchema, {
    pageId: req.body.pageId || req.query.pageId
  });

  const domain = domainFromPageId(pageId);
  const fingerprint = getFingerprint(req.headers.fingerprint, true, 'tracking') as string;

  // Atomic upsert; unique index on (pageId, fingerprint) makes concurrent inserts safe
  try {
    await Visitor.updateOne(
      { pageId, fingerprint },
      { $setOnInsert: { pageId, fingerprint, domain } },
      { upsert: true }
    );
  } catch (e) {
    if (!isDuplicateKeyError(e)) throw e;
  }

  // Get total unique visitors for this page
  const visitorCount = await Visitor.countDocuments({ pageId });

  res.status(200).json({
    pageId,
    count: visitorCount
  });
});

export const count = asyncRoute(async (req, res) => {
  const pageId = requiredString(req.body.pageId || req.query.pageId, 'pageId');

  // Get total unique visitors for this page
  const visitorCount = await Visitor.countDocuments({ pageId });

  res.status(200).json({
    pageId,
    count: visitorCount
  });
});

/**
 * GET /visitors/domain?domain=example.com
 * Requires auth; only the owner of the site (or a super admin) can read its stats.
 */
export const countByDomain = asyncRoute(async (req, res) => {
  const domain = requiredString(req.body.domain || req.query.domain, 'domain');

  const user = req.user;
  if (!user) {
    throw new ForbiddenError();
  }

  if (user.role !== 2) {
    const site = await Site.exists({ domain, userId: user.id });
    if (!site) {
      throw new ForbiddenError();
    }
  }

  res.status(200).json(await pageViewsByDomain(domain));
});
