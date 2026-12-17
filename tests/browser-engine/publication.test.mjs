import assert from "node:assert/strict";
import { join } from "node:path";
import { reserve } from "../../integrations/browser-engine/src/publication.mjs";
import {
  ledgerScope,
  workflow,
} from "../../integrations/browser-engine/src/workflow-knowledge.mjs";
import { browserTest } from "./fixture.mjs";

const A = { id: "900000000000002550", name: "Target F" };
const B = { id: "900000000000001550", name: "Original untouched" };

const row = (ad, checked = true, state = "Draft") =>
  `<div role="row" data-ad-id="${ad.id}"><input type="checkbox" ${checked ? "checked" : ""}><div>${ad.name}</div><div role="gridcell">${state}</div></div>`;

async function setupReview(f, extra = false) {
  const html = `<div role="dialog">${row(A)}${row(B, extra)}<button id="publish" onclick="window.published=(window.published||0)+1">Publish</button></div>`;
  await f.page.route("https://adsmanager.facebook.com/**", (r) =>
    r.fulfill({ body: html, contentType: "text/html" }),
  );
  await f.page.goto("https://adsmanager.facebook.com/adsmanager/manage/ads?act=100000000000001");
  f.req.publicationRoot = join(f.dir, "attempts");
  return f.snapshot();
}

function publish(f, snap, changes = {}) {
  const args = {
    action: "publish",
    revision: snap.revision,
    selector: "#publish",
    accountId: "100000000000001",
    expectedItems: [A],
    ...changes,
  };
  return f.service.handle({ ...f.req, args });
}

const published = (f) => f.page.evaluate("window.published");
const scopeOf = (f) => ledgerScope(f.page.url(), workflow(f.page.url()));

browserTest("unrelated draft and wrong account never publish", async (f) => {
  let snap = await setupReview(f, true);
  await assert.rejects(publish(f, snap), /exactly match/);
  assert.equal(await published(f), undefined);
  await f.page.locator(`[data-ad-id="${B.id}"] input`).uncheck();
  snap = await f.snapshot();
  await assert.rejects(publish(f, snap, { accountId: "wrong" }), /account/);
  assert.equal(await published(f), undefined);
});

browserTest("publish is once and never claims completion without live rows", async (f) => {
  let snap = await setupReview(f);
  const result = await publish(f, snap);
  assert.equal(await published(f), 1);
  assert.equal(result.results[0].published, false);
  assert.throws(
    () => reserve(f.req.publicationRoot, "other-session", "100000000000001", [A, B], scopeOf(f)),
    /already has/,
  );
  snap = await f.snapshot();
  await assert.rejects(publish(f, snap), /already has/);
  assert.equal(await published(f), 1);
  await f.page.setContent(`<div role="grid">${row(A, true, "Draft")}</div>`);
  let status = await f.service.handle({
    ...f.req,
    args: { action: "publication_status", expectedItems: [A] },
  });
  assert.equal(status.published, false);
  await f.page.locator("[role=gridcell]").evaluate((e) => {
    e.textContent = "In review";
  });
  status = await f.service.handle({
    ...f.req,
    args: { action: "publication_status", expectedItems: [A] },
  });
  assert.equal(status.published, true);
  reserve(f.req.publicationRoot, "next-edit", "100000000000001", [A], scopeOf(f));
  const missing = await f.service.handle({
    ...f.req,
    args: { action: "publication_status", expectedItems: [A, B] },
  });
  assert.equal(missing.published, false);
});

browserTest("no script click or keyboard publication bypass", async (f) => {
  let snap = await setupReview(f);
  await assert.rejects(f.execute(snap, [{ op: "click", selector: "#publish" }]), /Use publish/);
  snap = await f.snapshot();
  await assert.rejects(
    f.service.handle({
      ...f.req,
      args: {
        action: "evaluate",
        revision: snap.revision,
        script: "document.querySelector('#publish').click()",
      },
    }),
    /scripts cannot/,
  );
  assert.equal(await published(f), undefined);
});

