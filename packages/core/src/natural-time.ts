import { hereRegion } from "./region.js";
import { isValidIsoDate, zonedDate } from "./time.js";

export type LocalDateParts = { year: number; month: number; day: number };

export type ParsedTimeOfDay = {
  hour: number;
  minute: number;
  explicitMeridiem: boolean;
};

export type ParsedDateTimeResult = {
  date?: LocalDateParts;
  invalidDate?: string;
  dateIso?: string;
  dateKind?: "today" | "tomorrow" | "weekday" | "calendar" | "tonight";
  time?: ParsedTimeOfDay;
  window?: { start: number; end: number; label: string };
  recurrence?: string;
  minutes?: number;
  hasExplicitMinutes: boolean;
  /** Said as a start and an end, such as "14-15" or "from 2pm to 3:30pm". */
  isRange?: boolean;
  rest: string;
};

const EVENING_WINDOW = { start: 18, end: 21, label: "evening" };

const WEEKDAY_MAP: Record<string, number> = {
  sun: 0,
  sunday: 0,
  sonntag: 0,
  so: 0,
  mon: 1,
  monday: 1,
  montag: 1,
  mo: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  dienstag: 2,
  di: 2,
  wed: 3,
  wednesday: 3,
  mittwoch: 3,
  mi: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  donnerstag: 4,
  do: 4,
  fri: 5,
  friday: 5,
  freitag: 5,
  fr: 5,
  sat: 6,
  saturday: 6,
  samstag: 6,
  sonnabend: 6,
  sa: 6,
};

const BYDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  januar: 1,
  "jänner": 1,
  feb: 2,
  february: 2,
  februar: 2,
  mar: 3,
  march: 3,
  "märz": 3,
  maerz: 3,
  mrz: 3,
  apr: 4,
  april: 4,
  may: 5,
  mai: 5,
  jun: 6,
  june: 6,
  juni: 6,
  jul: 7,
  july: 7,
  juli: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  okt: 10,
  oktober: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
  dez: 12,
  dezember: 12,
};

const WORD_NUMBERS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  zwei: 2,
  drei: 3,
  vier: 4,
};

export const WEEKDAY_PATTERN_SRC =
  "monday|tuesday|wednesday|thursday|friday|saturday|sunday|" +
  "montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonnabend|sonntag|" +
  "thurs|tues|thur|mon|tue|wed|thu|fri|sat|sun";

const MONTH_PATTERN_SRC =
  "january|february|march|april|may|june|july|august|september|october|" +
  "november|december|januar|jänner|februar|märz|maerz|mai|juni|juli|" +
  "oktober|dezember|sept|jan|feb|mar|mrz|apr|jun|jul|aug|sep|oct|okt|nov|dec|dez";

