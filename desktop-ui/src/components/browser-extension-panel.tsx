import { useText } from "@/features/organizations/language";
import { BrowserConnections } from "../features/onboarding/Onboarding";
export function BrowserExtensionPanel({ tag }: { tag: string }) {
  const t = useText();
  return (
    <section
      className="extension-settings"
      aria-label={t("Chrome extension connection", "Chrome 확장 연결")}
    >
      <BrowserConnections organization={tag === "all" ? undefined : tag} />
    </section>
  );
}
