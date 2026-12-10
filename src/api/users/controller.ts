import User from './model';
import Sites from '../sites/model';
import { asyncRoute } from '@/services/express';
import { requireConfirmCode } from '@/api/auth/helper';
import { BadRequestError, NotFoundError } from '@/utils';

export const profile = asyncRoute(async (req, res) => {
  if (!req.user) {
    throw new BadRequestError('User not authenticated');
  }

  const user = req.user;

  res.json({
    name: user.name,
    email: user.email,
    id: user.id,
    role: user.role
  });
});

/** Retired website-dashboard routes */
export const retired = asyncRoute(async (_req, res) => {
  res.status(410).json({ message: 'This endpoint has been removed' });
});

/** GET /users/me: current user + token scope (legacy tokens: domain null, isOwner false) */
export const me = asyncRoute(async (req, res) => {
  const user = req.user!;
  const domain = req.tokenDomain ?? null;
  const isOwner = domain ? !!(await Sites.exists({ domain, userId: user._id })) : false;

  res.json({
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    domain,
    isOwner
  });
});

/** DELETE /users/me { code }: deletes the account and its sites (scoped token + confirm code) */
export const removeMe = asyncRoute(async (req, res) => {
  await requireConfirmCode(req);

  const userId = req.user!.id;
  const { deletedCount } = await User.deleteOne({ _id: userId });

  await Sites.deleteMany({ userId });

  if (deletedCount > 0) {
    res.status(200).json({ _id: userId });
  } else {
    throw new NotFoundError('Account not found');
  }
});
