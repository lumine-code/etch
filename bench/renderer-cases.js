"use strict";

const assert = require("node:assert/strict");
const count = 120;
const block = 24;
const groupSize = 1000;
const pageCount = 20;
const samples = 40;
let etch, dom, root, rows, view, scenario, writerCount, selectionReads, originalSelection;
let selected, anchorOffset, focusOffset, first, clicked;

// A deterministic host with the same write/read boundary as the editor.
// Flush one group at a time so timings exclude vsync and timer delays.
function scheduler() {
  let frame = Promise.withResolvers();
  const writes = [],
    reads = [];
  return {
    updateDocument(fn) {
      writerCount++;
      writes.push(fn);
    },
    readDocument(fn) {
      reads.push(fn);
    },
    getNextUpdatePromise() {
      return frame.promise;
    },
    flush() {
      for (const write of writes) write();
      writes.length = 0;
      for (const read of reads) read();
      reads.length = 0;
      frame.resolve();
      frame = Promise.withResolvers();
    },
  };
}

exports.environment = () => ({
  width: innerWidth,
  height: innerHeight,
  focused: document.hasFocus(),
  scale: devicePixelRatio,
});
exports.cases = (library) => {
  const lib = require(library);
  return [
    "prefix",
    "prefix scheduled",
    ...(lib.batch ? ["prefix batch scheduled", "prefix selected batch scheduled"] : []),
    "reorder",
    "field rotation",
    "block rotation",
    "sparse updates",
    "slide",
    "cached slide",
    "block slide",
    "cache tour",
    "fresh descriptions",
    "switch",
    "counter",
    "counter selected",
    "listener",
    "shared listener",
    "attributes",
    "stream",
    ...(lib.updateAll
      ? [
          "prefix grouped",
          "prefix grouped scheduled",
          "prefix selected grouped scheduled",
          "stable grouped scheduled",
        ]
      : []),
  ];
};

function clickRow(event) {
  clicked = [Number(event.currentTarget.dataset.index), this.phase];
}

function pageStart(phase) {
  const step = phase % (2 * (pageCount - 1));
  return count * Math.min(step, 2 * (pageCount - 1) - step);
}

function renderRow(id, phase) {
  const label = "row " + id;
  if (scenario === "fresh descriptions")
    return dom("div", { key: id }, dom("span", null, label), dom("b", null, "title"));
  if (scenario.startsWith("prefix")) return dom("section", null, (phase % 2 ? "new " : "") + label);
  if (scenario === "switch" && phase % 2) return dom("section", { key: id, textContent: label });
  if (scenario.startsWith("counter")) return dom("section", { key: id }, 1000 + phase + " ms");
  if (scenario === "attributes") {
    const index = phase % 2 ? id : String(id);
    return dom(
      "section",
      {
        key: id,
        dataset: { index },
        attributes: { "aria-posinset": phase % 2 ? id + 1 : String(id + 1) },
      },
      label,
    );
  }
  if (scenario === "shared listener" || scenario === "cache tour")
    return dom("section", { key: id, dataset: { index: id }, onClick: clickRow }, label);
  if (scenario === "listener")
    return dom(
      "section",
      {
        key: id,
        onClick: () => {
          clicked = [id, phase];
        },
      },
      label,
    );
  if (scenario === "reorder")
    return dom(
      "section",
      { key: id },
      (phase % 2 ? [1, 0, 2] : [0, 1, 2]).map((key) =>
        dom("span", { key }, dom("b", null, label + " " + key)),
      ),
    );
  return dom("section", { key: id }, label);
}

async function apply(phase) {
  if (rows) {
    for (const row of rows) row.phase = phase;
    if (scenario.endsWith("scheduled")) {
      const request = () => Promise.all(rows.map((row) => etch.update(row)));
      const done = scenario.includes("grouped")
        ? etch.updateAll(rows)
        : scenario.includes("batch")
          ? etch.batch(request)
          : request();
      etch.getScheduler().flush();
      await done;
    } else if (scenario.includes("grouped")) etch.updateAllSync(rows);
    else for (const row of rows) etch.updateSync(row);
  } else {
    view.phase = phase;
    if (scenario === "stream") view.text += "output " + phase + "\n";
    etch.updateSync(view);
  }
  // Measure through the resulting layout, not just the virtual tree.
  void root.scrollHeight;
}

