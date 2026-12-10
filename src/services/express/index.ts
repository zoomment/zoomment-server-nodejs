import { RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import User from '@/api/users/model';
import Site from '@/api/sites/model';
import { TUser } from '@/types';

export function asyncRoute(fn: RequestHandler): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(err => {
      // Never forward errors to the error handler once the response has been sent
      if (res.headersSent) {
        console.error('Error after response was sent:', err);
        return;
      }
      next(err);
    });
  };
}

export const SCOPED_TOKEN_EXPIRES_IN = '90d';

/**
 * Signs a domain-scoped token: it only acts on `domain` (the hostname it was issued on).
 * Legacy tokens (no `domain` claim, 1y) are still accepted by auth().
 */
export const signUserToken = (
  user: Pick<TUser, 'id' | 'email' | 'name' | 'role'>,
  domain: string
) =>
  jwt.sign(
    { id: user.id, email: user.email, name: user.name, role: user.role, domain },
    process.env.JWT_SECRET as string,
    { expiresIn: SCOPED_TOKEN_EXPIRES_IN, algorithm: 'HS256' }
  );

export const auth = (): RequestHandler => {
  return async (req, res, next) => {
    req.tokenDomain = undefined;
    const headerToken = req.headers.token;

    if (!headerToken || Array.isArray(headerToken)) {
      next();
      return;
    }

    try {
      const decoded = jwt.verify(headerToken, process.env.JWT_SECRET as string, {
        algorithms: ['HS256']
      }) as {
        id: string;
        domain?: unknown;
      };

      const user = await User.findById(decoded.id);

      if (user && !user.isVerified) {
        user.isVerified = true;
        await user.save();
      }

      req.user = user;
      if (user && typeof decoded.domain === 'string' && decoded.domain) {
        req.tokenDomain = decoded.domain;
      }
      next();
    } catch (e) {
      next();
    }
  };
};

/**
 * True for legacy (unscoped) tokens only. The website dashboard is gone, so a token scoped
 * to the website's own domain (e.g. from the widget on zoomment.com) gets no extra power.
 */
export const isDashboardToken = (tokenDomain: string | undefined) =>
  tokenDomain === undefined;

/**
 * `admin` / `superAdmin` levels guard the website-dashboard routes: scoped tokens issued
 * on another domain (e.g. by the widget on a blog) are refused there.
 */
export const access = (level?: 'admin' | 'superAdmin'): RequestHandler => {
  return async (req, res, next) => {
    if (!req.user) {
      res.status(403).json({ message: 'Forbidden' });
      return;
    }

    if (level && !isDashboardToken(req.tokenDomain)) {
      res.status(403).json({ message: 'Forbidden' });
      return;
    }

    if (!level) {
      next();
    } else if (level && req.user.role === 2) {
      next();
    } else if (level === 'admin' && req.user.role === 1) {
      next();
    } else {
      res.status(403).json({ message: 'Forbidden' });
    }
  };
};

/** Refuses scoped tokens issued on a domain other than the website dashboard */
export const dashboardToken = (): RequestHandler => {
  return (req, res, next) => {
    if (!isDashboardToken(req.tokenDomain)) {
      res.status(403).json({ message: 'Forbidden' });
      return;
    }
    next();
  };
};

/** Requires a domain-scoped token (legacy tokens -> 403 'Please sign in again') */
export const scopedToken = (): RequestHandler => {
  return (req, res, next) => {
    if (!req.user) {
      res.status(403).json({ message: 'Forbidden' });
      return;
    }
    if (!req.tokenDomain) {
      res.status(403).json({ message: 'Please sign in again' });
      return;
    }
    next();
  };
};

/** Requires a scoped token whose user owns the site of the token domain; sets req.site */
export const ownerOfTokenDomain = (): RequestHandler => {
  const requireScoped = scopedToken();
  return (req, res, next) => {
    requireScoped(req, res, () => {
      Site.findOne({ domain: req.tokenDomain, userId: req.user!._id })
        .then(site => {
          if (!site) {
            res.status(403).json({ message: 'Forbidden' });
            return;
          }
          req.site = site;
          next();
        })
        .catch(next);
    });
  };
};
