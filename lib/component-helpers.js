const render = require("./render");
const patch = require("./patch");
const updateRef = require("./update-ref");
const { getScheduler } = require("./scheduler-assignment");

const pendingUpdates = new WeakMap();
const pendingDestructions = new WeakMap();
const destroyedComponents = new WeakSet();
const componentGenerations = new WeakMap();
let syncUpdatesInProgressCounter = 0;
let syncDestructionsInProgressCounter = 0;
let activeUpdateRecord = null;
let fixedRoot = null;

function isValidVirtualNode(virtualNode) {
  return virtualNode != null && virtualNode !== false;
}

// A fragment renders as an array of siblings, which has no single element to
// stand in for the component. Say so rather than failing later in `render`.
function assertNotFragment(component, virtualNode) {
  if (!Array.isArray(virtualNode)) return;
  const namePart =
    component.constructor && component.constructor.name ? " in " + component.constructor.name : "";
  throw new Error("render() must return a single element, not a fragment" + namePart);
}

// Visit each new node once. Children passed through a component keep the
// owner that created their refs and listeners, including across Etch copies.
function applyContext(context, virtualNode) {
  if (virtualNode.context) return;
  virtualNode.context = context;
  const children = virtualNode.children;
  if (children) {
    for (let i = 0; i < children.length; i++) applyContext(context, children[i]);
  }
}

function renderTree(component) {
  const tree = component.render();
  if (!isValidVirtualNode(tree)) {
    const name = component.constructor?.name;
    throw new Error(
      "invalid falsy value " + tree + " returned from render()" + (name ? " in " + name : ""),
    );
  }
  assertNotFragment(component, tree);
  applyContext(component, tree);
  return tree;
}

function initialize(component) {
  if (typeof component.update !== "function") {
    throw new Error("Etch components must implement `update(props, children)`.");
  }
  destroyedComponents.delete(component);
  pendingUpdates.delete(component);
  pendingDestructions.delete(component);
  const previous = componentGenerations.get(component);
  if (previous) previous.retired = true;
  componentGenerations.set(component, {
    updating: false,
    repeat: false,
    retired: false,
    read: null,
  });

  const virtualNode = renderTree(component);
  component.refs = {};
  component.virtualNode = virtualNode;
  component.element = render(component.virtualNode, {
    refs: component.refs,
    listenerContext: component,
  });
}

// A host can fail while scheduling a write or clear an entire frame without
// running it. Only the request that owns this slot can release it, so a late
// callback or waiter cannot run against a retry or a new component generation.
function scheduleWrite(component, pending, write, nodeOption) {
  const scheduler = getScheduler();
  const record = Promise.withResolvers();
  record.nodeOption = nodeOption;
  pending.set(component, record);
  const release = () => {
    if (pending.get(component) !== record) return false;
    return pending.delete(component);
  };
  try {
    scheduler.updateDocument(() => {
      if (!release()) return;
      try {
        write(component, nodeOption, record);
      } catch (error) {
        // A failed component must not interrupt another component's work.
        record.reject(error);
      }
    });
    // Keep the frame boundary so scheduled reads can reject their own update.
    record.frame = scheduler.getNextUpdatePromise();
    record.frame.then(
      () => {
        releaseReads(record);
        release();
        record.resolve();
      },
      (error) => {
        releaseReads(record);
        release();
        record.reject(error);
      },
    );
  } catch (error) {
    release();
    throw error;
  }
  return record.promise;
}

// A parent patch may already be applying a queued child's latest props.
// Consume that child's slot only in the same scheduled frame. Its original
// promise still waits for the frame and participates in any nested failures.
function update(component, replaceNode = true) {
  if (destroyedComponents.has(component) || pendingDestructions.has(component)) {
    return Promise.resolve();
  }
  const pending = pendingUpdates.get(component);
  if (syncUpdatesInProgressCounter > 0) {
    if (pending?.frame && pending.frame === activeUpdateRecord?.frame) {
      pendingUpdates.delete(component);
      runScheduledUpdate(component, replaceNode && pending.nodeOption, pending);
    } else updateSync(component, replaceNode);
    return Promise.resolve();
  }

  if (pending) return pending.promise;
  return scheduleWrite(component, pendingUpdates, runScheduledUpdate, replaceNode);
}

function runScheduledUpdate(component, replaceNode, record) {
  record.parent = activeUpdateRecord;
  activeUpdateRecord = record;
  try {
    updateSync(component, replaceNode);
  } catch (error) {
    if (record.parent) record.reject(error);
    throw error;
  } finally {
    activeUpdateRecord = record.parent;
  }
}