exports.prepare = async (library, name) => {
  scenario = name;
  etch = require(library);
  dom = etch.dom;
  etch.setScheduler(scheduler());
  root = document.createElement("main");
  document.body.appendChild(root);
  if (name.startsWith("prefix") || name.startsWith("stable")) {
    const stable = name.startsWith("stable");
    rows = Array.from({ length: stable ? groupSize : count }, (_, i) => {
      const cached = stable ? renderRow(i, 0) : null;
      const row = {
        phase: 0,
        update() {},
        render() {
          return cached ?? renderRow(i, this.phase);
        },
      };
      etch.initialize(row);
      root.appendChild(row.element);
      return row;
    });
  } else {
    view = {
      phase: 0,
      cache: null,
      text: "streamed output\n".repeat(1500),
      update() {},
      render() {
        if (name === "stream") return dom("pre", null, this.text);
        if (name === "field rotation") {
          const items = this.cache.slice();
          if (this.phase % 2) items.unshift(items.pop());
          return dom("article", null, items);
        }
        if (name === "block rotation") {
          const items =
            this.phase % 2
              ? this.cache.slice(block).concat(this.cache.slice(0, block))
              : this.cache;
          return dom("article", null, items);
        }
        if (name === "sparse updates") {
          const items = this.cache.slice();
          for (const id of [1, items.length - 2])
            items[id] = dom("section", { key: id }, "row " + id + " " + this.phase);
          return dom("article", null, items);
        }
        if (name === "cache tour") {
          const first = pageStart(this.phase);
          return dom("article", null, this.cache.slice(first, first + count));
        }
        if (this.cache) {
          const first = (this.phase % 2) * (name === "block slide" ? block : 1);
          return dom("article", null, this.cache.slice(first, first + 2000));
        }
        return dom(
          "article",
          null,
          Array.from({ length: name === "fresh descriptions" ? 2000 : count }, (_, i) =>
            renderRow(i + (name === "slide" ? this.phase % 2 : 0), this.phase),
          ),
        );
      },
    };
    if (name === "field rotation") {
      root.style.overflowAnchor = "none";
      view.cache = Array.from({ length: 2000 }, (_, key) =>
        dom(
          "section",
          { key },
          key === 1999 ? dom("input", { value: "edit this field" }) : String(key),
        ),
      );
    } else if (name === "block rotation" || name === "sparse updates") {
      view.cache = Array.from({ length: 2000 }, (_, id) => renderRow(id, 0));
    } else if (name === "cache tour" || name === "cached slide" || name === "block slide") {
      const length = name === "cache tour" ? pageCount * count : 2000 + block;
      view.cache = Array.from({ length }, (_, id) => renderRow(id, 0));
    }
    etch.initialize(view);
    root.appendChild(view.element);
  }
  assert.equal(root.clientHeight, 400);
  const selection = window.getSelection();
  selection.removeAllRanges();
  if (name === "counter selected") {
    selected = view.element.children[50].firstChild;
    anchorOffset = 7;
    focusOffset = 4;
  } else if (name.includes("selected")) {
    selected = rows[5].element.firstChild;
    anchorOffset = 4;
    focusOffset = 0;
  } else if (name === "block rotation" || name === "sparse updates") {
    selected = view.element.children[name === "block rotation" ? 5 : 1000].firstChild;
    anchorOffset = 4;
    focusOffset = 1;
  } else if (name === "switch" || name === "stream" || name.endsWith("slide")) {
    selected = (name === "stream" ? view.element : view.element.children[50]).firstChild;
    anchorOffset = 4;
    focusOffset = 1;
  }
  if (selected) selection.setBaseAndExtent(selected, anchorOffset, selected, focusOffset);
  originalSelection = document.getSelection;
  document.getSelection = function () {
    selectionReads++;
    return originalSelection.call(this);
  };
  for (let i = 1; i <= 6; i++) await apply(i);
  if (name === "field rotation") {
    const field = view.element.lastChild.firstChild;
    field.focus({ preventScroll: true });
    field.setSelectionRange(5, 9, "backward");
    view.field = field;
    view.offset = root.scrollHeight - root.clientHeight - 5;
    root.scrollTop = view.offset;
    assert.ok(view.offset > 0 && root.scrollTop === view.offset, "scrollable list");
    view.scrollChanges = 0;
  }
  first = root.firstChild;
  selectionReads = writerCount = 0;
};

