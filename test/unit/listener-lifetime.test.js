const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../helpers/setup");
const etch = require("../../lib");
const $ = etch.dom;

test("a rejected listener preserves the original error and removes earlier registrations", () => {
  let button,
    hits = 0;
  const view = {
    render: () =>
      $("button", {
        ref(node) {
          if (node) button = node;
        },
        on: {
          click() {
            hits++;
          },
          invalid: "not a listener",
        },
      }),
    update() {},
  };
  assert.throws(() => etch.initialize(view), /addEventListener/);
  button.click();
  assert.equal(hits, 0);
});

test("a failed event change leaves stable and restored listener bindings usable", (t) => {
  const calls = [];
  let fail = false;
  const stable = () => calls.push("stable");
  const view = {
    render() {
      const on = {
        action: stable,
        click: fail ? () => calls.push("new") : () => calls.push("old"),
      };
      if (fail) on.error = "invalid";
      return $("button", { on });
    },
    update() {},
  };
  etch.initialize(view);
  t.after(() => etch.destroySync(view));
  fail = true;
  assert.throws(() => etch.updateSync(view), /addEventListener/);
  view.element.click();
  view.element.dispatchEvent(new window.Event("action"));
  assert.deepEqual(calls.splice(0), ["old", "stable"]);
  fail = false;
  etch.updateSync(view);
  view.element.click();
  assert.deepEqual(calls, ["old"]);
});

test("a discarded input can be mounted under another owner", (t) => {
  const calls = [];
  const button = $("button", {
    ref: "button",
    onClick() {
      calls.push(this);
    },
  });
  class Broken {
    constructor() {
      throw Error("broken");
    }
  }
  let swap = false;
  const first = {
    render: () => (swap ? $("section", null, button, $(Broken)) : $("main")),
    update() {},
  };
  etch.initialize(first);
  swap = true;
  assert.throws(() => etch.updateSync(first), /broken/);
  etch.destroySync(first);
  const next = { render: () => $("article", null, button), update() {} };
  etch.initialize(next);
  t.after(() => etch.destroySync(next));
  assert.ok(
    next.refs.button === next.element.firstChild && !first.refs.button,
    "new owner owns the ref",
  );
  next.refs.button.click();
  assert.ok(calls.length === 1 && calls[0] === next, "handler ran on the new owner");
});

for (const cached of [false, true]) {
  test(
    "a rejected replacement keeps the old named ref and listener " +
      (cached ? "with cached input" : "with fresh input"),
    () => {
      let failed = false,
        hits = 0;
      const make = () =>
        $(
          "button",
          {
            ref: "field",
            onClick() {
              hits++;
            },
          },
          "go",
        );
      const button = make();
      const view = {
        render: () =>
          failed
            ? $(
                "section",
                null,
                cached ? button : make(),
                $("i", {
                  ref(node) {
                    if (node) throw Error("failed publication");
                  },
                }),
              )
            : $("main", null, cached ? button : make()),
        update() {},
      };
      etch.initialize(view);
      const old = view.refs.field;
      failed = true;
      assert.throws(() => etch.updateSync(view), /failed publication/);
      assert.ok(view.refs.field === old, "kept the original reference");
      failed = false;
      etch.updateSync(view);
      assert.ok(
        view.refs.field === old && view.virtualNode.children[0].domNode === old,
        "retry kept the working handle",
      );
      old.click();
      assert.equal(hits, 1);
      etch.destroySync(view);
      old.click();
      assert.equal(hits, 1);
    },
  );
}

test("recovery follows a cached component that swapped its own element", (t) => {
  let fail = false;
  class Cell {
    constructor() {
      this.element = document.createElement("i");
    }
  }
  class Tail {
    constructor() {
      this.element = document.createElement("span");
    }
    update() {
      if (fail) throw Error("tail failed");
    }
  }
  const cell = $(Cell, { ref: "cell" });
  const view = { render: () => $("main", null, cell, $(Tail)), update() {} };
  etch.initialize(view);
  t.after(() => etch.destroySync(view));
  const current = document.createElement("b");
  view.refs.cell.element.replaceWith(current);
  view.refs.cell.element = current;
  fail = true;
  assert.throws(() => etch.updateSync(view), /tail failed/);
  fail = false;
  etch.updateSync(view);
  assert.equal(view.element.children.length, 2);
  assert.ok(
    view.element.firstChild === current && view.refs.cell.element === current,
    "kept the current root",
  );
});

