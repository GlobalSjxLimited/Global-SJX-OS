import { NextFunction, Request, Response, Router } from 'express';
import { Project } from '../models/Project';
import { excludeDeleted } from '../utils/softDeletePlugin';
import { requireAuth } from '../middleware/auth';
import { requireRole } from '../middleware/rbac';
import * as c from '../controllers/projects.controller';
import { createFromProject } from '../controllers/opportunities.controller';

const router = Router();
router.use(requireAuth);

const manageProjects = requireRole('project_manager', 'coo', 'ceo');
/** Role holders pass; otherwise a named co-owner of THIS project may edit it. */
const manageOrCoOwn = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const byRole = ['super_admin', 'project_manager', 'coo', 'ceo'].includes(req.user!.role);
    if (byRole) return next();
    const p: any = await Project.findOne(excludeDeleted({ _id: req.params.id, organizationId: req.user!.organizationId })).select('coManagerIds projectManagerId');
    const me = req.user!.id;
    if (p && (String(p.projectManagerId) === me || (p.coManagerIds || []).some((x: any) => String(x) === me))) return next();
    return manageProjects(req, res, next);
  } catch (e) { return next(e); }
};

router.get('/', c.listProjects);
router.get('/:id', c.getProject);
router.get('/:id/hold-report', c.holdReport);
router.post('/', manageProjects, c.createProject);
router.patch('/:id', manageOrCoOwn, c.updateProject);
router.delete('/:id', manageProjects, c.deleteProject);
router.post('/:id/restore', manageProjects, c.restoreProject);
router.post('/:id/comments', c.addProjectComment);
router.post('/:id/links', c.addProjectLink);
router.delete('/:id/links/:linkId', c.removeProjectLink);
router.post('/:id/request-closure', c.requestProjectClosure);
// raise an opportunity from this project — open to the project's own team as well as sales (checked in the handler)
router.post('/:id/opportunity', createFromProject);
router.post('/:id/risks', c.raiseProjectRisk);

// milestones — permissions are checked per action inside the handlers (owner / project manager / leadership)
router.post('/:id/milestones', c.addMilestone);
router.patch('/:id/milestones/:milestoneId', c.updateMilestone);
router.delete('/:id/milestones/:milestoneId', c.deleteMilestone);
router.post('/:id/milestones/:milestoneId/updates', c.milestoneUpdate);
router.post('/:id/milestones/:milestoneId/evidence', c.milestoneEvidence);
router.patch('/:id/milestones/:milestoneId/criteria/:criterionId', c.milestoneCriterion);
router.post('/:id/milestones/:milestoneId/submit', c.submitMilestone);
router.post('/:id/milestones/:milestoneId/approve', c.approveMilestone);
router.post('/:id/milestones/:milestoneId/reject', c.rejectMilestone);
router.get('/:id/milestones/:milestoneId/certificate', c.milestoneCertificate);
router.post('/:id/milestones/:milestoneId/risks', c.raiseMilestoneRisk);

export default router;
