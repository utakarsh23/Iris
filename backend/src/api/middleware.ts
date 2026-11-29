import { Request, Response, NextFunction } from "express";
import crypto from "crypto";
import config from "../config";
import { resolveTimeZone } from "../utils/time";
import { logger } from "../utils/logger";

// Routes called by things that can't send the app's key: the calendar feed has its own
// token, and the Gmail webhook comes from Google Apps Script.
const PUBLIC_PATHS = ["/calendar.ics", "/webhook"];

let warned = false;

/** Requires the app's shared key (x-iris-key header or ?key=) when IRIS_API_KEY is set */
export function requireApiKey(req: Request, res: Response, next: NextFunction) {
    if (PUBLIC_PATHS.includes(req.path)) return next();
    const expected = config.apiKey;
    if (!expected) {
        if (!warned) { logger.warn("IRIS_API_KEY is not set: the API is open to anyone with the URL"); warned = true; }
        return next();
    }
    const given = String(req.header("x-iris-key") || req.query.key || "");
    const a = Buffer.from(given);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return res.status(401).json({ message: "Unauthorized" });
    }
    next();
}

/** The caller's time zone (x-timezone header), used for "today", "upcoming", "past" */
export function attachTimeZone(req: Request, res: Response, next: NextFunction) {
    res.locals.tz = resolveTimeZone(req.header("x-timezone"));
    next();
}
