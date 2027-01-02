import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { openCapture } from "@/lib/capture-records";
import { errorMessage } from "@/lib/error-text";
import { refreshInbox } from "@/lib/inbox-store";
import { type JournalEntry, setTodoStatus } from "@/lib/journal-view";
import type { OpenThreadItem } from "@/lib/open-threads";
import { mutateRecord, readRecords } from "@/lib/records";
import { signals } from "@/lib/signals";
import { call, remoteWorkspace } from "@/lib/workspace";
import { useState } from "react";

export function useThreadActions(refresh: () => void, close?: () => void, readOnly = false) {
  const t = useText();
  const [threadBusy, setThreadBusy] = useState("");
  const [threadError, setThreadError] = useState("");

  function openSource(item: OpenThreadItem) {
    if (item.routineId) {
      close?.();
      if (remoteWorkspace) openCapture({ view: "reminders", id: item.routineId, readOnly });
      else signals.navigate.send("routines");
      return;
    }
    if (/^https?:\/\//i.test(item.sourceRef)) {
      close?.();
      signals.openChatLink.send({ url: item.sourceRef, org: item.org });
      return;
    }
    if (item.sourceKind === "notice") {
      setThreadError("");
      void attempt(
        async () => {
          await call("inbox_open", { org: item.org, id: item.sourceId });
          close?.();
        },
        (e) =>
          setThreadError(
            errorMessage(
              e,
              t("Could not open the original notification.", "원문 알림을 열지 못했어요."),
            ),
          ),
      );
      return;
    }
    close?.();
    openCapture({ view: "todo", id: item.sourceId, readOnly });
  }

  async function updateThread(item: OpenThreadItem, action: "complete" | "archive") {
    const archive = action === "archive";
    setThreadBusy(item.id);
    setThreadError("");
    await attempt(
      async () => {
        if (item.sourceKind === "journal") {
          const rows = await readRecords<JournalEntry[]>("journal", []);
          const row = rows.find((r) => r.id === item.sourceId);
          if (!row || row.done)
            throw new Error(t("This to-do is already taken care of.", "이미 처리된 할 일이에요."));
          const next = archive
            ? null
            : setTodoStatus(row, "done", undefined, t("Completed from Today", "오늘에서 완료"));
          await mutateRecord("journal", row.id, next, row);
        } else if (item.sourceKind === "notice") {
          const change = archive ? { archived: true } : { read: true };
          await call("inbox_mark", { org: item.org, id: item.sourceId, ...change });
          await refreshInbox();
        } else if (item.sourceKind === "routine") {
          await call("chat_routine_toggle", {
            id: item.routineId ?? item.sourceId,
            projectId: item.projectId,
            enabled: false,
            expected: true,
          });
          refresh();
        }
      },
      (e) => {
        const message = archive
          ? t("Could not archive the open thread.", "미결 과제를 보관하지 못했어요.")
          : t("Could not complete the open thread.", "미결 과제를 완료하지 못했어요.");
        setThreadError(errorMessage(e, message));
      },
      () => setThreadBusy(""),
    );
  }

  return { threadBusy, threadError, openSource, updateThread };
}
