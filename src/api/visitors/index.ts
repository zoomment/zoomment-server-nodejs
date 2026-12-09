import { Router } from 'express';
import { track, count, countByDomain } from './controller';
import { access } from '@/services/express';

const router = Router();

// Track a visitor (POST with fingerprint header)
router.post('/', track);

// Get visitor count for a page
router.get('/', count);

// Get visitor count for entire domain (site owner or super admin only)
router.get('/domain', access('admin'), countByDomain);

export default router;
