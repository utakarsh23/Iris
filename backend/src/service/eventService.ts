import { Event, IEvent } from "../model/eventsSchema";
import { logger } from "../utils/logger";
import config from "../config";
import { todayStart, addDays } from "../utils/time";


// ─── Multi-Factor Matching & Deduplication Utilities ───────────────────

/**
 * Extract clean email address from sender header
 * e.g. '"No Reply (via LMS KJSCE)" <lms-kjsse@somaiya.edu>' -> 'lms-kjsse@somaiya.edu'
 */
function extractEmailAddress(raw: string): string {
    if (!raw) return "";
    const match = raw.match(/<([^>]+)>/);
    if (match && match[1]) {
        return match[1].trim().toLowerCase();
    }
    return raw.trim().toLowerCase();
}

/**
 * Extract email domain
 * e.g. 'lms-kjsse@somaiya.edu' -> 'somaiya.edu'
 */
function extractEmailDomain(email: string): string {
    const clean = extractEmailAddress(email);
    const atIndex = clean.lastIndexOf('@');
    return atIndex !== -1 ? clean.substring(atIndex + 1) : clean;
}

/**
 * Extract the core name from a formatted title "EventType:Core Event Name"
 */
function extractTitleCore(title: string): string {
    if (!title) return "";
    const colonIndex = title.indexOf(':');
    return (colonIndex !== -1 ? title.substring(colonIndex + 1) : title).trim();
}

const STOP_WORDS = new Set([
    'a', 'an', 'the', 'and', 'or', 'for', 'to', 'of', 'in', 'on', 'at', 'by',
    'with', 'from', 'your', 'our', 'all', 'is', 'be', 'this', 'that', 'via',
    'course', 'session', 'round', 'event', 'new', 'online'
]);

/**
 * Tokenize string into normalized unique words, removing punctuation & common stop words
 */
function tokenize(text: string): string[] {
    if (!text) return [];
    return Array.from(new Set(
        text
            .toLowerCase()
            .replace(/[^\w\s]/g, ' ')
            .split(/\s+/)
            .filter(t => t.length > 0 && !STOP_WORDS.has(t))
    ));
}

/**
 * Check if two event types are compatible / interchangeable
 */
function areEventTypesCompatible(typeA: string, typeB: string): boolean {
    const a = (typeA || '').toUpperCase();
    const b = (typeB || '').toUpperCase();
    if (a === b) return true;

    const academicGroup = new Set(['ASSIGNMENT', 'SUBMISSION', 'EXAM']);
    if (academicGroup.has(a) && academicGroup.has(b)) return true;

    const eventGroup = new Set(['HACKATHON', 'EVENT', 'WORKSHOP', 'WEBINAR', 'MEETING']);
    if (eventGroup.has(a) && eventGroup.has(b)) return true;

    return false;
}

/**
 * Generate character bigrams from a string for similarity comparison.
 */
function getBigrams(str: string): Set<string> {
    const s = str.toLowerCase().trim();
    const bigrams = new Set<string>();
    for (let i = 0; i < s.length - 1; i++) {
        bigrams.add(s.substring(i, i + 2));
    }
    return bigrams;
}

/**
 * Dice coefficient similarity between two strings using bigrams.
 */
function bigramSimilarity(a: string, b: string): number {
    if (!a || !b) return 0;
    const aNorm = a.toLowerCase().trim();
    const bNorm = b.toLowerCase().trim();
    if (aNorm === bNorm) return 1;

    const bigramsA = getBigrams(aNorm);
    const bigramsB = getBigrams(bNorm);
    if (bigramsA.size === 0 || bigramsB.size === 0) return 0;

    let intersectionCount = 0;
    for (const bg of bigramsA) {
        if (bigramsB.has(bg)) intersectionCount++;
    }

    return (2 * intersectionCount) / (bigramsA.size + bigramsB.size);
}

/**
 * Multi-factor check to determine if two events are duplicates / same underlying event.
 */
