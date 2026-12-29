const EVENT_LISTENER_PROPS = require("./event-listener-props");
const SVG_TAGS = require("./svg-tags");
const SVG_ATTRIBUTE_TRANSLATIONS = require("./svg-attribute-translations");
const EMPTY = "";

const updateRef = require("./update-ref");

module.exports = function (domNode, oldVirtualNode, newVirtualNode, options) {
  const oldProps = oldVirtualNode && oldVirtualNode.props;
  const newProps = newVirtualNode.props;

  let refs, listenerContext;
  if (options) {
    refs = options.refs;
    listenerContext = options.listenerContext;
  }
  updateProps(domNode, oldVirtualNode, oldProps, newVirtualNode, newProps);
  if (refs) updateRef(domNode, oldProps && oldProps.ref, newProps && newProps.ref, refs);
  updateEventListeners(domNode, oldVirtualNode, newVirtualNode, listenerContext);
};

// Using var to avoid "Unsupported phi use of variable" deoptimization in Chrome 56
function updateProps(domNode, oldVirtualNode, oldProps, newVirtualNode, newProps) {
  if (oldProps) {
    for (const name in oldProps) {
      if (name === "ref" || name === "on") continue;
      if (name in EVENT_LISTENER_PROPS) continue;
      // `class` is normalized to `className` by `dom`; assigning it on an HTML
      // element would only create a useless expando property. SVG elements
      // still need it, as their class is applied via setAttribute.
      if (name === "class" && oldVirtualNode && !SVG_TAGS.has(oldVirtualNode.tag)) continue;
      if (!newProps || !(name in newProps)) {
        if (name === "dataset") {
          updateNestedProps(domNode.dataset, oldProps.dataset, null, false);
        } else if (name === "attributes") {
          // Removing the map must clear its keys on the retained element
          // without touching attributes owned by other code.
          updateAttributes(domNode, oldProps.attributes, null);
        } else if (name !== "innerHTML" && oldVirtualNode && SVG_TAGS.has(oldVirtualNode.tag)) {
          domNode.removeAttribute(SVG_ATTRIBUTE_TRANSLATIONS.get(name) || name);
        } else {
          // Clear property for objects that don't support deletion (e.g. style
          // or className). If we used null instead of an empty string, the DOM
          // could sometimes stringify the value and mistakenly assign 'null'.
          domNode[name] = EMPTY;
          delete domNode[name];
        }
      }
    }
  }

  if (newProps) {
    for (const name in newProps) {
      if (name === "ref" || name === "on") continue;
      if (name in EVENT_LISTENER_PROPS) continue;
      if (name === "class" && newVirtualNode && !SVG_TAGS.has(newVirtualNode.tag)) continue;
      var oldValue = oldProps && oldProps[name];
      var newValue = newProps[name];
      if (name === "dataset") {
        updateNestedProps(domNode.dataset, oldValue, newValue, false);
      } else if (name === "style" && typeof newValue !== "string") {
        if (typeof oldValue === "string") {
          domNode.style = "";
          oldValue = null;
        }
        updateNestedProps(domNode.style, oldValue, newValue, true);
      } else if (name === "attributes") {
        updateAttributes(domNode, oldValue, newValue);
      } else if (newValue == null) {
        // Assigning null or undefined to a DOM property stringifies it (e.g.
        // className would become "null"); treat it as a removal instead.
        if (name !== "innerHTML" && newVirtualNode && SVG_TAGS.has(newVirtualNode.tag)) {
          domNode.removeAttribute(SVG_ATTRIBUTE_TRANSLATIONS.get(name) || name);
        } else if (oldValue != null) {
          domNode[name] = EMPTY;
          delete domNode[name];
        }
      } else if (
        name === "value" &&
        newVirtualNode &&
        (newVirtualNode.tag === "input" ||
          newVirtualNode.tag === "select" ||
          newVirtualNode.tag === "textarea")
      ) {
        // Compare against the live DOM rather than the previous virtual node:
        // user interaction changes the value without a prop change, and a
        // controlled component must be able to revert it. Skipping the write
        // when the DOM already matches preserves the cursor position, which
        // every assignment resets.
        if (domNode.value !== newValue) {
          domNode.value = newValue;
        }
      } else {
        if (newValue !== oldValue) {
          if (name !== "innerHTML" && newVirtualNode && SVG_TAGS.has(newVirtualNode.tag)) {
            domNode.setAttribute(SVG_ATTRIBUTE_TRANSLATIONS.get(name) || name, newValue);
          } else {
            domNode[name] = newValue;
          }
        }
      }
    }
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
  const oldListeners = oldVirtualNode && oldVirtualNode.props && oldVirtualNode.props.on;
  const newListeners = newVirtualNode.props && newVirtualNode.props.on;

  for (const eventName in oldListeners) {
    if (!(newListeners && eventName in newListeners)) {
      let listenerToRemove;
      if (
        oldVirtualNode &&
        oldVirtualNode.boundListeners &&
        oldVirtualNode.boundListeners[eventName]
      ) {
        listenerToRemove = oldVirtualNode.boundListeners[eventName];
      } else {
        listenerToRemove = oldListeners[eventName];
      }
      domNode.removeEventListener(eventName, listenerToRemove);
    }
  }

  for (const eventName in newListeners) {
    const oldListener = oldListeners && oldListeners[eventName];
    const newListener = newListeners[eventName];

    if (newListener === oldListener) {
      // The listener attached to the DOM node may be a bound copy of an
      // earlier listener. Carry it forward on the new virtual node so a later
      // replacement or removal can unregister the function actually attached.
      if (
        oldVirtualNode &&
        oldVirtualNode.boundListeners &&
        oldVirtualNode.boundListeners[eventName]
      ) {
        if (!newVirtualNode.boundListeners) newVirtualNode.boundListeners = {};
        newVirtualNode.boundListeners[eventName] = oldVirtualNode.boundListeners[eventName];
      }
    } else {
      if (oldListener) {
        let listenerToRemove;
        if (
          oldVirtualNode &&
          oldVirtualNode.boundListeners &&
          oldVirtualNode.boundListeners[eventName]
        ) {
          listenerToRemove = oldVirtualNode.boundListeners[eventName];
        } else {
          listenerToRemove = oldListener;
        }
        domNode.removeEventListener(eventName, listenerToRemove);
      }
      if (newListener) {
        let listenerToAdd;
        if (listenerContext) {
          listenerToAdd = newListener.bind(listenerContext);
          if (!newVirtualNode.boundListeners) newVirtualNode.boundListeners = {};
          newVirtualNode.boundListeners[eventName] = listenerToAdd;
        } else {
          listenerToAdd = newListener;
        }
        domNode.addEventListener(eventName, listenerToAdd);
      }
    }
  }
}
