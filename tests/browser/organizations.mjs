import assert from "node:assert/strict";

export async function organizationJourney(page) {
  const navigation = () =>
    page.getByRole("navigation").getByRole("button", { name: /^(Organizations|조직)$/ });
  await navigation().click();
  const panel = page.getByRole("region", { name: /^(Organization settings|조직 설정)$/ });
  const button = (name) => panel.getByRole("button", { name });
  await button(/^(New organization|새 조직)$/).click();
  await panel.getByLabel(/^(Organization name|조직 이름)$/).fill("Studio");
  await button(/^(Create organization|조직 만들기)$/).click();
  await button(/^(Edit Studio|Studio 편집)$/).click();
  await panel.getByLabel(/^(Organization name|조직 이름)$/).fill("Atelier");
  await panel.getByLabel(/^(Color|색상)$/).fill("#124555");
  await button(/^(Save changes|변경 저장)$/).click();
  const scope = panel.getByLabel(/^(Working organization|작업 조직)$/);
  await scope.selectOption({ label: "Atelier" });
  for (const name of ["Mail A", "Mail B"]) {
    await button(/^(Add API key|API 키 추가)$/).click();
    await panel.getByLabel(/^(Account name|계정 이름)$/).fill(name);
    await panel.getByLabel(/^(Service|서비스)$/).fill("Mail");
    await panel.getByLabel(/^(Secret value|비밀 값)$/).fill(`synthetic-secret-${name}`);
    await button(/^(Save account|계정 저장)$/).click();
    await button(new RegExp(`^(Edit ${name}|${name} 편집)$`)).waitFor();
  }
  const keys = panel.getByLabel(/^Mail (default key|기본 키)$/);
  const choices = await keys.locator("option").allTextContents();
  const second = choices.find((text) => text.startsWith("Mail B"));
  assert.ok(second);
  await keys.selectOption({ label: second });
  await page.reload();
  await navigation().click();
  await button(/^(Edit Atelier|Atelier 편집)$/).waitFor();
  assert.equal(await keys.locator("option:checked").textContent(), second);
  await scope.selectOption({ label: "Personal" });
  await button(/^(Edit Mail B|Mail B 편집)$/).waitFor({ state: "detached" });
  assert.equal(await keys.count(), 0);
}
