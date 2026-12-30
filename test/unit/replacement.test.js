const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../helpers/setup");
const etch = require("../../lib");
const $ = etch.dom;

function mounted(t, render) {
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

for (const wrapped of [true, false]) {
  test(
    "a failed " +
      (wrapped ? "single child" : "root") +
      " replacement leaves the original field usable",
    (t) => {
      let replacing = false,
        fail = true,
        retired = 0;
      const refs = [];
      class Temporary {
        constructor() {
          this.element = document.createElement("i");
        }
        destroy() {
          retired++;
        }
      }
      class Result {
        constructor() {
          if (fail) throw new Error("cannot build result");
          this.element = document.createElement("span");
        }
      }
      const callback = (node) => refs.push(node);
      const { host, view } = mounted(t, () => {
        const content = replacing
          ? $(
              "section",
              { ref: "field" },
              $("button", { ref: callback }),
              $(Temporary, { ref: "draft" }),
              $(Result),
            )
          : $("input", { ref: "field", value: "editing" });
        return wrapped ? $("div", null, content, $("aside", null, "tail")) : content;
      });
      const field = view.refs.field;
      const tree = view.virtualNode;
      field.focus();
      field.setSelectionRange(1, 4, "backward");
      const mutations = new window.MutationObserver(() => {});
      mutations.observe(host, { subtree: true, childList: true });
      t.after(() => mutations.disconnect());
      replacing = true;
      assert.throws(() => etch.updateSync(view), /cannot build result/);
      assert.equal(mutations.takeRecords().length, 0);
      assert.ok(view.virtualNode === tree && view.refs.field === field, "tree and refs unchanged");
      assert.ok(
        field.isConnected && document.activeElement === field,
        "original input is still active",
      );
      assert.deepEqual(
        [field.selectionStart, field.selectionEnd, field.selectionDirection],
        [1, 4, "backward"],
      );
      assert.equal(retired, 1);
      assert.deepEqual(refs, []);
      assert.ok(!view.refs.draft);
      fail = false;
      etch.updateSync(view);
      const records = mutations.takeRecords();
      assert.equal(records.length, 1);
      assert.ok(records[0].removedNodes[0] === field, "removed the original once");
      assert.ok(records[0].addedNodes[0] === view.refs.field, "mounted one replacement");
      assert.ok(view.refs.draft.element.isConnected, "published prepared child ref");
      assert.equal(refs.length, 1);
      assert.ok(refs[0].isConnected, "published the final button");
      if (wrapped) assert.equal(view.element.lastChild.textContent, "tail");
    },
  );
}

test("replacement refs clear before the new refs are made visible", (t) => {
  const calls = [];
  const ref = (node) => calls.push(node?.localName ?? null);
  let tag = "label";
  const { view } = mounted(t, () => $(tag, { ref }, $("span", { ref: "label" }, "ready")));
  tag = "p";
  etch.updateSync(view);
  assert.deepEqual(calls, ["label", null, "p"]);
  assert.ok(view.refs.label === view.element.firstChild, "new child ref is current");
});

test("forwarded refs in an abandoned component are never published or cleared", (t) => {
  class Wrapper {
    constructor(props, children) {
      this.children = children;
      etch.initialize(this);
    }
    render() {
      return $("p", { ref: "own" }, this.children);
    }
    update() {}
    destroy() {
      etch.destroySync(this);
    }
  }
  class Fail {
    constructor() {
      throw new Error("broken");
    }
  }
  let fail = false;
  const calls = [];
  const { view } = mounted(t, () =>
    fail
      ? $(
          "section",
          null,
          $(
            Wrapper,
            null,
            $("button", { ref: "field" }),
            $("i", { ref: (value) => calls.push(value) }),
          ),
          $(Fail),
        )
      : $("input", { ref: "field" }),
  );
  const field = view.refs.field;
  fail = true;
  assert.throws(() => etch.updateSync(view), /broken/);
  assert.ok(view.refs.field === field && field.isConnected, "retained outer field");
  assert.deepEqual(calls, []);
});

test("reusing a cached component vnode still destroys its previous instance", (t) => {
  let tag = "main";
  const destroyed = [];
  class Item {
    constructor() {
      this.element = document.createElement("i");
    }
    destroy() {
      destroyed.push(this);
    }
  }
  const child = $(Item, { ref: "item" });
  const { view } = mounted(t, () => $(tag, null, child));
  const original = view.refs.item;
  tag = "section";
  etch.updateSync(view);
  assert.ok(destroyed.length === 1 && destroyed[0] === original, "retired original instance");
  assert.ok(
    view.refs.item !== original && view.refs.item.element.isConnected,
    "mounted new instance",
  );
});

test("failed retirement releases the unpublished replacement and preserves the cause", (t) => {
  const events = [];
  class Previous {
    constructor() {
      this.element = document.createElement("label");
    }
    update() {}
    destroy() {
      if (events.length === 0) {
        events.push("retire");
        throw new Error("old teardown failed");
      }
    }
  }
  class Replacement {
    constructor() {
      this.element = document.createElement("p");
    }
    destroy() {
      events.push("discard");
      throw new Error("draft teardown failed");
    }
  }
  let tag = Previous;
  const { view } = mounted(t, () => $(tag));
  tag = Replacement;
  assert.throws(
    () => etch.updateSync(view),
    (error) => {
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(
        error.errors.map((e) => e.message),
        ["old teardown failed", "draft teardown failed"],
      );
      assert.equal(error.cause.message, "old teardown failed");
      return true;
    },
  );
  assert.deepEqual(events, ["retire", "discard"]);
});

test("a replacement ref can switch the component's root before it is mounted", (t) => {
  class Child {
    constructor() {
      this.tag = "div";
      etch.initialize(this);
    }
    update() {}
    render() {
      return $(this.tag, null, "current");
    }
    destroy() {
      etch.destroySync(this);
    }
  }
  let swap = false;
  const { view, host } = mounted(t, () =>
    swap
      ? $(Child, {
          ref(child) {
            if (child) {
              child.tag = "article";
              etch.updateSync(child);
            }
          },
        })
      : $("input"),
  );
  swap = true;
  etch.updateSync(view);
  assert.equal(view.element.localName, "article");
  assert.ok(
    view.element === host.firstChild && view.virtualNode.domNode === view.element,
    "published the live child root",
  );
});

test("a replacement ref failure releases only the draft refs already reached", (t) => {
  const calls = [];
  let replace = false;
  class Item {
    constructor() {
      this.element = document.createElement("span");
    }
    destroy() {
      calls.push("destroy");
    }
  }
  const reject = (node) => {
    calls.push(node ? "publish" : "clear");
    if (node) throw new Error("ref failed");
  };
  const { view } = mounted(t, () =>
    replace
      ? $(
          "div",
          null,
          $(Item, { ref: "draft" }),
          $("i", { ref: reject }),
          $("strong", { ref: () => calls.push("later") }),
        )
      : $("input"),
  );
  replace = true;
  assert.throws(() => etch.updateSync(view), /ref failed/);
  assert.deepEqual(calls, ["publish", "clear", "destroy"]);
  assert.ok(!view.refs.draft && view.element.isConnected, "no draft refs or blank host");
});
