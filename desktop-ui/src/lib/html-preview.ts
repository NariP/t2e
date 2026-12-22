export const isHtmlPath = (path: string) => /\.html?$/i.test(path);

const ALLOWED = ["allow-scripts", "allow-forms", "allow-modals"];
export function pageSandbox(phone: boolean) {
  return (phone ? ALLOWED : [...ALLOWED, "allow-same-origin"]).join(" ");
}
