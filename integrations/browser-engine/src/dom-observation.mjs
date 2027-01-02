import { terms } from "./recognition.mjs";
import { EMPTY } from "./shared-page.mjs";

function trackEditors() {
  const key = Symbol.for("browser.edits");
  if (document[key]) return document[key];
  const originals = new WeakMap();
  document[key] = originals;
  document.addEventListener(
    "beforeinput",
    ({ target }) => {
      if (target.isContentEditable && !originals.has(target))
        originals.set(target, target.innerHTML);
    },
    true,
  );
  return originals;
}

export const UNSAVED = `() => {
  const originals=(${trackEditors})();
  const skipped=e=>e.disabled||e.readOnly||(e.type!=="file"&&!e.getClientRects().length)||
    e.closest("search,[role=search],[role=searchbox],form[method=get i]");
  return [...document.querySelectorAll("input,textarea,select,[contenteditable]")].some(e=>{
    if(skipped(e))return false;
    if(e.isContentEditable) return originals.has(e)&&originals.get(e)!==e.innerHTML;
    if(e.tagName==="SELECT"){
      const opts=[...e.options];
      const implicit=!e.multiple&&!opts.some(o=>o.defaultSelected);
      return opts.some(o=>o.selected!==(implicit?o===opts.find(v=>!v.disabled):o.defaultSelected));
    }
    if(e.type==="radio"||e.type==="checkbox") return e.checked!==e.defaultChecked;
    if(["hidden","submit","button","reset","image","search"].includes(e.type))return false;
    if(["range","color"].includes(e.type)){
      const initial=document.createElement("input");
      initial.type=e.type;
      initial.min=e.min;
      initial.max=e.max;
      initial.step=e.step;
      initial.defaultValue=e.defaultValue;
      return e.value!==initial.value;
    }
    return e.defaultValue!==undefined&&e.value!==e.defaultValue;
  });
}`;

function bindTargets(guard, countUnits) {
  const doc = document;
  const targets = new WeakMap();
  const rowSelector =
    "tr,li,article,[role=row],[role=listitem],[data-id],[data-key],[data-row-id],[data-item-id]";
  const countSuffix = new RegExp(
    String.raw`(?:[（(]\s*|\s+)\d+\s*(?:${countUnits})?\s*[）)]?$`,
    "u",
  );
  const identity = (e) => [
    e.id,
    e.getAttribute("data-id"),
    e.getAttribute("data-key"),
    e.getAttribute("data-row-id"),
    e.getAttribute("data-item-id"),
    e.getAttribute("aria-rowindex"),
  ];
  function key(e, row, publication = false) {
    const normalize = (value) => (publication ? value?.replace(countSuffix, "").trim() : value);
    const label = e.isContentEditable ? "" : normalize(e.innerText);
    const target = [
      identity(e),
      e.type,
      e.name,
      e.getAttribute("role"),
      normalize(e.getAttribute("aria-label")),
      e.getAttribute("title"),
      e.getAttribute("placeholder"),
      e.getAttribute("href"),
      e.getAttribute("download"),
      e.getAttribute("formaction"),
      e.form?.action,
      e.form?.method,
      e.disabled,
      e.multiple,
      e.getAttribute("aria-disabled"),
      label,
    ];
    if (row) target.push(identity(row));
    return JSON.stringify(target);
  }
  function context(e, row) {
    let root = row || e.parentElement;
    for (let i = 0; root && root !== document.body && i < 6; i++, root = root.parentElement) {
      if (root.textContent.length > 5000) return null;
      const clone = root.cloneNode(true);
      for (const n of clone.querySelectorAll(
        "button,input,textarea,select,[role=button],[contenteditable],time,[role=timer],[role=status],[aria-live],script,style",
      ))
        n.remove();
      const text = clone.textContent
        .replace(/\b\d{1,2}:\d{2}:\d{2}\b/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (text || row) return text;
    }
    return "";
  }
  const ids = new Map();
  for (const box of document.querySelectorAll("input[type=checkbox],[role=checkbox]")) {
    const row = box.closest(rowSelector) || box.labels?.[0];
    const name = row?.innerText?.replace(/\s+/g, " ").trim();
    if (!name) continue;
    const id =
      row.dataset.itemId ||
      row.dataset.rowId ||
      row.dataset.id ||
      row.id ||
      box.id ||
      box.getAttribute("value");
    if (!ids.has(name)) ids.set(name, new Set());
    ids.get(name).add(id);
  }
  guard.sameItem = (name, id) => !ids.has(name) || ids.get(name).has(id);
  for (const control of guard.state.controls) {
    const e = document.querySelector(control.selector);
    if (!e) continue;
    const row = e.closest(rowSelector);
    targets.set(e, { row, key: key(e, row), button: key(e, row, true), context: context(e, row) });
  }
  guard.currentDocument = () => document === doc;
  guard.actionMatches = (e, publication) => {
    const old = targets.get(e);
    if (!old) return guard.matches(e);
    if (
      !guard.sameDocument() ||
      !e.isConnected ||
      old.row !== e.closest(rowSelector) ||
      (publication ? old.button : old.key) !== key(e, old.row, publication)
    )
      return false;
    if (publication) return true;
    if (old.context === null) return guard.matches(e);
    return old.context === context(e, old.row);
  };
  return guard;
}
export const CAPTURE = `options=>{
  const guard=(${EMPTY.capture})(options);
  if(!options.retain)return guard;
  (${trackEditors})();
  return (${bindTargets})(guard, ${JSON.stringify(terms("count_units"))});
}`;