function areEventsDuplicate(a: any, b: any): boolean {
    // Blocks the user created by chat are deliberate (e.g. "Office" every day) and never merge
    if (a.source === 'chat' || b.source === 'chat') {
        return false;
    }

    // 1. Type compatibility
    if (!areEventTypesCompatible(a.eventType, b.eventType)) {
        return false;
    }

    // 2. Date check (within 14 days window)
    const dateA = new Date(a.date);
    const dateB = new Date(b.date);
    const daysDiff = Math.abs((dateA.getTime() - dateB.getTime()) / (1000 * 60 * 60 * 24));
    if (daysDiff > 14) return false;

    // 3. Sender matching
    const emailA = extractEmailAddress(a.senderEmail);
    const emailB = extractEmailAddress(b.senderEmail);
    const sameEmail = Boolean(emailA && emailB && emailA === emailB);
    const sameDomain = Boolean(emailA && emailB && extractEmailDomain(emailA) === extractEmailDomain(emailB));

    // 4. Title tokens
    const coreA = extractTitleCore(a.title);
    const coreB = extractTitleCore(b.title);
    const tokensA = tokenize(coreA);
    const tokensB = tokenize(coreB);

    if (tokensA.length === 0 || tokensB.length === 0) return false;

    const setA = new Set(tokensA);
    const setB = new Set(tokensB);

    let intersectionCount = 0;
    for (const t of tokensA) {
        if (setB.has(t)) intersectionCount++;
    }

    const minLen = Math.min(tokensA.length, tokensB.length);
    const unionSize = new Set([...tokensA, ...tokensB]).size;
    const jaccard = unionSize > 0 ? intersectionCount / unionSize : 0;
    const isSubset = intersectionCount === minLen;

    const dice = bigramSimilarity(coreA, coreB);

    // Cross title-description check (e.g. title "IA 1", desc contains "Machine Learning")
    const descTokensA = new Set(tokenize(a.description || ''));
    const descTokensB = new Set(tokenize(b.description || ''));

    let crossMatchACoveredInB = true;
    for (const t of tokensA) {
        if (!setB.has(t) && !descTokensB.has(t)) {
            crossMatchACoveredInB = false;
            break;
        }
    }
    let crossMatchBCoveredInA = true;
    for (const t of tokensB) {
        if (!setA.has(t) && !descTokensA.has(t)) {
            crossMatchBCoveredInA = false;
            break;
        }
    }
    const fullCrossMatch = crossMatchACoveredInB && crossMatchBCoveredInA;

    // Criteria 1: Exact or near-identical titles
    if (dice >= 0.85 && (sameDomain || daysDiff <= 7)) {
        return true;
    }

    // Criteria 2: Full cross-match (tokens in title or description cover each other)
    if (fullCrossMatch && intersectionCount >= 1 && (sameEmail || daysDiff === 0 || (sameDomain && daysDiff <= 3))) {
        return true;
    }

    // Criteria 3: Subset containment (e.g. "IA 1" inside "IA 1 Machine Learning", or "Young Turks" inside "Young Turks Competition")
    if (isSubset && minLen >= 2 && (sameEmail || daysDiff === 0 || (sameDomain && daysDiff <= 3))) {
        return true;
    }

    // Single token subset match when exact sender and exact date match
    if (isSubset && minLen === 1 && sameEmail && daysDiff === 0) {
        return true;
    }

    // Criteria 4: Jaccard token similarity >= 0.50
    if (jaccard >= 0.5 && (sameEmail || daysDiff === 0 || (sameDomain && daysDiff <= 3))) {
        return true;
    }

    // Criteria 5: Dice similarity >= 0.65 with same sender and close date
    if (dice >= 0.65 && sameEmail && daysDiff <= 7) {
        return true;
    }

    return false;
}

/**
 * Merge richer details from incoming into target event
 */
function mergeEventDetails(target: any, incoming: any): void {
    // 1. Keep the more descriptive title
    const targetCore = extractTitleCore(target.title);
    const incomingCore = extractTitleCore(incoming.title);
    if (incomingCore.length > targetCore.length) {
        target.title = incoming.title;
    }

    // 2. Keep the richer description
    if (incoming.description && incoming.description.length > (target.description || '').length) {
        target.description = incoming.description;
    }

    // 3. Keep specific time if target has none (00:00)
    if ((!target.time || target.time === '00:00') && incoming.time && incoming.time !== '00:00') {
        target.time = incoming.time;
    }

    // 4. Preserve / update emailUrl if available
    if (!target.emailUrl && incoming.emailUrl) {
        target.emailUrl = incoming.emailUrl;
    }

    // 5. Higher priority
    const priorityWeight: Record<string, number> = { 'low': 1, 'medium': 2, 'high': 3, 'ultra-high': 4 };
    if ((priorityWeight[incoming.priority] || 0) > (priorityWeight[target.priority] || 0)) {
        target.priority = incoming.priority;
    }
}

/**
 * Deduplicate an array of events in-memory, merging details into the primary event.
 */
