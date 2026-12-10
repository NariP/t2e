import type { ComponentProps, ComponentType } from "react";
import type { Button } from "../src/components/ui/button";
type GuideProps = {
  embedded: boolean;
  language: "en" | "ko";
  button: typeof Button;
  input: ComponentType<Pick<ComponentProps<"input">, "value" | "onChange" | "placeholder">>;
  providerIcon: ComponentType<{ provider: "claude" | "codex" | "gemini" }>;
};
declare const Onboarding: ComponentType<GuideProps>;
export default Onboarding;
