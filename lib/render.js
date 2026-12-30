const updateProps = require("./update-props");
const SVG_TAGS = require("./svg-tags");
const updateRef = require("./update-ref");

function render(virtualNode, options, draft) {
  let domNode;
  if (virtualNode.text != null) {
    domNode = document.createTextNode(virtualNode.text);
  } else {
    const { tag, children, props, context } = virtualNode;

    if (context && context !== options?.listenerContext) {
      options = { refs: context.refs, listenerContext: context };
    }

    if (typeof tag === "function") {
      const component = new tag(props || {}, children);
      virtualNode.component = component;
      if (draft) draft.components.push(component);
      domNode = component.element;
      if (!domNode || typeof domNode.nodeType !== "number") {
        throw new TypeError(
          `${tag.name || "Etch component"} constructor must initialize a DOM element`,
        );
      }
      if (props?.ref && (options?.refs || typeof props.ref === "function"))
        updateRef.mount(component, props.ref, options?.refs, draft);
    } else {
      domNode = SVG_TAGS.has(tag)
        ? document.createElementNS("http://www.w3.org/2000/svg", tag)
        : document.createElement(tag);
      if (children?.length) addChildren(domNode, children, options, draft);
      if (props) updateProps(domNode, null, virtualNode, options, draft);
    }
  }
  virtualNode.domNode = domNode;
  return domNode;
}

function addChildren(parent, children, options, draft) {
  for (let i = 0; i < children.length; i++) {
    parent.appendChild(render(children[i], options, draft));
  }
}

// Keep a working view intact until its replacement has been constructed.
// Child components initialize their own refs normally. The enclosing
// tree's refs are published only after releasing the old ones.
function prepare(virtualNode, options, drafts) {
  const owner = virtualNode.context?.refs ?? options?.refs;
  // Siblings normally have the same ref owner. Share the bookkeeping
  // without merging across owner boundaries or reordering callbacks.
  let draft = drafts?.at(-1);
  if (!draft || draft.owner !== owner) {
    draft = { owner, roots: [], refs: [], components: [], unpublished: new Set(), published: 0 };
    drafts?.push(draft);
  }
  draft.roots.push(virtualNode);
  try {
    updateRef.prepare(owner, draft, () => render(virtualNode, options, draft));
  } catch (error) {
    discard(drafts ?? draft, error);
  }
  return draft;
}

function release(draft, failures) {
  for (let i = draft.published - 1; i >= 0; i--) {
    const { target, name, refs } = draft.refs[i];
    try {
      updateRef(target, name, null, refs);
    } catch (failure) {
      failures.push(failure);
    }
  }
  updateRef.prepare(draft.owner, draft, () => {
    for (let i = draft.components.length - 1; i >= 0; i--) {
      try {
        draft.components[i].destroy?.();
      } catch (failure) {
        failures.push(failure);
      }
    }
  });
  // A caller may retry the same cached, previously unmounted tree.
  for (const root of draft.roots) clearDraft(root);
}

function clearDraft(node) {
  node.domNode = null;
  if (node.text != null) return;
  node.component = null;
  node.boundListeners = null;
  if (node.children) for (const child of node.children) clearDraft(child);
}

function discard(draft, error) {
  const failures = [error];
  if (Array.isArray(draft)) {
    for (let i = draft.length - 1; i >= 0; i--) release(draft[i], failures);
  } else release(draft, failures);
  if (failures.length > 1)
    throw new AggregateError(failures, "Etch replacement and cleanup failed", { cause: error });
  throw error;
}

function publish(draft) {
  for (const { target, name, refs } of draft.refs) {
    draft.published++;
    updateRef(target, null, name, refs);
  }
}

module.exports = render;
module.exports.prepare = prepare;
module.exports.discard = discard;
module.exports.publish = publish;
