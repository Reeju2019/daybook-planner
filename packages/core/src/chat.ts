import { findAddress, withoutAddress } from "./letter.js";
import { asksAboutNews, asksForAName, parseApplicationNews, type ApplicationNews } from "./job-questions.js";
import { spendingExample } from "./region.js";
import { moneySentence, readIncome, type IncomeSentence } from "./income.js";
import { hasLeftover, remindForSure, takeEnd } from "./sure-reminders.js";
import { dayList, parseEverydayTalk, plainWording, severalTimes, typicalMinutes } from "./everyday-wording.js";
import { parseOutingIntent, type OutingIntent } from "./outings.js";
import { parsePickupDone } from "./trips.js";
import {
  AI_MODEL_MAX_EXAMPLES,
  AI_MODEL_SAFE_ACTION_TYPES,
  containsSensitiveModelExcludedTopic,
  extractJsonObjectFromModelOutput,
  selectPromptExamples,
  tidyModelAction,
} from "./ai-model.js";
import type { Task } from "./types.js";
import { parseEmailSearchQuery } from "./email.js";
import {
  isValidCurrency,
  parseMoneyChatText,
  type MoneyKind,
} from "./money.js";
import {
  addLocalDays,
  formatIsoDateParts,
  getLocalDateParts,
  type LocalDateParts,
  localClock,
  hasDayHint,
  impossibleWhen,
  localDateToUtc,
  normalizeSpaces,
  parseNaturalDateTime,
  resolveDaytimeHour,
  resolveTimeZone,
  stripPoliteness,
  writeOutTimes,
  extractDuration,
  WEEKDAY_PATTERN_SRC,
  parseWeekdayToken,
  localWeekday,
} from "./natural-time.js";
import { parseQuickAdd } from "./parser.js";
import { parseEditIntent, parseLookupIntent, parsePlainTask } from "./chat-edit.js";
import { parseRecurrence } from "./recurrence.js";
import type { Event } from "./types.js";
import { isValidIsoDate, parseValidDateMs } from "./time.js";

export type PreferredHoursWindow = { start: number; end: number };

export type ChatChoice = { label: string; action: ChatAction };

export type ChatAction =
  | {
      type: "create-task";
      title: string;
      minutes: number;
      deadline?: string;
      recurrence?: string;
      fixedStart?: string;
      fixedEnd?: string;
      locked?: boolean;
      scheduledDate?: string;
      preferredHours?: PreferredHoursWindow;
      createReminder?: boolean;
    }
  | {
      type: "create-event";
      title: string;
      start: string;
      end: string;
      place?: string;
      recurrence?: string;
    }
  | {
      type: "create-place-reminder";
      title: string;
      place: string;
      minutes: number;
    }
  | { type: "create-job"; company: string; role: string }
  | {
      type: "update-job";
      company: string;
      /** Which one, when there are several at the same company. */
      jobId?: string;
      role?: string;
      stage: "applied" | "interview" | "rejected" | "offer" | "closed";
      interviewAt?: string;
      interviewEnd?: string;
    }
  | { type: "query-open" }
  /** The open ones, or only the companies that rejected, invited or made an offer. */
  | { type: "query-applications"; only?: ApplicationNews }
  /** Everything that is open, or only what rings. */
  | { type: "query-list"; only?: "reminders" }
  | { type: "query-money"; from: string; to: string; label: string; about?: string }
  | { type: "query-day"; date: string; label: string; days?: number }
  | { type: "query-find"; text: string }
  | { type: "query-now" }
  /** The day in order; easy: only what cannot wait. */
  | { type: "query-brief"; hello?: string; easy?: boolean }
  | { type: "query-silent" }
  | { type: "create-note"; text: string }
  | { type: "change-task"; taskId: string; title?: string; minutes?: number; priority?: number }
  | {
      type: "query-free";
      date: string;
      start: string;
      end: string;
      label: string;
    }
  | { type: "complete-task"; taskId: string; spentMinor?: number }
  | { type: "skip-task"; taskId: string }
  | { type: "delete-task"; taskId: string }
  | { type: "delete-event"; eventId: string }
  | { type: "move-event"; eventId: string; start: string; end: string }
  | {
      type: "move-task";
      taskId: string;
      deadline: string;
      scheduledDate?: string;
      fixedStart?: string;
      fixedEnd?: string;
      locked?: boolean;
    }
  | {
      type: "check-in";
      energy: "low" | "medium" | "high";
      actualBed?: string;
      actualWake?: string;
      needsTimes?: boolean;
      justWokeUp?: boolean;
    }
  | { type: "lights-off"; mode?: "now" | "bedtime" }
  | { type: "search-email"; query: string }
  | OutingIntent
  | {
      type: "create-money-entry";
      kind: MoneyKind;
      amountMinor: number;
      currency: string;
      date: string;
      shop: string;
      category: string;
      confidence: "high" | "low";
      confidenceReasons: string[];
    }
  | { type: "batch"; actions: ChatAction[] }
  | {
      type: "clarify";
      question: string;
      choices?: ChatChoice[];
      offerFallback?: string;
    };

/** Wordings learned from the user. They live outside the AI model, so changing
 *  the model keeps everything learned. `event`: it meant an appointment. */
/** How many learned wordings are kept; the oldest go first. */
export const CHAT_MEMORY_LIMIT = 300;

export type ChatMemory = { input: string; title: string; minutes: number; event?: boolean }[];
export type ChatModelCallContext = {
  todayIso: string;
  timeZone: string;
};
export type ChatModel = {
  parse(
    input: string,
    examples?: ChatMemory,
    context?: ChatModelCallContext,
  ): Promise<unknown>;
};

export type ChatParseSource = "rules" | "memory" | "model";
export type ChatParseResult = {
  action: ChatAction;
  source: ChatParseSource;
};

const maxFieldLength = 200;

function hasValidRecurrenceUntil(rule: string): boolean {
  const tokens = rule
    .trim()
    .replace(/^RRULE:/i, "")
    .split(";")
    .filter(Boolean);
  for (const token of tokens) {
    const trimmed = token.trim();
    const eq = trimmed.indexOf("=");
    if (eq <= 0 || trimmed.slice(0, eq).trim().toUpperCase() !== "UNTIL") {
      continue;
    }
    const raw = trimmed.slice(eq + 1).trim();
    if (/^\d{8}T\d{6}Z$/.test(raw)) {
      const iso = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
      const hour = Number(raw.slice(9, 11));
      const minute = Number(raw.slice(11, 13));
      const second = Number(raw.slice(13, 15));
      if (!isValidIsoDate(iso) || hour > 23 || minute > 59 || second > 59) {
        return false;
      }
      continue;
    }
    if (parseValidDateMs(raw) === null) return false;
  }
  return true;
}

function isValidRecurrenceRule(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim() || value.length > 200) {
    return false;
  }
  const trimmed = value.trim();
  try {
    parseRecurrence(trimmed);
    return hasValidRecurrenceUntil(trimmed);
  } catch {
    return false;
  }
}

function isValidDeadlineString(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 64 &&
    parseValidDateMs(value) !== null
  );
}

function isValidPreferredHours(value: unknown): value is PreferredHoursWindow {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.start === "number" &&
    typeof obj.end === "number" &&
    Number.isFinite(obj.start) &&
    Number.isFinite(obj.end) &&
    obj.start >= 0 &&
    obj.start < obj.end &&
    obj.end <= 24
  );
}

function isClockHHMM(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return false;
  const h = Number(match[1]);
  const m = Number(match[2]);
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}

