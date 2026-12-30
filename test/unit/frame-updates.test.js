const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../helpers/setup");
const etch = require("../../lib");
const $ = etch.dom;

function setup(t) {
  const writes = [],
    reads = [];
  let frame = Promise.withResolvers();
  etch.setScheduler({
    updateDocument(fn) {
      writes.push(fn);
    },
    readDocument(fn) {
      reads.push(fn);
    },
    getNextUpdatePromise() {
      return frame.promise;
    },
  });
  t.after(() => etch.setScheduler(null));
  const events = [];
  class Child {
    constructor(props) {
      this.props = props;
      etch.initialize(this);
    }
    render() {
      events.push("render " + this.props.value);
      return $(this.props.tag, { ref: "field", value: this.props.value });
    }
    update(props) {
      this.props = props;
      return etch.update(this);
    }
    writeAfterUpdate() {
      events.push("write " + this.element.value);
      this.onWrite?.();
    }
    readAfterUpdate() {
      events.push("read " + this.element.value);
      this.onRead?.();
    }
    destroy() {
      etch.destroySync(this);
    }
  }
  const parent = {
    value: "old",
    tag: "input",
    render() {
      return $("section", null, $(Child, { ref: "child", value: this.value, tag: this.tag }));
    },
    update() {},
  };
  etch.initialize(parent);
  document.body.appendChild(parent.element);
  t.after(() => etch.destroySync(parent));
  events.length = 0;
  parent.value = "new";
  return {
    parent,
    child: parent.refs.child,
    events,
    reads,
    write() {
      while (writes.length) writes.shift()();
    },
    finish() {
      this.write();
      while (reads.length) reads.shift()();
      frame.resolve();
      frame = Promise.withResolvers();
    },
  };
}

for (const parentFirst of [true, false]) {
  const order = parentFirst ? "parent first" : "child first";
  test("a scheduled child reads the final layout once, " + order, async (t) => {
    const queue = setup(t);
    const { parent, child, events } = queue;
    const first = etch.update(parentFirst ? parent : child);
    const second = etch.update(parentFirst ? child : parent);
    let settled = false;
    const done = Promise.all([first, second]).then(() => {
      settled = true;
    });
    queue.write();
    assert.equal(queue.reads.length, 1);
    await Promise.resolve();
    assert.equal(settled, false);
    queue.finish();
    await done;
    assert.deepEqual(events, [
      ...(parentFirst ? [] : ["render old", "write old"]),
      "render new",
      "write new",
      "read new",
    ]);
  });

  test("a failed shared read rejects both requests and allows retry, " + order, async (t) => {
    const queue = setup(t);
    const { parent, child, events } = queue;
    const failure = new Error("could not measure row");
    child.onRead = () => {
      throw failure;
    };
    const first = assert.rejects(etch.update(parentFirst ? parent : child), failure);
    const second = assert.rejects(etch.update(parentFirst ? child : parent), failure);
    queue.finish();
    await Promise.all([first, second]);
    assert.equal(events.filter((event) => event.startsWith("read ")).length, 1);
    child.onRead = null;
    events.length = 0;
    const retry = etch.update(child);
    queue.finish();
    await retry;
    assert.deepEqual(events, ["render new", "write new", "read new"]);
  });
}

test("a queued child's root restriction protects the mounted field and its selection", async (t) => {
  const queue = setup(t);
  const { parent, child } = queue;
  const field = child.element;
  const tree = child.virtualNode;
  field.focus();
  field.setSelectionRange(1, 3, "backward");
  parent.tag = "textarea";
  const first = assert.rejects(etch.update(parent), /root node type/);
  const second = assert.rejects(etch.update(child, false), /root node type/);
  queue.finish();
  await Promise.all([first, second]);
  assert.ok(child.element === field && field.isConnected, "original field remains mounted");
  assert.ok(
    child.refs.field === field && child.virtualNode === tree,
    "original tree and ref remain current",
  );
  assert.ok(document.activeElement === field, "focus stays on original field");
  assert.deepEqual(
    [field.selectionStart, field.selectionEnd, field.selectionDirection],
    [1, 3, "backward"],
  );
  const retry = etch.update(parent);
  queue.finish();
  await retry;
  assert.equal(parent.element.firstChild.tagName, "TEXTAREA");
  assert.ok(child.refs.field === parent.element.firstChild, "retry publishes the replacement");
});

