import { Schema } from 'mongoose';

const calendarSchema = new Schema(
  {
    id: { type: String, required: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tenantId: String,
    title: { type: String, required: true, trim: true, maxlength: 256 },
    start: { type: Date, required: true },
    end: { type: Date, required: true },
    timezone: {
      type: String,
      required: true,
      validate: (value: string) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: value });
          return true;
        } catch {
          return false;
        }
      },
    },
    allDay: { type: Boolean, required: true },
  },
  { collection: 'leaf_calendar_events', strict: 'throw', timestamps: true },
);

calendarSchema.index({ tenantId: 1, user: 1, id: 1 }, { unique: true });
calendarSchema.index({ tenantId: 1, user: 1, start: 1, end: 1 });

export default calendarSchema;
