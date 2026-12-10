(action, video) => {
  const panel = document.querySelector("ytd-playlist-panel-renderer, ytm-playlist-panel-renderer");
  const buttons = Array.from((panel || document).querySelectorAll("button[aria-label]"));
  const label = (b) => b?.getAttribute("aria-label") || "";
  const states = {
    "재생목록 연속 재생": "off",
    "동영상 연속 재생": "all",
    "연속 재생 사용 중지": "one",
    "Loop playlist": "off",
    "Loop video": "all",
    "Turn off loop": "one",
  };
  const loop = buttons.find((b) => label(b) in states);
  const shuffle = buttons.find((b) => /^(재생목록 셔플|Shuffle playlist)$/.test(label(b)));
  const pressed = (el) => el?.getAttribute("aria-pressed") === "true";
  const usable = (el) => !!el && !el.disabled && el.getAttribute("aria-disabled") !== "true";
  const playlist = new URL(location.href).searchParams.has("list");
  const preferenceKey = "t2e.youtube.repeat";
  let preferred = "all";
  try {
    const saved = sessionStorage.getItem(preferenceKey);
    if (["off", "all", "one"].includes(saved)) preferred = saved;
  } catch {}
  const listId = new URL(location.href).searchParams.get("list");
  if (playlist && usable(loop) && window.__t2eRepeatList !== listId && action !== "repeat") {
    if (states[label(loop)] !== preferred) loop.click();
    if (states[label(loop)] === preferred) window.__t2eRepeatList = listId;
  }
  if (action === "repeat") {
    if (playlist && usable(loop)) {
      video.loop = false;
      const next = { off: "all", all: "one", one: "off" }[states[label(loop)]];
      loop.click();
      window.__t2eRepeatList = listId;
      try {
        sessionStorage.setItem(preferenceKey, next);
      } catch {}
    } else video.loop = !video.loop;
  }
  if (action === "shuffle") {
    if (!playlist || !usable(shuffle))
      return { error: "재생목록을 연 뒤 셔플을 사용할 수 있어요." };
    shuffle.click();
  }
  return {
    repeat: video.loop ? "one" : playlist && loop ? states[label(loop)] : "off",
    shuffle: playlist && pressed(shuffle),
    canRepeatAll: playlist && usable(loop),
    canShuffle: playlist && usable(shuffle),
  };
};