for (const remove of [true, false]) {
  test("teardown removes only Etch listeners with removeNode=" + remove, (t) => {
    const calls = [];
    function click() {
      calls.push("component");
    }
    const custom = {
      handleEvent() {
        calls.push("custom");
      },
    };
    const view = {
      render: () => $("main", null, $("button", { onClick: click, on: { action: custom } })),
      update() {},
    };
    etch.initialize(view);
    document.body.appendChild(view.element);
    t.after(() => view.element.remove());
    const button = view.element.firstChild;
    button.addEventListener("click", () => calls.push("external"));
    etch.updateSync(view);
    button.click();
    button.dispatchEvent(new window.Event("action"));
    assert.deepEqual(calls.splice(0), ["component", "external", "custom"]);
    etch.destroySync(view, remove);
    assert.equal(button.isConnected, !remove);
    button.click();
    button.dispatchEvent(new window.Event("action"));
    assert.deepEqual(calls, ["external"]);
  });
}

test("a cached button remounted under a new parent releases its old target only", (t) => {
  let hits = 0,
    tag = "div";
  const cached = $("button", {
    onClick() {
      hits++;
    },
  });
  const view = { render: () => $(tag, null, cached), update() {} };
  etch.initialize(view);
  t.after(() => etch.destroySync(view));
  for (tag of ["section", "article", "aside"]) {
    const old = cached.domNode;
    etch.updateSync(view);
    old.click();
    assert.equal(hits, 0);
    cached.domNode.click();
    assert.equal(hits, 1);
    hits = 0;
  }
});

test("discarding a provisional button releases its listener and leaves the original working", (t) => {
  let swap = false,
    rejected;
  const calls = [];
  const view = {
    render: () =>
      swap
        ? $(
            "section",
            null,
            $("button", {
              onClick: () => calls.push("discarded"),
              ref(node) {
                if (node) {
                  rejected = node;
                  throw Error("ref failed");
                }
              },
            }),
          )
        : $("button", { onClick: () => calls.push("original") }),
    update() {},
  };
  etch.initialize(view);
  t.after(() => etch.destroySync(view));
  swap = true;
  assert.throws(() => etch.updateSync(view), /ref failed/);
  rejected.click();
  view.element.click();
  assert.deepEqual(calls, ["original"]);
});

test("a failed initialization leaves no reachable handler on an already published child", () => {
  let button,
    hits = 0;
  class Broken {
    constructor() {
      throw Error("broken");
    }
  }
  const view = {
    render: () =>
      $(
        "main",
        null,
        $("button", {
          ref(node) {
            if (node) button = node;
          },
          onClick() {
            hits++;
          },
        }),
        $(Broken),
      ),
    update() {},
  };
  assert.throws(() => etch.initialize(view), /broken/);
  button.click();
  assert.equal(hits, 0);
});

for (const replace of [false, true]) {
  test(
    "retry after a later error uses the current " + (replace ? "replaced" : "patched") + " button",
    (t) => {
      const calls = [];
      let version = 1;
      class Tail {
        constructor() {
          this.element = document.createElement("i");
        }
        update() {
          if (version === 2) throw Error("tail failed");
        }
      }
      const view = {
        render() {
          const id = version;
          const control = $(
            replace && id === 2 ? "a" : "button",
            { key: replace ? id : 1, ref: "field" + id, onClick: () => calls.push(id) },
            id,
          );
          return $("main", null, replace ? $("section", null, control) : control, $(Tail));
        },
        update() {},
      };
      etch.initialize(view);
      t.after(() => etch.destroySync(view));
      const original = view.refs.field1;
      version = 2;
      assert.throws(() => etch.updateSync(view), /tail failed/);
      const current = view.refs.field2;
      current.click();
      assert.deepEqual(calls.splice(0), [2]);
      if (replace) original.click();
      version = 1;
      etch.updateSync(view);
      assert.equal(view.element.textContent, "1");
      const last = view.element.querySelector("button");
      assert.ok(view.refs.field1 === last && !view.refs.field2, "only the live ref remains");
      if (replace) current.click();
      last.click();
      assert.deepEqual(calls.splice(0), [1]);
      etch.destroySync(view);
      last.click();
      assert.equal(calls.length, 0);
    },
  );
}

test("retry after a list failure rebuilds removed rows and keeps the remaining component", (t) => {
  let version = 1;
  const hits = [];
  class Middle {
    constructor() {
      this.element = document.createElement("i");
    }
    update() {
      if (version === 2) throw Error("middle failed");
    }
  }
  const row = (key) => $("button", { key, ref: key, onClick: () => hits.push(key) }, key);
  const view = {
    render() {
      return $("main", null, row("a" + version), $(Middle, { key: "middle" }), row("b" + version));
    },
    update() {},
  };
  etch.initialize(view);
  t.after(() => etch.destroySync(view));
  const middle = view.element.children[1],
    old = view.refs.a1;
  version = 2;
  assert.throws(() => etch.updateSync(view), /middle failed/);
  old.click();
  version = 1;
  etch.updateSync(view);
  assert.equal(view.element.textContent, "a1b1");
  assert.ok(view.element.children[1] === middle, "the survivor was not remounted");
  view.refs.a1.click();
  assert.deepEqual(hits, ["a1"]);
});
