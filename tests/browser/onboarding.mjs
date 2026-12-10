import assert from "node:assert/strict";

export async function onboardingJourney(page, origin) {
  await page.goto(origin);
  await page.getByText("Which AI subscription would you like to connect on this Mac?").waitFor();
  assert.equal(await page.getByRole("button", { name: "한국어", exact: true }).count(), 0);
  await page.getByRole("button", { name: "Codex", exact: true }).click();
  await page.getByText("Codex connected", { exact: true }).waitFor();
  await page.getByRole("button", { name: "한국어", exact: true }).click();
  await page.getByText("연결된 Chrome 프로필이 없어요.").waitFor();
  await page.getByRole("button", { name: "나중에 연결", exact: true }).click();
  await page.getByText("가이드를 마쳤어요.", { exact: false }).waitFor();

  await page.getByRole("navigation").getByRole("button", { name: "브라우저", exact: true }).click();
  await page.getByRole("button", { name: "Chrome 프로필 연결", exact: true }).click();
  await page.getByRole("button", { name: "Work", exact: true }).waitFor();
  await page.getByRole("button", { name: "취소", exact: true }).click();
  await page.getByText("연결된 Chrome 프로필이 없어요.").waitFor();

  await page.getByRole("navigation").getByRole("button", { name: "연결", exact: true }).click();
  await page.getByRole("textbox", { name: "메시지" }).fill("크롬 프로필 연결해줘");
  await page.getByRole("button", { name: "보내기", exact: true }).click();
  await page.getByRole("button", { name: "Work", exact: true }).click();
  await page.getByText("123456", { exact: true }).waitFor();
  await page.getByRole("button", { name: "연결 확인", exact: true }).click();
  await page.getByText("가이드를 마쳤어요.", { exact: false }).waitFor();
  const calls = await page.evaluate(() =>
    globalThis.__T2E_TEST_CALLS__.map((call) => call.command),
  );
  assert.equal(calls.filter((cmd) => cmd === "onboarding_connect").length, 1);
  assert.equal(calls.filter((cmd) => cmd === "chrome_pair_start").length, 1);
  assert.equal(calls.filter((cmd) => cmd === "chrome_pair_status").length, 1);
  assert.equal(calls.filter((cmd) => cmd === "migration_preview").length, 0);
  await page.reload();
  await page.getByText("Codex 연결됨", { exact: true }).waitFor();
  await page.getByRole("navigation").getByRole("button", { name: "브라우저", exact: true }).click();
  await page.getByRole("listitem").filter({ hasText: "Work" }).waitFor();
  assert.equal(await page.getByRole("listitem").filter({ hasText: "Work" }).count(), 1);
}
