// A component can pass its input children through another component's
// initialize(). Even then their refs belong to the outer render.
const preparing = new WeakMap();

module.exports = function updateRef(domNode, oldRefName, newRefName, refs, oldRefs = refs) {
  if (newRefName !== oldRefName || oldRefs !== refs) {
    if (typeof oldRefName === "function" && preparing.get(oldRefs)?.unpublished.has(domNode))
      return false;
    if (typeof oldRefName === "function") oldRefName(null);
    else if (oldRefName && oldRefs[oldRefName] === domNode) delete oldRefs[oldRefName];
    if (typeof newRefName === "function") newRefName(domNode);
    else if (newRefName) refs[newRefName] = domNode;
    return typeof oldRefName === "function" || typeof newRefName === "function";
  }
  return false;
};

module.exports.mount = function mount(target, name, refs, draft) {
  const pending = draft ?? preparing.get(refs);
  if (pending) {
    pending.refs.push({ target, name, refs });
    if (typeof name === "function") pending.unpublished.add(target);
  } else if (typeof name === "function") name(target);
  else refs[name] = target;
};

module.exports.prepare = function prepare(refs, draft, build) {
  if (!refs) return build();
  const previous = preparing.get(refs);
  preparing.set(refs, draft);
  try {
    return build();
  } finally {
    if (previous) preparing.set(refs, previous);
    else preparing.delete(refs);
  }
};
