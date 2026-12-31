import { readIncome } from "./income.js";
import { asksForAName } from "./job-questions.js";
import type { ChatAction } from "./chat.js";
import { suggestCategory } from "./money.js";
import { hereRegion } from "./region.js";
import type { Task } from "./types.js";

/**
 * People type short. This puts everyday wordings into the form the rules
 * understand, so that every rule does not have to know every way to say it.
 */
const MONEY = String.raw`(?:(?:€|₹|rs\.?|inr)\s?(?:\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,]\d{1,2})?|(?:\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,]\d{1,2})?\s?(?:€|₹|eur(?:os?)?|usd|dollars?|gbp|chf|inr|rs\.?|rupees?)(?![\p{L}]))`;
const DAY_WORD = String.raw`(?:today|yesterday|heute|gestern)`;
/** A sentence that starts like this is something to do, not something bought. */
const TO_DO = /^(?:buy|pay|get|send|call|book|order|transfer|return|pick|bring|ask|remind|add|note|plan|find|check|sell|collect|give|lend|budget|save|convert|move|make|change|kauf\w*|bezahl\w*|zahl\w*|überweis\w*)\b/iu;
const GERMAN_TO_DO = /^[\p{L}\p{N}\s,'-]{2,80}\s(?:(?:ein)?kaufen|anrufen|abholen|abgeben|bezahlen|putzen|waschen|kochen|schreiben|schicken|lernen|aufräumen|buchen|bestellen|besorgen|einzahlen|zurückgeben|vorbereiten)$/iu;
const DAYS = "mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?";

export function plainWording(input: string): string {
  let text = input.trim().replace(/[’`]/g, "'").replace(/\s+/g, " ");
  if (!text || text.length > 300 || input.includes("\n")) return input;
  const before = text;
  text = text.replace(/^whats\b/i, "what's").replace(/^whens\b/i, "when's").replace(/\bhavent\b/gi, "haven't").replace(/^i (?:cant|can not)\b/i, "I can't");
  if (/^(?:what's|what is) (?:my |the )?(?:plan|schedule|agenda) (?:for )?(tomorrow|this week|next week)\??$/i.test(text)) text = text.replace(/^.*\b(today|tomorrow|this week|next week)\??$/i, "what do I have $1");
  text = text.replace(/^((?:add|put)\s.+?)\s+(?:to|on|onto) (?:my |the )?(?:to-?do |task )?list$/i, "$1");

  const NUMBER: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5 };
  text = text
    .replace(/\b(an?|one|two|three|four|five|\d{1,2})(?: hours?)? and a half(?: hours?)?\b/gi, (_, n: string) => `${((NUMBER[n.toLowerCase()] ?? Number(n)) + 0.5) * 60} minutes`)
    .replace(/\b(\d{1,2})[.,]5 ?(?:hours?|hrs?|h|stunden?)\b/gi, (_, n: string) => `${Number(n) * 60 + 30} minutes`)
    .replace(/\b(?:anderthalb|eineinhalb) stunden?\b/gi, "90 minutes")
    .replace(/\bevery (?:second|other) ((?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/gi, "every 2 weeks on $1")
    .replace(/\bevery (?:day|(morning|evening))(?: at (\d{1,2}(?::\d{2})?)(?: ?(am|pm))?)?((?: .*?)?),? (?:except|but not|apart from)(?: on)? ((?:mon|tues|wednes|thurs|fri|satur|sun)day)s?\b/gi, (_, part: string | undefined, hour: string | undefined, half: string | undefined, rest: string, day: string) => {
      const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].filter((one) => one.toLowerCase() !== day.toLowerCase());
      const time = hour ? ` at ${hour} ${half ?? (part ? (/^e/i.test(part) ? "pm" : "am") : "")}`.trimEnd() : part ? ` at ${/^e/i.test(part) ? "19:00" : "9:00"}` : "";
      return `every ${days.join(", ")}${time}${rest}`;
    })
    .replace(/^(?=.*(?:\bat \d|\bremind\b))(.*?)\b(?:from )?mon(?:day)? ?(?:to|-|–|till|until|through) ?fri(?:day)?\b/i, "$1every weekday")
    .replace(/^(?:move|reschedule|shift|postpone) (?:my |the )?interview (?:with|at) (.+?) to (.+)$/i, "interview with $1 on $2")
    .replace(/^remind me later to /i, "remind me to ")
    .replace(/^(.+?) (?:three|3|four|4) times (?:a|per) day$/i, "$1 twice a day")
    .replace(/^remind me (every day|daily) at (\d{1,2}(?::\d{2})?(?: ?[ap]m)?(?:, ?\d{1,2}(?::\d{2})?(?: ?[ap]m)?)* and (?:at )?\d{1,2}(?::\d{2})?(?: ?[ap]m)?) to (.+)$/i, "$3 $1 at $2")
    .replace(/^interview (at \d{1,2}(?::\d{2})?(?: ?[ap]m)?) (with .+)$/i, "interview $2 $1")
    .replace(/^(?!interview|i |we |the train)((?:the |my )?[\p{L}][\p{L}\d' -]{1,50}?) (?:is |was |got |has been )?moved to (.+)$/iu, "move $1 to $2")
    .replace(/^(.{2,60}?) interview (?:is |was |got |has been )?moved to (.+)$/i, "interview with $1 on $2")
    .replace(/^(?:please )?(?:don't|do not|dont) forget to (.+)$/i, "remind me to $1")
    .replace(/^set (?:an |the |my )?alarm (?:for|at) (.+)$/i, "wake me up at $1")
    .replace(/^(?:set (?:a )?)?timer (?:for )?(\d+ ?(?:m|mins?|minutes?|h|hours?))$/i, "remind me in $1 to check the timer")
    .replace(/^on (?:the )?(\d{1,2}(?:st|nd|rd|th)(?: of \p{L}+)?|\d{1,2} (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\p{L}*) (.+)$/iu, "$2 on $1")
    .replace(/^(?:is there|do i have|anything|is there anything|do i have anything) (?:anything |something )?(?:planned )?(?:on |for )?((?:next )?(?:mon|tues|wednes|thurs|fri|satur|sun)day|tomorrow|today)\??$/i, "what do I have $1")
    .replace(/^(?:remind me )?when (?:i am|i'm|i get|i come) (?:back )?(?:at )?home,? (?:remind me )?to (.+)$/i, "remind me to $1 when I am at home")
    .replace(/^at (?!\d|the weekend|night|noon|home by)([\p{L}][\p{L}\d&' -]{1,30}?),? (buy|get|pick up|ask|return) (.+)$/iu, "remind me to $2 $3 when I am at $1")
    .replace(/^(.{2,60}?) (?:interview|meeting|appointment|termin) (?:is |was |got |has been )?moved to (.+)$/i, "move $1 to $2")
    .replace(/^(?:(?:my|the) )?(?:interview|meeting|appointment|termin) (?:with|at) (.{2,60}?) (?:is |was |got |has been )?cancell?ed$/i, "cancel $1")
    .replace(/^(.{2,60}?) (?:is |was |got |has been )cancell?ed$/i, "cancel $1")
    .replace(/^(.{2,60}?) (?:has )?invited me (?:to|for) (?:an? )?(?:job )?interview(?: (?:on|at|for))? (.+)$/i, (all, who: string, when: string) => asksForAName(who, all) ? all : `interview with ${who} on ${when}`)
    .replace(/^(?:i )?got (?:the|a) (?:job|position|role) (?:at|with) (.+)$/i, "got an offer from $1")
    .replace(/^(?:i )?(?:paid|spent) ((?!for |to |by )\p{L}[\p{L} ]{1,30}?) (\d+(?:[.,]\d{1,2})?)( ?(?:€|eur|euros?))?$/iu, (_, on: string, much: string, euro?: string) => `spent ${much} ${euro ? "EUR" : hereRegion().currency} on ${on}`);

  // Several weekdays without "every" can only mean each week.
  const week = new RegExp(String.raw`^(?!.*\b(?:every|each)\b)(.*?)\b((?:(?:${DAYS})(?:\s*,\s*|\s+and\s+|\s+&\s+|\s+)){1,6}(?:${DAYS}))\b(.*)$`, "i").exec(text);
  if (week) text = `${week[1]}every ${week[2].split(/\s*(?:,|&|\band\b|\s)\s*/i).filter(Boolean).join(", ")}${week[3]}`;

  // Money: what was bought, for how much, where.
  const bought = new RegExp(String.raw`^(?:i )?(?:just )?(?:bought|got|purchased|ordered) (.+?) for (${MONEY})(?: (?:at|from|in|on) (.+?))?(?: (${DAY_WORD}))?[.!]?$`, "iu").exec(text);
  if (bought && !/^(?:a |an )?(?:refund|discount|interview|offer)\b/i.test(bought[1])) return `spent ${bought[2]} at ${bought[3] ?? bought[1]}${bought[4] ? ` ${bought[4]}` : ""}`;
  const refund = new RegExp(String.raw`^(?:i )?(?:got )?(?:a )?(?:refund|money back)(?: of)? (${MONEY})(?: back)? from (.+)$`, "iu").exec(text);
  if (refund) return `refund ${refund[1]} from ${refund[2]}`;
  text = text.replace(new RegExp(String.raw`^(?:ich habe |hab )?(${MONEY}) (bei|für|in) (.+?) (?:ausgegeben|bezahlt|gezahlt)$`, "iu"), "spent $1 $2 $3");
  const short = new RegExp(String.raw`^([\p{L}][\p{L}\p{N}&'.\- ]{1,40}?)[ :,]+(${MONEY}|\d{1,4}[.,]\d{1,2})(?: (${DAY_WORD}))?[.!]?$`, "iu").exec(text);
  if (short && !readIncome(input) && !/\b(?:owes?|schuldet)\b/i.test(short[1]) && !TO_DO.test(short[1]) && short[1].split(" ").length <= 4 && !/\b(?:at|um|for|from|to|by|every|until|till|is|was|are|costs?|under|over|about|how|what|meeting|meet|termin|train|zug)$/iu.test(short[1]) && !/^(?:spent|paid|refund\w*|returned|expense|how|what|i|my|is|did)\b/i.test(short[1])) {
    const amount = short[2].replace(/^(\d+[.,]\d)$/, "$10");
    const maybeDate = /^\d+[.,]\d$/.test(short[2]);
    // "gym 18.30" is a time. "aldi 23,40" and "lidl 8.90" are not.
    const clock = /^(\d{1,2})\.(\d{2})$/.exec(amount);
    const couldBeTime = clock && Number(clock[1]) < 24 && Number(clock[2]) < 60;
    if ((!couldBeTime && !maybeDate) || ["Groceries", "Dining"].includes(suggestCategory(short[1], "expense", {}).category)) return `spent ${/^\d+[.,]\d{2}$/.test(amount) ? `${amount} ${hereRegion().currency}` : amount} at ${short[1].trim()}${short[3] ? ` ${short[3]}` : ""}`;
  }

  if (GERMAN_TO_DO.test(text) && !/^(?:ich|wir|kann|soll|muss|wann|wer|wo|was|wie|nicht|remind|erinner)/i.test(text)) return `add ${text}`;
  text = text.replace(/^(?:i )?(?:just )?(?:got|have|received) (?:an? )?(?:job )?interview(?: invitation| invite)? (?:at|from|with) (.+)$/i, "interview with $1");

  // Sleep, as it is typed half awake.
  text = text.replace(/^(?:i )?(slept|went to bed)(?: at)? (\d{1,2}(?:[:.]\d{2})?(?:\s?[ap]m)?),? (?:and |then )?(?:i )?(?:woke(?: up)?|got up)(?: at)? (\d{1,2}(?:[:.]\d{2})?(?:\s?[ap]m)?)$/i, (_, _how, bed: string, wake: string) => `went to bed at ${bed.replace(".", ":")} and woke up at ${wake.replace(".", ":")}`);

  // Birthdays come back every year.
  const birthday = /^(?:add |remember )?(?:happy )?(?:birthday|bday|b-day|geburtstag)(?: reminder)? (?:of|for|von) ([\p{L}' -]{2,40}?)(?: is)? (?:on |am )?(\d.*|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\.? \d.*)$/iu.exec(text) ??
    /^([\p{L}' -]{2,40}?)'?s (?:birthday|bday|b-day)(?: is)? (?:on |am )?(\d.*|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\.? \d.*)$/iu.exec(text);
  if (birthday) return `${birthday[1].trim().replace(/^\p{L}/u, (c) => c.toUpperCase())}'s birthday every year on ${birthday[2]}`;

  text = text
    .replace(/^i (?:can't|won't|didn't|couldn't) (.+?) today$/i, "move $1 to tomorrow")
    .replace(/^(?:i(?:'m| am)|we(?:'re| are)) (?:going|travell?ing|driving|flying) to (.+)$/i, "go to $1")
    .replace(/^((?:i(?:'ve| have)? )?(?:just )?applied (?:to|at|for) .+?),? (?:today|just now|this morning)$/i, "$1");
  return text === before ? input : text;
}

const CLOCK = String.raw`\d{1,2}(?::\d{2})?\s?(?:am|pm|uhr)?`;
const clockWords = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

/** "tomorrow: dentist 9am, gym 6pm, call mom" */
export function dayList(text: string): string[] | null {
  const found = /^((?:on |next )?(?:today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|morgen|heute)) ?: ?(.+)$/i.exec(text.trim());
  const parts = found?.[2].split(/\s*[,;]\s*(?:and |und )?/).filter(Boolean) ?? [];
  return parts.length > 1 && parts.length <= 10 ? parts.map((part) => `${part} ${found![1]}`) : null;
}

/** One reminder has one time; "at 9am and 9pm" therefore becomes two sentences. */
export function severalTimes(text: string): string[] | null {
  const hours = /^(.+?)\s+every\s+(\d|two|three|four|five|six)\s+hours?$/i.exec(text.trim());
  if (hours) {
    const step = ({ two: 2, three: 3, four: 4, five: 5, six: 6 } as Record<string, number>)[hours[2].toLowerCase()] ?? Number(hours[2]);
    if (step < 2) return null;
    const out: string[] = [];
    for (let hour = 9; hour <= 21 && out.length < 7; hour += step) out.push(`${hours[1]} every day at ${clockWords(hour)}`);
    return out.length > 1 ? out : null;
  }
  const found = new RegExp(String.raw`^(.+?)\s+(?:at|um)\s+(${CLOCK}(?:\s*,\s*${CLOCK})*)\s*,?\s*(?:and|&|und)\s*(?:at |um )?(${CLOCK})(\s+(?:every|each|daily|today|tomorrow|jeden|täglich)\b.*)?$`, "i").exec(text.trim());
  if (!found) return null;
  const times = [...found[2].split(/\s*,\s*/), found[3]].map((time) => time.trim());
  const suffix = /(am|pm|uhr)$/i.exec(times.at(-1)!)?.[1];
  const daily = /\b(?:every|each|daily|jeden|täglich)\b/i.test(text) || /\b(?:meds?|medicine|pills?|tablets?|antibiotics?|vitamins?|tabletten?)\b/i.test(text);
  // "at 9 and 10" without any am, pm, colon or Uhr may be something else.
  if ((!daily && !times.some((time) => /[:apu]/i.test(time))) || times.length > 6) return null;
  return times.map((time) => `${found[1]} at ${/[:apu]/i.test(time) || !suffix ? time : `${time} ${suffix}`}${found[4] ?? ""}`);
}

const PRIORITY: Record<string, number> = { urgent: 4, top: 4, high: 3, important: 3, wichtig: 3, normal: 2, medium: 2, low: 1 };

/** Sentences that need an answer of their own. */
export function parseEverydayTalk(text: string, tasks: Task[], find: (tasks: Task[], name: string) => Task[]): ChatAction | null {
  const said = text.trim().replace(/[.!]+$/, "");
  if (/^(?:ok(?:ay)? )?(?:thanks?|thank you|thx|danke)(?: a lot| so much| daybook)?$/i.test(said)) return { type: "clarify", question: "You’re welcome." };
  if (/^(?:never ?mind|forget it|no|nope|nothing|egal|nein)$/i.test(said)) return { type: "clarify", question: "All right, nothing changed." };
  if (/^(?:move|push|cancel|postpone|skip) everything(?: else)?(?: (?:for |to )?(?:today|tomorrow))?$/i.test(said)) return { type: "query-brief", easy: true };
  if (/\b(?:owes me|i owe|schuldet mir)\b/i.test(said)) return { type: "create-note", text: said };
  if (/^(?:i(?:'ve| have)? )?applied (?:to|for) \d+ (?:jobs?|positions?|roles?)$/i.test(said)) return { type: "clarify", question: "Well done! Tell me each one, for example “applied to Siemens for data analyst”, so I can remind you to follow up. Your linked trackers fill in by themselves." };
  if (/^(?:remind me )?when i (?:leave|go out)\b/i.test(said) || /\bwhen i leave (?:home|the house)$/i.test(said)) return { type: "clarify", question: "I notice when you arrive somewhere, not when you leave. Give me a time instead, for example “remind me to take the keys at 15:45”.", offerFallback: said };
  const costs = /^(?:spent |paid )?(.*\d.*?) (?:and|und) (\d.*)$/i.exec(said);
  if (costs && /^(?:spent|paid)\b/i.test(said) && /^\d[\d.,]*\s*(?:€|₹|rs\.?|inr|eur\w*)?\s+(?:at|on|for|in|bei)\s/i.test(costs[2])) return { type: "clarify", question: "I check one expense at a time, so that nothing is booked wrongly. Please send them one after the other." };
  const twoShops = said.match(/\p{L}{2,} \d+[.,]\d{2}(?!\d)/gu);
  if (twoShops && twoShops.length > 1 && /\b(?:and|und)\b|,\s/.test(said) && !/\b(?:at|um|from)\b/i.test(said)) return { type: "clarify", question: "I check one expense at a time, so that nothing is booked wrongly. Please send them one after the other." };
  const sent = /^(?:i(?:'ve| have)? )?(?:just )?applied (?:to|at|bei) ([^,?]{2,80})$/i.exec(said);
  if (sent && !asksForAName(sent[1].trim(), said) && !/\s(?:for|as|als)\s/i.test(sent[1]) && !/^\d+|\b(?:jobs?|positions?|roles?|tomorrow|today|yesterday)\b/i.test(sent[1])) return { type: "update-job", company: sent[1].trim(), stage: "applied" };
  const train = /^(?:next |the next )?(?:train|bus|connection)s? (?:to|for) (.+)$/i.exec(said);
  if (train) return { type: "clarify", question: `Say “when should I leave for ${train[1]} tomorrow at 9?” and I look up the connection and remind you in time.` };
  const woke = /^(?:i )?(?:woke up|got up|was up) at (\d{1,2})(?:[:.](\d{2}))?(?: ?am)?$/i.exec(said);
  if (woke && Number(woke[1]) < 24 && Number(woke[2] ?? 0) < 60) return { type: "check-in", energy: "medium", actualWake: `${woke[1].padStart(2, "0")}:${woke[2] ?? "00"}`, justWokeUp: true, needsTimes: true };
  const note = /^(?:note|notiz|remember that|note to self|merk dir)\s*[:,-]?\s+(?!to\b)(.{2,300})$/i.exec(said);
  if (note && !/^note (?:the|down)\b/i.test(said)) return { type: "create-note", text: note[1].trim() };
  if (/^(?:good|gm|guten?) ?(?:morning|morgen)?(?: daybook)?$/i.test(said) && /m(?:orning|orgen)|^gm/i.test(said)) return { type: "query-brief", hello: "Good morning!" };
  if (/^(?:plan (?:my|the) day|(?:what|how) (?:should|shall|can|do) i (?:do|focus on|spend|start|tackle|prioriti[sz]e|plan)\b.*\b(?:today|day|now)\b.*|what(?:'s| is) (?:(?:my|the) (?:plan|day|agenda|schedule)|important)(?: (?:for )?today)?|my day|was soll ich heute (?:machen|tun))\??$/i.test(said)) return { type: "query-brief" };
  if (/^(?:i(?:'m| am)|i feel|feeling|ich bin|bin)\s+(?:so |very |really |a bit |too |total |sehr )?(?:sick|ill|unwell|tired|exhausted|krank|müde|erschöpft)(?: today| heute)?$/i.test(said)) return { type: "query-brief", easy: true };
  if (/\b(?:who|which|what)\b.*\b(?:compan(?:y|ies)|employers?|applications?|jobs?|firms?)?\b.*\b(?:haven't|hasn't|have not|has not|not|never|didn't)\b.*\b(?:repl(?:y|ied)|answer(?:ed)?|respond(?:ed)?|heard)\b/i.test(said) || /^(?:who|which .+) should i follow up(?: with)?\??$/i.test(said)) return { type: "query-silent" };
  const pick = (name: string, change: Omit<Extract<ChatAction, { type: "change-task" }>, "type" | "taskId">): ChatAction | null => {
    const found = find(tasks, name.trim());
    if (found.length === 0) return null;
    if (found.length === 1) return { type: "change-task", taskId: found[0].id, ...change };
    return { type: "clarify", question: `Which “${name.trim()}” do you mean?`, choices: found.slice(0, 5).map((task) => ({ label: task.title, action: { type: "change-task", taskId: task.id, ...change } })) };
  };
  const rename = /^(?:rename|change the name of) (.+?) (?:to|into|as) (.{2,200})$/i.exec(said);
  if (rename) return pick(rename[1], { title: rename[2].trim() }) ?? { type: "clarify", question: `I couldn’t find an open task named “${rename[1]}”.` };
  const priority = /^(?:make|set|mark) (.+?) (?:to |as |a )?(urgent|top|high|important|normal|medium|low)(?: priority)?$/i.exec(said) ?? /^(.+?) is (urgent|important|wichtig)$/i.exec(said);
  if (priority) {
    const changed = pick(priority[1], { priority: PRIORITY[priority[2].toLowerCase()] });
    if (changed) return changed;
  }
  const takes = /^(.+?) (?:takes|needs|will take|only takes|dauert)(?: about| around| only| etwa)? (\d{1,3}|an?|half an)\s*(m|mins?|minutes?|minuten|h|hrs?|hours?|stunden?)$/i.exec(said);
  if (takes) {
    const amount = /^half/i.test(takes[2]) ? 0.5 : /^an?$/i.test(takes[2]) ? 1 : Number(takes[2]);
    const minutes = Math.round(amount * (/^(?:h|s)/i.test(takes[3]) ? 60 : 1));
    if (minutes >= 1 && minutes <= 720) return pick(takes[1], { minutes });
  }
  return null;
}

/** Swallowing a pill does not take half an hour. */
export function typicalMinutes(title: string): number | undefined {
  if (/^(?:take|nimm)\b.*\b(?:meds?|medicine|medication|pills?|tablets?|vitamins?|antibiotics?|tabletten?|medikamente?)\b/i.test(title) || /^drink (?:some |a glass of )?water\b/i.test(title)) return 5;
  if (/'s birthday$/i.test(title)) return 10;
  return undefined;
}
