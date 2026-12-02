/**
 * Rewrites STORED rich text (task, project, goal and risk descriptions) so links pasted as broken pictures become real links,
 * and bare web addresses become clickable. The screens already do this on display; this makes the stored text match.
 *
 *   npm run repair:links -- --dry-run   # counts what WOULD change, writes nothing
 *   npm run repair:links                # rewrites (only fields that actually change)
 */
import mongoose from 'mongoose';
import { connectDB } from '../src/config/db';
import { Task } from '../src/models/Task';
import { Project } from '../src/models/Project';
import { Goal } from '../src/models/Goal';
import { Risk } from '../src/models/Risk';
import { repairHtml } from '../src/services/linkRepair.service';

const dry = process.argv.includes('--dry-run');
const TARGETS: Array<[string, any, string[]]> = [['tasks', Task, ['description']], ['projects', Project, ['overview', 'description']], ['goals', Goal, ['description']], ['risks', Risk, ['description', 'mitigationPlan']]];

(async () => {
  await connectDB();
  let total = 0;
  for (const [label, Model, fields] of TARGETS) {
    let changed = 0; let seen = 0;
    const cursor = Model.collection.find({}, { projection: Object.fromEntries(fields.map((f) => [f, 1])) });
    for await (const doc of cursor) {
      seen++;
      const set: Record<string, string> = {};
      for (const f of fields) { const v = (doc as any)[f]; if (typeof v === 'string') { const r = repairHtml(v); if (r !== v) set[f] = r; } }
      if (Object.keys(set).length) { changed++; if (!dry) await Model.collection.updateOne({ _id: (doc as any)._id }, { $set: set }); }
    }
    console.log(`${label}: ${changed} of ${seen} would change`.replace('would change', dry ? 'would change' : 'rewritten'));
    total += changed;
  }
  console.log(dry ? `\nDry run — nothing written. ${total} record(s) would be rewritten.` : `\nDone. ${total} record(s) rewritten.`);
  await mongoose.disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