export function normalizeSpaces(input: string): string {
  return input
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

const SPOKEN_HOURS = [
  ["twelve", "zwölf"], ["one", "eins", "ein"], ["two", "zwei"], ["three", "drei"], ["four", "vier"],
  ["five", "fünf"], ["six", "sechs"], ["seven", "sieben"], ["eight", "acht"], ["nine", "neun"],
  ["ten", "zehn"], ["eleven", "elf"],
];
const SPOKEN_AMOUNTS: Record<string, string> = {
  ...Object.fromEntries(SPOKEN_HOURS.flatMap((words, hour) => words.map((word) => [word, String(hour || 12)]))),
  an: "1", a: "1", eine: "1", einer: "1", fifteen: "15", fünfzehn: "15", twenty: "20", zwanzig: "20",
  thirty: "30", dreißig: "30", forty: "40", vierzig: "40", "forty-five": "45", sixty: "60", ninety: "90",
};
const HOUR_SRC = `\\d{1,2}|${SPOKEN_HOURS.flat().sort((a, b) => b.length - a.length).join("|")}`;
// Only these are read as minutes in "5 to 9" and "10 past 8".
const CLOCK_MINUTES: Record<string, number> = {
  "5": 5, five: 5, "fünf": 5, "10": 10, ten: 10, zehn: 10, "20": 20, twenty: 20, zwanzig: 20,
  "25": 25, "twenty-five": 25, "twenty five": 25, "fünfundzwanzig": 25,
};
const CLOCK_MINUTES_SRC = Object.keys(CLOCK_MINUTES).sort((a, b) => b.length - a.length).join("|");
const AMOUNT_SRC = Object.keys(SPOKEN_AMOUNTS).sort((a, b) => b.length - a.length).join("|");
const DAYS_SRC = "mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays|montags|dienstags|mittwochs|donnerstags|freitags|samstags|sonntags";
// JavaScript's \b does not know letters like ü and ö.
const edge = (source: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${source})(?![\\p{L}\\p{N}])`, "giu");

/** Writes spoken times the way the rules read them: "half past three" becomes
 *  "at 3:30", "halb vier" "um 3:30", "in twenty minutes" "in 20 minutes". */
export function writeOutTimes(input: string): string {
  const hourOf = (word: string) => {
    const spoken = SPOKEN_HOURS.findIndex((words) => words.includes(word.toLowerCase()));
    return spoken >= 0 ? spoken || 12 : Number(word);
  };
  const clock = (hour: number, minute: number) => `${hour < 1 ? hour + 12 : hour}:${String(minute).padStart(2, "0")}`;
  const swap = (text: string, source: string, make: (hour: number) => string) =>
    text.replace(edge(source), (whole, word: string) => (hourOf(word) <= 24 ? make(hourOf(word)) : whole));
  let text = input.replace(edge("(\\d{1,2}|[a-zäöüß]+)\\s*o['’]?clock"), "$1");
  text = text.replace(edge("tmrw|tmr|tmw|tmrow|tomorow|tommorow|tommorrow|2moro"), "tomorrow");
  text = text.replace(edge("(?:remnd|remid|rember|remeber) me"), "remind me");
  text = text.replace(edge("gegen(?=\\s+\\d{1,2}(?::\\d{2})?\\s*uhr)"), "um");
  text = text.replace(edge("(?:at\\s+)?(?:around|about)(?=\\s+\\d{1,2}(?::\\d{2})?\\s*(?:am|pm|o'clock))"), "at");
  const dayWord = `${WEEKDAY_PATTERN_SRC}|tomorrow|today|morgen|heute`;
  // "friday 8" at the end of a sentence is a time.
  text = text.replace(edge(`(${dayWord})\\s+(\\d{1,2})(?=\\s*[.!?]*$)`), (whole, day: string, hour: string) =>
    Number(hour) >= 1 && Number(hour) <= 23 ? `${day} at ${hour}` : whole);
  text = text.replace(
    new RegExp(`,?\\s+(?:the\\s+)?(?:deadline|due(?:\\s+date)?)(?:\\s+is|:)?\\s+(?:on\\s+|by\\s+)?(?:the\\s+)?(?=\\d|(?:${dayWord})\\b)`, "i"),
    " by ",
  );
  text = text.replace(
    edge(`in\\s+(${AMOUNT_SRC})\\s+(days?|weeks?|months?|tag(?:en?)?|wochen?|monat(?:en?)?)`),
    (_whole, amount: string, unit: string) => `in ${SPOKEN_AMOUNTS[amount.toLowerCase()]} ${unit}`,
  );
  const minutes: Record<string, string> = { ten: "10", fifteen: "15", twenty: "20", thirty: "30", forty: "40", "forty-five": "45", fifty: "50" };
  text = text.replace(
    edge(`at\\s+(${HOUR_SRC})\\s+(ten|fifteen|twenty|thirty|forty-five|forty|fifty)`),
    (whole, hour: string, minute: string) => (hourOf(hour) <= 12 ? `at ${clock(hourOf(hour), Number(minutes[minute.toLowerCase()]))}` : whole),
  );
  // Only after "at" or "um": "from 5 to 9" stays a time span, and so does "at 5 to 9:30".
  text = text.replace(
    edge(`(at|um)\\s+(${CLOCK_MINUTES_SRC})\\s+(to|past|vor|nach)\\s+(${HOUR_SRC})(\\s?[ap]m)?(?![:.]\\d|\\s?%)`),
    (whole, at: string, minute: string, side: string, hour: string, meridiem: string = "") => {
      const h = hourOf(hour);
      const m = CLOCK_MINUTES[minute.toLowerCase()]!;
      if (h > 24) return whole;
      if (!/^(?:to|vor)$/i.test(side)) return `${at} ${clock(h, m)}${meridiem}`;
      // "5 to 12pm" is just before noon, so it is 11:55am.
      const half = h === 12 ? meridiem.replace(/[ap](?=m)/i, (x) => (x.toLowerCase() === "a" ? "p" : "a")) : meridiem;
      return `${at} ${clock(h - 1, 60 - m)}${half}`;
    },
  );
  text = swap(text, `(?:at\\s+)?half\\s+past\\s+(${HOUR_SRC})`, (h) => `at ${clock(h, 30)}`);
  text = swap(text, `(?:at\\s+)?(?:a\\s+)?quarter\\s+past\\s+(${HOUR_SRC})`, (h) => `at ${clock(h, 15)}`);
  text = swap(text, `(?:at\\s+)?(?:a\\s+)?quarter\\s+(?:to|before)\\s+(${HOUR_SRC})`, (h) => `at ${clock(h - 1, 45)}`);
  text = swap(text, `(?:um\\s+)?halb\\s+(${HOUR_SRC})`, (h) => `um ${clock(h - 1, 30)}`);
  text = swap(text, `(?:um\\s+)?viertel\\s+nach\\s+(${HOUR_SRC})`, (h) => `um ${clock(h, 15)}`);
  text = swap(text, `(?:um\\s+)?viertel\\s+vor\\s+(${HOUR_SRC})`, (h) => `um ${clock(h - 1, 45)}`);
  text = text.replace(edge("(?:at\\s+)?(?:around\\s+)?(\\d{1,2})\\s?-?ish"), "at $1");
  const words = SPOKEN_HOURS.flat().filter((word) => word !== "ein").join("|");
  text = text.replace(
    edge(`(at|um)\\s+(${words})(?!\\s+(?:of|the|a|different|verschiedene))`),
    (_whole, at: string, word: string) => `${at} ${hourOf(word)}`,
  );
  text = text.replace(
    edge(`(?<!half\\s|halbe[nr]?\\s)(${AMOUNT_SRC})\\s+(minutes?|mins?|hours?|minuten?|stunden?)`),
    (_whole, amount: string, unit: string) => `${SPOKEN_AMOUNTS[amount.toLowerCase()]} ${unit}`,
  );
  text = text.replace(edge("every\\s+(?:other|second)\\s+(day|week|month)|jede[nr]?\\s+zweite[nr]?\\s+(tag|woche|monat)"), (_whole, en?: string, de?: string) =>
    en ? `every 2 ${en}s` : `alle 2 ${({ tag: "tage", woche: "wochen", monat: "monate" } as Record<string, string>)[de!.toLowerCase()]}`);
  text = text.replace(edge("each\\s+(day|week|month|year)"), "every $1");
  text = text.replace(edge("(?:every|each)\\s+(morning|afternoon|evening|night)"), (_whole, part: string) =>
    `every day in the ${part.toLowerCase() === "night" ? "evening" : part.toLowerCase()}`);
  text = text.replace(edge("jeden\\s+(morgen|vormittag|nachmittag|abend)"), (_whole, part: string) => `jeden Tag ${part.toLowerCase()}s`);
  // "tuesdays and thursdays" repeat; "every" may be left out.
  text = text.replace(
    new RegExp(`(?<!\\b(?:every|each|jeden|always on)\\s)(?:\\bon\\s+)?\\b((?:${DAYS_SRC})(?:\\s*(?:,|and|und|&)\\s*(?:${DAYS_SRC}))*)\\b`, "i"),
    (_whole, days: string) => `every ${days.replace(/s\b/gi, "")}`,
  );
  return daytimeByMeaning(text);
}

/** "Dinner at 8" means 20:00 and "coffee at 3:30" means 15:30, unless the
 *  sentence says morning, or is about travel or waking up. */
function daytimeByMeaning(text: string): string {
  if (edge("morning|morgens|früh|vormittags?|nachts|at night|\\d\\s*[ap]\\.?m|afternoon|evening|nachmittags?|abends?|tonight").test(text)) return text;
  const evening = edge("dinner|supper|abendessen|film|films|movies?|cinema|kino|party|drinks|table for|restaurant|reservation|tisch|concert|konzert|theat(?:er|re)|pub|gig").test(text);
  const early = edge("wake|breakfast|frühstück|aufstehen|alarm|wecker?|weck|trains?|zug|flight|flug|bus|airport|flughafen|sunrise|shift|schicht|sleep|slept|asleep|schlaf\\p{L}*|geschlafen|bed|bett").test(text);
  text = text.replace(/\b(from|von|between|zwischen)\s+([1-6])(:\d{2})?\s*(to|till|until|and|bis|und|-|–)\s*([1-9])(:\d{2})?(?![\d:.]|\s*(?:am|pm)\b)/gi,
    (whole, from: string, a: string, am: string | undefined, to: string, b: string, bm: string | undefined) =>
      !early && Number(b) >= Number(a) ? `${from} ${Number(a) + 12}${am ?? ":00"} ${to} ${Number(b) + 12}${bm ?? ":00"}` : whole);
  return text.replace(/\b(at|um)\s+([1-9]|1[01])(:\d{2})?(?![\d:.]|\s*(?:am|pm)\b)/gi, (whole, at: string, hourText: string, minutes?: string) => {
    const hour = Number(hourText);
    if (evening ? hour >= 5 : !early && minutes !== undefined && hour <= 5) return `${at} ${hour + 12}${minutes ?? ":00"}`;
    return whole;
  });
}

export function stripPoliteness(input: string): string {
  let text = normalizeSpaces(input);
  text = text.replace(
    /^(?:(?:hey|hi|hello|hallo|ok|okay)\s*[,!]?\s*)+/i,
    "",
  );
  const politePrefix = new RegExp(
    "^(?:please\\s+|bitte\\s+|can\\s+you\\s+(?:please\\s+)?|" +
      "could\\s+you\\s+(?:please\\s+)?|would\\s+you\\s+(?:please\\s+)?|" +
      "kannst\\s+du\\s+(?:mir\\s+)?(?:bitte\\s+)?|" +
      "könntest\\s+du\\s+(?:mir\\s+)?(?:bitte\\s+)?)",
    "i",
  );
  text = text.replace(politePrefix, "");
  text = text.replace(/\s*(?:,?\s*(?:please|bitte|thanks|danke))([.!?]*)$/i, "$1");
  return text.trim();
}

export function resolveTimeZone(zone?: string): string {
  return zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function getLocalDateParts(date: Date, zone?: string): LocalDateParts {
  const tz = resolveTimeZone(zone);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  let year = date.getUTCFullYear();
  let month = date.getUTCMonth() + 1;
  let day = date.getUTCDate();
  for (const part of parts) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
  }
  return { year, month, day };
}

export function formatIsoDateParts(parts: LocalDateParts): string {
  return (
    `${String(parts.year).padStart(4, "0")}-` +
    `${String(parts.month).padStart(2, "0")}-` +
    `${String(parts.day).padStart(2, "0")}`
  );
}

export function addLocalDays(
  parts: LocalDateParts,
  days: number,
): LocalDateParts {
  const next = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return {
    year: next.getUTCFullYear(),
    month: next.getUTCMonth() + 1,
    day: next.getUTCDate(),
  };
}

export function localWeekday(parts: LocalDateParts): number {
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
}

export function nextWeekdayDate(
  today: LocalDateParts,
  targetWeekday: number,
  allowToday = false,
): LocalDateParts {
  const current = localWeekday(today);
  const rawDiff = (targetWeekday - current + 7) % 7;
  const diff = rawDiff === 0 && !allowToday ? 7 : rawDiff;
  return addLocalDays(today, diff);
}

export function localDateToUtc(
  parts: LocalDateParts,
  hour: number,
  minute: number,
  zone?: string,
): Date {
  return zonedDate(
    parts.year,
    parts.month,
    parts.day,
    hour,
    minute,
    resolveTimeZone(zone),
  );
}

export function parseClockTimeString(value: string): string | null {
  const cleaned = normalizeSpaces(value).toLowerCase();
  const match =
    /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|uhr)?$/i.exec(cleaned);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  const meridiem = match[3]?.toLowerCase();
  if (minute < 0 || minute > 59) return null;
  if (meridiem === "am" || meridiem === "pm") {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === "pm" && hour < 12) hour += 12;
    if (meridiem === "am" && hour === 12) hour = 0;
  } else if (hour < 0 || hour > 23) {
    return null;
  }
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function resolveDaytimeHour(
  hour: number,
  explicitMeridiem: boolean,
): number {
  if (explicitMeridiem) return hour;
  // Casual daytime phrasing without am/pm: "at 4" -> 16:00, "at 9" -> 09:00.
  if (hour >= 1 && hour <= 6) return hour + 12;
  return hour;
}

export function parseWeekdayToken(token: string): number | undefined {
  return WEEKDAY_MAP[token.trim().toLowerCase().replace(/\.$/, "")];
}

export function parseMonthToken(token: string): number | undefined {
  return MONTH_MAP[token.trim().toLowerCase().replace(/\.$/, "")];
}

export function extractRecurrenceClause(text: string): {
  recurrence?: string;
  weekday?: number;
  weekdays?: number[];
  monthDay?: number;
  rest: string;
} {
  let rest = text;

  // "on the 1st of every month", "every month on the 15th", "am 1. jeden Monats"
  const monthly =
    /\b(?:(?:on|by|am)\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th|\.)\s+(?:day\s+)?(?:of\s+)?(?:every|each|jede[sn]?)\s+mon(?:th|ats?)\b|\b(?:every|each|jeden)\s+mon(?:th|at)\s+(?:on\s+|am\s+)(?:the\s+)?(\d{1,2})(?:st|nd|rd|th|\.)/i.exec(rest);
  const monthDay = Number(monthly?.[1] ?? monthly?.[2]);
  if (monthly && monthDay >= 1 && monthDay <= 31) {
    return {
      recurrence: `FREQ=MONTHLY;BYMONTHDAY=${monthDay}`,
      monthDay,
      rest: rest.replace(monthly[0], " ").replace(/\s+/g, " ").trim(),
    };
  }

  const everyN = new RegExp(
    "\\b(?:every|alle)\\s+(\\d+|one|two|three|four|five|six|zwei|drei|vier)\\s+" +
      "(days?|weeks?|months?|tage?n?|wochen?|monate?n?)" +
      `(?:\\s+(?:on|am)\\s+(${WEEKDAY_PATTERN_SRC}))?\\b`,
    "i",
  );
  const mEveryN = everyN.exec(rest);
  if (mEveryN) {
    const rawN = mEveryN[1].toLowerCase();
    const interval = WORD_NUMBERS[rawN] ?? Number(rawN);
    const unit = mEveryN[2].toLowerCase();
    const dayTok = mEveryN[3];
    const wd = dayTok ? parseWeekdayToken(dayTok) : undefined;
    if (Number.isInteger(interval) && interval >= 1 && interval <= 52) {
      let freq = "WEEKLY";
      if (unit.startsWith("d") || unit.startsWith("t")) freq = "DAILY";
      else if (unit.startsWith("m")) freq = "MONTHLY";
      const parts = [`FREQ=${freq}`];
      if (interval > 1) parts.push(`INTERVAL=${interval}`);
      if (freq === "WEEKLY" && wd !== undefined) {
        parts.push(`BYDAY=${BYDAY_CODES[wd]}`);
      }
      rest = rest.replace(mEveryN[0], " ").replace(/\s+/g, " ").trim();
      return { recurrence: parts.join(";"), weekday: wd, rest };
    }
  }

  const everyWeekdayList =
    /\b(?:every\s+weekday|on\s+weekdays|weekdays|werktags|wochentags|jeden\s+werktag|jeden\s+wochentag)\b/i;
  const mWeekdays = everyWeekdayList.exec(rest);
  if (mWeekdays) {
    rest = rest.replace(mWeekdays[0], " ").replace(/\s+/g, " ").trim();
    return {
      recurrence: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
      weekdays: [1, 2, 3, 4, 5],
      rest,
    };
  }

  // Several days: "every Monday, Wednesday and Friday"
  const severalDays = new RegExp(
    `\\b(?:every|each|jede[nr]?)\\s+((?:${WEEKDAY_PATTERN_SRC})s?` +
      `(?:\\s*(?:,|/|&|and|und)\\s*(?:(?:and|und|every)\\s+)?(?:${WEEKDAY_PATTERN_SRC})s?)+)\\b`,
    "i",
  ).exec(rest);
  if (severalDays) {
    const days = severalDays[1]
      .split(/\s*(?:,|\/|&|\band\b|\bund\b|\bevery\b)\s*/i)
      .filter(Boolean)
      .map((day) => parseWeekdayToken(day) ?? parseWeekdayToken(day.replace(/s$/i, "")))
      .filter((day): day is number => day !== undefined);
    // Monday first, the order calendars use.
    const unique = [...new Set(days)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
    rest = rest.replace(severalDays[0], " ").replace(/\s+/g, " ").trim();
    return {
      recurrence: `FREQ=WEEKLY;BYDAY=${unique.map((day) => BYDAY_CODES[day]).join(",")}`,
      weekdays: unique,
      rest,
    };
  }

  const everyDayName = new RegExp(
    `\\b(?:every|jede[nr]?|always\\s+on)\\s+(${WEEKDAY_PATTERN_SRC})s?\\b`,
    "i",
  );
  const mEveryDayName = everyDayName.exec(rest);
  if (mEveryDayName) {
    const wd = parseWeekdayToken(mEveryDayName[1]);
    if (wd !== undefined) {
      rest = rest.replace(mEveryDayName[0], " ").replace(/\s+/g, " ").trim();
      return {
        recurrence: `FREQ=WEEKLY;BYDAY=${BYDAY_CODES[wd]}`,
        weekday: wd,
        weekdays: [wd],
        rest,
      };
    }
  }

  const simple =
    /\b(?:every\s+(day|week|month|year)s?|jede[nr]?\s+(tag|woche|monat|jahr)|daily|weekly|monthly|biweekly|fortnightly|täglich|wöchentlich|monatlich)\b/i;
  const mSimple = simple.exec(rest);
  if (mSimple) {
    const whole = mSimple[0].toLowerCase();
    let rule = "FREQ=WEEKLY";
    if (whole.includes("biweekly") || whole.includes("fortnightly")) {
      rule = "FREQ=WEEKLY;INTERVAL=2";
    } else if (
      whole.includes("day") ||
      whole.includes("tag") ||
      whole.includes("daily") ||
      whole.includes("täglich")
    ) {
      rule = "FREQ=DAILY";
    } else if (
      whole.includes("month") ||
      whole.includes("monat") ||
      whole.includes("monthly") ||
      whole.includes("monatlich")
    ) {
      rule = "FREQ=MONTHLY";
    } else if (whole.includes("year") || whole.includes("jahr")) {
      rule = "FREQ=YEARLY";
    }
    rest = rest.replace(mSimple[0], " ").replace(/\s+/g, " ").trim();
    return { recurrence: rule, rest };
  }

  return { rest };
}

export function extractDuration(text: string): {
  minutes: number;
  hasExplicitMinutes: boolean;
  rest: string;
} {
  let rest = text;
  const combo =
    /\b(?:for\s+|für\s+)?(\d+)\s*(?:h|hr|hrs|hour|hours|std|stunde|stunden)\s*(\d+)\s*(?:m|min|mins|minute|minutes|minuten)\b/i.exec(
      rest,
    );
  if (combo) {
    const minutes = Number(combo[1]) * 60 + Number(combo[2]);
    rest = rest.replace(combo[0], " ").replace(/\s+/g, " ").trim();
    return { minutes, hasExplicitMinutes: true, rest };
  }
  const single =
    /(?<![\d.,])(?:for\s+|für\s+)?(\d+(?:[.,]\d+)?)\s*(m|min|mins|minute|minutes|minuten|h|hr|hrs|hour|hours|std|stunde|stunden)\b/i.exec(
      rest,
    );
  if (single) {
    const amount = Number(single[1].replace(",", "."));
    const unit = single[2].toLowerCase();
    const isHour = unit.startsWith("h") || unit.startsWith("std") || unit.startsWith("stunde");
    const minutes = Math.round(amount * (isHour ? 60 : 1));
    rest = rest.replace(single[0], " ").replace(/\s+/g, " ").trim();
    return { minutes, hasExplicitMinutes: true, rest };
  }
  return { minutes: 30, hasExplicitMinutes: false, rest };
}

export function extractTimeOfDay(text: string): {
  time?: ParsedTimeOfDay;
  window?: { start: number; end: number; label: string };
  rest: string;
} {
  let rest = text;

  const noonMatch = /\b(?:at\s+|um\s+)?(noon|midday|mittag|mittags)\b/i.exec(rest);
  if (noonMatch) {
    rest = rest.replace(noonMatch[0], " ").replace(/\s+/g, " ").trim();
    return {
      time: { hour: 12, minute: 0, explicitMeridiem: true },
      rest,
    };
  }
  const midnightMatch = /\b(?:at\s+|um\s+)?(midnight|mitternacht)\b/i.exec(rest);
  if (midnightMatch) {
    rest = rest.replace(midnightMatch[0], " ").replace(/\s+/g, " ").trim();
    return {
      time: { hour: 0, minute: 0, explicitMeridiem: true },
      rest,
    };
  }

  // Pattern 1: "at 3pm", "at 15:00", "um 9", "um 9 uhr", "at 9:30"
  const explicitAt =
    /\b(?:at|um)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm|uhr)?\b/i.exec(rest);
  if (explicitAt) {
    let hour = Number(explicitAt[1]);
    const minute = explicitAt[2] ? Number(explicitAt[2]) : 0;
    const suffix = explicitAt[3]?.toLowerCase();
    const isMeridiem = suffix === "am" || suffix === "pm";
    if (minute >= 0 && minute <= 59) {
      let valid = true;
      if (isMeridiem) {
        if (hour < 1 || hour > 12) valid = false;
        else if (suffix === "pm" && hour < 12) hour += 12;
        else if (suffix === "am" && hour === 12) hour = 0;
      } else if (hour < 0 || hour > 23) {
        valid = false;
      }
      if (valid) {
        rest = rest.replace(explicitAt[0], " ").replace(/\s+/g, " ").trim();
        return {
          time: {
            hour,
            minute,
            explicitMeridiem: isMeridiem || Boolean(explicitAt[2]) || suffix === "uhr" || hour >= 13 || hour === 0,
          },
          rest,
        };
      }
    }
  }

  // Pattern 2: standalone "3pm", "6:30am", "18:00", "9 uhr"
  const standalone =
    /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|uhr)\b|\b([01]?\d|2[0-3]):([0-5]\d)\b/i.exec(
      rest,
    );
  if (standalone) {
    if (standalone[4] !== undefined) {
      const hour = Number(standalone[4]);
      const minute = Number(standalone[5]);
      rest = rest.replace(standalone[0], " ").replace(/\s+/g, " ").trim();
      return {
        time: { hour, minute, explicitMeridiem: true },
        rest,
      };
    }
    let hour = Number(standalone[1]);
    const minute = standalone[2] ? Number(standalone[2]) : 0;
    const suffix = standalone[3].toLowerCase();
    const isMeridiem = suffix === "am" || suffix === "pm";
    let valid = true;
    if (minute < 0 || minute > 59) valid = false;
    else if (isMeridiem) {
      if (hour < 1 || hour > 12) valid = false;
      else if (suffix === "pm" && hour < 12) hour += 12;
      else if (suffix === "am" && hour === 12) hour = 0;
    } else if (hour < 0 || hour > 23) {
      valid = false;
    }
    if (valid) {
      rest = rest.replace(standalone[0], " ").replace(/\s+/g, " ").trim();
      return {
        time: { hour, minute, explicitMeridiem: true },
        rest,
      };
    }
  }

  // Pattern 3: flexible time-of-day window
  const morning =
    /\b(?:in\s+the\s+morning|this\s+morning|morning|am\s+morgen|morgens|vormittags?|früh)\b/i.exec(
      rest,
    );
  if (morning) {
    rest = rest.replace(morning[0], " ").replace(/\s+/g, " ").trim();
    return {
      window: { start: 9, end: 12, label: "morning" },
      rest,
    };
  }
  const afternoon =
    /\b(?:in\s+the\s+afternoon|this\s+afternoon|afternoon|am\s+nachmittag|nachmittags?)\b/i.exec(
      rest,
    );
  if (afternoon) {
    rest = rest.replace(afternoon[0], " ").replace(/\s+/g, " ").trim();
    return {
      window: { start: 13, end: 17, label: "afternoon" },
      rest,
    };
  }
  const evening =
    /\b(?:in\s+the\s+evening|this\s+evening|evening|am\s+abend|abends?)\b/i.exec(
      rest,
    );
  if (evening) {
    rest = rest.replace(evening[0], " ").replace(/\s+/g, " ").trim();
    return {
      window: { ...EVENING_WINDOW },
      rest,
    };
  }

  return { rest };
}

function calendarYear(today: LocalDateParts, month: number, day: number): number {
  return today.year + Number(month < today.month || (month === today.month && day < today.day));
}

const leftoverDayHint = new RegExp(`\\b(?:${MONTH_PATTERN_SRC}|in\\s+an?\\s+\\p{L}+)\\b`, "iu");
export const hasDayHint = (title: string) => leftoverDayHint.test(title);

export function extractDateClause(
  text: string,
  now: Date,
  zone?: string,
): {
  date?: LocalDateParts;
  invalidDate?: string;
  dateKind?: "today" | "tomorrow" | "weekday" | "calendar" | "tonight";
  rest: string;
} {
  const today = getLocalDateParts(now, zone);
  let rest = text;

  const rollIfPast = (year: number | undefined, month: number, day: number) => {
    const date = { year: year ?? calendarYear(today, month, day), month, day };
    return isValidIsoDate(formatIsoDateParts(date)) ? date : null;
  };

  // ISO date: 2027-01-05
  const isoMatch = /\b(?:on\s+|am\s+|before\s+|by\s+|bis\s+)?(\d{4})-(\d{2})-(\d{2})\b/i.exec(rest);
  if (isoMatch) {
    const date = rollIfPast(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
    if (date) {
      rest = rest.replace(isoMatch[0], " ").replace(/\s+/g, " ").trim();
      return { date, dateKind: "calendar", rest };
    }
  }

  // German numeric date: 05.01.2027 or 5.1.2027
  const deNumMatch = /\b(?:on\s+|am\s+|before\s+|by\s+|bis\s+)?(\d{1,2})\.(\d{1,2})\.(\d{4})\b/i.exec(rest);
  if (deNumMatch) {
    const date = rollIfPast(
      Number(deNumMatch[3]),
      Number(deNumMatch[2]),
      Number(deNumMatch[1]),
    );
    if (date) {
      rest = rest.replace(deNumMatch[0], " ").replace(/\s+/g, " ").trim();
      return { date, dateKind: "calendar", rest };
    }
  }

  // Without a full year, as usual in Germany: "05.01." or "am 5.1.27"
  const deShort = /\b(?:on\s+|am\s+|before\s+|by\s+|bis\s+)?(\d{1,2})\.(\d{1,2})\.(\d{2})?(?![\d.])/i.exec(rest);
  if (deShort) {
    const date = rollIfPast(
      deShort[3] ? 2000 + Number(deShort[3]) : undefined,
      Number(deShort[2]),
      Number(deShort[1]),
    );
    if (date) {
      rest = rest.replace(deShort[0], " ").replace(/\s+/g, " ").trim();
      return { date, dateKind: "calendar", rest };
    }
  }

  // Slashes follow the local date order. Dotted dates always start with the day.
  const bare = SHORT_DATE.exec(rest);
  if (bare) {
    const slashes = bare[0].includes("/");
    const monthFirst = slashes && hereRegion(zone).country === "US";
    const date = rollIfPast(
      bare[3] ? (bare[3].length === 2 ? 2000 : 0) + Number(bare[3]) : undefined,
      Number(monthFirst ? bare[1] : bare[2]),
      Number(monthFirst ? bare[2] : bare[1]),
    );
    if (date) {
      rest = rest.replace(bare[0], " ").replace(/\s+/g, " ").trim();
      return { date, dateKind: "calendar", rest };
    }
    if (slashes) return { invalidDate: bare[0].slice(bare[0].indexOf(bare[1])), rest };
  }

  for (const [name, month, day] of HOLIDAYS) {
    const found = name.exec(rest);
    const date = found && rollIfPast(undefined, month, day);
    if (found && date) {
      // "Christmas dinner" stays a Christmas dinner.
      const keep = /^\s+(?:dinner|party|lunch|brunch|breakfast|gifts?|presents?|shopping|market|essen|feier|geschenke?)\b/i.test(
        rest.slice(found.index + found[0].length),
      );
      if (!keep) rest = rest.replace(found[0], " ").replace(/\s+/g, " ").trim();
      return { date, dateKind: "calendar", rest };
    }
  }

  // Day Month [Year]: "on 5 January", "5 Jan 2027", "am 5. Januar"
  const dayMonth = new RegExp(
    `\\b(?:on\\s+|am\\s+|before\\s+|by\\s+|bis\\s+)?(\\d{1,2})(?:st|nd|rd|th|\\.)?\\s+(${MONTH_PATTERN_SRC})(?:\\.?)(?:\\s+(\\d{4}))?\\b`,
    "i",
  ).exec(rest);
  if (dayMonth) {
    const month = parseMonthToken(dayMonth[2]);
    const year = dayMonth[3] ? Number(dayMonth[3]) : undefined;
    if (month) {
      const date = rollIfPast(year, month, Number(dayMonth[1]));
      if (date) {
        rest = rest.replace(dayMonth[0], " ").replace(/\s+/g, " ").trim();
        return { date, dateKind: "calendar", rest };
      }
    }
  }

  // Month Day [Year]: "on January 5", "Jan 5, 2027"
  const monthDay = new RegExp(
    `\\b(?:on\\s+|before\\s+|by\\s+)?(${MONTH_PATTERN_SRC})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`,
    "i",
  ).exec(rest);
  if (monthDay) {
    const month = parseMonthToken(monthDay[1]);
    const year = monthDay[3] ? Number(monthDay[3]) : undefined;
    if (month) {
      const date = rollIfPast(year, month, Number(monthDay[2]));
      if (date) {
        rest = rest.replace(monthDay[0], " ").replace(/\s+/g, " ").trim();
        return { date, dateKind: "calendar", rest };
      }
    }
  }

  // Day of month: "on the 1st", "by the 15th at 9", "am 1."
  const dayOnly =
    /\b(?:(?:on|by|before|for|to)\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)|am\s+(\d{1,2})\.)(?:\s+of\s+(?:the|this)\s+month)?(?=\s*(?:$|[,.!?]|(?:at|um|to)\b))/i.exec(
      rest,
    );
  if (dayOnly) {
    const todayIso = formatIsoDateParts(today);
    const day = Number(dayOnly[1] ?? dayOnly[2]);
    for (let offset = 0; offset < 12 && day >= 1; offset += 1) {
      const first = new Date(Date.UTC(today.year, today.month - 1 + offset, 1));
      const candidate = {
        year: first.getUTCFullYear(),
        month: first.getUTCMonth() + 1,
        day,
      };
      const iso = formatIsoDateParts(candidate);
      if (isValidIsoDate(iso) && iso >= todayIso) {
        rest = rest.replace(dayOnly[0], " ").replace(/\s+/g, " ").trim();
        return { date: candidate, dateKind: "calendar", rest };
      }
    }
  }

  // Day after tomorrow / übermorgen
  const dayAfter =
    /(?<![\p{L}\d])(?:(?:on|am|before|by|bis|für)\s+)?(?:the\s+day\s+after\s+tomorrow|day\s+after\s+tomorrow|übermorgen|uebermorgen)\b/iu.exec(
      rest,
    );
  if (dayAfter) {
    rest = rest.replace(dayAfter[0], " ").replace(/\s+/g, " ").trim();
    return { date: addLocalDays(today, 2), dateKind: "calendar", rest };
  }

  // Tonight / heute abend
  const tonight = /\b(?:before\s+|by\s+)?(?:tonight|heute\s+abend)\b/i.exec(rest);
  if (tonight) {
    rest = rest.replace(tonight[0], " ").replace(/\s+/g, " ").trim();
    return { date: today, dateKind: "tonight", rest };
  }

  // Tomorrow / morgen (avoid matching "guten morgen")
  const tomorrow =
    /\b(?:on\s+|am\s+|for\s+|für\s+|before\s+|by\s+|bis\s+)?(?:tomorrow|morgen)\b/i.exec(
      rest,
    );
  if (tomorrow && !/\bguten\s+morgen\b/i.test(rest)) {
    rest = rest.replace(tomorrow[0], " ").replace(/\s+/g, " ").trim();
    return { date: addLocalDays(today, 1), dateKind: "tomorrow", rest };
  }

  // Today / heute
  const todayMatch =
    /\b(?:on\s+|for\s+|für\s+|before\s+|by\s+|bis\s+)?(?:today|heute)\b/i.exec(
      rest,
    );
  if (todayMatch) {
    rest = rest.replace(todayMatch[0], " ").replace(/\s+/g, " ").trim();
    return { date: today, dateKind: "today", rest };
  }

  // Weekday: "on Monday", "next friday", "am Montag", "for Monday"
  const weekdayMatch = new RegExp(
    `\\b(?:(?:on|for|für|am|before|by|bis|next|this|nächsten|diesen)\\s+)?(?:(?:next|this|nächsten|diesen)\\s+)?(${WEEKDAY_PATTERN_SRC})\\b`,
    "i",
  ).exec(rest);
  if (weekdayMatch) {
    const wd = parseWeekdayToken(weekdayMatch[1]);
    if (wd !== undefined) {
      rest = rest.replace(weekdayMatch[0], " ").replace(/\s+/g, " ").trim();
      const week = NEXT_WEEK.exec(rest);
      if (week) rest = rest.replace(week[0], " ").replace(/\s+/g, " ").trim();
      return {
        date: week
          ? addLocalDays(today, 7 - ((localWeekday(today) + 6) % 7) + ((wd + 6) % 7))
          : nextWeekdayDate(today, wd, false),
        dateKind: "weekday",
        rest,
      };
    }
  }

  const month = /\b(?:(?:by|before|at|for|in|am|bis)\s+)?(?:the\s+)?(?:(end)\s+of\s+(?:the\s+|this\s+)?month|(ende)\s+des\s+monats|monatsende|next\s+month|nächsten\s+monat)\b/i.exec(rest);
  if (month) {
    rest = rest.replace(month[0], " ").replace(/\s+/g, " ").trim();
    const ends = /end/i.test(month[0]);
    const day = new Date(Date.UTC(today.year, today.month, ends ? 0 : 1));
    return {
      date: { year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate() },
      dateKind: "calendar",
      rest,
    };
  }

  // "next week" starts on Monday, "this weekend" on Saturday.
  const week = NEXT_WEEK.exec(rest);
  const weekend = /\b(?:(?:at|on|by|before|for)\s+)?(?:(?:this|the)\s+weekend|am\s+wochenende)\b/i.exec(rest);
  if (week || weekend) {
    rest = rest.replace((week ?? weekend)![0], " ").replace(/\s+/g, " ").trim();
    const fromMonday = (localWeekday(today) + 6) % 7;
    const days = week ? 7 - fromMonday : Math.max(0, 5 - fromMonday);
    return { date: addLocalDays(today, days), dateKind: "calendar", rest };
  }

  return { rest };
}

const SHORT_DATE =
  /(?<![\d.,/:])(?:(?:on|am|by|before|bis)\s+)?(\d{1,2})[./](\d{1,2})(?:[./](\d{4}|\d{2}))?(?![\d.,/:]*\d)(?=\s*(?:$|[,.!?]|(?:at|um|from|von|for)\b|\d{1,2}(?::\d{2}|\s*(?:am|pm|uhr))))/i;

const HOLIDAYS: readonly [RegExp, number, number][] = [
  [/\b(?:on\s+|an\s+)?(?:christmas\s+eve|heiligabend|heilig\s+abend)\b/i, 12, 24],
  [/\b(?:on\s+)?(?:new\s+year'?s\s+eve)\b|\b(?:an\s+)?silvester\b/i, 12, 31],
  [/\b(?:on\s+)?new\s+year'?s(?:\s+day)?\b|\b(?:an\s+)?neujahr\b/i, 1, 1],
  [/\b(?:on\s+)?boxing\s+day\b/i, 12, 26],
  [/\b(?:on\s+)?christmas(?:\s+day)?\b/i, 12, 25],
];

/** A day or clock time that does not exist, such as "31 February" or
 *  "25:00", so the app asks instead of quietly picking another day. */
export function impossibleWhen(text: string, now = new Date(), zone?: string): string | null {
  const said = normalizeSpaces(text);
  const clock = /\b(?:at|um)\s+((?:2[4-9]|[3-9]\d)(?::\d{2})?|\d{1,2}:[6-9]\d)\b(?!\s*(?:€|%|\p{L}))/iu.exec(said);
  if (clock) return clock[1];
  const real = (day: number, month: number, year?: number) =>
    isValidIsoDate(formatIsoDateParts({ day, month, year: year ?? calendarYear(getLocalDateParts(now, zone), month, day) }));
  const named = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th|\\.)?\\s+(${MONTH_PATTERN_SRC})\\b(?:\\s+(\\d{4}))?`, "i").exec(said);
  if (named) {
    const month = parseMonthToken(named[2]);
    if (month && !real(Number(named[1]), month, named[3] ? Number(named[3]) : undefined)) return named[0].trim();
  }
  const numeric = /(?<![\d.])(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})?(?![\d.])/.exec(said);
  if (numeric) {
    const year = numeric[3] ? (numeric[3].length === 2 ? 2000 : 0) + Number(numeric[3]) : undefined;
    if (!real(Number(numeric[1]), Number(numeric[2]), year)) return numeric[0].trim();
  }
  return null;
}

