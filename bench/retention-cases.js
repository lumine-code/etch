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
  "failed write",
  "failed read",
  "failed initialization",
  "retained buttons",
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

// A diagnostic error may carry the view that failed. Keeping a delivered
// callback in the host must not keep the rejected promise and its reason.
async function failedFrame(name) {
  const views = Array.from({ length: count }, createView);
  const hook = name === "failed read" ? "readAfterUpdate" : "writeAfterUpdate";
  for (const view of views) {
    view[hook] = function () {
      throw new Error("failed hook", { cause: this });
    };
  }
  const done = Promise.allSettled(views.map((view) => etch.update(view)));
  await flush();
  for (const result of await done) assert.equal(result.status, "rejected");
  for (const view of views) etch.destroySync(view);
}

function retainedButtons() {
  function click() {
    this.clicks++;
  }
  for (let i = 0; i < count; i++) {
    const view = {
      visible: true,
      clicks: 0,
      render() {
        return etch.dom("main", null, this.visible ? etch.dom("button", { onClick: click }) : null);
      },
      update() {},
    };
    etch.initialize(view);
    track(view);
    cache.push([view.element.firstChild]);
    view.visible = false;
    etch.updateSync(view);
    etch.destroySync(view);
  }
}

function failedInitialization() {
  function trackNode(node) {
    if (node) nodes.push(new WeakRef(node));
  }
  class Broken {
    constructor() {
      throw new Error("broken child");
    }
  }
  for (let i = 0; i < count; i++) {
    const tree = etch.dom(
      "main",
      null,
      etch.dom("button", { ref: trackNode }),
      etch.dom(Broken),
      etch.dom("aside"),
    );
    cache.push([tree, ...tree.children]);
    const view = { render: () => tree, update() {} };
    assert.throws(() => etch.initialize(view), /broken child/);
    views.push(new WeakRef(view));
  }
  assert.equal(nodes.length, count);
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
  else if (name === "retained buttons") retainedButtons();
  else if (name === "failed initialization") failedInitialization();
  else if (name === "failed read" || name === "failed write") await failedFrame(name);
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
