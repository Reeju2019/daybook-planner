import { expect, test, type Page } from "@playwright/test";
import { fakePhone } from "./phone-fake.js";

// Found by using Daybook for a day instead of testing its parts. Everything is made up.
test.use({ timezoneId: "Europe/Berlin" });
const tab = (page: Page, name: string) => page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name, exact: true }).click();
const say = async (page: Page, text: string, answer: string | RegExp) => {
  const before = await page.locator(".chat-assistant").count();
  await page.getByLabel("Message Daybook").fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".chat-assistant").nth(before)).toContainText(answer);
};
const open = async (page: Page) => {
  await page.clock.install({ time: new Date("2026-12-24T09:00:00+01:00") });
  await fakePhone(page);
  await page.goto("/");
  await tab(page, "Chat");
};

test("News about an application goes to the company that was just named", async ({ page }) => {
  await open(page);
  await say(page, "they rejected me", "Which company do you mean?");
  await say(page, "I applied to Muster GmbH as data analyst", "Recorded your application");
  await tab(page, "Jobs");
  // Counted at once, not only when the screen's clock moves on.
  await expect(page.getByText("This week: 1 of 5 applications · 1 waiting")).toBeVisible();
  await page.reload();
  await tab(page, "Chat");
  await say(page, "they invited me to an interview on Monday at 10", "Marked Muster GmbH as interview");
  await say(page, "how many applications are open?", "1 open: Muster GmbH (interview)");
  await say(page, "they rejected me", "Marked Muster GmbH as rejected");
  await say(page, "which applications are open?", "None is open");
  await tab(page, "Jobs");
  await expect(page.getByRole("button", { name: /^Edit job/ })).toHaveCount(1);
});

test("The whole list, the reminders, and a class that repeats weeks from now", async ({ page }) => {
  await open(page);
  await say(page, "what's on my list?", "Your list is empty");
  await say(page, "buy milk", "Added “buy milk”");
  await say(page, "remind me to call mum tomorrow at 18:00", "Added “call mum”");
  await say(page, "Yoga every Saturday at 9", "Added “Yoga”");
  await say(page, "what's on my list?", /call mum[\s\S]*Yoga[\s\S]*buy milk/);
  await say(page, "which reminders do I have?", /1\. call mum[\s\S]*2\. Yoga/);
  await expect(page.locator(".chat-assistant").last()).not.toContainText("buy milk");
  await say(page, "move the first one to 19:00", "Moved “call mum” to tomorrow Fri 25 Dec, 19:00");
  await say(page, "what do I have on 9 January?", "09:00–09:30 Yoga");
  await say(page, "am I free on 9 January at 9?", "Busy");
  await say(page, "am I free on 9 January at 11?", "you are free");
});

test("A question about applications is answered and changes none", async ({ page }) => {
  await open(page);
  await say(page, "which companies rejected me?", "No saved application was rejected.");
  await say(page, "I applied to Muster GmbH as data analyst", "Muster GmbH");
  await say(page, "I applied to Beispiel AG as data analyst", "Beispiel AG");
  await say(page, "I applied to Who's Next GmbH as data analyst", "Who's Next GmbH");
  await say(page, "who rejected me?", "No saved application was rejected.");
  await say(page, "who invited me?", "No interview is saved.");
  await say(page, "Who's Next GmbH rejected me", "Who's Next GmbH");
  await say(page, "interview with Beispiel AG on Monday at 10", "Beispiel AG");
  await page.reload();
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await say(page, "which companies rejected me?", "1 rejected you: Who's Next GmbH.");
  await say(page, "who invited me?", "1 invited you: Beispiel AG.");
  await say(page, "which applications are open?", "2 open: ");
});
