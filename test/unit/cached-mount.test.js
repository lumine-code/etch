const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../helpers/setup");
const etch = require("../../lib");
const $ = etch.dom;

function mount(t, render) {
  const view = { render, update() {} };
  etch.initialize(view);
  const host = document.createElement("main");
  document.body.appendChild(host);
  host.appendChild(view.element);
  t.after(() => {
    etch.destroySync(view);
    host.remove();
  });
  return { host, view };
}

for (const [label, previous, current, next] of [
  ["forward slide", "cde", "abc", "cde"],
  ["reverse slide", "abc", "cde", "abc"],
  ["separate pages", "xyz", "abc", "xyz"],
  ["mixed rows", "qz", "abcd", "cqza"],
  ["single replacement", "z", "a", "z"],
  ["append", "xy", "abc", "abcxy"],
]) {
  test("cached " + label + " survives a constructor failure and a retry", (t) => {
    let order = previous,
      fail = false;
    const retired = [],
      published = [];
    const arriving = Array.from(next).filter((key) => !current.includes(key));
    const failKey = arriving.at(-1);
    class Row {
      constructor({ key }) {
        if (fail && key === failKey) throw Error("row failed");
        this.key = key;
        this.element = document.createElement("input");
        this.element.value = key + " value";
      }
      update() {}
      destroy() {
        retired.push(this);
      }
    }
    const cache = new Map();
    function row(key) {
      if (!cache.has(key)) cache.set(key, $(Row, { key, ref: key }));
      return cache.get(key);
    }
    const { view } = mount(t, () => $("div", null, Array.from(order, row)));
    order = current;
    etch.updateSync(view);
    const old = Array.from(view.element.children);
    const snapshots = Array.from(cache, ([key, node]) => [key, node.domNode, node.component]);
    const field = old.find((node) => !next.includes(node.value[0])) ?? old[0];
    field.focus();
    field.setSelectionRange(1, 4, "backward");
    const mutations = new window.MutationObserver(() => {});
    mutations.observe(view.element, { childList: true });
    t.after(() => mutations.disconnect());
    order = next;
    fail = true;
    retired.length = 0;
    for (let i = 0; i < 2; i++) {
      assert.throws(() => etch.updateSync(view), /row failed/);
      assert.equal(mutations.takeRecords().length, 0, "nothing temporarily inserted or removed");
      assert.ok(document.activeElement === field, "focus retained");
      assert.deepEqual(
        [field.selectionStart, field.selectionEnd, field.selectionDirection],
        [1, 4, "backward"],
      );
      assert.deepEqual(Object.keys(view.refs).sort(), Array.from(current).sort());
      for (const [key, element, instance] of snapshots) {
        assert.ok(
          row(key).domNode === element && row(key).component === instance,
          "restored cached " + key,
        );
      }
      assert.deepEqual(
        retired.splice(0).map((item) => item.key),
        arriving.slice(0, -1).reverse(),
      );
    }
    fail = false;
    etch.updateSync(view);
    for (const [index, key] of Array.from(order).entries()) {
      const child = row(key);
      assert.ok(
        view.element.children[index] === child.domNode && view.refs[key] === child.component,
        "published " + key,
      );
      if (current.includes(key))
        assert.ok(child.domNode === old[current.indexOf(key)], "kept " + key);
      else published.push(child.component);
    }
    assert.ok(
      published.every((instance) => !retired.includes(instance)),
      "kept new instances alive",
    );
  });
}

