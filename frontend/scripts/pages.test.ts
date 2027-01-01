// The pages in a real browser (Chrome), as a visitor gets them. `npm run test:pages` needs the site running:
//   npx next build && npx next start      then, in a second terminal, npm run test:pages
//   BASE_URL=https://www.alucard.finance npm run test:pages      the live site, with its real wallet check too
// The wallet check's answers are made up here, except in the last test: slow, missing and failing ones on purpose.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { type Browser, type Page, chromium } from "playwright-core";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const LIVE = BASE.startsWith("https://");
const WALLET = `0x${"1".repeat(40)}`;
const PAGES = ["/", "/wallet", "/pool", "/pool/new", "/keeper", "/docs", "/list"];

let browser: Browser;
before(async () => {
  browser = await chromium.launch({ channel: "chrome" });
});
after(() => browser.close());

async function open(path: string, width = 1280, prepare?: (p: Page) => Promise<unknown>) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await prepare?.(page);
  const answer = await page.goto(BASE + path);
  return { page, errors, status: answer!.status() };
}

for (const width of [1280, 390])
  test(`every page opens, ${width} px wide`, async () => {
    await Promise.all(
      PAGES.map(async (path) => {
        const { page, errors, status } = await open(path, width);
        assert.equal(status, 200, path);
        await page.locator("h1").first().waitFor();
        await page.waitForTimeout(1500); // what comes after the first paint
        assert.deepEqual(errors, [], path);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(over <= 0, `${path} is ${over} px too wide`);
        await page.close();
      }),
    );
  });

// ------------------------------------------------------------------ the home page and the bar

test("home: one hard scroll goes to the plan, not past it", async () => {
  const { page } = await open("/");
  // until the page's script runs (it sizes the canvas), the page scrolls as any other
  await page.waitForFunction(() => document.querySelector<HTMLCanvasElement>("canvas.lo-sky")!.width !== 300);
  await page.waitForTimeout(500);
  await page.mouse.move(300, 500);
  for (let i = 0; i < 20; i++) await page.mouse.wheel(0, 240);
  await page.locator('.lo-pin[data-act="plan"]').waitFor();
  await page.waitForTimeout(1500);
  const top = await page.evaluate(() => document.querySelector(".lo-pin")!.getBoundingClientRect().top);
  assert.ok(Math.abs(top) < 2, `the plan is ${top} px off`);
  await page.getByRole("button", { name: /^Stop loss/ }).waitFor();
  await page.close();
});

for (const width of [1280, 390])
  test(`the bar does not move from page to page, ${width} px wide`, async () => {
    const { page } = await open("/", width);
    const places = () =>
      page.evaluate(() => [...document.querySelectorAll("header a, header button")].map((e) => Math.round(e.getBoundingClientRect().left)).join(" ") + ` top ${Math.round(document.querySelector("header")!.getBoundingClientRect().top)}`);
    const home = await places();
    for (const [name, path] of [["Check", "/wallet"], ["Pool", "/pool"], ["Docs", "/docs"]]) {
      await page.locator("header nav").getByText(name, { exact: true }).click();
      await page.waitForURL(`**${path}`);
      assert.equal(await places(), home, path);
    }
    await page.close();
  });

test("the wallet box connects when it is empty, and checks what is pasted", async () => {
  const { page } = await open("/");
  const button = page.locator(".lo-check button").first();
  assert.match(await button.innerText(), /Connect wallet/);
  await page.fill("#wallet", WALLET);
  assert.match(await button.innerText(), /Check wallet/);
  await button.click();
  await page.waitForURL(`**/wallet/${WALLET}`);
  await page.close();
});

// ------------------------------------------------------------------ the wallet check, with made-up answers

const position = (id: number, why: string | null = null) => ({
  v: 3, id: String(id), block: 100 + id, until: null, opened: 1.75e9 + id, open: false, symbols: ["USDC", "WETH"], decimals: [6, 18],
  baseIs0: false, fee: 500, spacing: 10, ticks: [193000, 197000], tick: 195000, dollars: true, why,
});
/** A replay in which the best plan gained `gain` dollars; null: no plan did better. */
const replay = (gain: number | null) => ({
  opened: 1.75e9, ended: 1.76e9, open: false, days: 100, paidIn: 1000, fees: 20, real: 5, inRange: 0.6, hold: 3, entryPrice: 3000, endPrice: 2900,
  gains: Array.from({ length: 12 }, (_, i) => (i === 2 && gain !== null ? gain : -1)), best: gain === null ? null : 2, feeCheck: 1, rough: false,
  replayFees: 20, noise: 0.1, rows: 900, everySec: 900, chart: { t: [1, 2, 3], price: [1, 2, 3], plan: [1, 2, 3], was: [1, 2, 2] }, range: [2000, 3500], events: [],
});
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Service = { lists: Record<string, ReturnType<typeof position>[] | null>; replays: Record<string, ReturnType<typeof replay>>; slow?: Record<string, number> };
const service = (s: Service) => (page: Page) =>
  page.route("**/api/wallet**", async (route) => {
    const request = route.request();
    const net = new URL(request.url()).searchParams.get("net");
    const key = request.method() === "GET" ? net! : String(request.postDataJSON().id);
    await wait(s.slow?.[key] ?? 100);
    const list = net ? s.lists[net] : undefined;
    const json = net ? list && { positions: list, more: false } : s.replays[key];
    await (json ? route.fulfill({ json }) : route.fulfill({ status: 503, json: { error: "The node did not answer." } }));
  });
