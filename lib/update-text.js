const currentSelection = require("./current-selection");

// Replacing the complete value resets live ranges even when only a progress
// counter or the end of a log changed. Edit the existing Text node,
// using the same UTF-16 offsets as CharacterData and Range.
module.exports = function updateText(node, text, options) {
  const previous = node.data;
  if (text === previous) return;
  if (!previous || !text || (previous[0] !== text[0] && previous.at(-1) !== text.at(-1))) {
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
    insertText(node, 0, text.slice(0, -previous.length), options);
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
    insertText(node, start, text.slice(start, nextEnd), options);
    return;
  }
  // replaceData moves a range starting exactly at the untouched suffix
  // to the start of the replacement. Insert before deleting so the native
  // range follows the suffix, without a synchronous Selection/layout read.
  // When this pass has already established that the selection is empty,
  // a single replacement is sufficient even immediately before a suffix.
  if (
    end < previous.length &&
    nextEnd > start &&
    (!options?.emptySelectionDocument || options.emptySelectionDocument !== node.ownerDocument)
  ) {
    node.insertData(start, text.slice(start, nextEnd));
    node.deleteData(nextEnd, end - start);
  } else node.replaceData(start, end - start, text.slice(start, nextEnd));
};

// Native insertion keeps a range start at the insertion offset. If the
// selected text begins there, advance that endpoint past the new prefix.
// Leave carets and selections spanning the edit to the browser.
function insertText(node, offset, addition, options) {
  const selection = currentSelection(node, options);
  const range = selection?.getRangeAt(0);
  const shift =
    range && range.startContainer === node && range.startOffset === offset && !range.collapsed;
  const forward = shift && selection.anchorNode === node && selection.anchorOffset === offset;
  node.insertData(offset, addition);
  if (!shift) return;
  const start = offset + addition.length;
  if (forward) selection.setBaseAndExtent(node, start, range.endContainer, range.endOffset);
  else selection.setBaseAndExtent(range.endContainer, range.endOffset, node, start);
}
