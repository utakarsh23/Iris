import config from "../config";
import { logger } from "../utils/logger";
import { generateWithFallback } from "./aiService";
import { Usage } from "../model/usage";

// Cost model: Gemini (free quota) does the work wherever it can. ElevenLabs credits are spent
// only on the Iris voice, and only up to a daily character budget.

// ─── Speech to text ────────────────────────────────────────────────────

async function transcribeWithGemini(audio: Buffer, mimeType: string): Promise<string> {
    const text = await generateWithFallback([
        { inlineData: { mimeType, data: audio.toString("base64") } },
        { text: "Transcribe this audio exactly. Return only the spoken words, nothing else. If there is no clear speech, return an empty string." }
    ], { temperature: 0, fast: true, timeoutMs: 10000 });
    return (text || "").trim().replace(/^["“]|["”]$/g, "");
}

async function transcribeWithElevenLabs(audio: Buffer, mimeType: string): Promise<string> {
    if (!config.elevenLabs.apiKey) throw new Error("ELEVENLABS_API_KEY is not set on the backend");
    const form = new FormData();
    form.append("model_id", config.elevenLabs.sttModel);
    form.append("file", new Blob([new Uint8Array(audio)], { type: mimeType }), "voice.webm");
    form.append("tag_audio_events", "false");

    const res = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
        method: "POST",
        headers: { "xi-api-key": config.elevenLabs.apiKey },
        body: form
    });
    if (!res.ok) {
        logger.error(`ElevenLabs STT failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
        throw new Error(`Transcription failed (${res.status})`);
    }
    const data = await res.json() as { text?: string };
    return (data.text || "").trim();
}

/** Transcribe a short voice command. `audio` is webm/opus from the menubar's MediaRecorder. */
export async function transcribeAudio(audio: Buffer, mimeType: string): Promise<string> {
    const baseType = mimeType.split(";")[0].trim() || "audio/webm";
    const order = config.sttProvider === "elevenlabs" ? ["elevenlabs", "gemini"] : ["gemini", "elevenlabs"];
    let lastError: any;
    for (const provider of order) {
        try {
            const text = provider === "gemini"
                ? await transcribeWithGemini(audio, baseType)
                : await transcribeWithElevenLabs(audio, baseType);
            logger.info(`Voice: ${provider} transcribed ${audio.length} bytes → "${text.slice(0, 80)}"`);
            return text;
        } catch (error) {
            lastError = error;
            logger.warn(`Voice: ${provider} transcription failed, trying next`);
        }
    }
    throw lastError;
}

// ─── Text to speech ────────────────────────────────────────────────────

export interface SpeechResult {
    audio: Buffer;
    contentType: string;
    provider: "elevenlabs" | "gemini";
}

function today(): string {
    return new Date().toISOString().slice(0, 10);
}

/** Reserve characters from today's ElevenLabs budget. Returns false when it would go over. */
async function reserveElevenLabsChars(chars: number): Promise<boolean> {
    const budget = config.elevenLabs.dailyChars;
    if (budget <= 0) return false;
    const usage = await Usage.findOneAndUpdate(
        { day: today() }, { $inc: { ttsChars: chars } }, { upsert: true, new: true }
    );
    if (usage.ttsChars > budget) {
        await Usage.updateOne({ day: today() }, { $inc: { ttsChars: -chars } });
        return false;
    }
    return true;
}

async function speakWithElevenLabs(text: string): Promise<Buffer> {
    const { apiKey, voiceId, ttsModel } = config.elevenLabs;
    const res = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_22050_32`,
        {
            method: "POST",
            headers: { "xi-api-key": apiKey, "Content-Type": "application/json", Accept: "audio/mpeg" },
            body: JSON.stringify({ text, model_id: ttsModel })
        }
    );
    if (!res.ok) {
        logger.error(`ElevenLabs TTS failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
        throw new Error(`ElevenLabs speech failed (${res.status})`);
    }
    return Buffer.from(await res.arrayBuffer());
}

/** Wrap raw 16-bit mono PCM in a WAV header so browsers can play it */
function pcmToWav(pcm: Buffer, sampleRate: number): Buffer {
    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + pcm.length, 4);
    header.write("WAVEfmt ", 8);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36);
    header.writeUInt32LE(pcm.length, 40);
    return Buffer.concat([header, pcm]);
}

async function speakWithGemini(text: string): Promise<Buffer> {
    let lastError: any;
    for (const model of config.geminiTtsModels) {
        try {
            const res = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${config.geminiApiKey}`,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    signal: AbortSignal.timeout(15000),
                    body: JSON.stringify({
                        contents: [{ parts: [{ text }] }], // plain text only: style instructions get read aloud
                        generationConfig: {
                            responseModalities: ["AUDIO"],
                            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: config.geminiTtsVoice } } }
                        }
                    })
                }
            );
            if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 120)}`);
            const data: any = await res.json();
            const part = data?.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData)?.inlineData;
            if (!part?.data) throw new Error("no audio in response");
            const bytes = Buffer.from(part.data, "base64");
            if (/wav/i.test(part.mimeType)) return bytes;
            const rate = Number(/rate=(\d+)/.exec(part.mimeType)?.[1]) || 24000;
            return pcmToWav(bytes, rate);
        } catch (error: any) {
            lastError = error;
            logger.warn(`Gemini TTS: ${model} failed (${String(error?.message).slice(0, 140)})`);
        }
    }
    throw lastError || new Error("No Gemini TTS models configured");
}

async function tryElevenLabs(text: string): Promise<SpeechResult | null> {
    const { apiKey, voiceId } = config.elevenLabs;
    if (!apiKey || !voiceId || !(await reserveElevenLabsChars(text.length))) return null;
    try {
        const audio = await speakWithElevenLabs(text);
        logger.info(`Voice: ElevenLabs spoke ${text.length} chars`);
        return { audio, contentType: "audio/mpeg", provider: "elevenlabs" };
    } catch (error) {
        // refund the reservation: nothing was generated
        await Usage.updateOne({ day: today() }, { $inc: { ttsChars: -text.length } });
        return null;
    }
}

async function tryGemini(text: string): Promise<SpeechResult | null> {
    try {
        const audio = await speakWithGemini(text);
        logger.info(`Voice: Gemini spoke ${text.length} chars`);
        return { audio, contentType: "audio/wav", provider: "gemini" };
    } catch {
        return null;
    }
}

/**
 * Speak an Iris reply. Default order: ElevenLabs (the Iris voice, within the daily budget) →
 * Gemini voice (free) → 402, which tells the app to use the Mac's own voice. TTS_PROVIDER=gemini
 * flips the first two.
 */
export async function synthesizeSpeech(text: string): Promise<SpeechResult> {
    const order = config.ttsProvider === "elevenlabs" ? [tryElevenLabs, tryGemini] : [tryGemini, tryElevenLabs];
    for (const attempt of order) {
        const result = await attempt(text);
        if (result) return result;
    }
    const err: any = new Error("No voice provider available");
    err.status = 402;
    throw err;
}
