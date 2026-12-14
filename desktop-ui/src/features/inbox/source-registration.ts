import type { Artifact } from "../artifacts/author";
import { library } from "../artifacts/client";
import { selectConnectorKey } from "../organizations/connector-keys";
import { bindConnector } from "../organizations/connector-policy";
import type { Account } from "../organizations/policy";
import { updateDirectory } from "../organizations/store";
import { type SourceConnectorOption, presetServiceId } from "./source-presets";

export async function prepareSource({
  item,
  org,
  account,
  accounts,
  boundId,
  onInstall,
  language,
}: {
  item: SourceConnectorOption;
  org: string;
  account: string;
  accounts: Account[];
  boundId?: string;
  onInstall: (item: Artifact) => void;
  language: "en" | "ko";
}) {
  const provider = presetServiceId(item.id);
  let targetItem = item;
  if (provider) {
    targetItem = await library.install(
      { origin: `local:inbox/${org}/${provider}`, commit: null, bundle: item.bundle },
      { organization: org },
    );
    onInstall(targetItem);
  }
  const {
    id: connector,
    revision,
    bundle: { manifest },
  } = targetItem;
  let selected = account || null;
  if (manifest.requiresAuth && manifest.baseUrl) {
    const origin = new URL(manifest.baseUrl).origin;
    if (!selected) {
      const choice = await selectConnectorKey(connector, org, origin, true);
      if (choice.kind === "ready") selected = choice.id;
    }
    const chosenAccount = accounts.find((a) => a.id === selected);
    if (!chosenAccount) {
      throw Error(
        language === "ko"
          ? "이 소스에 연결된 계정을 선택해 주세요."
          : "Choose a bound account for this source.",
      );
    }
    if (chosenAccount.id !== boundId) {
      await updateDirectory((s) =>
        bindConnector(
          s,
          { organization: org, connectorId: connector, origin },
          chosenAccount.service,
          chosenAccount.id,
        ),
      );
    }
  }
  return { connector, revision, account: selected };
}
