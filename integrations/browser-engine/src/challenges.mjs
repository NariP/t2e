import { worldOf } from "./isolated-world.mjs";
import { ValueError } from "./runtime.mjs";
import { EMPTY } from "./shared-page.mjs";
export const SECURITY_CHECK = EMPTY.challenge;

export function attention(challenge) {
  return challenge.requiresUser
    ? {
        userAttention: {
          ...challenge,
          next: "Tell the user immediately which tab needs verification. Pause this tab until the user finishes, then inspect again. Do not switch automation tools to retry the challenge.",
        },
      }
    : {};
}

export function readChallenge(page) {
  return worldOf(page).evaluate(SECURITY_CHECK);
}

export async function checkChallenge(page) {
  const challenge = await readChallenge(page);
  if (challenge.requiresUser) {
    throw new ValueError(
      `Security challenge: ${challenge.message} Tell the user immediately; pause this tab. Do not switch tools or retry the blocked action.`,
    );
  }
}