browserTest("unobservable identity blocks but complete scrollable review publishes", async (f) => {
  await setupReview(f);
  await f.page
    .locator("[data-ad-id]")
    .evaluateAll((els) => els.map((e) => e.removeAttribute("data-ad-id")));
  await assert.rejects(publish(f, await f.snapshot()), /exactly match/);
  await setupReview(f);
  await f.page.locator("[role=dialog]").evaluate((e) => {
    e.style.height = "40px";
    e.style.overflowY = "auto";
  });
  await publish(f, await f.snapshot());
  assert.equal(await published(f), 1);
});

browserTest("find then execute returns next phase not old query", async (f) => {
  await f.page.setContent(
    `<button id="menu" onclick="document.querySelector('#next').hidden=false">Open menu</button><button id="next" hidden>Next phase</button>`,
  );
  const find = await f.service.handle({
    ...f.req,
    args: { action: "find", tabId: f.target, query: "Open menu" },
  });
  const result = await f.execute(find, [{ op: "click", selector: "#menu" }]);
  assert.ok(result.page.controls.map((x) => x.label).includes("Next phase"));
  assert.ok(!("lookup" in result.page));
});

browserTest("selection change while click waits does not publish", async (f) => {
  const snap = await setupReview(f);
  await f.page.evaluate(() => {
    const b = document.querySelector("#publish");
    b.style.pointerEvents = "none";
    setTimeout(() => {
      document.querySelectorAll("input")[1].checked = true;
      b.style.pointerEvents = "auto";
    }, 300);
  });
  await assert.rejects(publish(f, snap), /selection changed/);
  assert.equal(await published(f), undefined);
  await f.page.locator(`[data-ad-id="${B.id}"] input`).uncheck();
  await publish(f, await f.snapshot());
  assert.equal(await published(f), 1);
});

browserTest("adset budget rows use typed links and verify changed value", async (f) => {
  await setupReview(f);
  await f.page.setContent(
    `<div role="dialog" style="height:70px;overflow:auto"><div role="row"><input type="checkbox" checked><a href="?selected_adset_ids=${A.id}">${A.name}</a><div>Budget</div><div>₩22,000</div></div><button id="publish" onclick="window.published=1">Publish</button></div>`,
  );
  const args = { expectedItems: [{ ...A, type: "adset", expectedText: ["₩22,000"] }] };
  await publish(f, await f.snapshot(), args);
  assert.equal(await published(f), 1);
  await f.page.setContent(
    `<div role="grid"><div role="row" data-adset-id="${A.id}"><div>${A.name}</div><div role="gridcell">Active</div><div role="gridcell">₩40,000</div></div></div>`,
  );
  let status = await f.service.handle({
    ...f.req,
    args: { action: "publication_status", ...args },
  });
  assert.equal(status.published, false);
  await f.page.getByText("₩40,000", { exact: true }).evaluate((e) => {
    e.textContent = "₩22,000";
  });
  status = await f.service.handle({ ...f.req, args: { action: "publication_status", ...args } });
  assert.equal(status.published, true);
});

async function virtualReview(f, extra = false, indexed = true) {
  await setupReview(f);
  const data = [
    { ...A, selected: true },
    { id: "900000000000001551", name: "Middle", selected: false },
    { ...B, selected: extra },
  ];
  await f.page.setContent(
    '<div role="dialog"><div id="list" role="grid" style="height:80px;overflow:auto"><div style="height:240px;position:relative" id="items"></div></div><button id="publish" onclick="window.published=(window.published||0)+1">Publish</button></div>',
  );
  await f.page.evaluate(
    ({ data, indexed }) => {
      const list = document.querySelector("#list");
      const items = document.querySelector("#items");
      if (indexed) list.setAttribute("aria-rowcount", "3");
      const render = () => {
        const i = Math.min(2, Math.floor(list.scrollTop / 80));
        const r = data[i];
        items.innerHTML = `<div role="row" ${indexed ? `aria-rowindex="${i + 1}"` : ""} data-ad-id="${r.id}" style="position:absolute;top:${i * 80}px;height:80px"><input type="checkbox" ${r.selected ? "checked" : ""}><div>${r.name}</div></div>`;
      };
      list.addEventListener("scroll", render);
      render();
    },
    { data, indexed },
  );
  return f.snapshot();
}

