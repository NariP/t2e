import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorLine } from "@/components/ui/error-line";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { attempt } from "@/lib/attempt";
import { inboxProfile } from "@/lib/notice-policy";
import { publishOnSuccess } from "@/lib/signals";
import { textFor } from "@/lib/translation";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { Artifact } from "../artifacts/author";
import { library } from "../artifacts/client";
import type { Account } from "../organizations/policy";
import { useDirectory } from "../organizations/store";
import {
  accountGuide,
  buildNotificationConnectorOptions,
  providerServices,
  selectedConnector,
  serviceOptions,
  sourceAccounts,
  sourceActions,
  targetGuide,
} from "./source-presets";
import { prepareSource } from "./source-registration";

type Language = "en" | "ko";
const action = <T,>(request: Record<string, unknown>) =>
  publishOnSuccess("inbox_action", { request }, invoke<T>("inbox_action", { request }));
export function Sources({
  org,
  language,
  accounts,
  onDone,
  refreshKey = 0,
  onVault,
}: {
  org: string;
  language: Language;
  accounts: Account[];
  onDone: () => void;
  refreshKey?: number;
  onVault?: () => void;
}) {
  const { directory } = useDirectory();
  const t = textFor(language);
  const [items, setItems] = useState<Artifact[]>([]);
  const [loadedVersion, setLoadedVersion] = useState<number>();
  const [id, idSet] = useState("");
  const [name, setName] = useState("");
  const [service, setService] = useState("generic");
  const [account, setAccount] = useState("");
  const [read, setRead] = useState("");
  const [reply, setReply] = useState("");
  const [target, setTarget] = useState("");
  const [place, setPlace] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    library
      .list({ org })
      .then((list) => {
        if (!live) return;
        setItems(list);
        setLoadedVersion(refreshKey);
        setError("");
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [org, refreshKey]);
  const options = buildNotificationConnectorOptions(items);
  const item = selectedConnector(options, id);
  const boundId = directory?.connectorBindings?.find(
    (b) => b.org === org && b.connectorId === item?.id,
  )?.keyId;
  const available = sourceAccounts(accounts, org, service, boundId);
  const guide = targetGuide(service);
  const hint = accountGuide(accounts, org, service, t);
  const { reads, replies } = sourceActions(item);
  function pick(value: string) {
    const found = selectedConnector(options, value);
    idSet(value);
    if (!found) return;
    const m = found.bundle.manifest;
    setError("");
    const selectedService = providerServices[m.provider ?? ""] ?? "generic";
    const selectedProfile = inboxProfile(selectedService);
    setService(selectedService);
    const next = sourceActions(found);
    setRead(selectedProfile.requiredReadAction ?? next.reads[0]?.value ?? "");
    setReply(
      !selectedProfile.readOnly && next.replies.some((a) => a.value === "reply") ? "reply" : "",
    );
    setName(m.name);
    setAccount("");
    setTarget("");
    setPlace("");
  }
  async function save() {
    if (!item) return;
    setError("");
    setBusy(true);
    await attempt(
      async () => {
        const source = await prepareSource({
          item,
          org,
          account,
          accounts: available,
          boundId,
          t,
          onInstall: (installed) => {
            setItems((rows) => [...rows, installed]);
            idSet(installed.id);
          },
        });
        await action({
          kind: "saveSource",
          organization: org,
          name,
          service,
          ...source,
          readAction: read,
          replyAction: reply || null,
          target,
          place,
        });
        onDone();
      },
      (e) => setError(String(e)),
      () => setBusy(false),
    );
  }
  const canRegister = !!read && !!name.trim() && !busy && loadedVersion === refreshKey;
  return (
    <Card className="gap-4 rounded-[14px] py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="text-[15px]">
          {t("Add notification source", "알림 소스 등록")}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-3 px-5">
        <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
          {t("Connector", "커넥터")}
          <Select
            label={t("Connector", "커넥터")}
            disabled={busy || loadedVersion !== refreshKey}
            value={item?.id ?? ""}
            onValueChange={pick}
            options={[
              { value: "", label: t("Select a connector", "커넥터 선택") },
              ...options.map((v) => ({ value: v.id, label: v.bundle.manifest.name })),
            ]}
          />
        </Label>
        {item && (
          <>
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Source name", "소스 이름")}
              <Input value={name} onChange={(e) => setName(e.currentTarget.value)} />
            </Label>
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Service", "서비스")}
              <Select
                label={t("Service", "서비스")}
                value={service}
                disabled={!!item.bundle.manifest.provider}
                onValueChange={(value) => {
                  setService(value);
                  setAccount("");
                }}
                options={serviceOptions}
              />
            </Label>
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Read action", "조회 동작")}
              <Select
                label={t("Read action", "조회 동작")}
                disabled={!!inboxProfile(service).requiredReadAction}
                value={read}
                onValueChange={setRead}
                options={reads}
              />
            </Label>
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Reply action", "답장 동작")}
              <Select
                label={t("Reply action", "답장 동작")}
                disabled={inboxProfile(service).readOnly}
                value={reply}
                onValueChange={setReply}
                options={[{ value: "", label: t("Read only", "읽기 전용") }, ...replies]}
              />
            </Label>
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Account", "계정")}
              <Select
                label={t("Account", "계정")}
                value={account}
                onValueChange={setAccount}
                options={[
                  { value: "", label: t("Use connector binding", "커넥터에 연결한 계정") },
                  ...available.map((v) => ({ value: v.id, label: v.label })),
                ]}
              />
            </Label>
            {hint && <p>{hint}</p>}
            {hint && onVault && (
              <Button type="button" variant="outline" onClick={onVault}>
                {t("Add key in Accounts & Vault", "계정·금고에서 키 등록")}
              </Button>
            )}
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Channel, page or file ID", "채널·페이지·파일 ID")}
              <Input
                placeholder={guide?.placeholder}
                value={target}
                onChange={(e) => setTarget(e.currentTarget.value)}
              />
              {guide && <span>{guide[language]}</span>}
            </Label>
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Channel or location name", "채널 또는 위치 이름")}
              <Input value={place} onChange={(e) => setPlace(e.currentTarget.value)} />
            </Label>
            <Button disabled={!canRegister} onClick={() => void save()}>
              {t("Register source", "소스 등록")}
            </Button>
          </>
        )}
        <ErrorLine>{error}</ErrorLine>
      </CardContent>
    </Card>
  );
}
