import { Router } from 'express';
import { auth, profile, remove, getAll, me, removeMe } from './controller';
import { access, dashboardToken, scopedToken } from '@/services/express';

const router = Router();

router.get('/', access('superAdmin'), getAll);

router.post('/auth', auth);

router.get('/profile', access(), profile);

router.get('/me', access(), me);

router.delete('/me', scopedToken(), removeMe);

router.delete('/', access(), dashboardToken(), remove);

export default router;