browserTest("indexed virtual list collects hidden selected items", async (f) => {
  const snap = await virtualReview(f, true);
  await assert.rejects(publish(f, snap), /exactly match/);
  assert.equal(await published(f), undefined);
  await publish(f, await f.snapshot(), { expectedItems: [A, B] });
  assert.equal(await published(f), 1);
});

browserTest("virtual list without complete indices blocks", async (f) => {
  const snap = await virtualReview(f, false, false);
  await assert.rejects(publish(f, snap), /declared row count/);
  assert.equal(await published(f), undefined);
});

async function windowedReview(f, extra = false) {
  await setupReview(f);
  const data = [
    { ...A, selected: true },
    ...[0, 1, 2, 3].map((i) => ({
      id: String(900000000000001551n + BigInt(i)),
      name: `Middle ${i}`,
      selected: false,
    })),
    { ...B, selected: extra },
  ];
  await f.page.setContent(
    '<div role="dialog"><div id="list" role="grid" style="height:80px;overflow:auto"><div style="height:240px;position:relative" id="items"></div></div><button id="publish" onclick="window.published=(window.published||0)+1">Publish</button></div>',
  );
  await f.page.evaluate((data) => {
    const list = document.querySelector("#list");
    const items = document.querySelector("#items");
    const render = () => {
      const top = list.scrollTop;
      items.innerHTML = data
        .map((r, i) =>
          i * 40 < top + 80 && i * 40 + 40 > top
            ? `<div role="row" data-ad-id="${r.id}" style="position:absolute;top:${i * 40}px;height:40px"><input type="checkbox" ${r.selected ? "checked" : ""}><div>${r.name}</div></div>`
            : "",
        )
        .join("");
    };
    list.addEventListener("scroll", render);
    render();
  }, data);
  return f.snapshot();
}

browserTest("unindexed virtual list with ids and unbroken scroll is fully reviewed", async (f) => {
  const snap = await windowedReview(f, true);
  await assert.rejects(publish(f, snap), /exactly match/);
  assert.equal(await published(f), undefined);
  await publish(f, await f.snapshot(), { expectedItems: [A, B] });
  assert.equal(await published(f), 1);
});

browserTest("unindexed virtual list publishes only the intended row", async (f) => {
  await publish(f, await windowedReview(f));
  assert.equal(await published(f), 1);
});

browserTest("missing declared rows and wrong entity type block", async (f) => {
  await setupReview(f);
  await f.page.locator("[role=dialog]").evaluate((e) => {
    e.setAttribute("aria-rowcount", "4");
    e.querySelectorAll("[role=row]").forEach((r, i) =>
      r.setAttribute("aria-rowindex", String(i + 1)),
    );
  });
  await assert.rejects(publish(f, await f.snapshot()), /incomplete/);
  await setupReview(f);
  await assert.rejects(
    publish(f, await f.snapshot(), { expectedItems: [{ ...A, type: "adset" }] }),
    /exactly match/,
  );
  assert.equal(await published(f), undefined);
});

browserTest("legacy two adsets in scroll review publish once", async (f) => {
  await setupReview(f);
  await f.page.goto("https://adsmanager.facebook.com/adsmanager/manage/adsets?act=100000000000001");
  const html = [A, B].map((a) => row(a).replace("data-ad-id", "data-adset-id")).join("");
  await f.page.setContent(
    `<div role="dialog"><div style="height:35px;overflow:auto">${html}</div><button id="publish" onclick="window.published=(window.published||0)+1">Publish</button></div>`,
  );
  await publish(f, await f.snapshot(), { expectedItems: [A, B] });
  assert.equal(await published(f), 1);
});

browserTest("expected budget must match review", async (f) => {
  await setupReview(f);
  await f.page.locator("[data-ad-id]").evaluateAll((els) =>
    els.map((e) => {
      e.setAttribute("data-adset-id", e.getAttribute("data-ad-id"));
      e.removeAttribute("data-ad-id");
    }),
  );
  await assert.rejects(
    publish(f, await f.snapshot(), {
      expectedItems: [{ ...A, type: "adset", expectedText: ["₩22,000"] }],
    }),
    /field values/,
  );
  assert.equal(await published(f), undefined);
});

