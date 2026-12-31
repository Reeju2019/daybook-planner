import { useEffect, useRef, useState } from "react";
import {
  companiesWithNews,
  CHAT_MEMORY_LIMIT,
  DEFAULT_MONEY_CATEGORIES,
  addLocalDays,
  expandEventOccurrences,
  expandTaskOccurrences,
  localDateToUtc,
  computeJobStats,
  findBranchesByName,
  findMoneyDuplicate,
  formatEmailErrorMessage,
  formatFriendlyChatDateTime,
  formatIsoDateParts,
  formatMinorForInput,
  formatMoneyMinor,
  getLocalDateParts,
  learnMerchantCategory,
  makeTask,
  normalizeCurrency,
  openRawEmail,
  SAME_AREA_METERS,
  adviseReturn,
  asksSteps,
  asksBody,
  eveningBefore,
  homeOf,
  isOnlyStay,
  readReturnQuestion,
  readStay,
  type AwayStay,
  type Connection,
  type ReturnQuestion,
  type StayWords,
  type TripPoint,
  extractEventWindowFromText,
  findAddress,
  findSender,
  jobKindFor,
  tidyScreenText,
  parseEmailToProposals,
  parseMoneyAmountMinor,
  parseBillText,
  parseMoneyDate,
  parseOpeningHours,
  parseOutingIntent,
  parseWithFallbackDetailed,
  dayKey,
  departureMoment,
  errandWindows,
  findWeatherMoves,
  haversineDistanceMeters,
  nextDeparture,
  sortUpload,
  sumSpending,
  finishTask,
  recurrenceLabel,
  showCurrentOccurrence,
  type ChatAction,
  type ChatChoice,
  type ChatMemory,
  type ChatModel,
  type ChatTopic,
  type FollowUp,
  type Subject,
  type Talk,
  readFollowUp,
  type EmailProposal,
  type GeoPoint,
  type Event,
  type Job,
  type LightsSettings,
  type MoneyEntry,
  type MoneyKind,
  type PlanResult,
  type Reminder,
  type SavedPlace,
  type Task,
  suggestCategory,
  answerQuestion,
  dayPlanText,
  jobsToFollowUp,
  planDay,
  type DayLife,
  isOpenQuestion,
  type AskAi,
  type SavedTrip,
  eventAlertNote,
  matchCompanies,
} from "@daybook/core";
import type { DaybookNativeBridge } from "./android-bridge.js";
import { preparePhoto, readPdfBillOnDevice, readPhotoBillOnDevice } from "./money-reader.js";
import {
  findArrivals,
  findConnections,
  findDestination,
  findShopHours,
  findStation,
  loadWeather,
  planTrip,
  transitUrl,
} from "./outing-client.js";
import { AiModelPanel } from "./ai-model-panel.js";
import { askShopCategory } from "./phone-ai.js";
import {
  loadJobs,
  loadMoneyState,
  saveEvents,
  saveJobs,
  saveJobWithSideEffects,
  saveMoneyState,
  saveReminders,
  saveTasks,
} from "./storage.js";

export const chatMemoryKey = "daybook.chat-memory.v1";
export const chatHistoryKey = "daybook.chat-history.v1";
export const chatNotesKey = "daybook.chat-notes.v1";

export type SavedNote = {
  id: string;
  text: string;
  createdAt: string;
};

type ChatMessageUndo =
  | { kind: "add-task"; taskIds: string[]; reminderIds?: string[] }
  | { kind: "add-event"; eventId: string }
  | { kind: "add-note"; noteId: string }
  | { kind: "add-money"; entryId: string; label: string }
  | { kind: "batch"; taskIds: string[]; eventIds: string[]; reminderIds: string[] }
  | { kind: "complete-task"; task: Task }
  | { kind: "delete-task"; task: Task }
  | { kind: "move-task"; task: Task }
  | { kind: "change-event"; event: Event }
  | { kind: "skip-task"; task: Task }
  | { kind: "create-job"; jobId: string; company: string }
  | {
      kind: "update-job";
      prevJob: Job | null;
      createdJobId: string;
      createdEventId?: string;
      createdTaskId?: string;
      replacedEvents?: Event[];
      replacedTasks?: Task[];
      company: string;
    }
  | { kind: "lights-bedtime"; prevEnabled: boolean; prevBedtime: boolean }
  | { kind: "sleep-check-in" }
  | { kind: "stay"; before: AwayStay | null }
  /** Puts things back the way they were before a change said in the chat. */
  | { kind: "restore"; tasks: Task[]; events: Event[]; reminders: Reminder[]; newReminders: string[] };

type PendingModelConfirmation = {
  rawText: string;
  action: ChatAction;
  titleDraft: string;
  minutesDraft: string;
};

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  at: string;
  undo?: ChatMessageUndo;
  undone?: boolean;
  choices?: ChatChoice[];
  mapUrl?: string;
  offerFallback?: string;
  offerSleepForm?: { bed: string; wake: string; note?: string };
  offerTurnOnLights?: boolean;
  modelConfirm?: PendingModelConfirmation;
  /** Written by the AI on the phone. */
  ai?: boolean;
  /** The things this answer is about, in the order they are shown, so the next message can point at them. */
  about?: Subject[];
  topic?: ChatTopic;
  /** The company this answer is about, for "they rejected me". */
  company?: string;
  /** This answer is a question back; here is what you had said. */
  asked?: string;
};

const HOUR_MS = 3_600_000;

/** What an answer was about, also for the ones that only carry an Undo. */
function aboutOf(message: ChatMessage): Subject[] {
  if (message.undone) return [];
  if (message.about) return message.about;
  const undo = message.undo;
  const task = (id: string): Subject => ({ kind: "task", id });
  const event = (id: string): Subject => ({ kind: "event", id });
  switch (undo?.kind) {
    case "add-task":
      return undo.taskIds.map(task);
    case "add-event":
      return [event(undo.eventId)];
    case "batch":
      return [...undo.taskIds.map(task), ...undo.eventIds.map(event)];
    case "complete-task":
    case "move-task":
    case "skip-task":
      return [task(undo.task.id)];
    case "change-event":
      return [event(undo.event.id)];
    case "update-job":
      return undo.createdEventId ? [event(undo.createdEventId)] : [];
    default:
      return [];
  }
}

/** What the conversation is about right now. It comes from the saved messages, so it is still there after a restart. */
function talkSoFar(messages: ChatMessage[], draft: boolean, nowMs: number): Talk {
  const lastUser = messages.map((message) => message.role).lastIndexOf("user");
  const answers = messages.slice(lastUser + 1).filter((message) => nowMs - Date.parse(message.at) < 6 * HOUR_MS);
  const told = messages.slice(-16).filter((message) => aboutOf(message).length > 0 && nowMs - Date.parse(message.at) < 24 * HOUR_MS);
  const latest = told.at(-1);
  const list = told.filter((message) => aboutOf(message).length > 1).at(-1);
  const topic = answers.map((message) => message.topic).filter(Boolean).at(-1);
  const asked = answers.filter((message) => message.asked).at(-1);
  const company = messages.slice(-16).filter((message) => message.company && nowMs - Date.parse(message.at) < 24 * HOUR_MS).at(-1)?.company;
  return {
    about: latest ? aboutOf(latest) : [],
    ...(list ? { list: aboutOf(list) } : {}),
    fresh: Boolean(topic) || Boolean(latest && answers.includes(latest)),
    ...(topic ? { topic } : {}),
    ...(draft ? { draft } : {}),
    ...(company ? { company } : {}),
    ...(asked ? { asked: { said: asked.asked!, question: asked.text } } : {}),
  };
}

/** "What can we do together", "ideas for a date with my girlfriend" */
const OUTING_FOR_TWO = /^(?=.*\b(?:what|where|ideas?|suggest\w*|recommend\w*|something|anything|was|wohin|vorschl\w*)\b)(?=.*\b(?:together|(?:girl|boy)friend|gf|bf|date (?:idea|night)s?|freund(?:in)?|zusammen|zu zweit)\b)(?!.*\b(?:gift|present|buy|cook|say|tell|write|geschenk)\b)/i;

type ChatModelHost = Window &
  typeof globalThis & { daybookChatModel?: unknown };

/** Returns an injected native Android model seam only on Android.
 *  iPhone always uses the built-in rules. */
export function getPlatformChatModel(
  userAgent: string,
  browser: Window & typeof globalThis,
): ChatModel | undefined {
  if (!/Android/i.test(userAgent)) return undefined;
  const candidate = (browser as ChatModelHost).daybookChatModel;
  if (
    candidate &&
    typeof candidate === "object" &&
    typeof (candidate as { parse?: unknown }).parse === "function"
  ) {
    return candidate as ChatModel;
  }
  return undefined;
}

export function readChatMemory(): ChatMemory {
  try {
    const raw: unknown = JSON.parse(
      localStorage.getItem(chatMemoryKey) ?? "[]",
    );
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (item): item is ChatMemory[number] =>
          Boolean(item) &&
          typeof item.input === "string" &&
          item.input.trim().length > 0 &&
          item.input.trim().length <= 200 &&
          typeof item.title === "string" &&
          item.title.trim().length > 0 &&
          item.title.trim().length <= 200 &&
          Number.isInteger(item.minutes) &&
          item.minutes >= 1 &&
          item.minutes <= 1440,
      )
      .slice(-CHAT_MEMORY_LIMIT);
  } catch {
    return [];
  }
}

export function readChatNotes(): SavedNote[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(chatNotesKey) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (item): item is SavedNote =>
          Boolean(item) &&
          typeof item.id === "string" &&
          typeof item.text === "string" &&
          typeof item.createdAt === "string",
      )
      .slice(-200);
  } catch {
    return [];
  }
}

export function saveChatNotes(notes: SavedNote[]): void {
  localStorage.setItem(chatNotesKey, JSON.stringify(notes.slice(-200)));
}

type MoneyDraft = {
  kind: MoneyKind;
  amountText: string;
  currency: string;
  date: string;
  shop: string;
  category: string;
  confidence: "high" | "low";
  confidenceReasons: string[];
  duplicateOf: MoneyEntry | null;
};
const moneyDraftKey = "daybook.money-draft.v1";

function readMoneyDraft(): MoneyDraft | null {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(moneyDraftKey) ?? "null");
    const draft = raw as MoneyDraft | null;
    return draft && [draft.kind, draft.amountText, draft.currency, draft.date, draft.shop, draft.category].every((part) => typeof part === "string") && Array.isArray(draft.confidenceReasons)
      ? draft
      : null;
  } catch {
    return null;
  }
}

function readChatHistory(): ChatMessage[] {
  try {
    const raw: unknown = JSON.parse(
      localStorage.getItem(chatHistoryKey) ?? "[]",
    );
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (item): item is ChatMessage =>
          Boolean(item) &&
          typeof item.id === "string" &&
          (item.role === "user" || item.role === "assistant") &&
          typeof item.text === "string" &&
          typeof item.at === "string",
      )
      .slice(-100);
  } catch {
    return [];
  }
}

function persistChatHistory(messages: ChatMessage[]): void {
  try {
    localStorage.setItem(chatHistoryKey, JSON.stringify(messages.slice(-100)));
  } catch {
    // Ignore storage quota errors for ephemeral chat display history.
  }
}

function undoButtonLabel(undoAction: ChatMessageUndo): string {
  switch (undoAction.kind) {
    case "add-task":
      return "Undo";
    case "add-event":
      return "Undo";
    case "add-money":
      return `Undo ${undoAction.label}`;
    case "add-note":
      return "Undo";
    case "batch":
      return "Undo";
    case "skip-task":
      return `Undo skipping ${undoAction.task.title}`;
    case "change-event":
      return `Undo change to ${undoAction.event.title}`;
    case "complete-task":
      return `Undo completing ${undoAction.task.title}`;
    case "delete-task":
      return `Undo deleting ${undoAction.task.title}`;
    case "move-task":
      return `Undo moving ${undoAction.task.title}`;
    case "create-job":
      return `Undo application to ${undoAction.company}`;
    case "update-job":
      return `Undo ${undoAction.company} update`;
    case "lights-bedtime":
      return "Undo lights change";
    case "sleep-check-in":
      return "Undo sleep check-in";
    case "stay":
      return "Undo where I am";
    case "restore":
      return "Undo";
  }
}

function fmtShortTime(iso: string, zone?: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}

/** "2 June 09:00" pieces for messages about one day. */
function dayName(date: Date, zone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(date);
}

export function isTaskForToday(
  task: Task,
  now: Date,
  zone: string,
  planned?: PlanResult,
): boolean {
  if (task.done) return false;
  if (task.waitingForPlace) return true;
  const todayIso = formatIsoDateParts(getLocalDateParts(now, zone));
  if (task.occurrenceKey) {
    const keyIso = formatIsoDateParts(
      getLocalDateParts(new Date(task.occurrenceKey), zone),
    );
    return keyIso <= todayIso;
  }
  if (task.deadline && new Date(task.deadline).getTime() < now.getTime()) {
    return true;
  }
  if (task.fixedStart) {
    const startIso = formatIsoDateParts(
      getLocalDateParts(new Date(task.fixedStart), zone),
    );
    return startIso <= todayIso;
  }
  if (task.scheduledDate) {
    return task.scheduledDate <= todayIso;
  }
  if (task.deadline) {
    const dlIso = formatIsoDateParts(
      getLocalDateParts(new Date(task.deadline), zone),
    );
    if (dlIso > todayIso) {
      const slot = planned?.scheduled.find(
        (s) => s.task.id === task.id || s.task.seriesId === task.id,
      );
      if (!slot) return false;
      const slotIso = formatIsoDateParts(
        getLocalDateParts(slot.slot.start, zone),
      );
      return slotIso <= todayIso;
    }
    return true;
  }
  return true;
}

type Props = {
  db: IDBDatabase | null;
  tasks: Task[];
  onTasks: (tasks: Task[]) => void;
  events?: Event[];
  /** Appointments from the phone: answered about, never changed or saved. */
  phoneEvents?: Event[];
  onEvents?: (events: Event[]) => void;
  reminders?: Reminder[];
  onReminders?: (reminders: Reminder[]) => void;
  planned?: PlanResult;
  localZone?: string;
  usualBed?: string;
  usualWake?: string;
  onSleepCheckIn?: (bed: string, wake: string) => Promise<string>;
  onUndoSleepCheckIn?: () => Promise<boolean>;
  model?: ChatModel;
  /** The phone AI for open questions, when it is installed. */
  askAi?: AskAi;
  /** More facts it may use, such as your usual places. */
  aiFacts?: string[];
  stepsNow?: () => Promise<string>;
  bodyNow?: (kind: "sleep" | "heartRate" | "walking") => string;
  /** What the day plan needs besides tasks and events. */
  dayExtra?: Partial<DayLife>;
  /** A question handed over from another screen; asked once. */
  question?: string | null;
  onQuestionAsked?: () => void;
  /** Ideas for an outing for two, in words. */
  suggestOutings?: () => Promise<string>;
  /** Finds the branches of a shop and saves them, so arriving there can remind you. */
  onFindPlace?: (name: string) => Promise<string | null>;
  onStudyLink?: (text: string) => Promise<boolean>;
  places?: SavedPlace[];
  onSaveCurrentPlaceForName?: (placeName: string) => Promise<string>;
  readPoint?: () => Promise<GeoPoint | null>;
  onTrip?: (taskId: string, trip: SavedTrip) => void;
  /** The town you said you are in, and where Daybook thinks you will be at a time. */
  stay?: AwayStay | null;
  onStay?: (stay: AwayStay | null) => void;
  whereWhen?: (at: number) => TripPoint | undefined;
  bridge?: DaybookNativeBridge;
  sharedEmailText?: string | null;
  onSharedEmailConsumed?: () => void;
  lightsSettings?: LightsSettings;
  onChangeLightsSettings?: (next: LightsSettings) => void;
  onLightsOff?: (source: "chat") => Promise<string>;
};

