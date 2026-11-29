import mongoose from "mongoose";
import { Event, IEvent } from "../model/eventsSchema";
import { generateEventHash } from "./hashingService";
import { generateWithFallback } from "./aiService";
import { triggerGoogleScript } from "./pipelineService";
import { todosForChat, createTodo, updateTodo, setTodoActive, decorate, TODO_PRIORITIES, TodoView } from "./todoService";
import { logger } from "../utils/logger";

// ─── Types ─────────────────────────────────────────────────────────────

export interface ChatTurn {
    role: "user" | "iris";
    text: string;
}

export interface ChatRequest {
    message: string;
    now?: string;       // client's current time (ISO)
    timeZone?: string;  // client's IANA zone, e.g. "Asia/Kolkata"
    history?: ChatTurn[];
}

export interface ChatResult {
    action: "create" | "cancel" | "complete" | "reschedule" | "list" | "sync" | "clarify"
        | "add_todo" | "update_todo" | "complete_todo" | "remove_todo" | "restore_todo";
    reply: string;
    event?: any;
    events?: any[];       // list results, or every entry a cancel/complete touched
    conflicts?: { id: string; title: string; time: string }[];
    todo?: any;           // the to-do / reminder a todo action touched
    todos?: any[];        // every to-do it touched, or open to-dos for a list
    memo?: string;        // what was actually changed (ids + before/after), fed back as history
}

const CHAT_SENDER = "Iris Chat <you@iris.local>";

const EVENT_TYPES = ['ASSIGNMENT', 'EVENT', 'INTERVIEW', 'EXAM', 'MEETING', 'WEBINAR', 'WORKSHOP', 'SUBMISSION', 'FORM', 'HACKATHON', 'BLOCK', 'TRAVEL', 'OTHER'];
const PRIORITIES = ['ultra-high', 'high', 'medium', 'low'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// ─── Helpers ───────────────────────────────────────────────────────────

/** "today 18:41" / "2026-11-27" — when an entry was added, in the user's zone */
function addedLabel(createdAt: Date | undefined, tz: string): string {
    if (!createdAt) return "unknown";
    const fmt = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
    const day = fmt(new Date(createdAt));
    if (day !== fmt(new Date())) return day;
    const time = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(new Date(createdAt));
    return `today ${time}`;
}

function isoDay(d: Date): string {
    return new Date(d).toISOString().slice(0, 10);
}

/** "Sunday, 2026-11-29 16:05" in the user's zone */
function describeNow(now: Date, timeZone: string): { label: string; today: string } {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone, weekday: "long", year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hour12: false
    }).formatToParts(now);
    const get = (t: string) => parts.find(p => p.type === t)?.value || "";
    const today = `${get("year")}-${get("month")}-${get("day")}`;
    const hour = get("hour") === "24" ? "00" : get("hour");
    return { label: `${get("weekday")}, ${today} ${hour}:${get("minute")}`, today };
}

function toMinutes(time: string): number {
    const [h, m] = time.split(":").map(Number);
    return h * 60 + m;
}

function clampDuration(value: any, fallback = 60): number {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.min(n, 24 * 60);
}

function titleFor(eventType: string, name: string): string {
    const core = (name || "Busy").replace(/^[^:]{1,20}:/, "").trim() || "Busy";
    const label = eventType.charAt(0) + eventType.slice(1).toLowerCase();
    return `${label}:${core}`;
}

/** Timed events on `date` whose span overlaps [start, start+duration) */
async function findConflicts(date: string, time: string, duration: number, excludeId?: string) {
    const sameDay = await Event.find({
        isActive: true,
        date: new Date(date),
        eventStatus: { $in: ["pending", "rescheduled"] }
    });
    const start = toMinutes(time);
    const end = start + duration;
    return sameDay
        .filter(e => String(e._id) !== excludeId && e.time && e.time !== "00:00")
        .filter(e => {
            const s = toMinutes(e.time);
            const eEnd = s + (e.duration || 60);
            return s < end && start < eEnd;
        })
        .map(e => ({ id: String(e._id), title: e.title, time: e.time }));
}