test("a failed write does not replay a queued reentrant update on retry", async (t) => {
  const queue = setup(t);
  const { child, events } = queue;
  child.onWrite = () => {
    etch.update(child);
    throw new Error("write interrupted");
  };
  const failed = assert.rejects(etch.update(child), /write interrupted/);
  queue.finish();
  await failed;
  child.onWrite = null;
  events.length = 0;
  const retry = etch.update(child);
  queue.finish();
  await retry;
  assert.deepEqual(events, ["render old", "write old", "read old"]);
});

test("a later write in the same frame can still request a fresh child update", async (t) => {
  const queue = setup(t);
  const { parent, child, events } = queue;
  const first = etch.update(parent);
  const second = etch.update(child);
  queue.write();
  child.props.value = "latest";
  const last = etch.update(child);
  queue.finish();
  await Promise.all([first, second, last]);
  assert.deepEqual(events, [
    "render new",
    "write new",
    "render latest",
    "write latest",
    "read latest",
  ]);
});

test("a cleared frame cannot deliver a stale measurement over a retry", async (t) => {
  const queue = setup(t);
  const { child, events } = queue;
  const first = etch.update(child);
  queue.write();
  const late = queue.reads.shift();
  queue.finish();
  await first;
  const retry = etch.update(child);
  queue.write();
  late();
  assert.equal(events.length, 4);
  queue.finish();
  await retry;
  assert.equal(events.length, 5);
});

test("clearing a frame retires every nested read and leaves the next frame intact", async (t) => {
  const queue = setup(t);
  const { parent, events } = queue;
  parent.readAfterUpdate = () => events.push("read parent");
  const first = etch.update(parent);
  queue.write();
  const abandoned = queue.reads.splice(0);
  assert.equal(abandoned.length, 2);
  queue.finish();
  // Start the retry before the previous frame's promise handlers run.
  parent.value = "retry";
  const second = etch.update(parent);
  queue.write();
  await first;
  for (const read of abandoned) read();
  assert.equal(events.length, 4);
  queue.finish();
  await second;
  assert.deepEqual(events.slice(4), ["read retry", "read parent"]);
});

test("explicit sync updates keep their individual reads and leave scheduled work intact", async (t) => {
  const queue = setup(t);
  const { parent, child, events } = queue;
  const pending = etch.update(child);
  etch.updateSync(parent);
  etch.updateSync(parent);
  queue.finish();
  await pending;
  assert.equal(events.filter((event) => event === "read new").length, 3);
});

test("destroying and remounting during a write retires the old hook", async (t) => {
  const queue = setup(t);
  const { child, events } = queue;
  child.onWrite = () => {
    child.onWrite = null;
    etch.destroySync(child);
    etch.initialize(child);
  };
  const first = etch.update(child);
  queue.finish();
  await first;
  assert.deepEqual(events, ["render old", "write old", "render old"]);
  const retry = etch.update(child);
  queue.finish();
  await retry;
  assert.equal(events.at(-1), "read old");
});

test("the root restriction follows a delegated root but allows replacements below a wrapper", (t) => {
  class Field {
    constructor(props) {
      this.tag = props.tag;
      etch.initialize(this);
    }
    render() {
      return $(this.tag, { value: "editing" });
    }
    update(props) {
      this.tag = props.tag;
      return etch.update(this);
    }
    destroy() {
      etch.destroySync(this);
    }
  }
  for (const wrapped of [false, true]) {
    const parent = {
      tag: "input",
      update() {},
      render() {
        const field = $(Field, { tag: this.tag, ref: "field" });
        return wrapped ? $("main", null, field) : field;
      },
    };
    etch.initialize(parent);
    document.body.appendChild(parent.element);
    t.after(() => etch.destroySync(parent));
    const input = parent.refs.field.element;
    input.focus();
    parent.tag = "textarea";
    if (wrapped) etch.updateSync(parent, false);
    else {
      assert.throws(() => etch.updateSync(parent, false), /root node type/);
      assert.ok(
        document.activeElement === input && parent.element === input,
        "the delegated input stayed focused",
      );
      etch.updateSync(parent);
    }
    assert.ok(parent.refs.field.element.isConnected, "replacement field is connected");
    assert.equal(parent.refs.field.element.tagName, "TEXTAREA");
  }
});