browserTest("campaign review and identical names use ids", async (f) => {
  await setupReview(f);
  const html = row(A) + row({ ...B, name: A.name }, false);
  await f.page.setContent(
    `<div role="dialog">${html.replaceAll("data-ad-id", "data-campaign-id")}<button id="publish" onclick="window.published=1">Publish</button></div>`,
  );
  await publish(f, await f.snapshot(), { expectedItems: [{ ...A, type: "campaign" }] });
  assert.equal(await published(f), 1);
});

async function metaFlatReview(f, duplicate = false) {
  await setupReview(f);
  const flat = (name, checked, error = "—") =>
    `<div><div><div role="cell"><div><input type="checkbox" ${checked ? "checked" : ""}><label>Select row</label></div></div><div role="cell"><a href="#">${name}</a></div><div role="cell">Updated: Budget</div><div role="cell">${error}</div></div></div>`;
  let body =
    '<div><div><div><input type="checkbox" id="all"></div><div>Ad set name</div><div>Change</div><div>Errors</div></div>';
  body += `${
    flat(A.name, true) +
    flat(B.name, true) +
    flat(duplicate ? A.name : "Other error", false, "Fix error")
  }</div>`;
  await f.page.setContent(
    `<div role="dialog">${body}<label><div><input type="checkbox" id="errors"></div><div>Try to publish items with errors</div></label><div role="progressbar" style="display:none"></div><button id="publish" onclick="window.published=(window.published||0)+1">Publish</button></div>`,
  );
  await f.page.locator("#all").evaluate((e) => {
    e.indeterminate = true;
  });
  return { expectedItems: [A, B].map((a) => ({ ...a, type: "adset", expectedText: ["₩22,000"] })) };
}

browserTest("meta flat review two valid rows ignore unchecked error and header", async (f) => {
  const args = await metaFlatReview(f);
  const result = await publish(f, await f.snapshot(), args);
  assert.equal(await published(f), 1);
  assert.equal(result.results[0].published, false);
  for (const item of result.results[0].items) {
    assert.equal(item.identityVerifiedBy, "unique_review_name_and_type");
    assert.deepEqual(item.pendingFieldVerification, ["₩22,000"]);
  }
  assert.throws(
    () =>
      reserve(
        f.req.publicationRoot,
        "other",
        "100000000000001",
        [{ ...A, id: `${B.id}1`, type: "adset" }],
        scopeOf(f),
      ),
    /already has/,
  );
});

browserTest("meta shared cell parent uses geometry and blocks unrelated selection", async (f) => {
  await setupReview(f);
  const ads = [
    A,
    B,
    { id: "900000000000003550", name: "Test F" },
    { id: "900000000000004550", name: "Test D" },
  ];
  const header =
    '<div style="display:grid;grid-template-columns:50px 300px 150px 100px"><div><input type="checkbox" checked></div><div>Ad name</div><div>Change</div><div>Errors</div></div>';
  const cells = [];
  [...ads, { name: "Unrelated" }].forEach((ad, i) => {
    const values = [
      `<input id="row${i}" type="checkbox" ${i < 4 ? "checked" : ""}>`,
      ad.name,
      "New",
      "—",
    ];
    [
      [0, 50],
      [50, 300],
      [350, 150],
      [500, 100],
    ].forEach(([left, width], col) => {
      cells.push(
        `<div role="cell" style="position:absolute;left:${left}px;top:${i * 40}px;width:${width}px;height:40px">${values[col]}</div>`,
      );
    });
  });
  const body = `${header}<div style="position:relative;height:200px;width:600px">${[...cells].reverse().join("")}</div>`;
  await f.page.setContent(
    `<div role="dialog">${body}<button id="publish" onclick="window.published=(window.published||0)+1">Publish</button></div>`,
  );
  await f.page.locator("#row4").check();
  await assert.rejects(publish(f, await f.snapshot(), { expectedItems: ads }), /exactly match/);
  await f.page.locator("#row4").uncheck();
  await f.page.locator("#row0").evaluate((e) => {
    e.parentElement.style.top = "15px";
  });
  await assert.rejects(publish(f, await f.snapshot(), { expectedItems: ads }), /unclassified/);
  assert.equal(await published(f), undefined);
  await f.page.locator("#row0").evaluate((e) => {
    e.parentElement.style.top = "0px";
  });
  const result = await publish(f, await f.snapshot(), { expectedItems: ads });
  assert.equal(await published(f), 1);
  assert.equal(result.results[0].items.length, 4);
  assert.ok(
    result.results[0].items.every((a) => a.identityVerifiedBy === "unique_review_name_and_type"),
  );
});

