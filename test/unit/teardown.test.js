const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../helpers/setup");
const etch = require("../../lib");

test("destroy keeps releasing siblings, refs and the mounted root after cleanup errors", () => {
  const events = [];
  const failure = new Error("first teardown failed");
  const refFailure = new Error("ref release failed");
  class Child {
    constructor({ name }) {
      this.name = name;
      this.element = document.createElement("i");
    }
    destroy() {
      events.push(this.name);
      if (this.name === "first") throw failure;
    }
  }
  const view = {
    render() {
      return etch.dom(
        "main",
        { ref: "root" },
        etch.dom(Child, { name: "first", ref: "first" }),
        etch.dom("span", {
          ref: (node) => {
            if (!node) {
              events.push("ref");
              throw refFailure;
            }
          },
        }),
        etch.dom(Child, { name: "second", ref: "second" }),
        etch.dom("button", {
          ref: (node) => {
            if (!node) events.push("button");
          },
        }),
      );
    },
    update() {},
  };
  etch.initialize(view);
  document.body.appendChild(view.element);
  assert.throws(
    () => etch.destroySync(view),
    (error) => {
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(error.errors, [failure, refFailure]);
      return true;
    },
  );
  assert.deepEqual(events, ["first", "second", "ref", "button"]);
  assert.equal(view.element.isConnected, false);
  assert.deepEqual(view.refs, {});
  assert.equal(view.virtualNode, null);
  etch.destroySync(view);
  assert.equal(events.length, 4);
});

test("a remount from a ref release owns a new element and a working virtual tree", (t) => {
  const view = {
    value: "old",
    render() {
      return etch.dom(
        "div",
        { ref: "root" },
        etch.dom("span", { ref: this.release }, this.value),
        etch.dom("aside", { ref: "tail" }),
      );
    },
    update() {},
    release(node) {
      if (node || view.value !== "old") return;
      view.value = "remounted";
      etch.initialize(view);
      document.body.appendChild(view.element);
    },
  };
  etch.initialize(view);
  const original = view.element;
  const oldRefs = view.refs;
  document.body.appendChild(original);
  t.after(() => {
    original.remove();
    etch.destroySync(view);
  });
  etch.destroySync(view);
  assert.ok(!original.isConnected && view.element.isConnected, "retired only the original element");
  assert.ok(view.virtualNode && view.virtualNode.domNode === view.element, "kept new tree");
  assert.deepEqual(oldRefs, {});
  assert.ok(
    view.refs.root === view.element && view.refs.tail === view.element.lastChild,
    "new refs remain intact",
  );
  view.value = "edited";
  etch.updateSync(view);
  assert.equal(view.element.textContent, "edited");
});

test("a nested teardown removes an independent view while leaving actual descendants in place", (t) => {
  const other = { render: () => etch.dom("aside"), update() {} };
  etch.initialize(other);
  document.body.appendChild(other.element);
  t.after(() => other.element.remove());
  const owner = {
    render: () =>
      etch.dom("div", {
        ref: (node) => {
          if (!node) etch.destroySync(other);
        },
      }),
    update() {},
  };
  etch.initialize(owner);
  etch.destroySync(owner);
  assert.ok(!other.element.isConnected, "removed the independent view");
});
