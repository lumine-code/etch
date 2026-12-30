const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../helpers/setup");
const etch = require("../../lib");
const $ = etch.dom;

function setup(t, render) {
  const view = { render, update() {} };
  etch.initialize(view);
  document.body.appendChild(view.element);
  t.after(() => etch.destroySync(view));
  return view;
}

test("swapping cached unkeyed labels keeps the original DOM, refs and click targets", (t) => {
  const hits = [];
  const rows = ["A", "B", "C"].map((name) =>
    $(
      "button",
      {
        ref: name,
        onClick() {
          hits.push(name);
        },
      },
      name,
    ),
  );
  let order = rows;
  const view = setup(t, () => $("main", null, order));
  const buttons = [...view.element.children];
  buttons[1].focus();
  for (const indices of [
    [1, 0, 2],
    [2, 1, 0],
    [0, 2, 1],
    [0, 1, 2],
  ]) {
    order = indices.map((index) => rows[index]);
    etch.updateSync(view);
    const expected = indices.map((index) => "ABC"[index]);
    assert.equal(view.element.textContent, expected.join(""));
    for (const [i, index] of indices.entries()) {
      const button = view.element.children[i];
      assert.ok(
        button === buttons[index] &&
          order[i].domNode === button &&
          view.refs[expected[i]] === button,
        "kept " + expected[i],
      );
      button.click();
    }
    assert.deepEqual(hits.splice(0), expected);
    assert.ok(document.activeElement === buttons[1], "focused button followed the reorder");
  }
});

test("a fresh sibling cannot take the input reserved by a later cached row", (t) => {
  const cached = $("input", { ref: "keep", value: "editing" });
  const keyed = $("input", { key: "pin", ref: "pin", value: "fixed" });
  let items = [cached, keyed, $("input", { value: "extra" })];
  const view = setup(t, () => $("main", null, items));
  const field = view.refs.keep;
  field.focus();
  field.setSelectionRange(1, 5, "backward");
  items = [$("input", { value: "new" }), cached, keyed];
  etch.updateSync(view);
  assert.deepEqual(
    Array.from(view.element.children, (node) => node.value),
    ["new", "editing", "fixed"],
  );
  assert.ok(
    field === view.element.children[1] &&
      field === document.activeElement &&
      field === view.refs.keep,
    "retained the original field",
  );
  assert.deepEqual(
    [field.selectionStart, field.selectionEnd, field.selectionDirection],
    [1, 5, "backward"],
  );
});

test("reusing cached components in a different order does not update or dispose the wrong instance", (t) => {
  const disposed = [];
  class Row {
    constructor({ name }) {
      this.name = name;
      this.element = document.createElement("section");
      this.element.textContent = name;
    }
    update() {
      assert.fail("a cached component should not update");
    }
    destroy() {
      disposed.push(this.name);
    }
  }
  const [a, b, c] = ["a", "b", "c"].map((name) => $(Row, { name, ref: name }));
  let order = [a, b, c];
  const view = setup(t, () => $("main", null, order));
  const original = view.refs.c;
  order = [c, a];
  etch.updateSync(view);
  assert.equal(view.element.textContent, "ca");
  assert.ok(
    view.refs.c === original &&
      c.component === original &&
      view.element.firstChild === original.element,
    "moved c",
  );
  assert.deepEqual(disposed, ["b"]);
});

test("old descriptions release their bindings when a keyed row stays mounted", (t) => {
  const calls = [];
  const make = (key, n) =>
    $(
      "button",
      {
        key,
        ref: "row" + key,
        onClick() {
          calls.push(n);
        },
      },
      String(n),
    );
  const history = Array.from({ length: 10 }, (_, i) =>
    Array.from({ length: 25 }, (_, key) => make(key, i)),
  );
  let index = 0;
  const view = setup(t, () => $("main", null, history[index]));
  const original = view.refs.row5;
  original.focus();
  for (const next of [1, 2, 3, 4, 5, 6, 7, 8, 9, 0]) {
    const previous = index;
    index = next;
    etch.updateSync(view);
    assert.ok(
      history[index][5].domNode === original &&
        view.refs.row5 === original &&
        document.activeElement === original,
      "retained the live control",
    );
    original.click();
    for (const node of history[previous]) {
      assert.ok(!node.domNode && !node.context && !node.boundListeners, "released old button");
      assert.ok(!node.children[0].domNode && !node.children[0].context, "released old text");
    }
  }
  assert.deepEqual(calls, [1, 2, 3, 4, 5, 6, 7, 8, 9, 0]);
});

test("an abandoned patch keeps matched descriptors available for retry", (t) => {
  let fail = false;
  class Tail {
    constructor() {
      this.element = document.createElement("i");
    }
    update() {
      if (fail) throw Error("tail failed");
    }
  }
  const view = setup(t, () => $("main", null, $("span", null, "item"), $(Tail)));
  const before = view.virtualNode.children[0];
  fail = true;
  assert.throws(() => etch.updateSync(view), /tail failed/);
  assert.ok(
    before.domNode === view.element.firstChild &&
      before.children[0].domNode === view.element.firstChild.firstChild,
    "kept old handles",
  );
  fail = false;
  etch.updateSync(view);
  assert.ok(!before.domNode && !before.children[0].domNode, "released only after successful retry");
});

test("a textContent handover drops the previous virtual text reference", (t) => {
  let raw = false;
  const view = setup(t, () => (raw ? $("span", { textContent: "live" }) : $("span", null, "live")));
  const label = view.virtualNode.children[0],
    text = label.domNode;
  raw = true;
  etch.updateSync(view);
  assert.ok(
    view.element.firstChild === text && !label.domNode && !label.context,
    "kept the text without retaining its old description",
  );
});
