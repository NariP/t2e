import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
import { guide } from "../onboarding/bridge";
import type { ChromeProfile } from "../onboarding/model";
import type { Manifest } from "./author";

const webTools: Partial<Record<NonNullable<Manifest["provider"]>, string>> = {
  openMeteo: "https://open-meteo.com/",
  telegram: "https://web.telegram.org/",
  googleCalendar: "https://calendar.google.com/",
  googleGmail: "https://mail.google.com/",
  slack: "https://app.slack.com/",
  notion: "https://www.notion.so/",
  figma: "https://www.figma.com/",
};

export function ServiceWebTool({
  manifest,
  organization,
}: { manifest: Manifest; organization: string }) {
  const [profiles, setProfiles] = useState<ChromeProfile[]>([]);
  const [selected, choose] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const url = (manifest.provider && webTools[manifest.provider]) || manifest.baseUrl;
  if (!url) return null;
  async function open(profile?: string) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    return await attempt(
      async () => {
        const choices = (await guide.load()).chrome[organization] ?? [];
        if (!profile && choices.length > 1) {
          setProfiles(choices);
          return;
        }
        await invoke("chrome_open_url", {
          organizationId: organization,
          profileId: profile ?? choices[0]?.id ?? null,
          url,
        });
        setProfiles([]);
        setMessage("Opened in Chrome.");
      },
      async (e) => {
        setMessage(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  return (
    <div>
      <Button variant="outline" disabled={busy} onClick={() => void open()}>
        Open web tool
      </Button>
      {profiles.length > 1 && (
        <div>
          <Label>
            Chrome profile{" "}
            <Select value={selected} onChange={(e) => choose(e.target.value)}>
              <option value="">Choose a profile</option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Label>
          <Button disabled={busy || !selected} onClick={() => void open(selected)}>
            Open in selected profile
          </Button>
        </div>
      )}
      {message && <output>{message}</output>}
    </div>
  );
}
