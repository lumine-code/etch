const render = require("./render");
const updateProps = require("./update-props");
const updateRef = require("./update-ref");

// A component may update itself between two patches of the tree that contains
// it — a scheduled self-update, or an update driven by another copy of etch
// across a package boundary — and such an update can swap the component's root
// element. The enclosing tree's `domNode` then points at a node that is no
// longer in the DOM, so every read of an old virtual node's DOM node resolves
// through the component, which always knows its current element.
function currentDomNode(virtualNode) {
  const component = virtualNode.component;
  return component ? component.element : virtualNode.domNode;
}

function patch(oldVirtualNode, newVirtualNode, options) {
  const oldNode = currentDomNode(oldVirtualNode);

  if (newVirtualNode === oldVirtualNode) return oldNode;

  if (virtualNodesAreEqual(oldVirtualNode, newVirtualNode)) {
    let newNode;
    if (newVirtualNode.text != null) {
      if (oldVirtualNode.text !== newVirtualNode.text) {
        oldNode.nodeValue = newVirtualNode.text;
      }
      newNode = oldNode;
    } else {
      if (typeof newVirtualNode.tag === "function") {
        newNode = updateComponent(oldVirtualNode, newVirtualNode, options);
      } else {
        updateChildren(oldNode, oldVirtualNode.children, newVirtualNode.children, options);
        updateProps(oldNode, oldVirtualNode, newVirtualNode, options);
        newNode = oldNode;
      }
    }
    newVirtualNode.domNode = newNode;
    if (newNode !== oldNode && oldNode.parentNode) {
      oldNode.parentNode.replaceChild(newNode, oldNode);
    }
    return newNode;
  } else {
    const parentNode = oldNode.parentNode;
    const nextSibling = oldNode.nextSibling;
    removeVirtualNode(oldVirtualNode, options && options.refs);
    const newNode = render(newVirtualNode, options);
    if (parentNode) parentNode.insertBefore(newNode, nextSibling);
    newVirtualNode.domNode = newNode;
    return newNode;
  }
}

function updateComponent(oldVirtualNode, newVirtualNode, options) {
  const { component, props: oldProps } = oldVirtualNode;
  let { props: newProps, children: newChildren } = newVirtualNode;
  newVirtualNode.component = component;
  const refs = options && options.refs;
  if (refs) updateRef(component, oldProps && oldProps.ref, newProps && newProps.ref, refs);
  component.update(newProps || {}, newChildren);
  return component.element;
}

