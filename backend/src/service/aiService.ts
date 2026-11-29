import { GoogleGenerativeAI } from '@google/generative-ai';
import config from "../config";
import { generateEventHash } from "./hashingService";
import { IEvent } from "../model/eventsSchema";
import { IDailySummary, DailySummary } from "../model/dailySummary";
import { logger } from "../utils/logger";

const genAI = new GoogleGenerativeAI(config.geminiApiKey);

type ThinkLevel = "minimal" | "low" | "medium";

/** Thinking settings differ by generation: 2.5 takes a budget, 3.x takes a level, aliases take neither */
function thinkingFor(model: string, level?: ThinkLevel): any {
    if (!level) return undefined;
    if (/-latest$/.test(model)) return undefined;
    if (/^gemini-2\.5/.test(model)) return { thinkingBudget: { minimal: 0, low: 1024, medium: 4096 }[level] };
    return { thinkingLevel: level };
}

interface GenerateOptions {
    json?: boolean;
    temperature?: number;
    fast?: boolean;       // minimal thinking: for quick phrasing jobs
    thinking?: ThinkLevel; // overrides `fast` when set
    timeoutMs?: number;   // per model attempt
}

/**
 * Run a prompt through config.geminiModels in order. Any failure (429 quota, 503 overload,
 * timeout, bad request) moves straight on to the next model, so one exhausted model never
 * blocks Iris. Throws only if every model fails.
 */