browserTest("meta flat review still blocks errors duplicates and extra selection", async (f) => {
  let args = await metaFlatReview(f, true);
  await assert.rejects(publish(f, await f.snapshot(), args), /Duplicate review names/);
  args = await metaFlatReview(f);
  await f.page.locator("#errors").check();
  await assert.rejects(publish(f, await f.snapshot(), args), /Disable the review option/);
  await f.page.locator("#errors").uncheck();
  await f.page
    .getByText("Other error", { exact: true })
    .locator("xpath=../..")
    .locator("input")
    .check();
  await assert.rejects(publish(f, await f.snapshot(), args), /exactly match/);
  args.expectedItems.push({ type: "adset", id: "900000000000001551", name: "Other error" });
  await assert.rejects(publish(f, await f.snapshot(), args), /Open that row/);
  assert.equal(await published(f), undefined);
});

async function metaWindowedReview(f, names, checked, delay = 0) {
  await setupReview(f);
  const cell = (n, i, checked) =>
    `<div style="position:absolute;top:${i * 40}px;height:40px;left:0;right:0"><div role="cell"><div><input type="checkbox" ${checked ? "checked" : ""}><label>Select row</label></div></div><div role="cell"><a href="#">${n}</a></div><div role="cell">Updated: Budget</div><div role="cell">—</div></div>`;
  await f.page.setContent(
    '<div role="dialog"><div><div><div><input type="checkbox" id="all"></div><div>Ad set name</div><div>Change</div><div>Errors</div></div><div id="list" style="height:100px;overflow:auto"><div id="items" style="position:relative"></div></div></div><button id="publish" onclick="window.published=(window.published||0)+1">Publish</button></div>',
  );
  await f.page.evaluate(
    ({ names, checked, src, delay }) => {
      const cell = new Function(`return ${src}`)();
      const list = document.querySelector("#list");
      const items = document.querySelector("#items");
      items.style.height = `${names.length * 40}px`;
      const sel = new Set(checked);
      const render = () => {
        const top = list.scrollTop;
        items.innerHTML = names
          .map((n, i) =>
            i * 40 < top + 100 && i * 40 + 40 > top
              ? cell(n, i, sel.has(i)).replace("<input", `<input data-i="${i}"`)
              : "",
          )
          .join("");
      };
      items.addEventListener("change", (e) => {
        const i = Number(e.target.dataset.i);
        if (e.target.checked) sel.add(i);
        else sel.delete(i);
      });
      let timer;
      list.addEventListener(
        "scroll",
        delay
          ? () => {
              items.innerHTML = "";
              clearTimeout(timer);
              timer = setTimeout(render, delay);
            }
          : render,
      );
      render();
    },
    { names, checked, src: cell.toString(), delay },
  );
  return f.snapshot();
}

browserTest("meta name-only virtual review publishes after scanning every row", async (f) => {
  const names = [A.name, ...Array.from({ length: 9 }, (_, i) => `Other draft ${i}`), B.name];
  const items = [A, B].map((a) => ({ ...a, type: "adset", expectedText: ["₩22,000"] }));
  let snap = await metaWindowedReview(f, names, [0, 5, 10]);
  await assert.rejects(publish(f, snap, { expectedItems: items }), /exactly match/);
  assert.equal(await published(f), undefined);
  snap = await metaWindowedReview(f, names, [0, 10]);
  const result = await publish(f, snap, { expectedItems: items });
  assert.equal(await published(f), 1);
  assert.ok(
    result.results[0].items.every((a) => a.identityVerifiedBy === "unique_review_name_and_type"),
  );
});

