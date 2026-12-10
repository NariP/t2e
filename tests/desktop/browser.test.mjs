import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";
import { build } from "vite";
import { installHostDouble, launchServer } from "../browser/app-server.mjs";
import { artifactJourney } from "../browser/artifacts.mjs";
import { onboardingJourney } from "../browser/onboarding.mjs";
import { organizationJourney } from "../browser/organizations.mjs";
import { storageJourney } from "../browser/storage.mjs";
import { buildFixtureBinary } from "./fixture-host.mjs";

test("installed desktop journeys in isolated browser profiles", async (t) => {
  process.env.T2E_ARTIFACT_FIXTURE = buildFixtureBinary("artifact_fixture");
  const dir = await mkdtemp(join(tmpdir(), "t2e-journey-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await build({ build: { outDir: dir, emptyOutDir: true }, logLevel: "error" });
  const { server, origin } = await launchServer(dir);
  t.after(() => new Promise((done) => server.close(done)));
  const browser = await chromium.launch({
    ...(process.env.T2E_BROWSER_EXECUTABLE
      ? { executablePath: process.env.T2E_BROWSER_EXECUTABLE }
      : { channel: "chrome" }),
    args: ["--disable-background-networking", "--disable-component-update", "--disable-sync"],
  });
  t.after(() => browser.close());
  const journeys = [
    ["artifact creation, install and export", artifactJourney],
    ["storage maintenance", storageJourney],
    ["first connection, language and browser pairing", onboardingJourney],
    [
      "organizations and scoped accounts",
      async (page, url) => {
        await page.goto(url);
        await organizationJourney(page);
      },
    ],
  ];
  for (const [name, visit] of journeys) {
    await t.test(name, async () => {
      const errors = [];
      const context = await browser.newContext({ serviceWorkers: "block" });
      try {
        await context.route("**/*", async (route) => {
          if (new URL(route.request().url()).origin === origin) return route.continue();
          errors.push(`Unexpected request: ${route.request().url()}`);
          await route.abort();
        });
        await context.routeWebSocket("**/*", (socket) => {
          errors.push("Unexpected WebSocket");
          socket.close();
        });
        await context.exposeFunction("recordUnexpected", (command) =>
          errors.push(`Unexpected host command: ${command}`),
        );
        await context.addInitScript(installHostDouble);
        const page = await context.newPage();
        page.setDefaultTimeout(5000);
        page.on("pageerror", (error) => errors.push(error.message));
        await visit(page, origin);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    });
  }
});
