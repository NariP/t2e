export type Language = "ko" | "en";
export type Copy = string | { ko: string; en: string };
export type ErrorText = { text: string; detail?: string };

let chosen: Language | undefined;
export const displayLanguage = (): Language =>
  chosen ??
  (typeof document !== "undefined" && document.documentElement.lang.startsWith("en") ? "en" : "ko");
export function setDisplayLanguage(next: Language) {
  chosen = next;
  if (typeof document !== "undefined") document.documentElement.dataset.displayLanguage = next;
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
  return !hangul && /^[A-Z]/u.test(line) && /[.!?]$/u.test(line);
}

const HINTS: [RegExp, Copy][] = [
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

export function errorText(
  error: unknown,
  failed: Copy = FAILED,
  lang: Language = displayLanguage(),
): ErrorText {
  if (isErrorText(error)) return error;
  const raw = rawMessage(error);
  const lines = cleaned(raw);
  const detail = maskSecrets(lines.join("\n")) || undefined;
  const first = lines[0] ?? "";
  const hintLang = typeof failed === "string" ? (/[가-힣]/u.test(failed) ? "ko" : "en") : lang;
  const hint = HINTS.find(([pattern]) => pattern.test(raw))?.[1] ?? RETRY;
  const lead = copy(failed, lang);
  const text =
    lines.length === 1 && readable(first, lang)
      ? first
      : /[.!?]\s+\S/u.test(lead)
        ? lead
        : `${lead} ${copy(hint, hintLang)}`;
  return detail && detail !== text ? { text, detail } : { text };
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