function deduplicateEventsList(events: any[]): any[] {
    const result: any[] = [];

    for (const event of events) {
        let duplicateFound = false;
        for (let i = 0; i < result.length; i++) {
            if (areEventsDuplicate(result[i], event)) {
                mergeEventDetails(result[i], event);
                // If the incoming event has a later date, update the date
                if (new Date(event.date) > new Date(result[i].date)) {
                    result[i].date = event.date;
                    result[i].time = event.time;
                    result[i].eventStatus = 'rescheduled';
                }
                duplicateFound = true;
                break;
            }
        }
        if (!duplicateFound) {
            result.push(event);
        }
    }

    return result;
}

/**
 * Find an existing event in the DB that matches the incoming event.
 */
async function findFuzzyMatch(incomingEvent: any): Promise<IEvent | null> {
    const incomingDate = new Date(incomingEvent.date);
    const lookbackDate = new Date(incomingDate);
    lookbackDate.setDate(lookbackDate.getDate() - 7);
    const lookforwardDate = new Date(incomingDate);
    lookforwardDate.setDate(lookforwardDate.getDate() + 14);

    const candidates = await Event.find({
        isActive: true,
        date: { $gte: lookbackDate, $lte: lookforwardDate }
    });

    for (const candidate of candidates) {
        if (areEventsDuplicate(candidate, incomingEvent)) {
            logger.info(`Fuzzy match found: "${incomingEvent.title}" ↔ "${candidate.title}"`);
            return candidate;
        }
    }

    return null;
}


// ─── Core Save Logic ──────────────────────────────────────────────────

async function saveEvents(events: any[]) {
    for (const event of events) {
        try {
            // 1. Exact hash match
            const exactMatch = await Event.findOne({ eventHash: event.eventHash });
            if (exactMatch) {
                if (exactMatch.eventStatus !== event.eventStatus) {
                    await updateEventStatus(event.eventHash, event.eventStatus);
                    logger.info(`Updated status for exact match: "${event.title}"`);
                }
                continue;
            }

            // 2. Multi-factor fuzzy match
            const fuzzyMatch = await findFuzzyMatch(event);
            if (fuzzyMatch) {
                const incomingDate = new Date(event.date);
                const existingDate = new Date(fuzzyMatch.date);

                if (incomingDate > existingDate) {
                    // Later date → reschedule existing
                    fuzzyMatch.date = incomingDate;
                    fuzzyMatch.time = event.time;
                    fuzzyMatch.eventStatus = 'rescheduled' as IEvent['eventStatus'];
                    mergeEventDetails(fuzzyMatch, event);
                    await fuzzyMatch.save();
                    logger.info(`Rescheduled existing event: "${fuzzyMatch.title}" → new date: ${event.date}`);
                } else if (event.eventStatus === 'cancelled') {
                    fuzzyMatch.eventStatus = 'cancelled' as IEvent['eventStatus'];
                    await fuzzyMatch.save();
                    logger.info(`Cancelled existing event: "${fuzzyMatch.title}"`);
                } else {
                    // Merge any richer details into existing event
                    mergeEventDetails(fuzzyMatch, event);
                    await fuzzyMatch.save();
                    logger.info(`Merged duplicate into existing event: "${fuzzyMatch.title}"`);
                }
                continue;
            }

            // 3. No match at all → create new event
            await Event.create(event);
            logger.info(`Created new event: "${event.title}"`);

        } catch (error) {
            logger.error(`Error saving event "${event.title}"`, error);
        }
    }
}


async function updateEventStatus(eventHash: string, status: string) {
    try {
        const event = await Event.findOne({ eventHash });
        if (!event || event.isActive === false) {
            throw new Error("Event not found");
        }
        event.eventStatus = status as IEvent['eventStatus'];
        await event.save();
    } catch (error) {
        console.error("Error updating event status:", error);
    }
}


async function updateEvent(eventId: string, updatedEvent: IEvent) {
    try {
        const event = await Event.findById(eventId);
        if (!event || event.isActive === false) {
            throw new Error("Event not found");
        }
        event.title = updatedEvent.title ? updatedEvent.title : event.title;
        event.description = updatedEvent.description ? updatedEvent.description : event.description;
        event.eventType = updatedEvent.eventType ? updatedEvent.eventType : event.eventType;
        event.eventStatus = updatedEvent.eventStatus ? updatedEvent.eventStatus : event.eventStatus;
        event.priority = updatedEvent.priority ? updatedEvent.priority : event.priority;
        await event.save();
    } catch (error) {
        console.error("Error changing event status:", error);
    }
}


