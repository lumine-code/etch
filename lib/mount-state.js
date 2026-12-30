// Only copy branches carrying a previous mount. Rendering them directly
// would overwrite the handles needed by the old tree's refs and destroy().
// A component may forward its children through another render, so isolate
// its inputs before invoking the constructor.
function prepareTree(node, draft, input = false) {
  let children = node.children;
  if (children) {
    for (let i = 0; i < children.length; i++) {
      const child = prepareTree(children[i], draft, input || typeof node.tag === "function");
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

function original(node) {
  return node[source] ?? node;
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
  const list = spare || { slots: [], used: 0 };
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

function release(list, owner) {
  const { slots, used } = list;
  for (let i = 0; i < used; i += 3) {
    const node = slots[i];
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

module.exports = { prepareTree, publish, discard, retirements, capture, release, original };
