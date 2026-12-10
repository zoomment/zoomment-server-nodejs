import Comment from './model';
import Site from '@/api/sites/model';
import User from '@/api/users/model';
import * as mailer from '@/services/mailer';
import { asyncRoute, signUserToken } from '@/services/express';
import {
  cleanEmail,
  commentSchema,
  BadRequestError,
  NotFoundError,
  ForbiddenError,
  sanitizeCommentBody,
  parseOrThrow,
  optionalString,
  assertObjectId,
  isObjectId,
  getPagination,
  isDuplicateKeyError,
  domainFromPageId
} from '@/utils';
import {
  getCommentPublicData,
  createCommentData,
  getVerificationBaseUrl,
  shouldSendVerificationEmail,
  deleteRepliesAndVotes
} from './helper';
import { TComment, TUser } from '@/types';

const findOrCreateUser = async (email: string, name: string) => {
  try {
    return await User.findOneAndUpdate(
      { email },
      { $setOnInsert: { email, name } },
      { upsert: true, new: true }
    );
  } catch (e) {
    // Concurrent upsert lost the race on the unique email index
    if (isDuplicateKeyError(e)) return User.findOne({ email });
    throw e;
  }
};

/**
 * Side effects after a comment is created (emails). Runs after the response is sent,
 * so it must never throw.
 */
const afterCommentCreated = async (
  comment: TComment,
  data: { email: string; author: string; domain: string; pageUrl: string },
  isGuest: boolean
) => {
  // Emails are only sent for pages on registered sites
  const site = await Site.findOne({ domain: data.domain });
  if (!site) return;

  // Send confirmation email to guest (max one per address per hour)
  if (isGuest && shouldSendVerificationEmail(data.email)) {
    const user = await findOrCreateUser(data.email, data.author);
    if (user) {
      // Scoped to the page's domain: the link lands on that page, where the widget uses it
      const token = signUserToken(
        { id: user.id, email: data.email, name: data.author, role: user.role },
        data.domain
      );

      mailer
        .sendEmailVerificationLink({
          userEmail: data.email,
          authToken: token,
          pageUrl: getVerificationBaseUrl(data.pageUrl)
        })
        .catch(e => console.error('Failed to send verification email:', e));
    }
  }

  // Notify site owner
  const siteOwner = await User.findById(site.userId);
  if (siteOwner && siteOwner.email !== data.email) {
    mailer
      .sendCommentNotification(siteOwner.email, comment)
      .catch(e => console.error('Failed to send comment notification:', e));
  }
};

export const add = asyncRoute(async (req, res) => {
  const input = parseOrThrow(commentSchema, req.body);
  const pageHost = new URL(input.pageUrl).hostname;

  // The comment's domain (used for owner moderation) comes from pageUrl, while it is shown
  // on pageId: both must name the same site, or a comment could be planted on a site whose
  // owner cannot see or delete it
  if (domainFromPageId(input.pageId) !== pageHost) {
    throw new BadRequestError('pageId does not match pageUrl');
  }

  let user = (req.user ?? undefined) as TUser | undefined;

  // A domain-scoped token only acts on its own domain: elsewhere the request is a guest's
  if (user && req.tokenDomain && req.tokenDomain !== pageHost) {
    user = undefined;
  }

  let email: string;
  let author: string;

  if (user) {
    // Logged-in users: identity comes from the token, body email/author are ignored
    email = user.email;
    author = user.name || input.author || user.email.split('@')[0];
  } else {
    const errors: string[] = [];
    if (!input.email) errors.push('Email is required');
    if (!input.author) errors.push('Author is required');
    if (errors.length) throw new BadRequestError(errors.join(', '));
    email = input.email as string;
    author = input.author as string;
  }

  let parentId: string | undefined;
  if (input.parentId) {
    if (!isObjectId(input.parentId)) {
      throw new BadRequestError('Invalid parentId');
    }
    const parent = await Comment.exists({ _id: input.parentId, pageId: input.pageId });
    if (!parent) {
      throw new BadRequestError('Parent comment not found');
    }
    parentId = input.parentId;
  }

  const data = createCommentData(
    {
      body: sanitizeCommentBody(input.body),
      pageUrl: input.pageUrl,
      pageId: input.pageId,
      parentId,
      email,
      author
    },
    user
  );

  if (!data.author) {
    throw new BadRequestError('Author is required');
  }
  if (!data.body) {
    throw new BadRequestError('Comment body is required');
  }

  const comment = await Comment.create(data);

  // The creator gets the full document (including `secret`, which lets guests delete it)
  res.json({ ...comment.toJSON(), isOwn: true });

  try {
    await afterCommentCreated(comment as unknown as TComment, data, !user);
  } catch (e) {
    console.error('Post-comment processing failed:', e);
  }
});

