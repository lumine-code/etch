const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../helpers/setup");
const etch = require("../../lib");

function setup(t, count = 3) {
  const writes = [],
    reads = [],
    events = [];
  let frame = Promise.withResolvers();
  const host = {
    updateDocument(callback) {
      writes.push(callback);
    },
    readDocument(callback) {
      reads.push(callback);
    },
    getNextUpdatePromise() {
      return frame.promise;
    },
    flush() {
      while (writes.length) writes.shift()();
      while (reads.length) reads.shift()();
      this.end();
    },
    end(error) {
      if (error) frame.reject(error);
      else frame.resolve();
      frame = Promise.withResolvers();
    },
  };
  etch.setScheduler(host);
  const container = document.createElement("main");
  document.body.appendChild(container);
  const rows = Array.from({ length: count }, (_, index) => {
    const row = {
      value: "old",
      tag: "div",
      render() {
        events.push("render " + index);
        this.onRender?.();
        return etch.dom(this.tag, null, this.value);
      },
      update() {},
    };
    etch.initialize(row);
    container.appendChild(row.element);
    return row;
  });
  t.after(() => {
    window.getSelection().removeAllRanges();
    for (const row of rows) etch.destroySync(row);
    container.remove();
    etch.setScheduler(null);
  });
  events.length = 0;
  return { rows, container, events, host, writes, reads };
}

for (const active of [false, true]) {
  test(
    "batch shares independent requests " +
      (active ? "with a live range" : "with an empty selection"),
    async (t) => {
      const { rows, host, writes, container, events } = setup(t, 120);
      const selection = window.getSelection();
      selection.removeAllRanges();
      const first = rows[6].element.firstChild,
        last = rows[100].element.firstChild;
      if (active) selection.setBaseAndExtent(last, 3, first, 0);
      const probe = t.mock.method(document, "getSelection", () => selection);
      const done = etch.batch(() =>
        Promise.all(
          rows.map((row) => {
            row.value = "new old";
            const request = etch.update(row);
            assert.ok(
              request === etch.batch(() => etch.update(row)),
              "nested call reused its member",
            );
            return request;
          }),
        ),
      );
      assert.equal(writes.length, 1);
      assert.equal(events.length, 0);
      host.flush();
      await done;
      assert.equal(container.textContent, "new old".repeat(120));
      assert.equal(probe.mock.callCount(), active ? 2 : 1);
      if (active) {
        assert.ok(
          selection.anchorNode === last && selection.focusNode === first,
          "kept reversed endpoints",
        );
        assert.deepEqual([selection.anchorOffset, selection.focusOffset], [7, 4]);
      }
    },
  );
}

test("batch respects earlier requests, explicit groups and the end of the synchronous scope", async (t) => {
  const { rows, host, writes, events } = setup(t, 5);
  const prior = etch.update(rows[0]);
  const promises = etch.batch(() => [
    etch.update(rows[0]),
    etch.update(rows[1]),
    etch.updateAll([rows[2]]),
    etch.update(rows[3]),
  ]);
  assert.ok(prior === promises[0], "kept earlier waiter");
  promises.push(etch.update(rows[4]));
  assert.equal(writes.length, 5);
  host.flush();
  await Promise.all(promises);
  assert.deepEqual(
    events,
    rows.map((_, i) => "render " + i),
  );
});

