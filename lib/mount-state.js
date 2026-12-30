const updateRef = require("./update-ref");

// A constructor or update can take any descendant out of its input
// tree. Give that whole input its owner before crossing the boundary.
function applyContext(owner, node) {
  if (node.context || node.text != null) return;
  node.context = owner;
  if (node.children) for (const child of node.children) applyContext(owner, child);
}

// Only copy branches carrying a previous mount. Rendering them directly
// would overwrite the handles needed by the old tree's refs and destroy().
// A component may forward its children through another render, so isolate
// its inputs before invoking the constructor.
function prepareTree(node, draft, owner, input = false) {
  if (owner && !node.context && node.text == null) node.context = owner;
  let children = node.children;
  if (children) {
    for (let i = 0; i < children.length; i++) {
      const child = prepareTree(
        children[i],
        draft,
        node.context,
        input || typeof node.tag === "function",
      );
      if (child === children[i]) continue;
      if (children === node.children) children = children.slice();
      children[i] = child;
    }
  }
  if (!node.domNode && !node.component && children === node.children) return node;
  const copy =
    node.text != null
      ? { text: node.text, context: node.context, domNode: null }
      : { ...node, children, domNode: null, component: null, boundListeners: null };
  (draft.copies ??= []).push({ node, copy, input });
  return copy;
}

// A wrapper may keep an input beyond construction and mount it again
// without consulting the parent. Only these escaped copies need a live
// link. Point straight to the original even after several replacements.
const source = Symbol("source");
const shiftedPair = Symbol("shifted pair");

function original(node) {
  return node[source] ?? node;
}

// A cached description can be incoming under one parent and outgoing
// under another in the same patch. Snapshot its old binding before the
// first write so a later lookup cannot update or remove the new mount.
function preserve(list, node) {
  const saved = (list.displaced ??= new Map());
  const key = original(node);
  if (saved.has(key)) return;
  saved.set(key, { ...node });
  if (typeof node.props?.ref === "function")
    updateRef.releaseCallback(node.component || node.domNode, node.props.ref, list);
}

function previous(list, node) {
  return list.displaced?.get(original(node)) ?? node;
}

// Earlier siblings may have completed a transfer before another update
// throws. Their original descriptions now point elsewhere. Rebuild only
// the affected paths for a retry, without editing the caller's templates.
function recover(list, before, after) {
  const completed = new Map();
  const existing = new Set();
  const retained = new Set();
  function remember(node, set) {
    set.add(original(node));
    if (!node.component && node.children) for (const child of node.children) remember(child, set);
  }
  function forget(node) {
    if (retained.has(original(node)) || list.displaced.has(original(node))) return;
    if (!node.component && node.children) for (const child of node.children) forget(child);
    clearHandles(node);
  }
  function collect(node) {
    // patchMatched publishes domNode after a successful update. A cached
    // input may already have had a node before this pass, so require a
    // completed enclosing element for those inputs.
    if (existing.has(original(node))) return;
    if (node.domNode) {
      completed.set(node.domNode, node);
      remember(node, retained);
    } else if (!node.component && node.children) {
      for (const child of node.children) collect(child);
    }
  }
  function rebuild(node) {
    const old = previous(list, node);
    const replacement = completed.get(old.domNode);
    if (replacement) {
      forget(node);
      return replacement;
    }
    // The incoming parent already published this ref. Retiring the old
    // binding on retry must not clear the new target a second time.
    if (
      old !== node &&
      typeof old.props?.ref === "function" &&
      list.released?.has(old.component || old.domNode)
    )
      old.props = { ...old.props, ref: null };
    if (old.component || !old.children) return old;
    let children = old.children;
    for (let i = 0; i < children.length; i++) {
      const child = rebuild(children[i]);
      if (child === children[i]) continue;
      if (children === old.children) children = children.slice();
      children[i] = child;
    }
    return children === old.children ? old : { ...old, children };
  }
  remember(before, existing);
  collect(after);
  return rebuild(before);
}

function forwardedField(field) {
  return {
    enumerable: true,
    configurable: true,
    get() {
      return this[source][field];
    },
    set(value) {
      this[source][field] = value;
    },
  };
}

