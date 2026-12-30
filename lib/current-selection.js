// Never retain a selection or a document beyond the current patch. Only an
// empty result can be reused, and callbacks invalidate that result.
module.exports = function currentSelection(node, options) {
  if (!node.isConnected) return;
  const doc = node.ownerDocument;
  if (options.emptySelectionDocument === doc) return;
  const active = doc.activeElement?.localName;
  if (active === "input" || active === "textarea") return;
  const selection = doc.getSelection?.();
  // In Chromium, querying rangeCount with no selection can force layout.
  // Repeating that after every row move makes a table reorder quadratic.
  const count = selection?.rangeCount;
  if (count === 0) {
    options.emptySelectionDocument = doc;
    return;
  }
  if (count !== 1) return;
  return selection;
};
