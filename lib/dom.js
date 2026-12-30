const EVENT_LISTENER_PROPS = require("./event-listener-props");
const SVG_TAGS = require("./svg-tags");

// Marker tag for `<>…</>`. A fragment has no element of its own, so `dom`
// returns its children as a plain array and the enclosing node splices them in
// the same way it does any array child.
const Fragment = Symbol("etch.Fragment");

function dom(tag, props, ...children) {
  const normalized = normalizeChildren(children);
  if (tag === Fragment) return normalized;

  if (props) {
    // Keep an event snapshot per render. Several rows may share an "on"
    // object and supply different inline overrides. Mutating the input also
    // changes what the previous tree thinks is attached to the DOM.
    let listeners;
    if (typeof tag !== "function" && props.on) listeners = copyListeners(props.on);
    for (const propName in props) {
      if (!propName.startsWith("on")) continue;
      const eventName = EVENT_LISTENER_PROPS[propName];
      if (eventName) (listeners ??= copyListeners(props.on))[eventName] = props[propName];
    }
    const alias = props.class || (props.class === "" && props.className == null);
    if (listeners || alias) {
      const prototype = Object.getPrototypeOf(props);
      props =
        prototype === Object.prototype
          ? { ...props }
          : Object.assign(Object.create(prototype), props);
      if (listeners) props.on = listeners;
      if (alias) props.className = props.class;
    }
  }

  // Every field assigned during later rendering and patching is initialized
  // here, so all virtual nodes keep a single hidden class.
  return {
    tag,
    props,
    children: normalized,
    context: null,
    domNode: null,
    component: null,
    boundListeners: null,
  };
}

function copyListeners(source) {
  const listeners = Object.create(null);
  for (const name in source) listeners[name] = source[name];
  return listeners;
}

// The rest array belongs to this call. Compact it in place until an array
// child needs to expand it. Never write into a caller's array or fragment.
function normalizeChildren(children) {
  let count = 0;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (Array.isArray(child)) {
      const result = children.slice(0, count);
      appendChildren(result, children, i);
      return result;
    }
    if (child === null || child === false) continue;
    if (typeof child !== "object") children[count] = normalizeChild(child);
    else if (count !== i) children[count] = child;
    count++;
  }
  if (count !== children.length) children.length = count;
  return children;
}

function appendChildren(target, children, start) {
  for (let i = start; i < children.length; i++) {
    const child = children[i];
    if (Array.isArray(child)) appendChildren(target, child, 0);
    else if (child !== null && child !== false) target.push(normalizeChild(child));
  }
}

function normalizeChild(child) {
  if (typeof child === "object") return child;
  if (typeof child === "string" || typeof child === "number")
    return { text: child, domNode: null, context: null };
  throw new Error("Invalid child node: " + String(child));
}

const HTML_TAGS = [
  "a",
  "abbr",
  "address",
  "article",
  "aside",
  "audio",
  "b",
  "bdi",
  "bdo",
  "blockquote",
  "body",
  "button",
  "canvas",
  "caption",
  "cite",
  "code",
  "colgroup",
  "datalist",
  "dd",
  "del",
  "details",
  "dfn",
  "dialog",
  "div",
  "dl",
  "dt",
  "em",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "head",
  "header",
  "html",
  "i",
  "iframe",
  "ins",
  "kbd",
  "label",
  "legend",
  "li",
  "main",
  "map",
  "mark",
  "menu",
  "meter",
  "nav",
  "noscript",
  "object",
  "ol",
  "optgroup",
  "option",
  "output",
  "p",
  "pre",
  "progress",
  "q",
  "rp",
  "rt",
  "ruby",
  "s",
  "samp",
  "script",
  "section",
  "select",
  "small",
  "span",
  "strong",
  "style",
  "sub",
  "summary",
  "sup",
  "table",
  "tbody",
  "td",
  "textarea",
  "tfoot",
  "th",
  "thead",
  "time",
  "title",
  "tr",
  "u",
  "ul",
  "var",
  "video",
  "area",
  "base",
  "br",
  "col",
  "command",
  "embed",
  "hr",
  "img",
  "input",
  "keygen",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
];

for (const tagName of [...HTML_TAGS, ...SVG_TAGS]) {
  dom[tagName] = dom.bind(null, tagName);
}

dom.Fragment = Fragment;

module.exports = dom;
