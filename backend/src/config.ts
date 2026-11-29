import dotenv from 'dotenv';
dotenv.config();

const config = {
    mongodb: {
        uri: process.env.MONGODB_URI!,
        dbName: process.env.MONGODB_DB_NAME!,
    },
    port: parseInt(process.env.PORT || '9001', 10),
    nodeEnv: process.env.NODE_ENV || 'development',
    geminiApiKey: process.env.GEMINI_API_KEY!,
    imap: {
        user: process.env.IMAP_USER!,
        password: process.env.IMAP_PASSWORD!,
        host: process.env.IMAP_HOST!,
        port: parseInt(process.env.IMAP_PORT || '993', 10),
        tls: true,
        tlsOptions: {
            rejectUnauthorized: false
        }
    },
    // Tried in order; on quota/overload/timeout the next one is used.
    // High daily quota first (Flash Lite: 500/day), low-quota models last.
    geminiModels: (process.env.GEMINI_MODELS ||
        "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-flash-lite-latest,gemini-2.5-flash,gemini-3.6-flash")
        .split(",").map(m => m.trim()).filter(Boolean),
    // "gemini" (free) or "elevenlabs" first for speech-to-text; the other is the backup
    sttProvider: (process.env.STT_PROVIDER || "gemini").toLowerCase(),
    // "gemini" (free) or "elevenlabs" first for text-to-speech; the other is the backup
    ttsProvider: (process.env.TTS_PROVIDER || "elevenlabs").toLowerCase(),
    geminiTtsModels: (process.env.GEMINI_TTS_MODELS || "gemini-3.8-flash-lite-tts,gemini-3.8-flash-tts,gemini-2.5-flash-preview-tts")
        .split(",").map(m => m.trim()).filter(Boolean),
    geminiTtsVoice: process.env.GEMINI_TTS_VOICE || "Aoede",
    googleScriptUrl: process.env.GOOGLE_SCRIPT_URL!,
    calendarToken: process.env.CALENDAR_TOKEN || "",
    // Shared secret the menubar app sends as x-iris-key. Unset = open API (logged as a warning).
    apiKey: process.env.IRIS_API_KEY || "",
    // Used when a request doesn't say its time zone (cron jobs, old clients)
    defaultTimeZone: process.env.DEFAULT_TIMEZONE || "Asia/Kolkata",
    elevenLabs: {
        apiKey: process.env.ELEVENLABS_API_KEY || "",
        sttModel: process.env.ELEVENLABS_STT_MODEL || "scribe_v1",
        ttsModel: process.env.ELEVENLABS_TTS_MODEL || "eleven_flash_v2_5",
        // Characters per day ElevenLabs may speak (≈ credits). After that: Gemini voice. 0 = never use ElevenLabs.
        dailyChars: parseInt(process.env.ELEVENLABS_DAILY_CHARS || "800", 10),
        voiceId: process.env.ELEVENLABS_VOICE_ID || "",
    },
};

export default config;