test("a failed batch member leaves each peer and its read hooks independent", async (t) => {
  const { rows, host, writes, reads } = setup(t, 4);
  const [protectedRow, changed, failed, healthy] = rows;
  protectedRow.tag = changed.tag = "article";
  failed.readAfterUpdate = () => {
    throw new Error("read failed");
  };
  healthy.value = "done";
  let measured = false;
  healthy.readAfterUpdate = () => {
    measured = true;
  };
  const [first, second, third, fourth] = etch.batch(() => [
    etch.update(protectedRow, false),
    etch.update(changed),
    etch.update(failed),
    etch.update(healthy),
  ]);
  const done = Promise.all([
    assert.rejects(first, /root node type/),
    second,
    assert.rejects(third, /read failed/),
    fourth,
  ]);
  assert.equal(writes.length, 1);
  writes.shift()();
  assert.equal(reads.length, 2);
  assert.equal(measured, false);
  host.flush();
  await done;
  assert.equal(measured, true);
  assert.equal(protectedRow.element.localName, "div");
  assert.equal(changed.element.localName, "article");
  assert.equal(healthy.element.textContent, "done");
});

test("a batch exits on throw and does not capture an async continuation", async (t) => {
  const { rows, host, writes } = setup(t);
  let first;
  assert.throws(
    () =>
      etch.batch(() => {
        first = etch.update(rows[0]);
        throw new Error("caller failed");
      }),
    /caller failed/,
  );
  const done = etch.batch(async () => {
    const second = etch.update(rows[1]);
    await Promise.resolve();
    return Promise.all([second, etch.update(rows[2])]);
  });
  await Promise.resolve();
  assert.equal(writes.length, 3);
  host.flush();
  await Promise.all([first, done]);
});

test("clearing the host queue inside a batch starts a fresh request", async (t) => {
  const { rows, host, writes, events } = setup(t);
  const done = etch.batch(() => {
    const old = etch.update(rows[0]);
    writes.length = 0;
    host.end();
    return Promise.all([old, etch.update(rows[1]), etch.update(rows[2])]);
  });
  assert.equal(writes.length, 1);
  host.flush();
  await done;
  assert.deepEqual(events, ["render 1", "render 2"]);
});

test("a failed batch schedule leaves the same scope available for retry", async (t) => {
  const { host, rows, events, writes } = setup(t);
  const fail = t.mock.method(host, "getNextUpdatePromise", () => {
    throw new Error("host unavailable");
  });
  const done = etch.batch(() => {
    assert.throws(() => etch.update(rows[0]), /host unavailable/);
    fail.mock.restore();
    return Promise.all(rows.map((row) => etch.update(row)));
  });
  assert.equal(writes.length, 2);
  host.flush();
  await done;
  assert.deepEqual(events, ["render 0", "render 1", "render 2"]);
});

test("a cleared batch cannot replay against a retry or a remounted row", async (t) => {
  const { rows, host, writes, events } = setup(t);
  const done = etch.batch(() => Promise.all(rows.map((r) => etch.update(r))));
  const late = writes.shift();
  host.end();
  await done;
  const retry = etch.batch(() => Promise.all(rows.map((r) => etch.update(r))));
  etch.destroySync(rows[1]);
  etch.initialize(rows[1]);
  events.length = 0;
  late();
  assert.equal(events.length, 0);
  host.flush();
  await retry;
  assert.deepEqual(events, ["render 0", "render 2"]);
});

test("an earlier writer can move a live selection to a later member of a batch", async (t) => {
  const { rows, host } = setup(t, 4);
  const selection = window.getSelection();
  const old = rows[2].element.firstChild,
    next = rows[3].element.firstChild;
  selection.setBaseAndExtent(old, 3, old, 0);
  rows[1].writeAfterUpdate = () => selection.setBaseAndExtent(next, 3, next, 0);
  for (const row of rows) row.value = "new old";
  const done = etch.batch(() => Promise.all(rows.map((r) => etch.update(r))));
  host.flush();
  await done;
  assert.ok(selection.anchorNode === next && selection.focusNode === next, "kept the new range");
  assert.equal(selection.toString(), "old");
  assert.deepEqual([selection.anchorOffset, selection.focusOffset], [7, 4]);
});