/**
 * GET /comments?pageId=xxx&limit=10&skip=0&sort=asc|desc
 * Returns parent comments only, with repliesCount for each
 */
export const list = asyncRoute(async (req, res) => {
  const pageId = optionalString(req.query.pageId, 'pageId');
  const domain = optionalString(req.query.domain, 'domain');
  const sortOrder = req.query.sort === 'desc' ? 'desc' : 'asc';

  if (!pageId && !domain) {
    throw new BadRequestError('pageId or domain is required');
  }

  const { limit, skip } = getPagination(req.query);
  const filter = pageId ? { pageId, parentId: null } : { domain, parentId: null };

  // Get parent comments
  const [comments, total] = await Promise.all([
    Comment.find(filter).sort({ createdAt: sortOrder }).skip(skip).limit(limit),
    Comment.countDocuments(filter)
  ]);

  // Get reply counts for each comment
  const commentIds = comments.map(c => String(c._id));
  const replyCounts = await Comment.aggregate([
    { $match: { parentId: { $in: commentIds } } },
    { $group: { _id: '$parentId', count: { $sum: 1 } } }
  ]);

  const replyCountMap = new Map(replyCounts.map(r => [r._id, r.count]));

  const result = comments.map(comment => ({
    ...getCommentPublicData(comment as unknown as TComment, req.user ?? undefined),
    repliesCount: replyCountMap.get(String(comment._id)) || 0
  }));

  res.json({
    comments: result,
    total,
    limit,
    skip,
    hasMore: skip + comments.length < total
  });
});

/**
 * GET /comments/:commentId/replies?limit=10&skip=0
 * Returns replies for a specific parent comment
 */
export const listReplies = asyncRoute(async (req, res) => {
  const commentId = assertObjectId(req.params.commentId, 'commentId');
  const { limit, skip } = getPagination(req.query);

  const [replies, total] = await Promise.all([
    Comment.find({ parentId: commentId })
      .sort({ createdAt: 'asc' })
      .skip(skip)
      .limit(limit),
    Comment.countDocuments({ parentId: commentId })
  ]);

  res.json({
    replies: replies.map(r =>
      getCommentPublicData(r as unknown as TComment, req.user ?? undefined)
    ),
    total,
    limit,
    skip,
    hasMore: skip + replies.length < total
  });
});

export const remove = asyncRoute(async (req, res) => {
  const id = assertObjectId(req.params.id, 'comment id');
  const secret = optionalString(req.query.secret, 'secret');

  interface DeleteQuery {
    _id: string;
    secret?: string;
    email?: string;
    domain?: string;
  }

  const query: DeleteQuery = { _id: id };

  if (secret) {
    query.secret = secret;
  } else if (req.user) {
    query.email = cleanEmail(req.user.email);
    // Scoped tokens only act on comments of their own domain
    if (req.tokenDomain) query.domain = req.tokenDomain;
  } else {
    throw new ForbiddenError();
  }

  const { deletedCount } = await Comment.deleteOne(query);

  if (deletedCount === 0) {
    throw new NotFoundError('Comment not found');
  }

  await deleteRepliesAndVotes(id);

  res.status(200).json({ _id: id });
});

export const listBySiteId = asyncRoute(async (req, res) => {
  const siteId = assertObjectId(req.params.siteId, 'siteId');
  const site = await Site.findById(siteId);

  if (!site || !req.user || String(site.userId) !== String(req.user.id)) {
    throw new NotFoundError('Site not found');
  }

  const { limit, skip } = getPagination(req.query);

  const [comments, total] = await Promise.all([
    Comment.find({ domain: site.domain })
      .sort({ createdAt: 'desc' })
      .skip(skip)
      .limit(limit),
    Comment.countDocuments({ domain: site.domain })
  ]);

  // TODO(cutover): remove secret (the deployed website still uses it to delete comments)
  res.json({
    comments,
    total,
    limit,
    skip,
    hasMore: skip + comments.length < total
  });
});
