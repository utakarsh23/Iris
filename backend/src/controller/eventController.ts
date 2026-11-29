import { Event, IEvent } from "../model/eventsSchema";
import { updateEvent, deleteEvent, restoreEvent, getAllUpcomingEvents, eventsByDate, pastEvents, allEvents, searchEvents, eventsInRange } from "../service/eventService";
import { Request, Response } from 'express';
import { processWebhookEmails, triggerGoogleScript } from "../service/pipelineService";
import { dailyMailSummary, generateWithFallback } from "../service/aiService";
import { handleChatMessage } from "../service/chatService";
import { transcribeAudio, synthesizeSpeech } from "../service/voiceService";
import { captureEvents } from "../service/captureService";
import { DailySummary } from "../model/dailySummary";
import { openTodosToday } from "../service/todoService";
import { logger } from "../utils/logger";
import config from "../config";
import { todayKey, todayStart, nowMinutes } from "../utils/time";


async function changeEvent(req: Request, res: Response) {
    try {
        const { eventId } = req.params as { eventId: string };
        if (!eventId) {
            return res.status(400).json({ message: "Event ID is required" });
        }
        const event = req.body as IEvent;
        if (!event) {
            return res.status(400).json({ message: "Event is required" });
        }
        const updatedEvent = await updateEvent(eventId, event);
        logger.info(`Event updated successfully: ${eventId}`);
        return res.status(200).json({ message: "Event updated successfully", event: updatedEvent });
    } catch (error) {
        logger.error("Error updating event", error);
        return res.status(500).json({ message: "Error updating event" });
    }
}

async function removeEvent(req: Request, res: Response) {
    try {
        const { eventId } = req.params as { eventId: string };
        if (!eventId) {
            return res.status(400).json({ message: "Event ID is required" });
        }
        const updatedEvent = await deleteEvent(eventId);
        logger.info(`Event deleted successfully: ${eventId}`);
        return res.status(200).json({ message: "Event deleted successfully", event: updatedEvent });
    } catch (error) {
        logger.error("Error deleting event", error);
        return res.status(500).json({ message: "Error deleting event" });
    }
}

async function getUpcomingEvents(req: Request, res: Response) {
    try {
        const events = await getAllUpcomingEvents(res.locals.tz);
        return res.status(200).json({ message: "Events fetched successfully", events });
    } catch (error) {
        logger.error("Error fetching upcoming events", error);
        return res.status(500).json({ message: "Error fetching events" });
    }
}

async function getEventsByDate(req: Request, res: Response) {
    try {
        const { date } = req.params as { date: string };
        if (!date) {
            return res.status(400).json({ message: "Date is required" });
        }
        const events = await eventsByDate(date);
        return res.status(200).json({ message: "Events fetched successfully", events });
    } catch (error) {
        logger.error("Error fetching events by date", error);
        return res.status(500).json({ message: "Error fetching events" });
    }
}

async function getPastEvents(req: Request, res: Response) {
    try {
        let days = 5;
        if (req.params.days) {
            days = Number(req.params.days);
        }
        const events = await pastEvents(days, res.locals.tz);
        return res.status(200).json({ message: "Events fetched successfully", events });
    } catch (error) {
        logger.error("Error fetching past events", error);
        return res.status(500).json({ message: "Error fetching events" });
    }
}

async function getAllEvents(req: Request, res: Response) {
    try {
        const events = await allEvents(res.locals.tz);
        return res.status(200).json({ message: "Events fetched successfully", events });
    } catch (error) {
        logger.error("Error fetching all events", error);
        return res.status(500).json({ message: "Error fetching events" });
    }
}

async function loadNewEvents(req: Request, res: Response) {
    try {
        await triggerGoogleScript();
        return res.status(200).json({ message: "Trigger sent to Google Apps Script successfully" });
    } catch (error) {
        logger.error("Error triggering events via Google Script fetch", error);
        return res.status(500).json({ message: "Error triggering Google Script fetch" });
    }
}

async function loadNewEventsWebhook(req: Request, res: Response) {
    try {
        const emails = req.body;
        if (!Array.isArray(emails) || emails.length === 0) {
            return res.status(400).json({ message: "Invalid email payload" });
        }

        const events = await processWebhookEmails(emails);
        logger.info("Webhook processed successfully");

        return res.status(200).json({ message: "Webhook events processed successfully", events });
    } catch (error) {
        logger.error("Error processing webhook", error);
        return res.status(500).json({ message: "Error processing webhook" });
    }
}

