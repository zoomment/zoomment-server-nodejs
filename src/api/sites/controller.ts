import { fetchSiteToken } from '@/services/metadata';
import { asyncRoute } from '@/services/express';
import Site from './model';
import {
  siteSchema,
  BadRequestError,
  NotFoundError,
  UnauthorizedError,
  parseOrThrow,
  assertObjectId,
  isDuplicateKeyError
} from '@/utils';

/** Meta tag a site owner adds to their pages to prove ownership */
export const siteMetaTag = (userId: string) =>
  `<meta name="zoomment" content="${userId}" />`;

/**
 * Checks the page's `zoomment` meta tag equals the user id and creates the site for the
 * URL's hostname. 404 'Meta tag not found' / 401 'Website already exists'.
 */
export const verifyAndCreateSite = async (userId: string, websiteUrl: URL) => {
  const domain = websiteUrl.hostname;

  // Throws 400 for private/loopback/link-local targets; follows same-host redirects only
  const token = await fetchSiteToken(websiteUrl.href);

  if (token !== userId) {
    throw new NotFoundError('Meta tag not found');
  }

  const exists = await Site.exists({ domain });
  if (exists) {
    throw new UnauthorizedError('Website already exists');
  }

  try {
    return await Site.create({
      verified: true,
      userId,
      domain
    });
  } catch (e) {
    if (isDuplicateKeyError(e)) throw new UnauthorizedError('Website already exists');
    throw e;
  }
};

export const add = asyncRoute(async (req, res) => {
  // Validate input
  const data = parseOrThrow(siteSchema, req.body);

  if (!req.user) {
    throw new UnauthorizedError();
  }

  const websiteUrl = new URL(data.url);
  if (websiteUrl.protocol !== 'http:' && websiteUrl.protocol !== 'https:') {
    throw new BadRequestError('Only http and https URLs are allowed');
  }

  const site = await verifyAndCreateSite(req.user.id, websiteUrl);

  res.json(site);
});

export const list = asyncRoute(async (req, res) => {
  if (!req.user) {
    throw new UnauthorizedError();
  }

  const sites = await Site.find({ userId: req.user.id }).sort({ _id: 'desc' });

  res.json(sites);
});

export const remove = asyncRoute(async (req, res) => {
  if (!req.user) {
    throw new UnauthorizedError();
  }

  const id = assertObjectId(req.params.id, 'site id');

  const { deletedCount } = await Site.deleteOne({
    userId: req.user.id,
    _id: id
  });

  if (deletedCount > 0) {
    res.status(200).json({ _id: id });
  } else {
    throw new NotFoundError('Site not found');
  }
});
