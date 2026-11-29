import express, { Router } from "express";
import { getWrapUp, capture, getBrief, undeleteEvent, speak, transcribe, getEventsInRange, chat, changeEvent, removeEvent, getUpcomingEvents, getEventsByDate, getPastEvents, getAllEvents, loadNewEvents, loadNewEventsWebhook, search, getDailySummary } from "../controller/eventController";
import { getCalendarFeed } from "../controller/calendarController";


const router = Router();

router.put("/update/:eventId", changeEvent);
router.put("/remove/:eventId", removeEvent);
router.put("/restore/:eventId", undeleteEvent);
router.get("/upcoming", getUpcomingEvents);
router.get("/byDate/:date", getEventsByDate);
router.get("/past/:days", getPastEvents);
router.get("/all", getAllEvents);
router.get("/range", getEventsInRange);
router.get("/load", loadNewEvents);
router.get("/search", search);
router.get("/summary", getDailySummary);
router.get("/brief", getBrief);
router.get("/wrapup", getWrapUp);
// anything that isn't JSON (images, PDFs, text files from the iOS share sheet) arrives as raw bytes
router.post("/capture", express.raw({ type: (req) => !String(req.headers["content-type"] || "").includes("json"), limit: "20mb" }), capture);
router.post("/webhook", loadNewEventsWebhook);
router.post("/chat", chat);
router.post("/speak", speak);
router.post("/transcribe", express.raw({ type: "audio/*", limit: "10mb" }), transcribe);
router.get("/calendar.ics", getCalendarFeed);

export default router;