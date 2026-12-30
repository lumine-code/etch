const currentSelection = require("./current-selection");

// Replacing the complete value resets live ranges even when only a progress
// counter or the end of a log changed. Edit the existing Text node,
// using the same UTF-16 offsets as CharacterData and Range.
module.exports = function updateText(node, text, options) {
  const previous = node.data;
  if (text === previous) return;
  if (!previous || !text) {
    node.data = text;
    return;
  }

  // Streaming output usually grows at the end. Use the native string
  // comparison instead of walking the entire history in JavaScript.
  if (text.length > previous.length && text.slice(0, previous.length) === previous) {
    node.appendData(text.slice(previous.length));
    return;
  }
  if (text.length < previous.length && previous.slice(0, text.length) === text) {
    node.deleteData(text.length, previous.length - text.length);
    return;
  }
  // Prefer a whole prefix over an ambiguous shared first character,
  // for example when "answer" becomes "a: answer".
  if (text.length > previous.length && text.slice(-previous.length) === previous) {
    insertText(node, 0, text.slice(0, -previous.length), insertionSelection(node, options));
    return;
  }
  if (text.length < previous.length && previous.slice(-text.length) === text) {
    node.deleteData(0, previous.length - text.length);
    return;
  }

  let start = 0;
  const limit = Math.min(previous.length, text.length);
  // Use native comparisons for long unchanged runs. Only scan the last
  // partial block a code unit at a time.
  const block = 4096;
  while (
    start + block <= limit &&
    text.slice(start, start + block) === previous.slice(start, start + block)
  )
    start += block;
  while (start < limit && previous.charCodeAt(start) === text.charCodeAt(start)) start++;
  let end = previous.length;
  let nextEnd = text.length;
  while (
    end - start >= block &&
    nextEnd - start >= block &&
    text.slice(nextEnd - block, nextEnd) === previous.slice(end - block, end)
  ) {
    end -= block;
    nextEnd -= block;
  }
  while (
    end > start &&
    nextEnd > start &&
    previous.charCodeAt(end - 1) === text.charCodeAt(nextEnd - 1)
  ) {
    end--;
    nextEnd--;
  }
  if (end === start) {
    insertText(node, start, text.slice(start, nextEnd), insertionSelection(node, options));
    return;
  }

  const suffix = end < previous.length;
  const possibleMiddle = end - start >= 4 && nextEnd - start >= 4;
  if ((!suffix || nextEnd === start) && !possibleMiddle) {
    node.replaceData(start, end - start, text.slice(start, nextEnd));
    return;
  }
  // Only edits touching a selection endpoint need the extra writes.
  // Don't sample single labels: an empty check can force layout between
  // independent updates. Reuse an empty result within a list or group.
  if (options?.probeLabels) {
    // At most one speculative read per root. A callback can invalidate
    // the result on every row, so never re-arm this during the patch.
    options.probeLabels = false;
    currentSelection.forText(node, options);
  }
  const state = options?.selectionState;
  const protect =
    !state ||
    state.document !== node.ownerDocument ||
    state.range?.startContainer === node ||
    state.range?.endContainer === node;
  if (
    protect &&
    possibleMiddle &&
    editAroundLabel(node, previous, text, start, end, nextEnd, options)
  )
    return;
  replaceText(node, start, end, text.slice(start, nextEnd), suffix && protect);
};

function replaceText(node, start, end, addition, keepSuffix) {
  // replaceData moves a range starting exactly at the untouched suffix
  // to the start of the replacement. Insert before deleting so the native
  // range follows the suffix, without a synchronous Selection/layout read.
  if (keepSuffix && addition) {
    node.insertData(start, addition);
    node.deleteData(start + addition.length, end - start);
  } else node.replaceData(start, end - start, addition);
}

// Two changing counters can surround the selected part of a label. Look
// for one unambiguous run inside the changed interval. Use a fixed-size
// sample so even an unrelated large replacement takes linear time.
function editAroundLabel(node, previous, text, start, end, nextEnd, options) {
  const before = previous.slice(start, end);
  const after = text.slice(start, nextEnd);
  const size = Math.min(4, before.length - 2, after.length - 2);
  let left = Math.floor((before.length - size) / 2);
  const sample = before.slice(left, left + size);
  let nextLeft = after.indexOf(sample);
  if (
    nextLeft < 0 ||
    before.indexOf(sample) !== left ||
    before.indexOf(sample, left + 1) >= 0 ||
    after.indexOf(sample, nextLeft + 1) >= 0
  )
    return false;
  let right = left + size;
  let nextRight = nextLeft + size;
  while (left && nextLeft && before[left - 1] === after[nextLeft - 1]) {
    left--;
    nextLeft--;
  }
  while (right < before.length && nextRight < after.length && before[right] === after[nextRight]) {
    right++;
    nextRight++;
  }
  // Read before either write. Editing right to left keeps the offsets of
  // the second edit valid even when the counters change width.
  const insertRight = right === before.length && end < previous.length;
  const selection = left === 0 || insertRight ? insertionSelection(node, options) : null;
  const tail = after.slice(nextRight);
  if (insertRight) insertText(node, end, tail, selection);
  else replaceText(node, start + right, end, tail, end < previous.length);
  if (left === 0) insertText(node, start, after.slice(0, nextLeft), selection);
  else replaceText(node, start, start + left, after.slice(0, nextLeft), true);
  return true;
}

function insertionSelection(node, options) {
  const state = currentSelection.forText(node, options);
  if (state?.range?.startContainer !== node) return;
  // setBaseAndExtent may replace the range. Recheck on the next edit.
  options.selectionState = null;
  return state.selection;
}

// Native insertion keeps a range start at the insertion offset. If the
// selected text begins there, advance that endpoint past the new prefix.
// Leave carets and selections spanning the edit to the browser.
function insertText(node, offset, addition, selection) {
  const range = selection?.rangeCount === 1 ? selection.getRangeAt(0) : null;
  const shift =
    range && range.startContainer === node && range.startOffset === offset && !range.collapsed;
  const forward = shift && selection.anchorNode === node && selection.anchorOffset === offset;
  node.insertData(offset, addition);
  if (!shift) return;
  const start = offset + addition.length;
  if (forward) selection.setBaseAndExtent(node, start, range.endContainer, range.endOffset);
  else selection.setBaseAndExtent(range.endContainer, range.endOffset, node, start);
}
