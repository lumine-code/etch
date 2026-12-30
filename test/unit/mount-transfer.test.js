const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../helpers/setup");
const etch = require("../../lib");
const mounts = require("../../lib/mount-state");
const $ = etch.dom;

function setup(t, render) {
  const view = { render, update() {} };
  etch.initialize(view);
  document.body.appendChild(view.element);
  t.after(() => etch.destroySync(view));
  return view;
}

test("refreshing aligned rows releases stale handles without buffering individual nodes", (t) => {
  const view = setup(t, () =>
    $(
      "article",
      null,
      Array.from({ length: 200 }, (_, key) =>
        $("div", { key }, $("span", null, key), $("b", null, "title")),
      ),
    ),
  );
  const previous = view.virtualNode;
  const first = view.element.firstChild;
  const singles = t.mock.method(mounts, "capture");
  const pairs = t.mock.method(mounts, "capturePair");
  etch.updateSync(view);
  assert.equal(singles.mock.callCount(), 0);
  assert.equal(pairs.mock.callCount(), 0);
  assert.ok(view.element.firstChild === first, "first row stayed mounted");
  for (const row of previous.children) {
    assert.ok(!row.domNode && !row.context, "released the previous row");
    for (const label of row.children)
      assert.ok(!label.domNode && !label.children[0].domNode, "released the nested text");
  }
});

for (const keyed of [false, true]) {
  test(
    "exchanging cached " +
      (keyed ? "keyed" : "unkeyed") +
      " controls across parents preserves correct handles",
    (t) => {
      const hits = [];
      const controls = Array.from("abc", (id) =>
        $(
          "button",
          {
            key: keyed ? id : undefined,
            ref: id,
            onClick() {
              hits.push(id);
            },
          },
          $("b", null, id),
        ),
      );
      let order = controls.slice();
      const view = setup(t, () =>
        $(
          "main",
          null,
          order.map((control) => $("section", null, control)),
        ),
      );
      for (let i = 0; i < 8; i++) {
        order.push(order.shift());
        etch.updateSync(view);
        const labels = order.map((v) => v.props.ref);
        assert.equal(view.element.textContent, labels.join(""));
        for (let j = 0; j < order.length; j++) {
          const control = order[j],
            node = view.element.children[j].firstChild;
          assert.ok(
            control.domNode === node && view.refs[labels[j]] === node,
            "current button and ref",
          );
          assert.ok(
            control.children[0].domNode === node.firstChild &&
              control.children[0].children[0].domNode === node.firstChild.firstChild,
            "current nested label",
          );
          node.click();
        }
        assert.deepEqual(hits.splice(0), labels);
      }
    },
  );
}

test("a component inserted under a new parent cannot be torn down as the old child", (t) => {
  const retired = [];
  class Item {
    constructor() {
      this.element = document.createElement("input");
    }
    update() {}
    destroy() {
      retired.push(this);
      this.element.remove();
    }
  }
  const item = $(Item, { ref: "item" });
  let index = 1;
  const view = setup(t, () =>
    $(
      "main",
      null,
      [0, 1].map((i) => $("section", null, i === index ? item : null)),
    ),
  );
  for (let i = 1; i <= 6; i++) {
    const old = item.component;
    index = 1 - index;
    etch.updateSync(view);
    assert.ok(retired.length === i && retired.at(-1) === old, "retired previous instance only");
    assert.ok(
      view.refs.item === item.component && item.component !== old,
      "published new instance",
    );
    assert.ok(
      item.domNode === view.element.children[index].firstChild && item.domNode.isConnected,
      "new control mounted",
    );
    assert.equal(view.element.children[1 - index].childNodes.length, 0);
  }
});

test("handing a cached text node between two textContent labels updates both", (t) => {
  const text = $("span", null, "item").children[0];
  let index = 1;
  const view = setup(t, () =>
    $(
      "main",
      null,
      [0, 1].map((i) =>
        i === index ? $("section", null, text) : $("section", { textContent: "other" }),
      ),
    ),
  );
  for (let i = 0; i < 6; i++) {
    index = 1 - index;
    etch.updateSync(view);
    assert.equal(view.element.children[index].textContent, "item");
    assert.equal(view.element.children[1 - index].textContent, "other");
    assert.ok(text.domNode === view.element.children[index].firstChild, "cached node moved");
  }
});

test("old descriptions release all handles after nested moves, slides and suffix matches", (t) => {
  const make = (key, tag = "span") => $(tag, { key }, $("b", null, String(key)));
  let values = [1, 2, 3, 4, 5, 6, 7, 8].map((key) => make(key));
  const view = setup(t, () => $("main", null, values));
  for (const keys of [
    [0, 1, 2, 3, 4, 5, 6, 7, 8],
    [0, 2, 4, 1, 5, 6, 8],
    [4, 2, 1, 0, 7, 5, 6, 8],
    [1, 0, 7, 5, 6, 8, 9, 10],
    [0, 7, 5, 6, 8, 9, 10, 11],
  ]) {
    const previous = values;
    values = keys.map((key) => make(key));
    etch.updateSync(view);
    for (const old of previous) {
      for (const node of [old, old.children[0], old.children[0].children[0]]) {
        assert.ok(!node.domNode && !node.context, "released superseded subtree");
      }
    }
    for (const [index, row] of values.entries())
      assert.ok(row.domNode === view.element.children[index], "connected replacement");
  }
});
for (const component of [false, true]) {
  test(
    "moved " +
      (component ? "component" : "element") +
      " callback releases before the new target in either direction",
    (t) => {
      const calls = [];
      class Row {
        constructor() {
          this.element = document.createElement("span");
        }
        update() {}
        destroy() {
          this.element.remove();
        }
      }
      let index = 1;
      const node = $(component ? Row : "span", { ref: (value) => calls.push(value) });
      const view = setup(t, () =>
        $(
          "main",
          null,
          [0, 1].map((i) => $("section", null, i === index ? node : null)),
        ),
      );
      for (let i = 1; i <= 5; i++) {
        index = 1 - index;
        etch.updateSync(view);
        assert.equal(calls.length, 2 * i + 1);
        assert.ok(
          calls.at(-2) === null && calls.at(-1) === (component ? node.component : node.domNode),
          "old callback cannot clear the new ref",
        );
        assert.ok(
          node.domNode === view.element.children[index].firstChild,
          "published the new child",
        );
      }
    },
  );
}

