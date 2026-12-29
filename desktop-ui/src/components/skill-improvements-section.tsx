import { useText } from "@/features/organizations/language";
import { errorMessage } from "@/lib/error-text";
import { type Proposal, p2, p2Available, requireP2 } from "@/lib/p2-commands";
import { nativeWorkspace } from "@/lib/workspace";
import { useEffect, useState } from "react";
import {
  BeforeAfterVerificationCard,
  type PatchVerificationData,
  isVerificationRegressed,
} from "./before-after-card";
import { Button } from "./ui/button";
import { ErrorLine } from "./ui/error-line";

function comparison(item: Proposal, title: string): PatchVerificationData | null {
  const m = item.verification;
  if (!m) return null;
  const percent = (rate: number) => Math.round(rate * 100);
  return {
    id: String(item.id),
    title,
    orgScope: item.org_scope,
    diffPreview: item.patch,
    before: {
      successRate: percent(m.before_rate),
      correctionRate: percent(m.before_correction_rate),
      sampleCount: m.before_samples,
    },
    after: {
      successRate: percent(m.after_rate),
      correctionRate: percent(m.after_correction_rate),
      sampleCount: m.after_samples,
    },
  };
}

function Improvement({
  item,
  busy,
  decide,
}: { item: Proposal; busy: boolean; decide: (decision: "rollback" | "dismiss") => void }) {
  const t = useText();
  const title = item.applied_skill || item.patch;
  const data = comparison(item, title);
  const rollback = t("Roll back skill", "스킬 되돌리기");
  if (!data)
    return (
      <div className="flex items-center gap-2 text-sm">
        <strong className="min-w-0 truncate">{title}</strong>
        <span>
          {t("Collecting post-apply reactions (5 needed)", "적용 후 반응 수집 중 (5건부터 비교)")}
        </span>
        <Button type="button" size="xs" disabled={busy} onClick={() => decide("rollback")}>
          {rollback}
        </Button>
      </div>
    );
  const regressed = isVerificationRegressed(data);
  return (
    <BeforeAfterVerificationCard
      data={data}
      busy={busy}
      onApprove={regressed ? () => decide("rollback") : undefined}
      approveLabel={regressed ? rollback : undefined}
      onDismiss={() => decide("dismiss")}
      dismissLabel={t("Dismiss", "닫기")}
    />
  );
}

export function SkillImprovementsSection({
  org,
  onChanged,
}: { org: string; onChanged: () => void }) {
  const t = useText();
  const [items, setItems] = useState<Proposal[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!nativeWorkspace || !p2Available()) return;
    let active = true;
    p2.skillImprovementListOrg(org)
      .then((result) => {
        if (active) setItems(requireP2(result).proposals);
      })
      .catch((e) => {
        if (active)
          setError(
            errorMessage(e, {
              en: "Could not load skill improvements.",
              ko: "스킬 개선 내역을 불러오지 못했어요.",
            }),
          );
      });
    return () => {
      active = false;
    };
  }, [org]);
  async function decide(item: Proposal, decision: "rollback" | "dismiss") {
    setBusy(true);
    setError("");
    try {
      requireP2(await p2.skillImprovementDecide(item.org_scope, item.id, decision));
      setItems((current) => current.filter((row) => row.id !== item.id));
      if (decision === "rollback") onChanged();
    } catch (e) {
      setError(
        errorMessage(e, {
          en: "Could not update the skill improvement.",
          ko: "스킬 개선 내역을 변경하지 못했어요.",
        }),
      );
    } finally {
      setBusy(false);
    }
  }
  if (!items.length && !error) return null;
  return (
    <section className="grid gap-2">
      <h3>{t("Skill improvements", "스킬 개선 내역")}</h3>
      {error && <ErrorLine>{error}</ErrorLine>}
      {items.map((item) => (
        <Improvement
          key={item.id}
          item={item}
          busy={busy}
          decide={(decision) => void decide(item, decision)}
        />
      ))}
    </section>
  );
}
