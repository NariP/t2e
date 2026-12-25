import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { attempt } from "@/lib/attempt";
import type { NativeCommandReplies } from "@/lib/ipc.generated";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { bindConnector } from "../organizations/connector-policy";
import { useText } from "../organizations/language";
import { saveAccount } from "../organizations/policy";
import { updateDirectory } from "../organizations/store";
import type { Artifact } from "./author";

type Receipt = NativeCommandReplies["google_authorize"];
type GoogleAccountProps = { item: Artifact; organization: string; onConnected?: () => void };

export function GoogleAccount(props: GoogleAccountProps) {
  return <GoogleAccountForm key={`${props.organization}:${props.item.id}`} {...props} />;
}

function GoogleAccountForm({ item, organization, onConnected }: GoogleAccountProps) {
  const t = useText();
  const [label, setLabel] = useState(item.bundle.manifest.name);
  const isMail = item.bundle.manifest.provider === "googleGmail";
  const permissionLabel = isMail
    ? t("Gmail permissions", "Gmail 권한")
    : t("Calendar permissions", "캘린더 권한");
  const permissions = isMail
    ? [
        { value: "gmailEdit", label: t("Read, send, and delete mail", "메일 보기·발송·삭제") },
        { value: "gmail", label: t("Read mail only", "메일 보기만") },
      ]
    : [
        { value: "calendarEdit", label: t("Read and edit events", "일정 보기와 편집") },
        { value: "calendarRead", label: t("Read events", "일정 보기") },
      ];
  const [service, setService] = useState(isMail ? "gmailEdit" : "calendarEdit");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [session, setSession] = useState<string | null>(null);
  const [pending, setPending] = useState<Receipt[]>([]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    let current = true;
    invoke<NativeCommandReplies["google_receipts"]>("google_receipts", {
      organization,
      connector: item.id,
      finished: null,
    }).then(
      (values) => {
        if (current) setPending(values);
      },
      (e) => {
        if (current) setError(e);
      },
    );
    return () => {
      current = false;
      mounted.current = false;
    };
  }, [organization, item.id]);
  async function finish(receipt: Receipt) {
    const origin = item.bundle.manifest.baseUrl;
    if (!origin || receipt.connector !== item.id || receipt.org !== organization)
      throw Error(
        t(
          "This sign-in belongs to another organization or connector.",
          "다른 조직이나 커넥터에서 시작한 로그인이에요.",
        ),
      );
    await updateDirectory((s) => {
      const account = {
        id: receipt.id,
        owner: organization,
        scope: [organization],
        label: receipt.label,
        service: receipt.service,
        kind: "oauth" as const,
      };
      return bindConnector(
        saveAccount(s, account),
        { org: organization, connectorId: item.id, origin },
        receipt.service,
        receipt.id,
      );
    });
    const rest = await invoke<NativeCommandReplies["google_receipts"]>("google_receipts", {
      organization,
      connector: item.id,
      finished: receipt.id,
    });
    if (mounted.current) {
      setPending(rest);
      setNotice(
        t("Connected {account}.", "{account} 계정을 연결했어요.", { account: receipt.label }),
      );
      onConnected?.();
    }
  }
  async function signIn() {
    const id = crypto.randomUUID();
    setError(null);
    setNotice("");
    setSession(id);
    await attempt(
      async () => {
        const receipt = await invoke<Receipt>("google_authorize", {
          session: id,
          organization,
          connector: item.id,
          label: label.trim(),
          service,
        });
        await finish(receipt);
      },
      async (e) => {
        if (mounted.current) setError(e);
      },
      async () => {
        if (mounted.current) setSession(null);
      },
    );
  }
  return (
    <section
      aria-label={t("Google account", "Google 계정")}
      className="flex flex-col items-start justify-items-start gap-3"
    >
      <Button
        variant="outline"
        disabled={!!session}
        onClick={() => {
          setError(null);
          void invoke<boolean>("google_import_client").then(
            (imported) => {
              if (imported)
                setNotice(
                  t("Desktop OAuth client saved.", "데스크톱 OAuth 클라이언트를 저장했어요."),
                );
            },
            (e) => setError(e),
          );
        }}
      >
        {t("Import Google desktop client JSON", "Google 데스크톱 클라이언트 JSON 가져오기")}
      </Button>
      <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
        {t("Account name", "계정 이름")}{" "}
        <Input value={label} onChange={(e) => setLabel(e.target.value)} />
      </Label>
      <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
        {permissionLabel}{" "}
        <Select
          label={permissionLabel}
          value={service}
          disabled={!!session}
          onValueChange={setService}
          options={permissions}
        />
      </Label>
      <Button disabled={!label.trim() || !!session} onClick={() => void signIn()}>
        {t("Sign in with Google", "Google로 로그인")}
      </Button>
      {session && (
        <Button
          variant="ghost"
          onClick={() => void invoke("google_cancel", { session }).catch((e) => setError(e))}
        >
          {t("Cancel sign-in", "로그인 취소")}
        </Button>
      )}
      {pending.map((receipt) => (
        <Button key={receipt.id} onClick={() => void finish(receipt).catch((e) => setError(e))}>
          {t("Finish connecting {account}", "{account} 연결 마무리", { account: receipt.label })}
        </Button>
      ))}
      {notice && <output className="text-[13px] text-muted-foreground">{notice}</output>}
      <ErrorLine
        error={error}
        failed={{
          ko: "Google 계정을 연결하지 못했어요. 잠시 후 다시 로그인해 주세요.",
          en: "Couldn't connect the Google account. Sign in again in a moment.",
        }}
      />
    </section>
  );
}
