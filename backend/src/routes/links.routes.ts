import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { ApiError } from '../utils/ApiError';
import { Task } from '../models/Task';
import { Project } from '../models/Project';
import { previewLink } from '../services/linkPreview.service';
import { canViewTask, loadScope } from '../services/work.access';
import { excludeDeleted } from '../utils/softDeletePlugin';

const router = Router();
router.use(requireAuth);

const previewAsked = new Map<string, { n: number; at: number }>();

/** Title / description / picture of a public web page. Cached; internal addresses are refused. */
router.get('/preview', asyncHandler(async (req, res) => {
  const url = z.string().url().max(2000).parse(req.query.url);
  const k = req.user!.id; const now = Date.now(); const b = previewAsked.get(k);
  if (!b || now - b.at > 60000) previewAsked.set(k, { n: 1, at: now }); else if (++b.n > 40) throw new ApiError(429, 'Too many previews — try again in a minute');
  res.json({ success: true, data: await previewLink(url) });
}));

const openBody = z.object({ scope: z.enum(['task', 'project']), id: z.string().regex(/^[a-f0-9]{24}$/i), linkId: z.string().regex(/^[a-f0-9]{24}$/i) });

/** Counts a click on a saved link. Only people who can already see the task / project are counted. */
router.post('/open', asyncHandler(async (req, res) => {
  const d = openBody.parse(req.body);
  const org = req.user!.organizationId;
  if (d.scope === 'task') {
    const t: any = await Task.findOne(excludeDeleted({ _id: d.id, organizationId: org }));
    const scope = await loadScope({ id: req.user!.id, role: req.user!.role, organizationId: org });
    if (!t || !canViewTask(scope, t)) throw ApiError.notFound('Link not found');
    const doc = t.documents.id(d.linkId);
    if (!doc) throw ApiError.notFound('Link not found');
    // read-modify-write rather than a positional update, so it behaves the same on MongoDB and FerretDB
    doc.opens = (doc.opens || 0) + 1; doc.lastOpenedAt = new Date();
    await t.save();
  } else {
    const p: any = await Project.findOne(excludeDeleted({ _id: d.id, organizationId: org })).select('team projectManagerId coManagerIds links');
    const me = req.user!.id; const priv = ['super_admin', 'ceo', 'coo'].includes(req.user!.role);
    const member = p && [p.projectManagerId, ...(p.coManagerIds || []), ...(p.team || [])].some((x: any) => String(x) === me);
    if (!p || !(member || priv)) throw ApiError.notFound('Link not found');
    const link = (p as any).links.id(d.linkId);
    if (!link) throw ApiError.notFound('Link not found');
    link.opens = (link.opens || 0) + 1; link.lastOpenedAt = new Date();
    await p.save();
  }
  res.json({ success: true });
}));

export default router;
