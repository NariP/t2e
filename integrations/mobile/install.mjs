export function installUi(win) {
  const doc = win.document;
  const select = doc.getElementById("theme");
  const button = doc.getElementById("install");
  const help = doc.getElementById("install-help");
  let pending = null;
  function theme(value) {
    const mode = ["dark", "light", "system"].includes(value) ? value : "system";
    doc.documentElement.dataset.theme = mode;
    select.value = mode;
    const dark =
      mode === "dark" ||
      (mode === "system" && win.matchMedia?.("(prefers-color-scheme: dark)").matches);
    doc
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", dark ? "#243441" : "#ffffff");
  }
  try {
    theme(win.localStorage.getItem("t2e.remote.theme"));
  } catch {
    theme("system");
  }
  select.onchange = () => {
    theme(select.value);
    try {
      win.localStorage.setItem("t2e.remote.theme", select.value);
    } catch {}
  };
  win
    .matchMedia?.("(prefers-color-scheme: dark)")
    .addEventListener("change", () => theme(select.value));
  const standalone = win.matchMedia?.("(display-mode: standalone)");
  const installed = () => {
    button.hidden = true;
    pending = null;
    help.textContent = "";
  };
  if (standalone?.matches || win.navigator.standalone) installed();
  standalone?.addEventListener("change", (e) => {
    if (e.matches) installed();
  });
  win.addEventListener("appinstalled", installed);
  win.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    pending = event;
    button.hidden = false;
  });
  button.onclick = async () => {
    const event = pending;
    pending = null;
    if (event) {
      try {
        await event.prompt();
        await event.userChoice;
        return;
      } catch {}
    }
    help.textContent =
      "Use Share or your browser menu, then choose Add to Home Screen or Install app.";
  };
  if (win.isSecureContext && win.navigator.serviceWorker)
    win.navigator.serviceWorker.register("/sw.js").catch(() => {});
}