async function search(req: Request, res: Response) {
    try {
        const q = req.query.q as string;
        if (!q || q.trim().length === 0) {
            return res.status(400).json({ message: "Search query is required" });
        }
        const events = await searchEvents(q.trim()) as IEvent[];
        logger.info(`Conducted search for query: "${q.trim()}" | Found: ${events.length} results`);
        return res.status(200).json({ message: "Search results", events });
    } catch (error) {
        logger.error("Error searching events", error);
        return res.status(500).json({ message: "Error searching events" });
    }
}

async function getDailySummary(req: Request, res: Response) {
    try {
        const tz: string = res.locals.tz;
        const day = todayStart(tz);
        const key = todayKey(tz);

        // What's still left today (done/cancelled tasks shouldn't be in the brief)
        const events = (await getAllUpcomingEvents(tz) || []) as IEvent[];
        const remaining = events.filter((e: IEvent) =>
            new Date(e.date).toISOString().slice(0, 10) === key &&
            !["completed", "cancelled"].includes(e.eventStatus));

        const todos = await openTodosToday(tz);

        // Rewrite the brief only when today's tasks (and top to-dos) changed since it was written
        const fingerprint = [
            ...remaining.map(e => `${e._id}:${e.eventStatus}:${e.time}`),
            ...todos.filter(t => ["ultra-high", "high"].includes(t.effectivePriority)).slice(0, 3)
                .map(t => `todo:${t._id}:${t.effectivePriority}:${t.time}`)
        ].sort().join("|");
        const existing = await DailySummary.findOne({ date: day });
        if (existing && existing.fingerprint === fingerprint) {
            return res.status(200).json({ summary: existing.summary });
        }

        const summary = await dailyMailSummary(remaining, day, fingerprint, todos);
        return res.status(200).json({ summary });
    } catch (error) {
        logger.error("Error getting daily summary", error);
        return res.status(500).json({ message: "Error getting daily summary" });
    }
}

async function chat(req: Request, res: Response) {
    try {
        const { message, now, timeZone, history } = req.body || {};
        if (typeof message !== "string" || message.trim().length === 0) {
            return res.status(400).json({ message: "Message is required" });
        }
        if (message.length > 500) {
            return res.status(400).json({ message: "Message is too long" });
        }
        const result = await handleChatMessage({
            message: message.trim(),
            now,
            timeZone: timeZone || res.locals.tz,
            history: Array.isArray(history) ? history : []
        });
        return res.status(200).json(result);
    } catch (error) {
        logger.error("Error handling chat message", error);
        return res.status(500).json({ message: "Iris couldn't process that right now" });
    }
}

/** "4:00 PM" from "16:00" */
function spokenTime(hhmm: string): string {
    const [h, m] = hhmm.split(":").map(Number);
    return `${h % 12 || 12}${m ? ":" + String(m).padStart(2, "0") : ""} ${h >= 12 ? "PM" : "AM"}`;
}

/**
 * Ready-to-speak briefing for Siri Shortcuts / automations: the day's summary plus what's next.
 * GET /event/brief → { text }
 */
/**
 * POST /event/capture — share sheet / screenshots. Accepts:
 *  - raw image/*, application/pdf or text/* body (iOS Shortcuts "File" body), or
 *  - JSON { text?, image? (base64), mimeType? }
 * Returns { reply, events } — `reply` is ready to speak or show.
 */
async function capture(req: Request, res: Response) {
    try {
        const tz: string = res.locals.tz;
        const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
        let text: string | undefined;
        let file: { data: Buffer; mimeType: string } | undefined;

        if (Buffer.isBuffer(req.body) && req.body.length) {
            if (type.startsWith("text/")) text = req.body.toString("utf8");
            else file = { data: req.body, mimeType: type || "image/jpeg" };
        } else if (req.body && typeof req.body === "object") {
            if (typeof req.body.text === "string") text = req.body.text;
            if (typeof req.body.image === "string" && req.body.image.length) {
                file = { data: Buffer.from(req.body.image.replace(/^data:[^,]+,/, ""), "base64"), mimeType: req.body.mimeType || "image/jpeg" };
            }
        }
        if (!text && !file) {
            return res.status(400).json({ reply: "Share a screenshot, photo, PDF or some text.", events: [] });
        }
        const result = await captureEvents({ text, file, timeZone: tz });
        return res.status(200).json(result);
    } catch (error) {
        logger.error("Error capturing events", error);
        return res.status(500).json({ reply: "Sorry, I couldn't read that one. Try again in a moment.", events: [] });
    }
}