for (const sync of [true, false]) {
  test(
    (sync ? "sync" : "scheduled") +
      " group deduplicates roots and measures an empty selection once",
    async (t) => {
      const { rows, host, writes, container, events } = setup(t, 120);
      const selection = window.getSelection();
      selection.removeAllRanges();
      const probe = t.mock.method(document, "getSelection", () => selection);
      for (const row of rows) row.value = "prefix old";
      const roots = [...rows, ...rows];
      if (sync) etch.updateAllSync(roots);
      else {
        const pending = etch.updateAll(roots);
        roots.length = 0;
        assert.equal(writes.length, 1);
        assert.equal(events.length, 0);
        host.flush();
        await pending;
      }
      assert.equal(events.length, 120);
      assert.equal(probe.mock.callCount(), 1);
      assert.equal(container.textContent, "prefix old".repeat(120));
    },
  );

  test(
    (sync ? "sync" : "scheduled") + " group rechecks a selection changed by an earlier writer",
    async (t) => {
      const { rows, host } = setup(t);
      const selection = window.getSelection();
      selection.removeAllRanges();
      const text = rows[2].element.firstChild;
      for (const row of rows) row.value = "new old";
      rows[1].writeAfterUpdate = () => selection.setBaseAndExtent(text, 3, text, 0);
      if (sync) etch.updateAllSync(rows);
      else {
        const pending = etch.updateAll(rows);
        host.flush();
        await pending;
      }
      assert.ok(
        selection.anchorNode === text && selection.focusNode === text,
        "kept the selected row",
      );
      assert.deepEqual([selection.anchorOffset, selection.focusOffset], [7, 4]);
      assert.equal(selection.toString(), "old");
    },
  );

  test(
    (sync ? "sync" : "scheduled") + " group discards superseded and remounted trees",
    async (t) => {
      const { rows, host } = setup(t, 4);
      const [first, edited, removed, remounted] = rows;
      for (const row of rows) row.value = "stale";
      first.writeAfterUpdate = () => {
        edited.value = "newer";
        etch.updateSync(edited);
        etch.destroySync(removed);
        etch.destroySync(remounted);
        remounted.value = "fresh";
        etch.initialize(remounted);
      };
      if (sync) etch.updateAllSync(rows);
      else {
        const pending = etch.updateAll(rows);
        host.flush();
        await pending;
      }
      assert.equal(edited.element.textContent, "newer");
      assert.equal(removed.virtualNode, null);
      assert.equal(remounted.element.textContent, "fresh");
    },
  );
}

test("a synchronous group requested during render repeats the busy member after commit", (t) => {
  const { rows, events } = setup(t, 2);
  const [first, second] = rows;
  first.onRender = () => {
    first.onRender = null;
    second.value = "fresh";
    etch.updateAllSync([first, second]);
  };
  etch.updateSync(first);
  assert.deepEqual(events, ["render 0", "render 1", "render 0"]);
  assert.equal(second.element.textContent, "fresh");
});

test("all preparations precede writes and each read sees the complete DOM", async (t) => {
  const { rows, host, events, container } = setup(t);
  rows.forEach((row, i) => {
    row.value = String(i);
    row.writeAfterUpdate = () => events.push("write " + i);
    row.readAfterUpdate = () => events.push("read " + container.textContent);
  });
  const group = etch.updateAll(rows).then(() => events.push("resolved"));
  host.flush();
  await group;
  assert.deepEqual(events, [
    "render 0",
    "render 1",
    "render 2",
    "write 0",
    "write 1",
    "write 2",
    "read 012",
    "read 012",
    "read 012",
    "resolved",
  ]);
});

test("overlapping groups and single requests share the existing frame slots", async (t) => {
  const { rows, host, events, writes } = setup(t);
  const single = etch.update(rows[0]);
  const group = etch.updateAll(rows.slice(0, 2));
  const rest = etch.updateAll(rows.slice(1));
  const other = etch.update(rows[2]);
  assert.equal(writes.length, 3);
  assert.ok(etch.update(rows[0]) === single, "kept individual request");
  assert.ok(etch.update(rows[2]) === other, "kept grouped request");
  host.flush();
  await Promise.all([single, group, rest, other]);
  assert.deepEqual(events, ["render 0", "render 1", "render 2"]);
});