/** Everything the summary said until it stopped working. */
async function summary(page: Page) {
  const card = page.locator("section.card").first();
  const said: string[] = [];
  for (const end = Date.now() + 25_000; Date.now() < end; await wait(60)) {
    const [text, busy] = await card.evaluate((e) => [(e as HTMLElement).innerText, e.ariaBusy], null, { timeout: 200 }).catch(() => ["", null]);
    if (text && text !== said.at(-1)) said.push(text);
    if (text && busy === "false") return said;
  }
  throw new Error(`still working: ${said.at(-1)}`);
}

test("wallet check: no result before every position is checked", async () => {
  const { page } = await open(`/wallet/${WALLET}`, 1280, service({
    lists: { ethereum: [position(1), position(2), position(3)], base: [position(4)], arbitrum: [] },
    replays: { 1: replay(null), 2: replay(32), 3: replay(null), 4: replay(5) },
    slow: { base: 1500, arbitrum: 2000, 3: 200, 2: 2600, 1: 1200, 4: 2800 },
  }));
  const said = await summary(page);
  for (const early of said.slice(0, -1)) {
    assert.doesNotMatch(early, /did better|Finished|Nothing to compare/);
    if (/\$/.test(early)) assert.match(early, /So far/);
  }
  assert.match(said.at(-1)!, /Finished[^]*\+\$37/);
  await page.close();
});

test("wallet check: a network that fails is named, and can be asked again", async () => {
  const answers: Service = { lists: { ethereum: [position(1)], base: null, arbitrum: [] }, replays: { 1: replay(null), 9: replay(7) } };
  const { page } = await open(`/wallet/${WALLET}`, 390, service(answers));
  assert.match((await summary(page)).at(-1)!, /Finished, without Base/);
  answers.lists.base = [position(9)];
  await page.getByRole("button", { name: "Try again" }).click();
  await page.getByText("+$7", { exact: true }).first().waitFor();
  assert.doesNotMatch((await summary(page)).at(-1)!, /without/);
  await page.close();
});

test("wallet check: nothing to compare, and no positions", async () => {
  const none = await open(`/wallet/${WALLET}`, 1280, service({ lists: { ethereum: [], base: [], arbitrum: [] }, replays: {} }));
  await none.page.getByText("No Uniswap v3 or v4 positions here").waitFor();
  const skipped = await open(`/wallet/${WALLET}`, 1280, service({ lists: { ethereum: [position(1, "it was open for less than an hour")], base: [], arbitrum: [] }, replays: {} }));
  assert.match((await summary(skipped.page)).at(-1)!, /Nothing to compare/);
  await Promise.all([none.page.close(), skipped.page.close()]);
});

test("a position that cannot be read is not called closed", async () => {
  const { page } = await open("/pool/43489", 1280, (p) =>
    p.route("**/*", (r) => (r.request().method() === "POST" && /"jsonrpc"/.test(r.request().postData() ?? "") ? r.abort() : r.continue())),
  );
  await page.getByRole("button", { name: "Try again" }).waitFor({ timeout: 40_000 });
  const text = await page.locator("main").first().innerText();
  assert.match(text, /could not be read/);
  assert.doesNotMatch(text, /This position is closed/);
  await page.close();
});

test("the live services answer", { skip: !LIVE && "only on the live site" }, async () => {
  const backtest = await fetch(`${BASE}/api/backtest`).then((r) => r.json());
  assert.equal(backtest.ok, true);
  // a closed position: its result never changes
  const { page } = await open("/wallet/ethereum-v3-1260535");
  await page
    .getByText("−$181,880")
    .first()
    .waitFor({ timeout: 120_000 })
    .catch(async () => assert.fail(`no result: ${(await page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 250)}`));
  const pool = await open("/pool");
  await pool.page.getByRole("button", { name: "Connect wallet" }).waitFor();
  await Promise.all([page.close(), pool.page.close()]);
});
