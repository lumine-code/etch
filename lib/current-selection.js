// The state belongs to one patch or an explicit group of prepared roots.
// Application callbacks and selection repairs invalidate it.
function currentSelection(node, options) {
  if (!node.isConnected) return;
  const doc = node.ownerDocument;
  const state = options.selectionState;
  if (state?.document === doc && !state.range) return;
  options.selectionState = null;
  const active = doc.activeElement?.localName;
  if (active === "input" || active === "textarea") return;
  const selection = doc.getSelection?.();
  // In Chromium, querying rangeCount with no selection can force layout.
  // Repeating that after every row move makes a table reorder quadratic.
  const count = selection?.rangeCount;
  if (count === 0) {
    options.selectionState = { document: doc, range: null };
    return;
  }
  if (count !== 1) return;
  return selection;
}

module.exports = currentSelection;

// For text edits only the node containing a range endpoint needs special
// handling. Reuse the live range, never a copy of its numeric offsets.
module.exports.forText = function forText(node, options) {
  if (!node.isConnected) return;
  const state = options.selectionState;
  if (state?.document === node.ownerDocument) return state;
  const selection = currentSelection(node, options);
  if (selection) {
    options.selectionState = {
      document: node.ownerDocument,
      range: selection.getRangeAt(0),
      selection,
    };
  }
  return options.selectionState;
};
