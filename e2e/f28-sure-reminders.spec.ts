import { expect, test, type Page } from "@playwright/test";
import { fakePhone } from "./phone-fake.js";

// Everything here is made up. These tests look at the alarms the phone really
// gets, not only at what the chat says.
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString();
const job = (id: string, company: string, more = {}) => ({ id, kind: "career", company, role: "Analyst", stage: "applied", appliedAt: at(1, 9), history: [], ...more });

async function start(page: Page, stores: Record<string, unknown[]> = {}, when = new Date(2026, 11, 23, 11, 42)) {
  await page.clock.setFixedTime(when);
  await page.route(/https:\/\/(?!127)/, (route) => route.fulfill({ status: 404, body: "" }));
  await fakePhone(page);
  await page.goto("/");
  await page.evaluate(async (all) => {
    const db = await new Promise<IDBDatabase>((resolve) => { const open = indexedDB.open("daybook-local"); open.onsuccess = () => resolve(open.result); });
    const tx = db.transaction(["jobs", "tasks"], "readwrite");
    for (const [name, rows] of Object.entries(all)) rows.forEach((row) => tx.objectStore(name).put(row));
    await new Promise((resolve) => { tx.oncomplete = resolve; });
    db.close();
  }, stores);
  await page.reload();
  await page.getByRole("button", { name: "Chat", exact: true }).click();
}
async function say(page: Page, text: string, answer: string | RegExp) {
  await page.getByLabel("Message Daybook").fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".chat-assistant").last()).toContainText(answer);
}
const alarms = (page: Page) => page.evaluate(() =>
  ((window as unknown as { alarms: { title: string; triggerAtMs: number }[] }).alarms ?? []).map((one) => {
    const d = new Date(one.triggerAtMs);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")} ${one.title}`;
  }));
const read = (page: Page, store: string) => page.evaluate(async (name) => {
  const db = await new Promise<IDBDatabase>((resolve) => { const open = indexedDB.open("daybook-local"); open.onsuccess = () => resolve(open.result); });
  const rows = await new Promise<Record<string, unknown>[]>((resolve) => { const all = db.transaction(name).objectStore(name).getAll(); all.onsuccess = () => resolve(all.result); });
  db.close();
  return rows;
}, store);

test.describe("Calendar dates in chat", () => {
  test.use({ timezoneId: "Europe/Berlin" });

  test("asks about a missing leap day and saves the fortnight and book dates across reload", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-29T10:00:00+01:00"));
    await page.goto("/");
    await page.getByRole("button", { name: "Chat", exact: true }).click();

    await say(page, "meeting on 29 February at 10", /29 February.*does not exist/);
    await say(page, "dentist in a fortnight at 9", /dentist.*09:00/i);
    await say(page, "read The Hunt for Red October tomorrow at 9", /Red October.*09:00/);

    const events = [{ title: "dentist", start: "2027-01-12T08:00:00.000Z" }];
    const tasks = [{ title: "read The Hunt for Red October", fixedStart: "2026-12-30T08:00:00.000Z" }];
    await expect.poll(() => read(page, "events")).toMatchObject(events);
    await expect.poll(() => read(page, "tasks")).toMatchObject(tasks);
    await page.reload();
    await page.getByRole("button", { name: "Chat", exact: true }).click();
    expect(await read(page, "events")).toMatchObject(events);
    expect(await read(page, "tasks")).toMatchObject(tasks);
  });
});

test("Appointments and interviews ring, also after a move and an undo", async ({ page }) => {
  await start(page, { jobs: [job("o", "Mira")] });
  await say(page, "dentist tomorrow at 14:00", "It rings 1 hour before and when it starts");
  await expect.poll(() => alarms(page)).toEqual(["12/24 13:00 In 1 hour: dentist", "12/24 14:00 Now: dentist"]);
  await page.getByRole("button", { name: "Undo" }).last().click();
  await expect.poll(() => alarms(page)).toEqual([]);
  await say(page, "interview with Mira on 28 dec at 14:00", "the evening before, 2 hours before");
  await expect.poll(() => alarms(page)).toEqual(["12/27 18:00 Tomorrow 14:00: Interview · Mira", "12/28 12:00 In 2 hours: Interview · Mira", "12/28 14:00 Now: Interview · Mira"]);
  await say(page, "move the interview with Mira to 29 dec at 10:00", "replaced the old time");
  await expect.poll(async () => (await read(page, "events")).map((one) => one.start)).toEqual([at(29, 10)]);
  expect(await read(page, "tasks")).toHaveLength(1);
  expect((await alarms(page)).at(-1)).toBe("12/29 10:00 Now: Interview · Mira");
  await page.getByRole("button", { name: "Undo" }).last().click();
  await expect.poll(async () => (await read(page, "events")).map((one) => one.start)).toEqual([at(28, 14)]);
  expect((await read(page, "jobs"))[0].interviewAt).toBe(at(28, 14));
  expect(await read(page, "tasks")).toHaveLength(1);
});

test("Every “remind me” ends with an alarm or a question", async ({ page }) => {
  await start(page);
  await say(page, "remind me to call the bank tomorrow", "09:00");
  await expect.poll(() => alarms(page)).toContain("12/24 09:00 call the bank");
  await say(page, "remind me to charge my watch", "When should I remind you");
  await page.getByRole("button", { name: "Today at 19:00" }).click();
  await expect.poll(() => alarms(page)).toContain("12/23 19:00 charge my watch");
  await say(page, "take tablet every day at 8 and 20", "take tablet");
  await expect.poll(() => alarms(page)).toEqual(expect.arrayContaining(["12/23 20:00 take tablet", "12/24 08:00 take tablet", "12/24 20:00 take tablet"]));
  await say(page, "remind me every day until 25 dec at 10 to take antibiotics", "take antibiotics");
  await expect.poll(async () => (await alarms(page)).filter((one) => one.endsWith("take antibiotics") && !one.includes("In 2"))).toEqual(["12/24 10:00 take antibiotics", "12/25 10:00 take antibiotics"]);
});

test("News is never booked on a company with a similar name", async ({ page }) => {
  await start(page, { jobs: [job("b", "Lorenzen Klinik"), job("s", "Lumient"), job("k", "Mira Bock")] });
  await say(page, "Mira rejected me", "Which one do you mean?");
  await page.getByRole("button", { name: "A new one: Mira" }).click();
  await say(page, "rejected by ENZ", "didn’t have ENZ saved");
  const jobs = await read(page, "jobs");
  expect(jobs.filter((one) => ["b", "s", "k"].includes(one.id as string)).map((one) => one.stage)).toEqual(["applied", "applied", "applied"]);
  expect(jobs).toHaveLength(5);
});

test("On the road there is no homework", async ({ page }) => {
  await start(page, {
    jobs: [job("r", "Beispiel AG", { stage: "ready", deadline: "2026-12-30" })],
    tasks: [{ id: "go", kind: "task", title: "Leave for Teststadt", minutes: 30, priority: 2, dependsOn: [], done: false, createdAt: at(20, 9), fixedStart: at(23, 16), fixedEnd: at(23, 16, 30), locked: true }],
  }, new Date(2026, 11, 23, 17, 0));
  await say(page, "what should i do today", "Nothing more is planned today");
  await expect(page.getByRole("log")).not.toContainText("Apply");
});
