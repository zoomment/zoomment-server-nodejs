/* eslint-disable no-unused-vars */
import { TUser } from './user';
import { TSite } from './site';

declare global {
  namespace Express {
    interface Request {
      user?: TUser | null;
      /** Domain the auth token is scoped to; undefined for legacy (unscoped) tokens */
      tokenDomain?: string;
      /** Site of the token domain owned by the user (set by ownerOfTokenDomain) */
      site?: TSite;
    }
  }
}

export {};
