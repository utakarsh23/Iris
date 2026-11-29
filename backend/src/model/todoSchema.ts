import mongoose, { Document } from "mongoose";

/**
 * A to-do. With a `time` it is a reminder (notifies at that time); without one it is a plain to-do.
 * Both belong to a calendar day (`date`). Unfinished ones carry over to today until ticked.
 */
interface ITodo extends Document {
    title: string;
    notes?: string;
    date: Date;            // planned day, UTC midnight (same form as event dates)
    time?: string;         // "HH:MM" local → reminder; empty → plain to-do
    done: boolean;
    doneOn?: Date;         // day it was ticked (UTC midnight of the user's day)
    priority: "ultra-high" | "high" | "medium" | "low";
    prioritySetByUser: boolean; // user said so → carry-over never bumps it
    snoozedUntil?: Date;   // reminder snoozed to this instant
    source: "chat" | "email" | "manual";
    senderEmail?: string;
    emailUrl?: string;
    todoHash?: string;     // email to-dos only, so the same mail never adds it twice
    isActive: boolean;     // false = deleted (restorable)
}

const todoSchema = new mongoose.Schema<ITodo>({
    title: { type: String, required: true, trim: true, maxlength: 200 },
    notes: { type: String, default: "", maxlength: 1000 },
    date: { type: Date, required: true },
    time: { type: String, default: "" },
    done: { type: Boolean, default: false },
    doneOn: { type: Date },
    priority: { type: String, enum: ["ultra-high", "high", "medium", "low"], default: "medium" },
    prioritySetByUser: { type: Boolean, default: false },
    snoozedUntil: { type: Date },
    source: { type: String, enum: ["chat", "email", "manual"], default: "manual" },
    senderEmail: { type: String },
    emailUrl: { type: String },
    todoHash: { type: String, unique: true, sparse: true },
    isActive: { type: Boolean, default: true },
}, { timestamps: true });

todoSchema.index({ isActive: 1, done: 1, date: 1 });

const Todo = mongoose.model<ITodo>("Todo", todoSchema);

export { Todo, ITodo };
