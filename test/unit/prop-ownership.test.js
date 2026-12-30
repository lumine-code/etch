const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../helpers/setup");
const etch = require("../../lib");
const patch = require("../../lib/patch");
const $ = etch.dom;

test("new native descendants are created in the document that owns the moved view", (t) => {
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  const received = [];
  let show = false;
  const view = {
    render: () =>
      $(
        "div",
        null,
        show
          ? $(
              "button",
              {
                ref: (node) => {
                  if (node) received.push(node.ownerDocument);
                },
              },
              "ready",
            )
          : null,
      ),
    update() {},
  };
  etch.initialize(view);
  doc.body.appendChild(view.element);
  t.after(() => {
    etch.destroySync(view);
    frame.remove();
  });
  show = true;
  etch.updateSync(view);
  assert.ok(
    received.length === 1 && received[0] === doc,
    "ref observed the correct document before insertion",
  );
  assert.ok(
    view.element.firstChild instanceof frame.contentWindow.HTMLButtonElement,
    "button belongs to the new window",
  );
});

test("checkboxes restore controlled state after a click without redundant writes", (t) => {
  const view = {
    render: () => $("input", { type: "checkbox", checked: false, indeterminate: true }),
    update() {},
  };
  etch.initialize(view);
  t.after(() => etch.destroySync(view));
  const input = view.element;
  input.click();
  assert.equal(input.checked, true);
  assert.equal(input.indeterminate, false);
  etch.updateSync(view);
  assert.equal(input.checked, false);
  assert.equal(input.indeterminate, true);
  for (const name of ["checked", "indeterminate"]) {
    const { get } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), name);
    Object.defineProperty(input, name, {
      get,
      set() {
        assert.fail("redundant " + name + " assignment");
      },
    });
  }
  etch.updateSync(view);
});

test("named refs are plain own properties even for inherited names", (t) => {
  let name = "__proto__";
  const view = { render: () => $("button", { ref: name }), update() {} };
  etch.initialize(view);
  t.after(() => etch.destroySync(view));
  for (name of ["__proto__", "constructor", "__proto__", "toString"]) {
    etch.updateSync(view);
    assert.ok(Object.getPrototypeOf(view.refs) === Object.prototype, "plain refs object");
    assert.deepEqual(Object.keys(view.refs), [name]);
    assert.ok(view.refs[name] === view.element, "assigned the actual button");
  }
  etch.destroySync(view);
  assert.deepEqual(view.refs, {});
});

test("inline handlers do not leak across siblings or overwrite the shared source", () => {
  const calls = [];
  const on = Object.freeze({ click: () => calls.push("default") });
  const props = Object.freeze({ on, class: "button", onClick: () => calls.push("first") });
  const tree = $(
    "div",
    null,
    $("button", props),
    $("button", { on }),
    $("button", { on, onClick: () => calls.push("last") }),
  );
  const element = etch.render(tree);
  for (const child of element.children) child.click();
  assert.deepEqual(calls, ["first", "default", "last"]);
  assert.equal(element.firstChild.className, "button");
  assert.ok(!Object.hasOwn(props, "className"));
});

test("reusing a mutable event map replaces and removes the attached callbacks", () => {
  const calls = [];
  const on = { click: () => calls.push("a") };
  const view = {
    render() {
      return $("button", { on });
    },
    update() {},
  };
  etch.initialize(view);
  view.element.click();
  on.click = () => calls.push("b");
  etch.updateSync(view);
  view.element.click();
  delete on.click;
  etch.updateSync(view);
  view.element.click();
  assert.deepEqual(calls, ["a", "b"]);
  etch.destroySync(view);
});

