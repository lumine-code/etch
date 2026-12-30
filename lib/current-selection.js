// Only an empty result can cross roots in a group. A run of labels can
// also track a live range within one root, until the next callback.
module.exports = function currentSelection(node, options) {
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
};