async function deleteEvent(eventId: string) {
    try {
        const event = await Event.findById(eventId);
        if (!event || event.isActive === false) {
            throw new Error("Event not found");
        }
        event.isActive = false;
        await event.save();
    } catch (error) {
        console.error("Error deleting event:", error);
    }
}

async function restoreEvent(eventId: string) {
    const event = await Event.findById(eventId);
    if (!event) throw new Error("Event not found");
    event.isActive = true;
    await event.save();
    return event;
}

async function getAllUpcomingEvents(tz: string = config.defaultTimeZone) {
    try {
        const startOfToday = todayStart(tz);
        const events = await Event.find({ isActive: true, date: { $gte: startOfToday } }).sort({ date: 1 });
        return deduplicateEventsList(events);
    } catch (error) {
        console.error("Error fetching events:", error);
    }
}

async function eventsByDate(date: string) {
    try {
        const events = await Event.find({ isActive: true, date: new Date(date) }).sort({ date: 1 });
        return deduplicateEventsList(events);
    } catch (error) {
        console.error("Error fetching events by date:", error);
    }
}

async function pastEvents(days: number, tz: string = config.defaultTimeZone) {
    try {
        const startOfToday = todayStart(tz);
        const startOfPast = addDays(startOfToday, -days);
        const events = await Event.find({ isActive: true, date: { $gte: startOfPast, $lt: startOfToday } }).sort({ date: 1 });
        return deduplicateEventsList(events);
    } catch (error) {
        console.error("Error fetching events:", error);
    }
}

async function eventsInRange(from: string, to: string) {
    const events = await Event.find({
        isActive: true,
        date: { $gte: new Date(from), $lte: new Date(to) }
    }).sort({ date: 1, time: 1 });
    return deduplicateEventsList(events);
}

async function allEvents(tz: string = config.defaultTimeZone) {
    try {
        const upcoming = await getAllUpcomingEvents(tz) || [];
        const past = await pastEvents(7, tz) || [];
        return { upcoming, past };
    } catch (error) {
        console.error("Error fetching events:", error);
    }
}


async function searchEvents(query: string) {
    try {
        const regex = new RegExp(query, 'i');
        const events = await Event.find({
            isActive: true,
            $or: [
                { title: regex },
                { description: regex },
                { eventType: regex },
                { eventStatus: regex },
                { priority: regex },
                { senderEmail: regex }
            ]
        }).sort({ date: 1 });
        return deduplicateEventsList(events);
    } catch (error) {
        console.error("Error searching events:", error);
    }
}

async function markMissedEvents(tz: string = config.defaultTimeZone) {
    try {
        const startOfToday = todayStart(tz);

        const result = await Event.updateMany(
            { isActive: true, eventStatus: 'pending', date: { $lt: startOfToday } },
            { $set: { eventStatus: 'missed' } }
        );

        if (result.modifiedCount > 0) {
            console.log(`Automatically marked ${result.modifiedCount} past events as missed.`);
        }
    } catch (error) {
        console.error("Error marking missed events:", error);
    }
}

/**
 * Scan database for existing duplicate events, merge details, and deactivate duplicates.
 */
async function cleanupDuplicateEvents(): Promise<number> {
    try {
        const events = await Event.find({ isActive: true }).sort({ date: 1, createdAt: 1 });
        const toDeactivate: string[] = [];
        const seen: any[] = [];

        for (const event of events) {
            let matched = false;
            for (const existing of seen) {
                if (areEventsDuplicate(existing, event)) {
                    matched = true;
                    mergeEventDetails(existing, event);
                    await existing.save();
                    toDeactivate.push(event._id.toString());
                    break;
                }
            }
            if (!matched) {
                seen.push(event);
            }
        }

        if (toDeactivate.length > 0) {
            await Event.updateMany(
                { _id: { $in: toDeactivate } },
                { $set: { isActive: false } }
            );
            logger.info(`Cleaned up and deactivated ${toDeactivate.length} duplicate events in DB`);
        }

        return toDeactivate.length;
    } catch (error) {
        logger.error("Error during duplicate events cleanup:", error);
        return 0;
    }
}

export {
    saveEvents,
    updateEventStatus,
    updateEvent,
    deleteEvent,
    restoreEvent,
    getAllUpcomingEvents,
    eventsByDate,
    pastEvents,
    allEvents,
    eventsInRange,
    searchEvents,
    markMissedEvents,
    cleanupDuplicateEvents,
    deduplicateEventsList,
    areEventsDuplicate
};

