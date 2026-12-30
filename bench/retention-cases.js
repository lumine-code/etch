"use strict";

const assert = require("node:assert/strict");
const count = 120;
let etch, cache, views, nodes, queue, events;

exports.environment = require("./renderer-cases").environment;
exports.cases = (library) => [
  "cached revisions",
  "queued write",
  "queued destruction",
  "between write and read",
  "sync read",
  "completed callbacks",
  "remount",
  ...(require(library).updateAll ? ["queued group"] : []),
  ...(require(library).batch ? ["queued batch"] : []),
];

// A paused host may keep its callbacks even after a frame finishes.
// Keep the queue alive deliberately, but do not capture its components.
function scheduler() {
  const writes = [],
    reads = [],
    frame = Promise.withResolvers();
  return {
    writes,
    reads,
    frame,
    updateDocument(fn) {
      writes.push(fn);
    },
    readDocument(fn) {
      reads.push(fn);
    },
    getNextUpdatePromise() {
      return frame.promise;
    },
  };
}

function track(view) {
  views.push(new WeakRef(view));
  nodes.push(new WeakRef(view.element));
}

function prepareHistory() {
  const d = etch.dom;
  class Row {
    constructor() {
      this.element = document.createElement("i");
      track(this);
    }
    update() {}
    destroy() {}
  }
  for (let version = 0; version < 10; version++) {
    cache.push(
      Array.from({ length: count }, (_, key) =>
        d("button", { key, onClick() {} }, d(Row), String(version)),
      ),
    );
  }
  const owner = {
    version: 0,
    render() {
      return d("main", null, cache[this.version]);
    },
    update() {},
  };
  etch.initialize(owner);
  document.body.appendChild(owner.element);
  for (let i = 1; i < cache.length; i++) {
    owner.version = i;
    etch.updateSync(owner);
    assert.equal(owner.element.lastChild.textContent, String(i));
  }
  etch.destroySync(owner);
}

function createView() {
  const view = {
    render() {
      return etch.dom("div", null, "item");
    },
    update() {},
    writeAfterUpdate() {
      events++;
    },
    readAfterUpdate() {
      events++;
    },
  };
  etch.initialize(view);
  document.body.appendChild(view.element);
  track(view);
  return view;
}

exports.prepare = async (library, name) => {
  etch = require(library);
  cache = [];
  views = [];
  nodes = [];
  events = 0;
  queue = scheduler();
  etch.setScheduler(queue);
  if (name === "cached revisions") prepareHistory();
  else {
    const components = Array.from({ length: count }, createView);
    if (name === "queued group") etch.updateAll(components);
    else if (name === "queued batch") etch.batch(() => components.forEach((c) => etch.update(c)));
    else if (name === "sync read") components.forEach((c) => etch.updateSync(c));
    else if (name === "queued destruction") components.forEach((c) => etch.destroy(c));
    else components.forEach((c) => etch.update(c));
    if (name === "between write and read") queue.writes.forEach((write) => write());
    if (name === "completed callbacks") {
      await flush();
      assert.equal(events, 2 * count, "missing write or read hooks");
    }
    if (name === "remount")
      for (const component of components) {
        component.element.remove();
        etch.initialize(component);
      }
    components.forEach((c) => etch.destroySync(c));
  }
  assert.equal(views.length, count);
  assert.equal(document.body.children.length, 0);
  events = 0;
};

async function flush() {
  for (const write of queue.writes) write();
  for (const read of queue.reads) read();
  queue.frame.resolve();
  await Promise.resolve();
}

exports.drain = async () => {
  await flush();
  assert.equal(events, 0, "a retired callback ran");
};

exports.inspect = () => ({
  tracked: count,
  liveViews: views.filter((ref) => ref.deref()).length,
  liveNodes: nodes.filter((ref) => ref.deref()).length,
  cachedHandles: cache.flat().filter((node) => node.domNode).length,
});

exports.reset = () => {
  etch.setScheduler(null);
  cache = views = nodes = queue = etch = null;
};
