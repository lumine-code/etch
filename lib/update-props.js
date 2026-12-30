const EVENT_LISTENER_PROPS = require("./event-listener-props");
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const SVG_ATTRIBUTE_TRANSLATIONS = require("./svg-attribute-translations");
const EMPTY = "";

const updateRef = require("./update-ref");
const updateText = require("./update-text");
const boundByOwner = new WeakMap();
const ownerKey = Symbol("listenerContext");

module.exports = function (domNode, oldVirtualNode, newVirtualNode, options, draft) {
  const oldProps = oldVirtualNode && oldVirtualNode.props;
  const newProps = newVirtualNode.props;

  updateProps(domNode, oldProps, newProps, newVirtualNode, options);
  if (!oldVirtualNode && options?.refs && newProps?.ref) {
    newVirtualNode.domNode = domNode;
    updateRef.mount(domNode, newProps.ref, options.refs, draft);
  } else if (options?.refs && (oldProps?.ref || newProps?.ref)) {
    const calledRef = updateRef(
      domNode,
      oldProps?.ref,
      newProps?.ref,
      options.refs,
      oldVirtualNode?.context?.refs,
      options.retired,
    );
    if (calledRef && oldVirtualNode) options.selectionState = null;
  }
  if (oldProps?.on || newProps?.on)
    updateEventListeners(domNode, oldVirtualNode, newVirtualNode, options?.listenerContext);
};

function handledSeparately(name) {
  // dom normalizes class to className, including for SVG.
  return (
    name === "ref" ||
    name === "on" ||
    name === "class" ||
    (name.startsWith("on") && name in EVENT_LISTENER_PROPS)
  );
}

function updateProps(domNode, oldProps, newProps, virtualNode, options) {
  const { tag } = virtualNode;
  if (oldProps) {
    for (const name in oldProps) {
      if (newProps && name in newProps) continue;
      if (handledSeparately(name)) continue;
      if (name === "dataset") updateNestedProps(domNode.dataset, oldProps.dataset, null, false);
      else if (name === "attributes") updateAttributes(domNode, oldProps.attributes, null);
      else if (name === "style" && typeof oldProps.style !== "string")
        updateNestedProps(domNode.style, oldProps.style, null, true);
      else clearProperty(domNode, virtualNode, name);
    }
  }

  for (const name in newProps) {
    if (handledSeparately(name)) continue;
    const oldValue = oldProps?.[name];
    const value = newProps[name];
    if (tag === "input" && (name === "checked" || name === "indeterminate") && value != null) {
      // Clicking an input can change both properties independently of
      // the last rendered model. Avoid disturbing an unchanged control.
      const state = Boolean(value);
      if (domNode[name] !== state) domNode[name] = state;
      continue;
    }
    if (
      name === "value" &&
      value != null &&
      (tag === "input" || tag === "select" || tag === "textarea")
    ) {
      // The user can edit a controlled field between patches. Compare with
      // its live string value, even when the model supplies a number.
      const text = String(value);
      const previous = domNode.value;
      if (previous !== text) updateValue(domNode, previous, text);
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
    } else if (name === "textContent") {
      const child = oldProps?.innerHTML == null && textContentNode(domNode, virtualNode, value);
      if (child) updateText(child, String(value), options);
      else domNode.textContent = value;
    } else if (name !== "innerHTML" && domNode.namespaceURI === SVG_NAMESPACE) {
      domNode.setAttribute(SVG_ATTRIBUTE_TRANSLATIONS.get(name) || name, value);
    } else domNode[name] = value;
  }
}

// Assigning value collapses a focused field's selection at the end.
// Follow an untouched prefix or suffix, including a backwards selection.
// Leave overlapping replacements and unsupported input types to the host.
function updateValue(field, previous, text) {
  if (
    !previous ||
    !text ||
    field.getRootNode().activeElement !== field ||
    field.selectionStart == null
  ) {
    field.value = text;
    return;
  }
  const { selectionStart: start, selectionEnd: end, selectionDirection: direction } = field;
  field.value = text;
  // The native setter may normalize line endings or strip newlines.
  const next = field.value;
  if (field.getRootNode().activeElement !== field || !next) return;
  let shift;
  if (end > 0 && next.startsWith(previous.slice(0, end))) shift = 0;
  else if (start < previous.length && next.endsWith(previous.slice(start)))
    shift = next.length - previous.length;
  else if (end === 0 && next[0] === previous[0]) shift = 0;
  else return;
  if (start + shift !== next.length || start !== end)
    field.setSelectionRange(start + shift, end + shift, direction);
}