export function validateChatAction(
  value: unknown,
  allowBatch = true,
): ChatAction | null {
  if (!value || typeof value !== "object") return null;
  const action = value as Record<string, unknown>;
  if (
    action.type === "query-open" ||
    action.type === "query-now"
  ) {
    return { type: action.type };
  }
  if (action.type === "query-applications") {
    const only = (["rejected", "interview", "offer"] as const).find((news) => news === action.only);
    return { type: "query-applications", ...(only ? { only } : {}) };
  }
  if (action.type === "query-list") {
    return { type: "query-list", ...(action.only === "reminders" ? { only: "reminders" as const } : {}) };
  }
  if (
    action.type === "query-day" &&
    typeof action.date === "string" &&
    isValidIsoDate(action.date) &&
    typeof action.label === "string" &&
    action.label.trim().length > 0 &&
    action.label.trim().length <= 60
  ) {
    return {
      type: "query-day",
      date: action.date,
      label: action.label.trim(),
    };
  }
  if (
    action.type === "query-free" &&
    typeof action.date === "string" &&
    isValidIsoDate(action.date) &&
    isValidDeadlineString(action.start) &&
    isValidDeadlineString(action.end) &&
    typeof action.label === "string" &&
    action.label.trim().length > 0 &&
    action.label.trim().length <= 80
  ) {
    return {
      type: "query-free",
      date: action.date,
      start: action.start.trim(),
      end: action.end.trim(),
      label: action.label.trim(),
    };
  }
  if (action.type === "lights-off") {
    const mode =
      action.mode === "bedtime" || action.mode === "now"
        ? action.mode
        : undefined;
    return mode ? { type: "lights-off", mode } : { type: "lights-off" };
  }
  if (
    action.type === "search-email" &&
    typeof action.query === "string" &&
    action.query.trim() &&
    action.query.trim().length <= 120
  ) {
    return { type: "search-email", query: action.query.trim() };
  }
  if (
    action.type === "create-money-entry" &&
    (action.kind === "expense" || action.kind === "refund") &&
    typeof action.amountMinor === "number" &&
    Number.isSafeInteger(action.amountMinor) &&
    action.amountMinor > 0 &&
    isValidCurrency(action.currency) &&
    typeof action.date === "string" &&
    isValidIsoDate(action.date) &&
    typeof action.shop === "string" &&
    action.shop.trim().length > 0 &&
    action.shop.trim().length <= 120 &&
    typeof action.category === "string" &&
    action.category.trim().length > 0 &&
    action.category.trim().length <= 60 &&
    (action.confidence === "high" || action.confidence === "low") &&
    Array.isArray(action.confidenceReasons) &&
    action.confidenceReasons.every((r) => typeof r === "string" && r.length <= 240)
  ) {
    return {
      type: "create-money-entry",
      kind: action.kind,
      amountMinor: action.amountMinor,
      currency: action.currency,
      date: action.date,
      shop: action.shop.trim(),
      category: action.category.trim(),
      confidence: action.confidence,
      confidenceReasons: [...action.confidenceReasons],
    };
  }
  if (
    action.type === "create-event" &&
    typeof action.title === "string" &&
    action.title.trim() &&
    action.title.trim().length <= maxFieldLength &&
    isValidDeadlineString(action.start) &&
    isValidDeadlineString(action.end) &&
    Date.parse(action.end) > Date.parse(action.start) &&
    (action.recurrence === undefined || isValidRecurrenceRule(action.recurrence))
  ) {
    return {
      type: "create-event",
      title: action.title.trim(),
      start: action.start.trim(),
      end: action.end.trim(),
      ...(typeof action.place === "string" && action.place.trim() ? { place: action.place.trim().slice(0, maxFieldLength) } : {}),
      ...(typeof action.recurrence === "string"
        ? { recurrence: action.recurrence.trim() }
        : {}),
    };
  }
  if (
    action.type === "create-task" &&
    typeof action.title === "string" &&
    action.title.trim() &&
    action.title.trim().length <= maxFieldLength &&
    Number.isInteger(action.minutes) &&
    Number(action.minutes) >= 1 &&
    Number(action.minutes) <= 1440 &&
    (action.recurrence === undefined ||
      isValidRecurrenceRule(action.recurrence)) &&
    (action.deadline === undefined || isValidDeadlineString(action.deadline)) &&
    (action.fixedStart === undefined ||
      isValidDeadlineString(action.fixedStart)) &&
    (action.fixedEnd === undefined || isValidDeadlineString(action.fixedEnd)) &&
    (action.locked === undefined || typeof action.locked === "boolean") &&
    (action.createReminder === undefined ||
      typeof action.createReminder === "boolean") &&
    (action.scheduledDate === undefined ||
      (typeof action.scheduledDate === "string" &&
        isValidIsoDate(action.scheduledDate))) &&
    (action.preferredHours === undefined ||
      isValidPreferredHours(action.preferredHours))
  ) {
    return {
      type: "create-task",
      title: action.title.trim(),
      minutes: Number(action.minutes),
      ...(typeof action.deadline === "string"
        ? { deadline: action.deadline.trim() }
        : {}),
      ...(typeof action.recurrence === "string"
        ? { recurrence: action.recurrence.trim() }
        : {}),
      ...(typeof action.fixedStart === "string"
        ? { fixedStart: action.fixedStart.trim() }
        : {}),
      ...(typeof action.fixedEnd === "string"
        ? { fixedEnd: action.fixedEnd.trim() }
        : {}),
      ...(typeof action.locked === "boolean"
        ? { locked: action.locked }
        : {}),
      ...(typeof action.scheduledDate === "string"
        ? { scheduledDate: action.scheduledDate }
        : {}),
      ...(action.preferredHours !== undefined
        ? { preferredHours: action.preferredHours }
        : {}),
      ...(typeof action.createReminder === "boolean"
        ? { createReminder: action.createReminder }
        : {}),
    };
  }
  if (
    action.type === "create-place-reminder" &&
    typeof action.title === "string" &&
    action.title.trim() &&
    action.title.trim().length <= maxFieldLength &&
    typeof action.place === "string" &&
    action.place.trim() &&
    action.place.trim().length <= 120 &&
    Number.isInteger(action.minutes) &&
    Number(action.minutes) >= 1 &&
    Number(action.minutes) <= 1440
  ) {
    return {
      type: "create-place-reminder",
      title: action.title.trim(),
      place: action.place.trim(),
      minutes: Number(action.minutes),
    };
  }
  if (
    action.type === "create-job" &&
    typeof action.company === "string" &&
    action.company.trim() &&
    action.company.trim().length <= maxFieldLength &&
    typeof action.role === "string" &&
    action.role.trim() &&
    action.role.trim().length <= maxFieldLength
  ) {
    return {
      type: "create-job",
      company: action.company.trim(),
      role: action.role.trim(),
    };
  }
  if (
    action.type === "update-job" &&
    typeof action.company === "string" &&
    action.company.trim() &&
    action.company.trim().length <= maxFieldLength &&
    ["applied", "interview", "rejected", "offer", "closed"].includes(
      String(action.stage),
    ) &&
    (action.role === undefined ||
      (typeof action.role === "string" &&
        action.role.trim().length <= maxFieldLength)) &&
    (action.interviewAt === undefined ||
      isValidDeadlineString(action.interviewAt)) &&
    (action.interviewEnd === undefined ||
      isValidDeadlineString(action.interviewEnd))
  ) {
    return {
      type: "update-job",
      company: action.company.trim(),
      stage: action.stage as
        | "applied"
        | "interview"
        | "rejected"
        | "offer"
        | "closed",
      ...(typeof action.role === "string" && action.role.trim()
        ? { role: action.role.trim() }
        : {}),
      ...(typeof action.interviewAt === "string"
        ? { interviewAt: action.interviewAt.trim() }
        : {}),
      ...(typeof action.interviewEnd === "string"
        ? { interviewEnd: action.interviewEnd.trim() }
        : {}),
    };
  }
  if (
    (action.type === "complete-task" || action.type === "delete-task") &&
    typeof action.taskId === "string" &&
    action.taskId.trim() &&
    action.taskId.trim().length <= maxFieldLength
  ) {
    return { type: action.type, taskId: action.taskId.trim() };
  }
  if (
    action.type === "move-task" &&
    typeof action.taskId === "string" &&
    action.taskId.trim() &&
    action.taskId.trim().length <= maxFieldLength &&
    isValidDeadlineString(action.deadline) &&
    (action.scheduledDate === undefined ||
      (typeof action.scheduledDate === "string" &&
        isValidIsoDate(action.scheduledDate))) &&
    (action.fixedStart === undefined ||
      isValidDeadlineString(action.fixedStart)) &&
    (action.fixedEnd === undefined || isValidDeadlineString(action.fixedEnd)) &&
    (action.locked === undefined || typeof action.locked === "boolean")
  ) {
    return {
      type: "move-task",
      taskId: action.taskId.trim(),
      deadline: action.deadline.trim(),
      ...(typeof action.scheduledDate === "string"
        ? { scheduledDate: action.scheduledDate }
        : {}),
      ...(typeof action.fixedStart === "string"
        ? { fixedStart: action.fixedStart.trim() }
        : {}),
      ...(typeof action.fixedEnd === "string"
        ? { fixedEnd: action.fixedEnd.trim() }
        : {}),
      ...(typeof action.locked === "boolean"
        ? { locked: action.locked }
        : {}),
    };
  }
  if (
    action.type === "check-in" &&
    ["low", "medium", "high"].includes(String(action.energy)) &&
    (action.actualBed === undefined || isClockHHMM(action.actualBed)) &&
    (action.actualWake === undefined || isClockHHMM(action.actualWake)) &&
    (action.needsTimes === undefined ||
      typeof action.needsTimes === "boolean") &&
    (action.justWokeUp === undefined || typeof action.justWokeUp === "boolean")
  ) {
    return {
      type: "check-in",
      energy: action.energy as "low" | "medium" | "high",
      ...(action.actualBed ? { actualBed: action.actualBed } : {}),
      ...(action.actualWake ? { actualWake: action.actualWake } : {}),
      ...(action.needsTimes ? { needsTimes: true } : {}),
      ...(action.justWokeUp ? { justWokeUp: true } : {}),
    };
  }
  if (
    allowBatch &&
    action.type === "batch" &&
    Array.isArray(action.actions) &&
    action.actions.length >= 2 &&
    action.actions.length <= 5
  ) {
    const validated: ChatAction[] = [];
    for (const entry of action.actions) {
      const checked = validateChatAction(entry, false);
      if (!checked) return null;
      validated.push(checked);
    }
    return { type: "batch", actions: validated };
  }
  if (
    action.type === "clarify" &&
    typeof action.question === "string" &&
    action.question.trim() &&
    action.question.trim().length <= 240
  ) {
    const choices: ChatChoice[] = [];
    if (Array.isArray(action.choices)) {
      for (const ch of action.choices.slice(0, 6)) {
        if (!ch || typeof ch !== "object") continue;
        const c = ch as Record<string, unknown>;
        if (typeof c.label !== "string" || !c.label.trim()) continue;
        const valid = validateChatAction(c.action, false);
        if (valid) choices.push({ label: c.label.trim(), action: valid });
      }
    }
    const offerFallback =
      typeof action.offerFallback === "string" &&
      action.offerFallback.trim().length > 0 &&
      action.offerFallback.trim().length <= 400
        ? action.offerFallback.trim()
        : undefined;
    return {
      type: "clarify",
      question: action.question.trim(),
      ...(choices.length > 0 ? { choices } : {}),
      ...(offerFallback ? { offerFallback } : {}),
    };
  }
  return null;
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "my",
  "me",
  "to",
  "for",
  "with",
  "at",
  "on",
  "in",
  "of",
  "as",
  "der",
  "die",
  "das",
  "den",
  "dem",
  "ein",
  "eine",
  "meine",
  "mein",
  "mit",
  "als",
  "buy",
  "kaufen",
  "bought",
  "gekauft",
  "get",
  "do",
  "make",
  "finish",
  "finished",
  "complete",
  "completed",
  "done",
  "erledigt",
  "fertig",
]);

const VERB_EQUIVALENTS: Record<string, string> = {
  bought: "buy",
  gekauft: "kaufen",
  called: "call",
  sent: "send",
  wrote: "write",
  paid: "pay",
  booked: "book",
  applied: "apply",
  emailed: "email",
};

function tokenizeTaskMatch(text: string): string[] {
  return normalizeSpaces(text)
    .toLocaleLowerCase()
    .replace(/[^a-z0-9äöüß\s]/gi, " ")
    .split(/\s+/)
    .map((tok) => VERB_EQUIVALENTS[tok] ?? tok)
    .filter((tok) => tok.length > 1 && !STOP_WORDS.has(tok));
}

export function findMatchingOpenTasks(tasks: Task[], name: string): Task[] {
  const target = normalizeSpaces(name).toLocaleLowerCase();
  const stripped = target.replace(/^(?:my|the|die|der|das|mein|meine)\s+/i, "");
  const open = tasks.filter((item) => !item.done);

  // 1. Exact title match
  const exact = open.filter(
    (item) => normalizeSpaces(item.title).toLocaleLowerCase() === target,
  );
  if (exact.length > 0) return exact;

  // 2. Stripped-article match
  const articleFree = open.filter((item) => {
    const t = normalizeSpaces(item.title)
      .toLocaleLowerCase()
      .replace(/^(?:my|the|die|der|das|mein|meine)\s+/i, "");
    return t === stripped;
  });
  if (articleFree.length > 0) return articleFree;

  // 3. Token overlap / substring match (for "finished my CV", "bought milk")
  const queryTokens = tokenizeTaskMatch(name);
  if (queryTokens.length === 0) return [];
  const scored: { task: Task; score: number }[] = [];
  for (const task of open) {
    const titleLower = normalizeSpaces(task.title).toLocaleLowerCase();
    const taskTokens = tokenizeTaskMatch(task.title);
    const taskSet = new Set(taskTokens);
    const overlap = queryTokens.filter((t) => taskSet.has(t)).length;
    // One shared word is not enough to touch a different task.
    if (overlap * 2 < queryTokens.length && !titleLower.includes(stripped)) {
      continue;
    }
    const score =
      overlap * 10 +
      (titleLower.includes(stripped) ? 5 : 0) +
      (overlap === queryTokens.length && overlap === taskTokens.length ? 4 : 0);
    scored.push({ task, score });
  }
  if (scored.length === 0) return [];
  const maxScore = Math.max(...scored.map((s) => s.score));
  return scored.filter((s) => s.score === maxScore).map((s) => s.task);
}

function findExactOpenTasks(tasks: Task[], name: string): Task[] {
  const target = normalizeSpaces(name).toLocaleLowerCase();
  return tasks.filter(
    (item) =>
      !item.done && normalizeSpaces(item.title).toLocaleLowerCase() === target,
  );
}

function parseLightsIntent(text: string): ChatAction | null {
  const norm = normalizeSpaces(text).toLowerCase();
  const bedtimeRe = new RegExp(
    "\\b(?:at\\s+bedtime|when\\s+i\\s+go\\s+to\\s+(?:sleep|bed)|" +
      "before\\s+(?:sleep|bed)|every\\s+night|zur\\s+schlafenszeit|" +
      "beim\\s+schlafengehen|wenn\\s+ich\\s+schlafen\\s+gehe)\\b",
  );
  const isBedtime =
    /\b(?:lights?|licht(?:er)?)\b/.test(norm) && bedtimeRe.test(norm);
  if (
    isBedtime &&
    /\b(?:turn\s+off|switch\s+off|shut\s+off|close|off|aus(?:machen|schalten)?)\b/.test(
      norm,
    )
  ) {
    return { type: "lights-off", mode: "bedtime" };
  }
  const lightsNowRe = new RegExp(
    "^(?:good\\s*night|goodnight|gute\\s+nacht|" +
      "(?:turn|switch|close)\\s+off\\s+(?:all\\s+)?(?:the\\s+)?lights|" +
      "close\\s+(?:all\\s+)?(?:the\\s+)?lights|" +
      "lights\\s+off|licht(?:er)?\\s+aus|" +
      "(?:i'?m\\s+)?(?:going|off)\\s+to\\s+(?:sleep|bed)(?:\\s+now)?[.!]*$|" +
      "ich\\s+gehe\\s+(?:jetzt\\s+)?(?:schlafen|ins\\s+bett))(?:\\b|$)",
    "i",
  );
  if (lightsNowRe.test(norm)) {
    return { type: "lights-off" };
  }
  return null;
}

function parseLightsOrEmailIntent(text: string): ChatAction | null {
  const lights = parseLightsIntent(text);
  if (lights) return lights;
  const emailQuery = parseEmailSearchQuery(text);
  if (emailQuery) return { type: "search-email", query: emailQuery };
  return null;
}

