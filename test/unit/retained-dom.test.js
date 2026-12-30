const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../helpers/setup");

const etch = require("../../lib");
const patch = require("../../lib/patch");
const $ = etch.dom;

function rows(keys) {
  return $(
    "section",
    null,
    Array.from(keys, (key) => $("div", { key }, String(key))),
  );
}

function mount(t, tree) {
  const parent = etch.render(tree);
  document.body.appendChild(parent);
  t.after(() => parent.remove());
  return parent;
}

function observe(t, parent) {
  const observer = new window.MutationObserver(() => {});
  observer.observe(parent, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
  });
  t.after(() => observer.disconnect());
  return observer;
}

for (const name of ["innerHTML", "textContent"]) {
  test("switching from " + name + " to children keeps the new subtree mounted", (t) => {
    const raw = () => $("div", { [name]: "preview" });
    const before = raw();
    const parent = mount(t, before);
    for (const props of [null, { [name]: null }]) {
      const after = $("div", props, $("button", null, "result"));
      patch(before, after);
      assert.equal(parent.innerHTML, "<button>result</button>");
      assert.ok(parent.firstChild === after.children[0].domNode, "button stayed mounted");
      patch(after, before);
      assert.equal(parent.innerHTML, "preview");
    }
  });
}

test("sliding a keyed window in either direction only mutates its edges", (t) => {
  const windowAt = (start) => rows(Array.from({ length: 100 }, (_, i) => start + i));
  let tree = windowAt(0);
  const parent = mount(t, tree);
  const observer = observe(t, parent);
  const selected = parent.children[51].firstChild;
  const selection = window.getSelection();
  selection.setBaseAndExtent(selected, 2, selected, 0);
  for (const start of [1, 0, 1, 0]) {
    const next = windowAt(start);
    patch(tree, next);
    const changes = observer.takeRecords();
    assert.equal(changes.length, 2);
    assert.deepEqual(
      changes.flatMap((c) => Array.from(c.removedNodes, (n) => n.textContent)),
      [start ? "0" : "100"],
    );
    assert.deepEqual(
      changes.flatMap((c) => Array.from(c.addedNodes, (n) => n.textContent)),
      [start ? "100" : "0"],
    );
    assert.ok(
      selection.anchorNode === selected && selection.focusNode === selected,
      "selection kept its text node",
    );
    assert.deepEqual([selection.anchorOffset, selection.focusOffset], [2, 0]);
    tree = next;
  }
});

test("reordered blocks keep the longest ordered run mounted", (t) => {
  const tree = rows("abcdefghi");
  const parent = mount(t, tree);
  const before = Array.from(parent.children);
  const observer = observe(t, parent);
  patch(tree, rows("cdefgabhi"));
  assert.equal(parent.textContent, "cdefgabhi");
  const removed = observer
    .takeRecords()
    .flatMap((c) => Array.from(c.removedNodes, (n) => n.textContent));
  assert.deepEqual(removed.sort(), ["a", "b"]);
  for (const [i, node] of before.entries()) {
    assert.ok(
      parent.children["cdefgabhi".indexOf("abcdefghi"[i])] === node,
      "retained " + node.textContent,
    );
  }
  assert.ok(tree.children.every(Boolean), "diff did not punch holes in the input tree");
});

for (const crossRow of [false, true]) {
  test(
    "preserves selection endpoints when a selected row moves" +
      (crossRow ? " across another endpoint" : ""),
    (t) => {
      const tree = rows(["alpha", "beta", "gamma"]);
      const parent = mount(t, tree);
      const anchor = parent.children[crossRow ? 1 : 0].firstChild;
      const focus = parent.children[0].firstChild;
      const selection = window.getSelection();
      selection.setBaseAndExtent(anchor, 4, focus, 1);
      patch(tree, rows(["beta", "gamma", "alpha"]));
      assert.ok(
        selection.anchorNode === anchor && selection.focusNode === focus,
        "kept both endpoints",
      );
      assert.deepEqual([selection.anchorOffset, selection.focusOffset], [4, 1]);
    },
  );
}

