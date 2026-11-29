import mongoose from "mongoose";
import { Todo, ITodo } from "../model/todoSchema";
import { generateEventHash } from "./hashingService";
import { todayKey, todayStart } from "../utils/time";
import { logger } from "../utils/logger";

// To-dos and reminders. A reminder is a to-do with a time. Each one belongs to a day; anything
// not ticked off carries over to today (shown on today, its planned day kept) until it's done.

export const TODO_PRIORITIES = ["low", "medium", "high", "ultra-high"] as const;
type Priority = typeof TODO_PRIORITIES[number];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const dayKey = (d: Date) => new Date(d).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) =>
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
const rank = (p: string) => Math.max(0, TODO_PRIORITIES.indexOf(p as Priority));

/**
 * Priority that counts: what you set wins. Otherwise the AI's pick, bumped one level once it has
 * carried over a day and two levels after three days.
 */
export function effectivePriority(t: ITodo, carriedDays: number): Priority {
    const base = rank(t.priority);
    if (t.prioritySetByUser || t.done) return TODO_PRIORITIES[base];
    const bump = carriedDays >= 3 ? 2 : carriedDays >= 1 ? 1 : 0;
    return TODO_PRIORITIES[Math.min(TODO_PRIORITIES.length - 1, base + bump)];
}

/** The to-do as the app sees it: which day it shows on, how long it's carried, its real priority */
export function decorate(t: ITodo, today: string) {
    const planned = dayKey(t.date);
    const displayDay = t.done ? dayKey(t.doneOn || t.date) : (planned < today ? today : planned);
    const carriedDays = t.done ? 0 : Math.max(0, daysBetween(planned, today));
    const obj: any = t.toObject ? t.toObject() : { ...t };
    return {
        ...obj,
        _id: String(t._id),
        plannedDay: planned,
        displayDay,
        carriedDays,
        isReminder: !!t.time,
        effectivePriority: effectivePriority(t, carriedDays),
    };
}

export type TodoView = ReturnType<typeof decorate>;

