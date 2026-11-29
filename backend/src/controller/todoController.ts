import { Request, Response } from "express";
import { todosInRange, openTodosToday, createTodo, updateTodo, setTodoActive, snoozeTodo, decorate } from "../service/todoService";
import { todayKey } from "../utils/time";
import { logger } from "../utils/logger";

const isDay = (v?: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** GET /event/todo/range?from=YYYY-MM-DD&to=YYYY-MM-DD */
async function getTodosInRange(req: Request, res: Response) {
    try {
        const { from, to } = req.query;
        if (!isDay(from) || !isDay(to)) return res.status(400).json({ message: "from and to must be YYYY-MM-DD" });
        const todos = await todosInRange(from, to, res.locals.tz);
        return res.status(200).json({ todos });
    } catch (error) {
        logger.error("Error fetching to-dos", error);
        return res.status(500).json({ message: "Error fetching to-dos" });
    }
}

/** GET /event/todo/today — open items on today, carried-over included, most important first */
async function getTodayTodos(req: Request, res: Response) {
    try {
        return res.status(200).json({ todos: await openTodosToday(res.locals.tz) });
    } catch (error) {
        logger.error("Error fetching today's to-dos", error);
        return res.status(500).json({ message: "Error fetching to-dos" });
    }
}

/** POST /event/todo { title, notes?, date?, time?, priority? } */
async function addTodo(req: Request, res: Response) {
    try {
        const body = req.body || {};
        if (typeof body.title !== "string" || !body.title.trim()) return res.status(400).json({ message: "Title is required" });
        const todo = await createTodo({ ...body, source: "manual" }, res.locals.tz, { prioritySetByUser: !!body.priority });
        return res.status(201).json({ todo: decorate(todo, todayKey(res.locals.tz)) });
    } catch (error) {
        logger.error("Error creating to-do", error);
        return res.status(500).json({ message: "Error creating to-do" });
    }
}

/** PUT /event/todo/:id { title?, notes?, date?, time?, priority?, done? } */
async function editTodo(req: Request, res: Response) {
    try {
        const todo = await updateTodo(String(req.params.id), req.body || {}, res.locals.tz);
        if (!todo) return res.status(404).json({ message: "To-do not found" });
        return res.status(200).json({ todo: decorate(todo, todayKey(res.locals.tz)) });
    } catch (error) {
        logger.error("Error updating to-do", error);
        return res.status(500).json({ message: "Error updating to-do" });
    }
}

/** PUT /event/todo/:id/remove and /restore */
function setActive(active: boolean) {
    return async (req: Request, res: Response) => {
        try {
            const todo = await setTodoActive(String(req.params.id), active);
            if (!todo) return res.status(404).json({ message: "To-do not found" });
            return res.status(200).json({ todo: decorate(todo, todayKey(res.locals.tz)) });
        } catch (error) {
            logger.error(`Error ${active ? "restoring" : "removing"} to-do`, error);
            return res.status(500).json({ message: "Error updating to-do" });
        }
    };
}

/** POST /event/todo/:id/snooze { minutes = 10 } */
async function snooze(req: Request, res: Response) {
    try {
        const todo = await snoozeTodo(String(req.params.id), Number(req.body?.minutes) || 10);
        if (!todo) return res.status(404).json({ message: "To-do not found" });
        return res.status(200).json({ todo: decorate(todo, todayKey(res.locals.tz)) });
    } catch (error) {
        logger.error("Error snoozing to-do", error);
        return res.status(500).json({ message: "Error snoozing to-do" });
    }
}

const removeTodo = setActive(false);
const restoreTodo = setActive(true);

export { getTodosInRange, getTodayTodos, addTodo, editTodo, removeTodo, restoreTodo, snooze };
