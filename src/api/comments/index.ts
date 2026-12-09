import { Router } from 'express';
import { add, list, remove, listBySiteId, listReplies } from './controller';
import { access } from '@/services/express';
import rateLimit from 'express-rate-limit';

// Dedicated limiter for comment creation: 5 requests per minute per IP
const createCommentLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  message: { message: 'Too many comments, please try again later' },
  standardHeaders: true,
  legacyHeaders: false
});

const router = Router();

router.get('/', list);
router.post('/', createCommentLimiter, add);
router.delete('/:id', remove);

// Load more replies for a specific comment
router.get('/:commentId/replies', listReplies);

router.get('/sites/:siteId', access('admin'), listBySiteId);

export default router;