async function generateWithFallback(prompt: string | any[], opts: GenerateOptions = {}): Promise<string> {
    // `prompt` may be plain text or an array of parts (e.g. audio + instruction)
    const parts = typeof prompt === "string" ? [{ text: prompt }] : prompt;
    const { json = false, temperature, fast = false, thinking, timeoutMs = 30000 } = opts;
    const level: ThinkLevel | undefined = thinking || (fast ? "minimal" : undefined);
    let lastError: any;
    for (const name of config.geminiModels) {
        const generationConfig: any = {};
        if (json) generationConfig.responseMimeType = "application/json";
        if (temperature !== undefined) generationConfig.temperature = temperature;
        const thinkingConfig = thinkingFor(name, level);
        if (thinkingConfig) generationConfig.thinkingConfig = thinkingConfig;

        const started = Date.now();
        try {
            const m = genAI.getGenerativeModel({ model: name });
            const result: any = await Promise.race([
                m.generateContent({ contents: [{ role: "user", parts }], generationConfig }),
                new Promise((_, reject) => setTimeout(() => reject(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs))
            ]);
            const text = result.response.text();
            logger.info(`Gemini: ${name} answered in ${Date.now() - started}ms`);
            return text;
        } catch (error: any) {
            lastError = error;
            logger.warn(`Gemini: ${name} failed after ${Date.now() - started}ms (${String(error?.message).slice(0, 140)})`);
        }
    }
    throw lastError || new Error("No Gemini models configured");
}



/** Calendar events plus to-dos (things asked of you with no meeting to attend) found in emails */
async function summarizeEmails(emails: any[]): Promise<{ events: any[]; todos: any[] }> {
    if (!emails || emails.length === 0) return { events: [], todos: [] };

    const emailsContext = emails.map((e, index) =>
        `EmailIndex: ${index}\nFrom: ${e.from}\nSubject: ${e.subject}\nDate: ${e.date}\nBody: ${e.body.substring(0, 500)}\n---`
    ).join('\n');

    const currentDate = new Date().toISOString();
    const prompt = `
    You are a personal schedule extraction engine. Your ONLY job is to identify emails that contain a specific, time-bound action the recipient must take or attend.

    EXTRACT an event ONLY if the email contains ALL of the following:
    - A specific date or deadline (explicit or clearly implied, e.g., "by Friday", "April 20th", "tomorrow 3 PM")
    - A concrete action the recipient must perform (submit, attend, join, appear, complete, present, etc.)
    - The email contains meetings schedule, interviews, assignments, exams, hackathons, workshops, submissions, forms, events, etc. 

    AUTOMATICALLY SKIP any email that is:
    - Mass-sent (newsletters, digests, marketing, notifications from platforms)
    - Informational with no personal action required
    - Social media notifications (Reddit, Twitter, LinkedIn, etc.)
    - Promotional or transactional (order confirmations, receipts, subscriptions)
    - Blog posts, product updates, or community roundups
    
    A good test: "Would the recipient miss something or face a consequence if they ignored this email?" If NO, skip it.

    PRIORITY RULES (assign based on consequence of missing it):
    - "ultra-high": Academic evaluations, graded submissions, or anything where missing it directly impacts academic/professional standing
    - "high": Professional screening rounds, career-related calls, or time-sensitive opportunities with hard deadlines
    - "medium": Scheduled group activities, collaborative sessions, or non-critical but time-bound commitments
    - "low": Informational gatherings, optional workshops, or low-stakes participation events

    STRICT TITLE FORMATTING (CRITICAL FOR DEDUPLICATION):
    - Title MUST follow this exact pattern: "EventType:Core Event Name"
    - EventType must be one of: Webinar, Assignment, Exam, Interview, Meeting, Hackathon, Workshop, Submission, Form, Event
    - Core Event Name must be the shortest unique identifier for the event, using ONLY proper nouns and key terms
    - Examples: "Webinar:Build a Startup with AI", "Exam:FLAT IA 1 & 2", "Assignment:Re-Tutorial Home", "Submission:Solution Challenge Prototype", "Form:Pending Exposure MNCC Course", "Hackathon:ETHGlobal Open Agents"
    - NEVER add filler words like "Join", "Attend", "Submit your", years, or dates into the title
    - The SAME event from the SAME sender MUST ALWAYS produce the EXACT SAME title string

    The current date and time is: ${currentDate}. Use this to determine if an event is already missed.

    TO-DOS (a second, separate list):
    - A personal email that asks the recipient to DO something with NO meeting or session to attend and NO exact date/time slot
      (e.g. "please send your documents", "reply with your availability", "complete your KYC", "pay the pending fee", "review the attached draft").
    - Never both: if it has a fixed date/deadline or something to attend, it is an event above, not a to-do.
    - The same mass-mail / promotional skip rules apply. Only real requests made to the recipient personally.
    - title: short, starts with a verb, no dates ("Send Internship Documents", "Reply To Priya About Availability").
    - date: when it should be done by if the email says roughly ("this week" → the coming Friday), else omit it.
    - priority: "high" if someone is waiting on it or it involves money/academics/jobs, "low" if optional, else "medium".

    Return ONLY raw JSON in this shape. No markdown, no explanation, no wrapping.
    If nothing is found, return exactly: {"events": [], "todos": []}

    Schema:
    {
    "events": [
      {
        "emailIndex": number, // MUST match the EmailIndex of the source email
        "title": "EventType:Core Event Name",
        "description": "One-line description of what the user needs to do",
        "eventType": "ASSIGNMENT" | "EVENT" | "INTERVIEW" | "EXAM" | "MEETING" | "WEBINAR" | "WORKSHOP" | "SUBMISSION" | "FORM" | "HACKATHON" | "OTHER",
        "date": "YYYY-MM-DD",
        "time": "HH:MM", // Use "00:00" if no specific time is mentioned
        "eventStatus": "pending" | "missed" | "cancelled" | "completed" | "rescheduled",
        "priority": "ultra-high" | "high" | "medium" | "low"
      }
    ],
    "todos": [
      { "emailIndex": number, "title": string, "notes": "one line: what exactly to do", "date": "YYYY-MM-DD", "priority": "high" | "medium" | "low" }
    ]
    }

    Emails:
    ${emailsContext}
    `;



    try {
        logger.info(`Sending ${emails.length} emails to Gemini AI for extraction`);
        const aiGenerateText = (await generateWithFallback(prompt, { json: true, timeoutMs: 45000 })) || "{}";

        const parsed = JSON.parse(aiGenerateText.trim().replace(/^```json|```$/g, ''));
        // older shape: a bare array of events
        const parsedEvents = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.events) ? parsed.events : [];
        const parsedTodos = !Array.isArray(parsed) && Array.isArray(parsed?.todos) ? parsed.todos : [];

        const todos = parsedTodos.map((t: any) => {
            const originalEmail = emails[t.emailIndex];
            return {
                title: t.title,
                notes: t.notes || "",
                date: t.date,
                priority: t.priority,
                senderEmail: originalEmail?.from || "Unknown",
                emailUrl: originalEmail?.url || "",
            };
        });

        // Merge AI extracted data with your deterministic, uncompromised data
        const events = parsedEvents.map((event: any) => {
            const originalEmail = emails[event.emailIndex];

            return {
                title: event.title,
                description: event.description,
                eventType: event.eventType,
                date: event.date,
                time: event.time,
                priority: event.priority,
                eventStatus: event.eventStatus,
                eventHash: generateEventHash(event.title, event.eventType, originalEmail?.from || "Unknown"),

                // GUARANTEED SAFE DATA directly from the email source
                senderEmail: originalEmail?.from || "Unknown",
                emailUrl: originalEmail?.url || "",
                // You can add more mapping here if needed (e.g. emailDate)
            };
        });
        return { events, todos };

    } catch (error) {
        logger.error("Error generating summary from Gemini", error);
        throw error;
    }
}

