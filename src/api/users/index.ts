import { Router } from 'express';
import { profile, me, removeMe, retired } from './controller';
import { access, scopedToken } from '@/services/express';

const router = Router();

// Website-dashboard routes, retired with it: sign-in is by code in the widget
// (POST /auth/code) and accounts are deleted with a confirm code (DELETE /users/me)
router.get('/', retired);
router.post('/auth', retired);
router.delete('/', retired);

router.get('/profile', access(), profile);

router.get('/me', access(), me);

router.delete('/me', scopedToken(), removeMe);

export default router;
