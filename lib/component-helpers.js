const mounts = require("./mount-state");
const render = require("./render");
const patch = require("./patch");
const updateRef = require("./update-ref");
const { getScheduler } = require("./scheduler-assignment");

const pendingUpdates = new WeakMap();
const pendingDestructions = new WeakMap();
const destroyedComponents = new WeakSet();
const componentGenerations = new WeakMap();
let syncUpdatesInProgressCounter = 0;
const retiringElements = [];
let activeUpdateRecord = null;
let collection = null;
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

function renderTree(component) {
  const tree = component.render();
  if (!isValidVirtualNode(tree)) {
    const name = component.constructor?.name;
    throw new Error(
      "invalid falsy value " + tree + " returned from render()" + (name ? " in " + name : ""),
    );
  }
  assertNotFragment(component, tree);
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
  if (previous) previous.component = null;
  componentGenerations.set(component, {
    revision: 0,
    updating: false,
    repeat: false,
    // Scheduled callbacks retain this mount, never the component directly.
    // Retirement severs the link even if the host never delivers its frame.
    component,
    read: null,
  });

  const virtualNode = renderTree(component);
  mounts.applyContext(component, virtualNode);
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
  let mount = componentGenerations.get(component) ?? { component };
  const release = () => {
    const target = mount?.component;
    mount = null;
    if (!target || pending.get(target) !== record) return;
    pending.delete(target);
    return target;
  };
  try {
    scheduler.updateDocument(() => {
      const target = release();
      if (!target) return;
      try {
        write(target, nodeOption, record);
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

  if (pending) return joinUpdate(pending);
  if (collection && componentGenerations.has(component))
    return collectUpdate(component, replaceNode);
  return scheduleWrite(component, pendingUpdates, runScheduledUpdate, replaceNode);
}

// Existing component methods can issue their own update() calls. Only
// collect the synchronous part of the caller's explicit batch. A nested
// scope shares it and an exception still leaves earlier requests queued.
function batch(callback) {
  if (collection) return callback();
  collection = { pending: null };
  try {
    return callback();
  } finally {
    collection = null;
  }
}

function collectUpdate(component, replaceNode) {
  const scheduler = getScheduler();
  const pending = collection.pending;
  // The host can clear an entire frame synchronously, before the old
  // promise's settlement handler has had a chance to release its queue.
  const append =
    pending?.scheduler === scheduler && pending.frame === scheduler.getNextUpdatePromise();
  const generation = componentGenerations.get(component);
  const record = new GroupMember(null, replaceNode);
  const entry = { generation, record, tree: null, revision: 0 };
  const promise = record.promise;
  pendingUpdates.set(component, record);
  if (append) {
    record.frame = pending.frame;
    pending.entries.push(entry);
  } else {
    const request = { scheduler, entries: [entry], frame: null };
    collection.pending = request;
    request.frame = scheduleEntries(scheduler, request.entries, null, request);
  }
  return promise;
}

// A later render in a group can request fresh state for a root whose
// tree has already been prepared. Don't commit the superseded snapshot.
function joinUpdate(record) {
  if (record.preparing) record.invalidated = true;
  return record.promise;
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

function checkMounted(component) {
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
}

function updateSync(component, replaceNode = true) {
  if (destroyedComponents.has(component) || pendingDestructions.has(component)) return;
  checkMounted(component);
  performUpdate(component, componentGenerations.get(component), replaceNode);
}

function performUpdate(component, generation, replaceNode, prepared, batch) {
  if (component === fixedRoot) replaceNode = false;
  // A child can synchronously echo a change back to its parent. Finish
  // publishing the current tree before diffing the next one. Keep this
  // state on the mount so a failure or remount cannot replay a stale pass.
  if (generation.updating) {
    generation.repeat = true;
    return;
  }
  generation.updating = true;
  try {
    do {
      generation.revision++;
      if (!prepared) {
        generation.repeat = false;
        if (batch) batch.selectionState = null;
      }
      const tree = prepared || renderTree(component);
      prepared = null;
      if (!generation.component || pendingDestructions.has(component)) return;
      const oldNode = component.element;
      if (!replaceNode && !patch.canPatch(component.virtualNode, tree)) throw rootChangeError();
      // When render() returns another Etch component directly, its root
      // is also ours. A descendant inside a real element may still swap.
      const previousRoot = fixedRoot;
      fixedRoot = replaceNode ? null : component.virtualNode.component;
      syncUpdatesInProgressCounter++;
      try {
        const node = patch(
          component.virtualNode,
          tree,
          {
            refs: component.refs,
            listenerContext: component,
            owner: component,
          },
          batch,
        );
        if (!generation.component) return;
        component.virtualNode = tree;
        component.element = node;
        // A custom component can replace its own element inside update().
        if (!replaceNode && node !== oldNode) throw rootChangeError();

        if (typeof component.writeAfterUpdate === "function") {
          component.writeAfterUpdate();
          if (batch) batch.selectionState = null;
        }
        if (typeof component.readAfterUpdate === "function" && generation.component) {
          scheduleRead(generation, activeUpdateRecord);
        }
      } finally {
        fixedRoot = previousRoot;
        syncUpdatesInProgressCounter--;
      }
    } while (generation.repeat && generation.component);
  } finally {
    generation.updating = false;
  }
}

// A group is explicit: render every independent root before the first
// write. Ordinary update/updateSync calls retain their original ordering.
function updateAllSync(components, replaceNode = true) {
  const entries = collectRoots(components);
  flushRoots(entries, replaceNode);
}

function collectRoots(components) {
  const entries = [];
  for (const component of new Set(components)) {
    if (destroyedComponents.has(component) || pendingDestructions.has(component)) continue;
    checkMounted(component);
    const generation = componentGenerations.get(component);
    if (!generation)
      throw new Error("Grouped components must be initialized by the same Etch instance.");
    entries.push({ generation, record: null, tree: null, revision: 0 });
  }
  return entries;
}

function updateAll(components, replaceNode = true) {
  const entries = collectRoots(components);
  if (syncUpdatesInProgressCounter) {
    // Match update() inside a parent patch. The parent's frame can own
    // individual requests that this nested group is about to satisfy.
    if (activeUpdateRecord) {
      for (const entry of entries) {
        const pending = pendingUpdates.get(entry.generation.component);
        if (pending?.frame && pending.frame === activeUpdateRecord.frame) {
          entry.record = pending;
          pending.parent = activeUpdateRecord;
        }
      }
    }
    flushRoots(entries, replaceNode);
    return Promise.resolve();
  }
  // An exact repeat already has a combined outcome. A subset, or a call
  // during preparation, still needs the per-member handling below.
  const shared = entries.length && pendingUpdates.get(entries[0].generation.component)?.group;
  if (
    shared?.size === entries.length &&
    entries.every(({ generation }) => {
      const request = pendingUpdates.get(generation.component);
      return request?.group === shared && !request.preparing;
    })
  )
    return shared.promise;
  let waiting;
  let fresh = 0;
  for (const entry of entries) {
    const pending = pendingUpdates.get(entry.generation.component);
    if (pending) (waiting ??= []).push(joinUpdate(pending));
    else entries[fresh++] = entry;
  }
  entries.length = fresh;
  if (fresh) {
    const group = scheduleRoots(entries, replaceNode);
    if (!waiting) return group;
    waiting.push(group);
  }
  return waiting ? Promise.all(waiting).then(() => {}) : Promise.resolve();
}

// Most callers await the group only. A second request for a specific
// member (including an overlapping group) needs an independent outcome.
class GroupMember {
  constructor(group, replaceNode) {
    this.group = group;
    this.nodeOption = replaceNode;
    this.waiter = null;
  }

  get promise() {
    return (this.waiter ??= Promise.withResolvers()).promise;
  }

  reject(error) {
    this.waiter?.reject(error);
    this.group?.reject(error);
  }
}

// One scheduler request, with individual ownership so a queued child can
// still be consumed by its parent or retired without cancelling its peers.
function scheduleRoots(entries, replaceNode) {
  const scheduler = getScheduler();
  const group = Promise.withResolvers();
  group.size = entries.length;
  for (const entry of entries) {
    entry.record = new GroupMember(group, replaceNode);
    pendingUpdates.set(entry.generation.component, entry.record);
  }
  scheduleEntries(scheduler, entries, group);
  return group.promise;
}

function scheduleEntries(scheduler, entries, group, request) {
  if (!request && collection) collection.pending = null;
  const close = () => {
    if (request && collection?.pending === request) collection.pending = null;
  };
  const settle = (result, error) => {
    close();
    for (const { generation, record } of entries) {
      const { component } = generation;
      if (pendingUpdates.get(component) === record) pendingUpdates.delete(component);
      releaseReads(record);
      if (result === "resolve") record.waiter?.resolve();
      if (result === "reject") record.waiter?.reject(error);
    }
    // A discarded callback retained by a host should not retain its roots.
    entries.length = 0;
    if (result === "resolve") group?.resolve();
    if (result === "reject") group?.reject(error);
  };
  try {
    scheduler.updateDocument(() => {
      close();
      flushRoots(entries, true);
    });
    const frame = scheduler.getNextUpdatePromise();
    for (const { record } of entries) record.frame = frame;
    frame.then(
      () => settle("resolve"),
      (error) => settle("reject", error),
    );
    return frame;
  } catch (error) {
    settle("cancel");
    throw error;
  }
}

function currentRoot({ generation, record }) {
  const { component } = generation;
  return (
    component &&
    !pendingDestructions.has(component) &&
    (!record || pendingUpdates.get(component) === record)
  );
}

function flushRoots(entries, replaceNode) {
  const failures = [];
  for (const entry of entries) {
    if (!currentRoot(entry)) continue;
    const { generation, record } = entry;
    const { component } = generation;
    if (generation.updating) {
      generation.repeat = true;
      continue;
    }
    generation.updating = true;
    generation.repeat = false;
    entry.revision = generation.revision;
    if (record) record.preparing = true;
    try {
      entry.tree = renderTree(component);
    } catch (error) {
      if (record) {
        if (pendingUpdates.get(component) === record) pendingUpdates.delete(component);
        record.reject(error);
      }
      if (!record || record.parent) failures.push(error);
    } finally {
      generation.updating = false;
    }
  }

  const batch = { selectionState: null };
  for (const entry of entries) {
    const { generation, record, tree } = entry;
    const { component } = generation;
    entry.tree = null;
    if (!tree || !currentRoot(entry)) continue;
    if (record) pendingUpdates.delete(component);
    // A previous callback can synchronously publish a newer version.
    if (generation.revision !== entry.revision) continue;
    const previous = activeUpdateRecord;
    if (record) activeUpdateRecord = record;
    try {
      performUpdate(
        component,
        generation,
        replaceNode && record?.nodeOption !== false,
        record?.invalidated ? null : tree,
        batch,
      );
    } catch (error) {
      batch.selectionState = null;
      if (record) record.reject(error);
      if (!record || record.parent) failures.push(error);
    } finally {
      activeUpdateRecord = previous;
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "Etch group update failed");
}

function rootChangeError() {
  return new Error(
    "The root node type changed on update, but the update was performed with the replaceNode option set to false",
  );
}

// When a child writes first, its parent may still supply new props. Both
// writes are necessary, but a layout hook should see the final DOM once.
// Explicit synchronous updates outside a scheduled frame stay independent.
function scheduleRead(generation, record) {
  const scheduler = getScheduler();
  if (record?.frame) {
    const current = generation.read;
    if (current && current.record.frame === record.frame) {
      if (current.record !== record) (current.others ??= []).push(record);
      return;
    }
  }
  const read = { record, others: null, generation, next: null };
  if (record?.frame) {
    read.next = record.reads;
    generation.read = record.reads = read;
  }
  try {
    scheduler.readDocument(() => deliverRead(read));
  } catch (error) {
    releaseRead(read);
    throw error;
  }
}

function deliverRead(read) {
  const component = read.generation?.component;
  if (!releaseRead(read) || !component || pendingDestructions.has(component)) return;
  try {
    component.readAfterUpdate();
  } catch (error) {
    if (!read.record) return console.error("Etch scheduled read failed", error);
    rejectRead(read.record, error);
    if (read.others) for (const other of read.others) rejectRead(other, error);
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
  if (syncUpdatesInProgressCounter > 0 || retiringElements.length > 0) {
    destroySync(component, removeNode);
    return Promise.resolve();
  }

  if (collection) collection.pending = null;
  return scheduleWrite(component, pendingDestructions, destroySync, removeNode);
}

// A synchronous version of `destroy`.
//
// Only skip removal for actual descendants. A cleanup hook may also
// close an independent view in a different part of the workspace.
function destroySync(component, removeNode = true) {
  if (destroyedComponents.has(component)) return;
  destroyedComponents.add(component);
  const generation = componentGenerations.get(component);
  if (generation) generation.component = null;
  pendingDestructions.delete(component);
  pendingUpdates.delete(component);
  // A child or ref callback can initialize this same instance again.
  // Snapshot the retiring targets before calling any application code.
  const element = component.element;
  const children = [];
  const refs = [];
  const retired = mounts.retirements();
  const failures = [];
  const remove =
    removeNode && element && !retiringElements.some((root) => root?.contains?.(element));
  retiringElements.push(element);
  try {
    collectTeardown(component.virtualNode, component.refs, children, refs, retired);
    for (const { child, mount } of children) {
      if ((mount && !mount.component) || mount !== componentGenerations.get(child)) continue;
      try {
        child.destroy();
      } catch (error) {
        failures.push(error);
      }
    }
    for (const { target, name, owner } of refs) {
      try {
        updateRef(target, name, null, owner);
      } catch (error) {
        failures.push(error);
      }
    }
    if (remove) {
      try {
        element?.remove();
      } catch (error) {
        failures.push(error);
      }
    }
  } finally {
    if (componentGenerations.get(component) === generation) component.virtualNode = null;
    retiringElements.pop();
    mounts.release(retired, component);
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "Etch component cleanup failed");
}

// Walk once and retain only the work that has to run. A component owns
// the refs in its rendered tree, including any forwarded input children.
function collectTeardown(node, owner, children, refs, retired) {
  if (!node) return;
  const child = node.component;
  if (refs && node.domNode) mounts.capture(retired, node);
  const name = node.props?.ref;
  if (refs && node.domNode && name) {
    refs.push({ target: child || node.domNode, name, owner: node.context?.refs || owner || {} });
  }
  if (child && typeof child.destroy === "function") {
    children.push({ child, mount: componentGenerations.get(child) });
  } else if (node.children) {
    for (const item of node.children)
      collectTeardown(item, owner, children, child ? null : refs, retired);
  }
}

module.exports = {
  initialize,
  update,
  batch,
  updateSync,
  updateAll,
  updateAllSync,
  destroy,
  destroySync,
};
