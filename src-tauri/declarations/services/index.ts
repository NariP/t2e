import githubResources from "./github-resources.json" with { type: "json" };
import gcpResources from "./gcp-resources.json" with { type: "json" };
import vercelResources from "./vercel-resources.json" with { type: "json" };
import oracleResources from "./oracle-resources.json" with { type: "json" };
import sentryResources from "./sentry-resources.json" with { type: "json" };
import clarityResources from "./clarity-resources.json" with { type: "json" };
import figma from "./figma.json" with { type: "json" };
import schedule from "./google-calendar.json" with { type: "json" };
import mail from "./google-gmail.json" with { type: "json" };
import notion from "./notion.json" with { type: "json" };
import weather from "./open-meteo.json" with { type: "json" };
import slack from "./slack.json" with { type: "json" };
import telegram from "./telegram.json" with { type: "json" };

export const loopbackDeclarations = { "google-gmail": mail, "google-calendar": schedule };
export const notificationDeclarations = {
  slack,
  ...loopbackDeclarations,
  telegram,
  notion,
  figma,
};
export const resourceDeclarations = {
  githubResources,
  gcpResources,
  vercelResources,
  oracleResources,
  sentryResources,
  clarityResources,
};
export const services = [weather];
