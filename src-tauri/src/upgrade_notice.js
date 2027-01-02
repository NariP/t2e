(function (model) {
  var root = document.documentElement;
  var korean = model.language === "ko";
  root.lang = korean ? "ko" : "en";
  root.dataset.theme = model.theme;
  document.querySelectorAll("[data-ko]").forEach(function (node) {
    if (!node.dataset.en) node.dataset.en = node.textContent;
    node.textContent = korean ? node.dataset.ko : node.dataset.en;
  });
  var steps = Array.isArray(model.steps) ? model.steps : [];
  var current = typeof model.current === "number" ? model.current : -1;
  document.querySelector("[data-steps]").hidden = steps.length === 0;
  document.querySelectorAll("[data-step]").forEach(function (node) {
    var at = steps.indexOf(node.dataset.step);
    node.hidden = at < 0;
    node.dataset.state = at < 0 || at > current ? "todo" : at < current ? "done" : "now";
  });
});
