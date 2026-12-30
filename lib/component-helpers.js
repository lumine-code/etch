const patch = require("./patch");
const { getScheduler } = require("./scheduler-assignment");
const {
  initialize,
  destroySync,
  mountFor,
  renderTree,
  checkMounted,
  throwFailures,
  isDestroying,
} = require("./component-lifecycle");
const { scheduleWrite, scheduleRead, scheduleEntries, GroupMember } = require("./frame-queue");

let syncUpdatesInProgressCounter = 0;
let activeUpdateRecord = null;
let collection = null;
let fixedRoot = null;

// A parent patch may already be applying a queued child's latest props.
// Consume that child's slot only in the same scheduled frame. Its original
// promise still waits for the frame and participates in any nested failures.
function update(component, replaceNode = true) {
  const mount = mountFor(component);
  if (!mount.active) return Promise.resolve();
  const pending = mount.pendingUpdate;
  if (syncUpdatesInProgressCounter > 0) {
    if (pending?.frame && pending.frame === activeUpdateRecord?.frame) {
      mount.pendingUpdate = null;
      runScheduledUpdate(component, replaceNode && pending.nodeOption, pending);
    } else updateSync(component, replaceNode);
    return Promise.resolve();
  }

  if (pending) return joinUpdate(pending);
  if (collection && mount.initialized) return collectUpdate(mount, replaceNode);
  return scheduleWrite(mount, "pendingUpdate", runScheduledUpdate, replaceNode);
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

function collectUpdate(mount, replaceNode) {
  const scheduler = getScheduler();
  const pending = collection.pending;
  // The host can clear an entire frame synchronously, before the old
  // promise's settlement handler has had a chance to release its queue.
  const append =
    pending?.scheduler === scheduler &&
    !pending.closed &&
    pending.frame === scheduler.getNextUpdatePromise();
  const record = new GroupMember(null, replaceNode);
  const entry = { mount, record, tree: null, revision: 0 };
  const promise = record.promise;
  mount.pendingUpdate = record;
  if (append) {
    record.frame = pending.frame;
    pending.entries.push(entry);
  } else {
    const request = { scheduler, entries: [entry], frame: null };
    collection.pending = request;
    scheduleEntries(request, flushRoots);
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

function updateSync(component, replaceNode = true) {
  const mount = mountFor(component);
  if (!mount.active) return;
  checkMounted(component);
  performUpdate(mount, replaceNode);
}

function performUpdate(mount, replaceNode, prepared, batch) {
  const { component } = mount;
  if (component === fixedRoot) replaceNode = false;
  // A child can synchronously echo a change back to its parent. Finish
  // publishing the current tree before diffing the next one. Keep this
  // state on the mount so a failure or remount cannot replay a stale pass.
  if (mount.updating) {
    mount.repeat = true;
    return;
  }
  mount.updating = true;
  try {
    do {
      mount.revision++;
      if (!prepared) {
        mount.repeat = false;
        if (batch) batch.selectionState = null;
      }
      const tree = prepared || renderTree(component);
      prepared = null;
      if (!mount.active) return;
      commitUpdate(mount, tree, replaceNode, batch);
    } while (mount.repeat && mount.component);
  } finally {
    mount.updating = false;
  }
}

function commitUpdate(mount, tree, replaceNode, batch) {
  const { component } = mount;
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
    if (!mount.component) return;
    component.virtualNode = tree;
    component.element = node;
    // A custom component can replace its own element inside update().
    if (!replaceNode && node !== oldNode) throw rootChangeError();

    if (typeof component.writeAfterUpdate === "function") {
      component.writeAfterUpdate();
      if (batch) batch.selectionState = null;
    }
    if (typeof component.readAfterUpdate === "function" && mount.component) {
      scheduleRead(mount, activeUpdateRecord);
    }
  } finally {
    fixedRoot = previousRoot;
    syncUpdatesInProgressCounter--;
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
    const mount = mountFor(component);
    if (!mount.active) continue;
    checkMounted(component);
    if (!mount.initialized)
      throw new Error("Grouped components must be initialized by the same Etch instance.");
    entries.push({ mount, record: null, tree: null, revision: 0 });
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
        const pending = entry.mount.pendingUpdate;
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
  const shared = entries.length && entries[0].mount.pendingUpdate?.group;
  if (
    shared?.size === entries.length &&
    entries.every(({ mount }) => {
      const request = mount.pendingUpdate;
      return request?.group === shared && !request.preparing;
    })
  )
    return shared.promise;
  let waiting;
  let fresh = 0;
  for (const entry of entries) {
    const pending = entry.mount.pendingUpdate;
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

// One scheduler request, with individual ownership so a queued child can
// still be consumed by its parent or retired without cancelling its peers.
function scheduleRoots(entries, replaceNode) {
  const scheduler = getScheduler();
  const group = Promise.withResolvers();
  group.size = entries.length;
  for (const entry of entries) {
    entry.record = new GroupMember(group, replaceNode);
    entry.mount.pendingUpdate = entry.record;
  }
  if (collection) collection.pending = null;
  scheduleEntries({ scheduler, entries, group }, flushRoots);
  return group.promise;
}

function currentRoot({ mount, record }) {
  return mount.active && (!record || mount.pendingUpdate === record);
}

function failMember(record, error, failures) {
  record?.reject(error);
  if (!record || record.parent) failures.push(error);
}

function flushRoots(entries, replaceNode) {
  const failures = [];
  for (const entry of entries) {
    if (!currentRoot(entry)) continue;
    const { mount, record } = entry;
    const { component } = mount;
    if (mount.updating) {
      mount.repeat = true;
      continue;
    }
    mount.updating = true;
    mount.repeat = false;
    entry.revision = mount.revision;
    if (record) record.preparing = true;
    try {
      entry.tree = renderTree(component);
    } catch (error) {
      if (record && mount.pendingUpdate === record) mount.pendingUpdate = null;
      failMember(record, error, failures);
    } finally {
      mount.updating = false;
    }
  }

  const batch = { selectionState: null };
  for (const entry of entries) {
    const { mount, record, tree } = entry;
    entry.tree = null;
    if (!tree || !currentRoot(entry)) continue;
    if (record) mount.pendingUpdate = null;
    // A previous callback can synchronously publish a newer version.
    if (mount.revision !== entry.revision) continue;
    const previous = activeUpdateRecord;
    if (record) activeUpdateRecord = record;
    try {
      performUpdate(
        mount,
        replaceNode && record?.nodeOption !== false,
        record?.invalidated ? null : tree,
        batch,
      );
    } catch (error) {
      batch.selectionState = null;
      failMember(record, error, failures);
    } finally {
      activeUpdateRecord = previous;
    }
  }
  throwFailures(failures, "Etch group update failed");
}

function rootChangeError() {
  return new Error(
    "The root node type changed on update, but the update was performed with the replaceNode option set to false",
  );
}

function destroy(component, removeNode = true) {
  const mount = mountFor(component);
  if (!mount.component) return Promise.resolve();
  const pending = mount.pendingDestroy;
  if (pending) return pending.promise;
  if (syncUpdatesInProgressCounter > 0 || isDestroying()) {
    destroySync(component, removeNode);
    return Promise.resolve();
  }

  if (collection) collection.pending = null;
  return scheduleWrite(mount, "pendingDestroy", destroySync, removeNode);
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
