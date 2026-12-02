import { CSSProperties, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useApi } from '@/lib/useApi';
import { useAuth } from '@/context/AuthContext';
import { can } from '@/lib/permissions';
import { QuickVendorModal, QuickClientModal } from '@/components/quick/QuickCreate';
import { ProjectModal } from '@/components/work/ProjectModal';
import { MilestoneModal } from '@/components/work/MilestoneModal';
import { TaskModal } from '@/components/work/TaskModal';

export type EntityKind = 'vendor' | 'client' | 'project' | 'milestone' | 'task';
const WORD: Record<EntityKind, string> = { vendor: 'vendor', client: 'client', project: 'project', milestone: 'milestone', task: 'task' };
const CHILD = (k: EntityKind) => k === 'milestone' || k === 'task';
const FINISHED = ['inactive', 'churned', 'completed', 'cancelled', 'archived', 'closed'];
const NEW = '__new__'; const TYPED = '__typed__';

interface Props {
  kind: EntityKind;
  value: string;
  onChange: (id: string, entity?: any) => void;
  disabled?: boolean;
  id?: string;
  className?: string;
  style?: CSSProperties;
  emptyLabel?: string;
  /** milestones and tasks belong to a project */
  projectId?: string;
  /** tasks can be narrowed to one milestone */
  milestoneId?: string;
  /** used as the starting client when a project is created from here */
  clientId?: string;
  /** hide "Add new …" even when the user could create one */
  noCreate?: boolean;
  /** extra choices shown in their own group, for example vendors used on earlier claims */
  extraOptions?: Array<{ value: string; label: string }>;
  extraLabel?: string;
  /** adds "Type a different name…"; the parent decides what that means */
  onTyped?: () => void;
  'aria-label'?: string;
}

/**
 * A dropdown that never sends people away to create what is missing: the last choice is "Add new …" and opens the
 * right form in a dialog on top of whatever they were doing. The new record is selected when it is saved.
 */
export function EntitySelect({ kind, value, onChange, disabled, id, className = 'input', style, emptyLabel, projectId, milestoneId, clientId, noCreate, extraOptions, extraLabel, onTyped, ...rest }: Props) {
  const { user } = useAuth();
  const lookup = useApi<any[]>(CHILD(kind) ? null : `/lookups/${kind}s`);
  const proj = useApi<any>(CHILD(kind) && projectId ? `/projects/${projectId}` : null);
  const [adding, setAdding] = useState(false);
  const before = useRef<string[]>([]);

  const all: any[] = useMemo(() => {
    if (kind === 'milestone') return (proj.data?.project?.milestones || []).map((m: any) => ({ _id: m._id, name: m.title || m.name, status: m.status }));
    if (kind === 'task') return (proj.data?.tasks || []).filter((t: any) => !milestoneId || String(t.milestoneId?._id || t.milestoneId || '') === milestoneId).map((t: any) => ({ _id: t._id, name: t.title, status: t.status === 'done' || t.status === 'completed' ? t.status : undefined }));
    return lookup.data || [];
  }, [kind, lookup.data, proj.data, milestoneId]);
  const options = all.filter((o) => !FINISHED.includes(o.status) || o._id === value);
  const reload = CHILD(kind) ? proj.reload : lookup.reload;
  const serverCan = CHILD(kind) ? false : !!lookup.extra?.canCreate;
  const canAdd = !noCreate && !disabled && (kind === 'milestone' ? !!projectId && can.manageProjects(user?.role) : kind === 'task' ? !!projectId : kind === 'project' ? serverCan && can.manageProjects(user?.role) : serverCan);
  const loading = CHILD(kind) ? !!projectId && proj.loading && !proj.data : lookup.loading && !lookup.data;

  async function created(entity?: any) {
    await reload();
    if (entity?._id) { onChange(String(entity._id), entity); return; }
    // the form did not hand the new record back (milestones): pick whichever id was not there before
    try {
      const fresh = await (await import('@/lib/api')).api.get(`/projects/${projectId}`);
      const list = kind === 'task' ? fresh.data.data.tasks || [] : fresh.data.data.project?.milestones || [];
      const m = list.find((x: any) => !before.current.includes(String(x._id)));
      if (m) onChange(String(m._id), m);
    } catch { /* leave the selection as it was */ }
  }
  function handle(v: string) {
    if (v === NEW) { before.current = all.map((o) => String(o._id)); setAdding(true); return; }
    if (v === TYPED) { onTyped?.(); return; }
    onChange(v, all.find((o) => String(o._id) === v));
  }
  const first = emptyLabel ?? (loading ? 'Loading…' : kind === 'milestone' ? (projectId ? 'No milestone' : 'Choose a project first') : kind === 'task' ? (projectId ? 'No task' : 'Choose a project first') : kind === 'project' ? 'No project' : kind === 'client' ? 'Select a client…' : 'Select a vendor…');
  return (
    <>
      <select id={id} className={className} style={style} disabled={disabled || (CHILD(kind) && !projectId)} value={value || ''} onChange={(e) => handle(e.target.value)} aria-label={rest['aria-label']}>
        <option value="">{first}</option>
        {options.map((o) => <option key={o._id} value={o._id}>{o.name}{FINISHED.includes(o.status) ? ` (${o.status})` : ''}</option>)}
        {extraOptions && extraOptions.length > 0 && <optgroup label={extraLabel || 'Used before'}>{extraOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>}
        {onTyped && <option value={TYPED}>✎ Type a different name…</option>}
        {canAdd && <option value={NEW}>＋ Add new {WORD[kind]}…</option>}
      </select>
      {adding && createPortal(
        kind === 'vendor' ? <QuickVendorModal open onClose={() => setAdding(false)} onCreated={created} />
          : kind === 'client' ? <QuickClientModal open onClose={() => setAdding(false)} onCreated={created} />
          : kind === 'project' ? <ProjectModal open onClose={() => setAdding(false)} onSaved={created} defaults={{ clientId }} />
          : kind === 'task' ? <TaskModal open onClose={() => setAdding(false)} onSaved={(t) => created(t)} defaults={{ projectId, milestoneId }} />
          : <MilestoneModal open onClose={() => setAdding(false)} projectId={projectId!} onSaved={() => created()} />,
        document.body)}
    </>
  );
}