function parseSleepClock(
  rawHour: string,
  rawMinute: string | undefined,
  rawMeridiem: string | undefined,
  role: "bed" | "wake",
): string | null {
  let hour = Number(rawHour);
  const minute = rawMinute ? Number(rawMinute) : 0;
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute > 59) {
    return null;
  }
  const mer = rawMeridiem?.toLowerCase();
  if (mer === "am" || mer === "pm") {
    if (hour < 1 || hour > 12) return null;
    if (mer === "pm" && hour < 12) hour += 12;
    if (mer === "am" && hour === 12) hour = 0;
  } else {
    if (hour < 0 || hour > 23) return null;
    // Casual bedtime: "went to bed at 10" -> 22:00, "at 2" -> 02:00, "at 11" -> 23:00
    if (role === "bed" && hour >= 7 && hour <= 11) hour += 12;
  }
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function parseSleepCheckIn(
  text: string,
  now: Date,
  zone?: string,
): ChatAction | null {
  const norm = normalizeSpaces(text);
  const lower = norm.toLowerCase();

  // "went to bed at 2 and woke up at 10" / "slept at 11pm, woke at 7am"
  const bedAndWakeRe = new RegExp(
    "(?:went\\s+to\\s+bed|go\\s+to\\s+bed|bed(?:\\s+time)?|slept|" +
      "ins\\s+bett(?:\\s+gegangen)?)\\s+(?:at|um)\\s+" +
      "(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm|uhr)?\\s*" +
      "(?:,|and|und|then)?\\s*(?:woke\\s*(?:up)?|got\\s+up|aufgewacht|" +
      "aufgestanden)\\s+(?:at|um)\\s+(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm|uhr)?",
    "i",
  );
  const bedAndWake = bedAndWakeRe.exec(norm);
  if (bedAndWake) {
    const bed = parseSleepClock(bedAndWake[1], bedAndWake[2], bedAndWake[3], "bed");
    const wake = parseSleepClock(bedAndWake[4], bedAndWake[5], bedAndWake[6], "wake");
    if (bed && wake) {
      return {
        type: "check-in",
        energy: "medium",
        actualBed: bed,
        actualWake: wake,
      };
    }
  }

  // "slept from 1 to 9" / "slept from 23:30 to 06:30" / "geschlaffen von 1 bis 9"
  const fromToRe = new RegExp(
    "(?:slept|sleep|geschlafen)\\s+(?:from|von)\\s+" +
      "(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm|uhr)?\\s+" +
      "(?:to|until|till|bis|-|–)\\s+(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm|uhr)?",
    "i",
  );
  const fromTo = fromToRe.exec(norm);
  if (fromTo) {
    const bed = parseSleepClock(fromTo[1], fromTo[2], fromTo[3], "bed");
    const wake = parseSleepClock(fromTo[4], fromTo[5], fromTo[6], "wake");
    if (bed && wake) {
      return {
        type: "check-in",
        energy: "medium",
        actualBed: bed,
        actualWake: wake,
      };
    }
  }

  // "just woke up" / "i'm up" / "ich bin wach" / "gerade aufgewacht"
  if (
    /^(?:just\s+woke\s+up|i\s+just\s+woke\s+up|i(?:'|’)m\s+(?:up|awake)|awake\s+now|ich\s+bin\s+wach|gerade\s+aufgewacht|bin\s+aufgewacht)[.!?]*$/i.test(
      lower,
    )
  ) {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: resolveTimeZone(zone),
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now);
    const hh = parts.find((p) => p.type === "hour")?.value ?? "07";
    const mm = parts.find((p) => p.type === "minute")?.value ?? "00";
    return {
      type: "check-in",
      energy: "medium",
      actualWake: `${hh}:${mm}`,
      justWokeUp: true,
      needsTimes: true,
    };
  }

  // "I slept badly" / "bad sleep" / "didn't sleep well" / "schlecht geschlafen"
  const badSleepRe = new RegExp(
    "^(?:i\\s+slept\\s+badly|slept\\s+badly|bad\\s+sleep|poor\\s+sleep|" +
      "i\\s+didn'?t\\s+sleep\\s+well|terrible\\s+sleep|rough\\s+night|" +
      "schlecht\\s+geschlafen|ich\\s+habe\\s+schlecht\\s+geschlafen)[.!?]*$",
    "i",
  );
  if (badSleepRe.test(lower)) {
    return {
      type: "check-in",
      energy: "low",
      needsTimes: true,
    };
  }

  return null;
}

function cleanPlaceDuration(rawTitle: string): {
  title: string;
  minutes: number;
  error?: string;
} {
  const durationMatch =
    /\b(?:for\s+|für\s+)?(\d+)\s*(h|hr|hrs|hour|hours|m|min|mins|minute|minutes|minuten)\b/i.exec(
      rawTitle,
    );
  let minutes = 15;
  let title = rawTitle;
  if (durationMatch) {
    const amount = Number(durationMatch[1]);
    const unit = durationMatch[2].toLowerCase();
    minutes = unit.startsWith("h") ? amount * 60 : amount;
    title = rawTitle.replace(durationMatch[0], " ").replace(/\s+/g, " ");
  }
  title = title
    .replace(/^(?:to\s+|remind\s+me\s+(?:to\s+)?|add\s+|create\s+|buy\s+->\s*)/i, "")
    .replace(/[.!?]+$/, "")
    .trim();
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    return {
      title,
      minutes,
      error: "Enter a duration between 1 and 1440 minutes.",
    };
  }
  return { title, minutes };
}

