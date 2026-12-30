// A component can pass its input children through another component's
// initialize(). Even then their refs belong to the outer render.
const preparing = new WeakMap();

function assignRef(refs, name, target) {
  // Keep the public refs object a plain object, even for this legacy
  // accessor on Object.prototype.
  if (name === "__proto__") {
    Object.defineProperty(refs, name, {
      value: target,
      writable: true,
      configurable: true,
      enumerable: true,
    });
  } else refs[name] = target;
}

// A cached input can be published under a new parent before the old
// parent is visited. Release its callback exactly once, before rebinding.
function releaseCallback(target, ref, retired) {
  if (retired) {
    const released = (retired.released ??= new Set());
    if (released.has(target)) return;
    released.add(target);
  }
  ref(null);
}

module.exports = function updateRef(
  domNode,
  oldRefName,
  newRefName,
  refs,
  oldRefs = refs,
  retired,
) {
  if (newRefName !== oldRefName || oldRefs !== refs) {
    if (typeof oldRefName === "function" && preparing.get(oldRefs)?.unpublished.has(domNode))
      return false;
    if (typeof oldRefName === "function") releaseCallback(domNode, oldRefName, retired);
    else if (oldRefName && oldRefs[oldRefName] === domNode) delete oldRefs[oldRefName];
    if (typeof newRefName === "function") newRefName(domNode);
    else if (newRefName) assignRef(refs, newRefName, domNode);
    return typeof oldRefName === "function" || typeof newRefName === "function";
  }
  return false;
};
module.exports.releaseCallback = releaseCallback;

module.exports.mount = function mount(target, name, refs, draft) {
  const pending = draft ?? preparing.get(refs);
  if (pending) {
    pending.refs.push({ target, name, refs });
    if (typeof name === "function") pending.unpublished.add(target);
  } else if (typeof name === "function") name(target);
  else assignRef(refs, name, target);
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
