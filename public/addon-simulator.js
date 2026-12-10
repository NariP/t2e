function createSimulator() {
  const config = JSON.parse(decodeURIComponent(location.hash.slice(1)));
  const bounded = (value) => Number.isInteger(value) && value >= 0 && value <= 1000000;
  if (
    config.type !== "simulator" ||
    typeof config.label !== "string" ||
    config.label.length > 4096 ||
    ![config.min, config.max, config.initial].every(bounded) ||
    config.min >= config.max ||
    config.initial < config.min ||
    config.initial > config.max ||
    !Array.isArray(config.values) ||
    config.values.length < 2 ||
    config.values.length > 64 ||
    !config.values.every(bounded)
  ) throw Error("Invalid simulator");
  const input = document.querySelector("input");
  document.getElementById("label").textContent = config.label;
  input.min = String(config.min);
  input.max = String(config.max);
  input.value = String(config.initial);
  const scale = Math.max(1, ...config.values) * config.max;
  function draw() {
    const multiplier = Number(input.value);
    document.querySelector("output").textContent = String(multiplier);
    const points = config.values.map((value, i) => {
      const x = 300 * i / (config.values.length - 1);
      const y = 100 - 95 * value * multiplier / scale;
      return `${x},${y}`;
    });
    document.querySelector("polyline").setAttribute("points", points.join(" "));
  }
  input.addEventListener("input", draw);
  draw();
}
try { createSimulator(); }
catch { document.body.textContent = "This chart definition is invalid."; }
