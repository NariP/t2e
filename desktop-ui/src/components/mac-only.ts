import { macOnlyNotice } from "@/lib/phone-panels";
import { currentText } from "@/lib/translation";
import { notify } from "./ui/toast";

export const notifyMacOnly = (name: string) =>
  notify(macOnlyNotice(currentText(), name), { kind: "info", id: "mac-only" });
