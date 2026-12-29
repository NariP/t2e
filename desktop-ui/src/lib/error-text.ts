import type { LanguagePack } from "./ipc.generated.ts";
import { packEntries } from "./pack-entries.ts";

export type Language = "ko" | "en";
export type Copy = string | { ko: string; en: string };
export type ErrorText = { text: string; detail?: string };
export type ErrorCode =
  | "not_found"
  | "org_scope"
  | "auth_required"
  | "cli_missing"
  | "approval_expired"
  | "conflict"
  | "read_only"
  | "validation"
  | "timeout"
  | "cancelled"
  | "offline"
  | "internal";
export type AppError = { code?: ErrorCode; message?: string; detail?: string };
export type AppResult<T> = { ok: true; data: T } | { ok: false; error: AppError };

export const CODE_MESSAGES: Record<ErrorCode, { ko: string; en: string }> = {
  not_found: {
    ko: "대상이 옮겨졌거나 지워졌는지 확인해 주세요.",
    en: "Check whether it was moved or deleted.",
  },
  org_scope: {
    ko: "현재 조직에서 쓸 수 있는 항목인지 확인해 주세요.",
    en: "Check whether this item is available in the current organization.",
  },
  auth_required: {
    ko: "계정 연결을 확인하고 다시 로그인해 주세요.",
    en: "Check the account connection and sign in again.",
  },
  cli_missing: {
    ko: "이 Mac에 공식 CLI를 설치한 뒤 다시 시도해 주세요.",
    en: "Install the official CLI on this Mac and try again.",
  },
  approval_expired: {
    ko: "요청이 만료되었어요. 다시 요청해 주세요.",
    en: "This request expired. Start the request again.",
  },
  conflict: {
    ko: "내용이 바뀌었거나 이미 있어요. 새로고침 후 다시 시도해 주세요.",
    en: "Something changed or already exists. Refresh and try again.",
  },
  read_only: {
    ko: "읽기 전용 상태에서는 바꿀 수 없어요.",
    en: "This cannot be changed in read-only mode.",
  },
  validation: {
    ko: "입력한 값과 형식을 다시 확인해 주세요.",
    en: "Check the entered values and format.",
  },
  timeout: {
    ko: "응답 시간이 초과되었어요. 잠시 후 다시 시도해 주세요.",
    en: "The request timed out. Try again in a moment.",
  },
  cancelled: {
    ko: "작업이 취소되었어요. 필요하면 다시 시도해 주세요.",
    en: "The action was cancelled. You can try again.",
  },
  offline: {
    ko: "인터넷 연결을 확인한 뒤 다시 시도해 주세요.",
    en: "Check your internet connection and try again.",
  },
  internal: {
    ko: "잠시 후 다시 시도해 주세요.",
    en: "Try again in a moment.",
  },
};

function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && Object.hasOwn(CODE_MESSAGES, value);
}

function unwrapError(error: unknown): unknown {
  if (
    typeof error === "object" &&
    error !== null &&
    (error as { ok?: unknown }).ok === false &&
    typeof (error as { error?: unknown }).error === "object" &&
    (error as { error?: unknown }).error !== null
  )
    return (error as { error: AppError }).error;
  return error;
}

let chosen: Language | undefined;
let entries: Map<string, string> | undefined;
let packCode: string | undefined;
export const displayPackCode = () => packCode;
export const displayEntries = () => entries;
export const displayLanguage = (): Language =>
  chosen ??
  (typeof document !== "undefined" && document.documentElement.lang.startsWith("en") ? "en" : "ko");
const languageWatchers = new Set<() => void>();
export function watchDisplayLanguage(changed: () => void) {
  languageWatchers.add(changed);
  return () => void languageWatchers.delete(changed);
}
export function setDisplayLanguage(next: Language, pack?: LanguagePack | null) {
  packCode = pack?.code;
  entries = pack ? packEntries(pack.entries) : undefined;
  chosen = pack ? "en" : next;
  if (typeof document !== "undefined") document.documentElement.dataset.displayLanguage = chosen;
  for (const changed of languageWatchers) changed();
}

const copy = (value: Copy, lang: Language) => (typeof value === "string" ? value : value[lang]);

const PREFIX =
  /^(?:Uncaught\s+)?(?:[A-Z][A-Za-z]*(?:Error|Exception)|Error|error|Exception|panic(?:ked)?(?: at [^:]*)?|failed|Failed)\s*(?:\[[^\]]*\]\s*)?:\s*/u;
