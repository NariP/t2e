import { isDeepStrictEqual } from "node:util";
import { ValueError, monotonic, pageFn, sleep } from "./runtime.mjs";
import { WORKFLOW_RUNTIME, workflow } from "./workflow-knowledge.mjs";

export const ROWS =
  "root => {\n const rule=WORKFLOW_RUNTIME;\n if(!rule)throw new Error('No verified review knowledge for this page');\n const cfg=rule.review, columns=cfg.columns, kinds=rule.entities.types;\n const idSelector=kinds.map(k=>'['+k.attribute+']').concat('a[href]').join(',');\n const entityNodes=row=>[...(row.matches(idSelector)?[row]:[]),...row.querySelectorAll(idSelector)];\n const visible=e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden';\n const boxesIn=e=>[...e.querySelectorAll('input[type=checkbox],[role=checkbox]')];\n const headerType=e=>{\n   const labels=[...e.children].map(x=>(x.innerText||'').trim());\n   if(labels.length!==columns.count||!Object.entries(columns.labels).every(([i,values])=>values.includes(labels[Number(i)]))||boxesIn(e).length!==1)return null;\n   return columns.types[labels[columns.name]]||null;\n };\n const flat=new Map();\n // Unnamed cell groups use configured adjacent headers to establish identity.\n const headers=[...root.querySelectorAll(cfg.headerSelector)].filter(e=>visible(e)&&headerType(e));\n for(const host of new Set([...root.querySelectorAll(cfg.cellSelector)].map(c=>c.parentElement))){\n   const children=[...host.children];\n   if(!children.every(x=>x.matches(cfg.cellSelector)))continue;\n   let parent=host.parentElement,type=null,header=null;\n   while(parent&&root.contains(parent)){\n     const found=headers.filter(h=>parent.contains(h));\n     if(found.length){if(found.length===1){header=found[0];type=headerType(header);}break;}\n     if(parent===root)break;parent=parent.parentElement;\n   }\n   if(!type)continue;\n   // Group absolute-positioned cells by rendered geometry, not DOM order.\n   const groups=[];\n   for(const cell of children.filter(visible)){\n     const r=cell.getBoundingClientRect();let group=groups.find(g=>Math.abs(g.top-r.top)<1&&Math.abs(g.bottom-r.bottom)<1);\n     if(!group){group={top:r.top,bottom:r.bottom,cells:[]};groups.push(group);}group.cells.push(cell);\n   }\n   const candidates=children.length===columns.count?[children]:groups.map(g=>g.cells.sort((a,b)=>a.getBoundingClientRect().left-b.getBoundingClientRect().left));\n   for(const cells of candidates){\n     if(cells.length!==columns.count||boxesIn(cells[columns.selection]).length!==1||cells.some((c,i)=>i!==columns.selection&&boxesIn(c).length)||!(cells[columns.name].innerText||'').trim())continue;\n     if(children.length!==columns.count&&!cells.every((c,i)=>{const r=c.getBoundingClientRect(),h=header.children[i].getBoundingClientRect();return Math.abs(r.left-h.left)<2&&Math.abs(r.right-h.right)<2;}))continue;\n     const key=children.length===columns.count?host:cells[columns.selection];\n     flat.set(key,{cells,type,name:(cells[columns.name].innerText||'').trim(),change:(cells[columns.change].innerText||'').trim(),error:(cells[columns.error].innerText||'').trim()});\n   }\n }\n const parts=row=>flat.get(row)?.cells||[row];\n const contains=(row,node)=>parts(row).some(p=>p===node||p.contains(node));\n const query=(row,selector)=>parts(row).flatMap(p=>[...(p.matches(selector)?[p]:[]),...p.querySelectorAll(selector)]);\n let rows=[...root.querySelectorAll(cfg.rowSelector)].filter(visible);\n rows=rows.filter(r=>!rows.some(x=>x!==r&&r.contains(x)));\n for(const row of [...headers,...flat.keys()])if(!rows.some(r=>r===row||r.contains(row)))rows.push(row);\n // For cards without row semantics, use the smallest\n // ancestor containing exactly one checkbox and an observed entity identity.\n for(const box of root.querySelectorAll('input[type=checkbox],[role=checkbox]')) {\n   if(!visible(box)||rows.some(r=>contains(r,box)))continue;\n   let p=box.parentElement;\n   while(p&&p!==root){\n     if(p.querySelectorAll('input[type=checkbox],[role=checkbox]').length!==1)break;\n     if(entityNodes(p).some(n=>kinds.some(k=>n.hasAttribute(k.attribute))||kinds.some(k=>k.queryKeys.some(key=>{try{return new URL(n.href,location.href).searchParams.has(key)}catch{return false}})))){rows.push(p);break;}\n     p=p.parentElement;\n   }\n }\n // Position inside the scrolled content: a virtual list keeps each item at the same offset while it recycles DOM nodes.\n const scrollerOf=e=>{for(let p=e.parentElement;p;p=p.parentElement){if(p.clientHeight>0&&p.scrollHeight>p.clientHeight+4&&['auto','scroll'].includes(getComputedStyle(p).overflowY))return p;if(p===root)return null;}return null};\n const slotOf=row=>{const first=parts(row)[0],sc=scrollerOf(first);if(!sc)return null;const r=first.getBoundingClientRect();if(r.height<1)return null;return Math.round((r.top-sc.getBoundingClientRect().top+sc.scrollTop)/r.height);};\n const result=rows.map(row=>{\n   const text=parts(row).map(p=>(p.innerText||'').trim()).join('\\n');const entities=[];\n   const add=(type,id)=>{if(new RegExp('^(?:'+rule.entities.idPattern+')$').test(id||'')&&!entities.some(x=>x.type===type&&x.id===id))entities.push({type,id})};\n   for(const e of query(row,idSelector)) {\n     for(const kind of kinds)add(kind.type,e.getAttribute(kind.attribute));\n     if(e.hasAttribute('href'))try{const u=new URL(e.href,location.href);for(const kind of kinds)for(const k of kind.queryKeys)for(const v of (u.searchParams.get(k)||'').split(','))add(kind.type,v);}catch{}\n   }\n   const boxes=query(row,'input[type=checkbox],[role=checkbox]').filter(visible);\n   const header=!!row.querySelector('[role=columnheader],th')||headers.includes(row);\n   const selected=boxes.some(e=>e.checked||e.getAttribute('aria-checked')==='true');\n   const mixed=boxes.some(e=>e.indeterminate||e.getAttribute('aria-checked')==='mixed');\n   const container=row.closest('[aria-rowcount],[aria-setsize]');\n   const classified=flat.get(row);const review=classified?{type:classified.type,name:classified.name,change:classified.change,error:classified.error}:null;\n   return {text,entities,review,ids:[...new Set([...entities.map(x=>x.id),...text.matchAll(new RegExp(rule.entities.textIdPattern,'g'))].map(x=>typeof x==='string'?x:x[0]))],selected,mixed,header,hasCheckbox:boxes.length>0,\n     index:Number(row.getAttribute('aria-rowindex')||row.getAttribute('aria-posinset'))||null,\n     total:Number(row.getAttribute('aria-setsize')||container?.getAttribute('aria-rowcount')||container?.getAttribute('aria-setsize'))||null,\n     group:container?[...root.querySelectorAll('[aria-rowcount],[aria-setsize]')].indexOf(container):-1,\n     slot:header?null:slotOf(row),\n     status:query(row,'[role=status],[role=gridcell],td').map(e=>(e.innerText||'').trim())};\n });\n // Unclassified checkboxes cannot be silently ignored (except semantic headers).\n const options=[];\n const unknown=boxesIn(root).filter(visible).filter(b=>!rows.some(r=>contains(r,b))).filter(b=>{\n   const label=(b.closest('label')?.innerText||'').trim();\n   if(cfg.ignoredOptions.includes(label)){\n     options.push({label,checked:!!b.checked||b.getAttribute('aria-checked')==='true',mixed:!!b.indeterminate||b.getAttribute('aria-checked')==='mixed'});return false;\n   }\n   return true;\n }).length;\n return {rows:result,unknown,options,busy:[...root.querySelectorAll('[aria-busy=true],[role=progressbar]')].some(visible),counts:[...root.querySelectorAll('[aria-rowcount],[aria-setsize]')].map(e=>[e.getAttribute('aria-rowcount'),e.getAttribute('aria-setsize')])};\n}".replace(
    "WORKFLOW_RUNTIME",
    () => WORKFLOW_RUNTIME,
  );