for (const stage of ["onRender", "writeAfterUpdate", "readAfterUpdate"]) {
  test("a failed " + stage + " rejects the group and the failing member only", async (t) => {
    const { rows, host } = setup(t);
    const failure = new Error("failed " + stage);
    rows[1][stage] = () => {
      throw failure;
    };
    for (const row of rows) row.value = "changed";
    const group = assert.rejects(etch.updateAll(rows), failure);
    const failed = assert.rejects(etch.update(rows[1]), failure);
    const peer = etch.update(rows[2]);
    host.flush();
    await Promise.all([group, failed, peer]);
    assert.equal(rows[2].element.textContent, "changed");
    rows[1][stage] = null;
    const retry = etch.updateAll(rows);
    host.flush();
    await retry;
    assert.equal(rows[1].element.textContent, "changed");
  });
}

test("a dropped or rejected frame cannot replay over a later group", async (t) => {
  const { rows, writes, events, host } = setup(t);
  const dropped = etch.updateAll(rows);
  const late = writes.shift();
  host.end();
  await dropped;
  const rejected = assert.rejects(etch.updateAll(rows), /cancelled/);
  const abandoned = writes.shift();
  host.end(new Error("cancelled"));
  await rejected;
  const next = etch.updateAll(rows);
  late();
  abandoned();
  assert.deepEqual(events, []);
  host.flush();
  await next;
  assert.equal(events.length, 3);
});

test("failed scheduling does not block retry or leave runnable writes", async (t) => {
  const { rows, host, events } = setup(t);
  const original = host.getNextUpdatePromise;
  host.getNextUpdatePromise = () => {
    throw new Error("cannot schedule");
  };
  assert.throws(() => etch.updateAll(rows), /cannot schedule/);
  host.getNextUpdatePromise = original;
  const group = etch.updateAll(rows);
  host.flush();
  await group;
  assert.equal(events.length, 3);
});

test("group failures do not replace a protected input or prevent peer updates", (t) => {
  const { rows } = setup(t);
  const [first, second, third] = rows;
  first.tag = "input";
  etch.updateSync(first);
  const field = first.element;
  field.value = "editing";
  field.focus();
  field.setSelectionRange(1, 4, "backward");
  first.tag = "textarea";
  second.onRender = () => {
    throw new Error("broken");
  };
  third.value = "valid";
  assert.throws(
    () => etch.updateAllSync(rows, false),
    (e) => e instanceof AggregateError && e.errors.length === 2,
  );
  assert.ok(
    document.activeElement === field && first.element === field,
    "kept focus on protected field",
  );
  assert.deepEqual(
    [field.selectionStart, field.selectionEnd, field.selectionDirection],
    [1, 4, "backward"],
  );
  assert.equal(third.element.textContent, "valid");
});

test("a later preparation can invalidate an earlier member without publishing stale DOM", async (t) => {
  const {
    rows: [first, last],
    host,
  } = setup(t, 2);
  const writes = [];
  first.value = "stale";
  first.writeAfterUpdate = () => writes.push(first.element.textContent);
  last.onRender = () => {
    first.value = "current";
    etch.update(first);
  };
  const group = etch.updateAll([first, last]);
  host.flush();
  await group;
  assert.deepEqual(writes, ["current"]);
});

test("cleared work never writes to a new mount and a pending destruction wins", async (t) => {
  const {
    rows: [first, second, third],
    host,
  } = setup(t);
  first.value = second.value = third.value = "queued";
  const group = etch.updateAll([first, second, third]);
  etch.destroySync(first);
  first.value = "new mount";
  etch.initialize(first);
  first.value = "unrequested";
  const closing = etch.destroy(second);
  host.flush();
  await Promise.all([group, closing]);
  assert.equal(first.element.textContent, "new mount");
  assert.equal(second.virtualNode, null);
  assert.equal(third.element.textContent, "queued");
});