test("a move callback can replace the selection", (t) => {
  const tree = rows("abc");
  const parent = mount(t, tree);
  const selection = window.getSelection();
  const text = parent.firstChild.firstChild;
  selection.setBaseAndExtent(text, 1, text, 0);
  parent.moveBefore = (node, before) => {
    parent.insertBefore(node, before);
    selection.setBaseAndExtent(parent, 0, parent, 1);
  };
  patch(tree, rows("bca"));
  assert.ok(
    selection.anchorNode === parent && selection.focusNode === parent,
    "kept newer selection",
  );
  assert.deepEqual([selection.anchorOffset, selection.focusOffset], [0, 1]);
});

test("a move callback can shorten the selected text", (t) => {
  const tree = rows(["alpha", "beta", "gamma"]);
  const parent = mount(t, tree);
  const text = parent.firstChild.firstChild;
  window.getSelection().setBaseAndExtent(text, 4, text, 1);
  parent.moveBefore = (node, before) => {
    parent.insertBefore(node, before);
    text.data = "a";
  };
  patch(tree, rows(["beta", "gamma", "alpha"]));
  assert.equal(parent.textContent, "betagammaa");
});

test("switching SVG class spellings keeps the same class without rewriting it", (t) => {
  const before = $("svg", { class: "icon" });
  const parent = mount(t, before);
  const observer = observe(t, parent);
  const after = $("svg", { className: "icon" });
  patch(before, after);
  assert.equal(parent.getAttribute("class"), "icon");
  assert.equal(observer.takeRecords().length, 0);
  patch(after, $("svg", { class: "active" }));
  assert.equal(observer.takeRecords().length, 1);
  assert.equal(parent.getAttribute("class"), "active");
});

test("a stable listener survives a partial replacement and can still be removed", () => {
  const calls = [];
  const click = () => calls.push("click");
  const first = () => calls.push("first");
  const second = () => calls.push("second");
  const view = {
    listeners: { click, change: first },
    render() {
      return $("button", { on: this.listeners });
    },
    update() {},
  };
  etch.initialize(view);
  const bindings = view.virtualNode.boundListeners;
  view.listeners = { click, change: first };
  etch.updateSync(view);
  assert.ok(view.virtualNode.boundListeners === bindings, "reused unchanged event bindings");
  view.listeners = { click, change: second };
  etch.updateSync(view);
  view.element.click();
  view.element.dispatchEvent(new window.Event("change"));
  view.listeners = null;
  etch.updateSync(view);
  view.element.click();
  view.element.dispatchEvent(new window.Event("change"));
  assert.deepEqual(calls, ["click", "second"]);
  etch.destroySync(view);
});

test("equivalent numbers and strings do not invalidate text or write to controlled fields", (t) => {
  const tree = (value) =>
    $(
      "div",
      null,
      value,
      $("input", { value }),
      $("textarea", { value }),
      $("select", { value }, $("option", { value: "123" }, "123")),
    );
  const before = tree("123");
  const parent = mount(t, before);
  const observer = observe(t, parent);
  const writes = [];
  for (const field of parent.children) {
    const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value");
    Object.defineProperty(field, "value", {
      get: descriptor.get,
      set(value) {
        writes.push(value);
        descriptor.set.call(this, value);
      },
    });
  }
  const after = tree(123);
  patch(before, after);
  assert.deepEqual(writes, []);
  assert.equal(observer.takeRecords().length, 0);
  parent.children[0].value = "user edit";
  patch(after, tree(123));
  assert.equal(parent.children[0].value, "123");
  assert.equal(writes.length, 2);
});