browserTest(
  "meta name-only virtual review still blocks same names at different rows",
  async (f) => {
    const names = [
      A.name,
      ...Array.from({ length: 6 }, (_, i) => `Other draft ${i}`),
      A.name,
      B.name,
    ];
    const snap = await metaWindowedReview(f, names, [0, 8]);
    await assert.rejects(
      publish(f, snap, {
        expectedItems: [A, B].map((a) => ({ ...a, type: "adset", expectedText: ["₩22,000"] })),
      }),
      /Duplicate review names/,
    );
    assert.equal(await published(f), undefined);
  },
);

browserTest(
  "select_rows checks only the named rows, including below the fold, then publish passes",
  async (f) => {
    const names = [A.name, ...Array.from({ length: 9 }, (_, i) => `Other draft ${i}`), B.name];
    const items = [A, B].map((a) => ({ ...a, type: "adset", expectedText: ["₩22,000"] }));
    let snap = await metaWindowedReview(f, names, [3, 5, 7]);
    const done = await f.service.handle({
      ...f.req,
      args: {
        action: "execute",
        revision: snap.revision,
        steps: [{ op: "select_rows", names: [A.name, B.name] }],
      },
    });
    assert.equal(done.results[0].selected, 2);
    assert.equal(await published(f), undefined);
    await publish(f, await f.snapshot(), { expectedItems: items });
    assert.equal(await published(f), 1);
    snap = await f.snapshot();
    await assert.rejects(
      f.service.handle({
        ...f.req,
        args: {
          action: "execute",
          revision: snap.revision,
          steps: [{ op: "select_rows", names: ["Not in this review"] }],
        },
      }),
      /did not find/,
    );
  },
);

browserTest("meta review that redraws late after scrolling is still read completely", async (f) => {
  const names = [A.name, ...Array.from({ length: 10 }, (_, i) => `Other draft ${i}`), B.name];
  const items = [A, B].map((a) => ({ ...a, type: "adset", expectedText: ["₩22,000"] }));
  let snap = await metaWindowedReview(f, names, [0, 6, 11], 250);
  await assert.rejects(publish(f, snap, { expectedItems: items }), /exactly match/);
  snap = await metaWindowedReview(f, names, [0, 11], 250);
  await publish(f, snap, { expectedItems: items });
  assert.equal(await published(f), 1);
});

async function metaTabbedReview(f, data, open = "ad") {
  await setupReview(f);
  await f.page.setContent(
    '<div role="dialog"><div><div role="tab" aria-label="Campaign" data-t="campaign">Campaign</div><div role="tab" aria-label="Ad sets" data-t="adset">Ad sets</div><div role="tab" aria-label="Ads" data-t="ad">Ads</div></div><div id="body"></div><button id="publish" onclick="window.published=(window.published||0)+1">Publish</button></div>',
  );
  await f.page.evaluate(
    ({ data, open }) => {
      const head = { campaign: "Campaign name", adset: "Ad set name", ad: "Ad name" };
      const sel = Object.fromEntries(
        Object.entries(data).map(([t, rows]) => [t, rows.map((r) => r.checked)]),
      );
      const show = (t) => {
        window.openTab = t;
        document.querySelector("#body").innerHTML =
          `<div><div><div><input type="checkbox" id="all"></div><div>${head[t]}</div><div>Change</div><div>Errors</div></div>${data[
            t
          ]
            .map(
              (r, i) =>
                `<div><div><div role="cell"><div><input type="checkbox" data-i="${i}" ${sel[t][i] ? "checked" : ""}><label>Select row</label></div></div><div role="cell"><a href="#">${r.name}</a></div><div role="cell">New</div><div role="cell">—</div></div></div>`,
            )
            .join("")}</div>`;
      };
      document.querySelector("#body").addEventListener("change", (e) => {
        sel[window.openTab][Number(e.target.dataset.i)] = e.target.checked;
      });
      for (const tab of document.querySelectorAll("[role=tab]"))
        tab.addEventListener("click", () => {
          document.querySelector("#body").innerHTML = "";
          setTimeout(() => show(tab.dataset.t), 150);
        });
      show(open);
    },
    { data, open },
  );
  return f.snapshot();
}