export function ChatScreen({
  db,
  tasks,
  onTasks,
  events = [],
  phoneEvents = [],
  onEvents,
  reminders = [],
  onReminders,
  planned,
  localZone,
  usualBed = "23:00",
  usualWake = "07:00",
  onSleepCheckIn,
  onUndoSleepCheckIn,
  model,
  askAi,
  aiFacts = [],
  stepsNow,
  bodyNow,
  dayExtra,
  question,
  onQuestionAsked,
  suggestOutings,
  onFindPlace,
  onStudyLink,
  places = [],
  onSaveCurrentPlaceForName,
  readPoint,
  onTrip,
  stay = null,
  onStay,
  whereWhen,
  bridge,
  sharedEmailText,
  onSharedEmailConsumed,
  lightsSettings,
  onChangeLightsSettings,
  onLightsOff,
}: Props) {
  const allEvents = [...events, ...phoneEvents];
  const tz = localZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const activeModel =
    model ?? getPlatformChatModel(navigator.userAgent, window);
  const [memory, setMemory] = useState<ChatMemory>(readChatMemory);
  const [notes, setNotes] = useState<SavedNote[]>(readChatNotes);
  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    const saved = readChatHistory();
    if (saved.length > 0) return saved;
    return [
      {
        id: "welcome",
        role: "assistant",
        text: "Ask me to add tasks, events, place reminders, check your plan, log sleep, or turn off lights. You can also send a photo or file and I’ll work out what it is.",
        at: new Date().toISOString(),
      },
    ];
  });
  const [input, setInput] = useState("");
  const [offerPlaceName, setOfferPlaceName] = useState<string | null>(null);
  const [editingMemory, setEditingMemory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [thinking, setThinking] = useState(false);
  /** The phone AI's answer so far. */
  const [writing, setWriting] = useState("");
  const [emailFormOpen, setEmailFormOpen] = useState(false);
  const [emailDraft, setEmailDraft] = useState("");
  const [emailProposals, setEmailProposals] = useState<EmailProposal[]>([]);
  const [emailWarning, setEmailWarning] = useState<string | null>(null);
  const [emailPreviewSubject, setEmailPreviewSubject] = useState<string | null>(
    null,
  );
  const [offerReconnectGoogle, setOfferReconnectGoogle] = useState(false);
  const [lastEmailQuery, setLastEmailQuery] = useState<string | null>(null);
  /** The second half of a follow-up, done after the first half is saved. */
  const [after, setAfter] = useState<FollowUp | null>(null);
  const [sleepBedDraft, setSleepBedDraft] = useState(usualBed);
  const [sleepWakeDraft, setSleepWakeDraft] = useState(usualWake);
  const [moneyDraft, setMoneyDraft] = useState<MoneyDraft | null>(readMoneyDraft);
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  // An open expense is still there after a restart, like the question that belongs to it.
  useEffect(() => {
    try {
      if (moneyDraft) localStorage.setItem(moneyDraftKey, JSON.stringify(moneyDraft));
      else localStorage.removeItem(moneyDraftKey);
    } catch {
      // It only means that the draft is gone after a restart.
    }
  }, [moneyDraft]);

  useEffect(() => {
    persistChatHistory(messages);
    if (typeof threadEndRef.current?.scrollIntoView === "function") {
      threadEndRef.current.scrollIntoView({ behavior: "auto" });
    }
  }, [messages]);

  useEffect(() => {
    if (!bridge?.setChatOpen) return;
    void bridge.setChatOpen({ open: true }).catch(() => {});
    return () => {
      void bridge.setChatOpen?.({ open: false }).catch(() => {});
    };
  }, [bridge]);

  function saveLearnedExample(
    phrase: string,
    title: string,
    minutes: number,
    event = false,
  ): boolean {
    const cleanInput = phrase.trim();
    const cleanTitle = title.trim();
    if (
      !cleanInput ||
      cleanInput.length > 200 ||
      !cleanTitle ||
      cleanTitle.length > 200 ||
      !Number.isInteger(minutes) ||
      minutes < 1 ||
      minutes > 1440
    ) {
      return false;
    }
    const next = [
      ...memory.filter(
        (entry) =>
          entry.input.trim().toLocaleLowerCase() !==
          cleanInput.toLocaleLowerCase(),
      ),
      { input: cleanInput, title: cleanTitle, minutes, ...(event ? { event } : {}) },
    ].slice(-CHAT_MEMORY_LIMIT);
    try {
      localStorage.setItem(chatMemoryKey, JSON.stringify(next));
      setMemory(next);
      return true;
    } catch {
      return false;
    }
  }

  function describeModelSuggestion(action: ChatAction): string {
    // The day and time are part of what the user is asked to confirm.
    const at = (iso: string, end?: string) =>
      formatFriendlyChatDateTime(new Date(iso), end ? new Date(end) : undefined, new Date(), tz);
    const onDay = (iso: string) => dayName(new Date(`${iso}T12:00:00Z`), "UTC");
    const repeats = (rule?: string) => (rule ? `, repeats ${describeRecurrence(rule)}` : "");
    const named = (taskId: string) => tasks.find((task) => task.id === taskId)?.title ?? "that task";
    switch (action.type) {
      case "create-task": {
        const when = action.fixedStart
          ? `, ${at(action.fixedStart)}`
          : action.scheduledDate
            ? `, ${onDay(action.scheduledDate)}`
            : action.deadline
              ? `, due by ${at(action.deadline)}`
              : "";
        return `add task “${action.title}”${when} (${action.minutes} minutes)${repeats(action.recurrence)}`;
      }
      case "create-event":
        return `add event “${action.title}”, ${at(action.start, action.end)}${repeats(action.recurrence)}`;
      case "create-job":
        return `record job application to ${action.company} for ${action.role}`;
      case "update-job":
        return `update ${action.company} to ${action.stage}${action.interviewAt ? `, ${at(action.interviewAt)}` : ""}`;
      case "complete-task":
        return `mark “${named(action.taskId)}” as done`;
      case "move-task":
        return `move “${named(action.taskId)}” to ${action.fixedStart ? at(action.fixedStart) : action.scheduledDate ? onDay(action.scheduledDate) : at(action.deadline)}`;
      case "query-open":
        return "show what is left today";
      case "query-applications":
        return "show your recent applications";
      case "query-list":
        return action.only ? "show your reminders" : "show your list";
      case "query-day":
        return `show what is planned for ${action.label}`;
      case "query-now":
        return "show what to do now";
      case "query-free":
        return `check if you are free ${action.label}`;
      case "clarify":
        return action.question;
      default:
        return "save an item";
    }
  }

  function pushAssistant(
    text: string,
    extra?: Partial<
      Pick<
        ChatMessage,
        | "undo"
        | "mapUrl"
        | "choices"
        | "offerFallback"
        | "offerSleepForm"
        | "offerTurnOnLights"
        | "modelConfirm"
        | "ai"
        | "about"
        | "topic"
        | "company"
        | "asked"
      >
    >,
  ) {
    setMessages((prev) =>
      [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: "assistant" as const,
          text,
          at: new Date().toISOString(),
          ...extra,
        },
      ].slice(-100),
    );
  }

  function pushUser(text: string) {
    setMessages((prev) =>
      [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: "user" as const,
          text,
          at: new Date().toISOString(),
        },
      ].slice(-100),
    );
  }

  function clearHistory() {
    const fresh: ChatMessage[] = [
      {
        id: "welcome",
        role: "assistant",
        text: "Chat cleared. Ask me anything whenever you are ready.",
        at: new Date().toISOString(),
      },
    ];
    setMessages(fresh);
    try {
      localStorage.removeItem(chatHistoryKey);
    } catch {
      // Ignore clear error.
    }
  }

  async function previewRawEmail(
    rawText: string,
    meta?: {
      subject?: string;
      from?: string;
      date?: string;
      source?: "shared" | "gmail" | "imap";
    },
  ) {
    if (!db) return 0;
    const jobs = await loadJobs(db);
    const parsed = parseEmailToProposals(
      {
        subject: meta?.subject,
        from: meta?.from,
        date: meta?.date,
        body: rawText,
        source: meta?.source ?? "shared",
      },
      jobs,
      new Date(),
    );
    setEmailProposals(parsed.proposals);
    setEmailWarning(parsed.untrustedNotice ?? null);
    setEmailPreviewSubject(parsed.subject);
    if (parsed.proposals.length === 0) {
      pushAssistant(
        parsed.untrustedNotice
          ? parsed.untrustedNotice
          : `No tasks, events, or job updates found in “${parsed.subject}”.`,
      );
    } else {
      pushAssistant(
        `Found ${parsed.proposals.length} suggestion${parsed.proposals.length === 1 ? "" : "s"} from “${parsed.subject}”. Confirm each item below.`,
      );
    }
    return parsed.proposals.length;
  }

  useEffect(() => {
    if (!sharedEmailText || !db) return;
    void previewRawEmail(sharedEmailText, { source: "shared" }).finally(() => {
      onSharedEmailConsumed?.();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharedEmailText, db]);

  async function runMailboxSearch(query: string) {
    if (!db) return;
    const android = /Android/i.test(navigator.userAgent);
    if (!android || !bridge?.searchEmail) {
      setOfferReconnectGoogle(false);
      pushAssistant(formatEmailErrorMessage("not_supported"));
      return;
    }
    setOfferReconnectGoogle(false);
    setLastEmailQuery(query);
    try {
      const result = await bridge.searchEmail({ query, maxResults: 5 });
      if (!result.ok) {
        if (result.errorCode === "auth_expired") {
          setOfferReconnectGoogle(true);
        }
        pushAssistant(
          result.message ?? formatEmailErrorMessage(result.errorCode, "google"),
        );
        return;
      }
      if (result.messages.length === 0) {
        setEmailProposals([]);
        setEmailPreviewSubject(null);
        setEmailWarning(null);
        pushAssistant(`No matching emails found for “${query}”.`);
        return;
      }
      const jobs = await loadJobs(db);
      const allProposals: EmailProposal[] = [];
      let warning: string | null = null;
      const messages = result.messages.map((message) => ("raw" in message ? openRawEmail(message) : message));
      for (const message of messages) {
        const parsed = parseEmailToProposals(message, jobs, new Date());
        if (parsed.untrustedNotice) warning = parsed.untrustedNotice;
        for (const proposal of parsed.proposals) {
          allProposals.push({
            ...proposal,
            id: `${message.id}-${proposal.id}`,
          });
        }
      }
      setEmailProposals(allProposals);
      setEmailWarning(warning);
      setEmailPreviewSubject(
        result.messages.length === 1
          ? messages[0].subject
          : `${result.messages.length} matching emails`,
      );
      if (allProposals.length === 0) {
        pushAssistant(
          warning ??
            `Found ${result.messages.length} email${result.messages.length === 1 ? "" : "s"}, but no tasks, events, or job updates to propose.`,
        );
      } else {
        pushAssistant(
          `Found ${allProposals.length} suggestion${allProposals.length === 1 ? "" : "s"} from read-only email search. Confirm each item below.`,
        );
      }
    } catch {
      pushAssistant(formatEmailErrorMessage("network_error", "google"));
    }
  }

  async function confirmEmailProposal(proposal: EmailProposal) {
    if (!db || busy) return;
    setBusy(true);
    try {
      if (proposal.kind === "event") {
        const created: Event = {
          id: crypto.randomUUID(),
          kind: "event",
          title: proposal.title,
          start: proposal.start,
          end: proposal.end,
          ...(proposal.place ? { place: proposal.place } : {}),
          createdAt: new Date().toISOString(),
        };
        const updated = [created, ...events];
        await saveEvents(db, updated);
        onEvents?.(updated);
        setEmailProposals((list) =>
          list.filter((item) => item.id !== proposal.id),
        );
        pushAssistant(
          `Saved event “${created.title}”, ${formatFriendlyChatDateTime(new Date(created.start), new Date(created.end), new Date(), tz)}.`,
          { undo: { kind: "add-event", eventId: created.id } },
        );
        return;
      }
      if (proposal.kind === "task") {
        const created = makeTask(proposal.title, proposal.minutes);
        if (proposal.deadline) created.deadline = proposal.deadline;
        const updated = [created, ...tasks];
        await saveTasks(db, updated);
        onTasks(updated);
        setEmailProposals((list) =>
          list.filter((item) => item.id !== proposal.id),
        );
        pushAssistant(
          `Saved task “${created.title}” (${created.minutes} minutes).`,
          { undo: { kind: "add-task", taskIds: [created.id] } },
        );
        return;
      }
      const jobs = await loadJobs(db);
      const stamp = new Date().toISOString();
      const existing = proposal.jobId
        ? jobs.find((item) => item.id === proposal.jobId)
        : undefined;
      const updatedJob: Job = existing
        ? {
            ...existing,
            stage: proposal.stage,
            history: [...existing.history, { stage: proposal.stage, at: stamp }],
            ...(proposal.stage === "applied" && !existing.appliedAt
              ? { appliedAt: stamp }
              : {}),
            ...(proposal.stage === "rejected"
              ? { result: "Rejected", resultDate: stamp.slice(0, 10) }
              : {}),
            ...(proposal.stage === "interview" && proposal.interviewAt
              ? { interviewAt: proposal.interviewAt }
              : {}),
          }
        : {
            id: crypto.randomUUID(),
            kind: jobKindFor(proposal.role),
            company: proposal.company,
            role: proposal.role,
            stage: proposal.stage,
            ...(proposal.stage === "applied" ? { appliedAt: stamp } : {}),
            ...(proposal.stage === "rejected"
              ? { result: "Rejected", resultDate: stamp.slice(0, 10) }
              : {}),
            ...(proposal.stage === "interview" && proposal.interviewAt
              ? { interviewAt: proposal.interviewAt }
              : {}),
            history: [{ stage: proposal.stage, at: stamp }],
          };
      const nextJobs = existing
        ? jobs.map((item) => (item.id === existing.id ? updatedJob : item))
        : [updatedJob, ...jobs];
      let nextEvents: Event[] | undefined;
      let nextTasks: Task[] | undefined;
      let addedIds: { createdEventId: string; createdTaskId: string } | undefined;
      if (proposal.stage === "interview" && proposal.interviewAt) {
        const startMs = Date.parse(proposal.interviewAt);
        if (Number.isFinite(startMs)) {
          const endIso = new Date(startMs + 60 * 60_000).toISOString();
          const interviewEvent: Event = {
            id: crypto.randomUUID(),
            kind: "event",
            title: `${updatedJob.role} interview · ${updatedJob.company}`,
            start: proposal.interviewAt,
            end: endIso,
            ...(proposal.place ? { place: proposal.place } : {}),
            locked: true,
            createdAt: stamp,
          };
          const prep = makeTask(
            `Prepare for ${updatedJob.role} interview at ${updatedJob.company}`,
            45,
          );
          prep.deadline = proposal.interviewAt;
          prep.priority = 4;
          addedIds = { createdEventId: interviewEvent.id, createdTaskId: prep.id };
          nextEvents = [interviewEvent, ...events];
          nextTasks = [prep, ...tasks];
        }
      }
      await saveJobWithSideEffects(db, {
        jobs: nextJobs,
        ...(nextTasks ? { tasks: nextTasks } : {}),
        ...(nextEvents ? { events: nextEvents } : {}),
      });
      if (nextEvents) onEvents?.(nextEvents);
      if (nextTasks) onTasks(nextTasks);
      // The appointment is in the calendar now, so it is not offered a second time.
      setEmailProposals((list) =>
        list.filter((item) => item.id !== proposal.id && !(nextEvents && item.kind === "event" && item.start === proposal.interviewAt)),
      );
      pushAssistant(
        proposal.stage === "rejected"
          ? `Updated ${updatedJob.company} to rejected. Take your time — keep going with the others.`
          : proposal.stage === "interview"
            ? `Updated ${updatedJob.company} to interview${nextEvents ? " and added the fixed event and prep task" : ""}.` +
              (nextEvents && proposal.interviewAt
                ? ` It is ${formatFriendlyChatDateTime(new Date(proposal.interviewAt), undefined, new Date(), tz)}${proposal.place ? `, ${proposal.place}` : ""}.` +
                  eventAlertNote(nextEvents[0].title, proposal.interviewAt, new Date())
                : "")
            : `Updated ${updatedJob.company} to applied.`,
        {
          undo: {
            kind: "update-job",
            prevJob: existing ?? null,
            createdJobId: updatedJob.id,
            company: updatedJob.company,
            ...addedIds,
          },
        },
      );
    } catch {
      pushAssistant("Could not save that email item. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  }

  /** What is open between two moments, with every repeat on its own day. */
  function comingUp(from: Date, to: Date): { events: Event[]; tasks: Task[] } {
    return {
      events: expandEventOccurrences(allEvents, from, to, tz),
      tasks: expandTaskOccurrences(tasks.filter((task) => !task.done && !task.waitingForPlace), from, to, tz),
    };
  }

  function dayAgenda(dateIso: string, label: string, now: Date): { text: string; about: Subject[] } {
    const itemsOnDay: { sort: number; line: string; about: Subject }[] = [];
    const [year, month, day] = dateIso.split("-").map(Number);
    const midnight = localDateToUtc({ year, month, day }, 0, 0, tz);
    const coming = comingUp(midnight, new Date(localDateToUtc(addLocalDays({ year, month, day }, 1), 0, 0, tz).getTime() - 1));
    for (const ev of coming.events) {
      const evIso = formatIsoDateParts(
        getLocalDateParts(new Date(ev.start), tz),
      );
      if (evIso === dateIso) {
        itemsOnDay.push({
          sort: new Date(ev.start).getTime(),
          line: ev.allDay ? `${ev.title} (all day)` : `${fmtShortTime(ev.start, tz)}–${fmtShortTime(ev.end, tz)} ${ev.title}`,
          about: { kind: "event", id: ev.seriesId ?? ev.id },
        });
      }
    }
    const seenTaskIds = new Set<string>();
    for (const { task, slot } of planned?.scheduled ?? []) {
      const slotIso = formatIsoDateParts(getLocalDateParts(slot.start, tz));
      if (slotIso === dateIso) {
        seenTaskIds.add(task.seriesId ?? task.id);
        itemsOnDay.push({
          sort: slot.start.getTime(),
          line: `${fmtShortTime(slot.start.toISOString(), tz)}–${fmtShortTime(slot.end.toISOString(), tz)} ${task.title}`,
          about: { kind: "task", id: task.seriesId ?? task.id },
        });
      }
    }
    for (const task of coming.tasks) {
      const id = task.seriesId ?? task.id;
      if (seenTaskIds.has(id)) continue;
      if (task.fixedStart) {
        const fsIso = formatIsoDateParts(
          getLocalDateParts(new Date(task.fixedStart), tz),
        );
        if (fsIso === dateIso) {
          const endStr = task.fixedEnd
            ? `–${fmtShortTime(task.fixedEnd, tz)}`
            : "";
          itemsOnDay.push({
            sort: new Date(task.fixedStart).getTime(),
            line: `${fmtShortTime(task.fixedStart, tz)}${endStr} ${task.title}`,
            about: { kind: "task", id },
          });
        }
      } else if (task.scheduledDate === dateIso) {
        itemsOnDay.push({
          sort: now.getTime() + 86_400_000,
          line: `${task.title} (${task.minutes}m)`,
          about: { kind: "task", id },
        });
      }
    }
    itemsOnDay.sort((a, b) => a.sort - b.sort);
    if (itemsOnDay.length === 0) {
      return { text: `Nothing planned for ${label} yet.`, about: [] };
    }
    return { text: `For ${label}: ${itemsOnDay.map((i) => i.line).join(" · ")}.`, about: itemsOnDay.map((i) => i.about) };
  }

  function describeSavedTask(
    task: Task,
    now: Date,
    withReminder: boolean,
  ): string {
    if (task.fixedStart) {
      const when = formatFriendlyChatDateTime(
        new Date(task.fixedStart),
        undefined,
        now,
        tz,
      );
      const repeat = task.recurrence
        ? `, repeats ${describeRecurrence(task.recurrence)}`
        : "";
      const early =
        Date.parse(task.fixedStart) - now.getTime() > 2 * 60_000
          ? " 2 minutes before and on time"
          : "";
      const rem = withReminder ? `, with a reminder${early}` : "";
      return `“${task.title}”, ${when}${repeat}${rem}`;
    }
    if (task.scheduledDate) {
      const parts = task.scheduledDate.split("-").map(Number);
      const dateObj = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], 12));
      const todayIso = formatIsoDateParts(getLocalDateParts(now, tz));
      const tomorrowIso = formatIsoDateParts(
        addLocalDays(getLocalDateParts(now, tz), 1),
      );
      const dayLabel =
        task.scheduledDate === tomorrowIso
          ? "tomorrow"
          : task.scheduledDate === todayIso
            ? "today"
            : new Intl.DateTimeFormat("en-GB", {
                timeZone: tz,
                weekday: "short",
                day: "numeric",
                month: "short",
              }).format(dateObj);
      const windowText = task.preferredHours
        ? ` (${String(task.preferredHours.start).padStart(2, "0")}:00–${String(task.preferredHours.end).padStart(2, "0")}:00)`
        : "";
      const repeat = task.recurrence
        ? `, repeats ${describeRecurrence(task.recurrence)}`
        : "";
      return `“${task.title}”, ${dayLabel}${windowText}${repeat}`;
    }
    if (task.deadline && !task.recurrence) {
      return `“${task.title}” (${task.minutes} minutes), due by ${dayName(new Date(task.deadline), tz)}, ${fmtShortTime(task.deadline, tz)}`;
    }
    const repeat = task.recurrence
      ? `, repeats ${describeRecurrence(task.recurrence)}`
      : "";
    return `“${task.title}” (${task.minutes} minutes${repeat})`;
  }

  function describeRecurrence(rule: string): string {
    if ((rule.split("BYDAY=")[1] ?? "").includes(",")) return recurrenceLabel(rule);
    if (rule === "FREQ=DAILY") return "every day";
    if (rule === "FREQ=MONTHLY") return "every month";
    if (rule === "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR") return "weekdays";
    if (rule.includes("INTERVAL=2") && rule.includes("WEEKLY")) {
      return "every 2 weeks";
    }
    if (rule.includes("WEEKLY")) return "every week";
    return rule.toLowerCase();
  }

  function buildTaskFromAction(
    action: Extract<ChatAction, { type: "create-task" }>,
    now: Date,
  ): { task: Task; reminder?: Reminder } {
    const task: Task = {
      ...makeTask(action.title, action.minutes),
      ...(action.deadline ? { deadline: action.deadline } : {}),
      ...(action.recurrence ? { recurrence: action.recurrence } : {}),
      ...(action.fixedStart ? { fixedStart: action.fixedStart } : {}),
      ...(action.fixedEnd ? { fixedEnd: action.fixedEnd } : {}),
      ...(action.locked ? { locked: true } : {}),
      ...(action.scheduledDate ? { scheduledDate: action.scheduledDate } : {}),
      ...(action.preferredHours
        ? { preferredHours: action.preferredHours }
        : {}),
    };
    const reminder =
      action.createReminder && action.fixedStart
        ? {
            id: crypto.randomUUID(),
            kind: "reminder" as const,
            title: action.title,
            taskId: task.id,
            at: action.fixedStart,
            createdAt: now.toISOString(),
          }
        : undefined;
    return { task, reminder };
  }

  /** The application shows the same interview time as the calendar. */
  async function followInterview(event: Event, start: string | undefined) {
    const name = /^Interview · (.+)$/.exec(event.title)?.[1];
    if (!db || !name) return;
    const jobs = await loadJobs(db);
    const job = jobs.find((one) => one.company === name && one.stage === "interview" && (one.interviewAt ?? "") === event.start);
    if (!job) return;
    const { interviewAt: _old, ...rest } = job;
    await saveJobs(db, jobs.map((one) => (one === job ? { ...rest, ...(start ? { interviewAt: start } : {}) } : one)));
  }

  async function executeAction(action: ChatAction, rawText: string) {
    if (!db) return;
    const now = new Date();
    if (action.type === "complete-task" && action.spentMinor) {
      const task = tasks.find((entry) => entry.id === action.taskId);
      const shop = task?.place?.split(",")[0] ?? "Pickup";
      const guess = suggestCategory(shop, "expense", {});
      await executeAction({ type: "complete-task", taskId: action.taskId }, rawText);
      await executeAction(
        {
          type: "create-money-entry",
          kind: "expense",
          amountMinor: action.spentMinor,
          currency: (await loadMoneyState(db)).defaultCurrency,
          date: formatIsoDateParts(getLocalDateParts(now, tz)),
          shop,
          category: guess.category,
          confidence: "low",
          confidenceReasons: ["Read from your message"],
        },
        rawText,
      );
      return;
    }
    if (action.type === "query-open") {
      const openToday = tasks
        .map((t) => showCurrentOccurrence(t, now.getTime(), tz))
        .filter((t) => isTaskForToday(t, now, tz, planned));
      const waiting = openToday.filter((t) => t.waitingForPlace);
      const timed = openToday.filter((t) => !t.waitingForPlace);
      const { events: nextEvents } = comingUp(new Date(now.getTime() - 24 * HOUR_MS), new Date(now.getTime() + 24 * HOUR_MS));
      const eventLeft = nextEvents.some(
        (ev) =>
          Date.parse(ev.end) > now.getTime() &&
          formatIsoDateParts(getLocalDateParts(new Date(ev.start), tz)) ===
            formatIsoDateParts(getLocalDateParts(now, tz)),
      );
      if (openToday.length === 0 && !eventLeft) {
        pushAssistant("Nothing is left for today.", { topic: "day" });
        return;
      }
      const parts: string[] = [];
      const todayKey = formatIsoDateParts(getLocalDateParts(now, tz));
      const comingToday = nextEvents
        .filter(
          (ev) =>
            Date.parse(ev.end) > now.getTime() &&
            formatIsoDateParts(getLocalDateParts(new Date(ev.start), tz)) ===
              todayKey,
        );
      const eventsToday = comingToday.map((ev) => `${fmtShortTime(ev.start, tz)} ${ev.title}`);
      if (eventsToday.length > 0) {
        parts.push(`Today’s events: ${eventsToday.join(", ")}`);
      }
      if (timed.length > 0) {
        parts.push(
          `${timed.length} task${timed.length === 1 ? "" : "s"} left today: ${timed
            .slice(0, 5)
            .map((t) => t.title)
            .join(", ")}${timed.length > 5 ? ", …" : ""}`,
        );
      }
      if (waiting.length > 0) {
        parts.push(
          `Waiting for a place: ${waiting
            .map((t) => `${t.title} (${t.place})`)
            .join(", ")}`,
        );
      }
      pushAssistant(`${parts.join(". ")}.`, {
        about: [
          ...comingToday.map((ev): Subject => ({ kind: "event", id: ev.seriesId ?? ev.id })),
          ...[...timed.slice(0, 5), ...waiting].map((t): Subject => ({ kind: "task", id: t.seriesId ?? t.id })),
        ],
        topic: "day",
      });
      return;
    }
    if (action.type === "query-list") {
      const rings = new Set(reminders.map((reminder) => reminder.taskId));
      const open = tasks
        .map((task) => showCurrentOccurrence(task, now.getTime(), tz))
        .filter((task) => !task.done && (!action.only || rings.has(task.seriesId ?? task.id)))
        .sort((a, b) => (a.fixedStart ?? a.deadline ?? "9").localeCompare(b.fixedStart ?? b.deadline ?? "9"));
      const shown = open.slice(0, 10);
      const line = (task: Task) =>
        `${task.title}${task.fixedStart ? `, ${formatFriendlyChatDateTime(new Date(task.fixedStart), undefined, now, tz)}` : task.waitingForPlace ? ` (when you are at ${task.place})` : ""}${task.recurrence ? `, repeats ${recurrenceLabel(task.recurrence)}` : ""}`;
      pushAssistant(
        open.length === 0
          ? action.only ? "No reminders are set." : "Your list is empty."
          : `${action.only ? "Your reminders" : "On your list"}:\n${shown.map((task, index) => `${index + 1}. ${line(task)}`).join("\n")}${open.length > shown.length ? `\n… and ${open.length - shown.length} more` : ""}`,
        { about: shown.map((task): Subject => ({ kind: "task", id: task.seriesId ?? task.id })) },
      );
      return;
    }
    if (action.type === "query-money") {
      const money = await loadMoneyState(db);
      const totals = sumSpending(money.entries, action.from, action.to, action.about);
      const what = action.about ? ` on ${action.about}` : "";
      pushAssistant(
        totals.length === 0
          ? `I have no spending${what} saved for ${action.label}.`
          : `You spent ${totals
              .map((total) => formatMoneyMinor(total.netMinor, total.currency))
              .join(" and ")}${what} ${action.label} (${totals.reduce((sum, total) => sum + total.count, 0)} saved in Money).`,
        { topic: "money" },
      );
      return;
    }
    if (action.type === "query-day") {
      if (!action.days || action.days === 1) {
        const { text, about } = dayAgenda(action.date, action.label, now);
        pushAssistant(text, { about, topic: "day" });
        return;
      }
      const [year, month, day] = action.date.split("-").map(Number);
      const lines: string[] = [];
      const about: Subject[] = [];
      for (let offset = 0; offset < action.days; offset += 1) {
        const parts = addLocalDays({ year, month, day }, offset);
        const label = dayName(
          new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12)),
          "UTC",
        );
        const agenda = dayAgenda(formatIsoDateParts(parts), label, now);
        if (agenda.about.length > 0) lines.push(agenda.text.slice(4));
        about.push(...agenda.about);
      }
      pushAssistant(
        lines.length > 0
          ? lines.join("\n")
          : `Nothing planned for ${action.label} yet.`,
        { about, topic: "day" },
      );
      return;
    }
    if (action.type === "query-find") {
      const stem = (word: string) => word.toLocaleLowerCase().replace(/s$/, "");
      const wanted = action.text.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stem);
      const fits = (title: string) => {
        const have = title.split(/[^\p{L}\p{N}]+/u).map(stem);
        return wanted.every((word) => have.includes(word));
      };
      const found = [
        ...comingUp(new Date(now.getTime() - 24 * HOUR_MS), new Date(now.getTime() + 62 * 24 * HOUR_MS))
          .events.filter((ev, index, all) => fits(ev.title) && Date.parse(ev.end) > now.getTime() && !(ev.seriesId && all.slice(0, index).some((one) => one.seriesId === ev.seriesId && Date.parse(one.end) > now.getTime())))
          .map((ev) => ({ title: ev.title, start: ev.start, about: { kind: "event", id: ev.seriesId ?? ev.id } as Subject })),
        ...tasks
          .map((t) => showCurrentOccurrence(t, now.getTime(), tz))
          .filter((t) => !t.done && fits(t.title))
          .map((t) => ({ title: t.title, start: t.fixedStart ?? t.deadline, about: { kind: "task", id: t.seriesId ?? t.id } as Subject })),
      ].sort((a, b) => (a.start ?? "9").localeCompare(b.start ?? "9"));
      pushAssistant(
        found.length > 0
          ? `${found
              .slice(0, 5)
              .map((item) =>
                item.start
                  ? `${item.title}: ${dayName(new Date(item.start), tz)}, ${fmtShortTime(item.start, tz)}`
                  : `${item.title}: no time set`,
              )
              .join("\n")}`
          : `I couldn’t find anything coming up for “${action.text}”.`,
        { about: found.slice(0, 5).map((item) => item.about) },
      );
      return;
    }
    if (action.type === "query-brief") {
      const life: DayLife = { now, zone: tz, tasks, events: allEvents, reminders, planned, ...dayExtra, jobs: await loadJobs(db) };
      const easy = Boolean(action.easy);
      const kept = new Set(planDay(life, true).map((step) => step.taskId));
      const movable = easy
        ? planDay(life).filter((step) => step.kind === "task" && !kept.has(step.taskId) && !tasks.find((task) => task.id === step.taskId)?.recurrence).slice(0, 4)
        : [];
      const next = addLocalDays(getLocalDateParts(now, tz), 1);
      pushAssistant(`${action.hello ? `${action.hello} ` : ""}${dayPlanText(life, easy)}`, movable.length ? {
        choices: movable.map((step) => ({
          label: `Move “${step.title}” to tomorrow`,
          action: { type: "move-task", taskId: step.taskId!, deadline: localDateToUtc(next, 23, 59, tz).toISOString(), scheduledDate: formatIsoDateParts(next) },
        })),
      } : undefined);
      return;
    }
    if (action.type === "query-silent") {
      const jobs = (await loadJobs(db)).filter((job) => job.stage === "applied");
      const ask = jobsToFollowUp(jobs, now.getTime(), 8);
      pushAssistant(
        jobs.length === 0
          ? "No application is waiting for a reply."
          : `${jobs.length} application${jobs.length === 1 ? " is" : "s are"} still without a reply.` +
            (ask.length
              ? ` Worth a friendly question now, sent two to eight weeks ago:\n${ask.map((job) => `- ${job.company}: ${job.role}, sent ${dayName(new Date(job.appliedAt ?? job.phdSentAt!), tz)}`).join("\n")}`
              : " None is between two and eight weeks old, so there is no one to remind now."),
      );
      return;
    }
    if (action.type === "create-note") {
      const note: SavedNote = { id: crypto.randomUUID(), text: action.text, createdAt: now.toISOString() };
      const next = [...notes, note];
      saveChatNotes(next);
      setNotes(next);
      pushAssistant(`Saved note: “${note.text}”. You find it under More › Inbox.`, { undo: { kind: "add-note", noteId: note.id } });
      return;
    }
    if (action.type === "change-task") {
      const target = tasks.find((task) => task.id === action.taskId);
      if (!target) {
        pushAssistant("That task is no longer in the list. Refresh and try again.");
        return;
      }
      const changed: Task = {
        ...target,
        ...(action.title ? { title: action.title } : {}),
        ...(action.priority ? { priority: action.priority } : {}),
        ...(action.minutes ? { minutes: action.minutes, baseMinutes: action.minutes } : {}),
        ...(action.minutes && target.fixedStart ? { fixedEnd: new Date(Date.parse(target.fixedStart) + action.minutes * 60_000).toISOString() } : {}),
      };
      const updated = tasks.map((task) => (task.id === target.id ? changed : task));
      await saveTasks(db, updated);
      onTasks(updated);
      pushAssistant(
        action.title ? `Renamed it to “${changed.title}”.`
          : action.minutes ? `“${changed.title}” now takes ${changed.minutes} minutes.`
            : `“${changed.title}” now has ${["", "low", "normal", "high", "urgent"][changed.priority]} priority.`,
        { undo: { kind: "move-task", task: target } },
      );
      return;
    }
    if (action.type === "query-now") {
      const nowMs = now.getTime();
      const activeEvent = comingUp(new Date(nowMs - 24 * HOUR_MS), now).events.filter((ev) => !ev.allDay).find(
        (ev) =>
          new Date(ev.start).getTime() <= nowMs &&
          new Date(ev.end).getTime() > nowMs,
      );
      if (activeEvent) {
        pushAssistant(
          `Right now: ${activeEvent.title} until ${fmtShortTime(activeEvent.end, tz)}.`,
          { about: [{ kind: "event", id: activeEvent.seriesId ?? activeEvent.id }] },
        );
        return;
      }
      const upcomingSlot = [...(planned?.scheduled ?? [])]
        .filter((s) => s.slot.end.getTime() > nowMs)
        .sort((a, b) => a.slot.start.getTime() - b.slot.start.getTime())[0];
      if (upcomingSlot) {
        const when = formatFriendlyChatDateTime(
          upcomingSlot.slot.start,
          upcomingSlot.slot.end,
          now,
          tz,
        );
        pushAssistant(`Next up: “${upcomingSlot.task.title}”, ${when}.`, { about: [{ kind: "task", id: upcomingSlot.task.seriesId ?? upcomingSlot.task.id }] });
        return;
      }
      const openFlex = tasks.find((t) => !t.done && !t.waitingForPlace);
      if (openFlex) {
        pushAssistant(`You can start “${openFlex.title}” (${openFlex.minutes}m).`, { about: [{ kind: "task", id: openFlex.id }] });
        return;
      }
      pushAssistant("Nothing is scheduled right now.");
      return;
    }
    if (action.type === "query-free") {
      const startMs = new Date(action.start).getTime();
      const endMs = new Date(action.end).getTime();
      const conflicts: string[] = [];
      const near = comingUp(new Date(startMs - 24 * HOUR_MS), new Date(endMs));
      for (const ev of near.events) {
        if (ev.allDay) continue;
        const es = new Date(ev.start).getTime();
        const ee = new Date(ev.end).getTime();
        if (es < endMs && ee > startMs) {
          conflicts.push(
            `${ev.title} (${fmtShortTime(ev.start, tz)}–${fmtShortTime(ev.end, tz)})`,
          );
        }
      }
      const inPlan = new Set<string>();
      for (const { task, slot } of planned?.scheduled ?? []) {
        if (slot.start.getTime() < endMs && slot.end.getTime() > startMs) {
          inPlan.add(task.seriesId ?? task.id);
          conflicts.push(
            `${task.title} (${fmtShortTime(slot.start.toISOString(), tz)}–${fmtShortTime(slot.end.toISOString(), tz)})`,
          );
        }
      }
      // The plan only knows the next days; later appointments of yours count as well.
      for (const task of near.tasks) {
        if (!task.fixedStart || inPlan.has(task.seriesId ?? task.id)) continue;
        const end = task.fixedEnd ?? new Date(Date.parse(task.fixedStart) + task.minutes * 60_000).toISOString();
        if (Date.parse(task.fixedStart) < endMs && Date.parse(end) > startMs) conflicts.push(`${task.title} (${fmtShortTime(task.fixedStart, tz)}–${fmtShortTime(end, tz)})`);
      }
      if (conflicts.length === 0) {
        pushAssistant(`Yes, you are free ${action.label}.`, { topic: "free" });
      } else {
        pushAssistant(`Busy ${action.label}: ${conflicts.join(", ")}.`, { topic: "free" });
      }
      return;
    }
    if (action.type === "query-applications") {
      try {
        const jobs = await loadJobs(db);
        if (action.only) {
          const companies = companiesWithNews(jobs, action.only);
          const [none, some] = {
            rejected: ["No saved application was rejected.", "rejected you"],
            interview: ["No interview is saved.", "invited you"],
            offer: ["No offer is saved.", "made you an offer"],
          }[action.only];
          pushAssistant(
            companies.length === 0 ? none : `${companies.length} ${some}: ${companies.slice(0, 8).join(", ")}${companies.length > 8 ? ", …" : ""}.`,
            companies.length === 1 ? { company: companies[0] } : {},
          );
          return;
        }
        const nowMs = Date.now();
        const count =
          computeJobStats(jobs, "career", nowMs).appliedThisWeek +
          computeJobStats(jobs, "casual", nowMs).appliedThisWeek +
          computeJobStats(jobs, "phd", nowMs).appliedThisWeek;
        const open = jobs.filter((job) => job.stage === "applied" || job.stage === "interview");
        const names = open.slice(0, 5).map((job) => `${job.company}${job.stage === "interview" ? " (interview)" : ""}`);
        pushAssistant(
          `${count} application${count === 1 ? "" : "s"} recorded in the last seven days. ` +
            (open.length === 0 ? "None is open." : `${open.length} open: ${names.join(", ")}${open.length > 5 ? ", …" : ""}.`),
          open.length === 1 ? { company: open[0].company } : {},
        );
      } catch {
        pushAssistant("I could not read saved job records. Try again.");
      }
      return;
    }
    if (action.type === "lights-off") {
      if (action.mode === "bedtime") {
        if (!onChangeLightsSettings || !lightsSettings) {
          pushAssistant(
            "When you go to sleep, Daybook will send a lights-off notification that Samsung Modes and Routines can use. Turn it on in Settings.",
          );
          return;
        }
        const prevEnabled = lightsSettings.enabled;
        const prevBedtime = lightsSettings.autoOnBedtime;
        onChangeLightsSettings({
          ...lightsSettings,
          enabled: true,
          autoOnBedtime: true,
        });
        pushAssistant(
          "Turned on bedtime lights. When it’s bedtime, Daybook sends a lights-off notification so Samsung Modes and Routines can switch your lights off.",
          {
            undo: { kind: "lights-bedtime", prevEnabled, prevBedtime },
          },
        );
        return;
      }
      if (lightsSettings && !lightsSettings.enabled) {
        pushAssistant(
          "Lights automation is turned off right now. Want to turn it on?",
          { offerTurnOnLights: true },
        );
        return;
      }
      if (!onLightsOff) {
        pushAssistant(
          "Lights automation is turned off. Turn it on with one tap below or in Settings.",
          { offerTurnOnLights: Boolean(onChangeLightsSettings) },
        );
        return;
      }
      const message = await onLightsOff("chat");
      pushAssistant(message);
      return;
    }
    if (action.type === "search-email") {
      await runMailboxSearch(action.query);
      return;
    }
    if (action.type === "take-trip") {
      const { chosen } = action.trip;
      const minutes = Math.max(5, Math.min(1440, Math.round((Date.parse(chosen.arriveAt) - Date.parse(chosen.leaveAt)) / 60_000)));
      const task: Task = { ...makeTask(action.title, minutes), fixedStart: chosen.leaveAt, fixedEnd: chosen.arriveAt, locked: true };
      const reminder: Reminder = {
        id: crypto.randomUUID(),
        kind: "reminder",
        title: `Leave now: ${action.title}`,
        taskId: task.id,
        at: chosen.leaveAt,
        createdAt: now.toISOString(),
      };
      if (Date.parse(chosen.leaveAt) <= now.getTime()) {
        pushAssistant("That train has left. Ask me again for the next one.");
        return;
      }
      await saveTasks(db, [task, ...tasks]);
      onTasks([task, ...tasks]);
      await saveReminders(db, [reminder, ...reminders]);
      onReminders?.([reminder, ...reminders]);
      onTrip?.(task.id, { ...action.trip, leaveAt: chosen.leaveAt });
      pushAssistant(
        `Planned: “${task.title}”, ${formatFriendlyChatDateTime(new Date(chosen.leaveAt), undefined, now, tz)}. ${chosen.steps}, arriving ${clock(chosen.arriveAt)}. ` +
          `I’ll remind you when to leave${bridge?.getSoundState ? " and check for delays shortly before" : ""}.`,
        { undo: { kind: "add-task", taskIds: [task.id], reminderIds: [reminder.id] } },
      );
      return;
    }
    if (action.type === "plan-trip") {
      await planOuting(action);
      return;
    }
    if (action.type === "save-place") {
      pushAssistant(
        onSaveCurrentPlaceForName
          ? await onSaveCurrentPlaceForName(action.name)
          : "I could not save this place here.",
      );
      return;
    }
    if (action.type === "check-weather") {
      await checkWeather();
      return;
    }
    if (action.type === "create-money-entry") {
      let duplicateOf: MoneyEntry | null = null;
      try {
        const money = await loadMoneyState(db);
        duplicateOf = findMoneyDuplicate(money.entries, {
          kind: action.kind,
          amountMinor: action.amountMinor,
          currency: action.currency,
          date: action.date,
          shop: action.shop,
        });
      } catch {
        duplicateOf = null;
      }
      setMoneyDraft({
        kind: action.kind,
        amountText: formatMinorForInput(action.amountMinor),
        currency: action.currency,
        date: action.date,
        shop: action.shop,
        category: action.category,
        confidence: action.confidence,
        confidenceReasons: action.confidenceReasons,
        duplicateOf,
      });
      pushAssistant(
        `Check this ${action.kind === "refund" ? "refund" : "expense"} before saving: ` +
          `${formatMoneyMinor(action.amountMinor, action.currency)} at ${action.shop}.`,
      );
      return;
    }
    if (action.type === "clarify") {
      pushAssistant(action.question, {
        ...(action.choices ? { choices: action.choices } : {}),
        ...(action.offerFallback ? { offerFallback: action.offerFallback } : { asked: rawText }),
      });
      return;
    }
    if (action.type === "check-in") {
      if (action.actualBed && action.actualWake && onSleepCheckIn) {
        const msg = await onSleepCheckIn(action.actualBed, action.actualWake);
        pushAssistant(msg, { undo: { kind: "sleep-check-in" } });
        return;
      }
      const bed = action.actualBed ?? usualBed;
      const wake = action.actualWake ?? usualWake;
      setSleepBedDraft(bed);
      setSleepWakeDraft(wake);
      pushAssistant(
        action.justWokeUp
          ? `Good morning! Enter when you went to bed and woke up (${wake}) so I can rebuild your day.`
          : "Sorry you didn’t sleep well. Enter your bed and wake times below and I’ll adjust today right away.",
        {
          offerSleepForm: { bed, wake },
        },
      );
      return;
    }
    if (action.type === "batch") {
      const addedTasks: Task[] = [];
      const addedEvents: Event[] = [];
      const addedReminders: Reminder[] = [];
      const descriptions: string[] = [];
      for (const sub of action.actions) {
        if (sub.type === "create-task") {
          const built = buildTaskFromAction(sub, now);
          addedTasks.push(built.task);
          if (built.reminder) addedReminders.push(built.reminder);
          descriptions.push(
            describeSavedTask(built.task, now, Boolean(built.reminder)),
          );
        } else if (sub.type === "create-event") {
          const ev: Event = {
            id: crypto.randomUUID(),
            kind: "event",
            title: sub.title,
            start: sub.start,
            end: sub.end,
            createdAt: now.toISOString(),
            ...(sub.recurrence ? { recurrence: sub.recurrence } : {}),
          };
          addedEvents.push(ev);
          descriptions.push(
            `“${ev.title}” (${formatFriendlyChatDateTime(new Date(ev.start), new Date(ev.end), now, tz)})`,
          );
        } else if (sub.type === "create-place-reminder") {
          const t: Task = {
            ...makeTask(sub.title, sub.minutes),
            place: sub.place,
            waitingForPlace: true,
          };
          addedTasks.push(t);
          descriptions.push(`“${t.title}” waiting for ${sub.place}`);
        }
      }
      for (const name of new Set(addedTasks.flatMap((task) => (task.waitingForPlace && task.place ? [task.place] : [])))) {
        if (findBranchesByName(places, name).length === 0) await onFindPlace?.(name).catch(() => null);
      }
      if (addedTasks.length > 0) {
        const nextTasks = [...addedTasks, ...tasks];
        await saveTasks(db, nextTasks);
        onTasks(nextTasks);
      }
      if (addedEvents.length > 0) {
        const nextEvents = [...addedEvents, ...events];
        await saveEvents(db, nextEvents);
        onEvents?.(nextEvents);
      }
      if (addedReminders.length > 0) {
        const nextReminders = [...addedReminders, ...reminders];
        await saveReminders(db, nextReminders);
        onReminders?.(nextReminders);
      }
      const rings = addedEvents.length ? " Appointments ring before they start, and at the start." : "";
      pushAssistant(`Added ${descriptions.join(" and ")}.${rings}`, {
        undo: {
          kind: "batch",
          taskIds: addedTasks.map((t) => t.id),
          eventIds: addedEvents.map((e) => e.id),
          reminderIds: addedReminders.map((r) => r.id),
        },
      });
      return;
    }
    if (action.type === "create-event") {
      const created: Event = {
        id: crypto.randomUUID(),
        kind: "event",
        title: action.title,
        start: action.start,
        end: action.end,
        createdAt: now.toISOString(),
        ...(action.place ? { place: action.place } : {}),
        ...(action.recurrence ? { recurrence: action.recurrence } : {}),
      };
      const updated = [created, ...events];
      await saveEvents(db, updated);
      onEvents?.(updated);
      pushAssistant(
        `Added event “${created.title}”, ${formatFriendlyChatDateTime(new Date(created.start), new Date(created.end), now, tz)}${created.place ? `, ${created.place}` : ""}.${eventAlertNote(created.title, created.start, now)}`,
        { undo: { kind: "add-event", eventId: created.id } },
      );
      return;
    }
    if (action.type === "move-task") {
      const target = tasks.find((task) => task.id === action.taskId);
      if (!target) {
        pushAssistant("That task is no longer in the list. Refresh and try again.");
        return;
      }
      if (target.locked && !action.fixedStart) {
        pushAssistant(
          `“${target.title}” has a locked time. Unlock it on Today before moving it.`,
        );
        return;
      }
      if (target.done) {
        pushAssistant(`“${target.title}” is already completed.`);
        return;
      }
      const updated = tasks.map((task) =>
        task.id === action.taskId
          ? {
              ...task,
              deadline: action.deadline,
              ...(action.scheduledDate
                ? { scheduledDate: action.scheduledDate }
                : {}),
              ...(action.fixedStart
                ? {
                    fixedStart: action.fixedStart,
                    fixedEnd: action.fixedEnd,
                    locked: action.locked ?? true,
                  }
                : {}),
              history: [
                ...(task.history ?? []),
                { at: now.toISOString(), outcome: "edit" as const },
              ],
            }
          : task,
      );
      await saveTasks(db, updated);
      onTasks(updated);
      const when = action.fixedStart
        ? formatFriendlyChatDateTime(new Date(action.fixedStart), undefined, now, tz)
        : dayName(new Date(action.deadline), tz);
      pushAssistant(`Moved “${target.title}” to ${when}.`, {
        undo: { kind: "move-task", task: target },
      });
      return;
    }
    if (action.type === "delete-event" || action.type === "move-event") {
      const target = events.find((event) => event.id === action.eventId);
      if (!target) {
        pushAssistant("That event is no longer in the calendar.");
        return;
      }
      const updated =
        action.type === "delete-event"
          ? events.filter((event) => event.id !== target.id)
          : events.map((event) =>
              event.id === target.id
                ? { ...event, start: action.start, end: action.end }
                : event,
            );
      await saveEvents(db, updated);
      await followInterview(target, action.type === "delete-event" ? undefined : action.start);
      onEvents?.(updated);
      pushAssistant(
        action.type === "delete-event"
          ? `Cancelled “${target.title}”, ${formatFriendlyChatDateTime(new Date(target.start), new Date(target.end), now, tz)}.`
          : `Moved “${target.title}” to ${formatFriendlyChatDateTime(new Date(action.start), new Date(action.end), now, tz)}.`,
        { undo: { kind: "change-event", event: target } },
      );
      return;
    }
    if (action.type === "skip-task" || action.type === "complete-task") {
      const target = tasks.find((task) => task.id === action.taskId);
      if (!target || target.done) {
        pushAssistant(
          target
            ? `“${target.title}” is already completed.`
            : "That task is no longer in the list. Refresh and try again.",
        );
        return;
      }
      const skipping = action.type === "skip-task";
      const result = finishTask(
        target,
        skipping ? "skip" : "complete",
        now.getTime(),
        tz,
      );
      const back = result.next ? ` Next: ${dayName(result.next, tz)}.` : "";
      if (result.alreadyDone) {
        pushAssistant(`“${target.title}” is already finished for today.${back}`);
        return;
      }
      const updated = tasks.map((task) =>
        task.id === target.id ? result.task : task,
      );
      await saveTasks(db, updated);
      onTasks(updated);
      pushAssistant(
        `${skipping ? "Skipped" : "Completed"} “${target.title}”.${back}`,
        { undo: { kind: skipping ? "skip-task" : "complete-task", task: target } },
      );
      return;
    }
    if (action.type === "delete-task") {
      const target = tasks.find((task) => task.id === action.taskId);
      if (!target) {
        pushAssistant("That task is no longer in the list. Refresh and try again.");
        return;
      }
      if (
        !window.confirm(`Delete “${target.title}”? This can be undone once.`)
      ) {
        setInput(rawText);
        pushAssistant("Cancelled. The task was left unchanged.");
        return;
      }
      const updated = tasks.filter((task) => task.id !== target.id);
      await saveTasks(db, updated);
      onTasks(updated);
      pushAssistant(`Deleted “${target.title}”.`, {
        undo: { kind: action.type, task: target },
      });
      return;
    }
    if (action.type === "create-place-reminder") {
      const created: Task = {
        ...makeTask(action.title, action.minutes),
        place: action.place,
        waitingForPlace: true,
      };
      const updated = [created, ...tasks];
      await saveTasks(db, updated);
      onTasks(updated);
      const branches = findBranchesByName(places, action.place);
      if (branches.length > 0) {
        setOfferPlaceName(null);
        pushAssistant(
          `Added “${created.title}”, waiting for ${action.place} ` +
            `(${branches.length} saved branch${branches.length === 1 ? "" : "es"}).`,
          { undo: { kind: "add-task", taskIds: [created.id] } },
        );
      } else {
        const found = await onFindPlace?.(action.place).catch(() => null);
        if (found) {
          setOfferPlaceName(null);
          pushAssistant(`Added “${created.title}”. ${found}`, { undo: { kind: "add-task", taskIds: [created.id] } });
          return;
        }
        setOfferPlaceName(action.place);
        pushAssistant(
          `Added “${created.title}”, waiting for ${action.place}. No location is saved for ` +
            `${action.place} yet — save your current location below or in Settings.`,
          { undo: { kind: "add-task", taskIds: [created.id] } },
        );
      }
      return;
    }
    if (action.type === "create-job") {
      const stamp = now.toISOString();
      const job: Job = {
        id: crypto.randomUUID(),
        kind: "career",
        company: action.company,
        role: action.role,
        stage: "applied",
        appliedAt: stamp,
        history: [{ stage: "applied", at: stamp }],
      };
      const jobs = await loadJobs(db);
      await saveJobs(db, [job, ...jobs]);
      pushAssistant(
        `Recorded your application to ${job.company} for ${job.role}.`,
        { company: job.company, undo: { kind: "create-job", jobId: job.id, company: job.company } },
      );
      return;
    }
    if (action.type === "update-job") {
      const jobs = await loadJobs(db);
      const stamp = now.toISOString();
      // Among several at one company, the one this news can be about.
      const { exact: same, near } = matchCompanies(jobs, action.company);
      if (!action.jobId && near.length > 0) {
        pushAssistant(`I have no application at exactly “${action.company}”. Which one do you mean?`, {
          choices: [
            ...near.slice(0, 5).map((j) => ({ label: `${j.company}: ${j.role}`, action: { ...action, jobId: j.id } })),
            { label: `A new one: ${action.company}`, action: { ...action, jobId: "new" } },
          ],
        });
        return;
      }
      const waiting = action.stage === "applied" ? ["ready", "saved"] : ["applied", "interview"];
      const likely = same.filter((j) => waiting.includes(j.stage));
      if (!action.jobId && likely.length > 1) {
        pushAssistant(`You have ${likely.length} open applications at ${likely[0].company}. Which one?`, {
          choices: likely.slice(0, 6).map((j) => ({ label: j.role, action: { ...action, jobId: j.id } })),
        });
        return;
      }
      const existing = action.jobId ? jobs.find((j) => j.id === action.jobId) : (likely[0] ?? (action.stage === "applied" ? undefined : same[0]));
      const updatedJob: Job = existing
        ? {
            ...existing,
            stage: action.stage,
            ...(action.stage === "applied" ? { appliedAt: stamp } : {}),
            history: [...existing.history, { stage: action.stage, at: stamp }],
            ...(action.stage === "rejected"
              ? { result: "Rejected", resultDate: stamp.slice(0, 10) }
              : {}),
            ...(action.stage === "interview" && action.interviewAt
              ? { interviewAt: action.interviewAt }
              : {}),
          }
        : {
            id: crypto.randomUUID(),
            kind: "career",
            company: action.company,
            role: action.role ?? "Role",
            stage: action.stage,
            ...(action.stage === "applied" ? { appliedAt: stamp } : {}),
            ...(action.stage === "rejected"
              ? { result: "Rejected", resultDate: stamp.slice(0, 10) }
              : {}),
            ...(action.stage === "interview" && action.interviewAt
              ? { interviewAt: action.interviewAt }
              : {}),
            history: [{ stage: action.stage, at: stamp }],
          };
      const nextJobs = existing
        ? jobs.map((j) => (j.id === existing.id ? updatedJob : j))
        : [updatedJob, ...jobs];
      let nextEvents: Event[] | undefined;
      let nextTasks: Task[] | undefined;
      let replacedEvents: Event[] = [];
      let replacedTasks: Task[] = [];
      let createdEventId: string | undefined;
      let createdTaskId: string | undefined;
      if (action.stage === "interview" && action.interviewAt) {
        const endIso =
          action.interviewEnd ??
          new Date(Date.parse(action.interviewAt) + 60 * 60_000).toISOString();
        const ev: Event = {
          id: crypto.randomUUID(),
          kind: "event",
          title: `Interview · ${updatedJob.company}`,
          start: action.interviewAt,
          end: endIso,
          locked: true,
          createdAt: stamp,
        };
        const prep = makeTask(
          `Prepare for interview at ${updatedJob.company}`,
          45,
        );
        prep.deadline = action.interviewAt;
        prep.priority = 4;
        createdEventId = ev.id;
        createdTaskId = prep.id;
        // A new time replaces the interview that is still ahead.
        const old = existing?.interviewAt;
        if (old && Date.parse(old) > now.getTime()) {
          replacedEvents = events.filter((e) => e.title === ev.title && e.start === old);
          replacedTasks = tasks.filter((t) => !t.done && t.title === prep.title && t.deadline === old);
        }
        nextEvents = [ev, ...events.filter((e) => !replacedEvents.includes(e))];
        nextTasks = [prep, ...tasks.filter((t) => !replacedTasks.includes(t))];
      }
      await saveJobWithSideEffects(db, {
        jobs: nextJobs,
        ...(nextTasks ? { tasks: nextTasks } : {}),
        ...(nextEvents ? { events: nextEvents } : {}),
      });
      if (nextEvents) onEvents?.(nextEvents);
      if (nextTasks) onTasks(nextTasks);
      const createdNote = existing
        ? ""
        : `I didn’t have ${updatedJob.company} saved yet, so I added it. `;
      const stageNote =
        action.stage === "rejected"
          ? `Marked ${updatedJob.company} as rejected. Take your time — keep going with the others.`
          : action.stage === "interview"
            ? `Marked ${updatedJob.company} as interview${
                action.interviewAt
                  ? ` on ${formatFriendlyChatDateTime(
                      new Date(action.interviewAt),
                      action.interviewEnd
                        ? new Date(action.interviewEnd)
                        : undefined,
                      now,
                      tz,
                    )} and ${replacedEvents.length ? "replaced the old time" : "added a fixed event and 45m prep task"}.${eventAlertNote("Interview", action.interviewAt, now)}`.replace(/\.$/, "")
                  : ""
              }.`
            : `Updated ${updatedJob.company} to ${action.stage}.`;
      pushAssistant(`${createdNote}${stageNote}`, {
        company: updatedJob.company,
        undo: {
          kind: "update-job",
          prevJob: existing ?? null,
          createdJobId: updatedJob.id,
          ...(createdEventId ? { createdEventId } : {}),
          ...(createdTaskId ? { createdTaskId } : {}),
          replacedEvents,
          replacedTasks,
          company: updatedJob.company,
        },
      });
      return;
    }
    if (action.type === "create-task") {
      const built = buildTaskFromAction(action, now);
      const nextTasks = [built.task, ...tasks];
      await saveTasks(db, nextTasks);
      onTasks(nextTasks);
      if (built.reminder) {
        const nextReminders = [built.reminder, ...reminders];
        await saveReminders(db, nextReminders);
        onReminders?.(nextReminders);
      }
      pushAssistant(
        `Added ${describeSavedTask(built.task, now, Boolean(built.reminder))}.`,
        {
          undo: {
            kind: "add-task",
            taskIds: [built.task.id],
            ...(built.reminder ? { reminderIds: [built.reminder.id] } : {}),
          },
        },
      );
      return;
    }
    // Fallback shouldn't happen
    pushAssistant("I’m not sure what to do with that.", {
      offerFallback: rawText,
    });
  }

  const clock = (iso: string) =>
    new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: tz });

  async function planOuting(trip: Extract<ChatAction, { type: "plan-trip" }>) {
    if (!db) return;
    const now = new Date();
    const pickup = /^pick up /i.test(trip.title);
    let place = trip.destination;
    // The same pickup sent twice replaces the open one instead of doubling it.
    const others = () =>
      tasks.filter(
        (t) =>
          !pickup || t.done || t.title !== trip.title || !t.place ||
          !(t.place.startsWith(trip.destination) || t.place === place || findBranchesByName([{ name: place } as SavedPlace], t.place).length > 0),
      );
    const leaving = () =>
      trip.awayOn && !nextDeparture(tasks, events, now)
        ? [{ ...makeTask(`Leave for ${trip.awayTo ?? "your trip"}`, 30), scheduledDate: trip.awayOn }]
        : [];
    // What you told me is kept even when no journey can be worked out.
    const keep = async (why: string, more?: { mapUrl: string }) => {
      if (!pickup) {
        pushAssistant(why, more);
        return;
      }
      const task: Task = { ...makeTask(trip.title, 15), place, waitingForPlace: true };
      const added = [task, ...leaving()];
      const next = [...added, ...others()];
      await saveTasks(db!, next);
      onTasks(next);
      pushAssistant(
        `${why} I saved “${task.title}” (${place}) so it is not forgotten.` +
          (added.length > 1 ? ` I also added “${added[1].title}”.` : "") +
          " To log the cost, send the bill or write “I picked it up for 12.50”.",
        {
          choices: [{ label: "I already have it", action: { type: "complete-task" as const, taskId: task.id } }],
          undo: { kind: "add-task", taskIds: added.map((t) => t.id) },
        },
      );
    };
    try {
      const usual = whereWhen?.(trip.readyAt ? Date.parse(trip.readyAt) : now.getTime());
      const here = (await readPoint?.()) ?? null;
      const later = trip.readyAt && Date.parse(trip.readyAt) - now.getTime() > 90 * 60_000;
      const from =
        usual && (!here || later || haversineDistanceMeters(here, usual) < 500) ? usual : here;
      if (!from) {
        await keep("I need your location to work out when to leave. Allow it for Daybook, then ask again.");
        return;
      }
      const to = await findDestination(trip.destination, from, places);
      if (!to) {
        await keep(`I could not find “${trip.destination}”. Try its name with the street or town.`);
        return;
      }
      place = to.label;
      const shop = trip.closesAt
        ? { hours: parseOpeningHours(`Mo-Su 00:00-${trip.closesAt}`), source: "you" as const }
        : await findShopHours(to);
      const departure = trip.awayOn ?? nextDeparture(tasks, events, now);
      const day = (at: Date) => (dayKey(at) === dayKey(now) ? "today" : dayName(at, tz));
      const reasons: string[] = [];
      let plan: Awaited<ReturnType<typeof planTrip>> = null;

      if (trip.arriveBy || (!trip.readyAt && !shop.hours)) {
        plan = await planTrip(from, to, trip.arriveBy, clock);
      } else {
        const leavesAt = departure ? departureMoment(tasks, events, departure) : undefined;
        let windows = errandWindows(trip, shop.hours, departure, now, leavesAt);
        if (windows.length === 0 && shop.hours && trip.byDay && leavesAt) {
          // Too late for today, but there is still time before you set off.
          windows = errandWindows({ readyAt: trip.readyAt }, shop.hours, departure, now, leavesAt);
          if (windows.length > 0) {
            reasons.push(`It is too late for today, but you only leave on ${dayName(leavesAt, tz)} at ${clock(leavesAt.toISOString())}.`);
          }
        }
        if (windows.length === 0) {
          await keep(
            `${to.label} is not open at a time that works` +
              (trip.readyAt ? ` after ${clock(trip.readyAt)}` : "") +
              (departure ? ` before you leave on ${dayName(new Date(`${departure}T12:00`), tz)}` : "") +
              ". Call them to check, or give me another day.",
          );
          return;
        }
        const busySpans = [
          ...allEvents.filter((e) => !e.allDay).map((e) => ({ start: Date.parse(e.start), end: Date.parse(e.end) })),
          ...tasks
            .filter((t) => !t.done && t.locked && t.fixedStart && t.fixedEnd)
            .map((t) => ({ start: Date.parse(t.fixedStart!), end: Date.parse(t.fixedEnd!) })),
        ];
        for (const window of windows.slice(0, 3)) {
          const errand = { from: window.from, busy: busySpans };
          // Trains just after it is ready first, then anything before closing.
          const early = new Date(Math.min(window.until.getTime(), window.from.getTime() + 25 * 60_000));
          for (const latest of new Set([early.toISOString(), window.until.toISOString()])) {
            plan ??= await planTrip(from, to, latest, clock, errand);
          }
          if (plan) {
            if (window.closes) {
              reasons.push(
                `It closes at ${clock(window.closes.toISOString())} (${shop.source === "you" ? "as you told me" : shop.source === "website" ? "from its website" : "from a free map, so it may be out of date"}).`,
              );
            }
            break;
          }
        }
      }
      if (shop.source === "none") reasons.push("I could not find its opening hours. If you know them, send the same message with “closes at 19:30”.");
      if (!plan) {
        await keep(
          `I found no way to reach ${to.label}${trip.arriveBy ? ` by ${clock(trip.arriveBy)}` : " in time"} that fits your plans. ${reasons.join(" ")} Google Maps may know city buses and metros that my free timetable does not.`.trim(),
          { mapUrl: transitUrl(from, to) },
        );
        return;
      }
      if (trip.readyAt && Date.parse(trip.readyAt) > now.getTime()) reasons.unshift(`It is ready from ${clock(trip.readyAt)}.`);
      if (departure && dayKey(new Date(plan.leaveAt)) < departure) {
        reasons.push(`You are away from ${dayName(new Date(`${departure}T12:00`), tz)}, so it has to be before then.`);
      }
      const task: Task = {
        ...makeTask(trip.title, Math.max(5, plan.minutes)),
        fixedStart: plan.leaveAt,
        fixedEnd: plan.arriveAt,
        locked: true,
        ...(pickup ? { place } : {}),
      };
      const added = [task, ...leaving()];
      const soon = Date.parse(plan.leaveAt) - now.getTime() < 60_000;
      const reminder: Reminder | undefined = soon
        ? undefined
        : {
            id: crypto.randomUUID(),
            kind: "reminder",
            title: `Leave now: ${trip.title}`,
            taskId: task.id,
            at: plan.leaveAt,
            createdAt: now.toISOString(),
          };
      const nextTasks = [...added, ...others()];
      await saveTasks(db, nextTasks);
      onTasks(nextTasks);
      if (plan.ride) {
        onTrip?.(task.id, {
          from: { label: from === usual ? usual.label : "where you are", lat: from.lat, lng: from.lng },
          to,
          checkedAt: now.toISOString(),
          chosen: {
            leaveAt: plan.leaveAt,
            arriveAt: plan.arriveAt,
            steps: plan.steps,
            line: plan.ride.line,
            scheduled: plan.ride.scheduled,
            live: plan.ride.live,
            lateMinutes: 0,
          },
        });
      }
      if (reminder) {
        const nextReminders = [reminder, ...reminders];
        await saveReminders(db, nextReminders);
        onReminders?.(nextReminders);
      }
      pushAssistant(
        (soon ? "Leave now" : `Leave ${day(new Date(plan.leaveAt))} at ${clock(plan.leaveAt)}`) +
          ` from ${from === usual ? usual.label : "where you are"}${soon ? ". " : "; I’ll remind you. "}` +
          `${to.label}: ${plan.steps}, arriving ${clock(plan.arriveAt)}. ` +
          `${reasons.join(" ")}${reasons.length ? " " : ""}` +
          (added.length > 1 ? `I also added “${added[1].title}”. ` : "") +
          (plan.ride && bridge?.getSoundState && Date.parse(plan.leaveAt) - now.getTime() > 16 * 60_000
            ? "I’ll check for delays again shortly before you leave."
            : "Later delays are not checked, so look again before you go.") +
          (pickup ? " Afterwards I’ll ask if you got it." : ""),
        {
          mapUrl:
            "https://www.google.com/maps/dir/?api=1&travelmode=transit" +
            `&destination=${to.lat},${to.lng}`,
          ...(homeOf(places)
            ? {}
            : { choices: [{ label: "I’m at home now: remember it", action: { type: "save-place" as const, name: "Home" } }] }),
          undo: {
            kind: "add-task",
            taskIds: added.map((t) => t.id),
            ...(reminder ? { reminderIds: [reminder.id] } : {}),
          },
        },
      );
    } catch {
      await keep("The timetable service did not answer. Check your connection and try again.");
    }
  }

  /** Remembers the town you say you are in. Only its name is looked up. */
  async function rememberStay(said: StayWords): Promise<AwayStay | null> {
    const found = await findStation(said.town);
    if (!found) return null;
    const next: AwayStay = { label: said.town, lat: found.lat, lng: found.lng, from: said.from, ...(said.until ? { until: said.until } : {}) };
    onStay?.(next);
    return next;
  }

  /** "When should I come back for this meeting, Saturday night or Sunday?" */
  async function planReturn(question: ReturnQuestion) {
    const now = new Date();
    const { event } = question;
    const day = (iso: string) => dayName(new Date(iso), tz);
    const meeting = `“${event.title}” (${formatFriendlyChatDateTime(new Date(event.start), undefined, now, tz)})`;
    let noted = "";
    const before = stay;
    const undo = () => (noted ? { undo: { kind: "stay" as const, before } } : {});
    try {
      let from: TripPoint | null = null;
      if (question.stay) {
        from = await rememberStay(question.stay);
        if (from) noted = `Noted: you are in ${from.label} from today${question.stay.until ? ` until ${day(question.stay.until)}` : ""}. `;
      }
      const usual = whereWhen?.(now.getTime());
      const here = from || usual ? null : await readPoint?.();
      from ??= usual ?? (here ? { label: "where you are", lat: here.lat, lng: here.lng } : null);
      if (!from) {
        pushAssistant(`Where will you start? Tell me, for example “I am in Kiel now”, and ask again. It is about ${meeting}.`);
        return;
      }
      const town = question.town ? await findStation(question.town) : null;
      const to = (event.place ? await findDestination(event.place, town ?? from, places) : null) ?? town;
      if (!to) {
        pushAssistant(`${noted}I do not know where ${meeting} is. Send me its address, for example “move it to …” or ask with the town: “when should I go back to Hamburg for it”.`, undo());
        return;
      }
      if (haversineDistanceMeters(from, to) < SAME_AREA_METERS) {
        // Asking to come back means you may be away without having said so.
        const point = question.stay ? null : await readPoint?.();
        if (point && haversineDistanceMeters(point, to) >= SAME_AREA_METERS) from = { label: "where you are", lat: point.lat, lng: point.lng };
      }
      if (haversineDistanceMeters(from, to) < SAME_AREA_METERS) {
        pushAssistant(`${noted}You are already near ${meeting}. Tap “Plan the way” beside it on Today for the exact time to leave.`, undo());
        return;
      }
      const home = homeOf(places);
      const sleepAt = home && haversineDistanceMeters(home, to) < 40_000 ? { label: "home", lat: home.lat, lng: home.lng } : (town ?? to);
      const eve = eveningBefore(event.start, tz);
      const [sameDay, evening] = await Promise.all([
        findArrivals(from, to, event.start, clock),
        Date.parse(eve) > now.getTime() ? findConnections(from, sleepAt, eve, clock) : Promise.resolve([]),
      ]);
      const advice = adviseReturn({ sameDay, evening, start: event.start, usualWake, now, zone: tz });
      if (!advice) {
        pushAssistant(`${noted}I found no connection from ${from.label} that is in time for ${meeting}. Google Maps may know more trains and buses than my free timetable.`, { ...undo(), mapUrl: transitUrl(from, to) });
        return;
      }
      const early = (one: Connection) => {
        const minutes = Math.round((Date.parse(event.start) - Date.parse(one.arriveAt)) / 60_000);
        return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min early` : `${minutes} minutes early`;
      };
      const { sameDay: same, evening: eveningTrain, backup } = advice;
      const sameText = same && `Leave ${day(same.leaveAt)} at ${clock(same.leaveAt)}: ${same.steps}, arriving ${clock(same.arriveAt)}, ${early(same)}.`;
      const eveningText = eveningTrain && `leave ${day(eveningTrain.leaveAt)} at ${clock(eveningTrain.leaveAt)}: ${eveningTrain.steps}, arriving ${clock(eveningTrain.arriveAt)}${sleepAt.label === "home" ? " at home" : ""}`;
      const title = `Leave for ${question.town ?? to.label.split(",").at(-1)!.trim()}`;
      const button = (one: Connection, end: TripPoint) => ({
        label: `Plan ${day(one.leaveAt)}, leave ${clock(one.leaveAt)}`,
        action: { type: "take-trip" as const, title, trip: { from: from!, to: end, chosen: one, checkedAt: now.toISOString() } },
      });
      const choices = [...(same ? [button(same, to)] : []), ...(eveningTrain ? [button(eveningTrain, sleepAt)] : [])];
      pushAssistant(
        noted +
          (advice.pick === "same-day"
            ? `Come back on ${day(same!.leaveAt)}; that is early enough for ${meeting}. ${sameText} ${advice.reason}` +
              (backup ? ` It leaves at ${clock(backup.leaveAt)} and arrives ${clock(backup.arriveAt)}.` : "") +
              (eveningTrain ? `\n\nIf you prefer the evening before, ${eveningText}.` : "")
            : `Come back the evening before ${meeting}. ${advice.reason} So ${eveningText}.` + (same ? `\n\nThe other way: ${sameText}` : "")) +
          (same?.warning ? `\n\nNote: ${same.warning}` : "") +
          "\n\nTimes are from the free timetable.",
        { choices: advice.pick === "same-day" ? choices : choices.reverse(), ...undo() },
      );
    } catch {
      pushAssistant(`${noted}The timetable did not answer. Check your connection and ask again. It is about ${meeting}.`, undo());
    }
  }

  async function checkWeather() {
    try {
      const at = await readPoint?.();
      if (!at) {
        pushAssistant("I need your location for the weather. Allow it for Daybook, then ask again.");
        return;
      }
      const hours = await loadWeather(at);
      const now = Date.now();
      const next = hours.filter((hour) => hour.at + 3_600_000 > now && hour.at < now + 12 * 3_600_000);
      if (next.length === 0) throw new Error("empty");
      const wet = next.find((hour) => hour.rainChance >= 50 && hour.rainMm >= 0.3);
      const moves = findWeatherMoves(planned?.scheduled ?? [], hours);
      pushAssistant(
        (wet
          ? `Rain is likely from about ${clock(new Date(Math.max(now, wet.at)).toISOString())}.`
          : "No rain is expected in the next 12 hours.") +
          (moves.length === 0
            ? " No outdoor task needs to move."
            : ` ${moves
                .map((move) => `“${move.title}” at ${clock(move.from)} has ${move.reason}${move.start ? "" : ", with no better time that day"}.`)
                .join(" ")}`),
        {
          choices: moves.flatMap((move) =>
            move.start && move.end
              ? [
                  {
                    label: `Move “${move.title}” to ${clock(move.start)}`,
                    action: {
                      type: "move-task" as const,
                      taskId: move.taskId,
                      deadline: tasks.find((task) => task.id === move.taskId)?.deadline ?? move.end,
                      fixedStart: move.start,
                      fixedEnd: move.end,
                    },
                  },
                ]
              : [],
          ),
        },
      );
    } catch {
      pushAssistant("The weather service did not answer. Check your connection and try again.");
    }
  }

  /** Reads any photo or file on this device and decides what it is for. */
  async function handleUpload(picked: File | undefined) {
    if (!picked || !db || busy) return;
    const caption = input.trim();
    const name = picked.name.toLowerCase();
    setBusy(true);
    setInput("");
    pushUser(caption ? `${caption} (${picked.name})` : `Sent ${picked.name}`);
    try {
      const isPdf = picked.type === "application/pdf" || name.endsWith(".pdf");
      let text = "";
      if (isPdf || picked.type.startsWith("image/")) {
        const read = isPdf
          ? await readPdfBillOnDevice(picked)
          : await readPhotoBillOnDevice(await preparePhoto(picked), bridge);
        if (!read.ok) {
          pushAssistant(read.message);
          return;
        }
        text = read.text;
      } else if (picked.type.startsWith("text/") || /\.(?:txt|eml|ics|csv)$/.test(name)) {
        if (picked.size > 1024 * 1024) {
          pushAssistant("That text file is too large to read.");
          return;
        }
        text = await picked.text();
      } else {
        pushAssistant("I can read photos, PDFs and text files. That file is something else.");
        return;
      }
      text = text.trim();
      const kind = sortUpload(text, caption);
      const trip = caption ? parseOutingIntent(caption) : null;
      if (kind.bill) {
        const money = await loadMoneyState(db);
        const bill = parseBillText(text, {
          source: isPdf ? "pdf" : "photo",
          defaultCurrency: money.defaultCurrency,
          merchantCategories: money.merchantCategories,
          fileName: picked.name,
        });
        setMoneyDraft({
          kind: bill.kind,
          amountText: bill.amountMinor === null ? "" : formatMinorForInput(bill.amountMinor),
          currency: bill.currency,
          date: bill.date,
          shop: bill.shop,
          category: bill.category,
          confidence: bill.confidence,
          confidenceReasons: bill.confidenceReasons,
          duplicateOf:
            bill.amountMinor === null
              ? null
              : findMoneyDuplicate(money.entries, {
                  kind: bill.kind,
                  amountMinor: bill.amountMinor,
                  currency: bill.currency,
                  date: bill.date,
                  shop: bill.shop,
                }),
        });
        if (askAi && bill.kind === "expense" && bill.category === "Other" && bill.shop) {
          void askShopCategory(askAi, bill.shop, DEFAULT_MONEY_CATEGORIES).then((category) => {
            // Only while it is still untouched.
            if (category) setMoneyDraft((old) => (old && old.shop === bill.shop && old.category === "Other" ? { ...old, category } : old));
          });
        }
        pushAssistant(
          `This looks like a bill from ${bill.shop}` +
            (bill.amountMinor === null
              ? ", but I could not read the total. Fill it in below."
              : ` for ${formatMoneyMinor(bill.amountMinor, bill.currency)}. Check it below, then save.`),
          kind.pharmacy && !trip
            ? {
                choices: [
                  {
                    label: "Pick up meds: when should I leave?",
                    action: { type: "plan-trip", destination: bill.shop, title: "Pick up meds" },
                  },
                ],
              }
            : undefined,
        );
      } else if (text) {
        const mail = tidyScreenText(text) || text;
        const found = await previewRawEmail(mail, {
          subject: (findSender(mail) ?? mail.split("\n")[0].trim()).slice(0, 80),
          source: "shared",
        });
        if (!trip && !found) {
          pushAssistant("If I missed the point, keep it as one of these:", {
            offerFallback: (caption || mail.replace(/\s+/g, " ")).slice(0, 400),
          });
        }
      } else {
        pushAssistant("I found no text in that. Try a sharper, closer photo.");
      }
      if (trip) await executeAction(trip, caption);
    } catch {
      pushAssistant("I could not read that file. Nothing was saved.");
    } finally {
      setBusy(false);
    }
  }

  /** Saves what a follow-up such as "make it 11" changes, with one Undo for all of it. */
  async function applyChange(change: Extract<FollowUp, { type: "change" }>) {
    if (!db) return;
    const about: Subject[] = [...change.events, ...change.tasks].map((one) => ({ kind: one.kind, id: one.id }));
    const touched = new Set([...about, ...(change.remove ?? [])].map((one) => one.id));
    const gone = new Set((change.remove ?? []).map((one) => one.id));
    if ([...touched].some((id) => phoneEvents.some((event) => event.id === id))) {
      pushAssistant("That appointment comes from your phone’s calendar. Change it in the calendar app and it changes here too.", { about });
      return;
    }
    const oldTasks = tasks.filter((task) => touched.has(task.id));
    const oldEvents = events.filter((event) => touched.has(event.id));
    if (oldTasks.length) {
      const next = tasks.filter((task) => !gone.has(task.id)).map((task) => change.tasks.find((one) => one.id === task.id) ?? task);
      await saveTasks(db, next);
      onTasks(next);
    }
    if (oldEvents.length) {
      const next = events.filter((event) => !gone.has(event.id)).map((event) => change.events.find((one) => one.id === event.id) ?? event);
      await saveEvents(db, next);
      for (const old of oldEvents) await followInterview(old, next.find((event) => event.id === old.id)?.start);
      onEvents?.(next);
    }
    const quiet = new Set(change.quiet ?? []);
    const silenced = reminders.filter((one) => one.taskId && quiet.has(one.taskId));
    const added: Reminder[] = change.tasks
      .filter((task) => change.ring?.includes(task.id) && task.fixedStart && !reminders.some((one) => one.taskId === task.id))
      .map((task) => ({ id: crypto.randomUUID(), kind: "reminder", title: task.title, taskId: task.id, at: task.fixedStart!, createdAt: new Date().toISOString() }));
    if (added.length || silenced.length) {
      const next = [...added, ...reminders.filter((one) => !silenced.includes(one))];
      await saveReminders(db, next);
      onReminders?.(next);
    }
    for (const task of change.tasks) {
      if (task.waitingForPlace && task.place && findBranchesByName(places, task.place).length === 0) await onFindPlace?.(task.place).catch(() => null);
    }
    pushAssistant(`${change.text}${added.length ? " I’ll remind you." : ""}`, {
      ...(gone.size ? {} : { about }),
      undo: { kind: "restore", tasks: oldTasks, events: oldEvents, reminders: silenced, newReminders: added.map((one) => one.id) },
    });
  }

  /** "yes", "no" and "never mind" answer the last thing Daybook said. */
  async function answerShort(kind: "yes" | "no" | "never-mind") {
    const last = messages.at(-1);
    const from = last?.role === "assistant" ? last : undefined;
    const undoable = from?.undo && !from.undone ? from : undefined;
    if (kind === "yes") {
      if (moneyDraft) return saveMoneyDraft();
      if (from?.modelConfirm) return confirmModelAction(from.id, from.modelConfirm);
      if (from?.choices?.length === 1) return executeAction(from.choices[0].action, "");
      pushAssistant(from?.choices?.length ? "Which one? Tap it, or write its words." : from?.offerFallback ? "Tap Task, Event or Note above, or say it in other words." : "All right.");
      return;
    }
    if (moneyDraft) {
      setMoneyDraft(null);
      pushAssistant("Okay, I did not save that expense.");
    } else if (from?.modelConfirm) dismissModelConfirm(from.id);
    else if (undoable && kind === "never-mind") await undoMessage(undoable.id, undoable.undo!);
    else if (undoable) pushAssistant("What should I change? Say for example “make it 11:00”, “cancel it” or “undo”.", { about: aboutOf(undoable) });
    else pushAssistant(from?.choices?.length || from?.offerFallback || from?.asked ? "Okay, nothing was saved." : "Okay.");
  }

  async function followUp(next: FollowUp, said: string) {
    if (next.type === "say") {
      pushAssistant(next.text, { ...(next.about ? { about: next.about } : {}), ...(next.asked ? { asked: next.asked } : {}) });
    } else if (next.type === "act") {
      const { action } = next;
      if ((action.type === "delete-event" || action.type === "move-event") && phoneEvents.some((event) => event.id === action.eventId)) {
        pushAssistant("That appointment comes from your phone’s calendar. Change it in the calendar app and it changes here too.");
      } else await executeAction(action, said);
    } else if (next.type === "change") {
      await applyChange(next);
      // The way is looked up once the new place is on the screen.
      if (next.then) setAfter(next.then);
    } else if (next.type === "leave") {
      setThinking(true);
      try {
        await planOuting({ type: "plan-trip", title: `Go to ${next.title}`, destination: next.destination, ...(next.arriveBy ? { arriveBy: next.arriveBy } : {}) });
      } finally {
        setThinking(false);
      }
    } else if (next.type === "expense" && moneyDraft) {
      const draft = {
        ...moneyDraft,
        ...(next.amount ? { amountText: next.amount } : {}),
        ...(next.date ? { date: next.date } : {}),
        ...(next.shop ? { shop: next.shop, category: suggestCategory(next.shop, moneyDraft.kind, {}).category } : {}),
        duplicateOf: null,
      };
      setMoneyDraft(draft);
      const parsed = parseMoneyAmountMinor(draft.amountText, draft.currency);
      pushAssistant(`Changed: ${parsed ? formatMoneyMinor(parsed.amountMinor, draft.currency) : draft.amountText} at ${draft.shop}, ${dayName(new Date(`${draft.date}T12:00:00Z`), "UTC")}. Say “save it” or tap Save expense.`);
    }
  }

  useEffect(() => {
    if (!after || busy || !db) return;
    setAfter(null);
    setBusy(true);
    void followUp(after, "").finally(() => setBusy(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [after, busy, db, tasks, events]);

  async function sendText(rawText: string, asQuestion = false) {
    const text = rawText.trim();
    if (!text || busy) return;
    if (!db) {
      pushAssistant("Local storage is still opening. Try again shortly.");
      return;
    }
    if (/^(?:please\s+)?(?:undo(?:\s+(?:that|it|this|last))?|rückgängig(?:\s+machen)?|mach\s+das\s+rückgängig)[.!]*$/i.test(text)) {
      pushUser(text);
      setInput("");
      // Older saved expenses have no entry ID. Never undo a different change instead.
      const last = messages.filter((message) => !message.undone && (message.undo || message.topic === "expense-saved")).at(-1);
      if (last?.undo) await undoMessage(last.id, last.undo);
      else if (last) pushAssistant("I cannot undo this older entry here. Check Money instead.");
      else pushAssistant("There is nothing to undo here.");
      return;
    }
    // Does it point back at what was just said? A wording you taught Daybook comes first.
    const lastAnswer = messages.at(-1);
    const learned = memory.some((entry) => entry.input.trim().toLocaleLowerCase() === text.toLocaleLowerCase());
    const chosen = lastAnswer?.role === "assistant" && lastAnswer.choices?.filter((choice) => {
      const label = choice.label.toLocaleLowerCase();
      const wanted = text.toLocaleLowerCase().replace(/[.!?]+$/, "");
      return label === wanted || (wanted.length > 3 && label.startsWith(wanted));
    });
    const pointed: FollowUp | null = asQuestion || learned
      ? null
      : chosen && chosen.length === 1
        ? { type: "act", action: chosen[0].action }
        : readFollowUp(text, talkSoFar(messages, Boolean(moneyDraft), Date.now()), tasks, allEvents, new Date(), tz);
    // "yes" to something the phone's AI said is for the AI.
    const forAi = Boolean(askAi && lastAnswer?.ai && (pointed?.type === "yes" || pointed?.type === "no"));
    if (pointed && pointed.type !== "again" && !forAi) {
      pushUser(text);
      setInput("");
      if (pointed.type === "yes" || pointed.type === "no" || pointed.type === "never-mind") {
        await answerShort(pointed.type);
        return;
      }
      setBusy(true);
      try {
        await followUp(pointed, text);
      } catch {
        setInput(text);
        pushAssistant("Could not save that change. Your list was left unchanged.");
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    pushUser(text);
    setInput("");
    await handleRequest(pointed?.type === "again" ? pointed.text : text, asQuestion || forAi);
  }

  /** A complete sentence, understood on its own. */
  async function handleRequest(text: string, asQuestion: boolean) {
    if (!db) return;
    if (onStudyLink && (await onStudyLink(text).catch(() => false))) {
      pushAssistant("I’m turning that link into study material. You’ll find it under More › Learn.");
      setBusy(false);
      return;
    }
    if (stepsNow && asksSteps(text)) {
      pushAssistant(await stepsNow());
      setBusy(false);
      return;
    }
    const about = bodyNow && asksBody(text);
    if (about) {
      pushAssistant(bodyNow(about));
      setBusy(false);
      return;
    }
    const coming = readReturnQuestion(text, new Date(), tz, allEvents);
    const staying = !coming && isOnlyStay(text) ? readStay(text, new Date(), tz) : null;
    if (coming || staying) {
      setThinking(true);
      try {
        if (coming) await planReturn(coming);
        else {
          const before = stay;
          const noted = await rememberStay(staying!).catch(() => undefined);
          pushAssistant(
            noted
              ? `Noted: you are in ${noted.label}${noted.until ? ` until ${dayName(new Date(noted.until), tz)}` : ""}. Trips start there now, not at home.`
              : noted === null
                ? `I could not find “${staying!.town}” in the timetable. Is it spelled right?`
                : "The timetable did not answer, so I could not look that town up. Try again.",
            noted ? { undo: { kind: "stay", before } } : undefined,
          );
        }
      } finally {
        setThinking(false);
        setBusy(false);
      }
      return;
    }
    if (suggestOutings && OUTING_FOR_TWO.test(text)) {
      setThinking(true);
      pushAssistant(await suggestOutings().catch(() => "The free map does not answer right now. Try again in a few minutes."));
      setThinking(false);
      setBusy(false);
      return;
    }
    setThinking(true);
    const lastSaid = messages.filter((message) => message.role === "assistant").at(-1);
    const open = Boolean(askAi) && (asQuestion || isOpenQuestion(text) || (Boolean(lastSaid?.ai) && text.endsWith("?")));
    let action: ChatAction;
    let source: "rules" | "memory" | "model";
    try {
      const detailed = await parseWithFallbackDetailed(
        text,
        // An open question is answered below; the model need not sort it first.
        open ? undefined : activeModel,
        new Date(),
        memory,
        tasks,
        tz,
        events,
      );
      action = detailed.action;
      source = detailed.source;
    } catch {
      pushAssistant("I could not understand that request. Please try again.");
      setBusy(false);
      return;
    } finally {
      setThinking(false);
    }
    if (open && askAi && source !== "memory" && !["query-brief", "query-silent"].includes(action.type) && (asQuestion || ["clarify", "create-task", "create-event"].includes(action.type))) {
      setThinking(true);
      try {
        const [jobs, money] = await Promise.all([loadJobs(db), loadMoneyState(db)]);
        // The last few turns, without spending, health, trips and places.
        const shareable = (message?: ChatMessage) =>
          Boolean(message && (message.ai || (message.about && message.topic !== "money" && !/^Noted the place|^Leave\b/.test(message.text))));
        const before = messages
          .slice(-6)
          .filter((message, index, recent) => shareable(message.role === "user" ? recent[index + 1] : message))
          .map((message) => `${message.role === "user" ? "Question" : "Answer"}: ${message.text.slice(0, 400)}`)
          .join("\n");
        const answer = await answerQuestion(
          askAi,
          text,
          { now: new Date(), zone: tz, tasks, events: allEvents, reminders, planned, jobs, money: money.entries, extra: aiFacts, ...dayExtra },
          before,
          setWriting,
        );
        pushAssistant(
          answer.text +
            (answer.doubtful.length ? `\n\nPlease check ${answer.doubtful.slice(0, 3).join(", ")}: I could not find ${answer.doubtful.length > 1 ? "these numbers" : "this number"} in your data.` : ""),
          { ai: true },
        );
      } catch (reason) {
        pushAssistant(
          /busy/i.test(String(reason))
            ? "The phone AI is still busy with something else. Ask again in a minute."
            : "The phone AI could not answer that. Try again, or ask in a shorter way.",
          { offerFallback: text.slice(0, 400) },
        );
      } finally {
        setWriting("");
        setThinking(false);
        setBusy(false);
      }
      return;
    }
    if (source === "model") {
      if (action.type === "clarify") {
        pushAssistant(action.question, {
          offerFallback: text.slice(0, 400),
        });
        setBusy(false);
        return;
      }
      const titleDraft =
        action.type === "create-task" || action.type === "create-event"
          ? action.title
          : "";
      const minutesDraft =
        action.type === "create-task"
          ? String(action.minutes)
          : action.type === "create-event"
            ? String(
                Math.max(
                  1,
                  Math.round(
                    (Date.parse(action.end) - Date.parse(action.start)) /
                      60_000,
                  ) || 60,
                ),
              )
            : "30";
      pushAssistant(
        `The phone AI suggests: ${describeModelSuggestion(action)}. Confirm to save it and teach Daybook this wording.`,
        {
          modelConfirm: {
            rawText: text,
            action,
            titleDraft,
            minutesDraft,
          },
          offerFallback: text.slice(0, 400),
        },
      );
      setBusy(false);
      return;
    }
    try {
      await executeAction(action, text);
      if (source === "memory") {
        pushAssistant("Used what I learned from you (no AI needed).");
      }
    } catch {
      setInput(text);
      pushAssistant("Could not save that change. Your list was left unchanged.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!question || !db || busy) return;
    onQuestionAsked?.();
    void sendText(question, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [question, db, busy]);

  async function saveMoneyDraft() {
    if (!db || busy || !moneyDraft) return;
    const parsed = parseMoneyAmountMinor(
      moneyDraft.amountText,
      moneyDraft.currency,
    );
    const normalizedDate = parseMoneyDate(moneyDraft.date);
    const shop = moneyDraft.shop.trim();
    if (!parsed || parsed.amountMinor <= 0 || !normalizedDate || !shop) {
      pushAssistant("Fix the amount, date, or shop before saving.");
      return;
    }
    setBusy(true);
    try {
      const current = await loadMoneyState(db);
      const currency = normalizeCurrency(
        moneyDraft.currency,
        current.defaultCurrency,
      );
      const entry: MoneyEntry = {
        id: crypto.randomUUID(),
        kind: moneyDraft.kind,
        amountMinor: parsed.amountMinor,
        currency,
        date: normalizedDate,
        shop: shop.slice(0, 120),
        category: moneyDraft.category,
        source: "chat",
        confidence: moneyDraft.confidence,
        ...(moneyDraft.confidenceReasons.length > 0
          ? { confidenceReasons: moneyDraft.confidenceReasons }
          : {}),
        createdAt: new Date().toISOString(),
      };
      await saveMoneyState(db, {
        ...current,
        entries: [entry, ...current.entries],
        merchantCategories: learnMerchantCategory(
          current.merchantCategories,
          shop,
          moneyDraft.category,
        ),
      });
      setMoneyDraft(null);
      const label = `${entry.kind === "refund" ? "refund" : "expense"} ${formatMoneyMinor(entry.amountMinor, entry.currency)} at ${entry.shop}`;
      pushAssistant(`Saved ${label} (${entry.category}).`, {
        topic: "expense-saved",
        undo: { kind: "add-money", entryId: entry.id, label },
      });
    } catch {
      pushAssistant("Could not save that expense.");
    } finally {
      setBusy(false);
    }
  }

  function updateModelConfirmDraft(
    messageId: string,
    patch: Partial<Pick<PendingModelConfirmation, "titleDraft" | "minutesDraft">>,
  ) {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId && m.modelConfirm
          ? { ...m, modelConfirm: { ...m.modelConfirm, ...patch } }
          : m,
      ),
    );
  }

  function dismissModelConfirm(messageId: string) {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId
          ? { ...m, modelConfirm: undefined, offerFallback: undefined }
          : m,
      ),
    );
    pushAssistant("Okay, nothing was saved from that AI suggestion.");
  }

  async function confirmModelAction(
    messageId: string,
    confirm: PendingModelConfirmation,
  ) {
    if (!db || busy) return;
    setBusy(true);
    try {
      let finalAction: ChatAction = confirm.action;
      let learnTitle = "";
      let learnMinutes = 30;
      if (confirm.action.type === "create-task") {
        const title = confirm.titleDraft.trim();
        const minutes = Number(confirm.minutesDraft);
        if (
          !title ||
          title.length > 200 ||
          !Number.isInteger(minutes) ||
          minutes < 1 ||
          minutes > 1440
        ) {
          pushAssistant(
            "Enter a task title (up to 200 characters) and whole minutes from 1 to 1440.",
          );
          return;
        }
        finalAction = {
          ...confirm.action,
          title,
          minutes,
          ...(confirm.action.fixedStart
            ? {
                fixedEnd: new Date(
                  Date.parse(confirm.action.fixedStart) + minutes * 60_000,
                ).toISOString(),
              }
            : {}),
        };
        learnTitle = title;
        learnMinutes = minutes;
      } else if (confirm.action.type === "create-event") {
        const title = confirm.titleDraft.trim();
        const minutes = Number(confirm.minutesDraft);
        if (
          !title ||
          title.length > 200 ||
          !Number.isInteger(minutes) ||
          minutes < 1 ||
          minutes > 1440
        ) {
          pushAssistant(
            "Enter an event title (up to 200 characters) and whole minutes from 1 to 1440.",
          );
          return;
        }
        const endIso = new Date(
          Date.parse(confirm.action.start) + minutes * 60_000,
        ).toISOString();
        finalAction = { ...confirm.action, title, end: endIso };
        learnTitle = title;
        learnMinutes = minutes;
      }
      await executeAction(finalAction, confirm.rawText);
      const saved =
        learnTitle.length > 0
          ? saveLearnedExample(
              confirm.rawText,
              learnTitle,
              learnMinutes,
              confirm.action.type === "create-event",
            )
          : false;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? { ...m, modelConfirm: undefined, offerFallback: undefined }
            : m,
        ),
      );
      if (saved) {
        pushAssistant(
          "Saved under Learned from you. Next time, this wording will work right away without the AI.",
        );
      }
    } catch {
      pushAssistant("Could not save that AI suggestion. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  }

  async function send(event: React.FormEvent) {
    event.preventDefault();
    await sendText(input);
  }

  async function handleFallbackChoice(
    kind: "task" | "event" | "note",
    text: string,
  ) {
    if (!db || busy) return;
    setBusy(true);
    try {
      const now = new Date();
      if (kind === "task") {
        const created = makeTask(text.slice(0, 200), 30);
        const updated = [created, ...tasks];
        await saveTasks(db, updated);
        onTasks(updated);
        pushAssistant(`Added task “${created.title}” (30 minutes).`, {
          undo: { kind: "add-task", taskIds: [created.id] },
        });
      } else if (kind === "event") {
        const said = extractEventWindowFromText(text, now);
        const start = said ? new Date(said.start) : new Date(now);
        if (!said) {
          start.setMinutes(0, 0, 0);
          start.setHours(start.getHours() + 1);
        }
        const end = said ? new Date(said.end) : new Date(start.getTime() + 60 * 60_000);
        const place = findAddress(text)?.text;
        const created: Event = {
          id: crypto.randomUUID(),
          kind: "event",
          title: text.length > 80 ? `${text.slice(0, 77).trimEnd()}…` : text,
          start: start.toISOString(),
          end: end.toISOString(),
          ...(place ? { place } : {}),
          createdAt: now.toISOString(),
        };
        const updated = [created, ...events];
        await saveEvents(db, updated);
        onEvents?.(updated);
        pushAssistant(
          `Added event “${created.title}”, ${formatFriendlyChatDateTime(start, end, now, tz)}.`,
          { undo: { kind: "add-event", eventId: created.id } },
        );
      } else {
        const note: SavedNote = {
          id: crypto.randomUUID(),
          text,
          createdAt: now.toISOString(),
        };
        const next = [...notes, note];
        saveChatNotes(next);
        setNotes(next);
        pushAssistant(`Saved note: “${note.text}”.`, {
          undo: { kind: "add-note", noteId: note.id },
        });
      }
    } catch {
      pushAssistant("Could not save that item. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function undoMessage(messageId: string, undoAction: ChatMessageUndo) {
    if (!db || busy) return;
    setBusy(true);
    try {
      if (undoAction.kind === "add-task") {
        const idSet = new Set(undoAction.taskIds);
        const updated = tasks.filter((t) => !idSet.has(t.id));
        await saveTasks(db, updated);
        onTasks(updated);
        if (undoAction.reminderIds?.length) {
          const rSet = new Set(undoAction.reminderIds);
          const rem = reminders.filter((r) => !rSet.has(r.id));
          await saveReminders(db, rem);
          onReminders?.(rem);
        }
      } else if (undoAction.kind === "add-event") {
        const updated = events.filter((e) => e.id !== undoAction.eventId);
        await saveEvents(db, updated);
        onEvents?.(updated);
      } else if (undoAction.kind === "add-money") {
        const current = await loadMoneyState(db);
        const entries = current.entries.filter((entry) => entry.id !== undoAction.entryId);
        if (entries.length === current.entries.length) {
          pushAssistant("That entry is no longer in Money. Nothing was undone.");
          return;
        }
        await saveMoneyState(db, { ...current, entries });
      } else if (undoAction.kind === "add-note") {
        const next = notes.filter((n) => n.id !== undoAction.noteId);
        saveChatNotes(next);
        setNotes(next);
      } else if (undoAction.kind === "batch") {
        const tSet = new Set(undoAction.taskIds);
        const eSet = new Set(undoAction.eventIds);
        const rSet = new Set(undoAction.reminderIds);
        if (tSet.size > 0) {
          const nextTasks = tasks.filter((t) => !tSet.has(t.id));
          await saveTasks(db, nextTasks);
          onTasks(nextTasks);
        }
        if (eSet.size > 0) {
          const nextEvents = events.filter((e) => !eSet.has(e.id));
          await saveEvents(db, nextEvents);
          onEvents?.(nextEvents);
        }
        if (rSet.size > 0) {
          const nextReminders = reminders.filter((r) => !rSet.has(r.id));
          await saveReminders(db, nextReminders);
          onReminders?.(nextReminders);
        }
      } else if (undoAction.kind === "create-job") {
        const jobs = await loadJobs(db);
        await saveJobs(
          db,
          jobs.filter((j) => j.id !== undoAction.jobId),
        );
      } else if (undoAction.kind === "update-job") {
        const jobs = await loadJobs(db);
        const nextJobs = undoAction.prevJob
          ? jobs.map((j) =>
              j.id === undoAction.prevJob!.id ? undoAction.prevJob! : j,
            )
          : jobs.filter((j) => j.id !== undoAction.createdJobId);
        const nextTasks = undoAction.createdTaskId
          ? [...(undoAction.replacedTasks ?? []), ...tasks.filter((t) => t.id !== undoAction.createdTaskId)]
          : undefined;
        const nextEvents = undoAction.createdEventId
          ? [...(undoAction.replacedEvents ?? []), ...events.filter((e) => e.id !== undoAction.createdEventId)]
          : undefined;
        await saveJobWithSideEffects(db, {
          jobs: nextJobs,
          ...(nextTasks ? { tasks: nextTasks } : {}),
          ...(nextEvents ? { events: nextEvents } : {}),
        });
        if (nextTasks) onTasks(nextTasks);
        if (nextEvents) onEvents?.(nextEvents);
      } else if (undoAction.kind === "lights-bedtime") {
        if (onChangeLightsSettings && lightsSettings) {
          onChangeLightsSettings({
            ...lightsSettings,
            enabled: undoAction.prevEnabled,
            autoOnBedtime: undoAction.prevBedtime,
          });
        }
      } else if (undoAction.kind === "restore") {
        const before = { tasks: new Map(undoAction.tasks.map((one) => [one.id, one])), events: new Map(undoAction.events.map((one) => [one.id, one])) };
        if (undoAction.tasks.length) {
          const updated = [...undoAction.tasks.filter((one) => !tasks.some((task) => task.id === one.id)), ...tasks.map((task) => before.tasks.get(task.id) ?? task)];
          await saveTasks(db, updated);
          onTasks(updated);
        }
        if (undoAction.events.length) {
          const updated = [...undoAction.events.filter((one) => !events.some((event) => event.id === one.id)), ...events.map((event) => before.events.get(event.id) ?? event)];
          await saveEvents(db, updated);
          for (const old of undoAction.events) await followInterview(events.find((event) => event.id === old.id) ?? { ...old, start: "" }, old.start);
          onEvents?.(updated);
        }
        if (undoAction.reminders.length || undoAction.newReminders.length) {
          const added = new Set([...undoAction.newReminders, ...undoAction.reminders.map((one) => one.id)]);
          const updated = [...undoAction.reminders, ...reminders.filter((one) => !added.has(one.id))];
          await saveReminders(db, updated);
          onReminders?.(updated);
        }
      } else if (undoAction.kind === "stay") {
        onStay?.(undoAction.before);
      } else if (undoAction.kind === "sleep-check-in") {
        if (onUndoSleepCheckIn) await onUndoSleepCheckIn();
      } else if (undoAction.kind === "change-event") {
        const updated = [
          undoAction.event,
          ...events.filter((event) => event.id !== undoAction.event.id),
        ];
        const moved = events.find((event) => event.id === undoAction.event.id);
        await saveEvents(db, updated);
        await followInterview(moved ?? { ...undoAction.event, start: "" }, undoAction.event.start);
        onEvents?.(updated);
      } else {
        const target = undoAction.task;
        const updated = [target, ...tasks.filter((t) => t.id !== target.id)];
        await saveTasks(db, updated);
        onTasks(updated);
      }
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, undone: true } : m)),
      );
      pushAssistant(undoAction.kind === "add-money" ? `Undid ${undoAction.label}.` : "Undone.");
    } catch {
      pushAssistant("Undo could not be saved. Try again.");
    } finally {
      setBusy(false);
    }
  }

  function remember() {
    const trimmedInput = input.trim();
    if (!trimmedInput) return;
    if (trimmedInput.length > 200) {
      pushAssistant("Keep the remembered phrase to 200 characters or fewer.");
      return;
    }
    const title = window.prompt("What task title should this phrase mean?");
    if (!title?.trim()) return;
    if (title.trim().length > 200) {
      pushAssistant("Keep the task title to 200 characters or fewer.");
      return;
    }
    const minutesRaw = window.prompt("How many minutes should I use?", "30");
    if (minutesRaw === null) return;
    const minutes = Number(minutesRaw);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      pushAssistant("Enter a whole number from 1 to 1440 minutes.");
      return;
    }
    const next = [
      ...memory.filter(
        (entry) =>
          entry.input.trim().toLocaleLowerCase() !==
          trimmedInput.toLocaleLowerCase(),
      ),
      { input: trimmedInput, title: title.trim(), minutes },
    ].slice(-CHAT_MEMORY_LIMIT);
    try {
      localStorage.setItem(chatMemoryKey, JSON.stringify(next));
      setMemory(next);
      pushAssistant("Saved that phrase on this device for next time.");
    } catch {
      pushAssistant(
        "Could not save memory on this device. Free some storage and try again.",
      );
    }
  }

  function editMemory(index: number) {
    const current = memory[index];
    const nextInput = window.prompt("Edit remembered phrase", current.input);
    if (nextInput === null || !nextInput.trim()) return;
    if (nextInput.trim().length > 200) {
      pushAssistant("Keep the remembered phrase to 200 characters or fewer.");
      return;
    }
    const title = window.prompt("Edit remembered task title", current.title);
    if (title === null || !title.trim()) return;
    if (title.trim().length > 200) {
      pushAssistant("Keep the task title to 200 characters or fewer.");
      return;
    }
    const raw = window.prompt("Edit remembered minutes", String(current.minutes));
    if (raw === null) return;
    const minutes = Number(raw);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      pushAssistant("Enter a whole number from 1 to 1440 minutes.");
      return;
    }
    const trimmedInput = nextInput.trim();
    const normalized = trimmedInput.toLocaleLowerCase();
    const next = memory
      .map((entry, i) =>
        i === index
          ? { ...entry, input: trimmedInput, title: title.trim(), minutes }
          : entry,
      )
      .filter(
        (entry, i) =>
          i === index || entry.input.trim().toLocaleLowerCase() !== normalized,
      );
    try {
      localStorage.setItem(chatMemoryKey, JSON.stringify(next));
      setMemory(next);
      pushAssistant("Updated in Learned from you on this device.");
    } catch {
      pushAssistant(
        "Could not update memory on this device. Free some storage and try again.",
      );
    }
  }

  function deleteMemoryEntry(index: number) {
    const next = memory.filter((_, i) => i !== index);
    try {
      localStorage.setItem(chatMemoryKey, JSON.stringify(next));
      setMemory(next);
      pushAssistant("Removed that example from Learned from you.");
    } catch {
      pushAssistant(
        "Could not update memory on this device. Free some storage and try again.",
      );
    }
  }

  function eraseAllMemory() {
    try {
      localStorage.removeItem(chatMemoryKey);
      setMemory([]);
      pushAssistant("Erased everything under Learned from you on this device.");
    } catch {
      pushAssistant(
        "Could not erase memory on this device. Free some storage and try again.",
      );
    }
  }

  return (
    <section className="chat-screen" aria-label="Chat assistant">
      <div className="chat-toolbar">
        <span className="note">
          Stays on this device.{" "}
          {activeModel
            ? "Built-in rules run first; the AI on this phone answers questions and helps with unfamiliar text. It sends nothing away."
            : "Uses built-in rules on this device."}
        </span>
        <button type="button" className="quiet" onClick={clearHistory}>
          Clear chat
        </button>
      </div>
      <AiModelPanel bridge={bridge} compact />

      <div role="log" aria-live="polite" className="chat-thread">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`chat-bubble ${msg.role === "user" ? "chat-user" : "chat-assistant"}`}
          >
            <div className="chat-bubble-row">
              <span>{msg.text}</span>
              {msg.undo && !msg.undone && (
                <button
                  type="button"
                  className="chat-undo-btn"
                  disabled={!db || busy}
                  onClick={() => undoMessage(msg.id, msg.undo!)}
                >
                  {undoButtonLabel(msg.undo)}
                </button>
              )}
              {msg.undone && <small className="note">Undone</small>}
              {msg.ai && <small className="note">From the AI on your phone</small>}
            </div>

            {msg.choices && msg.choices.length > 0 && (
              <div className="preview-actions">
                {msg.choices.map((choice, idx) => (
                  <button
                    key={`${msg.id}-choice-${idx}`}
                    type="button"
                    disabled={!db || busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await executeAction(choice.action, choice.label);
                        // An answered question must not be answered twice.
                        setMessages((prev) =>
                          prev.map((m) => (m.id === msg.id ? { ...m, choices: undefined } : m)),
                        );
                      } catch {
                        pushAssistant("Could not save that change. Your list was left unchanged.");
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    {choice.label}
                  </button>
                ))}
              </div>
            )}

            {msg.modelConfirm && (
              <div
                className="preview ai-confirm-card"
                role="region"
                aria-label="Confirm AI suggestion"
              >
                {(msg.modelConfirm.action.type === "create-task" ||
                  msg.modelConfirm.action.type === "create-event") && (
                  <div className="money-fields">
                    <label>
                      <span>Title</span>
                      <input
                        type="text"
                        aria-label="AI suggested title"
                        value={msg.modelConfirm.titleDraft}
                        onChange={(e) =>
                          updateModelConfirmDraft(msg.id, {
                            titleDraft: e.target.value,
                          })
                        }
                      />
                    </label>
                    <label>
                      <span>Minutes</span>
                      <input
                        type="number"
                        aria-label="AI suggested minutes"
                        min={1}
                        max={1440}
                        value={msg.modelConfirm.minutesDraft}
                        onChange={(e) =>
                          updateModelConfirmDraft(msg.id, {
                            minutesDraft: e.target.value,
                          })
                        }
                      />
                    </label>
                  </div>
                )}
                <div className="preview-actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={!db || busy}
                    onClick={() =>
                      void confirmModelAction(msg.id, msg.modelConfirm!)
                    }
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => dismissModelConfirm(msg.id)}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            {msg.mapUrl?.startsWith("https://www.google.com/maps/") && (
              <a className="map-link" href={msg.mapUrl} target="_blank" rel="noreferrer">
                Open route in Google Maps
              </a>
            )}

            {msg.offerFallback && (
              <div className="preview-actions">
                <button
                  type="button"
                  disabled={!db || busy}
                  onClick={() => handleFallbackChoice("task", msg.offerFallback!)}
                >
                  Add as task
                </button>
                <button
                  type="button"
                  disabled={!db || busy}
                  onClick={() => handleFallbackChoice("event", msg.offerFallback!)}
                >
                  Add as event
                </button>
                <button
                  type="button"
                  disabled={!db || busy}
                  onClick={() => handleFallbackChoice("note", msg.offerFallback!)}
                >
                  Add as note
                </button>
              </div>
            )}

            {msg.offerTurnOnLights && onChangeLightsSettings && lightsSettings && (
              <div className="preview-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={async () => {
                    onChangeLightsSettings({ ...lightsSettings, enabled: true });
                    if (onLightsOff) {
                      const res = await onLightsOff("chat");
                      pushAssistant(`Lights automation turned on. ${res}`);
                    } else {
                      pushAssistant("Lights automation turned on.");
                    }
                  }}
                >
                  Turn on lights automation
                </button>
              </div>
            )}

            {msg.offerSleepForm && onSleepCheckIn && (
              <form
                className="preview chat-sleep-inline"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (busy) return;
                  setBusy(true);
                  try {
                    const replyText = await onSleepCheckIn(
                      sleepBedDraft,
                      sleepWakeDraft,
                    );
                    pushAssistant(replyText, {
                      undo: { kind: "sleep-check-in" },
                    });
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <label>
                  Bed time
                  <input
                    type="time"
                    aria-label="Chat bed time"
                    value={sleepBedDraft}
                    onChange={(e) => setSleepBedDraft(e.target.value)}
                  />
                </label>
                <label>
                  Wake time
                  <input
                    type="time"
                    aria-label="Chat wake time"
                    value={sleepWakeDraft}
                    onChange={(e) => setSleepWakeDraft(e.target.value)}
                  />
                </label>
                <button type="submit" className="primary" disabled={busy}>
                  Update today’s plan
                </button>
              </form>
            )}
          </div>
        ))}
        {writing && (
          <div className="chat-bubble chat-assistant chat-writing" aria-hidden="true">
            <div className="chat-bubble-row"><span>{writing}</span></div>
          </div>
        )}
        {thinking && !writing && activeModel && (
          <p className="note chat-thinking" role="status">
            Thinking on this phone…
          </p>
        )}
        <div ref={threadEndRef} />
      </div>

      {offerPlaceName && onSaveCurrentPlaceForName && (
        <button
          type="button"
          className="primary"
          disabled={!db || busy}
          onClick={async () => {
            setBusy(true);
            try {
              const message = await onSaveCurrentPlaceForName(offerPlaceName);
              pushAssistant(message);
              if (!/denied|unavailable|could not/i.test(message)) {
                setOfferPlaceName(null);
              }
            } finally {
              setBusy(false);
            }
          }}
        >
          Save current location as {offerPlaceName}
        </button>
      )}

      {offerReconnectGoogle && bridge?.connectGoogleEmail && (
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const res = await bridge.connectGoogleEmail!();
              if (res.connected) {
                setOfferReconnectGoogle(false);
                pushAssistant("Google account reconnected.");
                if (lastEmailQuery) await runMailboxSearch(lastEmailQuery);
              } else {
                pushAssistant(
                  res.errorMessage ??
                    formatEmailErrorMessage(
                      res.errorCode ?? "permission_denied",
                      "google",
                    ),
                );
              }
            } catch {
              pushAssistant(formatEmailErrorMessage("network_error", "google"));
            } finally {
              setBusy(false);
            }
          }}
        >
          Reconnect Google account
        </button>
      )}

      {(emailProposals.length > 0 || emailWarning) && (
        <section className="preview" aria-label="Email preview">
          <div className="section-title">
            Email preview{emailPreviewSubject ? ` · ${emailPreviewSubject}` : ""}
          </div>
          {emailWarning && (
            <p role="alert" className="error">
              {emailWarning}
            </p>
          )}
          <p className="note">
            Untrusted email text only fills this preview. Nothing is saved until
            you confirm. No copy of the email is kept.
          </p>
          {emailProposals.map((proposal) => (
            <article key={proposal.id} className="place-alert-card">
              <div className="task">
                {proposal.kind === "event" && (
                  <>
                    <b>Event: {proposal.title}</b>
                    <small>
                      {formatFriendlyChatDateTime(new Date(proposal.start), undefined, new Date(), tz)}
                      {proposal.place ? ` · ${proposal.place}` : ""}
                    </small>
                  </>
                )}
                {proposal.kind === "task" && (
                  <>
                    <b>Task: {proposal.title}</b>
                    <small>{proposal.minutes} minutes</small>
                  </>
                )}
                {proposal.kind === "job-update" && (
                  <>
                    <b>Job update: {proposal.summary}</b>
                    <small>
                      Stage: {proposal.stage}
                      {proposal.interviewAt
                        ? ` · ${formatFriendlyChatDateTime(new Date(proposal.interviewAt), undefined, new Date(), tz)}`
                        : ""}
                      {proposal.place ? ` · ${proposal.place}` : ""}
                    </small>
                    {proposal.note && <small>{proposal.note}</small>}
                  </>
                )}
              </div>
              <div className="task-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={!db || busy}
                  onClick={() => confirmEmailProposal(proposal)}
                >
                  {proposal.kind === "event"
                    ? "Add event"
                    : proposal.kind === "task"
                      ? "Add task"
                      : "Confirm job update"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    setEmailProposals((list) =>
                      list.filter((item) => item.id !== proposal.id),
                    )
                  }
                >
                  Dismiss
                </button>
              </div>
            </article>
          ))}
          <button
            type="button"
            className="quiet"
            onClick={() => {
              setEmailProposals([]);
              setEmailWarning(null);
              setEmailPreviewSubject(null);
            }}
          >
            Dismiss email
          </button>
        </section>
      )}

      {moneyDraft && (
        <form
          className="preview money-preview"
          aria-label="Expense preview"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void saveMoneyDraft();
          }}
        >
          <div className="section-title">Check expense before saving</div>
          {moneyDraft.confidence === "low" && (
            <p role="status" className="money-badge money-badge-warn">
              Low confidence — check all fields before saving.
            </p>
          )}
          {moneyDraft.duplicateOf && (
            <p role="alert" className="error">
              Possible duplicate of{" "}
              {formatMoneyMinor(
                moneyDraft.duplicateOf.amountMinor,
                moneyDraft.duplicateOf.currency,
              )}{" "}
              at {moneyDraft.duplicateOf.shop} on {moneyDraft.duplicateOf.date}.
            </p>
          )}
          <div className="money-fields">
            <label>
              <span>Amount</span>
              <input
                aria-label="Chat expense amount"
                type="text"
                value={moneyDraft.amountText}
                onChange={(e) =>
                  setMoneyDraft({ ...moneyDraft, amountText: e.target.value })
                }
              />
            </label>
            <label>
              <span>Currency</span>
              <input
                aria-label="Chat expense currency"
                type="text"
                value={moneyDraft.currency}
                onChange={(e) =>
                  setMoneyDraft({
                    ...moneyDraft,
                    currency: e.target.value.toUpperCase(),
                  })
                }
              />
            </label>
            <label>
              <span>Date</span>
              <input
                aria-label="Chat expense date"
                type="text"
                value={moneyDraft.date}
                onChange={(e) =>
                  setMoneyDraft({ ...moneyDraft, date: e.target.value })
                }
              />
            </label>
            <label>
              <span>Shop</span>
              <input
                aria-label="Chat expense shop"
                type="text"
                value={moneyDraft.shop}
                onChange={(e) =>
                  setMoneyDraft({ ...moneyDraft, shop: e.target.value })
                }
              />
            </label>
            <label>
              <span>Category</span>
              <select
                aria-label="Chat expense category"
                value={moneyDraft.category}
                onChange={(e) =>
                  setMoneyDraft({ ...moneyDraft, category: e.target.value })
                }
              >
                {DEFAULT_MONEY_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="preview-actions">
            <button type="submit" className="primary" disabled={busy}>
              Save expense
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setMoneyDraft(null)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <div className="preview-actions">
        <button
          type="button"
          className="quiet"
          onClick={() => setEmailFormOpen((value) => !value)}
        >
          {emailFormOpen ? "Hide email paste" : "Share / paste email"}
        </button>
        <button
          type="button"
          className="quiet"
          onClick={() => setEditingMemory((value) => !value)}
        >
          {editingMemory
            ? "Hide learned from you"
            : `Learned from you (${memory.length})`}
        </button>
      </div>

      {emailFormOpen && (
        <form
          className="preview"
          aria-label="Paste shared email"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!db || busy || !emailDraft.trim()) return;
            setBusy(true);
            try {
              const raw = emailDraft;
              setEmailDraft("");
              setEmailFormOpen(false);
              await previewRawEmail(raw, { source: "shared" });
            } finally {
              setBusy(false);
            }
          }}
        >
          <label htmlFor="chat-email-paste">Shared email text</label>
          <textarea
            id="chat-email-paste"
            value={emailDraft}
            onChange={(event) => setEmailDraft(event.target.value)}
            rows={4}
            placeholder="Paste an email to preview tasks, events, or job updates"
          />
          <button
            type="submit"
            className="primary"
            disabled={!db || busy || !emailDraft.trim()}
          >
            Preview email
          </button>
        </form>
      )}

      {editingMemory && (
        <section aria-label="Learned from you" className="preview">
          <h3>Learned from you</h3>
          <p className="note">
            Stored only on this device. Corrections and confirmed AI replies
            live here so the same wording works next time without the AI.
          </p>
          {memory.length === 0 ? (
            <p>No examples saved.</p>
          ) : (
            <ul className="chat-memory-list">
              {memory.map((entry, index) => (
                <li key={`${entry.input}-${index}`}>
                  “{entry.input}” → {entry.title}, {entry.minutes}m{" "}
                  <button type="button" onClick={() => editMemory(index)}>
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteMemoryEntry(index)}
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            disabled={memory.length === 0}
            onClick={eraseAllMemory}
          >
            Erase all memory
          </button>
        </section>
      )}

      <form className="chat-composer" onSubmit={send}>
        <label htmlFor="chat-input" className="sr-only">
          Message Daybook
        </label>
        <div className="chat-attach-row">
          <label className="chat-attach" title="Take a photo">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7" /></svg>
            <span>Take a photo</span>
            <input
              type="file"
              className="sr-only"
              accept="image/*"
              capture="environment"
              disabled={!db || busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                void handleUpload(file);
              }}
            />
          </label>
          <label className="chat-attach" title="Gallery or file">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 9h.01" /></svg>
            <span>Gallery or file</span>
            <input
              type="file"
              className="sr-only"
              accept="image/*,application/pdf,text/plain,.eml"
              disabled={!db || busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                void handleUpload(file);
              }}
            />
          </label>
        </div>
        <div className="chat-composer-row">
          <textarea
            id="chat-input"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void sendText(input);
              }
            }}
            rows={1}
            placeholder="Tea in 5 minutes…"
          />
          <button
            className="primary"
            disabled={!db || busy || !input.trim()}
          >
            Send
          </button>
        </div>
        <div className="chat-composer-actions" hidden={!input.trim()}>
          <button
            type="button"
            className="quiet"
            disabled={busy || !input.trim()}
            onClick={remember}
          >
            Teach a phrase
          </button>
        </div>
      </form>
    </section>
  );
}
