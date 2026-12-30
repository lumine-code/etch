const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../helpers/setup");
const etch = require("../../lib");

function setup(t) {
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
    settle() {
      frame.resolve();
      frame = Promise.withResolvers();
    },
  };
  etch.setScheduler(host);
  const view = {
    text: "a",
    render() {
      return etch.dom("main", null, this.text);
    },
    update() {},
    writeAfterUpdate() {
      events.push("write " + this.text);
    },
    readAfterUpdate() {
      events.push("read " + this.text);
    },
  };
  etch.initialize(view);
  t.after(() => {
    etch.destroySync(view);
    etch.setScheduler(null);
  });
  return { host, view, writes, reads, events };
}

test("a host that throws after accepting a read cannot steal the retry", async (t) => {
  const { host, view, writes, reads, events } = setup(t);
  const failure = new Error("failed to schedule read");
  const schedule = host.readDocument;
  host.readDocument = (callback) => {
    schedule(callback);
    throw failure;
  };
  const failed = assert.rejects(etch.update(view), failure);
  writes.shift()();
  await failed;
  host.readDocument = schedule;
  view.text = "b";
  const retry = etch.update(view);
  writes.shift()();
  assert.equal(reads.length, 2);
  reads[0]();
  assert.deepEqual(events, ["write a", "write b"]);
  reads[1]();
  host.settle();
  await retry;
  assert.deepEqual(events, ["write a", "write b", "read b"]);
});

test("a host replaying a sync read cannot repeat it or steal the next hook", (t) => {
  const { view, reads, events } = setup(t);
  etch.updateSync(view);
  reads[0]();
  view.text = "b";
  etch.updateSync(view);
  reads[0]();
  reads[1]();
  assert.deepEqual(events, ["write a", "read a", "write b", "read b"]);
});

for (const mode of ["write", "group", "read", "destroy", "sync read"]) {
  test("a retired " + mode + " cannot act on a remount before frame settlement", async (t) => {
    const { host, view, writes, reads, events } = setup(t);
    let old;
    if (mode === "sync read") etch.updateSync(view);
    else if (mode === "destroy") old = etch.destroy(view);
    else if (mode === "group") old = etch.updateAll([view]);
    else old = etch.update(view);
    if (mode === "read") writes.shift()();
    const late = [...writes.splice(0), ...reads.splice(0)];
    assert.equal(late.length, 1);
    etch.destroySync(view);
    view.text = "new";
    etch.initialize(view);
    events.length = 0;
    const fresh = etch.update(view);
    late[0]();
    assert.ok(etch.update(view) === fresh, "new request keeps its slot");
    writes[0]();
    late[0]();
    reads[0]();
    host.settle();
    await Promise.all([old, fresh]);
    late[0]();
    writes[0]();
    reads[0]();
    assert.deepEqual(events, ["write new", "read new"]);
  });
}

test("dropping a group member during preparation keeps the surviving write and read", async (t) => {
  const { host, view, writes, reads, events } = setup(t);
  const peer = {
    render() {
      if (this.close) etch.destroySync(view);
      return etch.dom("aside", null, "peer");
    },
    update() {},
    writeAfterUpdate() {
      events.push("peer write");
    },
    readAfterUpdate() {
      events.push("peer read");
    },
  };
  etch.initialize(peer);
  t.after(() => etch.destroySync(peer));
  peer.close = true;
  const group = etch.updateAll([view, peer]);
  const member = etch.update(view);
  writes[0]();
  for (const read of reads) read();
  host.settle();
  await Promise.all([member, group]);
  assert.deepEqual(events, ["peer write", "peer read"]);
});
