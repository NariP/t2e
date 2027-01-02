import { invoke } from "@tauri-apps/api/core";
import { textError } from "./translation.ts";
export async function mobileCommand(command: string, args: Record<string, unknown>) {
  const scope = args.sessionId;
  if (typeof scope !== "string" || !scope)
    throw textError((t) =>
      t("Choose the chat to connect the device to.", "기기를 연결할 대화를 선택해 주세요."),
    );
  const send = <T>(action: string, input: Record<string, unknown> = {}) =>
    invoke<T>("simulator_control", { request: { ...input, scope, action } });
  if (command === "mobile_frame") {
    const { src } = await send<{ src: string }>("frame", { id: args.id });
    if (!/^data:image\/(jpeg|png|webp);base64,/.test(src))
      throw textError((t) => t("Screen frame format error.", "화면 프레임 형식 오류"));
    return Uint8Array.from(atob(src.slice(src.indexOf(",") + 1)), (c) => c.charCodeAt(0)).buffer;
  }
  const input = (args.input ?? {}) as Record<string, unknown>;
  switch (args.operation) {
    case "list":
      return send("list");
    case "status":
      return send("sessions");
    case "heartbeat":
      return send("heartbeat", input);
    case "connect":
      return send("connect", input);
    case "disconnect":
      return send("disconnect", input);
    case "claim":
      return send(input.owner === "human" ? "takeBack" : "handoff", input);
    case "request":
      if (
        typeof input.action === "string" &&
        ["apps", "appearance", "home", "back", "key", "text", "touch", "launch"].includes(
          input.action,
        )
      )
        return send(input.action, input);
  }
  throw textError((t) =>
    t("This device request isn't supported.", "지원되지 않는 기기 요청입니다."),
  );
}
