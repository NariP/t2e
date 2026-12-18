import TEMPLATES from "../../../vendor/agent-kit/packages/browser-core/src/page-functions.json" with {
  type: "json",
};
import { ValueError } from "./runtime.mjs";

export { TEMPLATES };

export function pageFunctions(document) {
  const data = JSON.stringify(document);
  if (
    document?.schemaVersion !== 1 ||
    !Array.isArray(document?.workflows) ||
    data.length > 262144
  ) {
    throw new ValueError("Invalid workflow document");
  }
  const workflow = TEMPLATES.workflow.replace("WORKFLOW_DATA", () => data);
  const entities = TEMPLATES.entities.replace("WORKFLOW_RUNTIME", () => workflow);
  const inspect = TEMPLATES.inspect
    .replace("WORKFLOW_RUNTIME", () => workflow)
    .replace("/*SELECTOR_PATH*/", () => TEMPLATES.selector);
  const challenge = `() => {
    const result=(${TEMPLATES.challenge})();
    if(result.kind!=="verification_code")return result;
    const answered=document[Symbol.for("t2e.loginCode")]?.answered;
    const fields=document.querySelectorAll('input[autocomplete="one-time-code"]');
    if(!answered||Array.from(fields).some(e=>answered.get(e)!==location.href))return result;
    return {requiresUser:false,kind:null,message:null};
  }`;
  let capture = TEMPLATES.capture;
  for (const [placeholder, value] of [
    ["SECURITY_CHECK", challenge],
    ["TARGET_SEARCH", TEMPLATES.search],
    ["SELECTOR_PATH", TEMPLATES.selector],
    ["SCROLLABLE", TEMPLATES.scrollable],
    ["ENTITY_TABLE", entities],
  ]) {
    capture = capture.replace(`/*${placeholder}*/`, () => value);
  }
  return {
    ...TEMPLATES,
    challenge,
    workflow,
    entities,
    inspect,
    capture,
    scroll: TEMPLATES.scroll.replace("/*SCROLLABLE*/", () => TEMPLATES.scrollable),
  };
}
export const EMPTY = pageFunctions({ schemaVersion: 1, workflows: [] });
