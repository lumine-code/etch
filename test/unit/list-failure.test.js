const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../helpers/setup");
const etch = require("../../lib");
const $ = etch.dom;

for (const [label, keys, next] of [
  ["slide forward", "abc", "bcd"],
  ["slide backward", "abc", "zab"],
  ["two-row shift", "abcde", "cdefg"],
  ["disjoint replacement", "abc", "xyz"],
  ["mixed reorder", "abcd", "ycaz"],
  ["append", "abc", "abcxy"],
  ["prepend", "abc", "xyabc"],
  ["empty list", "", "xy"],
  ["raw preview", null, "xy"],
]) {
  test("construction failure keeps the original list intact during " + label, (t) => {
    let order = keys,
      failing = false;
    const added = new Set(Array.from(next).filter((key) => !keys?.includes(key)));
    const failAt = Array.from(added).at(-1);
    const created = [],
      destroyed = [],
      published = [];
    class Row {
      constructor({ key }) {
        if (failing && key === failAt) throw new Error("row failed");
        this.key = key;
        this.element = document.createElement("input");
        this.element.value = key + " value";
        created.push(key);
      }
      update() {}
      destroy() {
        destroyed.push(this.key);
      }
    }
    const ref = (node) => published.push(node?.key ?? null);
    const view = {
      render() {
        return order === null
          ? $("main", { innerHTML: "<input value='preview'>" })
          : $(
              "main",
              null,
              Array.from(order, (key) => $(Row, { key, ref: added.has(key) ? ref : key })),
            );
      },
      update() {},
    };
    etch.initialize(view);
    document.body.appendChild(view.element);
    t.after(() => etch.destroySync(view));
    const initial = Array.from(view.element.children);
    const focus = initial.find((n) => !next.includes(n.value[0])) ?? initial[0];
    if (focus) {
      focus.focus();
      focus.setSelectionRange(1, 4, "backward");
    }
    const observer = new window.MutationObserver(() => {});
    observer.observe(view.element, { childList: true });
    t.after(() => observer.disconnect());
    created.length = 0;
    order = next;
    failing = true;
    assert.throws(() => etch.updateSync(view), /row failed/);
    assert.equal(observer.takeRecords().length, 0, "no temporary removals or insertions");
    assert.deepEqual(published, []);
    assert.deepEqual(destroyed, [...created].reverse());
    for (const [index, key] of Array.from(keys ?? "").entries()) {
      assert.ok(view.refs[key]?.element === initial[index], "kept original ref " + key);
    }
    if (focus) {
      assert.ok(document.activeElement === focus, "kept the original field focused");
      assert.deepEqual(
        [focus.selectionStart, focus.selectionEnd, focus.selectionDirection],
        [1, 4, "backward"],
      );
    }
    failing = false;
    etch.updateSync(view);
    assert.deepEqual(
      Array.from(view.element.children, (node) => node.value[0]),
      Array.from(next),
    );
    assert.deepEqual(published, Array.from(added));
    for (const [index, key] of Array.from(keys ?? "").entries()) {
      if (next.includes(key))
        assert.ok(view.element.children[next.indexOf(key)] === initial[index], "kept " + key);
    }
  });
}

test("failed construction can be retried with the same incoming virtual nodes", (t) => {
  let fail = true;
  let useNew = false;
  let disposed = 0;
  class Good {
    constructor() {
      this.element = document.createElement("span");
    }
    destroy() {
      disposed++;
    }
  }
  class Last {
    constructor() {
      if (fail) throw new Error("not ready");
      this.element = document.createElement("aside");
    }
  }
  const next = $("section", null, $(Good, { ref: "good" }), $(Last));
  const view = {
    render() {
      return useNew ? next : $("section", null, $("input", { ref: "field" }));
    },
    update() {},
  };
  etch.initialize(view);
  document.body.appendChild(view.element);
  t.after(() => etch.destroySync(view));
  const field = view.refs.field;
  useNew = true;
  for (let i = 1; i <= 2; i++) {
    assert.throws(() => etch.updateSync(view), /not ready/);
    assert.ok(field.isConnected && view.refs.field === field, "kept initial control");
    assert.equal(disposed, i);
    for (const node of next.children)
      assert.ok(!node.component && !node.domNode, "released abandoned tree");
  }
  fail = false;
  etch.updateSync(view);
  assert.equal(view.element.children.length, 2);
  assert.ok(view.refs.good.element === view.element.firstChild, "published successful retry");
});

