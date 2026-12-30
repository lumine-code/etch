const { describe, it } = require("node:test");
const assert = require("node:assert");

require("../helpers/setup");

const etch = require("../../lib/index");

describe("svg support", () => {
  const $ = etch.dom;
  const svg = "http://www.w3.org/2000/svg";
  const html = "http://www.w3.org/1999/xhtml";

  it("uses the SVG namespace on creation, replacement and insertion", (t) => {
    let tag = "title",
      show = false;
    const view = {
      render() {
        return $(
          "svg",
          null,
          $("g", null, $(tag, { ref: "item", strokeWidth: show ? null : 2 })),
          show ? $("a", { href: "#next", ref: "link" }, $("use", { href: "#icon" })) : null,
        );
      },
      update() {},
    };
    etch.initialize(view);
    t.after(() => etch.destroySync(view));
    assert.strictEqual(view.refs.item.namespaceURI, svg);
    assert.strictEqual(view.refs.item.getAttribute("stroke-width"), "2");
    tag = "filter";
    etch.updateSync(view);
    const item = view.refs.item;
    assert.strictEqual(item.namespaceURI, svg);
    show = true;
    etch.updateSync(view);
    assert.ok(item === view.refs.item, "updated existing SVG filter");
    assert.ok(!item.hasAttribute("stroke-width"));
    assert.strictEqual(view.refs.link.namespaceURI, svg);
    assert.strictEqual(view.refs.link.firstChild.namespaceURI, svg);
    assert.strictEqual(view.refs.link.getAttribute("href"), "#next");
  });

  it("switches back to HTML in foreignObject and supports a nested SVG", (t) => {
    let tag = "a";
    const view = {
      render() {
        return $(
          "svg",
          null,
          $(
            "foreignObject",
            null,
            $(tag, { ref: "html" }, $("svg", null, $("use", { ref: "icon" }))),
          ),
        );
      },
      update() {},
    };
    etch.initialize(view);
    t.after(() => etch.destroySync(view));
    for (tag of ["a", "div"]) {
      etch.updateSync(view);
      assert.strictEqual(view.element.firstChild.namespaceURI, svg);
      assert.strictEqual(view.refs.html.namespaceURI, html);
      assert.strictEqual(view.refs.icon.namespaceURI, svg);
    }
    assert.strictEqual(etch.render($("title")).namespaceURI, html);
  });

  it("keeps the SVG label's text node across textContent and text child updates", (t) => {
    let props = { textContent: "initial" },
      child = null;
    const view = { render: () => $("svg", null, $("text", props, child)), update() {} };
    etch.initialize(view);
    t.after(() => etch.destroySync(view));
    const label = view.element.firstChild,
      text = label.firstChild;
    assert.strictEqual(label.textContent, "initial");
    assert.ok(!label.hasAttribute("textContent"));
    props = null;
    child = "second";
    etch.updateSync(view);
    assert.ok(label.firstChild === text, "kept text when converting to a child");
    child = null;
    props = { textContent: "last" };
    etch.updateSync(view);
    assert.ok(
      label.firstChild === text && text.data === "last",
      "kept text when converting to a property",
    );
    props = null;
    etch.updateSync(view);
    assert.strictEqual(label.childNodes.length, 0);
  });

  it("sets the correct tag thingies", () => {
    let component = {
      render() {
        return etch.dom("svg", null, etch.dom("path", { ref: "path" }));
      },

      update() {},
    };

    etch.initialize(component);
    let elem = component.element;
    assert.strictEqual(elem.constructor, SVGSVGElement);
  });

  it("translates className props to class", () => {
    let component = {
      render() {
        return etch.dom("svg", { className: "myclass" });
      },

      update() {},
    };

    etch.initialize(component);
    assert.strictEqual(component.element.classList[0], "myclass");
  });
});