/**
 * GET /event/wrapup — evening wrap-up for "Hey Siri, how did today go?"
 * What got done, what slipped, and what's first tomorrow. Returns { text, slipped }.
 */
async function getWrapUp(req: Request, res: Response) {
    try {
        const tz: string = res.locals.tz;
        const key = todayKey(tz);
        const nowMin = nowMinutes(tz);
        const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
        const clean = (t: string) => t.replace(/^[^:]{1,20}:/, "").trim();
        const dayOf = (e: IEvent) => new Date(e.date).toISOString().slice(0, 10);

        const upcoming = (await getAllUpcomingEvents(tz) || []) as IEvent[];
        const today = upcoming.filter(e => dayOf(e) === key && e.eventStatus !== "cancelled");
        const done = today.filter(e => e.eventStatus === "completed");
        // slipped = still pending and its time has passed (all-day items count as slipped in the evening)
        const slipped = today.filter(e => e.eventStatus !== "completed" &&
            (e.time === "00:00" ? nowMin >= 18 * 60 : toMin(e.time) + (e.duration || 60) <= nowMin));
        const stillAhead = today.filter(e => e.eventStatus !== "completed" && !slipped.includes(e));
        const tomorrow = new Date(`${key}T00:00:00Z`); tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
        const tKey = tomorrow.toISOString().slice(0, 10);
        const firstTomorrow = upcoming
            .filter(e => dayOf(e) === tKey && e.eventStatus !== "cancelled")
            .sort((a, b) => (a.time === "00:00" ? 1 : 0) - (b.time === "00:00" ? 1 : 0) || a.time.localeCompare(b.time))[0];

        const facts = [
            `Done today (${done.length}): ${done.map(e => clean(e.title)).join(", ") || "none"}`,
            `Slipped / not done (${slipped.length}): ${slipped.map(e => clean(e.title)).join(", ") || "none"}`,
            `Still ahead tonight: ${stillAhead.map(e => clean(e.title)).join(", ") || "none"}`,
            `First thing tomorrow: ${firstTomorrow ? clean(firstTomorrow.title) + (firstTomorrow.time !== "00:00" ? " at " + spokenTime(firstTomorrow.time) : " (all day)") : "nothing scheduled"}`
        ].join("\n");

        let text: string;
        try {
            text = (await generateWithFallback(
                `You are Iris, a warm personal assistant. Give the user a spoken evening wrap-up in 2-3 short sentences (max 50 words), like a friend: celebrate what got done, gently mention what slipped, and say what's first tomorrow. If things slipped, end with: "Want me to move them to tomorrow? Just ask your calendar." No lists, no emoji.\n\n${facts}`,
                { fast: true, temperature: 0.6, timeoutMs: 10000 })).trim();
        } catch {
            text = `You finished ${done.length} of ${today.length} things today.` +
                (slipped.length ? ` ${slipped.map(e => clean(e.title)).join(", ")} slipped.` : "") +
                (firstTomorrow ? ` First tomorrow: ${clean(firstTomorrow.title)}.` : "");
        }
        return res.status(200).json({ text, slipped: slipped.map(e => ({ _id: e._id, title: e.title })) });
    } catch (error) {
        logger.error("Error building wrap-up", error);
        return res.status(500).json({ text: "Sorry, I couldn't put your day together right now." });
    }
}