/** Reminders first (by time), then by priority, then oldest first */
export function sortTodos(list: TodoView[]): TodoView[] {
    return list.slice().sort((a, b) =>
        Number(a.done) - Number(b.done) ||
        (a.isReminder === b.isReminder ? 0 : a.isReminder ? -1 : 1) ||
        (a.isReminder ? String(a.time).localeCompare(String(b.time)) : 0) ||
        rank(b.effectivePriority) - rank(a.effectivePriority) ||
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
}

/** Everything that shows on the days from..to (YYYY-MM-DD), carried-over items on today */
export async function todosInRange(from: string, to: string, tz: string): Promise<TodoView[]> {
    const today = todayKey(tz);
    const or: any[] = [
        { done: true, doneOn: { $gte: new Date(from), $lte: new Date(to) } },
    ];
    const openFrom = from > today ? from : today;
    if (openFrom <= to) or.push({ done: false, date: { $gte: new Date(openFrom), $lte: new Date(to) } });
    if (today >= from && today <= to) or.push({ done: false, date: { $lt: new Date(today) } });
    const docs = await Todo.find({ isActive: true, $or: or });
    return sortTodos(docs.map(d => decorate(d, today)));
}

/** Open items on today (incl. carried over), most important first */
export async function openTodosToday(tz: string): Promise<TodoView[]> {
    const today = todayKey(tz);
    const docs = await Todo.find({ isActive: true, done: false, date: { $lte: new Date(today) } });
    return docs.map(d => decorate(d, today))
        .sort((a, b) => rank(b.effectivePriority) - rank(a.effectivePriority) || b.carriedDays - a.carriedDays);
}

/** Every open item from a week ago to 60 days out, for the chat's context */
export async function todosForChat(today: string): Promise<TodoView[]> {
    const to = new Date(`${today}T00:00:00Z`); to.setUTCDate(to.getUTCDate() + 60);
    const weekAgo = new Date(`${today}T00:00:00Z`); weekAgo.setUTCDate(weekAgo.getUTCDate() - 7);
    const docs = await Todo.find({
        isActive: true,
        $or: [{ done: false, date: { $lte: to } }, { done: true, doneOn: { $gte: weekAgo } }]
    }).sort({ date: 1, time: 1 });
    return sortTodos(docs.map(d => decorate(d, today)));
}

export interface TodoInput {
    title?: string;
    notes?: string;
    date?: string;        // YYYY-MM-DD
    time?: string | null; // "HH:MM", "" / null clears (→ plain to-do)
    priority?: string;
    done?: boolean;
    source?: ITodo["source"];
}

/** Applies only the fields given. `byUser` marks a priority as the user's own choice. */
function applyChanges(t: ITodo, c: TodoInput, tz: string, byUser: boolean) {
    if (typeof c.title === "string" && c.title.trim()) t.title = c.title.trim().slice(0, 200);
    if (typeof c.notes === "string") t.notes = c.notes.slice(0, 1000);
    if (typeof c.date === "string" && DATE_RE.test(c.date)) { t.date = new Date(c.date); t.snoozedUntil = undefined; }
    if (c.time === null || c.time === "") { t.time = ""; t.snoozedUntil = undefined; }
    else if (typeof c.time === "string" && TIME_RE.test(c.time)) { t.time = c.time; t.snoozedUntil = undefined; }
    if (typeof c.priority === "string" && TODO_PRIORITIES.includes(c.priority as Priority)) {
        t.priority = c.priority as Priority;
        if (byUser) t.prioritySetByUser = true;
    }
    if (typeof c.done === "boolean" && c.done !== t.done) {
        t.done = c.done;
        t.doneOn = c.done ? todayStart(tz) : undefined;
        t.snoozedUntil = undefined;
    }
}

export async function createTodo(c: TodoInput, tz: string, opts: { prioritySetByUser?: boolean } = {}): Promise<ITodo> {
    if (!c.title || !c.title.trim()) throw new Error("A to-do needs a title");
    const t = new Todo({
        title: c.title.trim().slice(0, 200),
        date: DATE_RE.test(c.date || "") ? new Date(c.date!) : todayStart(tz),
        source: c.source || "manual",
        prioritySetByUser: !!opts.prioritySetByUser,
    });
    applyChanges(t, { ...c, title: undefined, date: undefined }, tz, !!opts.prioritySetByUser);
    await t.save();
    logger.info(`Todo: created "${t.title}" on ${dayKey(t.date)}${t.time ? " " + t.time : ""} (${t.priority})`);
    return t;
}

export async function updateTodo(id: string, c: TodoInput, tz: string, byUser = true): Promise<ITodo | null> {
    if (!mongoose.isValidObjectId(id)) return null;
    const t = await Todo.findOne({ _id: id, isActive: true });
    if (!t) return null;
    applyChanges(t, c, tz, byUser);
    await t.save();
    return t;
}

export async function setTodoActive(id: string, active: boolean): Promise<ITodo | null> {
    if (!mongoose.isValidObjectId(id)) return null;
    return Todo.findByIdAndUpdate(id, { isActive: active }, { new: true });
}

export async function snoozeTodo(id: string, minutes: number): Promise<ITodo | null> {
    if (!mongoose.isValidObjectId(id)) return null;
    const mins = Math.min(24 * 60, Math.max(1, Math.round(minutes) || 10));
    return Todo.findOneAndUpdate({ _id: id, isActive: true }, { snoozedUntil: new Date(Date.now() + mins * 60000) }, { new: true });
}

/** To-dos found in emails (an action asked of you, no meeting to attend). Never added twice. */
export async function saveEmailTodos(todos: any[], tz: string) {
    for (const item of todos) {
        try {
            const title = String(item.title || "").trim();
            if (!title) continue;
            const todoHash = generateEventHash(title, "TODO", item.senderEmail || "Unknown");
            if (await Todo.exists({ todoHash })) continue;
            await Todo.create({
                title: title.slice(0, 200),
                notes: String(item.notes || "").slice(0, 1000),
                date: DATE_RE.test(item.date || "") ? new Date(item.date) : todayStart(tz),
                time: TIME_RE.test(item.time || "") && item.time !== "00:00" ? item.time : "",
                priority: TODO_PRIORITIES.includes(item.priority) ? item.priority : "medium",
                source: "email",
                senderEmail: item.senderEmail,
                emailUrl: item.emailUrl,
                todoHash,
            });
            logger.info(`Todo: added from email "${title}"`);
        } catch (error) {
            logger.error(`Error saving email to-do "${item?.title}"`, error);
        }
    }
}