const PICK = (result, rows, query, visible, want) => {
  const lines = (t) =>
    String(t)
      .split(/\r\n|[\n\r\v\f]/)
      .map((x) => x.trim());
  const wanted = (r) =>
    want.some((w) =>
      r.review
        ? r.review.name === w.name && (!w.type || r.review.type === w.type)
        : lines(r.text).includes(w.name),
    );
  for (let i = 0; i < result.length; i++) {
    const r = result[i];
    if (r.header || !r.hasCheckbox || r.mixed || r.selected === wanted(r)) continue;
    const box = query(rows[i], "input[type=checkbox],[role=checkbox]").filter(visible)[0];
    if (box) return box;
  }
  return null;
};
export const TOGGLE = ROWS.replace(/^root => \{/, "(root,want) => {").replace(
  "return {rows:result,",
  () =>
    `if(want)return (${PICK.toString()})(result,rows,query,visible,want);\n return {rows:result,`,
);

const SCROLLERS =
  "e=>[e,...e.querySelectorAll('*')].filter(x=>x.clientHeight>0&&x.scrollHeight>x.clientHeight+4&&['auto','scroll'].includes(getComputedStyle(x).overflowY))";
const BIND =
  "(dialog,baseline)=>{\n      const read=READ_ROWS;let dirty=false;\n      const valid=()=>dialog.isConnected&&JSON.stringify(read(dialog))===JSON.stringify(baseline);\n      const observer=new MutationObserver(()=>{if(!valid())dirty=true});\n      observer.observe(dialog,{subtree:true,childList:true,attributes:true,characterData:true});\n      const changed=()=>{if(!valid())dirty=true};dialog.addEventListener('input',changed,true);dialog.addEventListener('change',changed,true);\n      return {dialog,valid:()=>!dirty&&valid(),dispose:()=>{observer.disconnect();dialog.removeEventListener('input',changed,true);dialog.removeEventListener('change',changed,true)}};\n    }";

function order(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
export function rowKey(row) {
  if (row.index !== null && row.total !== null) return ["index", row.group, row.index];
  if (row.entities.length)
    return [
      "entity",
      row.entities
        .map((e) => [e.type, e.id])
        .sort((a, b) => order(a[0], b[0]) || order(a[1], b[1])),
    ];
  return ["text", row.text, row.header, row.slot ?? null, row.review?.type ?? null];
}
const keyOf = (row) => JSON.stringify(rowKey(row));

export function proveUnindexedCoverage(rows, resident) {
  const permanent = resident.length
    ? new Set([...resident[0]].filter((k) => resident.every((keys) => keys.has(k))))
    : new Set();
  const moving = resident.map((keys) => new Set([...keys].filter((k) => !permanent.has(k))));
  for (const key of new Set(moving.flatMap((keys) => [...keys]))) {
    const kind = JSON.parse(key)[0];
    const row = rows.get(key);
    if (
      !["entity", "index"].includes(kind) &&
      !row.header &&
      (row.slot === null || row.slot === undefined)
    ) {
      throw new ValueError(
        "Virtual review row has no ID, index or stable position; narrow selection first",
      );
    }
  }
  const body = (keys) => new Set([...keys].filter((k) => !rows.get(k)?.header));
  for (let i = 0; i + 1 < resident.length; i++) {
    const before = body(resident[i]);
    const after = body(resident[i + 1]);
    const same = before.size === after.size && [...before].every((k) => after.has(k));
    if (!same && ![...before].some((k) => after.has(k))) {
      throw new ValueError(
        "Virtual review needs a declared row count and every row index: scrolling skipped rows that could not be observed; narrow selection first",
      );
    }
  }
}

const sameRows = (a, b) =>
  a.size === b.size && [...a].every(([k, v]) => b.has(k) && isDeepStrictEqual(b.get(k), v));

async function scanVisible(dialog) {
  const scrollers = await dialog.evaluateHandle(pageFn(SCROLLERS));
  const properties = await scrollers.getProperties();
  const handles = [...properties].filter(([k]) => /^\d+$/.test(k)).map(([, h]) => h);
  if (handles.length > 8) {
    for (const h of handles) await h.dispose();
    await scrollers.dispose();
    throw new ValueError("Review has too many scroll regions; narrow the review");
  }
  const original = [];
  for (const h of handles) original.push(await h.evaluate((e) => e.scrollTop));
  const deadline = monotonic() + 35;
  const sample = async (allRows, resident) => {
    if (monotonic() > deadline) throw new ValueError("Review scan timed out; nothing published");
    const state = await dialog.evaluate(pageFn(ROWS));
    if (state.unknown)
      throw new ValueError(
        `Review has ${state.unknown} unclassified checkbox(es). Inspect the review structure; repeating this publish request will not help. Nothing published.`,
      );
    if (state.busy)
      throw new ValueError(
        "Review is still loading. Wait for the review loading indicator to disappear, then inspect once. Nothing published.",
      );
    if (state.options.some((o) => o.checked || o.mixed))
      throw new ValueError(
        "Disable the review option that allows invalid items before publishing the intended rows. Nothing published.",
      );
    const current = new Map();
    for (const row of state.rows) {
      const key = keyOf(row);
      if (current.has(key))
        throw new ValueError("Review has ambiguous duplicate rows; nothing published");
      current.set(key, row);
      if (allRows.has(key) && !isDeepStrictEqual(allRows.get(key), row))
        throw new ValueError("Review selection or values changed during scan; inspect again");
      allRows.set(key, row);
    }
    if (state.rows.some((r) => !r.header)) resident.push(new Set(current.keys()));
    return state;
  };
  const metrics = (h) =>
    h.evaluate((e) => ({ top: e.scrollTop, height: e.scrollHeight, view: e.clientHeight }));
  const rendered = (state) =>
    JSON.stringify(
      state.rows
        .filter((r) => !r.header)
        .map(keyOf)
        .sort(),
    );
  const settled = async () => {
    let last = null;
    for (let i = 0; i < 20; i++) {
      const now = rendered(await dialog.evaluate(pageFn(ROWS)));
      if (now === last && now !== "[]") return;
      last = now;
      await sleep(0.05);
    }
  };
  const loose = (all, keys) =>
    [...keys].filter((k) => {
      const r = all.get(k);
      return r && !r.header && r.total === null;
    });
  const overlaps = (all, a, b) => {
    const x = loose(all, a);
    const y = loose(all, b);
    return !x.length || !y.length || y.some((k) => x.includes(k));
  };
  const sweep = async () => {
    const rows = new Map();
    const resident = [];
    for (const h of handles)
      await h.evaluate((e) => {
        e.scrollTop = 0;
      });
    if (handles.length) await settled();
    await sample(rows, resident);
    for (const h of handles) {
      let finished = false;
      let factor = 0.75;
      for (let i = 0; i < 100; i++) {
        const before = await metrics(h);
        if (before.view <= 0) throw new ValueError("Review scroll region changed; inspect again");
        let step = Math.max(1, before.view * factor);
        await h.evaluate((e, d) => {
          e.scrollTop = Math.min(e.scrollTop + d, e.scrollHeight - e.clientHeight);
        }, step);
        await settled();
        await sample(rows, resident);
        let tries = 0;
        for (; tries < 3 && !overlaps(rows, resident.at(-2), resident.at(-1)); tries++) {
          resident.pop();
          step /= 2;
          factor = Math.max(0.1, factor / 2);
          await h.evaluate((e, d) => {
            e.scrollTop = Math.max(0, e.scrollTop - d);
          }, step);
          await settled();
          await sample(rows, resident);
        }
        if (!overlaps(rows, resident.at(-2), resident.at(-1))) {
          throw new ValueError(
            "Virtual review needs a declared row count and every row index: scrolling skipped rows that could not be observed; narrow selection first",
          );
        }
        if (!tries) factor = Math.min(0.75, factor * 1.5);
        const after = await metrics(h);
        if (after.top + after.view >= after.height - 2 && after.height === before.height) {
          await settled();
          await sample(rows, resident);
          const done = await metrics(h);
          if (done.height === after.height && done.top + done.view >= done.height - 2) {
            finished = true;
            break;
          }
        }
      }
      if (!finished) throw new ValueError("Review scan limit reached; nothing published");
    }
    return [rows, resident];
  };
  try {
    const [rows, resident] = await sweep();
    const all = new Set(rows.keys());
    const recycled = resident.some(
      (keys) => keys.size !== all.size || [...all].some((k) => !keys.has(k)),
    );
    const indexed = [...rows.values()].filter((r) => r.total !== null);
    if (recycled && indexed.length !== rows.size) proveUnindexedCoverage(rows, resident);
    for (const group of new Set(indexed.map((r) => r.group))) {
      const items = indexed.filter((r) => r.group === group);
      const totals = new Set(items.map((r) => r.total));
      if (totals.size !== 1) throw new ValueError("Review row count changed; nothing published");
      const total = [...totals][0];
      const seen = new Set(items.map((r) => r.index));
      if (
        total < 1 ||
        total > 500 ||
        seen.size !== total ||
        [...Array(total).keys()].some((i) => !seen.has(i + 1))
      ) {
        throw new ValueError("Review is incomplete: not every declared row was observed");
      }
    }
    if (recycled) {
      const [again, againResident] = await sweep();
      if (!sameRows(again, rows))
        throw new ValueError("Virtual review changed between passes; nothing published");
      if (indexed.length !== rows.size) proveUnindexedCoverage(again, againResident);
    }
    return [[...rows.values()], recycled];
  } finally {
    for (const [i, h] of handles.entries()) {
      try {
        await h.evaluate((e, top) => {
          e.scrollTop = top;
        }, original[i]);
      } finally {
        await h.dispose();
      }
    }
    await scrollers.dispose();
    if (handles.length) await sleep(0.05);
  }
}

export async function bindProof(dialog, rows, recycled = false) {
  const state = await dialog.evaluate(pageFn(ROWS));
  const known = new Map(rows.map((r) => [keyOf(r), r]));
  const currentKeys = new Set(state.rows.map(keyOf));
  const sameSet =
    currentKeys.size === known.size && [...known.keys()].every((k) => currentKeys.has(k));
  if (
    state.unknown ||
    state.busy ||
    (!recycled && !sameSet) ||
    state.rows.some((r) => !isDeepStrictEqual(known.get(keyOf(r)), r))
  ) {
    throw new ValueError("Review changed after scan; inspect again");
  }
  return dialog.evaluateHandle(pageFn(BIND.replace("READ_ROWS", () => ROWS)), state);
}

async function selectVisible(dialog, want) {
  const scrollers = await dialog.evaluateHandle(pageFn(SCROLLERS));
  const handles = [...(await scrollers.getProperties())]
    .filter(([k]) => /^\d+$/.test(k))
    .map(([, h]) => h);
  const original = [];
  for (const h of handles) original.push(await h.evaluate((e) => e.scrollTop));
  const deadline = monotonic() + 30;
  let clicks = 0;
  const settle = async () => {
    for (let n = 0; ; n++) {
      if (monotonic() > deadline)
        throw new ValueError(
          "select_rows timed out; selection may be partly changed, nothing committed",
        );
      const found = await dialog.evaluateHandle(pageFn(TOGGLE), want);
      const box = found.asElement();
      if (!box) {
        await found.dispose();
        return;
      }
      if (n >= 40 || ++clicks > 300) {
        await found.dispose();
        throw new ValueError("Row selection did not change when clicked; nothing committed");
      }
      try {
        await box.click({ timeout: 2000 });
      } catch {
        await box.click({ force: true, timeout: 2000 });
      } finally {
        await found.dispose();
      }
      await sleep(0.05);
    }
  };
  try {
    if (handles.length > 8)
      throw new ValueError("Review has too many scroll regions; narrow the review");
    for (const h of handles)
      await h.evaluate((e) => {
        e.scrollTop = 0;
      });
    await sleep(0.05);
    await settle();
    for (const h of handles) {
      for (let i = 0; i < 200; i++) {
        if (await h.evaluate((e) => e.scrollTop + e.clientHeight >= e.scrollHeight - 2)) break;
        await h.evaluate((e) => {
          e.scrollTop = Math.min(
            e.scrollTop + Math.max(1, e.clientHeight * 0.75),
            e.scrollHeight - e.clientHeight,
          );
        });
        await sleep(0.05);
        await settle();
      }
    }
    return clicks;
  } finally {
    for (const [i, h] of handles.entries()) {
      try {
        await h.evaluate((e, top) => {
          e.scrollTop = top;
        }, original[i]);
      } catch {
      } finally {
        await h.dispose();
      }
    }
    await scrollers.dispose();
    await sleep(0.05);
  }
}

const TAB_ELEMENTS = `(dialog, cfg) => {
  const visible = e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const label = e => (e.getAttribute('aria-label') || (e.innerText || '').split('\\n')[0] || '').trim();
  const candidates = [...dialog.querySelectorAll(cfg.selector)].filter(visible);
  const found = cfg.items.map(item => candidates.filter(e => item.labels.includes(label(e))));
  return found.every(list => list.length === 1) ? found.map(list => list[0]) : [];
}`;
const typesShown = async (dialog) => {
  const state = await dialog.evaluate(pageFn(ROWS));
  return [...new Set(state.rows.filter((r) => r.review && !r.header).map((r) => r.review.type))];
};
async function forEachTab(dialog, visit) {
  const cfg = workflow(await dialog.evaluate(() => location.href))?.review?.tabs;
  const list = cfg ? await dialog.evaluateHandle(pageFn(TAB_ELEMENTS), cfg) : null;
  const tabs = list
    ? [...(await list.getProperties())]
        .filter(([k]) => /^\d+$/.test(k))
        .map(([k, h]) => ({ type: cfg.items[Number(k)].type, el: h.asElement() }))
    : [];
  try {
    if (tabs.length < 2) return [await visit(null)];
    const open = await typesShown(dialog);
    if (open.length > 1)
      throw new ValueError("Review tab shows mixed item types; inspect the review");
    const active = open[0] ?? null;
    const show = async (tab) => {
      await tab.el.click({ timeout: 3000 });
      let last = null;
      let emptyFor = 0;
      for (let i = 0; i < 60; i++) {
        const now = await typesShown(dialog);
        const key = JSON.stringify(now);
        emptyFor = now.length ? 0 : emptyFor + 1;
        if (now.length && now.every((t) => t === tab.type) && key === last) return;
        if (emptyFor >= 10) return;
        last = key;
        await sleep(0.08);
      }
      throw new ValueError(`Review tab ${tab.type} did not open; nothing published`);
    };
    const out = [];
    const first = tabs.find((t) => t.type === active);
    if (first) out.push(await visit(first.type));
    for (const tab of tabs.filter((t) => t !== first)) {
      await show(tab);
      out.push(await visit(tab.type));
    }
    if (first) await show(first);
    return out;
  } finally {
    for (const t of tabs) await t.el?.dispose();
    await list?.dispose();
  }
}

export async function collectReview(dialog) {
  const parts = await forEachTab(dialog, async () => scanVisible(dialog));
  if (parts.length === 1) return parts[0];
  const all = new Map();
  for (const [rows] of parts) {
    for (const row of rows) {
      const key = keyOf(row);
      if (all.has(key) && !isDeepStrictEqual(all.get(key), row))
        throw new ValueError("Review selection or values changed during scan; inspect again");
      all.set(key, row);
    }
  }
  return [[...all.values()], true];
}

export async function selectRows(dialog, want) {
  const clicks = (await forEachTab(dialog, async () => selectVisible(dialog, want))).reduce(
    (a, b) => a + b,
    0,
  );
  const [rows] = await collectReview(dialog);
  const named = (r, w) =>
    r.review
      ? r.review.name === w.name && (!w.type || r.review.type === w.type)
      : r.text
          .split(/\r\n|[\n\r\v\f]/)
          .map((x) => x.trim())
          .includes(w.name);
  const missing = want.filter((w) => !rows.some((r) => r.selected && !r.header && named(r, w)));
  if (missing.length)
    throw new ValueError(`select_rows did not find: ${missing.map((w) => w.name).join(", ")}`);
  return { clicks, selected: rows.filter((r) => r.selected && !r.header).length };
}
