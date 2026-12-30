const currentSelection = require("./current-selection");
const render = require("./render");
const updateProps = require("./update-props");
const updateRef = require("./update-ref");
const updateText = require("./update-text");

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

function patch(oldVirtualNode, newVirtualNode, options, batch) {
  if (oldVirtualNode === newVirtualNode) return currentDomNode(oldVirtualNode);
  if (virtualNodesAreEqual(oldVirtualNode, newVirtualNode)) {
    // Keep selection state local to this pass, even if a caller reuses options.
    const scope = {
      refs: options?.refs,
      listenerContext: options?.listenerContext,
      emptySelectionDocument: batch?.emptySelectionDocument ?? null,
    };
    const node = patchMatched(oldVirtualNode, newVirtualNode, scope);
    if (batch) batch.emptySelectionDocument = scope.emptySelectionDocument;
    return node;
  }
  if (batch) batch.emptySelectionDocument = null;
  return replaceNode(oldVirtualNode, newVirtualNode, options);
}

function replaceNode(oldVirtualNode, newVirtualNode, options, parent, anchor) {
  // Rendering a reused vnode in advance would overwrite the very
  // component and DOM references needed to tear down its previous mount.
  const draft = hasMountedNode(newVirtualNode) ? null : render.prepare(newVirtualNode, options);
  const oldNode = currentDomNode(oldVirtualNode);
  const parentNode = parent ?? oldNode.parentNode;
  const nextSibling = oldNode.nextSibling;
  if (draft) {
    try {
      removeVirtualNode(oldVirtualNode, options?.refs, false);
      render.publish(draft);
    } catch (error) {
      render.discard(draft, error);
    }
  } else {
    removeVirtualNode(oldVirtualNode, options?.refs);
    render(newVirtualNode, options);
  }
  // A published component ref can immediately switch its own root.
  const node = currentDomNode(newVirtualNode);
  newVirtualNode.domNode = node;
  if (parentNode) {
    if (oldNode.parentNode === parentNode) parentNode.replaceChild(node, oldNode);
    else {
      // The old component's destroy() may have removed its own root.
      const before = anchor ? currentDomNode(anchor) : nextSibling;
      parentNode.insertBefore(node, before?.parentNode === parentNode ? before : null);
    }
  }
  return node;
}

function hasMountedNode(tree) {
  if (tree.domNode || tree.component) return true;
  return tree.children?.some(hasMountedNode) ?? false;
}

function patchMatched(oldVirtualNode, newVirtualNode, options) {
  const oldNode = currentDomNode(oldVirtualNode);
  if (newVirtualNode === oldVirtualNode) return oldNode;
  let newNode = oldNode;
  if (newVirtualNode.text != null) {
    if (oldVirtualNode.text !== newVirtualNode.text) {
      const text = String(newVirtualNode.text);
      if (
        typeof oldVirtualNode.text === typeof newVirtualNode.text ||
        String(oldVirtualNode.text) !== text
      )
        updateText(oldNode, text, options);
    }
  } else {
    const context = newVirtualNode.context;
    if (context && context !== options.listenerContext) {
      options.emptySelectionDocument = null;
      options = { refs: context.refs, listenerContext: context, emptySelectionDocument: null };
    }
    if (typeof newVirtualNode.tag === "function") {
      newNode = updateComponent(oldVirtualNode, newVirtualNode, options);
      if (newNode !== oldNode && oldNode.parentNode)
        oldNode.parentNode.replaceChild(newNode, oldNode);
      options.emptySelectionDocument = null;
    } else {
      if (oldVirtualNode.children.length || newVirtualNode.children.length)
        patchElementChildren(oldNode, oldVirtualNode, newVirtualNode, options);
      if (oldVirtualNode.props || newVirtualNode.props)
        updateProps(oldNode, oldVirtualNode, newVirtualNode, options);
      if (
        options.emptySelectionDocument &&
        (newVirtualNode.tag.includes("-") ||
          oldVirtualNode.props?.innerHTML !== newVirtualNode.props?.innerHTML)
      )
        options.emptySelectionDocument = null;
    }
  }
  newVirtualNode.domNode = newNode;
  return newNode;
}

