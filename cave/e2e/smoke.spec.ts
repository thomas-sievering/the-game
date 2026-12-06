import { type Page, expect, test } from "@playwright/test";

type Unit = {
  id: number;
  owner: number;
  type: string;
  x: number;
  y: number;
  sx: number;
  sy: number;
  hp: number;
  order: string;
  carry: number;
};
type Building = { id: number; owner: number; type: string; x: number; y: number; started: boolean; complete: boolean; queue: string[] };
type Cave = {
  phase: string | null;
  side: number;
  winner: number;
  spectating: boolean;
  watch: number;
  visibleUnits: () => { id: number; owner: number }[];
  player: () => { ore: number; crystal: number; supply: number; supplyMax: number; marks: number[]; ack: number } | null;
  units: () => Unit[];
  buildings: () => Building[];
  cell: (x: number, y: number) => number;
  selected: () => number[];
  toScreen: (x: number, y: number, center?: boolean) => { x: number; y: number };
  center: (x: number, y: number) => void;
};

const shots = (name: string) => `${process.env.SCREENSHOT_DIR ?? "artifacts/e2e"}/${name}.png`;
const cave = <T>(page: Page, fn: (c: Cave, arg: any) => T, arg?: unknown) =>
  page.evaluate(`(${fn.toString()})(window.__cave, ${JSON.stringify(arg ?? null)})`) as Promise<T>;
const mine = (page: Page) => cave(page, (c) => c.units().filter((u) => u.owner === c.side));
const hallOf = async (page: Page) => (await cave(page, (c) => c.buildings())).find((b) => b.type === "hall" && b.owner === (0 as number))!;
const ORE = 4;
const DIRT = 1;
const ROCK = 2;

async function screen(page: Page, x: number, y: number, center = false) {
  return cave(page, (c, p) => c.toScreen(p.x, p.y, p.center), { x, y, center });
}

/** Drags a selection box around every own unit. */
async function boxSelectAll(page: Page) {
  const units = await mine(page);
  const pts = await Promise.all(units.map((u) => screen(page, u.x, u.y)));
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  await page.mouse.move(Math.min(...xs) - 25, Math.min(...ys) - 25);
  await page.mouse.down();
  await page.mouse.move(Math.max(...xs) + 25, Math.max(...ys) + 25, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await cave(page, (c) => c.selected())).length).toBe(units.length);
}

/** The ore cell closest to the player's hall. */
async function nearestOre(page: Page) {
  return cave(
    page,
    (c, ore) => {
      const hall = c.buildings().find((b) => b.type === "hall" && b.owner === c.side)!;
      let best = { x: 0, y: 0, d: Infinity };
      for (let y = 0; y < 48; y++) {
        for (let x = 0; x < 72; x++) {
          const d = Math.hypot(x - hall.x - 1, y - hall.y - 1);
          if (c.cell(x, y) === ore && d < best.d) best = { x, y, d };
        }
      }
      return best;
    },
    ORE,
  );
}

async function startMatch(page: Page, name: string, url = "/") {
  await page.goto(url);
  await page.fill("#name", name);
  await page.click("#create");
  await expect(page.locator("#lobby-code")).toHaveText(/^[A-Z]{4}$/);
}