const NEXT_WEEK = /\b(?:(?:by|before|for|in|sometime)\s+)?(?:next\s+week|nächste[rn]?\s+woche)\b/i;

const DAY_WORD = `(?:today|tomorrow|heute|morgen|${WEEKDAY_PATTERN_SRC})`;
const CLOCK = "(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm|uhr)?";

/** "14-15", "from 2pm to 3:30pm", "between 9 and 11": a start and a length. */
function extractTimeRange(
  text: string,
): { time: ParsedTimeOfDay; minutes: number; rest: string } | null {
  const match =
    new RegExp(`\\b(?:(from|von|between|zwischen|at|um)\\s+)?(?<![\\d.:-])${CLOCK}\\s*(-|–|to|until|till|bis|and|und)\\s*${CLOCK}(?![\\d:%€-]|[.,]\\d)(?=\\W|$)`, "i").exec(text);
  if (!match) return null;
  const [whole, lead, h1, m1, s1, joint, h2, m2, s2] = match;
  const between = /^(?:between|zwischen)$/i.test(lead ?? "");
  if (/^(?:and|und)$/i.test(joint) !== between) return null;
  // Bare numbers such as "pages 10-20" are not times.
  const afterDay = new RegExp(`\\b${DAY_WORD}\\s*,?\\s*$`, "i").test(text.slice(0, match.index));
  if (!lead && !m1 && !s1 && !m2 && !s2 && !afterDay) return null;
  let start = Number(h1);
  let end = Number(h2);
  if (start > 23 || end > 24 || Number(m1 ?? 0) > 59 || Number(m2 ?? 0) > 59) return null;
  const half = (value?: string) => (/^[ap]m$/i.test(value ?? "") ? value!.toLowerCase() : "");
  const on24 = (hour: number, meridiem: string) =>
    meridiem === "pm" && hour < 12 ? hour + 12 : meridiem === "am" && hour === 12 ? 0 : hour;
  end = on24(end, half(s2));
  if (half(s1)) start = on24(start, half(s1));
  else if (half(s2) === "pm" && start < 12 && start + 12 <= end) start += 12;
  else if (!half(s2) && !m1 && !m2 && !s1 && !s2 && start >= 1 && start <= 6) start += 12;
  const from = start * 60 + Number(m1 ?? 0);
  let to = end * 60 + Number(m2 ?? 0);
  if (to <= from && !half(s2) && to + 720 > from) to += 720;
  if (to <= from) to += 1440;
  return {
    time: { hour: start, minute: Number(m1 ?? 0), explicitMeridiem: true },
    minutes: to - from,
    rest: text.replace(whole, " ").replace(/\s+/g, " ").trim(),
  };
}