// Preserve custom setters and native empty or mixed-child behavior.
function textContentNode(element, tree, value = tree.props?.textContent) {
  if (
    (typeof value !== "string" && typeof value !== "number") ||
    value === "" ||
    tree.props.innerHTML != null ||
    tree.children.length ||
    tree.tag.includes("-") ||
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
    if (virtualNode.props?.[other] != null) return;
    domNode[name] = EMPTY;
    return;
  }
  if (domNode.namespaceURI === SVG_NAMESPACE) {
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

// Dataset and attribute setters serialize these primitives to the same
// string. Never stringify objects here: a conversion can run user code.
function sameAttribute(a, b) {
  if (a === b) return true;
  if (typeof a === "string")
    return (typeof b === "boolean" || typeof b === "number") && a === String(b);
  return (
    typeof b === "string" && (typeof a === "boolean" || typeof a === "number") && String(a) === b
  );
}

function updateNestedProps(domProps, oldProps, newProps, isStyleObject) {
  if (oldProps) {
    for (const name in oldProps) {
      if (!includesKey(newProps, name)) {
        if (isStyleObject) {
          if (name.startsWith("--")) domProps.removeProperty(name);
          else domProps[name] = EMPTY;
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
      if (newValue === oldValue || (!isStyleObject && sameAttribute(oldValue, newValue))) continue;
      if (isStyleObject && name.startsWith("--")) domProps.setProperty(name, newValue ?? EMPTY);
      else domProps[name] = newValue;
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
      if (!sameAttribute(oldValue, newValue)) {
        domNode.setAttribute(name, newValue);
      }
    }
  }
}

// A row method can serve thousands of native elements. Share only the
// binding, never the registration, so browser event order stays intact.
function bindListener(listener, owner) {
  if (typeof listener !== "function") return listener;
  if (
    (typeof owner !== "object" && typeof owner !== "function") ||
    listener.bind !== Function.prototype.bind
  )
    return listener.bind(owner);
  let functions = boundByOwner.get(owner);
  if (!functions) {
    functions = new WeakMap();
    boundByOwner.set(owner, functions);
  }
  let bound = functions.get(listener);
  if (!bound) {
    bound = listener.bind(owner);
    functions.set(listener, bound);
  }
  return bound;
}

function updateEventListeners(domNode, oldVirtualNode, newVirtualNode, listenerContext) {
  const oldListeners = oldVirtualNode?.props?.on;
  const newListeners = newVirtualNode.props?.on;
  const bound = oldVirtualNode?.boundListeners;
  const sameOwner = bound?.[ownerKey] === listenerContext;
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
    try {
      const attached = listenerContext ? bindListener(listener, listenerContext) : listener;
      domNode.addEventListener(name, attached);
      if (listenerContext) (bindings ??= Object.create(null))[name] = attached;
    } catch (error) {
      // Only earlier entries were installed. A failed initialization can
      // still expose this node through a ref, and a patch can be retried.
      for (const added in newListeners) {
        if (added === name) break;
        if (sameOwner && newListeners[added] === oldListeners?.[added]) continue;
        const handler = bindings?.[added] ?? newListeners[added];
        if (handler) domNode.removeEventListener(added, handler);
      }
      for (const removed in oldListeners) {
        if (sameOwner && oldListeners[removed] === newListeners?.[removed]) continue;
        const handler = bound?.[removed] ?? oldListeners[removed];
        if (handler) domNode.addEventListener(removed, handler);
      }
      // Teardown must not attempt to remove the rejected listener.
      newVirtualNode.boundListeners = Object.create(null);
      throw error;
    }
  }
  if (!changed) newVirtualNode.boundListeners = bound;
  else {
    if (bound && sameOwner) {
      for (const name in newListeners) {
        if (bound[name] && newListeners[name] === oldListeners[name])
          (bindings ??= Object.create(null))[name] = bound[name];
      }
    }
    if (bindings) bindings[ownerKey] = listenerContext;
    newVirtualNode.boundListeners = bindings || null;
  }
}