test("children forwarded through a wrapper keep their refs and listener owner after updates", () => {
  class Wrapper {
    constructor(props, children) {
      this.children = children;
      etch.initialize(this);
    }
    render() {
      return $("div", null, this.children);
    }
    update(props, children) {
      this.children = children;
      etch.updateSync(this);
    }
    destroy() {
      etch.destroySync(this);
    }
  }
  const calls = [];
  const owner = {
    name: "initial",
    render() {
      return $(
        Wrapper,
        { ref: "wrapper" },
        this.name
          ? $(
              "span",
              null,
              $("button", {
                ref: this.name,
                onClick() {
                  calls.push(this);
                },
              }),
            )
          : null,
      );
    },
    update() {},
  };
  etch.initialize(owner);
  const button = owner.refs.initial;
  owner.name = "changed";
  etch.updateSync(owner);
  assert.ok(!owner.refs.initial && owner.refs.changed === button, "updated ref on owner");
  assert.deepEqual(owner.refs.wrapper.refs, {});
  button.click();
  assert.ok(calls.length === 1 && calls[0] === owner, "listener bound to original owner");
  owner.name = null;
  etch.updateSync(owner);
  assert.ok(!owner.refs.changed, "cleared removed ref on owner");
  etch.destroySync(owner);
});

test("many leaf reorders share an empty selection check only within one patch", (t) => {
  const table = (keys) =>
    $(
      "main",
      null,
      Array.from({ length: 50 }, (_, i) =>
        $(
          "div",
          { key: i },
          Array.from(keys, (key) => $("span", { key }, key + " label")),
        ),
      ),
    );
  const before = table("abc");
  const parent = mount(t, before);
  const selection = window.getSelection();
  selection.removeAllRanges();
  t.after(() => selection.removeAllRanges());
  const getSelection = t.mock.method(document, "getSelection", () => selection);
  const options = Object.freeze({});
  const after = table("bca");
  patch(before, after, options);
  assert.equal(getSelection.mock.callCount(), 1);
  assert.equal(parent.lastChild.textContent, "b labelc labela label");
  const selected = parent.lastChild.lastChild.firstChild;
  selection.setBaseAndExtent(selected, 5, selected, 2);
  patch(after, table("abc"), options);
  assert.ok(
    selection.anchorNode === selected && selection.focusNode === selected,
    "the next patch saw the new selection",
  );
  assert.deepEqual([selection.anchorOffset, selection.focusOffset], [5, 2]);
});

test("a ref callback can select text between two lists being reordered", (t) => {
  const selection = window.getSelection();
  selection.removeAllRanges();
  t.after(() => selection.removeAllRanges());
  const build = (keys, ref) => $("main", null, rows(keys), $("aside", { ref }), rows(keys));
  const options = { refs: {} };
  const before = build(["alpha", "beta", "gamma"], null);
  const parent = mount(t, before);
  const selected = parent.lastChild.firstChild.firstChild;
  const next = build(["beta", "gamma", "alpha"], (node) => {
    if (node) selection.setBaseAndExtent(selected, 4, selected, 1);
  });
  patch(before, next, options);
  assert.ok(
    selection.anchorNode === selected && selection.focusNode === selected,
    "kept the callback selection",
  );
  assert.deepEqual([selection.anchorOffset, selection.focusOffset], [4, 1]);
});

test("rechecks the selection after a component updates between lists", (t) => {
  const selection = window.getSelection();
  selection.removeAllRanges();
  t.after(() => selection.removeAllRanges());
  let selected;
  class Picker {
    constructor() {
      this.element = document.createElement("aside");
    }
    update() {
      selection.setBaseAndExtent(selected, 4, selected, 1);
    }
  }
  const build = (keys) => $("main", null, rows(keys), $(Picker), rows(keys));
  const before = build(["alpha", "beta", "gamma"]);
  const parent = mount(t, before);
  selected = parent.lastChild.firstChild.firstChild;
  patch(before, build(["beta", "gamma", "alpha"]));
  assert.ok(
    selection.anchorNode === selected && selection.focusNode === selected,
    "kept the new selection",
  );
  assert.deepEqual([selection.anchorOffset, selection.focusOffset], [4, 1]);
});

