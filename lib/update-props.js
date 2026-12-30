const EVENT_LISTENER_PROPS = require("./event-listener-props");
const SVG_TAGS = require("./svg-tags");
const SVG_ATTRIBUTE_TRANSLATIONS = require("./svg-attribute-translations");
const EMPTY = "";

const updateRef = require("./update-ref");
const updateText = require("./update-text");

module.exports = function (domNode, oldVirtualNode, newVirtualNode, options) {
  const oldProps = oldVirtualNode && oldVirtualNode.props;
  const newProps = newVirtualNode.props;

  updateProps(domNode, oldProps, newProps, newVirtualNode, options);
  if (options?.refs && (oldProps?.ref || newProps?.ref)) {
    const calledRef = updateRef(
      domNode,
      oldProps?.ref,
      newProps?.ref,
      options.refs,
      oldVirtualNode?.context?.refs,
    );
    if (calledRef && oldVirtualNode) options.emptySelectionDocument = null;
  }
  if (oldProps?.on || newProps?.on)
    updateEventListeners(domNode, oldVirtualNode, newVirtualNode, options?.listenerContext);
};

function updateProps(domNode, oldProps, newProps, virtualNode, options) {
  const { tag } = virtualNode;
  if (oldProps) {
    for (const name in oldProps) {
      if (newProps && name in newProps) continue;
      if (name === "ref" || name === "on" || name === "class" || name in EVENT_LISTENER_PROPS)
        continue;
      if (name === "dataset") updateNestedProps(domNode.dataset, oldProps.dataset, null, false);
      else if (name === "attributes") updateAttributes(domNode, oldProps.attributes, null);
      else clearProperty(domNode, virtualNode, name);
    }
  }

  for (const name in newProps) {
    // dom normalizes class to className, including for SVG.
    if (name === "ref" || name === "on" || name === "class" || name in EVENT_LISTENER_PROPS)
      continue;
    const oldValue = oldProps?.[name];
    const value = newProps[name];
    if (
      name === "value" &&
      value != null &&
      (tag === "input" || tag === "select" || tag === "textarea")
    ) {
      // The user can edit a controlled field between patches. Compare with
      // its live string value, even when the model supplies a number.
      const text = String(value);
      if (domNode.value !== text) domNode.value = text;
      continue;
    }
    if (value === oldValue) continue;
    if (name === "dataset") updateNestedProps(domNode.dataset, oldValue, value, false);
    else if (name === "attributes") updateAttributes(domNode, oldValue, value);
    else if (name === "style" && typeof value !== "string") {
      if (typeof oldValue === "string") domNode.style = "";
      updateNestedProps(domNode.style, typeof oldValue === "string" ? null : oldValue, value, true);
    } else if (value == null) {
      if (oldValue != null) clearProperty(domNode, virtualNode, name);
    } else if (name !== "innerHTML" && SVG_TAGS.has(tag)) {
      domNode.setAttribute(SVG_ATTRIBUTE_TRANSLATIONS.get(name) || name, value);
    } else if (name === "textContent") {
      const child = oldProps?.innerHTML == null && textContentNode(domNode, virtualNode, value);
      if (child) updateText(child, String(value), options);
      else domNode.textContent = value;
    } else domNode[name] = value;
  }
}

// Preserve custom setters and native empty or mixed-child behavior.
function textContentNode(element, tree, value = tree.props?.textContent) {
  if (
    (typeof value !== "string" && typeof value !== "number") ||
    value === "" ||
    tree.props.innerHTML != null ||
    tree.children.length ||
    tree.tag.includes("-") ||
    SVG_TAGS.has(tree.tag) ||
    element.localName === "script" ||
    element.localName === "style"
  )
    return null;
  const child = element.firstChild;
  return child?.nodeType === 3 && !child.nextSibling ? child : null;
}

module.exports.textContentNode = textContentNode;

function clearProperty(domNode, virtualNode, name) {
  if (name === "innerHTML" || name === "textContent") {
    if (virtualNode.children.length) return;
    // Both native setters own the same content. A null or omitted old prop
    // must not erase the other setter's result, regardless of prop order.
    const other = name === "innerHTML" ? "textContent" : "innerHTML";
    if (!SVG_TAGS.has(virtualNode.tag) && virtualNode.props?.[other] != null) return;
  }
  if (name !== "innerHTML" && SVG_TAGS.has(virtualNode.tag)) {
    domNode.removeAttribute(SVG_ATTRIBUTE_TRANSLATIONS.get(name) || name);
  } else {
    // Native setters can stringify null and cannot always be deleted.
    domNode[name] = EMPTY;
    delete domNode[name];
  }
}

// Match the keys visited by the assignment pass. An inherited non-enumerable
// constructor or toString does not take ownership of an old DOM attribute.
function includesKey(props, name) {
  for (let owner = props; owner; owner = Object.getPrototypeOf(owner)) {
    if (Object.prototype.propertyIsEnumerable.call(owner, name)) return true;
    if (!(name in owner) || Object.hasOwn(owner, name)) return false;
  }
  return false;
}

function updateNestedProps(domProps, oldProps, newProps, isStyleObject) {
  if (oldProps) {
    for (const name in oldProps) {
      if (!includesKey(newProps, name)) {
        if (isStyleObject) {
          domProps[name] = EMPTY;
        } else {
          delete domProps[name];
        }
      }
    }
  }

  if (newProps) {
    for (const name in newProps) {
      const oldValue = oldProps && oldProps[name];
      const newValue = newProps[name];
      if (newValue !== oldValue) {
        domProps[name] = newValue;
      }
    }
  }
}

function updateAttributes(domNode, oldAttributes, newAttributes) {
  if (oldAttributes) {
    for (const name in oldAttributes) {
      if (!includesKey(newAttributes, name)) {
        domNode.removeAttribute(name);
      }
    }
  }

  if (newAttributes) {
    for (const name in newAttributes) {
      const oldValue = oldAttributes && oldAttributes[name];
      const newValue = newAttributes[name];
      if (newValue !== oldValue) {
        domNode.setAttribute(name, newValue);
      }
    }
  }
}

function updateEventListeners(domNode, oldVirtualNode, newVirtualNode, listenerContext) {
  const oldListeners = oldVirtualNode?.props?.on;
  const newListeners = newVirtualNode.props?.on;
  const bound = oldVirtualNode?.boundListeners;
  const sameOwner = oldVirtualNode?.context === newVirtualNode.context;
  let changed = !sameOwner;
  for (const name in oldListeners) {
    if (sameOwner && oldListeners[name] === newListeners?.[name]) continue;
    changed = true;
    const attached = bound?.[name] || oldListeners[name];
    if (attached) domNode.removeEventListener(name, attached);
  }

  // Reuse the entire binding table on stable patches. Copy only if the
  // listener set changes, retaining the exact functions attached to the DOM.
  let bindings;
  for (const name in newListeners) {
    const listener = newListeners[name];
    if (!listener || (sameOwner && listener === oldListeners?.[name])) continue;
    changed = true;
    let attached = listener;
    if (listenerContext) {
      attached = listener.bind(listenerContext);
      (bindings ??= Object.create(null))[name] = attached;
    }
    domNode.addEventListener(name, attached);
  }
  if (!changed) newVirtualNode.boundListeners = bound;
  else {
    if (bound && sameOwner) {
      for (const name in newListeners) {
        if (bound[name] && newListeners[name] === oldListeners[name])
          (bindings ??= Object.create(null))[name] = bound[name];
      }
    }
    newVirtualNode.boundListeners = bindings || null;
  }
}