async function dailyMailSummary(events: any[], day: Date, fingerprint = "", todos: any[] = []): Promise<string> {
    try {
        const today = day;

        if ((!events || events.length === 0) && todos.length === 0) {
            const free = "Nothing left on your plate today. Enjoy the free time!";
            await DailySummary.findOneAndUpdate(
                { date: today },
                { summary: free, fingerprint },
                { upsert: true, new: true }
            );
            return free;
        }

        const context = (events || []).map(e =>
            `- ${e.title} (${e.priority} priority) at ${e.time || 'no time'}`
        ).join('\n') || '(nothing on the calendar)';
        // only the most important open to-dos (carried-over ones are already bumped up)
        const top = todos.filter(t => ['ultra-high', 'high'].includes(t.effectivePriority)).slice(0, 3);
        const todoContext = top.map(t =>
            `- ${t.title} (${t.effectivePriority}${t.carriedDays ? `, carried over ${t.carriedDays} day${t.carriedDays > 1 ? 's' : ''}` : ''}${t.time ? `, reminder at ${t.time}` : ''})`
        ).join('\n');

        const prompt = `You are Iris, a personal schedule assistant. Summarise what's still left of the user's day in ONE or TWO short casual sentences (20-40 words). Be friendly. Mention the most important task by its plain name (drop prefixes like "Form:" or "Event:").${top.length ? ' Also nudge them about the top to-do(s) below, by name; say gently if one keeps getting carried over.' : ''}\n\nToday's remaining tasks:\n${context}${top.length ? `\n\nImportant open to-dos:\n${todoContext}` : ''}`;

        logger.info("Generating daily AI briefing");
        const summary = (await generateWithFallback(prompt, { fast: true, timeoutMs: 15000 }))?.trim() || "Have a great day!";

        // Save to DB
        await DailySummary.findOneAndUpdate(
            { date: today },
            { summary, fingerprint },
            { upsert: true, new: true }
        );

        logger.info(`Daily briefing saved: ${summary}`);
        return summary;
    } catch (error) {
        logger.error("Error generating daily mail summary", error);
        return "Couldn't generate today's summary.";
    }
}

export { summarizeEmails, dailyMailSummary, generateWithFallback };