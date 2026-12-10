import identity from "./identity.json" with { type: "json" };
import { PROTOCOL, httpUrl } from "./protocol.mjs";

export function createProfileClient({ read, write, send }) {
  async function request(action, fields = {}) {
    const result = await send(identity.host, { protocol: PROTOCOL, action, ...fields });
    if (!result?.ok) {
      if (action === "status" && result?.code === "revoked") {
        await write({ token: null, paused: false, "t2e-page-reviews": [] });
        return { status: "disconnected" };
      }
      throw new Error(result?.error || "Desktop host unavailable");
    }
    return result;
  }
  async function authenticated(action, fields = {}) {
    const state = await read();
    if (!state.token) throw new Error("Pair this profile first");
    return request(action, { token: state.token, ...fields });
  }
  return {
    async pair(code) {
      const result = await request("pair", { code: code.trim() });
      await write({ token: result.token, paused: false, "t2e-page-reviews": [] });
    },
    async status() {
      if (!(await read()).token) return "disconnected";
      const { status } = await authenticated("status");
      return status;
    },
    async pause() {
      await authenticated("pause");
      await write({ paused: true });
    },
    async resume() {
      await authenticated("resume");
      await write({ paused: false });
    },
    async revoke() {
      await authenticated("revoke");
      await write({ token: null, paused: false, "t2e-page-reviews": [] });
    },
    async shareTab(url) {
      if ((await read()).paused) throw new Error("Profile is paused");
      return authenticated("shareTab", { origin: httpUrl(url).origin });
    },
  };
}
