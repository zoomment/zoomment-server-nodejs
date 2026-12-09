import { Router } from 'express';
import { scopedToken, ownerOfTokenDomain } from '@/services/express';
import {
  getSite,
  connectSite,
  deleteSite,
  listComments,
  deleteComment,
  listPages
} from './controller';

// Owner dashboard inside the widget: every route acts on the token's domain only
const router = Router();

router.get('/site', scopedToken(), getSite);
router.post('/site/connect', scopedToken(), connectSite);
router.delete('/site', ownerOfTokenDomain(), deleteSite);

router.get('/comments', ownerOfTokenDomain(), listComments);
router.delete('/comments/:id', ownerOfTokenDomain(), deleteComment);

router.get('/pages', ownerOfTokenDomain(), listPages);

export default router;