test("two players mine, train, build, dig and one gives up", async ({ browser }) => {
  const alice = await (await browser.newContext()).newPage();
  const bob = await (await browser.newContext()).newPage();
  const errors: string[] = [];
  for (const page of [alice, bob]) page.on("pageerror", (e) => errors.push(String(e)));

  await startMatch(alice, "Alice");
  const code = await alice.locator("#lobby-code").innerText();
  await bob.goto("/");
  await bob.fill("#name", "Bob");
  await bob.fill("#code", code);
  await bob.click("#join");
  await expect(alice.locator("#lobby-players li")).toHaveCount(2);
  await alice.screenshot({ path: shots("1-lobby") });
  await alice.click("#start");
  for (const page of [alice, bob]) await expect.poll(async () => (await mine(page)).length).toBe(6);
  expect(await cave(alice, (c) => c.side)).toBe(0);
  expect(await cave(bob, (c) => c.side)).toBe(1);

  // Both put every miner on ore with a box select and a right click.
  for (const page of [alice, bob]) {
    await boxSelectAll(page);
    const ore = await nearestOre(page);
    const p = await screen(page, ore.x + 0.5, ore.y + 0.5);
    await page.mouse.click(p.x, p.y, { button: "right" });
  }
  await alice.waitForTimeout(400);
  await alice.screenshot({ path: shots("2-mining") });
  for (const page of [alice, bob]) {
    await expect.poll(async () => (await cave(page, (c) => c.player()))!.ore, { timeout: 30_000 }).toBeGreaterThan(150);
  }

  // Control group 1 holds the miners.
  await alice.keyboard.press("Control+1");

  // Alice trains a miner: the cost leaves her ore counter at once, before the server answers.
  const hall = await hallOf(alice);
  const hp = await screen(alice, hall.x + 1.5, hall.y + 1.5);
  await alice.mouse.click(hp.x, hp.y);
  await expect(alice.locator("#info .title")).toHaveText("Hall");
  const oreBefore = Number(await alice.locator("#res-ore span").innerText());
  await alice.keyboard.press("KeyQ"); // grid hotkey: top-left button, Train miner
  await expect.poll(async () => Number(await alice.locator("#res-ore span").innerText())).toBeLessThanOrEqual(oreBefore - 50 + 10);
  await expect
    .poll(async () => (await cave(alice, (c) => c.buildings())).find((b) => b.type === "hall" && b.owner === 0)!.queue)
    .toEqual(["worker"]);
  await expect(alice.locator("#info .slot[data-index]")).toHaveCount(1);
  await alice.screenshot({ path: shots("3-training") });

  // Back to the miners with 1; one of them builds a hut with the grid keys (Build bottom left, Hut second) and a click.
  await alice.keyboard.press("1");
  await expect.poll(async () => (await cave(alice, (c) => c.selected())).length).toBe(6);
  await expect.poll(async () => (await cave(alice, (c) => c.player()))!.ore, { timeout: 30_000 }).toBeGreaterThanOrEqual(100);
  await alice.keyboard.press("KeyZ"); // bottom-left: Build
  await alice.keyboard.press("KeyW"); // second button: Hut
  const spot = { x: hall.x + 5, y: hall.y + 2 };
  const sp = await screen(alice, spot.x + 1, spot.y + 1);
  await alice.mouse.move(sp.x, sp.y);
  await alice.screenshot({ path: shots("4-placing") });
  await alice.mouse.click(sp.x, sp.y);
  await expect
    .poll(async () => (await cave(alice, (c) => c.buildings())).some((b) => b.type === "hut" && b.owner === 0), { timeout: 10_000 })
    .toBe(true);

  // Alice digs: Dig, then drag over rock next to her chamber.
  await alice.keyboard.press("1");
  const rock = await cave(
    alice,
    (c, kinds) => {
      const hall = c.buildings().find((b) => b.type === "hall" && b.owner === c.side)!;
      for (let x = hall.x + 4; x < 40; x++) if (kinds.includes(c.cell(x, hall.y + 1))) return { x, y: hall.y + 1 };
      return null;
    },
    [DIRT, ROCK],
  );
  expect(rock).not.toBeNull();
  await alice.keyboard.press("KeyF"); // Dig
  const a = await screen(alice, rock!.x + 0.5, rock!.y - 0.5);
  const b = await screen(alice, rock!.x + 3.5, rock!.y + 1.5);
  await alice.mouse.move(a.x, a.y);
  await alice.mouse.down();
  await alice.mouse.move(b.x, b.y, { steps: 6 });
  await alice.mouse.up();
  await expect.poll(async () => (await cave(alice, (c) => c.player()))!.marks.length).toBeGreaterThan(0);
  await expect.poll(async () => (await mine(alice)).some((u) => u.order === "marks")).toBe(true);
  await alice.waitForTimeout(800);
  await alice.screenshot({ path: shots("5-digging") });
  await expect.poll(async () => cave(alice, (c, p) => c.cell(p.x, p.y), rock), { timeout: 30_000 }).toBe(0);

  // Bob's view: he can't see Alice's base through the rock.
  await bob.screenshot({ path: shots("6-bob") });

  // Bob gives up; both see the result.
  await bob.click("#concede");
  await bob.click("#concede");
  for (const page of [alice, bob]) await expect(page.locator("#result")).toBeVisible();
  await expect(alice.locator("#result h2")).toHaveText("Victory");
  await expect(bob.locator("#result h2")).toHaveText("Defeat");
  await alice.screenshot({ path: shots("7-result") });
  expect(errors).toEqual([]);
});