test("many rows share a method binding only within their own owner", () => {
  const calls = [];
  function click(e) {
    calls.push([this, e.currentTarget.textContent]);
  }
  function view() {
    const list = {
      omit: -1,
      render() {
        return $(
          "div",
          null,
          Array.from({ length: 200 }, (_, i) =>
            $("button", { key: i, onClick: this.omit === i ? null : click }, i),
          ),
        );
      },
      update() {},
    };
    etch.initialize(list);
    return list;
  }
  const a = view(),
    b = view();
  const handlers = new Set(a.virtualNode.children.map((node) => node.boundListeners.click));
  assert.equal(handlers.size, 1);
  assert.ok(
    !handlers.has(b.virtualNode.children[0].boundListeners.click),
    "separate binding for other owner",
  );
  a.omit = 0;
  etch.updateSync(a);
  a.element.firstChild.click();
  a.element.lastChild.click();
  b.element.firstChild.click();
  assert.equal(calls.length, 2);
  assert.ok(calls[0][0] === a && calls[1][0] === b, "both owners are correct");
  assert.deepEqual(
    calls.map((call) => call[1]),
    ["199", "0"],
  );
  etch.destroySync(a);
  etch.destroySync(b);
});

test("changing an explicit listener context rebinds an otherwise unchanged handler", () => {
  const calls = [];
  function handler() {
    calls.push(this);
  }
  const first = {},
    second = {};
  const before = $("button", { onClick: handler });
  const node = etch.render(before, { listenerContext: first });
  node.click();
  const after = $("button", { onClick: handler });
  patch(before, after, { listenerContext: second });
  node.click();
  patch(after, $("button", null));
  node.click();
  assert.ok(
    calls.length === 2 && calls[0] === first && calls[1] === second,
    "stale binding removed",
  );
});

test("replacement during dispatch respects native listener order", () => {
  const calls = [];
  const owner = {};
  let tree = $("button", null);
  const node = etch.render(tree);
  function replace(next) {
    const after = $("button", { onClick: next });
    patch(tree, after, { listenerContext: owner });
    tree = after;
  }
  node.addEventListener(
    "click",
    () => {
      calls.push("first");
      replace(() => calls.push("new"));
    },
    { once: true },
  );
  replace(() => calls.push("old"));
  node.addEventListener("click", () => calls.push("last"));
  node.click();
  assert.deepEqual(calls, ["first", "last"]);
  node.click();
  assert.deepEqual(calls, ["first", "last", "last", "new"]);
});

test("equivalent serialized dataset and ARIA values produce no mutations", () => {
  const before = $("div", {
    dataset: { index: 1, ready: true },
    attributes: { "aria-rowindex": "1", "aria-selected": "false" },
  });
  const node = etch.render(before);
  const observer = new window.MutationObserver(() => {});
  observer.observe(node, { attributes: true });
  const next = $("div", {
    dataset: { index: "1", ready: "true" },
    attributes: { "aria-rowindex": 1, "aria-selected": false },
  });
  patch(before, next);
  assert.equal(observer.takeRecords().length, 0);
  patch(next, $("div", { attributes: { "aria-selected": true } }));
  assert.equal(node.getAttribute("aria-selected"), "true");
  assert.equal(node.hasAttribute("aria-rowindex"), false);
  assert.equal(node.hasAttribute("data-index"), false);
  observer.disconnect();
});

for (const tag of ["div", "svg"]) {
  test("dropping a style map keeps host styles on " + tag, () => {
    const before = $(tag, { style: { height: "10px", "--row-count": 2 } });
    const node = etch.render(before);
    assert.equal(node.style.getPropertyValue("--row-count"), "2");
    node.style.color = "red";
    node.style.setProperty("--host", "keep");
    const after = $(tag, { style: { "--row-count": 3 } });
    patch(before, after);
    assert.equal(node.style.getPropertyValue("--row-count"), "3");
    assert.equal(node.style.height, "");
    patch(after, $(tag, null));
    assert.equal(node.style.getPropertyValue("--row-count"), "");
    assert.equal(node.style.getPropertyValue("--host"), "keep");
    assert.equal(node.style.color, "red");
  });
}