const RELATIVE_AMOUNTS: Record<string, number> = {
  a: 1, an: 1, one: 1, einer: 1, einem: 1, "half an": 0.5, two: 2, three: 3,
};

/** "in 2 hours", "in half an hour", "in 3 days", "in 20 Minuten". */
function extractRelativeClause(
  text: string,
  now: Date,
  zone?: string,
): Pick<ParsedDateTimeResult, "date" | "time" | "dateKind"> & { rest: string } {
  const match =
    /\bin\s+(\d{1,3}|half\s+an|an?|one|two|three|einer|einem)\s*(minutes?|mins?|minuten?|hours?|hrs?|h|stunden?|days?|tag(?:en)?|weeks?|wochen?)\b/i.exec(
      text,
    );
  if (!match) return { rest: text };
  const word = match[1].toLowerCase().replace(/\s+/g, " ");
  const amount = RELATIVE_AMOUNTS[word] ?? Number(word);
  if (!Number.isFinite(amount) || amount <= 0) return { rest: text };
  const rest = text.replace(match[0], " ").replace(/\s+/g, " ").trim();
  const unit = match[2].toLowerCase();
  if (/^(?:day|tag|week|woche)/.test(unit)) {
    const days = /^(?:week|woche)/.test(unit) ? amount * 7 : amount;
    const date = addLocalDays(getLocalDateParts(now, zone), Math.round(days));
    return { date, dateKind: "calendar", rest };
  }
  const minutes = unit.startsWith("m") ? amount : amount * 60;
  const at = new Date(now.getTime() + minutes * 60_000);
  const clock = localClock(at, zone);
  return {
    date: getLocalDateParts(at, zone),
    dateKind: "calendar",
    time: { ...clock, explicitMeridiem: true },
    rest,
  };
}