async function getBrief(req: Request, res: Response) {
    try {
        const tz: string = res.locals.tz;
        const key = todayKey(tz);
        const nowMin = nowMinutes(tz);
        const events = (await getAllUpcomingEvents(tz) || []) as IEvent[];
        const open = events.filter(e => !["completed", "cancelled", "missed"].includes(e.eventStatus));
        const today = open.filter(e => new Date(e.date).toISOString().slice(0, 10) === key);

        const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
        const next = open
            .filter(e => e.time && e.time !== "00:00")
            .filter(e => new Date(e.date).toISOString().slice(0, 10) > key || toMin(e.time) >= nowMin)
            .sort((a, b) => (new Date(a.date).getTime() - new Date(b.date).getTime()) || a.time.localeCompare(b.time))[0];

        const hour = Math.floor(nowMin / 60);
        const greeting = hour < 12 ? "Good morning." : hour < 17 ? "Good afternoon." : "Good evening.";
        const clean = (t: string) => t.replace(/^[^:]{1,20}:/, "").trim();

        const todos = await openTodosToday(tz);
        let text = greeting;
        if (today.length === 0 && !todos.some(t => ["ultra-high", "high"].includes(t.effectivePriority))) {
            text += " Nothing left on your plate today.";
        } else {
            const fingerprintless = await dailyMailSummary(today, todayStart(tz),
                [...today.map(e => `${e._id}:${e.eventStatus}:${e.time}`),
                 ...todos.filter(t => ["ultra-high", "high"].includes(t.effectivePriority)).slice(0, 3)
                     .map(t => `todo:${t._id}:${t.effectivePriority}:${t.time}`)].sort().join("|"), todos);
            text += " " + fingerprintless;
        }
        if (next) {
            const isToday = new Date(next.date).toISOString().slice(0, 10) === key;
            text += ` Next up: ${clean(next.title)}, ${isToday ? "today" : "on " + new Date(next.date).toLocaleDateString("en-IN", { weekday: "long", timeZone: "UTC" })} at ${spokenTime(next.time)}.`;
        }
        return res.status(200).json({ text });
    } catch (error) {
        logger.error("Error building brief", error);
        return res.status(500).json({ text: "Sorry, I couldn't get your schedule right now." });
    }
}

async function undeleteEvent(req: Request, res: Response) {
    try {
        const { eventId } = req.params as { eventId: string };
        const event = await restoreEvent(eventId);
        return res.status(200).json({ message: "Event restored", event });
    } catch (error) {
        logger.error("Error restoring event", error);
        return res.status(500).json({ message: "Error restoring event" });
    }
}

async function getEventsInRange(req: Request, res: Response) {
    try {
        const { from, to } = req.query as { from?: string; to?: string };
        const isDay = (v?: string) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
        if (!isDay(from) || !isDay(to)) {
            return res.status(400).json({ message: "from and to must be YYYY-MM-DD" });
        }
        const events = await eventsInRange(from!, to!);
        return res.status(200).json({ message: "Events fetched successfully", events });
    } catch (error) {
        logger.error("Error fetching events in range", error);
        return res.status(500).json({ message: "Error fetching events" });
    }
}

async function transcribe(req: Request, res: Response) {
    try {
        const audio = req.body;
        if (!Buffer.isBuffer(audio) || audio.length === 0) {
            return res.status(400).json({ message: "Audio body is required" });
        }
        const text = await transcribeAudio(audio, req.headers["content-type"] || "audio/webm");
        return res.status(200).json({ text });
    } catch (error: any) {
        logger.error("Error transcribing audio", error);
        return res.status(500).json({ message: error?.message || "Couldn't transcribe audio" });
    }
}

async function speak(req: Request, res: Response) {
    try {
        const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
        if (!text) {
            return res.status(400).json({ message: "Text is required" });
        }
        if (text.length > 400) {
            return res.status(400).json({ message: "Text is too long" });
        }
        const { audio, contentType, provider } = await synthesizeSpeech(text);
        res.setHeader("Content-Type", contentType);
        res.setHeader("Content-Length", audio.length);
        res.setHeader("X-Voice-Provider", provider);
        return res.status(200).send(audio);
    } catch (error: any) {
        logger.error("Error synthesizing speech", error);
        // 402 = voice/plan not allowed; the app falls back to the Mac's own voice
        const status = error?.status === 402 ? 402 : 500;
        return res.status(status).json({ message: error?.message || "Couldn't generate speech", fallback: status === 402 });
    }
}

export { getWrapUp, capture, getBrief, undeleteEvent, speak, transcribe, getEventsInRange, chat, changeEvent, removeEvent, getUpcomingEvents, getEventsByDate, getPastEvents, getAllEvents, loadNewEvents, loadNewEventsWebhook, search, getDailySummary };