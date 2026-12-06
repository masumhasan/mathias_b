import { Router, Request, Response } from 'express';
import { asyncHandler } from '../../middleware/errorHandler';
import { BanSchema, FeedbackSchema, GrantSchema, ListQuery, SubmissionQuery } from '../schemas';
import { getDashboard } from '../services/admin/statsAdmin';
import { getStudent, grantAccess, listOrders, listStudents, revokeEnrollment, setBanned } from '../services/admin/peopleAdmin';
import { listSubmissions, reviewSubmission } from '../services/admin/submissionAdmin';
import { refundOrder } from '../services/fulfillmentService';
import { oid, parsePage } from '../lib/http';

/** Studio: students, orders and access grants. Mounted under /admin behind adminOnly. */
const router = Router();
const adminId = (req: Request): string => req.userId as string;

router.get('/dashboard', asyncHandler(async (_req: Request, res: Response) => {
  res.json(await getDashboard());
}));

router.get('/students', asyncHandler(async (req: Request, res: Response) => {
  res.json(await listStudents(ListQuery.parse(req.query).q, parsePage(req.query)));
}));

router.get('/students/:id', asyncHandler(async (req: Request, res: Response) => {
  res.json(await getStudent(oid(req.params.id, 'Student')));
}));

router.post('/students/:id/ban', asyncHandler(async (req: Request, res: Response) => {
  const { banned } = BanSchema.parse(req.body);
  await setBanned(adminId(req), oid(req.params.id, 'Student'), banned);
  res.json({ banned });
}));

router.post('/orders/:id/refund', asyncHandler(async (req: Request, res: Response) => {
  await refundOrder(adminId(req), oid(req.params.id, 'Order'));
  res.json({ refunded: true });
}));

router.get('/submissions', asyncHandler(async (req: Request, res: Response) => {
  res.json(await listSubmissions(SubmissionQuery.parse(req.query).status, parsePage(req.query)));
}));

router.patch('/submissions/:id', asyncHandler(async (req: Request, res: Response) => {
  res.json({ submission: await reviewSubmission(oid(req.params.id, 'Submission'), FeedbackSchema.parse(req.body).feedback) });
}));

router.get('/orders', asyncHandler(async (req: Request, res: Response) => {
  res.json(await listOrders(ListQuery.parse(req.query).status, parsePage(req.query)));
}));

/** Give someone access without a payment: { email, kind, itemId }. */
router.post('/enrollments', asyncHandler(async (req: Request, res: Response) => {
  const { email, kind, itemId } = GrantSchema.parse(req.body);
  await grantAccess(adminId(req), email, kind, oid(itemId, 'Item'));
  res.status(201).json({ granted: true });
}));

router.delete('/enrollments/:id', asyncHandler(async (req: Request, res: Response) => {
  await revokeEnrollment(adminId(req), oid(req.params.id, 'Enrollment'));
  res.json({ revoked: true });
}));

export default router;
