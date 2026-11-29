import config from "../config";

/** A valid IANA zone from the request, else the configured default */
export function resolveTimeZone(tz?: string | null): string {
    if (tz) {
        try {
            new Intl.DateTimeFormat("en-US", { timeZone: tz });
            return tz;
        } catch { /* invalid zone: fall through */ }
    }
    return config.defaultTimeZone;
}

/** "YYYY-MM-DD" for the current day in `tz` */
export function todayKey(tz: string): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

/**
 * Start of the user's current day, in the same form event dates are stored
 * (UTC midnight of the calendar day), so it can be compared directly with `event.date`.
 */
export function todayStart(tz: string): Date {
    return new Date(`${todayKey(tz)}T00:00:00Z`);
}

export function addDays(d: Date, days: number): Date {
    const out = new Date(d);
    out.setUTCDate(out.getUTCDate() + days);
    return out;
}

/** Minutes since midnight right now in `tz` */
export function nowMinutes(tz: string): number {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date());
    const h = Number(parts.find(p => p.type === "hour")?.value) % 24;
    const m = Number(parts.find(p => p.type === "minute")?.value);
    return h * 60 + m;
}
