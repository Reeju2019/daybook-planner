import { expect, test, type Page } from "@playwright/test";
import { fakePhone } from "./phone-fake.js";

// Everything here is made up. No AI is installed: the chat has to follow by itself.
test.use({ timezoneId: "Europe/Berlin" });
const say = async (page: Page, text: string, answer: string | RegExp) => {
  const before = await page.locator(".chat-assistant").count();
  await page.getByLabel("Message Daybook").fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".chat-assistant").nth(before)).toContainText(answer);
};
const open = async (page: Page) => {
  await page.clock.setFixedTime(new Date("2026-12-24T09:00:00+01:00"));
  await fakePhone(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
};

test("An appointment can be talked about without its name, also after closing Daybook", async ({ page }) => {
  await open(page);
  await say(page, "Dentist tomorrow at 10", "10:00–11:00");
  await say(page, "no, make it 11", "Moved “Dentist” to tomorrow Fri 25 Dec, 11:00–12:00");
  await say(page, "actually on Monday", "Mon 28 Dec, 11:00–12:00");
  await page.reload();
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await say(page, "what time was that again?", "Mon 28 Dec, 11:00–12:00");
  await say(page, "remind me 2 hours before", "2 hours before “Dentist”: Mon 28 Dec, 09:00");
  await say(page, "an hour later", "12:00–13:00");
  await say(page, "undo", "Undone");
  await say(page, "when is it?", "11:00–12:00");
  await say(page, "it is in Musterstadt", "Noted the place of “Dentist”: Musterstadt");
  await say(page, "where is it?", "“Dentist”: Musterstadt");
  await say(page, "cancel it", "Cancelled “Dentist”");
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(page.getByRole("main")).not.toContainText("Dentist");
});

test("The extra reminder reaches the phone and moves with the appointment", async ({ page }) => {
  await open(page);
  await say(page, "Dentist tomorrow at 10", "10:00");
  await say(page, "remind me 3 hours before", "07:00");
  await say(page, "make it 12", "12:00–13:00");
  await expect.poll(() => page.evaluate(() => JSON.stringify((window as unknown as { alarms?: unknown }).alarms ?? []))).toContain("In 3 hours: Dentist");
});

test("A shopping task grows, gets a time and is ticked off", async ({ page }) => {
  await open(page);
  await say(page, "buy milk", "Added “buy milk”");
  await say(page, "also eggs", "buy milk and eggs");
  await say(page, "tomorrow at 6pm", "tomorrow Fri 25 Dec, 18:00. I’ll remind you.");
  await say(page, "make it 10 minutes", "now takes 10 minutes");
  await say(page, "done", "Completed “buy milk and eggs”");
});

test("Lists, other days and questions back", async ({ page }) => {
  await open(page);
  await say(page, "Dentist tomorrow at 10", "Added");
  await say(page, "Call mum tomorrow at 18:00", "Added");
  await say(page, "what do I have tomorrow?", "Dentist · 18:00–18:30 Call mum");
  await say(page, "move the second one to 19:00", "Moved “Call mum”");
  await say(page, "and on Saturday?", "Nothing planned for Saturday 26 Dec yet.");
  await say(page, "and tomorrow?", "19:00");
  await say(page, "move it to 12:00", "Which one do you mean?");
  await say(page, "the first one", "Moved “Dentist” to tomorrow Fri 25 Dec, 12:00–13:00");
  await say(page, "remind me to call the bank", "When should I remind you");
  await say(page, "tomorrow at 9", "“call the bank”, tomorrow Fri 25 Dec, 09:00");
  await say(page, "every day", "repeats daily");
});

test("An open expense is corrected in words and saved only after your yes", async ({ page }) => {
  await open(page);
  await say(page, "spent 12 euro at Musterladen", "Check this expense");
  await say(page, "no, it was 14.50", "€14.50 at Musterladen");
  await page.reload();
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await say(page, "it was yesterday", "€14.50 at Musterladen, Wed 23 Dec");
  await expect(page.getByLabel("Chat expense amount")).toHaveValue("14.50");
  await say(page, "yes", "Saved expense €14.50 at Musterladen");
  await say(page, "how much did I spend yesterday?", "€14.50");
  await say(page, "and last month?", "no spending saved for last month");
});

test("With nothing to point at it asks, and saves nothing", async ({ page }) => {
  await open(page);
  for (const text of ["move it to 11", "where is it?", "cancel it", "remind me 2 hours before"]) await say(page, text, "Say its name");
  await say(page, "ok", "All right");
  await say(page, "never mind", "Okay");
  // A new request stays a new request, also right after another one.
  await say(page, "Dentist tomorrow at 10", "Added event “Dentist”");
  await say(page, "Lunch with Asha on Monday at 12", "Added event");
  await say(page, "what do I have tomorrow?", "For tomorrow: 10:00–11:00 Dentist.");
});

test("undoing a saved expense keeps the preceding job application", async ({ page }) => {
  await open(page);
  await say(page, "I applied to Muster GmbH as data analyst", "Recorded your application to Muster GmbH");
  await say(page, "spent 5 at Aldi", "Check this expense");
  await say(page, "yes", "Saved expense €5.00 at Aldi");
  await say(page, "undo", "Undid expense €5.00 at Aldi");
  await say(page, "how much did I spend today?", "I have no spending saved for today");
  await say(page, "which applications are open?", "Muster GmbH");
});

test("undo stops at a saved expense from an older chat", async ({ page }) => {
  await open(page);
  await say(page, "I applied to Muster GmbH as data analyst", "Recorded your application to Muster GmbH");
  await say(page, "spent 5 at Aldi", "Check this expense");
  await say(page, "yes", "Saved expense €5.00 at Aldi");
  await page.evaluate(() => {
    const key = "daybook.chat-history.v1";
    const history = JSON.parse(localStorage.getItem(key)!);
    delete history.at(-1).undo;
    localStorage.setItem(key, JSON.stringify(history));
  });
  await page.reload();
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await say(page, "undo", "I cannot undo this older entry here");
  await say(page, "how much did I spend today?", "You spent €5.00 today");
  await say(page, "which applications are open?", "Muster GmbH");
});
