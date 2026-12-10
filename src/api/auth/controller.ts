import { z } from 'zod';
import User from '@/api/users/model';
import Site from '@/api/sites/model';
import Comment from '@/api/comments/model';
import { asyncRoute, signUserToken } from '@/services/express';
import { sendLoginCode } from '@/services/mailer';
import {
  cleanEmail,
  parseOrThrow,
  httpUrlHostname,
  isDuplicateKeyError,
  ForbiddenError
} from '@/utils';
import { issueCode, verifyCode } from './helper';
import { CONFIRM_PURPOSES, TConfirmPurpose } from '@/types';

const emailField = z
  .string('Invalid email address')
  .trim()
  .email('Invalid email address')
  .max(320, 'Email too long');
const pageUrlField = z.string('Invalid page URL').max(2048, 'Page URL too long');

const requestCodeSchema = z.object({
  email: emailField.optional(),
  pageUrl: pageUrlField.optional(),
  purpose: z.enum(['login', ...CONFIRM_PURPOSES], 'Invalid purpose').default('login')
});

/**
 * Sign-in runs in the widget on the page itself, so the browser's Origin must be that
 * page's host. Stops another site from asking for (and phishing) a code for this domain.
 */
const assertPageOrigin = (origin: string | undefined, domain: string) => {
  let host: string | undefined;
  try {
    host = origin ? new URL(origin).hostname : undefined;
  } catch {
    host = undefined;
  }
  if (host !== domain) {
    throw new ForbiddenError('Sign in from the page itself');
  }
};

const verifyCodeSchema = z.object({
  email: emailField,
  code: z.string('Code is required').min(1, 'Code is required').max(20),
  pageUrl: pageUrlField
});

/** Find-or-create (atomic upsert) and mark the user verified */
const upsertVerifiedUser = async (email: string) => {
  const update = { $set: { isVerified: true }, $setOnInsert: { email } };
  try {
    return await User.findOneAndUpdate({ email }, update, { upsert: true, new: true });
  } catch (e) {
    // Concurrent upsert lost the race on the unique email index
    if (isDuplicateKeyError(e))
      return User.findOneAndUpdate({ email }, update, { new: true });
    throw e;
  }
};

/**
 * POST /auth/code { email, pageUrl, purpose? }
 * Emails a 6-digit code for the page's domain. Always answers { message: 'Code sent' }.
 * Purposes 'delete-site' / 'delete-account' (confirmation of that one dangerous action)
 * need a scoped token; the code goes to the token user's email for the token domain.
 */
export const requestCode = asyncRoute(async (req, res) => {
  const input = parseOrThrow(requestCodeSchema, req.body ?? {});

  let email: string;
  let domain: string;

  const isConfirm = (CONFIRM_PURPOSES as readonly string[]).includes(input.purpose);
  if (isConfirm) {
    if (!req.user || !req.tokenDomain) {
      throw new ForbiddenError('Please sign in again');
    }
    email = cleanEmail(req.user.email);
    domain = req.tokenDomain;
    if (input.email !== undefined && cleanEmail(input.email) !== email) {
      throw new ForbiddenError();
    }
    if (input.pageUrl !== undefined && httpUrlHostname(input.pageUrl) !== domain) {
      throw new ForbiddenError();
    }
  } else {
    parseOrThrow(z.object({ email: emailField, pageUrl: pageUrlField }), req.body);
    email = cleanEmail(input.email as string);
    domain = httpUrlHostname(input.pageUrl as string);
    assertPageOrigin(req.get('origin'), domain);
  }

  const code = await issueCode({ email, domain, purpose: input.purpose });
  await sendLoginCode(email, code, domain, input.purpose as 'login' | TConfirmPurpose);

  res.json({ message: 'Code sent' });
});

/**
 * POST /auth/verify { email, code, pageUrl }
 * Exchanges a login code for a token scoped to the page's domain.
 */
export const verify = asyncRoute(async (req, res) => {
  const input = parseOrThrow(verifyCodeSchema, req.body ?? {});
  const email = cleanEmail(input.email);
  const domain = httpUrlHostname(input.pageUrl);
  assertPageOrigin(req.get('origin'), domain);

  await verifyCode({ email, domain, purpose: 'login' }, input.code);

  const user = await upsertVerifiedUser(email);
  if (!user) throw new Error('Failed to create user');

  // Past guest comments of this address are now verified
  await Comment.updateMany({ email, isVerified: false }, { isVerified: true });

  const token = signUserToken(user, domain);
  const isOwner = !!(await Site.exists({ domain, userId: user._id }));

  res.json({
    token,
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
    isOwner
  });
});
