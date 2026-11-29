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
    geminiModel: process.env.GEMINI_MODEL!,
    googleScriptUrl: process.env.GOOGLE_SCRIPT_URL!,
    calendarToken: process.env.CALENDAR_TOKEN || "",
    elevenLabs: {
        apiKey: process.env.ELEVENLABS_API_KEY || "",
        sttModel: process.env.ELEVENLABS_STT_MODEL || "scribe_v1",
        ttsModel: process.env.ELEVENLABS_TTS_MODEL || "eleven_v4",
        voiceId: process.env.ELEVENLABS_VOICE_ID || "",
    },
};

export default config;