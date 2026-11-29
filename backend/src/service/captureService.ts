import { generateWithFallback } from "./aiService";
import { saveEvents } from "./eventService";
import { generateEventHash } from "./hashingService";
import { todayKey } from "../utils/time";
import { logger } from "../utils/logger";

// Turn anything shared from the phone (screenshot, photo of a poster, PDF, copied text, link)
// into calendar entries with as much detail as the source has.

const CAPTURE_SENDER = "Iris Capture <capture@iris.local>";
const TYPES = ["ASSIGNMENT", "EVENT", "INTERVIEW", "EXAM", "MEETING", "WEBINAR", "WORKSHOP", "SUBMISSION", "FORM", "HACKATHON", "BLOCK", "OTHER"];
const PRIORITIES = ["ultra-high", "high", "medium", "low"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface CaptureInput {
    text?: string;
    file?: { data: Buffer; mimeType: string };
    timeZone: string;
}

export interface CaptureResult {
    reply: string;
    events: any[];
}

function spokenDay(date: string, tz: string): string {
    const today = todayKey(tz);
    const tomorrow = new Date(`${today}T00:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    if (date === today) return "today";
    if (date === tomorrow.toISOString().slice(0, 10)) return "tomorrow";
    return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" });
}

function spokenTime(hhmm: string): string {
    const [h, m] = hhmm.split(":").map(Number);
    return `${h % 12 || 12}${m ? ":" + String(m).padStart(2, "0") : ""} ${h >= 12 ? "PM" : "AM"}`;
}

/** Read the shared item and return normalised events (no saving) */
export async function extractEvents(input: CaptureInput): Promise<any[]> {
    const now = new Intl.DateTimeFormat("en-CA", {
        timeZone: input.timeZone, weekday: "long", year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hour12: false
    }).format(new Date());

    const instruction = `You extract calendar events from whatever the user shared: a screenshot (WhatsApp, email, Instagram, a website), a photo of a poster or notice board, a PDF, or plain text.
Current local date-time: ${now} (${input.timeZone}). Resolve relative dates ("this Friday", "tomorrow", "next week") against it. If a year is missing, use the next upcoming occurrence.

Extract EVERY distinct event, deadline or appointment with a concrete date. Capture as much detail as the source shows:
- name: short proper name, 2-6 words, no dates, no "Join"/"Attend" filler
- description: one or two lines a busy person needs: what it is, what to bring or do, who's organising, cost, dress code, eligibility (only what's actually shown)
- eventType: one of ${TYPES.join(", ")}
- date "YYYY-MM-DD"; time "HH:MM" 24h local ("00:00" if none shown); duration in minutes (from end time if shown, else 60; all-day → 0)
- location: venue / address / "Online" (empty if none)
- link: registration, meeting (Zoom/Meet/Teams) or info URL exactly as shown (empty if none)
- deadline: if there's a separate registration/RSVP deadline, add it as its own event with eventType "FORM" and name "Register: <event name>"
- priority: "high" for exams, interviews, hard deadlines; "medium" for most events; "low" for optional/promotional

Ignore ads, unrelated UI text and anything without a date. If nothing qualifies, return an empty list.
Return ONLY JSON: {"events":[{"name","description","eventType","date","time","duration","location","link","priority"}]}`;

    const parts: any[] = [];
    if (input.file) parts.push({ inlineData: { mimeType: input.file.mimeType, data: input.file.data.toString("base64") } });
    if (input.text) parts.push({ text: `Shared text:\n${input.text.slice(0, 8000)}` });
    parts.push({ text: instruction });

    const raw = await generateWithFallback(parts, { json: true, temperature: 0.1, timeoutMs: 30000 });
    let found: any[] = [];
    try {
        const parsed = JSON.parse(raw.trim().replace(/^```json|```$/g, ""));
        found = Array.isArray(parsed) ? parsed : (parsed.events || []);
    } catch {
        logger.warn(`Capture: unparseable model output: ${raw.slice(0, 200)}`);
    }

    const events = found
        .filter(e => DATE_RE.test(e?.date))
        .map(e => {
            const eventType = TYPES.includes(String(e.eventType).toUpperCase()) ? String(e.eventType).toUpperCase() : "EVENT";
            const label = eventType.charAt(0) + eventType.slice(1).toLowerCase();
            // drop a leading type label ("Event:") but keep meaningful ones like "Register:"
            const typePrefix = new RegExp(`^(${TYPES.join("|")})\\s*:`, "i");
            const name = String(e.name || "Untitled").replace(typePrefix, "").trim() || "Untitled";
            const title = `${label}:${name}`;
            const time = TIME_RE.test(e.time) ? e.time : "00:00";
            const details = [
                String(e.description || "").trim(),
                e.location ? `📍 ${String(e.location).trim()}` : "",
                e.link ? `🔗 ${String(e.link).trim()}` : ""
            ].filter(Boolean).join("\n");
            const duration = Number(e.duration);
            return {
                title,
                description: details.slice(0, 600) || name,
                eventType,
                date: e.date,
                time,
                ...(duration > 0 ? { duration: Math.min(Math.round(duration), 24 * 60) } : {}),
                priority: PRIORITIES.includes(e.priority) ? e.priority : "medium",
                eventStatus: "pending",
                senderEmail: CAPTURE_SENDER,
                emailUrl: /^https?:\/\//.test(String(e.link || "")) ? String(e.link).trim() : "",
                eventHash: generateEventHash(`${title}|${e.date}`, eventType, CAPTURE_SENDER),
                source: "email" // goes through the same de-duplication as mail, so a later email won't double it
            };
        });

    return events;
}

export async function captureEvents(input: CaptureInput): Promise<CaptureResult> {
    const events = await extractEvents(input);
    if (events.length === 0) {
        return { reply: "I couldn't find a date or event in that. Try a clearer screenshot or include the date.", events: [] };
    }

    await saveEvents(events);
    logger.info(`Capture: saved ${events.length} event(s) from ${input.file ? input.file.mimeType : "text"}`);

    const first = events[0];
    const when = `${spokenDay(first.date, input.timeZone)}${first.time !== "00:00" ? " at " + spokenTime(first.time) : ""}`;
    const name = first.title.replace(/^[^:]+:/, "");
    const reply = events.length === 1
        ? `Added ${name}, ${when}.`
        : `Added ${events.length} things. First up is ${name}, ${when}.`;
    return { reply, events };
}
