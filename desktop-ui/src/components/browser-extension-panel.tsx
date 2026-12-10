import { BrowserConnections } from "../../../src/features/onboarding/Onboarding";
export function BrowserExtensionPanel({ tag }: { tag: string }) {
  return (
    <section className="extension-settings" aria-label="Chrome 확장 연결">
      <BrowserConnections organization={tag === "all" ? undefined : tag} />
    </section>
  );
}