// ─── Main entry ────────────────────────────────────────────────────────

export async function handleChatMessage(req: ChatRequest): Promise<ChatResult> {
    const timeZone = req.timeZone || "Asia/Kolkata";
    const now = req.now && !isNaN(Date.parse(req.now)) ? new Date(req.now) : new Date();
    const { label: nowLabel, today } = describeNow(now, timeZone);

    // Context: everything from a week ago through the next 60 days, so the model can target events by id
    const from = new Date(today);
    from.setUTCDate(from.getUTCDate() - 7);
    const to = new Date(today);
    to.setUTCDate(to.getUTCDate() + 60);
    const known = await Event.find({ isActive: true, date: { $gte: from, $lte: to } }).sort({ date: 1, time: 1 });
    const knownIds = new Set(known.map(e => String(e._id)));

    const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    const span = (e: IEvent) => {
        if (!e.time || e.time === "00:00") return "all-day";
        const start = toMinutes(e.time), dur = e.duration || 60;
        const travel = [e.travelBefore ? `+${e.travelBefore}min travel before` : "", e.travelAfter ? `+${e.travelAfter}min travel after` : ""].filter(Boolean).join(", ");
        return `${e.time}–${hhmm(start + dur)} (${dur}min)${travel ? ` [${travel}]` : ""}`;
    };
    const calendarContext = known.length === 0
        ? "(calendar is empty)"
        : known.map(e => {
            const notes = (e.description || "").replace(/\s+/g, " ").trim().slice(0, 180);
            return `${e._id} | ${isoDay(e.date)} | ${span(e)} | ${e.title} | ${e.eventStatus} | ${e.priority} | added ${addedLabel((e as any).createdAt, timeZone)}${notes ? ` | notes: ${notes}` : ""}`;
        }).join("\n");

    // To-dos & reminders (reminder = has a time). Open ones before today show on today ("carried").
    const todoList: TodoView[] = await todosForChat(today);
    const knownTodoIds = new Set(todoList.map(t => String(t._id)));
    const todoContext = todoList.length === 0
        ? "(no to-dos)"
        : todoList.map(t => {
            const day = t.carriedDays ? `${t.displayDay} (planned ${t.plannedDay}, carried ${t.carriedDays}d)` : t.displayDay;
            const notes = (t.notes || "").replace(/\s+/g, " ").trim().slice(0, 120);
            return `${t._id} | ${day} | ${t.time ? "reminder " + t.time : "no time"} | ${t.title} | ${t.done ? "done" : "open"} | ${t.effectivePriority}${t.prioritySetByUser ? " (set by user)" : ""}${notes ? ` | notes: ${notes}` : ""}`;
        }).join("\n");

    const history = (req.history || []).slice(-6)
        .map(t => `${t.role === "user" ? "User" : "Iris"}: ${String(t.text).slice(0, 900)}`)
        .join("\n");

    // What "it" / "that" points at: the entries changed in the last Iris turn
    const lastIris = [...(req.history || [])].reverse().find(t => t.role === "iris" && /\[.*[0-9a-f]{24}.*\]/.test(t.text));
    const lastIds = lastIris ? [...new Set(String(lastIris.text).match(/[0-9a-f]{24}/g) || [])] : [];
    const lastEntries = [
        ...known.filter(e => lastIds.includes(String(e._id))).map(e => `${e._id} (${e.title})`),
        ...todoList.filter(t => lastIds.includes(String(t._id))).map(t => `${t._id} (to-do: ${t.title})`)
    ];
    const focus = lastEntries.length
        ? `\nLast changed by you: ${lastEntries.join(", ")}. Use this ONLY when the new message has a pronoun ("it", "that", "this one") or is a correction and names no entry. If the message names an entry, use the entry it names. A new "block/add/create" request is always a new entry.\n`
        : "";

    const prompt = `
You are Iris, a calendar and to-do assistant inside a macOS menubar app. Turn the user's message into exactly ONE action on their calendar or to-do list.

Current local date-time: ${nowLabel} (${timeZone}). Resolve "today", "tomorrow", "next Monday", "tonight" etc. against this.

The user's calendar (id | date | start–end (duration) | title | status | priority | when it was added | notes):
${calendarContext}

The user's to-dos and reminders (id | day it shows on | reminder time or "no time" | title | open/done | priority | notes). A reminder is just a to-do with a time. Open ones from earlier days carry over to today until ticked:
${todoContext}

${history ? `Recent conversation — ONLY for resolving references like "that", "it", "make it 5 hours". Iris turns end with [what was changed: ids, before → after]. Judge the new message on its own; never repeat an earlier action just because it appears here:\n${history}\n` : ""}
${focus}Follow-ups and corrections:
- "it", "that", "this one", "to it" mean the entry changed in the LAST Iris turn (its id is in the [...] note), unless the user names another entry.
- If the user corrects you ("no", "not that", "I meant", "undo that", "wrong one", "cut that"), FIRST revert your last change using the "from" values in the note (reschedule back; "restore" anything you deleted), THEN do what they actually meant, using "also" for the extra steps.
- Words like "cut / remove / undo that" inside a correction refer to YOUR last change, never to deleting the entry. Only "cancel" an entry when the user clearly asks to delete that specific entry.
- If you're not sure which entry they mean, use "clarify" instead of guessing.

Actions:
- "create": add a new entry. Blocking time ("block my calendar", "I'm busy", "hold 2 hours for gym") → eventType "BLOCK". Meetings, exams, interviews etc. use the matching type.
- "cancel": delete / remove / cancel / clear / trash existing entries (they disappear from the calendar). Set targetIds (one or many, e.g. "clear tomorrow evening" → every matching entry).
- "complete": mark existing entries done. Set targetIds (one or many).
- "reschedule": change date/time/duration of existing entries. Set targetIds (one or many, e.g. "move everything I missed today to tomorrow" → every pending/missed entry of today whose time has passed) and only the fields that change in "changes". Several entries usually only change "date".
- "list": the user asks what's on their calendar. Answer in "reply" from the calendar above; set listFrom/listTo.
- "sync": ONLY when the user explicitly asks to sync / fetch / check / refresh their email or inbox right now. Reply briefly that you're checking (the app reports what turned up afterwards).
- Questions like "anything new?", "what got added?", "what came in today?" are "list": answer from the "added" column (entries added recently), don't sync again.
- The user may speak Hindi, Hinglish or other languages. Understand them; reply in the same language they used. If a message isn't about the calendar or is unclear, use "clarify" and ask in one short line.
- "restore": bring back entries you deleted (ids from the [...] note). Set targetIds.
- To-dos vs calendar: calendar entries take up time (meetings, classes, blocks, travel). "Remind me to …", "add … to my to-do / list", "I need to / have to / don't forget to …" are TO-DOS, not calendar entries.
- "add_todo": a new to-do. Set "todo". With a time ("remind me to call mom at 6", "remind me in 2 hours") it's a reminder: set "time". Without one it's a plain to-do: leave "time" out. No day given → today. "every day" or repeats aren't supported: add the next one and say so.
- "update_todo": change a to-do's title, day, time, notes or priority. Set targetIds (to-do ids) and only the changed fields in "todoChanges". "time": "" removes the reminder time. "Make X high priority" → todoChanges.priority "high".
- "complete_todo": tick off to-dos ("done with X", "tick X", "I called mom"). Set targetIds. "Untick / not done yet" → update_todo with todoChanges.done false.
- "remove_todo": delete to-dos. Set targetIds. "restore_todo": bring back to-dos you just removed.
- For "list", include the open to-dos for that day when they fit the question ("what do I have to do today?" is mostly to-dos).
- "clarify": the request is missing something you truly cannot assume (e.g. no time at all for a meeting), or matches several entries. Ask ONE short question in "reply".

Think before answering (use the "reasoning" field, it is never shown to the user):
- Find the exact entries involved and read their start, END and notes. An entry's end is start + duration: a flight "05:30–07:25" departs 05:30 and LANDS 07:25. "When does X end/land/finish" → the end time; "when does it start/leave" → the start.
- Relative times are anchored to other entries: "right after my flight lands" → start at that flight's end time; "before the meeting" → end at the meeting's start; "an hour after class" → class end + 60.
- Travel to or from an existing entry is NOT a new entry: set "travelBefore" / "travelAfter" (minutes) on that entry with "reschedule" (e.g. "2 hours to get to the airport before my flight" → flight changes.travelBefore 120; "45 min to get home after landing" → flight changes.travelAfter 45). Use 0 to remove it. "Travel to X" / "to get there" = travelBefore; "travel back / home / after" = travelAfter; unclear → travelBefore. Only create a standalone "TRAVEL" entry when there is no event to attach it to.
- If the user gives a new length ("make it 45 minutes") and an anchor, set BOTH time and duration. "7:25 to 8:10" → time "07:25", duration 45.
- Do the minute arithmetic explicitly, then double-check the result against the calendar before writing the reply. The reply must state the same times you put in the JSON.

Rules:
- Times are 24h "HH:MM" local. "4PM" → "16:00". Duration in minutes ("6 hours" → 360). Default duration 60 when not given.
- "from 4PM to 10PM" → time "16:00", duration 360.
- name: 1–4 words naming the activity, Title Case, no dates, no filler ("Office", "Gym", "Design Review").
- priority: "medium" unless the user signals urgency (then "high") or it is clearly optional (then "low").
- To-do priority: you judge it (deadlines, money, health, other people waiting → "high"; nice-to-have → "low"). Set "userPriority": true ONLY when the user explicitly states the priority themselves; then it never changes on its own. Carried-over to-dos already get bumped automatically, don't do it yourself.
- To-do title: short and plain, starting with the verb ("Call Mom", "Pay Electricity Bill"), no dates or times in it.
- targetIds / targetId MUST be ids copied exactly from the calendar above (or, for "restore", from the [...] note). Never invent ids.
- reply: this is read aloud by a voice assistant, so write it the way a warm, friendly assistant would SAY it — chatty but not gushing.
  - 1 to 3 short sentences, about 15–45 words. Natural spoken flow with connectors like "first", "then", "after that", "and in the evening".
  - Say times the way people speak ("four in the afternoon", "from four to ten tonight", "first thing in the morning"), never "16:00".
  - Never read out type prefixes or labels ("Event:", "Workshop:"), priorities, or IDs. Just the plain names.
  - For "list": walk through the day in order like a friend giving a quick rundown. If there are more than 4 items, mention the main ones and sum up the rest ("plus a couple of webinars"). Point out anything important or back-to-back.
  - For create/cancel/complete/reschedule/sync: confirm what you did in a relaxed way, and add one small natural touch when it fits (e.g. "That gives you a quiet morning first." or "You've got the evening free after that.").
  - Written as if already done. No emoji, no lists, no markdown, no exclamation-mark spam (one at most).
  - Example list reply: "Tomorrow's looking pretty full! You're at the office from four to ten, and squeezed in at five there's the FCA presentation, so keep that one in mind. Then in the evening it's your me-time with Anshu Mor's stand-up show."
  - Example create reply: "Done, I've blocked tomorrow from four to ten for the office. Your morning's still free if you want to catch up on anything."

Return ONLY JSON in this shape (omit keys that do not apply):
{
  "reasoning": string,
  "action": "create" | "cancel" | "complete" | "reschedule" | "restore" | "list" | "sync" | "clarify" | "add_todo" | "update_todo" | "complete_todo" | "remove_todo" | "restore_todo",
  "reply": string,
  "event": { "name": string, "description": string, "eventType": string, "date": "YYYY-MM-DD", "time": "HH:MM", "duration": number, "priority": string },
  "targetIds": [string],
  "targetId": string,
  "changes": { "date": "YYYY-MM-DD", "time": "HH:MM", "duration": number, "travelBefore": number, "travelAfter": number },
  "todo": { "title": string, "notes": string, "date": "YYYY-MM-DD", "time": "HH:MM", "priority": "low" | "medium" | "high" | "ultra-high", "userPriority": boolean },
  "todoChanges": { "title": string, "notes": string, "date": "YYYY-MM-DD", "time": "HH:MM" | "", "priority": string, "userPriority": boolean, "done": boolean },
  "listFrom": "YYYY-MM-DD",
  "listTo": "YYYY-MM-DD",
  "also": [{ "action": "reschedule" | "cancel" | "complete" | "restore" | "add_todo" | "update_todo" | "complete_todo" | "remove_todo" | "restore_todo", "targetIds": [string], "changes": {...}, "todo": {...}, "todoChanges": {...} }]
}

User: ${req.message}
`;

    // Low thinking: enough to read the calendar and do time arithmetic, still quick for voice
    const raw = (await generateWithFallback(prompt, { json: true, temperature: 0.3, thinking: "medium", timeoutMs: 20000 })) || "{}";
    let parsed: any;
    try {
        parsed = JSON.parse(raw.trim().replace(/^```json|```$/g, ""));
    } catch {
        logger.warn(`Chat: unparseable model output: ${raw.slice(0, 200)}`);
        return { action: "clarify", reply: "Sorry, I didn't catch that. Could you rephrase?" };
    }

    const action = parsed.action as ChatResult["action"];
    const reply = typeof parsed.reply === "string" && parsed.reply.trim() ? parsed.reply.trim() : "Done.";
    logger.info(`Chat: "${req.message}" → ${action}${parsed.reasoning ? ` (${String(parsed.reasoning).slice(0, 200)})` : ""}`);

    const fmtState = (e: IEvent) => `${isoDay(e.date)} ${e.time} ${e.duration || 60}min travelBefore ${e.travelBefore || 0} travelAfter ${e.travelAfter || 0}`;
    const notes: string[] = [];

    async function run(action: string, p: any): Promise<ChatResult> {
        switch (action) {
            case "create": {
                const e = p.event || {};
                if (!DATE_RE.test(e.date) || !TIME_RE.test(e.time)) {
                    return { action: "clarify", reply: "What day and time should I put that on?" };
                }
                const eventType = EVENT_TYPES.includes(String(e.eventType).toUpperCase()) ? String(e.eventType).toUpperCase() : "BLOCK";
                const duration = clampDuration(e.duration);
                const title = titleFor(eventType, e.name);
                const conflicts = await findConflicts(e.date, e.time, duration);

                const eventHash = generateEventHash(`${title}|${e.date}|${e.time}`, eventType, CHAT_SENDER);
                const existing = await Event.findOne({ eventHash });
                if (existing && existing.isActive) {
                    return { action: "create", reply: "That's already on your calendar.", event: existing, conflicts };
                }

                const doc = existing
                    ? Object.assign(existing, { isActive: true, eventStatus: "pending", duration })
                    : new Event({
                        title,
                        description: (e.description || `Created from Iris chat: "${req.message}"`).slice(0, 300),
                        eventType,
                        date: new Date(e.date),
                        time: e.time,
                        duration,
                        priority: PRIORITIES.includes(e.priority) ? e.priority : "medium",
                        eventStatus: "pending",
                        senderEmail: CHAT_SENDER,
                        eventHash,
                        source: "chat"
                    });
                await doc.save();
                notes.push(`created ${doc._id} "${title}"`);
                logger.info(`Chat: created "${title}" on ${e.date} ${e.time} (${duration}min)`);
                return { action, reply, event: doc, conflicts };
            }

            case "cancel":
            case "complete": {
                const ids: string[] = (Array.isArray(p.targetIds) ? p.targetIds : [p.targetId])
                    .map(String).filter((id: string) => knownIds.has(id));
                if (ids.length === 0) {
                    return { action: "clarify", reply: "Which entry do you mean? I couldn't match it on your calendar." };
                }
                const targets = await Event.find({ _id: { $in: ids } });
                for (const target of targets) {
                    notes.push(`${action === "complete" ? "completed" : "deleted"} ${target._id} "${target.title}"`);
                    if (action === "complete") target.eventStatus = "completed";
                    else target.isActive = false; // removed everywhere, incl. the calendar feed (restorable)
                    await target.save();
                }
                logger.info(`Chat: ${action} ${targets.length} entr${targets.length === 1 ? "y" : "ies"}`);
                return { action, reply, event: targets[0], events: targets };
            }

            case "restore": {
                const ids: string[] = (Array.isArray(p.targetIds) ? p.targetIds : [p.targetId])
                    .map(String).filter((id: string) => mongoose.isValidObjectId(id));
                const targets = await Event.find({ _id: { $in: ids } });
                for (const t of targets) { t.isActive = true; await t.save(); notes.push(`restored ${t._id} "${t.title}"`); }
                if (!targets.length) return { action: "clarify", reply: "I couldn't find what to bring back." };
                return { action: "reschedule", reply, event: targets[0], events: targets };
            }

            case "reschedule": {
                const ids: string[] = (Array.isArray(p.targetIds) ? p.targetIds : [p.targetId])
                    .map(String).filter((id: string) => knownIds.has(id));
                if (ids.length === 0) {
                    return { action: "clarify", reply: "Which entry do you mean? I couldn't match it on your calendar." };
                }
                const c = p.changes || {};
                const targets = await Event.find({ _id: { $in: ids } });
                for (const target of targets) {
                    const before = fmtState(target);
                    if (DATE_RE.test(c.date)) target.date = new Date(c.date);
                    if (TIME_RE.test(c.time)) target.time = c.time;
                    if (c.duration) target.duration = clampDuration(c.duration, target.duration || 60);
                    for (const k of ["travelBefore", "travelAfter"] as const) {
                        if (c[k] === undefined || c[k] === null) continue;
                        const n = Math.round(Number(c[k]));
                        if (Number.isFinite(n) && n >= 0) target[k] = Math.min(n, 12 * 60);
                    }
                    // moving a missed item revives it
                    target.eventStatus = (target.source === "chat" ? "pending" : "rescheduled") as IEvent["eventStatus"];
                    await target.save();
                    notes.push(`changed ${target._id} "${target.title}" from ${before} to ${fmtState(target)}`);
                }
                const first = targets[0];
                const conflicts = targets.length === 1 && first.time !== "00:00"
                    ? await findConflicts(isoDay(first.date), first.time, first.duration || 60, String(first._id))
                    : undefined;
                return { action, reply, event: first, events: targets, conflicts };
            }

            case "sync": {
                try {
                    await triggerGoogleScript();
                    return { action, reply };
                } catch (error) {
                    logger.error("Chat: sync trigger failed", error);
                    return { action: "clarify", reply: "I couldn't reach Gmail just now. Try the Sync button in a moment." };
                }
            }

            case "add_todo": {
                const t = p.todo || {};
                if (!t.title || !String(t.title).trim()) {
                    return { action: "clarify", reply: "What should the to-do say?" };
                }
                const doc = await createTodo({
                    title: String(t.title),
                    notes: typeof t.notes === "string" ? t.notes : "",
                    date: DATE_RE.test(t.date) ? t.date : today,
                    time: TIME_RE.test(t.time) ? t.time : "",
                    priority: TODO_PRIORITIES.includes(t.priority) ? t.priority : "medium",
                    source: "chat",
                }, timeZone, { prioritySetByUser: t.userPriority === true });
                notes.push(`added to-do ${doc._id} "${doc.title}" on ${isoDay(doc.date)}${doc.time ? " at " + doc.time : ""}`);
                const view = decorate(doc, today);
                return { action: "add_todo", reply, todo: view, todos: [view] };
            }

            case "update_todo":
            case "complete_todo":
            case "remove_todo":
            case "restore_todo": {
                const ids: string[] = (Array.isArray(p.targetIds) ? p.targetIds : [p.targetId]).map(String)
                    .filter((id: string) => action === "restore_todo" ? mongoose.isValidObjectId(id) : knownTodoIds.has(id));
                if (ids.length === 0) {
                    return { action: "clarify", reply: "Which to-do do you mean? I couldn't find it on your list." };
                }
                const touched: any[] = [];
                for (const id of ids) {
                    let doc;
                    if (action === "remove_todo" || action === "restore_todo") {
                        doc = await setTodoActive(id, action === "restore_todo");
                        if (doc) notes.push(`${action === "remove_todo" ? "removed" : "restored"} to-do ${doc._id} "${doc.title}"`);
                    } else {
                        const c = action === "complete_todo" ? { done: true } : (p.todoChanges || p.changes || {});
                        const before = todoList.find(t => String(t._id) === id);
                        doc = await updateTodo(id, {
                            title: c.title, notes: c.notes, date: c.date,
                            time: c.time === "" ? "" : c.time,
                            priority: c.priority, done: typeof c.done === "boolean" ? c.done : undefined,
                        }, timeZone, c.userPriority === true || action === "complete_todo");
                        if (doc) notes.push(action === "complete_todo"
                            ? `ticked to-do ${doc._id} "${doc.title}"`
                            : `changed to-do ${doc._id} "${doc.title}" from ${before ? `${before.plannedDay} ${before.time || "no time"} ${before.priority}${before.done ? " done" : ""}` : "?"} to ${isoDay(doc.date)} ${doc.time || "no time"} ${doc.priority}${doc.done ? " done" : ""}`);
                    }
                    if (doc) touched.push(decorate(doc, today));
                }
                if (!touched.length) return { action: "clarify", reply: "I couldn't find that to-do." };
                return { action, reply, todo: touched[0], todos: touched } as ChatResult;
            }

            case "list": {
                const fromDay = DATE_RE.test(p.listFrom) ? p.listFrom : today;
                const toDay = DATE_RE.test(p.listTo) ? p.listTo : fromDay;
                const events = known.filter(e => {
                    const d = isoDay(e.date);
                    return d >= fromDay && d <= toDay && e.eventStatus !== "cancelled";
                });
                const todos = todoList.filter(t => t.displayDay >= fromDay && t.displayDay <= toDay && !t.done);
                return { action, reply, events, todos };
            }

            default:
                return { action: "clarify", reply };
        }
    }

    const result = await run(action, parsed);
    // Follow-up steps in the same message, e.g. undo the last change and then apply the right one
    const extra = Array.isArray(parsed.also) ? parsed.also.slice(0, 5) : [];
    for (const step of extra) {
        if (["cancel", "complete", "reschedule", "restore", "add_todo", "update_todo", "complete_todo", "remove_todo", "restore_todo"].includes(step?.action)) {
            const r = await run(step.action, step);
            // surface to-dos changed in a follow-up step too
            if (r.todos?.length && !result.todos?.length) { result.todos = r.todos; result.todo = r.todo; }
        }
    }
    if (notes.length) result.memo = notes.join("; ");
    return result;
}