// insertBefore detaches a retained child, blurring any focused input inside it.
// Where atomic moves are unavailable, move the intervening siblings around that
// child instead. Refocusing it after removal would fire application handlers.
function moveChild(parent, node, before) {
  if (node.parentNode === parent && node.isConnected) {
    if (typeof parent.moveBefore === "function") return parent.moveBefore(node, before);
    if (node.contains(node.getRootNode().activeElement)) {
      const forward =
        before === null ||
        (node.compareDocumentPosition(before) & node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      const anchor = forward ? node : node.nextSibling;
      const end = forward ? before : node;
      let sibling = forward ? node.nextSibling : before;
      while (sibling !== end) {
        const next = sibling.nextSibling;
        parent.insertBefore(sibling, anchor);
        sibling = next;
      }
      return;
    }
  }
  parent.insertBefore(node, before);
}

let mapPool = [new Map(), new Map(), new Map(), new Map()];

function updateChildren(parentElement, oldChildren, newChildren, options) {
  var oldStartIndex = 0;
  var oldEndIndex = oldChildren.length - 1;
  var oldStartChild = oldChildren[0];
  var oldEndChild = oldChildren[oldEndIndex];

  var newStartIndex = 0;
  var newEndIndex = newChildren.length - 1;
  var newStartChild = newChildren[0];
  var newEndChild = newChildren[newEndIndex];

  var oldIndicesByKey;

  while (oldStartIndex <= oldEndIndex && newStartIndex <= newEndIndex) {
    if (!oldStartChild) {
      oldStartChild = oldChildren[++oldStartIndex];
    } else if (!oldEndChild) {
      oldEndChild = oldChildren[--oldEndIndex];
    } else if (virtualNodesAreEqual(oldStartChild, newStartChild)) {
      patch(oldStartChild, newStartChild, options);
      oldStartChild = oldChildren[++oldStartIndex];
      newStartChild = newChildren[++newStartIndex];
    } else if (virtualNodesAreEqual(oldEndChild, newEndChild)) {
      patch(oldEndChild, newEndChild, options);
      oldEndChild = oldChildren[--oldEndIndex];
      newEndChild = newChildren[--newEndIndex];
    } else if (virtualNodesAreEqual(oldStartChild, newEndChild)) {
      // Use the node returned by patch: a child component may have swapped its
      // root element, leaving the old virtual node's domNode stale. Reference
      // nodes resolve through currentDomNode for the same reason.
      moveChild(
        parentElement,
        patch(oldStartChild, newEndChild, options),
        currentDomNode(oldEndChild).nextSibling,
      );
      oldStartChild = oldChildren[++oldStartIndex];
      newEndChild = newChildren[--newEndIndex];
    } else if (virtualNodesAreEqual(oldEndChild, newStartChild)) {
      moveChild(
        parentElement,
        patch(oldEndChild, newStartChild, options),
        currentDomNode(oldStartChild),
      );
      oldEndChild = oldChildren[--oldEndIndex];
      newStartChild = newChildren[++newStartIndex];
    } else {
      if (!oldIndicesByKey) {
        if (mapPool.length > 0) {
          oldIndicesByKey = mapPool.pop();
          oldIndicesByKey.clear();
        } else {
          oldIndicesByKey = new Map();
        }
        mapOldKeysToIndices(oldIndicesByKey, oldChildren, oldStartIndex, oldEndIndex);
      }

      var oldIndex = oldIndicesByKey.get(getKey(newStartChild));
      // Repeated keys cannot claim an already consumed child a second time.
      var oldChildToMove =
        oldIndex >= oldStartIndex && oldIndex <= oldEndIndex && oldChildren[oldIndex];
      if (!oldChildToMove) {
        parentElement.insertBefore(render(newStartChild, options), currentDomNode(oldStartChild));
        newStartChild = newChildren[++newStartIndex];
      } else {
        // Use the node returned by patch: when the matched child has the same
        // key but a different tag (or a component swapped its root element),
        // patch replaces the DOM node and the old virtual node's domNode is a
        // stale reference to the removed node.
        var nodeToMove = patch(oldChildToMove, newStartChild, options);
        if (oldIndex === oldStartIndex) {
          // The matched child is the start child itself, with a different tag:
          // patch already replaced it in place, and moving it before the node
          // it just displaced would use a removed node as the reference.
          // Advancing retires the old virtual node from the diff instead.
          oldStartChild = oldChildren[++oldStartIndex];
        } else {
          oldChildren[oldIndex] = undefined;
          moveChild(parentElement, nodeToMove, currentDomNode(oldStartChild));
        }
        newStartChild = newChildren[++newStartIndex];
      }
    }
  }

  if (oldStartIndex > oldEndIndex) {
    var subsequentElement = newChildren[newEndIndex + 1]
      ? newChildren[newEndIndex + 1].domNode
      : null;
    for (let i = newStartIndex; i <= newEndIndex; i++) {
      parentElement.insertBefore(render(newChildren[i], options), subsequentElement);
    }
  } else if (newStartIndex > newEndIndex) {
    for (let i = oldStartIndex; i <= oldEndIndex; i++) {
      var child = oldChildren[i];
      if (child) removeVirtualNode(child, options && options.refs);
    }
  }

  if (oldIndicesByKey) mapPool.push(oldIndicesByKey);
}

function removeVirtualNode(virtualNode, refs, removeDOMNode = true) {
  const { props, children, component } = virtualNode;
  const domNode = currentDomNode(virtualNode);
  const ref = props && props.ref;
  if (component) {
    if (typeof ref === "function") ref(null);
    else if (refs && ref && refs[ref] === component) delete refs[ref];
    if (component.destroy) component.destroy();
  } else {
    if (typeof ref === "function") ref(null);
    else if (refs && ref && refs[ref] === domNode) delete refs[ref];
    if (children) {
      for (let i = 0; i < children.length; i++) {
        removeVirtualNode(children[i], refs, false);
      }
    }
  }

  if (removeDOMNode) domNode.remove();
}

function virtualNodesAreEqual(oldVirtualNode, newVirtualNode) {
  return (
    getKey(oldVirtualNode) === getKey(newVirtualNode) && oldVirtualNode.tag === newVirtualNode.tag
  );
}

function getKey(virtualNode) {
  return virtualNode.props ? virtualNode.props.key : undefined;
}

function mapOldKeysToIndices(oldIndicesByKey, children, startIndex, endIndex) {
  for (let i = startIndex; i <= endIndex; i++) {
    const key = getKey(children[i]);
    if (key != null) oldIndicesByKey.set(key, i);
  }
  return oldIndicesByKey;
}

module.exports = patch;
