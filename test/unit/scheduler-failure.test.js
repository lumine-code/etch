const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
require("../helpers/setup");
const etch = require("../../lib/index");
const DefaultScheduler = require("../../lib/default-scheduler");

function component() {
  const view = {
    renders: 0,
    render() {
      return etch.dom("span", null, String(++this.renders));
    },
    update() {},
  };
  etch.initialize(view);
  return view;
}

function scheduler() {
  const writes = [];
  return {
    frame: Promise.withResolvers(),
    updateDocument(write) {
      writes.push(write);
    },
    getNextUpdatePromise() {
      return this.frame.promise;
    },
    flush() {
      for (const write of writes.splice(0)) write();
      this.frame.resolve();
    },
  };
}

describe("scheduler failures", () => {
  afterEach(() => etch.setScheduler(null));

  it("can retry an update or destruction after a frame request throws", async () => {
    const view = component();
    const failure = new Error("presentation closed");
    etch.setScheduler({
      updateDocument() {
        throw failure;
      },
    });
    assert.throws(() => etch.update(view), failure);
    assert.throws(() => etch.destroy(view), failure);
    const queue = scheduler();
    etch.setScheduler(queue);
    const update = etch.update(view);
    queue.flush();
    await update;
    assert.equal(view.element.textContent, "2");
    queue.frame = Promise.withResolvers();
    const destruction = etch.destroy(view);
    queue.flush();
    await destruction;
    assert.equal(view.virtualNode, null);
  });

  it("discards already queued callbacks when obtaining the frame promise fails", async () => {
    const queue = scheduler();
    etch.setScheduler(queue);
    const view = component();
    const failure = new Error("no frame");
    const getFrame = queue.getNextUpdatePromise;
    queue.getNextUpdatePromise = () => {
      throw failure;
    };
    assert.throws(() => etch.update(view), failure);
    assert.throws(() => etch.destroy(view), failure);
    queue.getNextUpdatePromise = getFrame;
    const retry = etch.update(view);
    assert.equal(etch.update(view), retry);
    queue.flush();
    await retry;
    assert.equal(view.element.textContent, "2");
    etch.destroySync(view);
  });

  it("allows retry after a rejected frame and ignores late writes from that frame", async () => {
    const queue = scheduler();
    etch.setScheduler(queue);
    const view = component();
    const failure = new Error("frame rejected");
    const updated = assert.rejects(etch.update(view), failure);
    const destroyed = assert.rejects(etch.destroy(view), failure);
    queue.frame.reject(failure);
    await Promise.all([updated, destroyed]);
    queue.frame = Promise.withResolvers();
    const retry = etch.update(view);
    queue.flush();
    await retry;
    assert.equal(view.element.textContent, "2");
    etch.destroySync(view);
  });

  it("releases pending work when the host clears its queue and resolves its waiter", async () => {
    const queue = scheduler();
    etch.setScheduler(queue);
    const view = component();
    const updated = etch.update(view);
    const destroyed = etch.destroy(view);
    queue.frame.resolve();
    await Promise.all([updated, destroyed]);
    queue.frame = Promise.withResolvers();
    const retry = etch.update(view);
    queue.flush();
    await retry;
    assert.equal(view.element.textContent, "2");
    etch.destroySync(view);
  });

  it("keeps a newer request when the old frame finishes", async () => {
    const queue = scheduler();
    etch.setScheduler(queue);
    const view = component();
    const first = etch.update(view);
    queue.flush();
    queue.frame = Promise.withResolvers();
    const second = etch.update(view);
    await first;
    assert.equal(etch.update(view), second);
    queue.flush();
    await second;
    assert.equal(view.element.textContent, "3");
    etch.destroySync(view);
  });

  it("reports failed destruction to its caller and finishes the other writes", async () => {
    const queue = scheduler();
    etch.setScheduler(queue);
    const failure = new Error("failed cleanup");
    class Child {
      constructor() {
        this.element = document.createElement("span");
      }
      destroy() {
        throw failure;
      }
    }
    const parent = {
      render: () => etch.dom(Child),
      update() {},
    };
    etch.initialize(parent);
    const view = component();
    const destruction = assert.rejects(etch.destroy(parent), failure);
    const update = etch.update(view);
    queue.flush();
    await Promise.all([destruction, update]);
    assert.equal(view.element.textContent, "2");
    etch.destroySync(view);
  });

  it("leaves no reads or writes behind when starting the default frame fails", (t) => {
    const queue = new DefaultScheduler();
    const failure = new Error("unable to schedule");
    const request = t.mock.method(window, "requestAnimationFrame", () => {
      throw failure;
    });
    const events = [];
    assert.throws(() => queue.updateDocument(() => events.push("stale write")), failure);
    assert.throws(() => queue.readDocument(() => events.push("stale read")), failure);
    const frames = [];
    request.mock.mockImplementation((frame) => frames.push(frame) - 1);
    queue.updateDocument(() => events.push("write"));
    queue.readDocument(() => events.push("read"));
    assert.equal(frames.length, 1);
    frames[0]();
    assert.deepEqual(events, ["write", "read"]);
  });

  it("waits for the next frame when a read schedules another component update", async (t) => {
    const frames = [];
    t.mock.method(window, "requestAnimationFrame", (frame) => frames.push(frame));
    const view = component();
    let followUp;
    view.readAfterUpdate = () => {
      if (!followUp) followUp = etch.update(view);
    };
    const first = etch.update(view);
    frames.shift()();
    await first;
    assert.equal(view.element.textContent, "2");
    assert.equal(etch.update(view), followUp);
    assert.equal(frames.length, 1);
    frames.shift()();
    await followUp;
    assert.equal(view.element.textContent, "3");
    assert.equal(frames.length, 0);
    etch.destroySync(view);
  });

  it("keeps a component update pending until its postponed write runs", async (t) => {
    const frames = [];
    t.mock.method(window, "requestAnimationFrame", (frame) => frames.push(frame));
    const view = component();
    const failure = new Error("another writer failed");
    etch.getScheduler().updateDocument(() => {
      throw failure;
    });
    const update = etch.update(view);
    assert.throws(frames.shift(), failure);
    await Promise.resolve();
    assert.equal(etch.update(view), update);
    assert.equal(view.element.textContent, "1");
    frames.shift()();
    await update;
    assert.equal(view.element.textContent, "2");
    etch.destroySync(view);
  });

  it("rejects postponed writes if the host cannot start the recovery frame", async (t) => {
    const frames = [];
    const request = t.mock.method(window, "requestAnimationFrame", (frame) => frames.push(frame));
    const view = component();
    const failure = new Error("another writer failed");
    const frameFailure = new Error("presentation closed");
    etch.getScheduler().updateDocument(() => {
      throw failure;
    });
    const update = assert.rejects(etch.update(view), frameFailure);
    request.mock.mockImplementation(() => {
      throw frameFailure;
    });
    assert.throws(frames.shift(), failure);
    await update;
    request.mock.mockImplementation((frame) => frames.push(frame));
    const retry = etch.update(view);
    frames.shift()();
    await retry;
    assert.equal(view.element.textContent, "2");
    etch.destroySync(view);
  });
});
