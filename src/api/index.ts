import { Router } from 'express';
import auth from './auth';
import comments from './comments';
import reactions from './reactions';
import users from './users';
import sites from './sites';
import owner from './owner';
import visitors from './visitors';
import votes from './votes';

const router = Router();

router.use('/auth', auth);
router.use('/comments', comments);
router.use('/reactions', reactions);
router.use('/owner', owner);
router.use('/users', users);
router.use('/sites', sites);
router.use('/visitors', visitors);
router.use('/votes', votes);

export default router;
