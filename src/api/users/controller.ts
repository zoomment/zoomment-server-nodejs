import User from './model';
import Sites from '../sites/model';
import jwt from 'jsonwebtoken';
import { asyncRoute } from '@/services/express';
import { requireConfirmCode } from '@/api/auth/helper';
import { sendMagicLink } from '@/services/mailer';
import { cleanEmail, authSchema, BadRequestError, NotFoundError } from '@/utils';

export const auth = asyncRoute(async (req, res) => {
  // Validate input
  const result = authSchema.safeParse(req.body);
  if (!result.success) {
    const errors = result.error.issues.map((e: { message: string }) => e.message);
    throw new BadRequestError(errors.join(', '));
  }

  const email = cleanEmail(result.data.email);

  let user = await User.findOne({ email });

  if (!user) {
    user = await User.create({ email });
  }

  const token = jwt.sign(
    { id: user.id, email: user.email, name: user.name, role: user.role },
    process.env.JWT_SECRET as string,
    { expiresIn: '1y', algorithm: 'HS256' }
  );

  await sendMagicLink(user.email, token);

  res.json({ message: 'Magic link sent to your email' });
});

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

export const getAll = asyncRoute(async (req, res) => {
  const users = await User.find({ isVerified: true });
  res.json(users);
});

export const remove = asyncRoute(async (req, res) => {
  if (!req.user) {
    throw new BadRequestError('User not authenticated');
  }

  const userId = req.user.id;
  const { deletedCount } = await User.deleteOne({ _id: userId });

  await Sites.deleteMany({ userId });

  if (deletedCount > 0) {
    res.status(200).json({ _id: userId });
  } else {
    throw new NotFoundError('Account not found');
  }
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
