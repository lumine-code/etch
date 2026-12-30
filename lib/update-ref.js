module.exports = function updateRef(domNode, oldRefName, newRefName, refs, oldRefs = refs) {
  if (newRefName !== oldRefName || oldRefs !== refs) {
    if (typeof oldRefName === "function") oldRefName(null);
    else if (oldRefName && oldRefs[oldRefName] === domNode) delete oldRefs[oldRefName];
    if (typeof newRefName === "function") newRefName(domNode);
    else if (newRefName) refs[newRefName] = domNode;
    return typeof oldRefName === "function" || typeof newRefName === "function";
  }
  return false;
};
