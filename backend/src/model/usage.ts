import mongoose from "mongoose";

/** Per-day counters for paid voice usage, so a daily budget survives restarts */
interface IUsage {
    day: string;        // YYYY-MM-DD (UTC)
    ttsChars: number;   // characters sent to ElevenLabs text-to-speech
}

const usageSchema = new mongoose.Schema<IUsage>({
    day: { type: String, required: true, unique: true },
    ttsChars: { type: Number, default: 0 }
});

const Usage = mongoose.model<IUsage>("Usage", usageSchema);

export { Usage, IUsage };
