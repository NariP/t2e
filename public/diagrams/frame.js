const figure = document.getElementById("figure");
const notice = document.querySelector("output");
let sequence = 0;
mermaid.initialize({
  startOnLoad: false,
  securityLevel: "strict",
  suppressErrorRendering: true,
  maxTextSize: 20000,
  maxEdges: 250,
  htmlLabels: false,
  flowchart: { htmlLabels: false },
});
window.addEventListener("message", async (event) => {
  if (event.source !== window.parent || event.data?.type !== "t2e-diagram") return;
  const source = event.data.source;
  if (typeof source !== "string" || source.length > 20000) return;
  const current = ++sequence;
  try {
    const result = await mermaid.render(`diagram-${current}`, source);
    if (current !== sequence) return;
    const svg = new DOMParser().parseFromString(result.svg, "image/svg+xml").documentElement;
    if (svg.localName !== "svg") throw Error();
    for (const el of svg.querySelectorAll("script, a, foreignObject, iframe, image, object"))
      el.remove();
    figure.replaceChildren(document.importNode(svg, true));
    notice.textContent = "";
  } catch {
    if (current !== sequence) return;
    figure.replaceChildren();
    notice.textContent = "Cannot render this diagram.";
  }
});
