const updateProps = require("./update-props");
const SVG_TAGS = require("./svg-tags");

function render(virtualNode, options) {
  let domNode;
  if (virtualNode.text != null) {
    domNode = document.createTextNode(virtualNode.text);
  } else {
    const { tag, children, props, context } = virtualNode;

    if (context && context !== options?.listenerContext) {
      options = { refs: context.refs, listenerContext: context };
    }

    if (typeof tag === "function") {
      const ref = props?.ref;
      const component = new tag(props || {}, children);
      virtualNode.component = component;
      domNode = component.element;
      if (!domNode || typeof domNode.nodeType !== "number") {
        throw new TypeError(
          `${tag.name || "Etch component"} constructor must initialize a DOM element`,
        );
      }
      if (typeof ref === "function") {
        ref(component);
      } else if (options && options.refs && ref) {
        options.refs[ref] = component;
      }
    } else {
      domNode = SVG_TAGS.has(tag)
        ? document.createElementNS("http://www.w3.org/2000/svg", tag)
        : document.createElement(tag);
      if (children?.length) addChildren(domNode, children, options);
      if (props) updateProps(domNode, null, virtualNode, options);
    }
  }
  virtualNode.domNode = domNode;
  return domNode;
}

function addChildren(parent, children, options) {
  for (let i = 0; i < children.length; i++) {
    parent.appendChild(render(children[i], options));
  }
}

module.exports = render;