function updateSync(component, replaceNode = true) {
  if (destroyedComponents.has(component) || pendingDestructions.has(component)) return;
  if (component === fixedRoot) replaceNode = false;
  if (!isValidVirtualNode(component.virtualNode)) {
    throw new Error(
      `${component.constructor ? component.constructor.name + " instance" : component} is not associated with a valid virtualNode. Perhaps this component was never initialized?`,
    );
  }

  if (component.element == null) {
    throw new Error(
      `${component.constructor ? component.constructor.name + " instance" : component} is not associated with a DOM element. Perhaps this component was never initialized?`,
    );
  }

  // A child can synchronously echo a change back to its parent. Finish
  // publishing the current tree before diffing the next one. Keep this
  // state on the mount so a failure or remount cannot replay a stale pass.
  const generation = componentGenerations.get(component);
  if (generation.updating) {
    generation.repeat = true;
    return;
  }
  generation.updating = true;
  try {
    do {
      generation.repeat = false;
      const tree = renderTree(component);
      if (generation.retired || pendingDestructions.has(component)) return;
      const oldNode = component.element;
      if (!replaceNode && !patch.canPatch(component.virtualNode, tree)) throw rootChangeError();
      // When render() returns another Etch component directly, its root
      // is also ours. A descendant inside a real element may still swap.
      const previousRoot = fixedRoot;
      fixedRoot = replaceNode ? null : component.virtualNode.component;
      syncUpdatesInProgressCounter++;
      try {
        const node = patch(component.virtualNode, tree, {
          refs: component.refs,
          listenerContext: component,
        });
        if (generation.retired) return;
        component.virtualNode = tree;
        component.element = node;
        // A custom component can replace its own element inside update().
        if (!replaceNode && node !== oldNode) throw rootChangeError();

        if (typeof component.writeAfterUpdate === "function") component.writeAfterUpdate();
        if (typeof component.readAfterUpdate === "function" && !generation.retired) {
          scheduleRead(component, generation, activeUpdateRecord);
        }
      } finally {
        fixedRoot = previousRoot;
        syncUpdatesInProgressCounter--;
      }
    } while (generation.repeat && !generation.retired);
  } finally {
    generation.updating = false;
  }
}

function rootChangeError() {
  return new Error(
    "The root node type changed on update, but the update was performed with the replaceNode option set to false",
  );
}

// When a child writes first, its parent may still supply new props. Both
// writes are necessary, but a layout hook should see the final DOM once.
// Explicit synchronous updates outside a scheduled frame stay independent.
function scheduleRead(component, generation, record) {
  const scheduler = getScheduler();
  let read;
  if (record?.frame) {
    const current = generation.read;
    if (current && current.record.frame === record.frame) {
      if (current.record !== record) (current.others ??= []).push(record);
      return;
    }
    read = { record, others: null, generation, next: record.reads };
    generation.read = record.reads = read;
  }
  try {
    scheduler.readDocument(() => {
      if (read && !releaseRead(read)) return;
      if (generation.retired || pendingDestructions.has(component)) return;
      try {
        component.readAfterUpdate();
      } catch (error) {
        if (!record) return console.error("Etch scheduled read failed", error);
        rejectRead(record, error);
        if (read?.others) for (const other of read.others) rejectRead(other, error);
      }
    });
  } catch (error) {
    if (read) releaseRead(read);
    throw error;
  }
}

// A host can drop its read queue. Release the mount's slot when the frame
// settles too, without retaining its promise or touching a newer request.
function releaseReads(record) {
  while (record.reads) {
    const read = record.reads;
    record.reads = read.next;
    read.next = null;
    releaseRead(read);
  }
}

function releaseRead(read) {
  const generation = read.generation;
  if (!generation) return false;
  if (generation.read === read) generation.read = null;
  read.generation = null;
  return true;
}

function rejectRead(record, error) {
  for (let owner = record; owner; owner = owner.parent) owner.reject(error);
}

// Removes the component's associated element and calls `destroy` on any child
// components. Normally, this function is asynchronous and will perform the
// destruction on the next animation frame. If called as the result of another
// update or destruction, it calls `destroy` on child components synchronously.
// If called as the result of destroying a component higher in the DOM, the
// element is not removed to avoid redundant DOM manipulation. Returns a promise
// that resolves when the destruction is completed.
function destroy(component, removeNode = true) {
  if (destroyedComponents.has(component)) return Promise.resolve();
  const pending = pendingDestructions.get(component);
  if (pending) return pending.promise;
  if (syncUpdatesInProgressCounter > 0 || syncDestructionsInProgressCounter > 0) {
    destroySync(component, removeNode);
    return Promise.resolve();
  }

  return scheduleWrite(component, pendingDestructions, destroySync, removeNode);
}

// A synchronous version of `destroy`.
//
// Note that we track whether `destroy` calls are in progress and only remove
// the element if we are not a nested call.
function destroySync(component, removeNode = true) {
  if (destroyedComponents.has(component)) return;
  destroyedComponents.add(component);
  const generation = componentGenerations.get(component);
  if (generation) generation.retired = true;
  pendingDestructions.delete(component);
  pendingUpdates.delete(component);
  syncDestructionsInProgressCounter++;
  try {
    destroyChildComponents(component.virtualNode);
    clearDestroyedRefs(component.virtualNode, component.refs);
    if (syncDestructionsInProgressCounter === 1 && removeNode) component.element?.remove();
  } finally {
    component.virtualNode = null;
    syncDestructionsInProgressCounter--;
  }
}

function destroyChildComponents(virtualNode) {
  if (!virtualNode) return;
  if (virtualNode.component && typeof virtualNode.component.destroy === "function") {
    virtualNode.component.destroy();
  } else if (virtualNode.children) {
    virtualNode.children.forEach(destroyChildComponents);
  }
}

function clearDestroyedRefs(virtualNode, refs) {
  if (!virtualNode) return;
  if (virtualNode.domNode && virtualNode.props && virtualNode.props.ref) {
    updateRef(
      virtualNode.component || virtualNode.domNode,
      virtualNode.props.ref,
      null,
      (virtualNode.context && virtualNode.context.refs) || refs || {},
    );
  }
  // Components release the refs inside their own rendered tree. Their vnode's
  // children are input props, and may never have been rendered by the component.
  if (!virtualNode.component) {
    for (const child of virtualNode.children || []) clearDestroyedRefs(child, refs);
  }
}

module.exports = {
  initialize,
  update,
  updateSync,
  destroy,
  destroySync,
};
