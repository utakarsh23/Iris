import { Event, IEvent } from "../model/eventsSchema";
import { updateEvent, deleteEvent, restoreEvent, getAllUpcomingEvents, eventsByDate, pastEvents, allEvents, searchEvents, eventsInRange } from "../service/eventService";
import { Request, Response } from 'express';
import { processWebhookEmails, triggerGoogleScript } from "../service/pipelineService";
import { dailyMailSummary } from "../service/aiService";
import { handleChatMessage } from "../service/chatService";
import { transcribeAudio, synthesizeSpeech } from "../service/voiceService";
import { DailySummary } from "../model/dailySummary";
import { logger } from "../utils/logger";
import config from "../config";
import { todayKey, todayStart } from "../utils/time";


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

        // Rewrite the brief only when today's tasks changed since it was written
        const fingerprint = remaining
            .map(e => `${e._id}:${e.eventStatus}:${e.time}`)
            .sort().join("|");
        const existing = await DailySummary.findOne({ date: day });
        if (existing && existing.fingerprint === fingerprint) {
            return res.status(200).json({ summary: existing.summary });
        }

        const summary = await dailyMailSummary(remaining, day, fingerprint);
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

export { undeleteEvent, speak, transcribe, getEventsInRange, chat, changeEvent, removeEvent, getUpcomingEvents, getEventsByDate, getPastEvents, getAllEvents, loadNewEvents, loadNewEventsWebhook, search, getDailySummary };