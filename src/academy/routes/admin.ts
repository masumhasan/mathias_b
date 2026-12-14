import { Router } from 'express';
import { adminOnly } from '../middleware/auth';
import catalog from './adminCatalog';
import curriculum from './adminCurriculum';
import uploads from './adminUploads';
import people from './adminPeople';

/** Everything under /api/academy/admin: signed in AND role === 'admin', checked once, here. */
const router = Router();

router.use(adminOnly);
router.use(catalog);
router.use(curriculum);
router.use(uploads);
router.use(people);

export default router;