function patchElementChildren(parent, before, after, options) {
  const oldChildren = before.children;
  const newChildren = after.children;
  if (
    !oldChildren.length &&
    (before.props?.innerHTML != null || before.props?.textContent != null)
  ) {
    // A plain label can switch representations without detaching its Text
    // node or disturbing a live range. Markup still needs a clean mount.
    if (
      newChildren.length === 1 &&
      newChildren[0].text != null &&
      after.props?.innerHTML == null &&
      after.props?.textContent == null
    ) {
      const text = updateProps.textContentNode(parent, before);
      if (text) {
        newChildren[0].domNode = text;
        updateText(text, String(newChildren[0].text), options);
        return;
      }
    }
    mountRange(parent, newChildren, 0, newChildren.length, options, true);
    return;
  } else if (
    !newChildren.length &&
    oldChildren.length === 1 &&
    oldChildren[0].text != null &&
    after.props?.textContent != null &&
    oldChildren[0].domNode === updateProps.textContentNode(parent, after)
  ) {
    // The following prop pass will update this same text node.
    return;
  }
  updateChildren(parent, oldChildren, newChildren, options);
}

function updateComponent(oldVirtualNode, newVirtualNode, options) {
  const { component, props: oldProps } = oldVirtualNode;
  const { props: newProps, children: newChildren } = newVirtualNode;
  newVirtualNode.component = component;
  const refs = options && options.refs;
  if (refs) updateRef(component, oldProps?.ref, newProps?.ref, refs, oldVirtualNode.context?.refs);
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

function updateChildren(parent, oldChildren, newChildren, options) {
  let start = 0;
  let oldEnd = oldChildren.length;
  let newEnd = newChildren.length;
  while (
    start < oldEnd &&
    start < newEnd &&
    virtualNodesAreEqual(oldChildren[start], newChildren[start])
  ) {
    patchMatched(oldChildren[start], newChildren[start], options);
    start++;
  }
  while (
    start < oldEnd &&
    start < newEnd &&
    virtualNodesAreEqual(oldChildren[oldEnd - 1], newChildren[newEnd - 1])
  ) {
    patchMatched(oldChildren[--oldEnd], newChildren[--newEnd], options);
  }
  if (start === newEnd) {
    if (start < oldEnd) options.emptySelectionDocument = null;
    for (let i = start; i < oldEnd; i++) removeVirtualNode(oldChildren[i], options?.refs);
  } else if (start === oldEnd) {
    mountRange(parent, newChildren, start, newEnd, options);
  } else if (oldEnd === start + 1 && newEnd === start + 1) {
    options.emptySelectionDocument = null;
    replaceNode(oldChildren[start], newChildren[start], options, parent, newChildren[newEnd]);
  } else {
    reconcileMiddle(parent, oldChildren, newChildren, start, oldEnd, newEnd, options);
  }
}

// Prepare every fresh incoming sibling before committing the structural
// change. An already mounted vnode can still point into the old tree, so
// keep the normal teardown order for a run containing such nodes.
function prepareRows(children, start, end, options, positions) {
  let incoming = false;
  for (let i = start; i < end; i++) {
    if (positions?.[i - start]) continue;
    if (hasMountedNode(children[i])) return null;
    incoming = true;
  }
  if (!incoming) return null;
  options.emptySelectionDocument = null;
  const drafts = [];
  for (let i = start; i < end; i++) {
    if (!positions?.[i - start]) render.prepare(children[i], options, drafts);
  }
  return drafts;
}

function publishRows(drafts, commit) {
  if (!drafts) return commit?.();
  try {
    commit?.();
    for (const draft of drafts) render.publish(draft);
  } catch (error) {
    render.discard(drafts, error);
  }
}

function mountRange(parent, children, start, end, options, clear = false) {
  const drafts = prepareRows(children, start, end, options);
  publishRows(drafts, clear ? () => parent.replaceChildren() : null);
  insertChildren(parent, children, start, end, options, drafts);
}

function insertChildren(parent, children, start, end, options, prepared) {
  options.emptySelectionDocument = null;
  for (let i = start; i < end; i++) {
    const child = children[i];
    if (!prepared) render(child, options);
    const node = currentDomNode(child);
    child.domNode = node;
    // Rendering a sibling can synchronously replace a component's root.
    parent.insertBefore(node, end < children.length ? currentDomNode(children[end]) : null);
  }
}

// Match before moving. A sliding window can retain thousands of rows in
// order even if neither end matches. Keep the index local: keys can be
// objects that retain entire application models.
function reconcileMiddle(parent, oldChildren, newChildren, start, oldEnd, newEnd, options) {
  if (oldEnd === newEnd && slideWindow(parent, oldChildren, newChildren, start, oldEnd, options))
    return;
  const keyed = new Map();
  let unkeyed;
  for (let i = newEnd - 1; i >= start; i--) {
    const child = newChildren[i];
    const key = getKey(child);
    if (key != null) keyed.set(key, i);
    else {
      unkeyed ??= new Map();
      const matches = unkeyed.get(child.tag);
      if (matches) matches.push(i);
      else unkeyed.set(child.tag, [i]);
    }
  }

  // Zero denotes a new child, otherwise store the one-based old position.
  const positions = new Uint32Array(newEnd - start);
  const retired = [];
  let last = start - 1;
  let reordered = false;
  for (let i = start; i < oldEnd; i++) {
    const child = oldChildren[i];
    const key = getKey(child);
    const index = key == null ? unkeyed?.get(child.tag)?.pop() : keyed.get(key);
    if (
      index === undefined ||
      positions[index - start] ||
      !virtualNodesAreEqual(child, newChildren[index])
    ) {
      retired.push(child);
      continue;
    }
    positions[index - start] = i + 1;
    if (index < last) reordered = true;
    last = index;
  }

  const incomingCount = newEnd - oldEnd + retired.length;
  const drafts = incomingCount ? prepareRows(newChildren, start, newEnd, options, positions) : null;
  publishRows(drafts, () => {
    if (retired.length) options.emptySelectionDocument = null;
    for (const child of retired) removeVirtualNode(child, options.refs);
    for (let i = 0; i < positions.length; i++) {
      if (positions[i])
        patchMatched(oldChildren[positions[i] - 1], newChildren[start + i], options);
    }
  });
  if (drafts?.length) options.emptySelectionDocument = null;
  if (reordered) {
    const stable = longestIncreasingSubsequence(positions);
    const saved = saveSelection(parent, options);
    let next = newChildren[newEnd];
    for (let i = positions.length - 1; i >= 0; i--) {
      if (!positions[i]) continue;
      const child = newChildren[start + i];
      if (stable.at(-1) === i) stable.pop();
      else {
        const node = currentDomNode(child);
        // Check before moving: a connected callback can remove its own element.
        if (options.emptySelectionDocument && (child.component || !plainSubtree(node)))
          options.emptySelectionDocument = null;
        moveChild(parent, node, next ? currentDomNode(next) : null);
      }
      next = child;
    }
    if (saved) restoreSelection(parent, saved);
  }
  if (!incomingCount) return;
  // Mount new runs in document order, after the anchors have settled.
  for (let i = 0; i < positions.length; i++) {
    if (positions[i]) continue;
    const first = i;
    while (i < positions.length && !positions[i]) i++;
    insertChildren(parent, newChildren, start + first, start + i, options, drafts);
  }
}

// A viewport can advance by a whole block. Probe a bounded distance for
// the overlap so unrelated lists still go straight to keyed matching.
function windowOffset(before, after, start, end) {
  const firstOld = getKey(before[start]);
  const firstNew = getKey(after[start]);
  if (firstOld == null || firstNew == null || firstOld === firstNew) return 0;
  const max = Math.min(64, Math.floor((end - start) / 2));
  for (let distance = 1; distance <= max; distance++) {
    if (getKey(before[start + distance]) === firstNew) return distance;
    if (getKey(after[start + distance]) === firstOld) return -distance;
  }
  return 0;
}

function slideWindow(parent, before, after, start, end, options) {
  const offset = windowOffset(before, after, start, end);
  if (!offset) return false;
  const count = Math.abs(offset);
  const out = offset > 0 ? start : end - count;
  const into = offset > 0 ? end - count : start;
  const first = offset > 0 ? start : start + count;
  const limit = offset > 0 ? end - count : end;

  // A rotation must move the shared edge, never destroy and recreate it.
  // Only index the two edges. The one-row path needs no set at all.
  const removed = getKey(before[out]);
  const added = getKey(after[into]);
  if (removed == null || added == null || removed === added) return false;
  let edges;
  if (count > 1) {
    if (!virtualNodesAreEqual(before[limit - 1 + offset], after[limit - 1])) return false;
    edges = new Set([removed, added]);
    for (let i = 1; i < count; i++) {
      const retiring = getKey(before[out + i]);
      const arriving = getKey(after[into + i]);
      if (retiring == null || arriving == null) return false;
      edges.add(retiring);
      edges.add(arriving);
    }
    if (edges.size !== 2 * count) return false;
  }

  for (let i = first; i < limit; i++) {
    const key = getKey(after[i]);
    if (key == null || (edges ? edges.has(key) : key === removed || key === added)) return false;
    const old = before[i + offset];
    if (old !== after[i] && (getKey(old) !== key || old.tag !== after[i].tag)) return false;
  }

  options.emptySelectionDocument = null;
  const drafts = prepareRows(after, into, into + count, options);
  publishRows(drafts, () => {
    for (let i = out; i < out + count; i++) removeVirtualNode(before[i], options.refs);
    for (let i = first; i < limit; i++) {
      if (before[i + offset] !== after[i]) patchMatched(before[i + offset], after[i], options);
    }
  });
  insertChildren(parent, after, into, into + count, options, drafts);
  return true;
}

// A custom element's move callback can select text in another row. Check
// the actual descendants (including raw HTML) before reusing a miss. Keep
// the check bounded even when a row contains an entire document.
function plainSubtree(root) {
  if (root.nodeType !== 1) return true;
  const maxElements = 32;
  let node = root;
  let walker;
  for (let i = 0; i < maxElements; i++) {
    if (node.localName.includes("-") || node.hasAttribute("is") || node.shadowRoot) return false;
    if (!walker) {
      if (!root.firstElementChild) return true;
      walker = root.ownerDocument.createTreeWalker(root, 1 /* NodeFilter.SHOW_ELEMENT */);
    }
    node = walker.nextNode();
    if (!node) return true;
  }
  return false;
}

// Chromium preserves focus with moveBefore, but moves text selection endpoints
// out of the moved subtree. Snapshot once per reorder, never on a scroll that
// only inserts/removes rows. Form controls manage their own selection.
function saveSelection(parent, options) {
  const selection = currentSelection(parent, options);
  if (!selection) return;
  const { anchorNode, focusNode } = selection;
  if (
    anchorNode === parent ||
    focusNode === parent ||
    (!parent.contains(anchorNode) && !parent.contains(focusNode))
  )
    return;
  const { anchorOffset, focusOffset } = selection;
  return {
    selection,
    range: selection.getRangeAt(0),
    anchorNode,
    anchorOffset,
    focusNode,
    focusOffset,
  };
}

function restoreSelection(parent, saved) {
  const { selection, range, anchorNode, anchorOffset, focusNode, focusOffset } = saved;
  // A move callback can select something else. Only repair the original
  // live range when the browser displaced an endpoint to the list itself.
  if (
    selection.rangeCount !== 1 ||
    selection.getRangeAt(0) !== range ||
    (selection.anchorNode !== parent && selection.focusNode !== parent) ||
    !validEndpoint(anchorNode, anchorOffset) ||
    !validEndpoint(focusNode, focusOffset)
  )
    return;
  selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
}

// A custom element's move callback may shorten or replace its text.
function validEndpoint(node, offset) {
  return node.isConnected && offset <= (node.nodeType === 3 ? node.length : node.childNodes.length);
}

// The longest increasing subsequence is the largest set of siblings that
// can stay put. Only a genuine reorder needs this O(n log n) pass.
function longestIncreasingSubsequence(positions) {
  const tails = [];
  const previous = new Uint32Array(positions.length);
  for (let i = 0; i < positions.length; i++) {
    if (!positions[i]) continue;
    let low = 0,
      high = tails.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (positions[tails[mid]] < positions[i]) low = mid + 1;
      else high = mid;
    }
    if (low) previous[i] = tails[low - 1];
    tails[low] = i;
  }
  for (let i = tails.length - 1; i > 0; i--) tails[i - 1] = previous[tails[i]];
  return tails;
}

function removeVirtualNode(virtualNode, refs, removeDOMNode = true) {
  const { props, children, component } = virtualNode;
  const domNode = currentDomNode(virtualNode);
  const ref = props && props.ref;
  if (virtualNode.context) refs = virtualNode.context.refs;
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

module.exports = patch;
module.exports.canPatch = virtualNodesAreEqual;