test("insertion resolves roots switched by the final ref before mounting", (t) => {
  let visible = false;
  class Item {
    constructor() {
      this.tag = "div";
      etch.initialize(this);
    }
    render() {
      return $(this.tag);
    }
    update() {}
    destroy() {
      etch.destroySync(this);
    }
  }
  const view = {
    render() {
      return $(
        "section",
        null,
        visible
          ? [
              $(Item, { ref: "first" }),
              $("i", {
                ref: (node) => {
                  if (!node) return;
                  this.refs.first.tag = "label";
                  etch.updateSync(this.refs.first);
                },
              }),
            ]
          : null,
      );
    },
    update() {},
  };
  etch.initialize(view);
  t.after(() => etch.destroySync(view));
  visible = true;
  etch.updateSync(view);
  assert.equal(view.element.firstChild.localName, "label");
  assert.ok(
    view.virtualNode.children[0].domNode === view.element.firstChild,
    "vnode points at current element",
  );
});

test("multi-row slides retain a selected row, fixed edges and updated labels", (t) => {
  const keys = (start) => Array.from({ length: 180 }, (_, i) => start + i);
  let order = keys(0);
  let version = 0;
  const view = {
    render() {
      return $(
        "main",
        null,
        $("header", { key: "h" }),
        order.map((key) => $("span", { key }, key + " row " + version)),
        $("footer", { key: "f" }),
      );
    },
    update() {},
  };
  etch.initialize(view);
  document.body.appendChild(view.element);
  t.after(() => etch.destroySync(view));
  const parent = view.element;
  const selected = parent.children[91].firstChild;
  const sel = window.getSelection();
  sel.setBaseAndExtent(selected, 6, selected, 3);
  const observer = new window.MutationObserver(() => {});
  observer.observe(parent, { childList: true });
  t.after(() => {
    observer.disconnect();
    sel.removeAllRanges();
  });
  let start = 0;
  for (const next of [24, 48, 24, 0, 64, 0, 65, 0]) {
    order = keys(next);
    version++;
    etch.updateSync(view);
    const changes = observer.takeRecords();
    const n = Math.abs(next - start);
    assert.equal(changes.flatMap((c) => Array.from(c.removedNodes)).length, n);
    assert.equal(changes.flatMap((c) => Array.from(c.addedNodes)).length, n);
    assert.equal(parent.children[1].textContent, next + " row " + version);
    assert.equal(parent.children[180].textContent, next + 179 + " row " + version);
    assert.ok(sel.anchorNode === selected && sel.focusNode === selected, "stable text node");
    assert.deepEqual([sel.anchorOffset, sel.focusOffset], [6, 3]);
    assert.equal(sel.toString(), "row");
    assert.equal(parent.firstChild.localName, "header");
    assert.equal(parent.lastChild.localName, "footer");
    start = next;
  }
  const original = Array.from(parent.children).slice(1, -1);
  order = [...order.slice(24), ...order.slice(0, 24)];
  etch.updateSync(view);
  assert.ok(
    order.every((key, i) => parent.children[i + 1] === original[key]),
    "a block rotation keeps both edges",
  );
  order = [...order.slice(24), ...keys(180).slice(0, 24)];
  [order[50], order[51]] = [order[51], order[50]];
  etch.updateSync(view);
  assert.ok(
    order.every((key, i) => parent.children[i + 1].textContent === key + " row " + version),
    "the interior edit was not skipped",
  );
});