test("a failed parent swap can retry without losing the old bindings", (t) => {
  const calls = [];
  let swap = false;
  let fault = true;
  class Fail {
    constructor() {
      if (fault) throw new Error("failed on purpose");
      this.element = document.createElement("u");
    }
    update() {}
  }
  const item = $("button", { ref: "item", onClick: () => calls.push("ok") }, "item");
  const view = setup(t, () => $(swap ? "article" : "section", null, item, swap ? $(Fail) : null));
  const button = item.domNode;
  button.focus();
  swap = true;
  assert.throws(() => etch.updateSync(view), /failed on purpose/);
  assert.ok(
    item.domNode === button && document.activeElement === button,
    "kept focused input on failure",
  );
  button.click();
  fault = false;
  etch.updateSync(view);
  item.domNode.click();
  assert.deepEqual(calls, ["ok", "ok"]);
});

test("forwarded content keeps the creator's owner during replacement and subsequent updates", (t) => {
  class Wrapper {
    constructor(props, children) {
      this.children = children;
      etch.initialize(this);
    }
    update(props, children) {
      this.children = children;
      etch.updateSync(this);
    }
    render() {
      return $("nav", null, this.children);
    }
    destroy() {
      etch.destroySync(this);
    }
  }
  let name = "old";
  const calls = [];
  function click() {
    calls.push(this);
  }
  const view = setup(t, () =>
    $(
      "main",
      null,
      $(
        Wrapper,
        { ref: "wrapper" },
        $("div", null, $("button", { ref: name, onClick: click }, name)),
      ),
    ),
  );
  const original = view.refs.old;
  for (name of ["next", "old", "final"]) {
    etch.updateSync(view);
    assert.ok(view.refs[name] === original, "retained button belongs to the outer owner");
    assert.deepEqual(Object.keys(view.refs.wrapper.refs), []);
    original.click();
  }
  assert.ok(
    calls.length === 3 && calls.every((owner) => owner === view),
    "handler belongs to creator",
  );
});

for (const keyed of [true, false]) {
  test(
    "retry midway through a " +
      (keyed ? "keyed" : "positional") +
      " exchange preserves both callback refs",
    (t) => {
      let fail = false;
      let left = 0;
      class Middle {
        constructor() {
          this.element = document.createElement("i");
        }
        update() {
          if (fail) throw new Error("middle failed");
        }
      }
      const calls = [[], []];
      const buttons = calls.map((history, i) =>
        $("button", { key: keyed ? i : undefined, ref: (node) => history.push(node) }, i),
      );
      const view = setup(t, () =>
        $(
          "main",
          null,
          $("section", null, buttons[left]),
          $(Middle),
          $("section", null, buttons[1 - left]),
        ),
      );
      left = 1;
      fail = true;
      assert.throws(() => etch.updateSync(view), /middle failed/);
      fail = false;
      etch.updateSync(view);
      assert.equal(view.element.textContent, "10");
      for (const [i, history] of calls.entries()) {
        assert.equal(history.length, 3);
        assert.ok(
          history[1] === null && history[2] === view.element.children[2 - 2 * i].firstChild,
          "released once and kept the live button",
        );
      }
    },
  );

  test(
    "retry keeps completed exchanges when a later sibling fails " +
      (keyed ? "with keys" : "without keys"),
    (t) => {
      const hits = [];
      const buttons = Array.from("ab", (id) =>
        $("button", { key: keyed ? id : undefined, ref: id, onClick: () => hits.push(id) }, id),
      );
      let left = 0,
        fail = false;
      class Tail {
        constructor() {
          this.element = document.createElement("i");
        }
        update() {
          if (fail) throw new Error("tail failed");
        }
      }
      const view = setup(t, () =>
        $(
          "main",
          null,
          $("section", null, buttons[left]),
          $("section", null, buttons[1 - left]),
          $(Tail),
        ),
      );
      left = 1;
      fail = true;
      assert.throws(() => etch.updateSync(view), /tail failed/);
      fail = false;
      etch.updateSync(view);
      assert.equal(view.element.textContent, "ba");
      for (const [index, id] of ["b", "a"].entries()) {
        const button = view.element.children[index].firstChild;
        assert.ok(
          button === view.refs[id] && button === buttons[1 - index].domNode,
          "kept the correct handle",
        );
        button.click();
      }
      assert.deepEqual(hits, ["b", "a"]);
      left = 0;
      etch.updateSync(view);
      assert.equal(view.element.textContent, "ab");
    },
  );
}
