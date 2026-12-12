import { Api, TelegramClient } from "telegram";
import { LogLevel } from "telegram/extensions/Logger.js";
import { StringSession } from "telegram/sessions/index.js";
import { collectUnread } from "./collect.mjs";

function dialogType(entity) {
  if (entity instanceof Api.User) return "user";
  if (entity instanceof Api.Channel) return "channel";
  return "chat";
}

async function handle(data) {
  const c = data.connection;
  if (!Number.isSafeInteger(c.apiId) || c.apiId <= 0 || !/^[a-f0-9]{32}$/i.test(c.apiHash))
    throw Error("APP_INVALID");
  const client = new TelegramClient(new StringSession(c.session ?? ""), c.apiId, c.apiHash, {
    connectionRetries: 1,
    requestRetries: 3,
    floodSleepThreshold: 0,
    autoReconnect: false,
  });
  client.setLogLevel(LogLevel.NONE);
  try {
    await client.connect();
    if (data.operation === "begin") {
      const sent = await client.sendCode({ apiId: c.apiId, apiHash: c.apiHash }, c.phone);
      return { stage: "code", phoneCodeHash: sent.phoneCodeHash, session: client.session.save() };
    }
    if (data.operation === "code") {
      try {
        const auth = await client.invoke(
          new Api.auth.SignIn({
            phoneNumber: c.phone,
            phoneCodeHash: c.phoneCodeHash,
            phoneCode: data.answer,
          }),
        );
        if (auth instanceof Api.auth.AuthorizationSignUpRequired) throw Error("ACCOUNT_REQUIRED");
      } catch (error) {
        if (error.errorMessage !== "SESSION_PASSWORD_NEEDED") throw error;
        return { stage: "password", session: client.session.save() };
      }
    }
    if (data.operation === "password")
      await client.signInWithPassword(
        { apiId: c.apiId, apiHash: c.apiHash },
        {
          password: async () => data.answer,
          onError: async () => {
            throw Error("PASSWORD_INVALID");
          },
        },
      );
    if (!(await client.checkAuthorization())) throw Error("LOGIN_REQUIRED");
    const dialogs = (await client.getDialogs({ limit: 100 }))
      .filter((d) => d.entity)
      .map((d) => {
        const e = d.entity;
        return {
          id: String(e.id),
          type: dialogType(e),
          bot: !!e.bot,
          self: !!e.self,
          title: String(d.title ?? ""),
          username: e.username ?? "",
          unread: d.unreadCount ?? 0,
          mentions: d.dialog?.unreadMentionsCount ?? 0,
          readMax: d.dialog?.readInboxMaxId ?? 0,
          entity: e,
        };
      });
    if (data.operation === "unread")
      return collectUnread(dialogs, c.consent, (d, limit) =>
        client.getMessages(d.entity, { limit }),
      );
    if (data.operation !== "code" && data.operation !== "password")
      throw Error("UNKNOWN_OPERATION");
    return {
      stage: "consent",
      session: client.session.save(),
      choices: dialogs
        .filter((d) => !d.self)
        .map((d) => ({ peer: `${d.type}:${d.id}`, title: d.title })),
    };
  } finally {
    await client.disconnect();
  }
}
async function main() {
  console.log = console.warn = console.error = () => {};
  let bytes = 0;
  const chunks = [];
  for await (const c of process.stdin) {
    bytes += c.length;
    if (bytes > 64000) throw Error("INVALID_INPUT");
    chunks.push(c);
  }
  return handle(JSON.parse(Buffer.concat(chunks).toString("utf8")));
}
main().then(
  (result) => {
    process.stdout.write(JSON.stringify({ result }), () => process.exit(0));
  },
  (err) => {
    const code = String(err.errorMessage ?? err.message);
    const approved = [
      "PHONE_NUMBER_INVALID",
      "PHONE_CODE_INVALID",
      "PHONE_CODE_EXPIRED",
      "API_ID_INVALID",
      "ACCOUNT_REQUIRED",
      "PASSWORD_INVALID",
      "LOGIN_REQUIRED",
      "APP_INVALID",
    ];
    process.stdout.write(
      JSON.stringify({ error: approved.includes(code) ? code : "Telegram connection failed." }),
      () => process.exit(1),
    );
  },
);