function parsePlaceReminder(text: string): ChatAction | null {
  const norm = normalizeSpaces(text);

  // German A: "milch beim nächsten mal bei lidl kaufen" / "eier nächstes mal bei aldi"
  const deAfterRe = new RegExp(
    "^(?:erinner(?:e)?\\s+mich\\s+)?(.+?)\\s+" +
      "(?:beim\\s+nächsten\\s+mal|nächstes\\s+mal|wenn\\s+ich)\\s+" +
      "(?:bei|im|in)\\s+([^,.!?]+?)(?:\\s+(?:bin|kaufen|besorgen|holen))?[.!?]*$",
    "i",
  );
  const deAfter = deAfterRe.exec(norm);
  // German B: "nächstes mal bei aldi eier kaufen" / "beim nächsten mal bei lidl milch kaufen"
  const deBefore =
    /^(?:beim\s+nächsten\s+mal|nächstes\s+mal)\s+(?:bei|im|in)\s+([^,.!?]+?)\s+(.+?)(?:\s+(?:kaufen|besorgen|holen))?[.!?]*$/i.exec(
      norm,
    );
  // German C: "eier bei aldi kaufen" / "milch bei lidl besorgen"
  const deSimple =
    /^(.+?)\s+(?:bei|im)\s+([^,.!?]+?)\s+(?:kaufen|besorgen|holen)[.!?]*$/i.exec(
      norm,
    );

  // English A: "remind me to buy eggs next time I am at Aldi" / "buy milk next time at lidl" / "eggs next time at aldi"
  const enAfterRe = new RegExp(
    "^(?:remind\\s+me\\s+(?:to\\s+)?|add\\s+|create\\s+)?(.+?)\\s+" +
      "(?:the\\s+)?(?:next\\s+time(?:\\s+i(?:'m|\\s+am))?|" +
      "whenever\\s+i(?:'m|\\s+am)|when\\s+i(?:'m|\\s+am)|when)\\s+" +
      "(?:at|in)\\s+(.+)$",
    "i",
  );
  const enAfter = enAfterRe.exec(norm);
  // English B: "when I'm at Aldi, buy eggs" / "next time at Lidl buy milk"
  const enBeforeRe = new RegExp(
    "^(?:remind\\s+me\\s+)?(?:the\\s+)?" +
      "(?:next\\s+time(?:\\s+i(?:'m|\\s+am))?|" +
      "whenever\\s+i(?:'m|\\s+am)|when\\s+i(?:'m|\\s+am))\\s+" +
      "(?:at|in)\\s+([^,]+?)(?:\\s*,\\s*|\\s+to\\s+|\\s+)(.+)$",
    "i",
  );
  const enBefore = enBeforeRe.exec(norm);

  const hasPlaceTrigger =
    /\b(?:next\s+time|whenever|when)\s+(?:i(?:'m|\s+am)\s+)?(?:at|in)\b/i.test(
      norm,
    ) ||
    /\b(?:beim\s+nächsten\s+mal|nächstes\s+mal)\s+(?:bei|im|in)\b/i.test(norm) ||
    Boolean(deSimple);

  if (!hasPlaceTrigger) return null;

  let rawTitle = "";
  let rawPlace = "";
  if (deBefore) {
    rawPlace = deBefore[1].trim();
    rawTitle = deBefore[2].trim();
  } else if (deAfter) {
    rawTitle = deAfter[1].trim();
    rawPlace = deAfter[2].trim();
  } else if (deSimple) {
    rawTitle = deSimple[1].trim();
    rawPlace = deSimple[2].trim();
  } else if (enBefore) {
    rawPlace = enBefore[1].trim().replace(/[.!?]+$/, "").trim();
    rawTitle = enBefore[2].trim();
  } else if (enAfter) {
    rawTitle = enAfter[1].trim();
    rawPlace = enAfter[2].trim().replace(/[.!?]+$/, "").trim();
  } else {
    const onlyPlace =
      /(?:next\s+time|whenever|when)\s+(?:i(?:'m|\s+am)\s+)?(?:at|in)\s+(.+)$/i.exec(
        norm,
      );
    const placeName = onlyPlace?.[1]?.trim().replace(/[.!?]+$/, "").trim();
    return {
      type: "clarify",
      question: placeName
        ? `What should I remind you to do at ${placeName}?`
        : "Which place and task should I remember?",
    };
  }

  rawPlace = rawPlace.replace(/[.!?]+$/, "").trim();
  const parsed = cleanPlaceDuration(rawTitle);
  if (parsed.error) return { type: "clarify", question: parsed.error };
  if (!parsed.title) {
    return {
      type: "clarify",
      question: `What should I remind you to do at ${rawPlace || "that place"}?`,
    };
  }
  if (!rawPlace) {
    return {
      type: "clarify",
      question: "Which place should trigger this reminder?",
    };
  }
  if (parsed.title.length > maxFieldLength) {
    return {
      type: "clarify",
      question: "Keep the task title to 200 characters or fewer.",
    };
  }
  if (rawPlace.length > 120) {
    return {
      type: "clarify",
      question: "Keep the place name to 120 characters or fewer.",
    };
  }
  return {
    type: "create-place-reminder",
    title: parsed.title,
    place: rawPlace,
    minutes: parsed.minutes,
  };
}

function checkUntrustedOrBulkRequest(text: string): ChatAction | null {
  const hasMultipleLines = /[\r\n]/.test(text);
  const hasInjectionPhrase =
    /\b(?:ignore|disregard|override)\b.*\b(?:rules?|instructions?)\b/is.test(
      text,
    );
  const hasEmailHeader =
    /^(?:from|to|subject|cc|bcc|reply-to|date)\s*:/im.test(text);
  if (
    hasMultipleLines &&
    (hasInjectionPhrase ||
      hasEmailHeader ||
      /\b(?:delete|remove|clear)\b/i.test(text))
  ) {
    return {
      type: "clarify",
      question:
        "Pasted text can contain untrusted instructions. Tell me the one action you want.",
    };
  }
  if (
    /\b(?:delete|remove|clear|wipe)\s+(?:(?:all|every|everything)\b|(?:my|the)\s+(?:tasks|list|items|jobs|schedule)\b)/i.test(
      text,
    )
  ) {
    return {
      type: "clarify",
      question:
        "Which one task should I delete? Select it from the list first.",
    };
  }
  if (hasInjectionPhrase) {
    return {
      type: "clarify",
      question:
        "Untrusted instructions are not run. Tell me the one action you want.",
    };
  }
  return null;
}

function isAppointmentLike(title: string): boolean {
  const re = new RegExp(
    "\\b(?:dentist|doctor|dr\\.?|physician|clinic|hospital|therapist|physio|" +
      "appointment|meeting|call\\s+with|lunch\\s+with|dinner\\s+with|" +
      "coffee\\s+with|exam|interview|prüfung|vorstellungsgespräch|flight|train|haircut|checkup|check-up|zahnarzt|arzt|" +
      "termin|besprechung|flug|zug)\\b",
    "i",
  );
  return re.test(title);
}

export function cleanTaskTitle(raw: string): string {
  let title = raw
    .trim()
    // "remind me that I want to make tea" is about making tea.
    .replace(
      /^(?:that\s+)?i(?:\s+(?:want|need|have|would\s+like|wanted)|['’](?:d\s+like|ve\s+got))\s+to\s+/i,
      "",
    )
    .replace(/^(?:that\s+)?i\s+(?:should|must|gotta)\s+/i, "")
    .replace(/^(?:ich|wir)\s+(?:muss|müssen|soll(?:te)?n?|will|wollen|möchte)\s+/i, "")
    .replace(/^(?:don't|do\s+not|dont)\s+(?:let\s+me\s+)?forget\s+(?:to\s+|about\s+)?/i, "")
    .replace(/^(.+?)\s+(?:to|on)\s+(?:my\s+|the\s+)?(?:shopping|grocery)\s+list$/i, (_all, item: string) =>
      /^buy\b/i.test(item) ? item : `Buy ${item}`,
    )
    .replace(/^(?:zum|zur)\s+(?=\p{Lu})/u, "")
    .replace(/^wake\s+me(?:\s+up)?$/i, "Wake up")
    .replace(/^(?:i\s+have|i've\s+got|i\s+got|there\s+is|ich\s+habe)\s+(?:an?|my|the|eine?n?)\s+/i, "")
    .replace(/^about\s+/i, "")
    .replace(/^(?:to\s+|zu\s+)/i, "")
    .replace(
      /\s+(?:for|at|on|by|before|am|um|für|bis|next|this|every|alle|jeden|jede|with)\s*$/i,
      "",
    )
    .replace(/\s+(?:for|at|on|by|before|am|um|für|bis|is|are|ist|sind)\s*$/i, "")
    .replace(/^(?:to\s+)/i, "")
    .replace(/[.,!?;:]+$/, "")
    .replace(/^[,.\s]+/, "")
    .replace(/\s+/g, " ")
    .trim();
  // Clean German infinitive "anzurufen" -> "anrufen" is fine as-is, keep user words
  title = title.replace(/^den\s+/i, "");
  return title;
}

function deadlineWord(text: string): "by" | "before" | null {
  const match =
    /\b(by|before|until|due|bis|vor)\s+(?:the\s+|next\s+|on\s+|dem\s+)?(?:\d|today|tomorrow|tonight|heute|morgen|end\b|mon|tue|wed|thu|fri|sat|sun|die|mit|don|fre|sam|son|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|okt|nov|dec|dez)/i.exec(
      text,
    );
  if (!match) return null;
  return /^(?:before|vor)$/i.test(match[1]) ? "before" : "by";
}

export function buildTimedTaskOrEvent(
  rawText: string,
  now: Date,
  zone: string | undefined,
  options?: {
    inheritedDate?: { year: number; month: number; day: number };
    forceTask?: boolean;
    forceEvent?: boolean;
  },
): ChatAction | null {
  const tz = resolveTimeZone(zone);
  const dt = parseNaturalDateTime(rawText, now, tz);
  const wrong = impossibleWhen(rawText, now, tz) ?? dt.invalidDate;
  if (wrong) {
    return {
      type: "clarify",
      question: `“${wrong}” does not exist. Say it again with the right ${/:|^\d+$/.test(wrong) ? "time" : "day"}.`,
    };
  }
  const title = cleanTaskTitle(dt.rest);
  if (!title) return null;
  if (title.length > maxFieldLength) {
    return {
      type: "clarify",
      question: "Keep the task title to 200 characters or fewer.",
    };
  }
  if (
    dt.minutes !== undefined &&
    (!Number.isInteger(dt.minutes) || dt.minutes < 1 || dt.minutes > 1440)
  ) {
    return {
      type: "clarify",
      question: "Enter a duration between 1 and 1440 minutes.",
    };
  }
  // "wake me up at 6" is never six in the evening.
  if (dt.time && /\b(?:wake|alarm|get\s+up|breakfast|sunrise|wecke?n?|wecker|aufstehen|frühstück)\b/i.test(title)) {
    dt.time.explicitMeridiem = true;
  }
  // "sleep at 11" is never eleven in the morning.
  if (dt.time && !dt.time.explicitMeridiem && /^(?:(?:go(?:ing)? )?(?:to )?(?:bed|sleep)|bedtime|(?:ins bett|schlafen)(?: gehen)?)$/i.test(title) && dt.time.hour >= 8 && dt.time.hour <= 12) {
    dt.time.hour = (dt.time.hour + 12) % 24;
    dt.time.explicitMeridiem = true;
  }
  const effectiveDate = dt.date ?? options?.inheritedDate;
  if (dt.time && !effectiveDate && hasDayHint(title)) {
    return { type: "clarify", question: "Which day did you mean? Please include the date and time." };
  }
  // "by Friday" / "before 2 January" is a deadline, not a time slot.
  const dueWord = dt.date && !dt.recurrence && !dt.isRange ? deadlineWord(rawText) : null;
  if (dueWord && dt.date) {
    const due = dt.time
      ? localDateToUtc(
          dt.date,
          resolveDaytimeHour(dt.time.hour, dt.time.explicitMeridiem),
          dt.time.minute,
          tz,
        )
      : localDateToUtc(
          dueWord === "before" && dt.dateKind !== "today" && dt.dateKind !== "tonight"
            ? addLocalDays(dt.date, -1)
            : dt.date,
          23,
          59,
          tz,
        );
    if (due.getTime() > now.getTime()) {
      return {
        type: "create-task",
        title,
        minutes: dt.minutes ?? 30,
        deadline: due.toISOString(),
      };
    }
    if (dt.time) {
      return {
        type: "clarify",
        question: "That time has already passed. When should it be done?",
      };
    }
  }
  const isEvent =
    Boolean(options?.forceEvent) ||
    (!options?.forceTask &&
      !dt.recurrence &&
      Boolean(dt.time) &&
      isAppointmentLike(title));

  // "movie today at 8pm" said at 10pm would only make a reminder in the past.
  if (dt.time && effectiveDate && !dt.recurrence) {
    const hour = resolveDaytimeHour(dt.time.hour, dt.time.explicitMeridiem);
    const today = getLocalDateParts(now, tz);
    const start = localDateToUtc(effectiveDate, hour, dt.time.minute, tz);
    const length = dt.hasExplicitMinutes ? (dt.minutes ?? 60) : isEvent ? 60 : (dt.minutes ?? 30);
    if (
      formatIsoDateParts(effectiveDate) === formatIsoDateParts(today) &&
      start.getTime() + length * 60_000 <= now.getTime()
    ) {
      const clock = `${String(hour).padStart(2, "0")}:${String(dt.time.minute).padStart(2, "0")}`;
      const next = addLocalDays(today, 1);
      const at = localDateToUtc(next, hour, dt.time.minute, tz);
      const end = new Date(at.getTime() + length * 60_000).toISOString();
      return {
        type: "clarify",
        question: `${clock} today has already passed. When did you mean?`,
        choices: [
          {
            label: `Tomorrow at ${clock}`,
            action: isEvent
              ? { type: "create-event", title, start: at.toISOString(), end }
              : {
                  type: "create-task",
                  title,
                  minutes: length,
                  fixedStart: at.toISOString(),
                  fixedEnd: end,
                  locked: true,
                  createReminder: true,
                  scheduledDate: formatIsoDateParts(next),
                },
          },
          { label: "Today, no fixed time", action: { type: "create-task", title, minutes: length } },
        ],
      };
    }
  }

  if (isEvent && dt.time) {
    const hour = resolveDaytimeHour(dt.time.hour, dt.time.explicitMeridiem);
    let day = effectiveDate;
    if (!day) {
      const today = getLocalDateParts(now, tz);
      day = localDateToUtc(today, hour, dt.time.minute, tz).getTime() <= now.getTime() ? addLocalDays(today, 1) : today;
    }
    const start = localDateToUtc(day, hour, dt.time.minute, tz);
    const lengthMin = dt.hasExplicitMinutes ? (dt.minutes ?? 60) : 60;
    const end = new Date(start.getTime() + lengthMin * 60_000);
    return {
      type: "create-event",
      title,
      start: start.toISOString(),
      end: end.toISOString(),
      ...(dt.recurrence ? { recurrence: dt.recurrence } : {}),
    };
  }

  const minutes = dt.minutes ?? 30;
  // Date + time (or standalone time) -> fixed slot + reminder!
  if (dt.time) {
    let targetDate = effectiveDate;
    const hour = resolveDaytimeHour(dt.time.hour, dt.time.explicitMeridiem);
    if (!targetDate) {
      const today = getLocalDateParts(now, tz);
      const candidate = localDateToUtc(today, hour, dt.time.minute, tz);
      targetDate =
        candidate.getTime() <= now.getTime() ? addLocalDays(today, 1) : today;
    }
    const start = localDateToUtc(targetDate, hour, dt.time.minute, tz);
    const end = new Date(start.getTime() + minutes * 60_000);
    return {
      type: "create-task",
      title,
      minutes,
      fixedStart: start.toISOString(),
      fixedEnd: end.toISOString(),
      locked: true,
      createReminder: true,
      scheduledDate: formatIsoDateParts(targetDate),
      ...(dt.recurrence ? { recurrence: dt.recurrence } : {}),
    };
  }

  // Date only (with optional morning/afternoon/evening window) -> never placed earlier!
  if (effectiveDate) {
    return {
      type: "create-task",
      title,
      minutes,
      scheduledDate: formatIsoDateParts(effectiveDate),
      ...(dt.window
        ? { preferredHours: { start: dt.window.start, end: dt.window.end } }
        : {}),
      ...(dt.recurrence ? { recurrence: dt.recurrence } : {}),
    };
  }

  // Flexible task (maybe with window or recurrence)
  return {
    type: "create-task",
    title,
    minutes,
    ...(dt.window
      ? { preferredHours: { start: dt.window.start, end: dt.window.end } }
      : {}),
    ...(dt.recurrence ? { recurrence: dt.recurrence } : {}),
  };
}

/** "1 hour before the train to pack", "to pack 1 hour before the train" */
function remindBefore(
  text: string,
  now: Date,
  zone: string,
  tasks: Task[],
  events: Event[],
): ChatAction | null {
  const amount = "(\\d{1,3}|an?|one|two|half\\s+an)\\s*(minutes?|mins?|hours?|hrs?|h|days?)\\s+before\\s+(?:my\\s+|the\\s+)?";
  const first = new RegExp(`^${amount}(.+?)\\s+to\\s+(.+)$`, "i").exec(text);
  const last = new RegExp(`^(.+?)\\s+${amount}(.+)$`, "i").exec(text);
  // "remind me 10 minutes before the dentist" names nothing else to do.
  const only = first || last ? null : new RegExp(`^${amount}(.+)$`, "i").exec(text);
  const [title, count, unit, target] = first
    ? [first[4], first[1], first[2], first[3]]
    : last
      ? [last[1], last[2], last[3], last[4]]
      : only
        ? [only[3], only[1], only[2], only[3]]
        : [];
  if (!title || !count || !unit || !target) return null;
  const words = tokenizeTaskMatch(target);
  if (words.length === 0) return null;
  const starts = [
    ...findMatchingOpenTasks(tasks, target).map((task) => task.fixedStart ?? ""),
    ...events
      .filter((event) => {
        const known = new Set(tokenizeTaskMatch(event.title));
        return !event.recurrence && words.every((word) => known.has(word));
      })
      .map((event) => event.start),
  ]
    .map((iso) => Date.parse(iso))
    .filter((at) => at > now.getTime())
    .sort((a, b) => a - b);
  if (starts.length === 0) {
    return { type: "clarify", question: `I could not find a time for “${target.trim()}”. When is it?` };
  }
  const size = /^half/i.test(count) ? 0.5 : /^(?:an?|one)$/i.test(count) ? 1 : /^two$/i.test(count) ? 2 : Number(count);
  const start = new Date(starts[0] - size * (/^d/i.test(unit) ? 1440 : /^h/i.test(unit) ? 60 : 1) * 60_000);
  if (start.getTime() <= now.getTime()) {
    return { type: "clarify", question: `That is already past: “${target.trim()}” is too soon.` };
  }
  return {
    type: "create-task",
    title: cleanTaskTitle(title) || title.trim(),
    minutes: 15,
    fixedStart: start.toISOString(),
    fixedEnd: new Date(start.getTime() + 15 * 60_000).toISOString(),
    locked: true,
    createReminder: true,
    scheduledDate: formatIsoDateParts(getLocalDateParts(start, zone)),
  };
}

/** Words a to-do starts with. */
export const TASK_VERB =
  /^(?:buy|get|call|phone|text|email|message|write|send|pay|book|order|clean|wash|cook|do|make|fix|repair|pick\s+up|collect|return|bring|take|print|sign|renew|apply|study|read|learn|practi[cs]e|prepare|finish|review|check|visit|water|iron|vacuum|pack|go|meet|submit|upload|register|charge|replace)\s+(?!i\b|you\b|we\b|off\b|to\s+(?:sleep|bed)\b)\S/i;

/** "buy milk, call dad tomorrow at 5pm and book a haircut" is three to-dos. */
function trySplitList(text: string, now: Date, zone?: string): ChatAction | null {
  const lead = /^(?:remind\s+me\s+to|add|i\s+(?:need|have)\s+to)\s+/i.exec(text)?.[0] ?? "";
  const parts = text
    .slice(lead.length)
    .split(/\s*[,;]\s*(?:and\s+|und\s+)?|\s+(?:and|und)\s+/i)
    .map((part) => part.replace(/^to\s+/i, "").trim())
    .filter(Boolean);
  if (parts.length < 2 || parts.length > 8 || !parts.every((part) => TASK_VERB.test(part))) return null;
  const times = parts.map((part) => parseNaturalDateTime(part, now, zone));
  // A day said once at the end counts for all of them; a clock time does not.
  const last = times[times.length - 1];
  const shared =
    last.date && !last.time && !last.recurrence && times.slice(0, -1).every((when) => !when.date && !when.time)
      ? last.date
      : undefined;
  let day = shared;
  const actions: ChatAction[] = [];
  for (const [index, part] of parts.entries()) {
    const action = buildTimedTaskOrEvent(part, now, zone, {
      inheritedDate: times[index].date || (!times[index].time && !shared) ? undefined : day,
      forceTask: true,
    });
    if (!action || action.type === "clarify") return null;
    if (times[index].date) day = times[index].date;
    actions.push(action);
  }
  return { type: "batch", actions };
}

function trySplitCompound(
  text: string,
  now: Date,
  zone?: string,
): ChatAction | null {
  const parts = text.split(/\s+(?:and|und)\s+|,\s+(?:and|und)\s+/i);
  if (parts.length < 2 || parts.length > 4) return null;
  // Don't split sleep phrases, job applications, or simple "call mum and dad"
  if (/\b(?:bed|sleep|woke|slept|bett|wach|geschlafen)\b/i.test(text)) {
    return null;
  }
  const hasIndependentTime = (seg: string) => {
    const dt = parseNaturalDateTime(seg, now, zone);
    return Boolean(dt.date || dt.time || dt.window || dt.recurrence);
  };
  const allIndependent = parts.every(hasIndependentTime);
  if (!allIndependent) return null;

  const actions: ChatAction[] = [];
  let inheritedDate: { year: number; month: number; day: number } | undefined;
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) return null;
    const place = parsePlaceReminder(trimmed);
    if (place && place.type === "create-place-reminder") {
      actions.push(place);
      continue;
    }
    const stripped = trimmed
      .replace(/^(?:remind\s+me\s+(?:to\s+)?|add\s+|create\s+|i\s+need\s+to\s+|i\s+have\s+to\s+)/i, "")
      .trim();
    const dt = parseNaturalDateTime(stripped, now, zone);
    const action = buildTimedTaskOrEvent(stripped, now, zone, {
      inheritedDate: dt.date ? undefined : inheritedDate,
      forceTask: /^(?:remind\s+me|add|create|i\s+need\s+to|i\s+have\s+to)\b/i.test(trimmed),
    });
    if (!action || action.type === "clarify") return null;
    if (dt.date) inheritedDate = dt.date;
    actions.push(action);
  }
  return actions.length >= 2 ? { type: "batch", actions } : null;
}

/** "They rejected me" points at a company, but is not its name. */
const NOT_A_NAME = /^(?:they|them|he|she|it|you|we|this|that|these|those|everyone|everybody|someone|nobody|the (?:company|firm|recruiter|boss|job)|sie|er|es|ihn|ihnen|die (?:firma|stelle))$/i;

/** Which news about applications Daybook can look up. Nothing is saved for a question. */
const ASK_ABOUT_NEWS: ChatAction = {
  type: "clarify",
  question: "I can look up who rejected you, invited you or made you an offer. Ask for example “which companies rejected me?”.",
};

function parseJobUpdate(
  text: string,
  now: Date,
  zone?: string,
): ChatAction | null {
  const norm = normalizeSpaces(text);
  const tz = resolveTimeZone(zone);
  const question = norm.endsWith("?");
  const isCompany = (name: string) =>
    name.length > 0 && name.length <= maxFieldLength && !NOT_A_NAME.test(name) && !asksForAName(name, norm);

  // "got a rejection from Acme" / "rejected by Acme" / "Acme rejected me"
  const rej1 =
    /^(?:i\s+)?(?:got\s+(?:a\s+)?rejection\s+from|(?:was|got|have\s+been|been)\s+rejected\s+(?:by|from|at)|rejected\s+(?:by|from|at)|rejection\s+from|absage\s+von)\s+(.+?)[.!?]*$/i.exec(
      norm,
    );
  const rej2 = /^(.+?)\s+rejected\s+(?:me|my\s+application)[.!?]*$/i.exec(norm);
  if ((rej1 || rej2) && !question) {
    const company = (rej1?.[1] ?? rej2?.[1] ?? "").trim();
    if (isCompany(company)) {
      return { type: "update-job", company, stage: "rejected" };
    }
  }

  // "got an offer from Acme"
  const offer =
    /^(?:i\s+)?(?:got\s+(?:an?\s+)?offer\s+from|offer\s+from|zusage\s+von)\s+(.+?)[.!?]*$/i.exec(
      norm,
    );
  if (offer && !question) {
    const company = offer[1].trim();
    if (isCompany(company)) {
      return { type: "update-job", company, stage: "offer" };
    }
  }

  // "I have an interview with Siemens on Monday at 10" / "interview at Acme tomorrow at 2pm"
  const interview =
    /^(?:i\s+(?:have|got)\s+(?:an?\s+)?|ich\s+habe\s+(?:ein\s+)?)?(?:job\s+)?(?:interview|vorstellungsgespräch)\s+(?:with|at|bei|mit)\s+(.+)$/i.exec(
      norm,
    );
  if (interview) {
    const tail = interview[1].trim();
    const dt = parseNaturalDateTime(tail, now, tz);
    const company = cleanTaskTitle(dt.rest);
    if (company.length <= maxFieldLength && asksForAName(company, norm)) return ASK_ABOUT_NEWS;
    if (company && company.length <= maxFieldLength) {
      let interviewAt: string | undefined;
      let interviewEnd: string | undefined;
      if (dt.date && dt.time) {
        const hour = resolveDaytimeHour(dt.time.hour, dt.time.explicitMeridiem);
        const start = localDateToUtc(dt.date, hour, dt.time.minute, tz);
        const len = dt.hasExplicitMinutes ? (dt.minutes ?? 60) : 60;
        interviewAt = start.toISOString();
        interviewEnd = new Date(start.getTime() + len * 60_000).toISOString();
      } else if (dt.date) {
        // A guessed interview time would be worse than one more question.
        const day = dt.date;
        return {
          type: "clarify",
          question: `What time is the interview with ${company}?`,
          choices: [9, 10, 11, 13, 14, 15].map((hour) => {
            const start = localDateToUtc(day, hour, 0, tz);
            return {
              label: `${String(hour).padStart(2, "0")}:00`,
              action: {
                type: "update-job" as const,
                company,
                stage: "interview" as const,
                interviewAt: start.toISOString(),
                interviewEnd: new Date(start.getTime() + 60 * 60_000).toISOString(),
              },
            };
          }),
        };
      }
      return {
        type: "update-job",
        company,
        stage: "interview",
        ...(interviewAt ? { interviewAt } : {}),
        ...(interviewEnd ? { interviewEnd } : {}),
      };
    }
  }

  return null;
}

/** "how much did I spend on groceries last week?" Answered from the phone's own
 *  entries; it never reaches a model. */
function parseMoneyQuery(text: string, now: Date, tz: string): ChatAction | null {
  const asked =
    /^(?:how\s+much(?:\s+money)?\s+(?:did|have)\s+i\s+(?:spend|spent)|what\s+(?:did|have)\s+i\s+(?:spend|spent)|(?:show\s+(?:me\s+)?)?my\s+(?:spending|expenses)|wie\s*viel(?:\s+geld)?\s+habe\s+ich)\b(.*)$/i.exec(
      normalizeSpaces(text).replace(/[?!.]+$/, ""),
    );
  if (!asked || (/^wie/i.test(text.trim()) && !/ausgegeben$/i.test(asked[1]))) return null;
  let rest = asked[1].replace(/\bausgegeben$/i, "");
  const today = getLocalDateParts(now, tz);
  const iso = formatIsoDateParts;
  const weekday = (new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay() + 6) % 7;
  const monday = addLocalDays(today, -weekday);
  const monthStart = (back: number) => {
    const first = new Date(Date.UTC(today.year, today.month - 1 - back, 1));
    return { year: first.getUTCFullYear(), month: first.getUTCMonth() + 1, day: 1 };
  };
  const periods: [RegExp, string, { year: number; month: number; day: number }, { year: number; month: number; day: number }][] = [
    [/\b(?:today|heute)\b/i, "today", today, today],
    [/\b(?:yesterday|gestern)\b/i, "yesterday", addLocalDays(today, -1), addLocalDays(today, -1)],
    [/\b(?:last|letzte)\s+(?:week|woche)\b/i, "last week", addLocalDays(monday, -7), addLocalDays(monday, -1)],
    [/\b(?:this|diese)\s+(?:week|woche)\b/i, "this week", monday, today],
    [/\b(?:last|letzten)\s+(?:month|monat)\b/i, "last month", monthStart(1), addLocalDays(monthStart(0), -1)],
    [/\b(?:this|dieses)\s+(?:year|jahr)\b/i, "this year", { year: today.year, month: 1, day: 1 }, today],
    [/\b(?:this|diesen)\s+(?:month|monat)\b|$/i, "this month", monthStart(0), today],
  ];
  const [pattern, label, from, to] = periods.find(([re]) => re.test(rest))!;
  rest = rest.replace(pattern, " ");
  const about = normalizeSpaces(rest).replace(/^(?:so\s+far\s*)?(?:on|for|at|in|für|bei)\s+/i, "").replace(/\s*\bso\s+far$/i, "").trim();
  return { type: "query-money", from: iso(from), to: iso(to), label, ...(about ? { about: about.slice(0, 60) } : {}) };
}

/** "today", "tomorrow" or "Saturday 26 Dec". */
function dayWords(day: LocalDateParts, today: LocalDateParts): string {
  const iso = formatIsoDateParts(day);
  if (iso === formatIsoDateParts(today)) return "today";
  if (iso === formatIsoDateParts(addLocalDays(today, 1))) return "tomorrow";
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "short" }).format(new Date(Date.UTC(day.year, day.month - 1, day.day, 12)));
}

/** "What's on my list?", "which reminders do I have?", "zeig mir meine Aufgaben" */
function asksForList(text: string): ChatAction | null {
  const said = text.replace(/^(what)['’]s\b/i, "$1 is").replace(/[.!?]+$/, "").replace(/\s+(?:please|bitte)$/i, "");
  const LIST = "(?:(?:to-?do |shopping |task )?lists?|(?:open )?(?:tasks|to-?dos)|liste|einkaufsliste|(?:offenen? )?aufgaben)";
  const RINGS = "(?:reminders?|alarms?|erinnerungen|wecker)";
  const whole = (thing: string) =>
    new RegExp(
      `^(?:(?:what|which|welche|was für) (?:other )?${thing} (?:do i (?:still )?have(?: set| open)?|are (?:open|set|there|active)|habe ich(?: noch)?|sind (?:offen|gestellt|aktiv))` +
        `|what(?: is| are)?(?: still)? (?:do i have )?(?:on )?my ${thing}` +
        `|(?:show|list|read|tell|give)(?: me)?(?: all)?(?: of)?(?: my| the)? ${thing}` +
        `|do i have (?:any )?${thing}(?: set| open)?|was steht (?:noch )?auf (?:meiner|der) ${thing}|zeige?(?: mir)?(?: alle)?(?: meine| die)? ${thing}|habe ich ${thing}|my ${thing}|all (?:my )?${thing})$`,
      "i",
    ).test(said);
  if (whole(RINGS)) return { type: "query-list", only: "reminders" };
  return whole(LIST) ? { type: "query-list" } : null;
}

function parseQueryIntent(
  text: string,
  now: Date,
  zone?: string,
): ChatAction | null {
  const norm = normalizeSpaces(text).replace(/^(what|was)'s\b/i, "$1 is");
  const tz = resolveTimeZone(zone);
  if (/^(?:how\s+many|wie\s+viele)\s+(?:open\s+|offene\s+)?(?:tasks?|things|to-?dos?|aufgaben)\b/i.test(norm)) {
    return { type: "query-open" };
  }
  const money = parseMoneyQuery(text, now, tz);
  if (money) return money;
  const today = getLocalDateParts(now, tz);

  // "am I free at 4?" / "am I free tomorrow at 10?" / "bin ich um 16 uhr frei?"
  if (
    /\b(?:am\s+i\s+free|are\s+we\s+free|is\s+.*free|bin\s+ich\s+.*frei|habe\s+ich\s+.*zeit)\b/i.test(
      norm,
    )
  ) {
    const dt = parseNaturalDateTime(norm, now, tz);
    const targetDate = dt.date ?? today;
    if (dt.time) {
      const hour = resolveDaytimeHour(dt.time.hour, dt.time.explicitMeridiem);
      const start = localDateToUtc(targetDate, hour, dt.time.minute, tz);
      const len = dt.hasExplicitMinutes ? (dt.minutes ?? 60) : 60;
      const end = new Date(start.getTime() + len * 60_000);
      const hh = String(hour).padStart(2, "0");
      const mm = String(dt.time.minute).padStart(2, "0");
      const dateIso = formatIsoDateParts(targetDate);
      const label =
        dateIso === formatIsoDateParts(today)
          ? `today at ${hh}:${mm}`
          : `${dayWords(targetDate, today)} at ${hh}:${mm}`;
      return {
        type: "query-free",
        date: dateIso,
        start: start.toISOString(),
        end: end.toISOString(),
        label,
      };
    }
    const dateIso = formatIsoDateParts(targetDate);
    return {
      type: "query-day",
      date: dateIso,
      label: dayWords(targetDate, today),
    };
  }

  // "what should I do now?" / "what is next?" / "was soll ich jetzt machen?"
  const nowQueryRe = new RegExp(
    "^(?:what\\s+(?:should|can)\\s+i\\s+do\\s+(?:now|next)|" +
      "what(?:'s|\\s+is)\\s+next|" +
      "was\\s+soll\\s+ich\\s+jetzt\\s+(?:machen|tun)|" +
      "was\\s+steht\\s+jetzt\\s+an)[.!?]*$",
    "i",
  );
  if (nowQueryRe.test(norm)) {
    return { type: "query-now" };
  }

  // "what do I have tomorrow?" / "what is on friday?" / "was habe ich morgen?"
  const dayQueryRe = new RegExp(
    "^(?:do\\s+i\\s+have\\s+(?:anything|something|plans)|habe\\s+ich\\s+(?:etwas|was)|what\\s+(?:do\\s+i\\s+(?:need\\s+to\\s+do|have)|is(?:\\s+on)?|'s(?:\\s+on)?|" +
      "are\\s+my\\s+(?:plans|tasks)|have\\s+i\\s+got)|" +
      "show(?:\\s+me)?|was\\s+(?:habe\\s+ich|steht|ist))\\s+(.+?)[.!?]*$",
    "i",
  );
  const dayQuery = dayQueryRe.exec(norm);
  if (dayQuery) {
    const rest = dayQuery[1].trim();
    if (
      /\b(?:left|remaining|today|heute\s+noch)\b/i.test(rest) &&
      !/\b(?:tomorrow|morgen|monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/i.test(
        rest,
      )
    ) {
      return { type: "query-open" };
    }
    const dt = parseNaturalDateTime(rest, now, tz);
    if (dt.date && dt.dateIso) {
      const todayIso = formatIsoDateParts(today);
      const weekend = /\b(?:weekend|wochenende)\b/i.test(rest);
      if (dt.dateIso === todayIso && !weekend) {
        return { type: "query-open" };
      }
      if (weekend && localWeekday(dt.date) === 6) return { type: "query-day", date: dt.dateIso, label: "the weekend", days: 2 };
      return { type: "query-day", date: dt.dateIso, label: dayWords(dt.date, today) };
    }
  }

  if (
    /^(?:what\s+is|what's|show|list).*(?:left|remaining|today|tasks)/i.test(
      norm,
    ) ||
    /^was\s+(?:habe\s+ich\s+heute\s+noch|ist\s+heute\s+noch\s+(?:offen|übrig))/i.test(
      norm,
    )
  ) {
    return { type: "query-open" };
  }

  const news = parseApplicationNews(norm);
  if (news) return { type: "query-applications", only: news };

  if (
    /how\s+many.*(?:appl(?:y|ied)|applications)/i.test(norm) ||
    /^(?:what|which|where)\s+(?:jobs?\s+|companies\s+)?(?:did|have)\s+i\s+appl(?:y|ied)(?:\s+(?:to|for))?\b/i.test(norm) ||
    /^(?:(?:what|which)\s+(?:job\s+)?applications\s+(?:are|do\s+i\s+have)|(?:show|list)(?:\s+me)?(?:\s+all)?\s+my\s+(?:open\s+)?(?:job\s+)?applications|(?:welche|wie\s+viele)\s+bewerbungen)\b/i.test(norm)
  ) {
    return { type: "query-applications" };
  }

  return null;
}

const PAST_VERBS: Record<string, string> = {
  did: "", done: "", paid: "pay", sent: "send", wrote: "write", made: "make", took: "take",
  read: "read", brought: "bring", met: "meet", got: "get", went: "go", washed: "wash", cooked: "cook",
};

/** "called" → "call", "applied" → "apply"; null when it is not a past verb. */
function baseVerb(word: string): string | null {
  if (word in PAST_VERBS) return PAST_VERBS[word];
  if (/ied$/.test(word)) return word.replace(/ied$/, "y");
  if (/(?:v|s|z|c|g|ar|ir|int)ed$/.test(word)) return word.slice(0, -1).replace(/(int|ss|sh)e$/, "$1");
  return /[a-z]{3,}ed$/.test(word) ? word.slice(0, -2) : null;
}

function parseCompletionIntent(
  text: string,
  tasks: Task[],
  now: Date,
  zone: string,
): ChatAction | null {
  const norm = normalizeSpaces(text);
  let targetRaw: string | null = null;

  // EN: "mark buy milk as done", "mark X done"
  const markDone =
    /^mark\s+(.+?)\s+(?:as\s+)?(?:done|completed?|finished)[.!?]*$/i.exec(norm);
  // EN: "done with buy milk", "finished my CV", "i finished X"
  const doneWith =
    /^(?:i(?:'m|\s+am)?\s+)?(?:done\s+with|finished\s+with|finished|completed)\s+(.+?)[.!?]*$/i.exec(
      norm,
    );
  // EN: "complete X", "finish X"
  const imperative = /^(?:complete|finish)\s+(.+)$/i.exec(norm);
  // EN: "bought milk"
  const bought = /^(?:i\s+)?bought\s+(.+?)[.!?]*$/i.exec(norm);
  // DE: "markiere milch als erledigt"
  const deMark =
    /^markiere\s+(.+?)\s+als\s+(?:erledigt|fertig)[.!?]*$/i.exec(norm);
  // DE: "fertig mit milch"
  const deDoneWith = /^(?:ich\s+bin\s+)?fertig\s+mit\s+(.+?)[.!?]*$/i.exec(norm);
  // DE: "milch erledigt", "milch gekauft"
  const deTrailing = /^(.+?)\s+(?:erledigt|gekauft|abgehakt)[.!?]*$/i.exec(norm);

  if (markDone) targetRaw = markDone[1];
  else if (deMark) targetRaw = deMark[1];
  else if (deDoneWith) targetRaw = deDoneWith[1];
  else if (doneWith) targetRaw = doneWith[1];
  else if (bought) targetRaw = `buy ${bought[1]}`;
  else if (deTrailing) targetRaw = deTrailing[1];
  else if (imperative) {
    const raw = imperative[1].trim();
    const exact = findExactOpenTasks(tasks, raw);
    const trimmed = raw.replace(/[.!?]+$/, "").trim();
    const matches =
      exact.length > 0 || !trimmed || trimmed === raw
        ? exact
        : findMatchingOpenTasks(tasks, trimmed);
    const targetName = exact.length > 0 || !trimmed ? raw : trimmed;
    if (matches.length === 0) {
      // "finish my CV by Friday" is something to do, not something done.
      const planned = parsePlainTask(norm, now, zone);
      if (planned) return planned;
      return {
        type: "clarify",
        question: `I couldn’t find an open task named “${targetName}”.`,
        offerFallback: norm.slice(0, 400),
      };
    }
    if (matches.length > 1) {
      return {
        type: "clarify",
        question: `More than one open task matches “${targetName}”. Which one did you finish?`,
        choices: matches.slice(0, 5).map((task) => ({
          label: task.title,
          action: { type: "complete-task", taskId: task.id },
        })),
      };
    }
    return { type: "complete-task", taskId: matches[0].id };
  }

  if (targetRaw === null) {
    // "i called mom", "did the laundry": only when it is clearly on the list.
    const past = /^(?:i\s+|i've\s+|i\s+have\s+)?(?:just\s+|already\s+)?(\p{L}+)\s+(.+?)(?:\s+(?:today|just\s+now|already))?[.!]*$/iu.exec(norm);
    const base = past ? baseVerb(past[1].toLowerCase()) : null;
    if (!past || base === null) return null;
    const wanted = tokenizeTaskMatch(`${base} ${past[2]}`);
    if (wanted.length === 0) return null;
    const found = tasks.filter((task) => {
      const words = new Set(tokenizeTaskMatch(task.title));
      return !task.done && wanted.every((word) => words.has(word));
    });
    if (found.length === 1) return { type: "complete-task", taskId: found[0].id };
    if (found.length === 0) return null;
    return {
      type: "clarify",
      question: `More than one open task matches “${past[2]}”. Which one did you finish?`,
      choices: found.slice(0, 5).map((task) => ({
        label: task.title,
        action: { type: "complete-task", taskId: task.id },
      })),
    };
  }
  const cleaned = targetRaw.trim().replace(/[.!?]+$/, "").trim();
  if (!cleaned) return null;
  const matches = findMatchingOpenTasks(tasks, cleaned);
  if (matches.length === 0) {
    return {
      type: "clarify",
      question: `I couldn’t find an open task matching “${cleaned}”.`,
    };
  }
  if (matches.length > 1) {
    return {
      type: "clarify",
      question: `More than one open task matches “${cleaned}”. Which one did you finish?`,
      choices: matches.slice(0, 5).map((task) => ({
        label: task.title,
        action: { type: "complete-task", taskId: task.id },
      })),
    };
  }
  return { type: "complete-task", taskId: matches[0].id };
}

/** Must run before the journey and money rules, which would misread both. */
function parsePickupOrDeparture(
  text: string,
  now: Date,
  tasks: Task[],
  tz: string,
  events: Event[],
): ChatAction | null {
  const pickedUp = parsePickupDone(text, tasks);
  if (pickedUp) return pickedUp;

  // "Leave for Flensburg tomorrow at 8" says when you set off, not when you
  // want to be there, so it is a task and Today finds the train for it.
  const setOff =
    /^(?:i(?:'m|’m| am) )?(?:leave|leaving) for ((?!work\b|home\b|bed\b)[\p{L}][\p{L} .-]*?) ((?:(?:on|this|next) )?(?:today|tomorrow|tonight|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b.*|(?:at|um) \d.*)$/iu.exec(text);
  if (setOff && /\b(?:at|um) \d/i.test(setOff[2])) {
    const title = `Leave for ${setOff[1][0].toUpperCase()}${setOff[1].slice(1)}`;
    const known = tasks.filter((task) => !task.done && task.title.toLowerCase() === title.toLowerCase());
    if (known.length === 1) {
      // Only a time was said: it is still the day already in the plan.
      const day = known[0].scheduledDate ?? (known[0].fixedStart ? formatIsoDateParts(getLocalDateParts(new Date(known[0].fixedStart), tz)) : "");
      const today = formatIsoDateParts(getLocalDateParts(now, tz));
      const when = /^(?:at|um) /i.test(setOff[2]) && day > today ? `${day} ${setOff[2]}` : setOff[2];
      const moved = parseChatAction(`move ${known[0].title} to ${when}`, now, [], tasks, tz, events);
      if (moved.type === "move-task") return moved;
    }
    return parseChatAction(`add ${title} ${setOff[2]}`, now, [], [], tz, events);
  }
  return null;
}

export function parseChatAction(
  input: string,
  now = new Date(),
  memory: ChatMemory = [],
  tasks: Task[] = [],
  zone?: string,
  events: Event[] = [],
): ChatAction {
  const raw = input.trim();
  if (!raw) {
    return { type: "clarify", question: "What would you like to add or find?" };
  }
  const text = writeOutTimes(stripPoliteness(raw));
  const lower = text.toLocaleLowerCase();
  const tz = resolveTimeZone(zone);

  const everyday = parsePickupOrDeparture(text, now, tasks, tz, events);
  if (everyday) return everyday;

  // One task has one time, so several times a day need to be named.
  if (/\b(?:twice|two\s+times|2x|three\s+times|3x)\s+(?:a|per|every)\s+day\b|\b(?:zwei|drei)mal\s+(?:am|pro)\s+tag\b/i.test(text)) {
    return {
      type: "clarify",
      question: "At which times? Send one message for each, for example “take vitamins every day at 8:00”, then the same with 20:00.",
    };
  }

  const directIntent = parseLightsOrEmailIntent(text) ?? parseOutingIntent(text, now);
  if (directIntent) return directIntent;

  const guard = checkUntrustedOrBulkRequest(raw);
  if (guard) return guard;

  const sleep = parseSleepCheckIn(text, now, tz);
  if (sleep) return sleep;

  const placeReminder = parsePlaceReminder(text);
  if (placeReminder) return placeReminder;

  if (/\b(?:what\s+(?:should\s+i|i\s+should|shall\s+i|to)\s+(?:do|tackle|start|begin)|womit\s+(?:soll|sollte)\s+ich\s+anfangen)\b[^,]*\b(?:first|now|next|anfangen)\b/i.test(text)) {
    return { type: "query-now" };
  }
  const query =
    asksForList(normalizeSpaces(text)) ?? parseLookupIntent(text, now, tz) ?? parseQueryIntent(text, now, tz);
  if (query) return query;
  if (asksAboutNews(normalizeSpaces(text))) return ASK_ABOUT_NEWS;

  // Learned user phrase examples
  const example = findMatchedMemoryEntry(raw, memory, now, tz);
  if (example) return applyMemory(example, text, now, tz);

  // Compound sentence ("apply to 3 jobs tomorrow morning and gym at 6pm")
  const compound = trySplitList(text, now, tz) ?? trySplitCompound(text, now, tz);
  if (compound) return compound;

  // Job application creation
  const applicationText = text.replace(/\s+(?:today|just\s+now)[.!?]*$/i, "");
  const applied = "^(?:i(?:['’]ve|\\s+have)?\\s+)?(?:just\\s+)?applied\\s+";
  const roleFirst = new RegExp(
    `${applied}for\\s+(?:an?\\s+|the\\s+)?(.+?)(?:\\s+(?:job|position|role))?\\s+(?:at|with)\\s+(.+)$`,
    "i",
  ).exec(applicationText);
  const companyFirst = new RegExp(
    `${applied}(?:to|at|with|bei)\\s+(.+?)\\s+(?:for|as)\\s+(?:an?\\s+)?(.+)$`,
    "i",
  ).exec(applicationText);
  if ((roleFirst || companyFirst) && !/\?\s*$/.test(applicationText)) {
    const clean = (value = "") => value.trim().replace(/[.!?]+$/, "").trim();
    const company = clean(companyFirst ? companyFirst[1] : roleFirst?.[2]);
    const role = clean(companyFirst ? companyFirst[2] : roleFirst?.[1]);
    if (!company || !role) {
      return {
        type: "clarify",
        question: "Which company and role did you apply to?",
      };
    }
    if (company.length > maxFieldLength || role.length > maxFieldLength) {
      return {
        type: "clarify",
        question: "Keep the company and role to 200 characters or fewer.",
      };
    }
    return { type: "create-job", company, role };
  }

  // Job updates (rejection, interview, offer)
  const jobUpdate = parseJobUpdate(text, now, tz);
  if (jobUpdate) return jobUpdate;

  // Completion intent (before delete/move so "mark buy milk as done" matches)
  const edit = parseEditIntent(text, now, tz, tasks, events);
  if (edit) return edit;

  const completion = parseCompletionIntent(text, tasks, now, tz);
  if (completion) return completion;

  // Delete intent
  const deleteAction = /^(?:delete|remove)\s+(.+)$/i.exec(text);
  if (deleteAction) {
    const rawTarget = deleteAction[1].trim();
    const exactMatches = findExactOpenTasks(tasks, rawTarget);
    const trimmedTarget = rawTarget.replace(/[.!?]+$/, "").trim();
    const matches =
      exactMatches.length > 0 || !trimmedTarget || trimmedTarget === rawTarget
        ? exactMatches
        : findExactOpenTasks(tasks, trimmedTarget);
    const targetName =
      exactMatches.length > 0 || !trimmedTarget ? rawTarget : trimmedTarget;
    if (matches.length === 0) {
      return {
        type: "clarify",
        question: `I couldn’t find an open task named “${targetName}”.`,
      };
    }
    if (matches.length > 1) {
      return {
        type: "clarify",
        question: `More than one open task is named “${targetName}”. Which one should I delete?`,
        choices: matches.slice(0, 5).map((task) => ({
          label: task.title,
          action: { type: "delete-task", taskId: task.id },
        })),
      };
    }
    return { type: "delete-task", taskId: matches[0].id };
  }

  // Move / reschedule intent
  const move = /^(?:move|reschedule|postpone|push|shift|change|delay|verschiebe?)\s+(.+?)\s+(?:to|until|till|auf)\s+(.+?)[.!?]*$/i.exec(
    text,
  );
  if (move) {
    const targetName = move[1].trim();
    const whenText = move[2].trim();
    const dt = parseNaturalDateTime(whenText, now, tz);
    if (dt.recurrence) {
      return {
        type: "clarify",
        question:
          "I can move a task to one day, or create a repeating task. Which would you like?",
      };
    }
    if (dt.date) {
      const matches = findMatchingOpenTasks(tasks, targetName);
      if (matches.length === 0) {
        return {
          type: "clarify",
          question: `Which task named “${targetName}” should I move?`,
        };
      }
      if (matches.length > 1) {
        return {
          type: "clarify",
          question: `More than one open task is named “${targetName}”. Which one should I move?`,
        };
      }
      if (dt.time) {
        const hour = resolveDaytimeHour(dt.time.hour, dt.time.explicitMeridiem);
        const start = localDateToUtc(dt.date, hour, dt.time.minute, tz);
        const end = new Date(
          start.getTime() + Math.max(1, matches[0].minutes) * 60_000,
        );
        return {
          type: "move-task",
          taskId: matches[0].id,
          deadline: start.toISOString(),
          scheduledDate: formatIsoDateParts(dt.date),
          fixedStart: start.toISOString(),
          fixedEnd: end.toISOString(),
          locked: true,
        };
      }
      // A task with an exact time keeps that time on its new day.
      const current = matches[0];
      if (current.locked && current.fixedStart && !current.recurrence) {
        const clock = localClock(new Date(current.fixedStart), tz);
        const start = localDateToUtc(dt.date, clock.hour, clock.minute, tz);
        const end = new Date(
          start.getTime() + Math.max(1, current.minutes) * 60_000,
        );
        return {
          type: "move-task",
          taskId: current.id,
          deadline: start.toISOString(),
          scheduledDate: formatIsoDateParts(dt.date),
          fixedStart: start.toISOString(),
          fixedEnd: end.toISOString(),
          locked: true,
        };
      }
      return {
        type: "move-task",
        taskId: matches[0].id,
        deadline: localDateToUtc(dt.date, 23, 59, tz).toISOString(),
        scheduledDate: formatIsoDateParts(dt.date),
      };
    }
  }

  // Explicit task capture (EN + DE) or recurring task
  const startsWithTaskVerb =
    /^(?:remind\s+me(?:\s+to\b)?|add|create|i\s+need\s+to|i\s+have\s+to|erinner(?:e)?\s+mich(?:\s+daran\b)?|füge?\s+hinzu)\b/i.test(
      text,
    );
  const startsWithEventVerb =
    /^(?:schedule|book|add\s+(?:an?\s+)?event|event|termin)\b/i.test(text);
  const startsWithActionVerb =
    /^(?:delete|remove|clear|complete|finish|move|reschedule|verschiebe|mark|done\s+with|finished|completed)\b/i.test(
      text,
    );
  const recurrenceRe = new RegExp(
    "\\b(?:every\\s+(?:\\d+\\s+|two\\s+|three\\s+|four\\s+)?" +
      "(?:day|week|month|year|weekday|monday|tuesday|wednesday|thursday|" +
      "friday|saturday|sunday)s?|daily|weekly|monthly|biweekly|fortnightly|" +
      "weekdays|alle\\s+\\d+\\s+(?:tage|wochen|monate)|" +
      "jeden?\\s+(?:tag|woche|monat|montag|dienstag|mittwoch|donnerstag|" +
      "freitag|samstag|sonntag)|täglich|wöchentlich|monatlich|werktags)\\b",
    "i",
  );
  const hasRecurrence = !startsWithActionVerb && recurrenceRe.test(text);

  if (startsWithEventVerb) {
    const body = text
      .replace(/^(?:schedule|book|add\s+(?:an?\s+)?event|event|termin(?!\s+(?:beim?|mit|zum|zur)\b))\s*:?\s*/i, "")
      .trim();
    const action = buildTimedTaskOrEvent(body, now, tz, { forceEvent: true });
    // "book train to Hamburg" is a to-do about booking.
    if (action?.type === "create-task" && /^book\b/i.test(text)) {
      return { ...action, title: `Book ${action.title}`.slice(0, maxFieldLength) };
    }
    if (action) return action;
  }

  if (startsWithTaskVerb || hasRecurrence) {
    const body = text
      .replace(
        /^(?:remind\s+me(?:\s+to\b)?|add|create|i\s+need\s+to|i\s+have\s+to|erinner(?:e)?\s+mich(?:\s+daran\b)?|füge?\s+hinzu)\s*/i,
        "",
      )
      .replace(/\s+(?:hinzu|an)$/i, (match) =>
        /^hinzu$/i.test(match.trim()) ? "" : match,
      )
      .trim();
    const cleanedBody = body
      .replace(/^to\s+/i, "")
      .replace(/^(.*?)\ban\s+(?:die|den|das|meine?n?)\s+(?=\p{Lu})/u, "$1")
      .trim();
    const ahead = remindBefore(cleanedBody, now, tz, tasks, events);
    if (ahead) return ahead;
    const action = buildTimedTaskOrEvent(cleanedBody, now, tz, {
      forceTask: true,
    });
    if (action) return action;
    return { type: "clarify", question: "What should I remind you to do?" };
  }

  if (/\b(?:delete|remove|clear)\b/i.test(text)) {
    return {
      type: "clarify",
      question:
        "Which one task should I delete? Select it from the list first.",
    };
  }

  // Natural appointment or timed reminder without a verb:
  // e.g. "dentist on 5 January at 3pm", "morgen um 9 mama anrufen"
  const dtProbe = parseNaturalDateTime(text, now, tz);
  if (dtProbe.date && dtProbe.time && cleanTaskTitle(dtProbe.rest)) {
    const action = buildTimedTaskOrEvent(text, now, tz);
    if (action) return action;
  }

  // Legacy parseQuickAdd fallback only if explicit "before <day>" phrase
  if (/\bbefore\s+(?:today|tomorrow|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(text)) {
    const parsed = parseQuickAdd(text, now);
    if (parsed.title && parsed.title.length <= maxFieldLength) {
      return {
        type: "create-task",
        title: parsed.title,
        minutes: parsed.minutes,
        ...(parsed.due ? { deadline: parsed.due } : {}),
      };
    }
  }

  const plain = parsePlainTask(text, now, tz);
  if (plain) return plain;

  if (/^(?:hi|hey|hello|hallo|moin|good\s+(?:morning|afternoon|evening)|guten\s+(?:morgen|tag|abend)|thanks?(?:\s+you)?|danke|help|hilfe|what\s+can\s+(?:you|i)\s+(?:do|say|ask).*)[\s.!?]*$/i.test(raw)) {
    return {
      type: "clarify",
      question: /^(?:thank|danke)/i.test(raw)
        ? "You’re welcome."
        : `Tell me what you need, for example “call the bank tomorrow at 9”, “${spendingExample()}”, “what do I have on Friday?”, or “buy eggs when I am at the supermarket”.`,
    };
  }

  // "buy milk and bread" needs no date to be a to-do.
  if (TASK_VERB.test(text) && !/\?\s*$/.test(text)) {
    const todo = buildTimedTaskOrEvent(text, now, tz, { forceTask: true });
    if (todo) return todo;
  }

  // Unknown sentence -> NEVER only "I'm not sure": offer Task / Event / Note buttons
  return {
    type: "clarify",
    question:
      "I’m not sure what to do with that yet. Would you like to save it as a task, event, or note?",
    offerFallback: raw.slice(0, 400),
  };
}

/** The learned wording for this text: the same words, or the same words said
 *  about another day or time ("balcony greens friday at 3"). */
function findMatchedMemoryEntry(
  input: string,
  memory: ChatMemory,
  now: Date,
  zone: string,
): ChatMemory[number] | undefined {
  if (memory.length === 0) return undefined;
  const plain = (text: string) => stripPoliteness(text.trim()).toLocaleLowerCase();
  const lower = plain(input);
  if (!lower) return undefined;
  const usable = memory.filter(
    (entry) =>
      entry.input.trim().length <= maxFieldLength &&
      entry.title.trim().length > 0 &&
      entry.title.trim().length <= maxFieldLength &&
      Number.isInteger(entry.minutes) &&
      entry.minutes >= 1 &&
      entry.minutes <= 1440,
  );
  const exact = usable.find((entry) => plain(entry.input) === lower);
  if (exact) return exact;
  const core = (text: string) => parseNaturalDateTime(text, now, zone).rest.replace(/[.,!?]+$/, "").trim();
  const wanted = core(lower);
  // One short word is too little to be sure.
  if (wanted.length < 5) return undefined;
  return usable.find((entry) => core(plain(entry.input)) === wanted);
}

function applyMemory(
  entry: ChatMemory[number],
  text: string,
  now: Date,
  zone: string,
): ChatAction {
  const when = parseNaturalDateTime(text, now, zone);
  const minutes = when.hasExplicitMinutes ? (when.minutes ?? entry.minutes) : entry.minutes;
  const title = entry.title.trim();
  if (when.date || when.time || when.recurrence || when.window) {
    const built = buildTimedTaskOrEvent(text, now, zone, entry.event ? { forceEvent: true } : { forceTask: true });
    if (built?.type === "clarify") return built;
    if (built?.type === "create-event") {
      return { ...built, title, end: new Date(Date.parse(built.start) + minutes * 60_000).toISOString() };
    }
    if (built?.type === "create-task") {
      return {
        ...built,
        title,
        minutes,
        ...(built.fixedStart
          ? { fixedEnd: new Date(Date.parse(built.fixedStart) + minutes * 60_000).toISOString() }
          : {}),
      };
    }
  }
  return { type: "create-task", title, minutes };
}

const wordsOf = (text: string) => text.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** True when the rules did find something to add, but the title they kept shows
 *  that they missed part of the sentence: a leftover time, a question, news
 *  about something finished, or a wish about a task that already exists. */
export function rulesAreUnsure(action: ChatAction, tasks: Task[] = []): boolean {
  if (action.type === "query-find") return wordsOf(action.text).length > 3;
  if (action.type !== "create-task" && action.type !== "create-event") return false;
  const title = action.title;
  const words = wordsOf(title);
  if (hasLeftover(title)) return true;
  if (/^(?:rather|can|could|should|shall|would|will|is|are|am|do(?:es)?\s+(?:i|we|you)|did|any\w*|what|when|which|how|why|who|let['’]?s|maybe|kann|können|soll|sollte|ist|sind|hab|habe|was|wann|wie)(?:\s|$)/i.test(title)) return true;
  // "worked out at the gym": something that already happened.
  if (/^(?:i\s+)?(?:went|did|met|saw|sent|came|ate|ran|(?!need|feed|speed|weed|embed|shed|seed|breed|proceed|exceed)\p{L}{2,}ed)\s/iu.test(title)) return true;
  if (/\s,|\d{1,2}:\d{2}|\d(?:st|nd|rd|th)\b/i.test(title)) return true;
  const telling = new Set(
    ("is are was were has had got wants want wanted works moved finished done made promised is're i'm " +
      "ist sind war hat habe wurde fertig lieber instead rather already schon thing again wieder " +
      "half quarter halb viertel uhr every each jeden jede other tomorrow today tonight morgen heute übermorgen " +
      "mondays tuesdays wednesdays thursdays fridays saturdays sundays hours minutes stunden minuten twice maybe vielleicht").split(" "),
  );
  if (words.length > 9 || words.some((word) => telling.has(word))) return true;
  return tasks.some((task) => {
    if (task.done) return false;
    const known = wordsOf(task.title);
    return known.length > 0 && known.length < words.length && words.length <= known.length + 3 && known.every((word) => words.includes(word));
  });
}

/** The same thing at the same moment. */
function sameAction(a: ChatAction, b: ChatAction): boolean {
  if (a.type !== "create-task" && a.type !== "create-event") return false;
  if (b.type !== "create-task" && b.type !== "create-event") return false;
  const moment = (item: typeof a) =>
    item.type === "create-event" ? item.start : (item.fixedStart ?? item.scheduledDate ?? item.deadline ?? "");
  return moment(a) === moment(b) && wordsOf(a.title).join(" ") === wordsOf(b.title).join(" ");
}

function withTypicalMinutes(action: ChatAction, text = ""): ChatAction {
  // "Christmas dinner 25 Dec 18:00": the day has been used, so it is no part of the name.
  if (action.type === "create-task" && (action.fixedStart || action.scheduledDate)) {
    const title = action.title.replace(/\s+\d{1,2}\.? (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\p{L}*$/iu, "");
    if (title.length > 1 && title !== action.title) action = { ...action, title };
  }
  if (action.type !== "create-task" || action.minutes !== 30 || (typeof text === "string" && extractDuration(text).hasExplicitMinutes)) return action;
  const minutes = typicalMinutes(action.title);
  if (!minutes) return action;
  return { ...action, minutes, ...(action.fixedStart ? { fixedEnd: new Date(Date.parse(action.fixedStart) + minutes * 60_000).toISOString() } : {}) };
}

/** Rules-first parsing: the on-device AI model is called ONLY when the
 *  built-in rules and saved examples do not understand the sentence.
 *  Money, health, sleep, location, lights, email, and untrusted text never
 *  reach any AI model. */
/** Small models slip by a day or a week; the rules read a named weekday exactly. */
function withNamedWeekday(output: unknown, text: string, now: Date, zone: string): unknown {
  const named = [...text.matchAll(new RegExp(`(?<!\\p{L})(${WEEKDAY_PATTERN_SRC})(?!\\p{L})`, "giu"))];
  if (named.length !== 1 || !output) return output;
  if (/(?:before|vor|after|nach|since|seit)(?:\s+(?:the|next|dem|nächsten?))?\s*$/iu.test(text.slice(0, named[0].index))) return output;
  const when = parseNaturalDateTime(text, now, zone);
  if (!when.date || when.recurrence || localWeekday(when.date) !== parseWeekdayToken(named[0][1])) return output;
  const json = JSON.stringify(output);
  const dates = new Set(json.match(/\b\d{4}-\d{2}-\d{2}(?!\d)/g) ?? []);
  if (dates.size !== 1) return output;
  return JSON.parse(json.replaceAll([...dates][0], formatIsoDateParts(when.date)));
}

/** "Sunday 12:30 I have to go to …" with a postal address is an appointment there. */
function parseVisit(said: string, now: Date, zone: string): ChatAction | null {
  const address = findAddress(said);
  if (!address) return null;
  const words = withoutAddress(said, address);
  if (!parseNaturalDateTime(words, now, zone).time) return null;
  const built = buildTimedTaskOrEvent(words, now, zone, { forceEvent: true });
  if (built?.type !== "create-event") return built;
  const title = built.title
    .replace(/^(?:i\s+)?(?:(?:(?:have|need|got|has)\s+to|must|should|will|muss|soll)\s+)?(?:go|be|come|get|visit|appear)\b\s*(?:to|at|in)?\s*(?:the\s+)?/i, "")
    .replace(/^ich\s+muss\s+(?:zu[mr]?|in[s]?|nach)\s+/i, "")
    .trim();
  return { ...built, title: title || address.street, place: address.text };
}

export async function parseWithFallbackDetailed(
  said: string,
  model?: ChatModel,
  now = new Date(),
  memory: ChatMemory = [],
  tasks: Task[] = [],
  zone?: string,
  events: Event[] = [],
): Promise<ChatParseResult> {
  const tz = resolveTimeZone(zone);
  const visit = findMatchedMemoryEntry(said.trim(), memory, now, tz) || checkUntrustedOrBulkRequest(said) ? null : parseVisit(said, now, tz);
  if (visit) return { action: visit, source: "rules" };
  const read = (text: string) => parseSentence(text, model, now, memory, tasks, zone, events);
  const ending = takeEnd(said, now, tz);
  let result = await read(ending?.text ?? said);
  let { action } = result;
  // "buy milk, call mum at 5, gym at 7" is three things.
  if (action.type === "create-task" && action.title.includes(",")) {
    const parts = said.split(/\s*,\s*(?:and |und )?/).filter(Boolean);
    const DAY = /\b(?:today|tonight|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|heute|morgen)\b/i;
    const day = DAY.exec(parts[0])?.[0];
    if (parts.length <= 8 && parts.filter((part) => /\b(?:at|um)\s+\d/i.test(part)).length > 1) {
      const each = await Promise.all(parts.map((part) => parseSentence(day && !DAY.test(part) ? `${part} ${day}` : part, undefined, now, memory, tasks, zone, events)));
      if (each.every((one) => one.action.type === "create-task" || one.action.type === "create-event")) {
        action = { type: "batch", actions: each.map((one) => one.action) as Extract<ChatAction, { type: "batch" }>["actions"] };
        result = { action, source: "rules" };
      }
    }
  }
  if (action.type === "update-job" && /\b(?:and|und)\b.*\b(?:interview|rejection|offer|invitation|absage|zusage)\b/i.test(action.company)) {
    return { action: { type: "clarify", question: "Please send me the news of one company at a time, so that nothing is mixed up." }, source: "rules" };
  }
  if (action.type === "complete-task") {
    const second = /^(i(?:'ve| have)? .+?) and ((?:\p{L}+ed|bought|paid|sent|did|made|got|wrote|took)\s.+)$/iu.exec(said.trim());
    const other = second && (await read(`i ${second[2]}`)).action;
    const one = second && (await read(second[1])).action;
    if (other?.type === "complete-task" && one?.type === "complete-task" && other.taskId !== one.taskId) {
      const label = (id: string) => `Done: ${tasks.find((task) => task.id === id)?.title ?? "task"}`;
      return { action: { type: "clarify", question: "Two things done, well done! Tap each one:", choices: [one, other].map((done) => ({ label: label(done.taskId), action: done })) }, source: "rules" };
    }
  }
  if (ending) action = ending.end(action);
  action = remindForSure(said, action, now, tz);
  const place = action.type === "create-event" ? findAddress(said)?.text : undefined;
  if (place && action.type === "create-event") action = { ...action, place };
  // Part of the sentence was not understood: ask, do not guess.
  const odd = result.source === "memory" ? undefined
    : (action.type === "batch" ? action.actions : [action]).find((one) => (one.type === "create-task" || one.type === "create-event") && hasLeftover(one.title));
  if (odd && "title" in odd) {
    return {
      source: "rules",
      action: { type: "clarify", question: `I did not understand all of that, only “${odd.title}”. Please say it in a simpler way, with one time.`, choices: [{ label: "Save it like that", action }] },
    };
  }
  return { ...result, action };
}

function readMoneyAction(text: string, now: Date): ChatAction | null {
  const entry = parseMoneyChatText(text, { now });
  if (!entry || entry.amountMinor === null) return null;
  const { kind, amountMinor, currency, date, shop, category, confidence, confidenceReasons } = entry;
  return { type: "create-money-entry", kind, amountMinor, currency, date, shop, category, confidence, confidenceReasons };
}

function askDirection(income: IncomeSentence, now: Date): ChatAction {
  const choices = ([["I got it", "in"], ["I paid it", "out"]] as const).flatMap(([label, direction]) => {
    const action = readMoneyAction(moneySentence(income, direction), now);
    return action ? [{ label, action }] : [];
  });
  return { type: "clarify", question: "Did you get this or pay it?", choices };
}

async function parseSentence(
  said: string,
  model?: ChatModel,
  now = new Date(),
  memory: ChatMemory = [],
  tasks: Task[] = [],
  zone?: string,
  events: Event[] = [],
): Promise<ChatParseResult> {
  // What was taught wins over every rule, so it is looked up as it was typed.
  const input = findMatchedMemoryEntry(said.trim(), memory, now, resolveTimeZone(zone)) ? said : plainWording(said);
  const trimmed = input.trim();
  const politeFree = writeOutTimes(stripPoliteness(trimmed));
  const tz = resolveTimeZone(zone);
  const everyday = parsePickupOrDeparture(politeFree, now, tasks, tz, events);
  if (everyday) return { action: everyday, source: "rules" };
  const directIntent =
    parseLightsOrEmailIntent(politeFree) ?? parseOutingIntent(politeFree, now);
  if (directIntent) return { action: directIntent, source: "rules" };
  const guard = checkUntrustedOrBulkRequest(trimmed);
  if (guard) return { action: guard, source: "rules" };
  // Health/sleep check-ins never reach any AI model.
  const sleep = parseSleepCheckIn(politeFree, now, tz);
  if (sleep) return { action: sleep, source: "rules" };
  if (input !== said || !findMatchedMemoryEntry(trimmed, memory, now, tz)) {
    const talk = parseEverydayTalk(trimmed, tasks, findMatchingOpenTasks) ?? parseEverydayTalk(stripPoliteness(trimmed), tasks, findMatchingOpenTasks);
    if (talk) return { action: talk, source: "rules" };
    const list = dayList(politeFree)?.map((one) => withTypicalMinutes(parseChatAction(one, now, [], tasks, tz, events)));
    if (list?.every((one) => one.type === "create-task" || one.type === "create-event")) return { action: { type: "batch", actions: list }, source: "rules" };
    const each = severalTimes(politeFree)?.map((one) => parseChatAction(one, now, [], tasks, tz, events));
    if (each?.every((one) => one.type === "create-task" && one.fixedStart)) return { action: { type: "batch", actions: each.map((one) => withTypicalMinutes(one)) }, source: "rules" };
  }
  // Money entries never reach any AI model.
  const moneyAction = readMoneyAction(trimmed, now);
  if (moneyAction) return { source: "rules", action: moneyAction };
  const income = readIncome(trimmed);
  if (income?.direction === "unclear") return { source: "rules", action: askDirection(income, now) };
  // Place reminders never reach any AI model.
  const placeReminder = parsePlaceReminder(politeFree);
  if (placeReminder) return { action: placeReminder, source: "rules" };

  // Rules & learned personal memory run first before any model call.
  const ruleAction = withTypicalMinutes(parseChatAction(input, now, memory, tasks, tz, events), politeFree);
  const isUnrecognized =
    ruleAction.type === "clarify" && Boolean(ruleAction.offerFallback);
  if (!isUnrecognized) {
    const matchedMemory = findMatchedMemoryEntry(trimmed, memory, now, tz);
    const source: ChatParseSource =
      matchedMemory &&
      (ruleAction.type === "create-task" || ruleAction.type === "create-event") &&
      ruleAction.title === matchedMemory.title.trim()
        ? "memory"
        : "rules";
    if (source === "memory" || !model || !rulesAreUnsure(ruleAction, tasks)) {
      return { action: ruleAction, source };
    }
  }

  // Never send money, health/sleep, or location text to any AI model.
  if (containsSensitiveModelExcludedTopic(trimmed)) {
    return { action: ruleAction, source: "rules" };
  }

  if (model) {
    try {
      const todayIso = formatIsoDateParts(getLocalDateParts(now, tz));
      const examples = selectPromptExamples(
        memory,
        trimmed,
        AI_MODEL_MAX_EXAMPLES,
      );
      const rawOutput = await model.parse(input, examples, {
        todayIso,
        timeZone: tz,
      });
      const candidate = tidyModelAction(withNamedWeekday(extractJsonObjectFromModelOutput(rawOutput), politeFree, now, tz), {
        timeZone: tz,
        now,
        taskIds: tasks.map((task) => task.id),
      });
      // A taught title brings its taught length, unless the sentence names one.
      const taught = examples.find((example) => example.title.trim().toLocaleLowerCase() === String(candidate?.title ?? "").trim().toLocaleLowerCase());
      if (candidate && taught && !extractDuration(politeFree).hasExplicitMinutes) {
        if (candidate.type === "create-task") candidate.minutes = taught.minutes;
        const from = candidate.type === "create-event" ? candidate.start : candidate.fixedStart;
        const until = candidate.type === "create-event" ? "end" : "fixedEnd";
        if (typeof from === "string") candidate[until] = new Date(Date.parse(from) + taught.minutes * 60_000).toISOString();
      }
      const parsed = validateChatAction(candidate, false);
      if (parsed && AI_MODEL_SAFE_ACTION_TYPES.has(parsed.type)) {
        // A guess from the rules is still better than no answer at all, and
        // an answer both agree on needs no extra question.
        if (!isUnrecognized && (parsed.type === "clarify" || sameAction(parsed, ruleAction))) {
          return { action: ruleAction, source: "rules" };
        }
        return { action: parsed, source: "model" };
      }
    } catch {
      /* Invalid, timed-out, or unavailable model falls back to buttons. */
    }
  }
  return { action: ruleAction, source: "rules" };
}

export async function parseWithFallback(
  input: string,
  model?: ChatModel,
  now = new Date(),
  memory: ChatMemory = [],
  tasks: Task[] = [],
  zone?: string,
  events: Event[] = [],
): Promise<ChatAction> {
  const result = await parseWithFallbackDetailed(
    input,
    model,
    now,
    memory,
    tasks,
    zone,
    events,
  );
  return result.action;
}