test("units react at once even when the server is slow", async ({ page }) => {
  test.skip(!!process.env.BASE_URL, "Simulated lag only exists on development servers");
  // Long enough that even a slow CI browser (a few frames a second) draws the unit moving before the server answers.
  const LAG = 800;
  await startMatch(page, "Laggy", `/?lag=${LAG}`);
  await page.click("#add-bot");
  await page.click("#start");
  await expect.poll(async () => (await mine(page)).length).toBe(6);
  const worker = (await mine(page))[0];
  const p = await screen(page, worker.x, worker.y);
  await page.mouse.click(p.x, p.y);
  // Open floor in the starting chamber, towards the middle of the map.
  const hall = await hallOf(page);
  const target = { x: hall.x + 6, y: hall.y + 6 };
  const t = await screen(page, target.x, target.y);

  // Record where the unit is drawn every frame for four and a half seconds after the right click.
  const trace = page.evaluate(
    (id) =>
      new Promise<{ t: number; x: number; y: number; ack: number }[]>((resolve) => {
        const out: { t: number; x: number; y: number; ack: number }[] = [];
        const start = performance.now();
        const tick = () => {
          const c = (window as any).__cave;
          const u = c.units().find((u: Unit) => u.id === id);
          out.push({ t: performance.now() - start, x: u.x, y: u.y, ack: c.player().ack });
          if (performance.now() - start < 5500) requestAnimationFrame(tick);
          else resolve(out);
        };
        requestAnimationFrame(tick);
      }),
    worker.id,
  );
  await page.mouse.click(t.x, t.y, { button: "right" });
  const frames = await trace;
  const clickAt = frames.findIndex((f, i) => i > 0 && Math.hypot(f.x - frames[0].x, f.y - frames[0].y) > 0.05);
  const ackAt = frames.findIndex((f) => f.ack > 0);
  expect(clickAt, "the unit starts moving").toBeGreaterThan(0);
  expect(ackAt, "the server answers").toBeGreaterThan(0);
  // It moves visibly well before the server has even received the order.
  expect(frames[ackAt].t - frames[clickAt].t).toBeGreaterThan(LAG * 0.4);
  // No snapping back when the server catches up: no frame jumps more than a fraction of a cell.
  // Between two frames the unit may cover what its speed allows in that time, plus a small correction.
  let worst = 0;
  for (let i = 1; i < frames.length; i++) {
    const step = Math.hypot(frames[i].x - frames[i - 1].x, frames[i].y - frames[i - 1].y);
    const allowed = (3.2 * (frames[i].t - frames[i - 1].t)) / 1000;
    worst = Math.max(worst, step - allowed);
  }
  expect(worst).toBeLessThan(0.25);
  const end = frames[frames.length - 1];
  expect(Math.hypot(end.x - target.x, end.y - target.y)).toBeLessThan(1.5);
});

test("spectators watch a bot match with full or per-player vision", async ({ browser }) => {
  const host = await (await browser.newContext()).newPage();
  const friend = await (await browser.newContext()).newPage();
  const errors: string[] = [];
  for (const page of [host, friend]) page.on("pageerror", (e) => errors.push(String(e)));

  // The host moves to the spectators and fills both seats with bots.
  await startMatch(host, "Host");
  await host.locator('#lobby-players button[data-spectate="true"]').click();
  await expect(host.locator("#lobby-spectators li")).toHaveCount(1);
  await host.click("#add-bot");
  await expect(host.locator("#lobby-players li")).toHaveCount(1);
  await host.click("#add-bot");
  await expect(host.locator("#lobby-players li")).toHaveCount(2);
  await host.screenshot({ path: shots("8-spectator-lobby") });
  await host.click("#start");
  await expect.poll(() => cave(host, (c) => c.units().length)).toBe(12);
  expect(await cave(host, (c) => c.spectating)).toBe(true);

  // A friend joins the running match by code and spectates too.
  const code = await cave(host, () => (document.querySelector("#lobby-code") as HTMLElement).textContent);
  await friend.goto("/");
  await friend.fill("#name", "Friend");
  await friend.fill("#code", code!);
  await friend.click("#join");
  await expect.poll(() => cave(friend, (c) => c.spectating)).toBe(true);
  await expect.poll(() => cave(friend, (c) => c.units().length)).toBe(12);

  // Everything is visible by default, with both players in the observer bar and no command card.
  await expect(host.locator(".obs")).toHaveCount(2);
  await expect(host.locator("#card .cmd")).toHaveCount(0);
  await expect.poll(async () => new Set((await cave(host, (c) => c.visibleUnits())).map((u) => u.owner)).size).toBe(2);

  // Through one bot's eyes, the other base is hidden by fog.
  await host.keyboard.press("1");
  await expect.poll(() => cave(host, (c) => c.watch)).toBe(0);
  await expect.poll(async () => (await cave(host, (c) => c.visibleUnits())).every((u) => u.owner === 0)).toBe(true);
  await host.locator('#watch button[data-watch="1"]').click();
  await expect.poll(async () => (await cave(host, (c) => c.visibleUnits())).every((u) => u.owner === 1)).toBe(true);
  await host.keyboard.press("0");
  await expect.poll(() => cave(host, (c) => c.watch)).toBe(-1);

  // Clicking a building shows its details (a building, because miners walk off before a slow CI browser clicks).
  const hall = (await cave(host, (c) => c.buildings())).find((b) => b.type === "hall" && b.owner === 1)!;
  const p = await screen(host, hall.x + 1.5, hall.y + 1.5, true);
  await host.mouse.click(p.x, p.y);
  await expect(host.locator("#info .title")).toHaveText("Hall");
  await host.waitForTimeout(15_000);
  await host.screenshot({ path: shots("9-spectating") });
  await friend.screenshot({ path: shots("9b-spectating-friend") });
  expect(errors).toEqual([]);
});
