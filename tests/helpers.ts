import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '@/app';
import User from '@/api/users/model';
import Site from '@/api/sites/model';
import { signUserToken } from '@/services/express';

let ipCounter = 0;

/** Unique client IP per request so rate limiters don't interfere between tests */
export const nextIp = () => {
  ipCounter++;
  return `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
};

type Method = 'get' | 'post' | 'delete';

export const api = (
  method: Method,
  url: string,
  opts: { token?: string; ip?: string } = {}
) => {
  const agent = request(app);
  const req = agent[method](url).set('X-Forwarded-For', opts.ip || nextIp());
  if (opts.token) req.set('token', opts.token);
  return req;
};

export const createUser = async (
  email: string,
  opts: { name?: string; role?: number } = {}
) => {
  const user = await User.create({ email, name: opts.name, role: opts.role ?? 1 });
  const token = jwt.sign(
    { id: user.id, email: user.email, name: user.name, role: user.role },
    process.env.JWT_SECRET as string,
    { expiresIn: '1y', algorithm: 'HS256' }
  );
  return { user, token };
};

export const createSite = async (domain: string, userId: unknown) =>
  Site.create({ domain, userId, verified: true });

export const guestComment = (overrides: Record<string, unknown> = {}) => ({
  email: 'guest@example.com',
  author: 'Guest',
  body: 'Hello world',
  pageUrl: 'https://blog.example.com/post',
  pageId: 'blog.example.com/post',
  ...overrides
});

export const flush = (ms = 100) => new Promise(resolve => setTimeout(resolve, ms));

/** Token scoped to `domain`, as issued by POST /api/auth/verify */
export const createScopedUser = async (
  email: string,
  domain: string,
  opts: { name?: string; role?: number } = {}
) => {
  const user = await User.create({
    email,
    name: opts.name,
    role: opts.role ?? 1,
    isVerified: true
  });
  return { user, token: signUserToken(user, domain) };
};
