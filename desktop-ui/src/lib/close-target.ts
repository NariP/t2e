export function closesPanel(doc: Document = document) {
  return !doc.querySelector(".desk-pane") || !!doc.activeElement?.closest("#workbench-panel");
}
