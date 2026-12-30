const mounts = require("./mount-state");
const render = require("./render");
const updateRef = require("./update-ref");

const instances = new WeakMap();
const retiringElements = [];

// A queued task holds a mount, not the component. Reinitialization always
// creates a new mount so an old callback cannot claim its successor's work.
class Mount {
  constructor(component, initialized) {
    this.component = component;
    this.initialized = initialized;
    this.pendingUpdate = null;
    this.pendingDestroy = null;
    this.read = null;
    this.revision = 0;
    this.updating = false;
    this.repeat = false;
    instances.set(component, this);
  }

  get active() {
    return this.component !== null && !this.pendingDestroy;
  }

  retire() {
    this.component = null;
    this.pendingUpdate = null;
    this.pendingDestroy = null;
    this.read = null;
  }
}

// An update requested before initialization still fails at write time.
function mountFor(component) {
  return instances.get(component) ?? new Mount(component, false);
}

function isValidVirtualNode(virtualNode) {
  return virtualNode != null && virtualNode !== false;
}

function renderTree(component) {
  const tree = component.render();
  if (isValidVirtualNode(tree) && !Array.isArray(tree)) return tree;
  const name = component.constructor?.name;
  const problem = Array.isArray(tree)
    ? "render() must return a single element, not a fragment"
    : "invalid falsy value " + tree + " returned from render()";
  throw new Error(problem + (name ? " in " + name : ""));
}

function checkMounted(component) {
  const valid = isValidVirtualNode(component.virtualNode);
  if (valid && component.element != null) return;
  const name = component.constructor ? component.constructor.name + " instance" : component;
  const missing = valid ? "DOM element" : "valid virtualNode";
  throw new Error(
    `${name} is not associated with a ${missing}. Perhaps this component was never initialized?`,
  );
}

function initialize(component) {
  if (typeof component.update !== "function") {
    throw new Error("Etch components must implement `update(props, children)`.");
  }
  instances.get(component)?.retire();
  const mount = new Mount(component, true);
  let tree;
  try {
    const next = renderTree(component);
    if (!mount.component) return;
    mounts.applyContext(component, next);
    component.refs = {};
    tree = next;
    component.virtualNode = tree;
    const element = render(tree, { refs: component.refs, listenerContext: component });
    if (mount.component) component.element = element;
  } catch (error) {
    if (!mount.component) throw error;
    const failures = [error];
    teardown(mount, tree, tree?.domNode, false, failures);
    throwFailures(failures, "Etch initialization and cleanup failed", { cause: error });
  }
}

function destroySync(component, removeNode = true) {
  const mount = mountFor(component);
  if (!mount.component) return;
  const failures = [];
  teardown(mount, component.virtualNode, component.element, removeNode, failures);
  throwFailures(failures, "Etch component cleanup failed");
}

function teardown(mount, tree, element, removeNode, failures) {
  const component = mount.component;
  mount.retire();
  // A child or ref callback can initialize this same instance again.
  // Snapshot the retiring targets before calling any application code.
  const children = [];
  const refs = [];
  const retired = mounts.retirements();

  const remove =
    removeNode && element && !retiringElements.some((root) => root?.contains?.(element));
  retiringElements.push(element);
  try {
    collectTeardown(tree, component.refs, children, refs, retired);
    for (const { child, mount: childMount, inputs } of children) {
      if ((childMount && !childMount.component) || childMount !== instances.get(child)) continue;
      try {
        child.destroy();
      } catch (error) {
        failures.push(error);
      }
      if (inputs?.length && instances.get(component) === mount) releaseInputs(inputs, component);
    }
    for (const { target, name, owner } of refs) {
      try {
        updateRef(target, name, null, owner);
      } catch (error) {
        failures.push(error);
      }
    }
    if (remove) {
      try {
        element?.remove();
      } catch (error) {
        failures.push(error);
      }
    }
  } finally {
    if (instances.get(component) === mount) component.virtualNode = null;
    retiringElements.pop();
    mounts.release(retired, component);
  }
}

// A wrapper releases its DOM, but the outer component owns its inputs.
// Only forget the owner of inputs that the wrapper actually let go.
function releaseInputs(inputs, owner) {
  for (const input of inputs) {
    if (input.context !== owner || input.domNode) continue;
    input.context = null;
    if (input.children?.length) releaseInputs(input.children, owner);
  }
}

function throwFailures(failures, message, options) {
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, message, options);
}

// Walk once and retain only the work that has to run. A component owns
// the refs in its rendered tree, including any forwarded input children.
function collectTeardown(node, owner, children, refs, retired) {
  if (!node) return;
  const child = node.component;
  // Initialization assigns owners before rendering. Unvisited nodes can
  // still hold the failed owner even though no ref was published.
  if (refs) mounts.capture(retired, node);
  const name = refs && node.domNode && node.props?.ref;
  if (name) {
    refs.push({ target: child || node.domNode, name, owner: node.context?.refs || owner || {} });
  }
  if (child && typeof child.destroy === "function") {
    children.push({ child, mount: instances.get(child), inputs: node.children });
  } else if (node.children) {
    for (const item of node.children)
      collectTeardown(item, owner, children, child ? null : refs, retired);
  }
}

module.exports = {
  initialize,
  destroySync,
  mountFor,
  renderTree,
  checkMounted,
  throwFailures,
  isDestroying: () => retiringElements.length > 0,
};
