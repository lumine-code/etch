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
  Object.defineProperty(copy, source, { value: node[source] ?? node });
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
  node.component = null;
  node.boundListeners = null;
}

function clearDraft(node) {
  clearHandles(node);
  if (node.children) for (const child of node.children) clearDraft(child);
}

// Snapshot only the handles, without allocating an object for every
// evicted text node. The same vnode may be mounted again inside a ref.
function capture(retired, node) {
  retired.push(node, node.domNode, node.component);
}

// Virtual nodes can outlive a viewport by thousands of rows. Release the
// detached DOM and instance only if this is still the exact old mount.
function release(retired, owner) {
  for (let i = 0; i < retired.length; i += 3) {
    const node = retired[i];
    if (node.domNode !== retired[i + 1] || node.component !== retired[i + 2]) continue;
    clearHandles(node);
    // A wrapper may show a forwarded child again without rerendering
    // the outer owner. Its refs and handlers must still belong there.
    if (node.context === owner) node.context = null;
  }
}

module.exports = { prepareTree, publish, discard, capture, release };