test("nested native cells with stable callback refs reuse one empty selection check", (t) => {
  const selection = window.getSelection();
  selection.removeAllRanges();
  t.after(() => selection.removeAllRanges());
  let refs = 0;
  const ref = () => refs++;
  const table = (keys) =>
    $(
      "main",
      null,
      Array.from({ length: 60 }, (_, i) =>
        $(
          "section",
          { key: i },
          Array.from(keys, (key) =>
            $("span", { key, ref }, $("b", null, key), $("i", null, "item " + i)),
          ),
        ),
      ),
    );
  const options = Object.freeze({ refs: {} });
  const before = table("abc");
  const parent = etch.render(before, options);
  document.body.appendChild(parent);
  t.after(() => parent.remove());
  const first = parent.firstChild.firstChild;
  const calls = t.mock.method(document, "getSelection", () => selection);
  patch(before, table("bca"), options);
  assert.equal(calls.mock.callCount(), 1);
  assert.equal(refs, 180);
  assert.ok(parent.firstChild.lastChild === first, "moved the original nested cell");
});

test("a move callback inside raw markup can select the next row and remove itself", (t) => {
  const selection = window.getSelection();
  selection.removeAllRanges();
  t.after(() => selection.removeAllRanges());
  let selected;
  class PickOnMove extends HTMLElement {
    connectedCallback() {
      this.pick();
    }
    connectedMoveCallback() {
      this.pick();
    }
    pick() {
      if (!selected) return;
      selection.setBaseAndExtent(selected, 4, selected, 1);
      this.remove();
    }
  }
  window.customElements.define("etch-pick-on-move", PickOnMove);
  const build = (keys) =>
    $(
      "main",
      null,
      $(
        "section",
        null,
        keys.map((key) =>
          $("div", {
            key,
            innerHTML:
              key === "alpha" ? "<b></b><i><etch-pick-on-move></etch-pick-on-move></i>" : key,
          }),
        ),
      ),
      rows(keys),
    );
  const before = build(["alpha", "beta", "gamma"]);
  const parent = mount(t, before);
  selected = parent.lastChild.firstChild.firstChild;
  patch(before, build(["beta", "gamma", "alpha"]));
  assert.ok(!parent.querySelector("etch-pick-on-move"), "the callback ran");
  assert.ok(
    selection.anchorNode === selected && selection.focusNode === selected,
    "preserved newer selection",
  );
  assert.deepEqual([selection.anchorOffset, selection.focusOffset], [4, 1]);
});

test("one-row slides update retained content and keep the correct anchors on reversal", (t) => {
  const build = (start, version) =>
    $(
      "main",
      null,
      $("header", { key: "head" }, "H"),
      Array.from({ length: 6 }, (_, i) =>
        $("span", { key: i + start }, String(i + start) + "-" + version),
      ),
      $("footer", { key: "foot" }, "F"),
    );
  let tree = build(0, 0);
  const parent = mount(t, tree);
  const observer = observe(t, parent);
  const pinned = parent.children[4];
  for (const [start, v] of [
    [1, 1],
    [0, 2],
    [1, 3],
    [2, 4],
    [1, 5],
    [0, 6],
  ]) {
    const next = build(start, v);
    patch(tree, next);
    const changes = observer.takeRecords().filter((r) => r.type === "childList");
    assert.equal(changes.length, 2);
    assert.ok(parent.children[4 - start] === pinned, "retained the same row");
    assert.equal(pinned.textContent, "3-" + v);
    assert.equal(parent.children[1].textContent, start + "-" + v);
    assert.equal(parent.children[6].textContent, start + 5 + "-" + v);
    assert.equal(parent.lastChild.localName, "footer");
    tree = next;
  }
});

test("a rotation or a middle edit cannot consume a row as a sliding window edge", (t) => {
  const tree = rows("abcdef");
  const parent = mount(t, tree);
  const [a, b, c, d, e, f] = parent.children;
  const rotation = rows("bcdefa");
  patch(tree, rotation);
  assert.ok(parent.lastChild === a, "moved the rotated edge instead of replacing it");
  patch(rotation, rows("cedfab"));
  const expected = [c, e, d, f, a, b];
  assert.ok(
    expected.every((node, i) => parent.children[i] === node),
    "retained every row after an interior swap",
  );
});
