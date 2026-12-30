const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../helpers/setup");
const etch = require("../../lib");
const $ = etch.dom;

for (const fail of [false, true]) {
  test(
    "a cached forwarded input can change owner after " +
      (fail ? "failed initialization" : "teardown"),
    (t) => {
      const calls = [];
      const button = $("button", {
        ref: "button",
        onClick() {
          calls.push(this);
        },
      });
      const slot = $("section", null, button);
      class Wrapper {
        constructor(props, children) {
          this.render = () => $("nav", null, children);
          etch.initialize(this);
        }
        update() {}
        destroy() {
          etch.destroySync(this);
        }
      }
      class Broken {
        constructor() {
          throw new Error("sibling failed");
        }
      }
      const first = {
        render: () => $("main", null, $(Wrapper, null, slot), fail ? $(Broken) : null),
        update() {},
      };
      if (fail) assert.throws(() => etch.initialize(first), /sibling failed/);
      else {
        etch.initialize(first);
        etch.destroySync(first);
      }
      assert.ok(!slot.context && !button.context, "released the outer owner");
      const next = { render: () => $(Wrapper, null, slot), update() {} };
      etch.initialize(next);
      t.after(() => etch.destroySync(next));
      assert.ok(
        next.refs.button === next.element.querySelector("button"),
        "new owner owns the input",
      );
      next.refs.button.click();
      assert.ok(calls.length === 1 && calls[0] === next, "handler bound to new owner");
      assert.deepEqual(first.refs, {});
    },
  );
}

test("a failed initialization releases only published refs and constructed children", (t) => {
  const events = [];
  const failure = new Error("broken child");
  let broken = true;
  class Child {
    constructor() {
      this.element = document.createElement("i");
    }
    destroy() {
      events.push("destroy");
    }
  }
  class Broken {
    constructor() {
      if (broken) throw failure;
      this.element = document.createElement("b");
    }
  }
  const track = (name) => (value) => events.push(name + (value ? "+" : "-"));
  const tree = $(
    "section",
    { ref: track("parent") },
    $(Child, { ref: "child" }),
    $("button", { ref: track("button") }),
    $(Broken),
    $("div", { ref: track("late") }),
  );
  const view = { render: () => tree, update() {} };
  t.after(() => etch.destroySync(view));
  assert.throws(
    () => etch.initialize(view),
    (error) => error === failure,
  );
  assert.deepEqual(events, ["button+", "destroy", "button-"]);
  assert.deepEqual(view.refs, {});
  assert.ok(
    !view.virtualNode && !tree.children[0].component && !tree.children[1].domNode,
    "released failed tree",
  );
  etch.destroySync(view);
  assert.equal(events.length, 3);
  broken = false;
  etch.initialize(view);
  assert.ok(view.refs.child.element === view.element.firstChild, "retry mounted the child");
  assert.deepEqual(events.slice(3), ["button+", "late+", "parent+"]);
});

for (const component of [false, true]) {
  test(
    "a throwing " +
      (component ? "component" : "element") +
      " ref keeps the initial error and all cleanup failures",
    () => {
      const original = new Error("ref failed"),
        childError = new Error("child failed"),
        releaseError = new Error("release failed");
      class Child {
        constructor() {
          this.element = document.createElement("b");
        }
        destroy() {
          throw childError;
        }
      }
      const ref = (target) => {
        throw target ? original : releaseError;
      };
      const view = {
        render: () => $("main", null, component ? $(Child, { ref }) : [$(Child), $("i", { ref })]),
        update() {},
      };
      assert.throws(
        () => etch.initialize(view),
        (error) => {
          assert.ok(
            error instanceof AggregateError && error.cause === original,
            "preserved the initial failure",
          );
          assert.deepEqual(error.errors, [original, childError, releaseError]);
          return true;
        },
      );
      etch.destroySync(view);
    },
  );
}

test("a failed initial render cannot send a queued write to a later mount", async (t) => {
  const writes = [];
  const frame = Promise.withResolvers();
  etch.setScheduler({
    updateDocument: (fn) => writes.push(fn),
    getNextUpdatePromise: () => frame.promise,
  });
  t.after(() => etch.setScheduler(null));
  let pending;
  const view = {
    render() {
      if (!pending) {
        pending = etch.update(this);
        throw new Error("first render failed");
      }
      return $("span", null, "ready");
    },
    update() {},
  };
  assert.throws(() => etch.initialize(view), /first render failed/);
  writes[0]();
  frame.resolve();
  await pending;
  etch.initialize(view);
  writes[0]();
  assert.equal(view.element.textContent, "ready");
  etch.destroySync(view);
});

test("a remount from a failed ref's cleanup owns the new tree", () => {
  const view = {
    render() {
      if (this.retry) return $("aside", { ref: "root" }, "new");
      return $("section", {
        ref: (node) => {
          if (node) throw new Error("first ref failed");
          this.retry = true;
          etch.initialize(this);
        },
      });
    },
    update() {},
  };
  assert.throws(() => etch.initialize(view), /first ref failed/);
  assert.ok(
    view.virtualNode && view.element && view.element === view.refs.root,
    "kept the new mount",
  );
  etch.updateSync(view);
  assert.equal(view.element.textContent, "new");
  etch.destroySync(view);
});