test("each window owns its selection and a group never carries an empty result to the next pass", (t) => {
  const {
    rows: [a, b],
  } = setup(t, 2);
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  t.after(() => frame.remove());
  frame.contentDocument.body.appendChild(b.element);
  const win = frame.contentWindow;
  const text = b.element.firstChild;
  const sel = win.getSelection();
  sel.setBaseAndExtent(text, 3, text, 0);
  a.value = b.value = "prefix old";
  etch.updateAllSync([a, b]);
  assert.equal(sel.toString(), "old");
  assert.deepEqual([sel.anchorOffset, sel.focusOffset], [10, 7]);
  const main = window.getSelection();
  const first = a.element.firstChild;
  main.setBaseAndExtent(first, 10, first, 0);
  a.value = "next prefix old";
  etch.updateAllSync([a, b]);
  assert.equal(main.toString(), "prefix old");
  assert.deepEqual([main.anchorOffset, main.focusOffset], [15, 5]);
});

test("a parent can consume a queued group member without writing it twice", async (t) => {
  const {
    rows: [child, parent],
    events,
    host,
  } = setup(t, 2);
  parent.writeAfterUpdate = () => {
    child.value = "from parent";
    etch.update(child);
  };
  child.readAfterUpdate = () => events.push("read " + child.element.textContent);
  const first = etch.update(parent);
  const group = etch.updateAll([child]);
  host.flush();
  await Promise.all([group, first]);
  assert.deepEqual(events, ["render 1", "render 0", "read from parent"]);
});

test("an update requested by an earlier writer replaces a prepared tree", async (t) => {
  const {
    rows: [first, second],
    host,
  } = setup(t, 2);
  const writes = [];
  second.value = "stale";
  first.writeAfterUpdate = () => {
    second.value = "latest";
    etch.update(second);
  };
  second.writeAfterUpdate = () => writes.push(second.element.textContent);
  const group = etch.updateAll([first, second]);
  host.flush();
  await group;
  assert.deepEqual(writes, ["latest"]);
});

test("a group started by a parent consumes pending child writes and propagates read failures", async (t) => {
  const {
    rows: [parent, first, second],
    host,
    events,
  } = setup(t);
  const failure = new Error("failed nested read");
  parent.writeAfterUpdate = () => {
    etch.updateAll([first, second]);
  };
  first.readAfterUpdate = () => {
    throw failure;
  };
  const outer = assert.rejects(etch.update(parent), failure);
  const failed = assert.rejects(etch.update(first), failure);
  const healthy = etch.update(second);
  host.flush();
  await Promise.all([outer, failed, healthy]);
  assert.deepEqual(events, ["render 0", "render 1", "render 2"]);
});

test("a large group allocates promises only for individually observed members", async (t) => {
  const { rows, host } = setup(t, 500);
  const factory = t.mock.method(Promise, "withResolvers");
  const work = etch.updateAll(rows);
  assert.ok(etch.updateAll(rows.toReversed()) === work, "reused the whole pending group");
  assert.equal(factory.mock.callCount(), 1);
  const first = etch.update(rows[0]);
  assert.ok(first === etch.update(rows[0]), "same member promise");
  const other = etch.update(rows[1]);
  assert.equal(factory.mock.callCount(), 3);
  host.flush();
  await Promise.all([work, first, other]);
});

test("an overlapping group observes only the members it requested", async (t) => {
  const { rows, host } = setup(t);
  rows[0].readAfterUpdate = () => {
    throw new Error("unrelated failure");
  };
  const failed = assert.rejects(etch.updateAll(rows.slice(0, 2)), /unrelated failure/);
  const success = etch.updateAll(rows.slice(1));
  host.flush();
  await Promise.all([failed, success]);
});
