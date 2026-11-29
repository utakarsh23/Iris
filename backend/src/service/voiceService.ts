import config from "../config";
import { logger } from "../utils/logger";

const ELEVENLABS_STT_URL = "https://api.elevenlabs.io/v1/speech-to-text";

/**
 * Transcribe a short voice command with ElevenLabs Scribe.
 * `audio` is the raw recording from the menubar (webm/opus from MediaRecorder).
 */
export async function transcribeAudio(audio: Buffer, mimeType: string): Promise<string> {
    if (!config.elevenLabs.apiKey) {
        throw new Error("ELEVENLABS_API_KEY is not set on the backend");
    }

    const ext = mimeType.includes("ogg") ? "ogg" : mimeType.includes("mp4") ? "m4a" : mimeType.includes("wav") ? "wav" : "webm";
    const form = new FormData();
    form.append("model_id", config.elevenLabs.sttModel);
    form.append("file", new Blob([new Uint8Array(audio)], { type: mimeType }), `voice.${ext}`);
    // Voice commands are short; skip sound-event tags like "(laughter)"
    form.append("tag_audio_events", "false");

    const res = await fetch(ELEVENLABS_STT_URL, {
        method: "POST",
        headers: { "xi-api-key": config.elevenLabs.apiKey },
        body: form
    });

    if (!res.ok) {
        const detail = await res.text();
        logger.error(`ElevenLabs STT failed (${res.status}): ${detail.slice(0, 300)}`);
        throw new Error(`Transcription failed (${res.status})`);
    }

    const data = await res.json() as { text?: string };
    const text = (data.text || "").trim();
    logger.info(`Voice: transcribed ${audio.length} bytes → "${text.slice(0, 80)}"`);
    return text;
}

/**
 * Speak an Iris reply with ElevenLabs text-to-speech. Returns MP3 bytes.
 */
export async function synthesizeSpeech(text: string): Promise<Buffer> {
    const { apiKey, voiceId, ttsModel } = config.elevenLabs;
    if (!apiKey) throw new Error("ELEVENLABS_API_KEY is not set on the backend");
    if (!voiceId) throw new Error("ELEVENLABS_VOICE_ID is not set on the backend");

    const res = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`,
        {
            method: "POST",
            headers: { "xi-api-key": apiKey, "Content-Type": "application/json", Accept: "audio/mpeg" },
            body: JSON.stringify({ text, model_id: ttsModel })
        }
    );

    if (!res.ok) {
        const detail = await res.text();
        logger.error(`ElevenLabs TTS failed (${res.status}): ${detail.slice(0, 300)}`);
        const err: any = new Error(res.status === 402
            ? "This ElevenLabs voice needs a paid plan (free plans can only use voices you created)"
            : `Speech failed (${res.status})`);
        err.status = res.status;
        throw err;
    }
    return Buffer.from(await res.arrayBuffer());
}
