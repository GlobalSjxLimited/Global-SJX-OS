import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { ApiError } from '../utils/ApiError';
import { SavedView } from '../models/SavedView';

const router = Router();
router.use(requireAuth);

const PAGES = ['tasks', 'risks', 'goals', 'projects'] as const;
const body = z.object({
  page: z.enum(PAGES),
  name: z.string().trim().min(1, 'Give the view a name').max(60),
  // only short string values: this is a filter, not a document store
  params: z.record(z.string().max(200)).refine((p) => Object.keys(p).length <= 20, 'Too many filters'),
});

router.get('/', asyncHandler(async (req, res) => {
  const page = String(req.query.page || '');
  if (!(PAGES as readonly string[]).includes(page)) throw ApiError.badRequest('Unknown page');
  const rows = await SavedView.find({ organizationId: req.user!.organizationId, userId: req.user!.id, page }).sort('name').limit(50).lean();
  res.json({ success: true, data: rows });
}));

/** Saving under a name you already used replaces that view. */
router.post('/', asyncHandler(async (req, res) => {
  const d = body.parse(req.body);
  const key = { organizationId: req.user!.organizationId, userId: req.user!.id, page: d.page };
  if (!(await SavedView.exists({ ...key, name: d.name })) && (await SavedView.countDocuments(key)) >= 30) throw ApiError.badRequest('You can keep up to 30 saved views per page. Delete one first.');
  const row = await SavedView.findOneAndUpdate({ ...key, name: d.name }, { $set: { params: d.params } }, { new: true, upsert: true, setDefaultsOnInsert: true });
  res.status(201).json({ success: true, data: row });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  const r = await SavedView.deleteOne({ _id: req.params.id, organizationId: req.user!.organizationId, userId: req.user!.id });
  if (!r.deletedCount) throw ApiError.notFound('Saved view not found');
  res.json({ success: true });
}));

export default router;
