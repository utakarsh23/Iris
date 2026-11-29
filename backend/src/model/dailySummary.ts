import mongoose from "mongoose";
import { Document } from "mongoose";


interface IDailySummary extends Document {
    date: Date;
    summary: string;
    fingerprint?: string; // what today's tasks looked like when this was written
}

const dailySummarySchema = new mongoose.Schema<IDailySummary>({
    date: { type: Date, required: true, unique: true },
    summary: { type: String, required: true },
    fingerprint: { type: String, default: "" },
}, { timestamps: true });

const DailySummary = mongoose.model<IDailySummary>("DailySummary", dailySummarySchema);

export { DailySummary, IDailySummary };