test("a cached nested component stays live while a replacement is being built", (t) => {
  let tag = "article",
    fail = true,
    old;
  const retired = [],
    calls = [],
    observed = [];
  class Editor {
    constructor() {
      this.element = document.createElement("input");
      this.element.value = "editing";
    }
    update() {}
    destroy() {
      retired.push(this);
    }
  }
  const child = $(Editor, { ref: (value) => calls.push(value) });
  const label = $(
    "button",
    {
      onClick() {
        this.clicks++;
      },
    },
    "choose",
  );
  const branch = $("section", { ref: "branch" }, child, label);
  class Probe {
    constructor() {
      observed.push(child.component === old);
      if (fail) throw Error("probe failed");
      this.element = document.createElement("i");
    }
    update() {}
  }
  const { host, view } = mount(t, () => $(tag, null, branch, tag === "article" ? null : $(Probe)));
  view.clicks = 0;
  old = child.component;
  const field = old.element,
    button = label.domNode,
    binding = label.boundListeners;
  field.focus();
  field.setSelectionRange(1, 4, "backward");
  tag = "aside";
  assert.throws(() => etch.updateSync(view), /probe failed/);
  assert.ok(
    view.element === host.firstChild && view.refs.branch === branch.domNode,
    "kept original tree",
  );
  assert.ok(document.activeElement === field && child.component === old, "kept original input");
  assert.ok(
    button === label.domNode && binding === label.boundListeners,
    "kept original listener table",
  );
  assert.ok(calls.length === 1 && calls[0] === old, "no temporary published or cleared refs");
  assert.ok(retired.length === 1 && retired[0] !== old, "only destroyed the temporary component");
  button.click();
  assert.equal(view.clicks, 1);
  fail = false;
  etch.updateSync(view);
  assert.deepEqual(observed, [true, true]);
  assert.ok(retired.length === 2 && retired[1] === old, "retired previous instance exactly once");
  assert.ok(
    calls.length === 3 && calls[1] === null && calls[2] === child.component,
    "correct ref order",
  );
  assert.ok(
    view.element === host.firstChild && child.domNode.isConnected && label.domNode.isConnected,
    "published cached nodes",
  );
  label.domNode.click();
  assert.equal(view.clicks, 2);
});
test("cached inputs forwarded through a replaced wrapper follow later unmounts and remounts", (t) => {
  class Wrapper {
    constructor(props, children) {
      this.input = children[0];
      this.visible = true;
      etch.initialize(this);
    }
    update() {}
    render() {
      return $("p", null, this.visible ? this.input : null);
    }
    destroy() {
      etch.destroySync(this);
    }
  }
  let tag = "article";
  const child = $(
    "button",
    {
      ref: "button",
      onClick() {
        this.clicked++;
      },
    },
    "choose",
  );
  const { view } = mount(t, () => $(tag, null, $(Wrapper, { ref: "wrapper" }, child)));
  view.clicked = 0;
  tag = "section";
  etch.updateSync(view);
  const wrapper = view.refs.wrapper;
  assert.ok(view.refs.button === child.domNode, "published the remounted input");
  const previous = child.domNode;
  wrapper.visible = false;
  etch.updateSync(wrapper);
  assert.ok(!previous.isConnected && !view.refs.button, "released the hidden input");
  wrapper.visible = true;
  etch.updateSync(wrapper);
  assert.ok(
    child.domNode !== previous && child.domNode === view.refs.button,
    "cache tracks the second remount",
  );
  child.domNode.click();
  assert.equal(view.clicked, 1);
});

test("evicted cached rows release DOM, event bindings and component instances", (t) => {
  class Item {
    constructor() {
      this.element = document.createElement("i");
    }
    update() {}
    destroy() {}
  }
  const cache = Array.from({ length: 250 }, (_, key) =>
    $("span", { key, onClick() {} }, $(Item), String(key)),
  );
  let start = 0;
  const { view } = mount(t, () => $("main", null, cache.slice(start, start + 25)));
  for (start = 25; start <= 225; start += 25) etch.updateSync(view);
  for (const row of cache.slice(0, 225)) {
    assert.ok(!row.domNode && !row.boundListeners, "evicted row dropped DOM and handlers");
    assert.ok(
      !row.children[0].component && !row.children[0].domNode && !row.children[1].domNode,
      "evicted subtree dropped its mount",
    );
  }
  start = 0;
  etch.updateSync(view);
  assert.ok(
    cache[0].domNode === view.element.firstChild &&
      cache[0].children[0].component.element.isConnected,
    "remounted cached content",
  );
});

