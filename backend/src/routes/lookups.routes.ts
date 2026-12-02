import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { requireModule } from '../middleware/modules';
import { asyncHandler } from '../utils/asyncHandler';
import { ApiError } from '../utils/ApiError';
import { escapeRegex } from '../utils/escapeRegex';
import { audit } from '../services/audit.service';
import { excludeDeleted } from '../utils/softDeletePlugin';
import { Vendor } from '../models/Vendor';
import { Client } from '../models/Client';
import { Project } from '../models/Project';

/**
 * Pick-lists for dropdowns (everything is returned with its status; the dropdown hides finished ones unless they are the current value). Many people need to *choose* a vendor, client or project (an employee on an expense claim,
 * finance on a bill) without having the module that manages those records, so these return only id and name.
 * Quick-create is deliberately narrower: only people who already manage that kind of record can add one.
 */
const router = Router();
router.use(requireAuth);

const orgOf = (req: any) => req.user.organizationId;
const mods = (req: any): string[] => req.user.modules || [];
const canCreate = (req: any, ...m: string[]) => req.user.role === 'super_admin' || m.some((x) => mods(req).includes(x));

router.get('/vendors', requireModule('vendors', 'purchases', 'expenses', 'banking'), asyncHandler(async (req, res) => {
  const rows = await Vendor.find(excludeDeleted({ organizationId: orgOf(req) })).select('name status').sort('name').limit(1000).lean();
  res.json({ success: true, data: rows.map((v: any) => ({ _id: v._id, name: v.name, status: v.status })), canCreate: canCreate(req, 'vendors', 'purchases') });
}));

router.get('/clients', requireModule('clients', 'invoices', 'sales_documents', 'expenses', 'projects', 'sales'), asyncHandler(async (req, res) => {
  const rows = await Client.find(excludeDeleted({ organizationId: orgOf(req) })).select('name status').sort('name').limit(1000).lean();
  res.json({ success: true, data: rows.map((c: any) => ({ _id: c._id, name: c.name, status: c.status })), canCreate: canCreate(req, 'clients', 'sales_documents', 'invoices') });
}));

router.get('/projects', requireModule('projects', 'tasks', 'expenses', 'purchases'), asyncHandler(async (req, res) => {
  const rows = await Project.find(excludeDeleted({ organizationId: orgOf(req) })).select('name clientId status').sort('name').limit(1000).lean();
  res.json({ success: true, data: rows.map((p: any) => ({ _id: p._id, name: p.name, clientId: p.clientId, status: p.status })), canCreate: canCreate(req, 'projects') && ['project_manager', 'coo', 'ceo', 'super_admin'].includes(req.user!.role) });
}));

const optional = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);

router.post('/vendors', asyncHandler(async (req, res) => {
  if (!canCreate(req, 'vendors', 'purchases')) throw ApiError.forbidden('You can pick from existing vendors, but adding a new one needs the Vendors or Purchases module.');
  const b = z.object({ name: z.string().trim().min(2, 'Vendor name is required').max(200), email: z.union([z.string().trim().email('Enter a valid e-mail address'), z.literal('')]).optional(), phone: optional(40), address: optional(400) }).parse(req.body);
  if (!b.email && !b.phone) throw ApiError.badRequest('Add an e-mail or a phone number so the vendor can be reached.');
  const dup: any = await Vendor.findOne(excludeDeleted({ organizationId: orgOf(req), name: new RegExp(`^${escapeRegex(b.name)}$`, 'i') })).select('name');
  if (dup) return res.status(409).json({ success: false, message: `${dup.name} is already a vendor. Pick it from the list.`, existing: { _id: dup._id, name: dup.name } });
  const v: any = await Vendor.create({ organizationId: orgOf(req), name: b.name, email: b.email || undefined, phone: b.phone, address: b.address, status: 'active', contacts: [] });
  await audit(req, 'vendor.created', 'Vendor', String(v._id), { module: 'vendors', summary: `${v.name} (quick add)` });
  res.status(201).json({ success: true, data: { _id: v._id, name: v.name } });
}));

router.post('/clients', asyncHandler(async (req, res) => {
  if (!canCreate(req, 'clients', 'sales_documents', 'invoices')) throw ApiError.forbidden('You can pick from existing clients, but adding a new one needs the Clients, Invoices or Sales documents module.');
  const b = z.object({
    name: z.string().trim().min(2, 'Client name is required').max(200), email: z.string().trim().email('Enter a valid e-mail address'), phone: z.string().trim().min(5, 'Phone is required').max(40),
    address: z.string().trim().min(2, 'Address is required').max(400), state: z.string().trim().min(2, 'State is required').max(80), country: z.string().trim().min(2).max(80).default('Nigeria'),
  }).parse(req.body);
  const dup: any = await Client.findOne(excludeDeleted({ organizationId: orgOf(req), name: new RegExp(`^${escapeRegex(b.name)}$`, 'i') })).select('name');
  if (dup) return res.status(409).json({ success: false, message: `${dup.name} is already a client. Pick it from the list.`, existing: { _id: dup._id, name: dup.name } });
  const c: any = await Client.create({ ...b, organizationId: orgOf(req), status: 'active' });
  await audit(req, 'client.created', 'Client', String(c._id), { module: 'clients', summary: `${c.name} (quick add)` });
  res.status(201).json({ success: true, data: { _id: c._id, name: c.name } });
}));

export default router;
