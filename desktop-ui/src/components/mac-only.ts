import { macOnlyNotice } from "@/lib/phone-panels";
import { notify } from "./ui/toast";

export const notifyMacOnly = (name: string) =>
  notify(macOnlyNotice(name), { kind: "info", id: "mac-only" });