test("failed ref publication leaves the mounted root available for a retry", (t) => {
  let swap = false,
    fail = true;
  const { host, view } = mount(t, () =>
    swap
      ? $("section", {
          ref: (node) => {
            if (node && fail) throw new Error("ref failed");
          },
        })
      : $("input"),
  );
  const original = view.element;
  original.focus();
  swap = true;
  assert.throws(() => etch.updateSync(view), /ref failed/);
  assert.ok(
    original === view.virtualNode.domNode && document.activeElement === original,
    "retained the working mount",
  );
  fail = false;
  etch.updateSync(view);
  assert.ok(
    view.element === host.firstChild && view.element.localName === "section",
    "replaced on retry",
  );
});

test("teardown releases cached handles without clearing a synchronous remount", (t) => {
  const text = $("span", { ref: "label" }, "ready");
  let remount = true;
  const tree = $(
    "div",
    {
      ref: (node) => {
        if (!node && remount) {
          remount = false;
          etch.initialize(view);
          document.body.appendChild(view.element);
        }
      },
    },
    text,
  );
  const view = {
    render() {
      return tree;
    },
    update() {},
  };
  etch.initialize(view);
  document.body.appendChild(view.element);
  t.after(() => etch.destroySync(view));
  const first = tree.domNode;
  etch.destroySync(view);
  assert.ok(
    !first.isConnected && tree.domNode === view.element && view.element.isConnected,
    "kept only the new root",
  );
  assert.ok(text.domNode === view.refs.label && text.domNode.isConnected, "kept new handles");
  etch.destroySync(view);
  for (const node of [tree, text, text.children[0]])
    assert.ok(!node.domNode && !node.context, "released the last mount");
});

test("a failed forwarded replacement cannot destroy the previous slot or clear its callback", (t) => {
  const calls = [],
    destroyed = [];
  class Editor {
    constructor() {
      this.element = document.createElement("input");
    }
    update() {}
    destroy() {
      destroyed.push(this);
    }
  }
  class Wrapper {
    constructor(props, children) {
      this.input = children[0];
      etch.initialize(this);
    }
    render() {
      return $("p", null, this.input);
    }
    update() {}
    destroy() {
      etch.destroySync(this);
    }
  }
  class Failure {
    constructor() {
      throw new Error("last row");
    }
  }
  const slot = $(Editor, { ref: (value) => calls.push(value) });
  let fault = false;
  const { view } = mount(t, () =>
    $(
      fault ? "article" : "section",
      null,
      $(Wrapper, { ref: "wrapper" }, slot),
      fault ? $(Failure) : null,
    ),
  );
  const wrapper = view.refs.wrapper,
    editor = slot.component;
  editor.element.focus();
  fault = true;
  assert.throws(() => etch.updateSync(view), /last row/);
  assert.ok(calls.length === 1 && calls[0] === editor, "no false release");
  assert.ok(
    destroyed.length === 1 && destroyed[0] !== editor,
    "discarded only the provisional editor",
  );
  assert.ok(
    view.refs.wrapper === wrapper &&
      slot.component === editor &&
      document.activeElement === editor.element,
    "kept the original slot active",
  );
});

test("a cached listener remains removable after a parent root changes", (t) => {
  let active = true,
    tag = "article";
  const handler = function () {
    this.hits++;
  };
  const button = $("button", { onClick: handler, ref: "item" }, "go");
  const { view } = mount(t, () =>
    $(tag, null, active ? button : $("button", { ref: "item" }, "go")),
  );
  view.hits = 0;
  for (let i = 0; i < 12; i++) {
    tag = i % 2 ? "article" : "section";
    etch.updateSync(view);
    button.domNode.click();
    assert.equal(view.hits, i + 1);
  }
  active = false;
  etch.updateSync(view);
  view.refs.item.click();
  assert.equal(view.hits, 12);
});
