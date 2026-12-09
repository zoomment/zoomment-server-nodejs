import Reaction from './model';
import { getPageData } from './helper';
import { asyncRoute } from '@/services/express';
import {
  reactionSchema,
  sanitizeText,
  parseOrThrow,
  requiredString,
  domainFromPageId,
  getFingerprint,
  isDuplicateKeyError
} from '@/utils';

export const add = asyncRoute(async (req, res) => {
  // Validate input
  const { pageId, reaction } = parseOrThrow(reactionSchema, {
    pageId: req.body.pageId || req.query.pageId,
    reaction: req.body.reaction
  });

  const fingerprint = getFingerprint(req.headers.fingerprint, true, 'reacting') as string;
  const sanitizedReaction = sanitizeText(reaction);
  const domain = domainFromPageId(pageId);

  // One reaction per (pageId, fingerprint), enforced by a unique index.
  // Toggle semantics: same reaction -> remove, different -> replace, none -> create.
  const filter = { pageId, fingerprint };
  const removed = await Reaction.deleteOne({ ...filter, reaction: sanitizedReaction });

  if (removed.deletedCount === 0) {
    try {
      await Reaction.updateOne(
        filter,
        { $set: { reaction: sanitizedReaction }, $setOnInsert: { domain } },
        { upsert: true }
      );
    } catch (e) {
      // A concurrent request inserted the same (pageId, fingerprint) first
      if (!isDuplicateKeyError(e)) throw e;
      await Reaction.updateOne(filter, { $set: { reaction: sanitizedReaction } });
    }
  }

  const reactions = await getPageData({ pageId, fingerprint });

  res.status(200).json(reactions);
});

export const list = asyncRoute(async (req, res) => {
  const fingerprint = getFingerprint(req.headers.fingerprint, false);
  const pageId = requiredString(req.body.pageId || req.query.pageId, 'pageId');

  const reactions = await getPageData({ pageId, fingerprint });

  res.status(200).json(reactions);
});