exports.run = async () => {
  const times = [];
  for (let i = 1; i <= samples; i++) {
    const phase = 6 + i;
    const start = performance.now();
    await apply(phase);
    times.push(performance.now() - start);
    if (rows)
      assert.equal(
        root.firstChild.textContent,
        scenario.startsWith("prefix") && phase % 2 ? "new row 0" : "row 0",
      );
    if (scenario === "reorder")
      assert.equal(view.element.firstChild.firstChild.textContent, "row 0 " + (phase % 2));
    if (scenario === "block rotation") {
      assert.equal(view.element.firstChild.textContent, "row " + (phase % 2 ? block : 0));
      assert.equal(view.element.lastChild.textContent, "row " + (phase % 2 ? block - 1 : 1999));
    }
    if (scenario === "sparse updates") {
      assert.equal(view.element.children[1].textContent, "row 1 " + phase);
      assert.equal(view.element.children[1998].textContent, "row 1998 " + phase);
    }
    if (scenario === "field rotation") {
      const { field } = view;
      assert.ok(
        document.activeElement === field &&
          field.parentElement === (phase % 2 ? view.element.firstChild : view.element.lastChild),
        "active field followed row",
      );
      assert.deepEqual(
        [field.selectionStart, field.selectionEnd, field.selectionDirection],
        [5, 9, "backward"],
      );
      if (root.scrollTop !== view.offset) view.scrollChanges++;
    }
    if (scenario === "cache tour") {
      assert.equal(view.element.firstChild.textContent, "row " + pageStart(phase));
      assert.equal(view.element.lastChild.textContent, "row " + (pageStart(phase) + count - 1));
    }
    if (scenario.endsWith("slide"))
      assert.equal(
        view.element.firstChild.textContent,
        "row " + (phase % 2) * (scenario === "block slide" ? block : 1),
      );
    if (selected) {
      const selection = window.getSelection();
      assert.ok(
        selection.anchorNode === selected && selection.focusNode === selected,
        "selection endpoints changed",
      );
      const shift = rows && phase % 2 ? 4 : 0;
      assert.equal(selection.anchorOffset, anchorOffset + shift);
      assert.equal(selection.focusOffset, focusOffset + shift);
    }
  }
  times.sort((a, b) => a - b);
  const percentile = (fraction) => Number(times[Math.ceil(samples * fraction) - 1].toFixed(3));
  return {
    samples,
    medianMs: percentile(0.5),
    p95Ms: percentile(0.95),
    worstMs: percentile(1),
    writerCount,
    selectionReads,
  };
};

exports.verify = async () => {
  const checks = {};
  document.getSelection = originalSelection;
  assert.ok(root.firstChild === first, "root retained");
  if (rows) assert.equal(root.lastChild.textContent, "row " + (rows.length - 1));
  else if (scenario === "listener" || scenario === "shared listener") {
    view.element.lastChild.click();
    assert.deepEqual(clicked, [count - 1, 6 + samples]);
    checks.bindings = new Set(
      view.virtualNode.children.map((row) => row.boundListeners.click),
    ).size;
  } else if (scenario === "cache tour") {
    const mounted = view.cache.filter((row) => row.domNode);
    checks.cachedRows = view.cache.length;
    checks.detachedRows = mounted.filter((row) => !row.domNode.isConnected).length;
    assert.equal(mounted.length - checks.detachedRows, count);
    view.element.firstChild.click();
    assert.deepEqual(clicked, [pageStart(view.phase), view.phase]);
  } else if (scenario === "fresh descriptions") {
    assert.equal(view.element.children.length, 2000);
    assert.equal(view.element.lastChild.textContent, "row 1999title");
  } else if (scenario === "attributes") {
    checks.attributeWrites = 0;
    const changes = new MutationObserver((records) => {
      checks.attributeWrites += records.length;
    });
    changes.observe(view.element, { attributes: true, subtree: true });
    await apply(7 + samples);
    checks.attributeWrites += changes.takeRecords().length;
    changes.disconnect();
    assert.equal(view.element.lastChild.dataset.index, String(count - 1));
    assert.equal(view.element.lastChild.getAttribute("aria-posinset"), String(count));
  } else if (scenario === "block rotation" || scenario === "sparse updates") {
    // Count structural changes independently of the timed iterations.
    const changes = new MutationObserver(() => {});
    changes.observe(view.element, { childList: true });
    view.phase++;
    etch.updateSync(view);
    checks.movedRows = changes.takeRecords().reduce((n, r) => n + r.removedNodes.length, 0);
    changes.disconnect();
    assert.equal(checks.movedRows, scenario === "block rotation" ? block : 0);
  } else if (scenario === "field rotation") checks.scrollChanges = view.scrollChanges;
  else if (scenario === "stream") assert.equal(view.element.textContent, view.text);
  else if (scenario === "reorder")
    assert.equal(view.element.firstChild.firstChild.textContent, "row 0 0");
  else if (scenario.startsWith("counter")) {
    assert.equal(view.element.firstChild.textContent, 1006 + samples + " ms");
    const changes = new MutationObserver(() => {});
    changes.observe(view.element, { characterData: true, subtree: true });
    view.phase++;
    etch.updateSync(view);
    checks.textWrites = changes.takeRecords().length;
    changes.disconnect();
    assert.equal(view.element.lastChild.textContent, 1007 + samples + " ms");
  } else assert.equal(view.element.firstChild.textContent, "row 0");
  const selection = window.getSelection();
  const keptSelection = selected
    ? selection.anchorNode === selected &&
      selection.focusNode === selected &&
      selection.anchorOffset === anchorOffset &&
      selection.focusOffset === focusOffset
    : null;
  selection.removeAllRanges();
  if (rows) for (const row of rows) etch.destroySync(row);
  else etch.destroySync(view);
  root.remove();
  etch.setScheduler(null);
  rows = view = root = selected = first = clicked = null;
  return { keptSelection, ...checks };
};