browserTest("meta tabbed review reads every tab and returns to the open one", async (f) => {
  const camp = { id: "900000000000005550", name: "캠페인_하나" };
  const data = {
    campaign: [{ name: camp.name, checked: true }],
    adset: [
      { name: "세트_하나", checked: true },
      { name: "세트_둘", checked: false },
      { name: "세트_셋", checked: true },
    ],
    ad: [
      { name: "소재_하나", checked: true },
      { name: "소재_둘", checked: false },
      { name: "세트_셋", checked: true },
    ],
  };
  const items = [
    { ...camp, type: "campaign" },
    { id: "1", name: "세트_하나", type: "adset" },
    { id: "2", name: "세트_셋", type: "adset" },
    { id: "3", name: "소재_하나", type: "ad" },
    { id: "4", name: "세트_셋", type: "ad" },
  ].map((i) => ({
    ...i,
    id: String(120258000000000000n + BigInt(i.id === camp.id ? 0 : Number(i.id))),
  }));
  items[0].id = camp.id;
  let snap = await metaTabbedReview(f, {
    ...data,
    adset: data.adset.map((r) => ({ ...r, checked: true })),
  });
  await assert.rejects(
    publish(f, snap, { expectedItems: items }),
    /Checked but not expected: adset 세트_둘\. Expected but not checked \(or not unique\): none/,
  );
  assert.equal(await f.page.evaluate("window.openTab"), "ad");
  snap = await f.snapshot();
  const done = await f.service.handle({
    ...f.req,
    args: {
      action: "execute",
      revision: snap.revision,
      steps: [{ op: "select_rows", names: ["캠페인_하나", "세트_하나", "세트_셋", "소재_하나"] }],
    },
  });
  assert.equal(done.results[0].selected, 5);
  await publish(f, await f.snapshot(), { expectedItems: items });
  assert.equal(await published(f), 1);
  assert.equal(await f.page.evaluate("window.openTab"), "ad");
});

browserTest(
  "meta short review that drops only the top rows on scroll is read completely",
  async (f) => {
    await setupReview(f);
    const names = [A.name, ...Array.from({ length: 10 }, (_, i) => `소재_둘_${i}`), B.name];
    const header =
      '<div style="display:grid;grid-template-columns:50px 300px 150px 100px"><div><input type="checkbox" checked></div><div>Ad name</div><div>Change</div><div>Errors</div></div>';
    await f.page.setContent(
      `<div role="dialog">${header}<div id="list" style="height:400px;overflow:auto;width:620px"><div id="grid" style="position:relative;height:624px;width:600px"></div></div><button id="publish" onclick="window.published=(window.published||0)+1">Publish</button></div>`,
    );
    await f.page.evaluate(
      ({ names, checked }) => {
        const list = document.querySelector("#list");
        const grid = document.querySelector("#grid");
        const render = () => {
          const top = list.scrollTop;
          const cells = [];
          names.forEach((n, i) => {
            const y = i * 48;
            if (y + 48 < top - 50 || y > top + 600) return;
            [
              [0, 50, `<input type="checkbox" ${checked.includes(i) ? "checked" : ""}>`],
              [50, 300, n],
              [350, 150, "New"],
              [500, 100, "—"],
            ].map(([left, width, v]) =>
              cells.push(
                `<div role="cell" style="position:absolute;left:${left}px;top:${y}px;width:${width}px;height:48px">${v}</div>`,
              ),
            );
          });
          grid.innerHTML = cells.join("");
        };
        list.addEventListener("scroll", render);
        render();
      },
      { names, checked: [0, 11] },
    );
    await publish(f, await f.snapshot(), { expectedItems: [A, B] });
    assert.equal(await published(f), 1);
  },
);
