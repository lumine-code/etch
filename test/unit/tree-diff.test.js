const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../helpers/setup");
const etch = require("../../lib");
const $ = etch.dom;

function list(t, items) {
  const view = {
    items,
    render() {
      return $("main", null, this.items);
    },
    update() {},
  };
  etch.initialize(view);
  document.body.appendChild(view.element);
  const changes = new window.MutationObserver(() => {});
  changes.observe(view.element, { childList: true });
  t.after(() => {
    changes.disconnect();
    window.getSelection().removeAllRanges();
    etch.destroySync(view);
  });
  return {
    root: view.element,
    set(next) {
      view.items = next;
      etch.updateSync(view);
      return changes.takeRecords().flatMap((record) => Array.from(record.removedNodes));
    },
  };
}

function* permutations(ids) {
  if (!ids.length) yield [];
  for (const id of ids)
    for (const tail of permutations(ids.filter((other) => other !== id))) yield [id, ...tail];
}

test("a refreshed label releases only the replaced text descriptions", (t) => {
  const cached = $("span", null, "pinned").children[0];
  const row = (version) => $("section", null, String(version), cached, $("b", null, version));
  let item = row(0);
  const { root, set } = list(t, [item]);
  const text = root.firstChild.childNodes[1];
  const selection = window.getSelection();
  selection.setBaseAndExtent(text, 6, text, 0);
  for (let i = 1; i <= 8; i++) {
    const next = row(i);
    set([next]);
    assert.ok(
      !item.children[0].domNode && !item.children[2].children[0].domNode,
      "released superseded text",
    );
    assert.ok(cached.domNode === text && text.isConnected, "retained the shared text");
    assert.equal(selection.toString(), "pinned");
    assert.equal(root.textContent, i + "pinned" + i);
    item = next;
  }
});

// Small independent oracle. Enumerate every set of rows we could leave
// in place instead of relying on the production matching algorithm.
function minimumMoves(before, after) {
  let retained = 0;
  for (let mask = 1; mask < 1 << before.length; mask++) {
    const subset = before.filter((_, i) => mask & (1 << i));
    if (subset.length <= retained) continue;
    const order = after.filter((id) => subset.includes(id));
    if (order.every((id, i) => id === subset[i])) retained = subset.length;
  }
  return before.length - retained;
}

for (const mode of ["fresh keys", "cached keys", "cached unkeyed"]) {
  test("every five-row permutation uses the minimum moves with " + mode, (t) => {
    const keys = [0, false, "", {}, Symbol("key")];
    const ids = keys.map((_, i) => i);
    const row = (id) => $("span", mode === "cached unkeyed" ? null : { key: keys[id] }, String(id));
    const cached = ids.map(row);
    const { root, set } = list(t, cached);
    const original = Array.from(root.children);
    const selection = window.getSelection();
    const text = original[2].firstChild;
    selection.setBaseAndExtent(text, 1, text, 0);
    let order = ids;
    for (const next of permutations(ids)) {
      // Include arbitrary transitions as well as a fixed starting order.
      for (const target of [next, ids, next]) {
        const moved = set(target.map((id) => (mode === "fresh keys" ? row(id) : cached[id])));
        assert.equal(
          moved.length,
          minimumMoves(order, target),
          order.join("") + " to " + target.join(""),
        );
        assert.ok(
          target.every((id, i) => original[id] === root.children[i]),
          "kept all five DOM nodes",
        );
        assert.ok(
          selection.anchorNode === text && selection.focusNode === text,
          "kept selected row",
        );
        assert.deepEqual([selection.anchorOffset, selection.focusOffset], [1, 0]);
        order = target;
      }
    }
  });
}

test("cached rotations never read row keys and preserve both outer anchors", (t) => {
  let reads = 0;
  const rows = Array.from({ length: 200 }, (_, i) =>
    $(
      "i",
      {
        get key() {
          reads++;
          return i;
        },
      },
      i,
    ),
  );
  const head = $("header"),
    tail = $("footer");
  const { root, set } = list(t, [head, rows, tail]);
  const original = Array.from(root.children);
  for (const distance of [1, 24, 80, 100, 137, 199]) {
    reads = 0;
    const next = rows.slice(distance).concat(rows.slice(0, distance));
    const count = Math.min(distance, rows.length - distance);
    assert.equal(set([head, next, tail]).length, count);
    assert.equal(reads, 0);
    assert.ok(
      next.every((row, i) => row.domNode === root.children[i + 1]),
      "row identity",
    );
    assert.ok(root.firstChild === original[0] && root.lastChild === original.at(-1), "pinned ends");
    assert.equal(set([head, rows, tail]).length, count);
    assert.equal(reads, 0);
  }
});

test("two distant edits skip the keys and component roots between them", (t) => {
  let probes = 0;
  class Cell {
    constructor() {
      this.node = document.createElement("i");
    }
    get element() {
      probes++;
      return this.node;
    }
    update() {
      assert.fail("unchanged cell updated");
    }
  }
  const cells = Array.from({ length: 120 }, (_, i) =>
    $(Cell, {
      get key() {
        probes++;
        return i;
      },
    }),
  );
  const build = (label) => [$("b", null, label), cells, $("em", null, label)];
  const { root, set } = list(t, build("old"));
  probes = 0;
  assert.equal(set(build("new")).length, 0);
  assert.equal(probes, 0);
  assert.equal(root.textContent, "newnew");
});

test("fresh rotated blocks patch in render order and use the latest component roots", (t) => {
  const events = [];
  class Row {
    constructor({ id }) {
      this.id = id;
      this.element = document.createElement("span");
    }
    update({ version }) {
      events.push(this.id);
      this.element = document.createElement("b");
      this.element.textContent = this.id + version;
    }
    destroy() {
      events.push("destroy");
    }
  }
  const build = (keys, version) => Array.from(keys, (id) => $(Row, { key: id, id, version }));
  const { root, set } = list(t, build("abcdef", 0));
  for (const [keys, version] of [
    ["cdefab", 1],
    ["abcdef", 2],
    ["defabc", 3],
  ]) {
    set(build(keys, version));
    assert.deepEqual(events.splice(0), Array.from(keys));
    assert.equal(root.textContent, Array.from(keys, (id) => id + version).join(""));
  }
});

test("a partial rotation with a different tag falls back before updating any row", (t) => {
  const calls = [];
  class Cell {
    constructor({ id }) {
      this.id = id;
      this.element = document.createElement("i");
    }
    update() {
      calls.push(this.id);
    }
    destroy() {
      calls.push("retire " + this.id);
    }
  }
  const row = (id) => $(Cell, { key: id, id });
  const before = Array.from("abcdef", row);
  const { root, set } = list(t, before);
  const elements = Array.from(root.children);
  const after = [...Array.from("cdefa", row), $("b", { key: "b" }, "changed")];
  set(after);
  assert.deepEqual(calls, ["retire b", "c", "d", "e", "f", "a"]);
  assert.equal(root.lastChild.localName, "b");
  assert.ok(
    [2, 3, 4, 5, 0].every((from, to) => root.children[to] === elements[from]),
    "kept all compatible children",
  );
  assert.ok(
    before.every((row) => !row.component && !row.domNode),
    "released old handles",
  );
});