const STACK_LINE = /^\s*(?:at\s|#\d+\s|\d+:\s+0x|stack backtrace:)/u;

const SECRETS: [RegExp, string][] = [
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu, "•••@•••"],
  [/(?:\/Users|\/home)\/[^/\s"'`]+/gu, "~"],
  [/[A-Za-z]:\\Users\\[^\\\s"'`]+/gu, "~"],
  [/\bBearer\s+[^\s"',;]+/giu, "Bearer •••"],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/gu, "•••"],
  [/\b(?:sk|pk|rk)-[\w-]{8,}/gu, "•••"],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{12,}|github_pat_\w{12,})/gu, "•••"],
  [/\bxox[abprs]-[\w-]{6,}/gu, "•••"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gu, "•••"],
  [/\bAIza[\w-]{20,}/gu, "•••"],
  [
    /\b((?:access|refresh|id|api|auth|client|session)?[_-]?(?:token|secret|password|passwd|api[_-]?key|apikey|key|authorization|cookie))(["']?\s*[:=]\s*["']?)[^\s"',;&)}]+/giu,
    "$1$2•••",
  ],
  [/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/gu, "•••"],
];

export function maskSecrets(text: string) {
  return SECRETS.reduce((out, [pattern, mask]) => out.replace(pattern, mask), text);
}

function rawMessage(error: unknown): string {
  if (error == null) return "";
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === "object") {
    const record = error as Record<string, unknown>;
    for (const key of ["message", "error", "reason", "detail"]) {
      const value = record[key];
      if (typeof value === "string" && value) return value;
      if (value && typeof value === "object") return rawMessage(value);
    }
    const json = JSON.stringify(error);
    return json === "{}" ? "" : json;
  }
  return String(error);
}

function stripPrefix(line: string) {
  let out = line.trim();
  for (let next = out.replace(PREFIX, ""); next !== out; next = out.replace(PREFIX, "")) out = next;
  return out.trim();
}

function cleaned(raw: string) {
  const lines = raw
    .split("\n")
    .filter((line) => line.trim() && !STACK_LINE.test(line))
    .map(stripPrefix)
    .filter(Boolean);
  return lines;
}

const TECHNICAL =
  /[A-Za-z]+(?:Error|Exception)\b|\b[a-z][a-z0-9]*_[a-z0-9_]+\b|::|[{}<>[\]`]|\bos error\b|\b[0-9a-f]{8}-[0-9a-f]{4}-|\b[0-9a-f]{12,}\b|\b[UWDCGB][A-Z0-9]{8,}\b|(?:^|[\s(])[~.]?\/[\w.-]+\/|https?:\/\/|\bstatus\s*\d{3}\b|\b(?:E[A-Z]{3,}|undefined|null|NaN)\b/u;
const ENGLISH_RUN = /(?:[A-Za-z']+\s+){3,}[A-Za-z']+/u;

function readable(line: string, lang: Language) {
  if (!line || line.length > 200 || TECHNICAL.test(line)) return false;
  const hangul = /[가-힣]/u.test(line);
  if (lang === "ko") return hangul && !ENGLISH_RUN.test(line);
  if (hangul) return false;
  const isEnglishSentence = /^[A-Z]/u.test(line) && /[.!?]$/u.test(line);
  const isPackSentence = Boolean(packCode) && /[^\p{ASCII}]/u.test(line) && /\p{L}/u.test(line);
  return isEnglishSentence || isPackSentence;
}

const ACCESSIBILITY =
  /PERM_DENIED|Privacy_Accessibility|Accessibility.*permission|System Settings.*Accessibility/iu;
export function needsAccessibility(error: unknown) {
  if (typeof error === "string") return ACCESSIBILITY.test(error);
  if (error instanceof Error) return ACCESSIBILITY.test(error.message);
  return typeof error === "object" && error !== null && ACCESSIBILITY.test(JSON.stringify(error));
}
const HINTS: [RegExp, Copy][] = [
  [
    /Enable conversation tab groups in the T2E Chrome extension popup/iu,
    {
      ko: "Chrome 확장 팝업에서 '대화 탭 그룹 허용'을 먼저 켜 주세요.",
      en: "Enable conversation tab groups in the T2E Chrome extension popup, then try again.",
    },
  ],
  [
    /request expired because the run has ended/iu,
    {
      ko: "실행이 이미 끝나서 이 요청에는 더 답할 수 없어요.",
      en: "The run already ended, so this request can no longer be answered.",
    },
  ],
  [
    /connector draft not found/iu,
    {
      ko: "커넥터 초안을 찾을 수 없어요. 커넥터를 다시 요청해 주세요.",
      en: "This connector draft can't be found. Ask for the connector again.",
    },
  ],
  [
    /draft was discarded/iu,
    {
      ko: "닫은 초안이에요. 커넥터를 다시 요청해 주세요.",
      en: "This draft was closed. Ask for the connector again.",
    },
  ],
  [
    /account available in this organization/iu,
    {
      ko: "이 조직에서 쓸 수 있는 계정을 골라 주세요.",
      en: "Choose an account this organization can use.",
    },
  ],
  [
    /unique uppercase credential variable/iu,
    {
      ko: "환경 변수 이름은 API_KEY처럼 대문자와 _KEY·_TOKEN·_SECRET 등으로 끝나는 고유한 이름을 써 주세요.",
      en: "Use a unique uppercase variable name ending with _KEY, _TOKEN, or _SECRET.",
    },
  ],
  [
    /select up to eight terminal keys/iu,
    {
      ko: "터미널 키는 한 번에 최대 8개까지 넣을 수 있어요.",
      en: "Select up to eight terminal keys.",
    },
  ],
  [
    /key is unavailable in this project organization/iu,
    {
      ko: "이 프로젝트 조직에서 쓸 수 있는 금고 키를 골라 주세요.",
      en: "Choose a vault key available in this project's organization.",
    },
  ],
  [
    /single text value up to 4 kib/iu,
    {
      ko: "터미널 키 값은 줄바꿈 없는 4KB 이하 문자열이어야 해요.",
      en: "Terminal keys must hold a single-line text value up to 4 KiB.",
    },
  ],
  [
    /storage changed/iu,
    {
      ko: "그사이 파일이 바뀌었어요. 정리할 항목을 다시 확인해 주세요.",
      en: "Files changed in the meantime. Review the selection again.",
    },
  ],
  [
    /cleanup review is no longer available/iu,
    {
      ko: "이미 정리했거나 확인한 지 15분이 지났어요. 정리할 항목을 다시 확인해 주세요.",
      en: "It was already cleaned or the 15-minute review expired. Review the selection again.",
    },
  ],
  [
    /\b429\b|rate.?limit|too many requests|quota/iu,
    { ko: "잠시 후 다시 시도해 주세요.", en: "Try again in a little while." },
  ],
  [
    /failed to fetch|network ?error|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|connection (?:refused|reset|closed)|timed? ?out|ETIMEDOUT|dns error|offline|unreachable/iu,
    {
      ko: "인터넷 연결을 확인한 뒤 다시 시도해 주세요.",
      en: "Check your internet connection and try again.",
    },
  ],
  [
    /\b401\b|\b403\b|unauthori[sz]ed|forbidden|invalid[_ ]grant|invalid[_ ]token|token (?:has )?expired|expired token|not (?:logged|signed) in|login required|authenticat/iu,
    {
      ko: "계정 연결을 확인하고 다시 로그인해 주세요.",
      en: "Check the account connection and sign in again.",
    },
  ],
  [
    /Install the ([A-Za-z0-9._-]+) CLI/iu,
    {
      ko: "먼저 필요한 AI CLI를 설치한 뒤 다시 확인해 주세요.",
      en: "Install the required AI CLI first, then check again.",
    },
  ],
  [
    ACCESSIBILITY,
    {
      ko: "Mac 앱 제어를 쓰려면 시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용에서 티투이를 켜 주세요.",
      en: "Enable T2E in System Settings → Privacy & Security → Accessibility to control Mac apps.",
    },
  ],
  [
    /EACCES|EPERM|permission denied|operation not permitted|access is denied/iu,
    { ko: "파일 접근 권한을 확인해 주세요.", en: "Check the file access permissions." },
  ],
  [
    /ENOSPC|no space left|disk full/iu,
    { ko: "저장 공간을 비운 뒤 다시 시도해 주세요.", en: "Free up disk space and try again." },
  ],
  [
    /ENOENT|no such file|not found|\b404\b/iu,
    {
      ko: "대상이 옮겨졌거나 지워졌는지 확인해 주세요.",
      en: "Check whether it was moved or deleted.",
    },
  ],
];
const RETRY: Copy = { ko: "잠시 후 다시 시도해 주세요.", en: "Try again in a moment." };
const FAILED: Copy = { ko: "작업을 마치지 못했어요.", en: "That didn't finish." };

function hintLanguage(failed: Copy, lang: Language): Language {
  if (typeof failed !== "string") return lang;
  return /[가-힣]/u.test(failed) ? "ko" : "en";
}

function withHint(lead: string, hint: Copy, lang: Language) {
  if (/[.!?]\s+\S/u.test(lead)) return lead;
  return `${lead} ${copy(hint, lang)}`;
}

const UNLINKED_COPY = {
  en: "The source file no longer contains the linked conversation.",
  ko: "외부 대화와 이어지는 지점을 찾지 못했어요. 기존 기록은 유지했어요.",
};

export function isExternalSessionUnlinked(error: unknown) {
  const raw = rawMessage(unwrapError(error));
  if (raw === "t2e:external:unlinked") return true;
  const legacy = stripPrefix(raw);
  return legacy === UNLINKED_COPY.ko || legacy === UNLINKED_COPY.en;
}

export function errorText(
  error: unknown,
  failed: Copy = FAILED,
  lang: Language = displayLanguage(),
): ErrorText {
  if (isExternalSessionUnlinked(error)) return { text: copy(UNLINKED_COPY, lang) };
  if (isErrorText(error)) return error;
  const unwrapped = unwrapError(error);
  const record =
    typeof unwrapped === "object" && unwrapped !== null && !(unwrapped instanceof Error)
      ? (unwrapped as Record<string, unknown>)
      : null;
  const explicitCode = record && isErrorCode(record.code) ? record.code : undefined;
  const raw = rawMessage(unwrapped);
  const rawDetail = record && typeof record.detail === "string" ? record.detail : "";
  const lines = cleaned(raw);
  const detailLines = rawDetail ? cleaned(rawDetail) : lines;
  const detail = maskSecrets(detailLines.join("\n")) || undefined;
  const first = lines[0] ?? "";
  const hintLang = hintLanguage(failed, lang);
  const matchedHint = HINTS.find(([pattern]) => pattern.test(raw))?.[1];
  const hint = (explicitCode ? CODE_MESSAGES[explicitCode] : undefined) ?? matchedHint ?? RETRY;
  const lead = copy(failed, lang);
  const canShowOriginal = !explicitCode && lines.length === 1 && readable(first, lang);
  const text = canShowOriginal ? first : withHint(lead, hint, hintLang);
  return detail && detail !== text ? { text, detail } : { text };
}

const CODE_PATTERNS: [ErrorCode, RegExp][] = [
  [
    "approval_expired",
    /request expired because the run has ended|cleanup review is no longer available/iu,
  ],
  [
    "org_scope",
    /available in this (?:project )?organization|other organization|different organization/iu,
  ],
  ["cli_missing", /Install the .+ CLI|command .+ not found/iu],
  [
    "auth_required",
    /\b401\b|\b403\b|unauthori[sz]ed|forbidden|invalid[_ ]grant|invalid[_ ]token|token (?:has )?expired|expired token|not (?:logged|signed) in|login required|authenticat/iu,
  ],
  ["timeout", /timed? ?out|ETIMEDOUT/iu],
  [
    "offline",
    /failed to fetch|network ?error|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|connection (?:refused|reset|closed)|dns error|offline|unreachable/iu,
  ],
  ["cancelled", /\bcancell?ed\b|\baborted\b/iu],
  ["not_found", /ENOENT|no such file|not found|\b404\b/iu],
  ["conflict", /storage changed|already exists|conflict|\b409\b/iu],
  ["read_only", /read[- ]only/iu],
  [
    "validation",
    /unique uppercase credential variable|select up to eight|single text value|invalid|required/iu,
  ],
];

export function detectErrorCode(error: unknown): ErrorCode {
  const unwrapped = unwrapError(error);
  if (typeof unwrapped === "object" && unwrapped !== null) {
    const code = (unwrapped as { code?: unknown }).code;
    if (isErrorCode(code)) return code;
  }
  const raw = rawMessage(unwrapped);
  return CODE_PATTERNS.find(([, pattern]) => pattern.test(raw))?.[0] ?? "internal";
}

export function ok<T>(data: T): AppResult<T> {
  return { ok: true, data };
}

export function err(error: unknown, fallback: Copy = FAILED): { ok: false; error: AppError } {
  const code = detectErrorCode(error);
  const shown = errorText(error, fallback);
  return {
    ok: false,
    error: {
      code,
      message: shown.text,
      ...(shown.detail ? { detail: shown.detail } : {}),
    },
  };
}

export function isMissingCommand(error: unknown, command: string) {
  const raw = rawMessage(unwrapError(error));
  return (
    raw.includes(`Command ${command} not found`) ||
    raw.includes(`Unexpected fixture host command: ${command}`) ||
    new RegExp(
      `(?:command\\s+${command}\\s+not\\s+found|unknown\\s+command\\s+${command})`,
      "iu",
    ).test(raw)
  );
}

export function errorMessage(error: unknown, failed?: Copy, lang?: Language) {
  return errorText(error, failed, lang).text;
}

export function isErrorText(value: unknown): value is ErrorText {
  return (
    typeof value === "object" &&
    value !== null &&
    !(value instanceof Error) &&
    typeof (value as ErrorText).text === "string" &&
    Object.keys(value).every((key) => key === "text" || key === "detail")
  );
}

export function ignoreOptional(work: Promise<unknown>): void {
  void work.then(
    () => undefined,
    () => undefined,
  );
}

export function optionalSync<T, F = undefined>(work: () => T, fallback?: F): T | F {
  try {
    return work();
  } catch {
    return fallback as F;
  }
}

export async function optionalRead<T, F = undefined>(
  work: Promise<T> | (() => T | Promise<T>),
  fallback?: F,
): Promise<T | F> {
  try {
    return await (typeof work === "function" ? work() : work);
  } catch {
    return fallback as F;
  }
}