export function localClock(
  date: Date,
  zone?: string,
): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: resolveTimeZone(zone),
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const read = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  return { hour: read("hour"), minute: read("minute") };
}

export function parseNaturalDateTime(
  input: string,
  now = new Date(),
  zone?: string,
): ParsedDateTimeResult {
  // "meeting tomorrow 9" means at 9, and "um 14.30" is a clock time.
  const said = normalizeSpaces(input)
    .replace(/\bin a fortnight\b/gi, "in 14 days")
    .replace(/\b(at|um|ab|gegen)\s+(\d{1,2})\.([0-5]\d)(?![\d.])/gi, "$1 $2:$3")
    .replace(/\b(\d{1,2})\.([0-5]\d)(?=\s*uhr\b)/gi, "$1:$2")
    .replace(
    new RegExp(`\\b(${DAY_WORD})\\s+(\\d|1\\d|2[0-3])(?=[,.!?]?$)`, "i"),
    "$1 at $2",
  );
  const range = extractTimeRange(said);
  if (range) {
    const day = parseNaturalDateTime(range.rest, now, zone);
    if (!day.time) {
      const { window: _part, ...known } = day;
      return { ...known, time: range.time, minutes: range.minutes, hasExplicitMinutes: true, isRange: true };
    }
  }
  const relative = extractRelativeClause(said, now, zone);
  if (relative.date) {
    const duration = extractDuration(relative.rest);
    const clock = relative.time
      ? { time: relative.time, rest: duration.rest }
      : extractTimeOfDay(duration.rest);
    return {
      date: relative.date,
      dateIso: formatIsoDateParts(relative.date),
      dateKind: relative.dateKind,
      ...(clock.time ? { time: clock.time } : {}),
      ...("window" in clock && clock.window ? { window: clock.window } : {}),
      minutes: duration.minutes,
      hasExplicitMinutes: duration.hasExplicitMinutes,
      rest: clock.rest,
    };
  }
  const rec = extractRecurrenceClause(said);
  const dur = extractDuration(rec.rest);
  const dt = extractDateClause(dur.rest, now, zone);
  const tm = extractTimeOfDay(dt.rest);

  let date = dt.date;
  let dateKind = dt.dateKind;
  if (tm.time) {
    // "tomorrow evening at 8" is 20:00 and "tomorrow morning at 6" is 06:00.
    const part = extractTimeOfDay(tm.rest);
    const { hour } = tm.time;
    if (part.window) tm.rest = part.rest;
    const label = part.window?.label ?? (dateKind === "tonight" ? "tonight" : "");
    if (label === "morning") tm.time.explicitMeridiem = true;
    else if (label === "tonight" && hour <= 4 && date) {
      // "tonight at 1" is after midnight.
      date = addLocalDays(date, 1);
      tm.time.explicitMeridiem = true;
    } else if (label && hour >= 1 && hour < 12) {
      tm.time = { ...tm.time, hour: hour + 12, explicitMeridiem: true };
    }
  } else if (dateKind === "tonight" && !tm.window) {
    const { hour } = localClock(now, zone);
    // Task preferences use whole hours. The planner starts at the current time.
    tm.window = hour < EVENING_WINDOW.end
      ? { ...EVENING_WINDOW }
      : { start: hour, end: 24, label: EVENING_WINDOW.label };
  }
  if (!date && rec.monthDay) {
    const today = getLocalDateParts(now, zone);
    for (let ahead = 0; ahead <= 62 && !date; ahead += 1) {
      const candidate = addLocalDays(today, ahead);
      if (candidate.day !== rec.monthDay) continue;
      if (ahead === 0 && tm.time) {
        const hour = resolveDaytimeHour(tm.time.hour, tm.time.explicitMeridiem);
        if (localDateToUtc(candidate, hour, tm.time.minute, zone).getTime() <= now.getTime()) continue;
      }
      date = candidate;
      dateKind = "calendar";
    }
  }
  const repeatDays =
    rec.weekdays ?? (rec.weekday !== undefined ? [rec.weekday] : []);
  if (!date && repeatDays.length > 0) {
    // Start today when today is one of the days and the time is still ahead.
    const today = getLocalDateParts(now, zone);
    for (let ahead = 0; ahead <= 7 && !date; ahead += 1) {
      const candidate = addLocalDays(today, ahead);
      if (!repeatDays.includes(localWeekday(candidate))) continue;
      if (ahead === 0 && tm.time) {
        const hour = resolveDaytimeHour(tm.time.hour, tm.time.explicitMeridiem);
        const start = localDateToUtc(candidate, hour, tm.time.minute, zone);
        if (start.getTime() <= now.getTime()) continue;
      }
      date = candidate;
    }
    dateKind = "weekday";
  }

  return {
    ...(date ? { date, dateIso: formatIsoDateParts(date) } : {}),
    ...(dt.invalidDate ? { invalidDate: dt.invalidDate } : {}),
    ...(dateKind ? { dateKind } : {}),
    ...(tm.time ? { time: tm.time } : {}),
    ...(tm.window ? { window: tm.window } : {}),
    ...(rec.recurrence ? { recurrence: rec.recurrence } : {}),
    minutes: dur.minutes,
    hasExplicitMinutes: dur.hasExplicitMinutes,
    rest: tm.rest,
  };
}

export function formatFriendlyChatDateTime(
  start: Date,
  end: Date | undefined,
  now: Date,
  zone?: string,
): string {
  const tz = resolveTimeZone(zone);
  const today = getLocalDateParts(now, tz);
  const target = getLocalDateParts(start, tz);
  const todayIso = formatIsoDateParts(today);
  const tomorrowIso = formatIsoDateParts(addLocalDays(today, 1));
  const targetIso = formatIsoDateParts(target);

  const dayLabel = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(target.year !== today.year ? { year: "numeric" } : {}),
  })
    .format(start)
    .replace(",", "");

  const prefix =
    targetIso === todayIso
      ? `today ${dayLabel}`
      : targetIso === tomorrowIso
        ? `tomorrow ${dayLabel}`
        : dayLabel;

  const fmtTime = (d: Date) =>
    new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(d);

  if (end && end.getTime() > start.getTime()) {
    return `${prefix}, ${fmtTime(start)}–${fmtTime(end)}`;
  }
  return `${prefix}, ${fmtTime(start)}`;
}