const textFields = { domNode: forwardedField("domNode") };
const elementFields = {
  ...textFields,
  component: forwardedField("component"),
  boundListeners: forwardedField("boundListeners"),
};

function linkInput(copy, node) {
  Object.defineProperty(copy, source, { value: original(node) });
  Object.defineProperties(copy, copy.text != null ? textFields : elementFields);
}

function publish(draft) {
  if (draft.copies) {
    // A ref release can throw. Finish all releases before writing the
    // first provisional handle back to its public description.
    for (const { node } of draft.copies) if (node.domNode) preserve(draft.retired, node);
    for (const { node, copy, input } of draft.copies) {
      node.domNode = copy.domNode;
      if (node.text == null) {
        node.component = copy.component;
        node.boundListeners = copy.boundListeners;
      }
      if (input) linkInput(copy, node);
    }
    draft.adopted = true;
  }
}

function discard(draft) {
  // A caller may retry the same cached, previously unmounted tree.
  if (draft.adopted) {
    for (const { node, copy } of draft.copies) {
      if (node.domNode === copy.domNode && node.component === copy.component) clearHandles(node);
    }
  }
  for (const root of draft.roots) clearDraft(root);
}

function clearHandles(node) {
  node.domNode = null;
  if (node.text != null) return;
  if (node.component) node.component = null;
  if (node.boundListeners) node.boundListeners = null;
}

function clearDraft(node) {
  clearHandles(node);
  if (node.children) for (const child of node.children) clearDraft(child);
}

// Borrow one buffer at a time. Nested patches cannot see an outer
// patch's records and failed patches leave no reusable references.
const maxCachedNodes = 16_384;
let spare = null;
function retirements() {
  const list = spare || { slots: [], used: 0, displaced: null, released: null };
  spare = null;
  return list;
}

function capture(list, node) {
  const { slots, used } = list;
  slots[used] = node;
  slots[used + 1] = node.domNode;
  slots[used + 2] = node.component;
  list.used = used + 3;
}

function capturePair(list, before, after) {
  const { slots, used } = list;
  slots[used] = before;
  slots[used + 1] = after;
  slots[used + 2] = shiftedPair;
  list.used = used + 3;
}

// Forwarded aliases still share the same handle.
function handedOver(before, after) {
  return before.domNode === after.domNode && before.domNode && original(before) !== original(after);
}

// For aligned native children the two trees already contain both sides
// of the handover. Walk them only after a successful patch. Stop at
// shared inputs, new mounts, and components with their own lifecycle.
function releaseMatched(before, after, owner) {
  if (before === after || before.component || !handedOver(before, after)) return;
  clearHandles(before);
  if (before.context === owner) before.context = null;
  const left = before.children,
    right = after.children;
  if (!left || !right) return;
  const n = Math.min(left.length, right.length);
  for (let i = 0; i < n; i++) {
    const old = left[i],
      next = right[i];
    if (old === next) continue;
    // Text leaves have no listeners or descendants to visit.
    if (old.text == null) releaseMatched(old, next, owner);
    else if (handedOver(old, next)) {
      old.domNode = null;
      if (old.context === owner) old.context = null;
    }
  }
}

function release(list, owner, before, after) {
  if (before) releaseMatched(before, after, owner);
  list.displaced = null;
  list.released = null;
  const { slots, used } = list;
  for (let i = 0; i < used; i += 3) {
    const node = slots[i];
    if (slots[i + 2] === shiftedPair) {
      releaseMatched(node, slots[i + 1], owner);
      continue;
    }
    if (node.domNode !== slots[i + 1] || node.component !== slots[i + 2]) continue;
    clearHandles(node);
    // Forwarded children can return while the outer owner stays mounted.
    if (node.context === owner) node.context = null;
  }
  if (slots.length <= maxCachedNodes * 3 && (!spare || slots.length > spare.slots.length)) {
    slots.fill(null, 0, used);
    list.used = 0;
    spare = list;
  }
}

module.exports = {
  applyContext,
  prepareTree,
  publish,
  discard,
  retirements,
  capture,
  release,
  original,
  capturePair,
  preserve,
  previous,
  recover,
};
