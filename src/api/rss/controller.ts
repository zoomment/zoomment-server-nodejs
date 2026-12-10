import Comment from '@/api/comments/model';
import { asyncRoute } from '@/services/express';
import { BadRequestError } from '@/utils';
import { FeedComment, renderFeed } from './feed';

export const FEED_SIZE = 50;

// A hostname (optionally with a port, as pageIds keep it), nothing else
const DOMAIN_PATTERN =
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/;

/** GET /rss/:domain: the newest comments of a site (replies included) as RSS 2.0 */
export const feed = asyncRoute(async (req, res) => {
  const domain = String(req.params.domain || '').toLowerCase();
  if (domain.length > 253 || !DOMAIN_PATTERN.test(domain)) {
    throw new BadRequestError('Invalid domain');
  }

  const comments = await Comment.find({ domain })
    .select('author body pageId pageUrl createdAt')
    .sort({ createdAt: 'desc' })
    .limit(FEED_SIZE)
    .lean<FeedComment[]>();

  res.set('Content-Type', 'application/rss+xml; charset=utf-8');
  res.set('Cache-Control', 'public, max-age=300');
  res.send(renderFeed(domain, comments));
});
