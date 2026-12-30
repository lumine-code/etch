const mounts = require("./mount-state");
const updateProps = require("./update-props");
const SVG_TAGS = require("./svg-tags");
const updateRef = require("./update-ref");
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

// HTML integration points end the inherited SVG namespace. A nested
// <svg> can start it again, including inside a foreignObject.
function svgChildren(tag) {
  return tag !== "foreignObject" && tag !== "title" && tag !== "desc";
}

function render(virtualNode, options, draft, doc = document, inSvg = false) {
  let domNode;
  if (virtualNode.text != null) {
    domNode = doc.createTextNode(virtualNode.text);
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
      if (props?.ref && (options?.refs || typeof props.ref === "function")) {
        // A throwing ref still owns a target that teardown must release.
        virtualNode.domNode = domNode;
        updateRef.mount(component, props.ref, options?.refs, draft);
      }
    } else {
      const svg = inSvg || SVG_TAGS.has(tag);
      domNode = svg ? doc.createElementNS(SVG_NAMESPACE, tag) : doc.createElement(tag);
      if (children?.length) {
        const childSvg = svg && svgChildren(tag);
        for (const child of children)
          domNode.appendChild(render(child, options, draft, doc, childSvg));
      }
      if (props) updateProps(domNode, null, virtualNode, options, draft);
    }
  }
  virtualNode.domNode = domNode;
  return domNode;
}

// Keep a working view intact until its replacement has been constructed.
// Child components initialize their own refs normally. The enclosing
// tree's refs are published only after releasing the old ones.
function prepare(virtualNode, options, drafts, parent) {
  const owner = virtualNode.context?.refs ?? options?.refs;
  // Siblings normally have the same ref owner. Share the bookkeeping
  // without merging across owner boundaries or reordering callbacks.
  let draft = drafts?.at(-1);
  if (!draft || draft.owner !== owner) {
    draft = {
      owner,
      creator: options?.owner,
      roots: [],
      refs: [],
      components: [],
      unpublished: new Set(),
      published: 0,
      copies: null,
      retired: options?.retired,
    };
    drafts?.push(draft);
  }
  try {
    const root = mounts.prepareTree(virtualNode, draft, options?.owner);
    draft.roots.push(root);
    const inSvg = parent?.namespaceURI === SVG_NAMESPACE && svgChildren(parent.localName);
    updateRef.prepare(owner, draft, () =>
      render(root, options, draft, parent?.ownerDocument, inSvg),
    );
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
  mounts.discard(draft);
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
  mounts.publish(draft);
  for (const { target, name, refs } of draft.refs) {
    draft.published++;
    updateRef(target, null, name, refs);
  }
}

module.exports = render;
module.exports.prepare = prepare;
module.exports.discard = discard;
module.exports.publish = publish;
