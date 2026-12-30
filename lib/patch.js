const mounts = require("./mount-state");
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
  // Keep selection state and retired handles local to this pass, even
  // if the caller reuses its options. A failed patch still needs the old
  // handles for a retry.
  const scope = {
    refs: options?.refs,
    listenerContext: options?.listenerContext,
    owner: options?.owner,
    selectionState: batch?.selectionState ?? null,
    probeLabels: null,
    retired: mounts.retirements(),
  };
  const matched = virtualNodesAreEqual(oldVirtualNode, newVirtualNode);
  let node;
  try {
    node = matched
      ? patchMatched(oldVirtualNode, newVirtualNode, scope)
      : replaceNode(oldVirtualNode, newVirtualNode, scope);
  } catch (error) {
    if (matched && scope.owner?.virtualNode === oldVirtualNode && scope.owner.refs === scope.refs)
      scope.owner.virtualNode = mounts.recover(scope.retired, oldVirtualNode, newVirtualNode);
    throw error;
  }
  mounts.release(
    scope.retired,
    options?.listenerContext,
    matched ? oldVirtualNode : null,
    newVirtualNode,
  );
  if (batch) batch.selectionState = scope.selectionState;
  return node;
}

function replaceNode(oldVirtualNode, newVirtualNode, options, parent, anchor) {
  options.selectionState = null;
  const draft = render.prepare(
    newVirtualNode,
    options,
    null,
    parent ?? oldVirtualNode.domNode?.parentNode,
  );
  oldVirtualNode = mounts.previous(options.retired, oldVirtualNode);
  const oldNode = currentDomNode(oldVirtualNode);
  const parentNode = parent ?? oldNode.parentNode;
  const nextSibling = oldNode.nextSibling;
  try {
    removeVirtualNode(oldVirtualNode, options, false);
    render.publish(draft);
  } catch (error) {
    try {
      render.discard(draft, error);
    } finally {
      if (
        oldNode.parentNode === parentNode &&
        (!options.owner || options.owner.refs === options.refs)
      )
        mounts.restoreNative(options.retired, oldVirtualNode, oldNode, options.refs);
    }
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

function patchMatched(oldVirtualNode, newVirtualNode, options, shifted = false) {
  if (options.retired.displaced) oldVirtualNode = mounts.previous(options.retired, oldVirtualNode);
  const oldNode = currentDomNode(oldVirtualNode);
  if (newVirtualNode === oldVirtualNode) return oldNode;
  // Forwarded inputs can have two descriptions sharing one set of handles.
  if (newVirtualNode.domNode) {
    if (mounts.original(oldVirtualNode) === mounts.original(newVirtualNode)) return oldNode;
    options.selectionState = null;
    mounts.preserve(options.retired, newVirtualNode);
  }
  if (oldVirtualNode.component) mounts.capture(options.retired, oldVirtualNode);
  else if (shifted) mounts.capturePair(options.retired, oldVirtualNode, newVirtualNode);
  if (newVirtualNode.text != null) return patchText(oldVirtualNode, newVirtualNode, options);
  let newNode = oldNode;
  const context = newVirtualNode.context;
  // Assign ownership while visiting a match, avoiding a separate pass
  // through every descendant of a freshly described tree.
  if (!context && options.owner) newVirtualNode.context = options.owner;
  else if (context && context !== options.listenerContext) {
    options.selectionState = null;
    options = {
      refs: context.refs,
      listenerContext: context,
      owner: context,
      selectionState: null,
      retired: options.retired,
    };
  }
  if (typeof newVirtualNode.tag === "function") {
    newNode = updateComponent(oldVirtualNode, newVirtualNode, options);
    if (newNode !== oldNode && oldNode.parentNode)
      oldNode.parentNode.replaceChild(newNode, oldNode);
    options.selectionState = null;
  } else {
    if (oldVirtualNode.children.length || newVirtualNode.children.length)
      patchElementChildren(oldNode, oldVirtualNode, newVirtualNode, options);
    if (oldVirtualNode.props || newVirtualNode.props)
      updateProps(oldNode, oldVirtualNode, newVirtualNode, options);
    if (
      options.selectionState &&
      (newVirtualNode.tag.includes("-") ||
        oldVirtualNode.props?.innerHTML !== newVirtualNode.props?.innerHTML)
    )
      options.selectionState = null;
  }
  newVirtualNode.domNode = newNode;
  return newNode;
}

function patchText(before, after, options) {
  const node = before.domNode;
  if (before.text !== after.text) {
    const text = String(after.text);
    if (typeof before.text === typeof after.text || String(before.text) !== text)
      updateText(node, text, options);
  }
  after.domNode = node;
  return node;
}

function patchElementChildren(parent, before, after, options) {
  const oldChildren = before.children;
  const newChildren = after.children;
  if (oldChildren.length === 1 && newChildren.length === 1) {
    const previous = oldChildren[0],
      next = newChildren[0];
    if (previous === next) return;
    if (previous.text != null && next.text != null && !next.domNode && !options.retired.displaced)
      patchText(previous, next, options);
    else if (virtualNodesAreEqual(previous, next)) patchMatched(previous, next, options);
    else replaceNode(previous, next, options, parent);
    return;
  }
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
        if (newChildren[0].domNode) mounts.preserve(options.retired, newChildren[0]);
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
    mounts.previous(options.retired, oldChildren[0]).domNode ===
      updateProps.textContentNode(parent, after)
  ) {
    // The following prop pass will update this same text node.
    mounts.capture(options.retired, mounts.previous(options.retired, oldChildren[0]));
    return;
  }
  updateChildren(parent, oldChildren, newChildren, options);
}

function updateComponent(oldVirtualNode, newVirtualNode, options) {
  const { component, props: oldProps } = oldVirtualNode;
  const { props: newProps, children: newChildren } = newVirtualNode;
  newVirtualNode.component = component;
  if (newVirtualNode.context && newChildren.length)
    for (const child of newChildren) mounts.applyContext(newVirtualNode.context, child);
  const refs = options && options.refs;
  if (refs)
    updateRef(
      component,
      oldProps?.ref,
      newProps?.ref,
      refs,
      oldVirtualNode.context?.refs,
      options.retired,
    );
  component.update(newProps || {}, newChildren);
  return component.element;
}

// insertBefore detaches a retained child, blurring any focused input inside it.
// Where atomic moves are unavailable, move the intervening siblings around that
// child instead. Refocusing it after removal would fire application handlers.
function moveChild(parent, node, before) {
  if (node.parentNode === parent && node.isConnected) {
    const active = node.getRootNode().activeElement;
    if (typeof parent.moveBefore === "function") {
      if (
        (active?.localName === "input" || active?.localName === "textarea") &&
        node.contains(active) &&
        plainSubtree(node)
      ) {
        return moveField(parent, node, before, active);
      }
      return parent.moveBefore(node, before);
    }
    if (node.contains(active)) {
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

// Chromium can scroll an input's caret into view during an atomic
// move, even with scroll anchoring disabled. Protect only an actual
// move of the active field. Moving its siblings instead can turn one
// list rotation into thousands of DOM mutations.
function moveField(parent, node, before, field) {
  const offsets = [];
  for (let box = field; box; box = box.parentElement ?? box.getRootNode().host) {
    offsets.push(box, box.scrollLeft, box.scrollTop);
  }
  parent.moveBefore(node, before);
  if (!field.isConnected || field.getRootNode().activeElement !== field) return;
  for (let i = 0; i < offsets.length; i += 3) {
    const box = offsets[i];
    if (box.scrollLeft !== offsets[i + 1]) box.scrollLeft = offsets[i + 1];
    if (box.scrollTop !== offsets[i + 2]) box.scrollTop = offsets[i + 2];
  }
}

function updateChildren(parent, oldChildren, newChildren, options) {
  let start = 0;
  let oldEnd = oldChildren.length;
  let newEnd = newChildren.length;
  // A virtualized list may return the same objects for entire blocks.
  // Skip these edges without reading their keys or preparing retirements.
  while (start < oldEnd && start < newEnd && oldChildren[start] === newChildren[start]) start++;
  while (start < oldEnd && start < newEnd && oldChildren[oldEnd - 1] === newChildren[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  if (start === oldEnd && start === newEnd) return;
  // A selection check can force layout. Amortize it across a long run
  // of labels, never just because a single control has a few children.
  if (oldEnd - start >= 32 && newEnd - start >= 32) options.probeLabels ??= true;
  if (oldEnd === newEnd && oldEnd - start > 1) {
    const first = newChildren[start].domNode;
    const last = newChildren[newEnd - 1].domNode;
    if (first && last && rotateCached(parent, oldChildren, newChildren, start, oldEnd, options))
      return;
    // A verified window accounts for every key. Try it before scanning
    // cached rows a second time for unkeyed inputs.
    if (
      (first || last) &&
      reconcileWindow(parent, oldChildren, newChildren, start, oldEnd, options)
    )
      return;
  }
  // Reserve cached unkeyed siblings before assigning any by position.
  // Otherwise [A, B] -> [B, A] overwrites B's handles during the first
  // patch, and the second patch writes into A's element again.
  if (start < oldEnd && start < newEnd && (oldEnd - start > 1 || newEnd - start > 1)) {
    for (let i = start; i < newEnd; i++) {
      const child = newChildren[i];
      if (child !== oldChildren[i] && child.domNode && getKey(child) == null) {
        reconcileMiddle(parent, oldChildren, newChildren, start, oldEnd, newEnd, options, true);
        return;
      }
    }
  }
  while (start < oldEnd && start < newEnd) {
    const previous = oldChildren[start],
      next = newChildren[start];
    if (previous !== next) {
      if (!virtualNodesAreEqual(previous, next)) break;
      patchMatched(previous, next, options);
    }
    start++;
  }
  while (start < oldEnd && start < newEnd) {
    const previous = oldChildren[oldEnd - 1],
      next = newChildren[newEnd - 1];
    if (previous !== next) {
      if (!virtualNodesAreEqual(previous, next)) break;
      patchMatched(previous, next, options, oldEnd !== newEnd);
    }
    oldEnd--;
    newEnd--;
  }
  if (start === newEnd) {
    if (start < oldEnd) options.selectionState = null;
    for (let i = start; i < oldEnd; i++) removeVirtualNode(oldChildren[i], options);
  } else if (start === oldEnd) {
    mountRange(parent, newChildren, start, newEnd, options);
  } else if (oldEnd === start + 1 && newEnd === start + 1) {
    replaceNode(oldChildren[start], newChildren[start], options, parent, newChildren[newEnd]);
  } else {
    if (
      oldEnd === newEnd &&
      !newChildren[start].domNode &&
      !newChildren[newEnd - 1].domNode &&
      reconcileWindow(parent, oldChildren, newChildren, start, oldEnd, options)
    )
      return;
    reconcileMiddle(parent, oldChildren, newChildren, start, oldEnd, newEnd, options);
  }
}

// A drag or rotation splits a cached run into two adjacent blocks, AB -> BA.
// Verify both blocks by identity before the first move. This also handles
// unkeyed inputs without building a key index or touching their props.
function rotateCached(parent, before, after, start, end, options) {
  const first = after[start];
  let pivot = end - 1;
  if (before[pivot] !== first) {
    pivot = start + 1;
    while (pivot < end && before[pivot] !== first) pivot++;
    if (pivot === end) return false;
  }
  const split = start + (end - pivot);
  if (after[split] !== before[start]) return false;
  for (let i = start; i < split; i++) if (after[i] !== before[pivot + i - start]) return false;
  for (let i = split; i < end; i++) if (after[i] !== before[start + i - split]) return false;

  moveRotation(parent, after, start, split, end, options);
  return true;
}

function moveRotation(parent, children, start, split, end, options) {
  // Keep the longer block. On a tie keep the earlier old positions, as
  // the general longest increasing subsequence algorithm does.
  if (split - start <= end - split) moveRows(parent, children, start, split, options);
  else moveRows(parent, children, split, end, options);
}

function moveRows(parent, children, start, end, options, positions) {
  const stable = positions && longestIncreasingSubsequence(positions);
  const saved = saveSelection(parent, options);
  let next = children[end];
  for (let i = end - start - 1; i >= 0; i--) {
    if (positions && !positions[i]) continue;
    const child = children[start + i];
    if (stable && stable.at(-1) === i) stable.pop();
    else {
      const node = currentDomNode(child);
      // Check before moving: a connected callback can remove its own element.
      if (options.selectionState && (child.component || !plainSubtree(node)))
        options.selectionState = null;
      moveChild(parent, node, next ? currentDomNode(next) : null);
    }
    next = child;
  }
  if (saved) restoreSelection(parent, saved);
}

// Construct all incoming siblings before retiring any outgoing row.
function prepareRows(parent, children, start, end, options, positions) {
  options.selectionState = null;
  const drafts = [];
  for (let i = start; i < end; i++) {
    if (!positions?.[i - start]) render.prepare(children[i], options, drafts, parent);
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
  const drafts = prepareRows(parent, children, start, end, options);
  publishRows(drafts, clear ? () => parent.replaceChildren() : null);
  insertChildren(parent, children, start, end, options);
}

function insertChildren(parent, children, start, end, options) {
  options.selectionState = null;
  for (let i = start; i < end; i++) {
    const child = children[i];
    const node = currentDomNode(child);
    child.domNode = node;
    // Rendering a sibling can synchronously replace a component's root.
    parent.insertBefore(node, end < children.length ? currentDomNode(children[end]) : null);
  }
}

// Match before moving. A sliding window can retain thousands of rows in
// order even if neither end matches. Keep the index local: keys can be
// objects that retain entire application models.
function reconcileMiddle(
  parent,
  oldChildren,
  newChildren,
  start,
  oldEnd,
  newEnd,
  options,
  matchIdentity = false,
) {
  const cached = matchIdentity ? new Map() : null;
  const keyed = new Map();
  let unkeyed;
  for (let i = newEnd - 1; i >= start; i--) {
    const child = newChildren[i];
    const key = getKey(child);
    if (key != null) keyed.set(key, i);
    else if (cached && child.domNode) cached.set(mounts.original(child), i);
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
    const index =
      key == null
        ? (cached?.get(mounts.original(child)) ?? unkeyed?.get(child.tag)?.pop())
        : keyed.get(key);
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
  const drafts = incomingCount
    ? prepareRows(parent, newChildren, start, newEnd, options, positions)
    : null;
  publishRows(drafts, () => {
    if (retired.length) options.selectionState = null;
    for (const child of retired) removeVirtualNode(child, options);
    for (let i = 0; i < positions.length; i++) {
      if (!positions[i]) continue;
      const previous = oldChildren[positions[i] - 1];
      const next = newChildren[start + i];
      if (previous !== next) patchMatched(previous, next, options, positions[i] - 1 !== start + i);
    }
  });
  if (drafts?.length) options.selectionState = null;
  if (reordered) moveRows(parent, newChildren, start, newEnd, options, positions);
  if (!incomingCount) return;
  // Mount new runs in document order, after the anchors have settled.
  for (let i = 0; i < positions.length; i++) {
    if (positions[i]) continue;
    const first = i;
    while (i < positions.length && !positions[i]) i++;
    insertChildren(parent, newChildren, start + first, start + i, options);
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

function reconcileWindow(parent, before, after, start, end, options) {
  const offset = windowOffset(before, after, start, end);
  if (!offset) return false;
  const count = Math.abs(offset);
  const out = offset > 0 ? start : end - count;
  const into = offset > 0 ? end - count : start;
  const first = offset > 0 ? start : start + count;
  const limit = offset > 0 ? end - count : end;

  // A slide replaces one edge. A rotation retains both blocks. Only
  // index the edges, and avoid a set altogether for a single row.
  const removed = getKey(before[out]);
  const added = getKey(after[into]);
  if (removed == null || added == null) return false;
  const rotation = removed === added;
  if (rotation && before[out].tag !== after[into].tag) return false;
  let edges;
  if (count > 1) {
    if (!virtualNodesAreEqual(before[limit - 1 + offset], after[limit - 1])) return false;
    edges = new Set([removed, added]);
    for (let i = 1; i < count; i++) {
      const retiring = getKey(before[out + i]);
      const arriving = getKey(after[into + i]);
      if (retiring == null || arriving == null) return false;
      if (rotation && (retiring !== arriving || before[out + i].tag !== after[into + i].tag))
        return false;
      edges.add(retiring);
      edges.add(arriving);
    }
    if (edges.size !== (rotation ? count : 2 * count)) return false;
  }

  for (let i = first; i < limit; i++) {
    const key = getKey(after[i]);
    if (key == null || (edges ? edges.has(key) : key === removed || key === added)) return false;
    const old = before[i + offset];
    if (old !== after[i] && (getKey(old) !== key || old.tag !== after[i].tag)) return false;
  }

  if (rotation) {
    // Apply updates in new sibling order before moving anything. A
    // component update can replace the DOM node used as the next anchor.
    for (let i = start; i < end; i++) {
      const old = before[i >= first && i < limit ? i + offset : out + i - into];
      if (old !== after[i]) patchMatched(old, after[i], options, true);
    }
    moveRotation(parent, after, start, offset > 0 ? limit : first, end, options);
    return true;
  }

  options.selectionState = null;
  const drafts = prepareRows(parent, after, into, into + count, options);
  publishRows(drafts, () => {
    for (let i = out; i < out + count; i++) removeVirtualNode(before[i], options);
    for (let i = first; i < limit; i++) {
      if (before[i + offset] !== after[i])
        patchMatched(before[i + offset], after[i], options, true);
    }
  });
  insertChildren(parent, after, into, into + count, options);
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
    let high = tails.length;
    // Ordered runs extend the existing sequence without a binary search.
    let low = high && positions[tails[high - 1]] < positions[i] ? high : 0;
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

function removeVirtualNode(virtualNode, options, removeDOMNode = true, refs = options.refs) {
  if (options.retired.displaced) virtualNode = mounts.previous(options.retired, virtualNode);
  const { props, children, component } = virtualNode;
  const domNode = currentDomNode(virtualNode);
  const ref = props && props.ref;
  mounts.capture(options.retired, virtualNode);
  if (virtualNode.context) refs = virtualNode.context.refs;
  if (component) {
    if (typeof ref === "function") updateRef.releaseCallback(component, ref, options.retired);
    else if (refs && ref && refs[ref] === component) delete refs[ref];
    if (component.destroy) component.destroy();
  } else {
    if (typeof ref === "function") updateRef.releaseCallback(domNode, ref, options.retired);
    else if (refs && ref && refs[ref] === domNode) delete refs[ref];
    if (children) {
      for (let i = 0; i < children.length; i++) {
        removeVirtualNode(children[i], options, false, refs);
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
