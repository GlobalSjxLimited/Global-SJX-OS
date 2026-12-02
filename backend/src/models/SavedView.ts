import { Schema, model, Types } from 'mongoose';

/** A person's named filter on one list page (tasks, risks, goals…), kept on the server so it follows them between devices. */
const savedViewSchema = new Schema(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    page: { type: String, required: true, maxlength: 40, index: true },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    params: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);
savedViewSchema.index({ organizationId: 1, userId: 1, page: 1, name: 1 }, { unique: true });

export interface ISavedView { _id: Types.ObjectId; organizationId: Types.ObjectId; userId: Types.ObjectId; page: string; name: string; params: Record<string, string> }
export const SavedView = model('SavedView', savedViewSchema);
