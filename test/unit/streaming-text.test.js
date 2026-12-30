const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../helpers/setup");

const { dom, render } = require("../../lib");
const patch = require("../../lib/patch");

function mount(t, tree) {
  const parent = render(tree);
  document.body.appendChild(parent);
  const selection = window.getSelection();
  t.after(() => {
    selection.removeAllRanges();
    parent.remove();
  });
  const observer = new window.MutationObserver(() => {});
  observer.observe(parent, { childList: true, subtree: true, characterData: true });
  t.after(() => observer.disconnect());
  return { parent, selection, observer };
}

for (const [mode, build] of [
  ["text child", (value) => dom("pre", null, value)],
  ["textContent", (textContent) => dom("pre", { textContent })],
]) {
  test(mode + " keeps a reversed selection through streamed appends and truncation", (t) => {
    const prefix = "A".repeat(8191) + "📜";
    const original = prefix + "wynik\n";
    let tree = build(original);
    const { parent, selection, observer } = mount(t, tree);
    const text = parent.firstChild;
    selection.setBaseAndExtent(text, prefix.length + 5, text, prefix.length);
    for (const tail of ["42", "42\nline two", "42", ""]) {
      const next = build(original + tail);
      patch(tree, next);
      assert.ok(parent.firstChild === text, "kept the output text");
      assert.equal(text.data, original + tail);
      assert.ok(
        selection.anchorNode === text && selection.focusNode === text,
        "kept both endpoints",
      );
      assert.deepEqual(
        [selection.anchorOffset, selection.focusOffset],
        [prefix.length + 5, prefix.length],
      );
      assert.equal(selection.toString(), "wynik");
      assert.deepEqual(
        observer.takeRecords().map((record) => record.type),
        ["characterData"],
      );
      tree = next;
    }
  });

  test(mode + " keeps a prefix insertion out of a selection in either direction", (t) => {
    let tree = build("answer");
    const { parent, selection, observer } = mount(t, tree);
    const text = parent.firstChild;
    for (const [prefix, forward] of [
      ["a: ", false],
      ["a: new ", true],
    ]) {
      const start = text.length - 6;
      selection.setBaseAndExtent(
        text,
        forward ? start : text.length,
        text,
        forward ? text.length : start,
      );
      const next = build(prefix + "answer");
      patch(tree, next);
      assert.equal(selection.toString(), "answer");
      assert.deepEqual(
        [selection.anchorOffset, selection.focusOffset],
        forward ? [prefix.length, text.length] : [text.length, prefix.length],
      );
      assert.equal(observer.takeRecords().length, 1);
      tree = next;
    }
  });

  test(mode + " keeps the exact suffix selected when a progress label changes width", (t) => {
    const prefix = "x".repeat(8193);
    const suffix = "ready" + "y".repeat(8193);
    let tree = build(prefix + "9" + suffix);
    const { parent, selection, observer } = mount(t, tree);
    const text = parent.firstChild;
    selection.setBaseAndExtent(text, prefix.length + 6, text, prefix.length + 1);
    const probe = t.mock.method(document, "getSelection", () => {
      throw new Error("text patches must not force a selection/layout read");
    });
    for (const value of ["10", "21", "5", ""]) {
      const next = build(prefix + value + suffix);
      patch(tree, next);
      assert.equal(text.data, prefix + value + suffix);
      const start = prefix.length + value.length;
      assert.deepEqual([selection.anchorOffset, selection.focusOffset], [start + 5, start]);
      assert.equal(selection.toString(), "ready");
      assert.ok(observer.takeRecords().every((record) => record.type === "characterData"));
      tree = next;
    }
    assert.equal(probe.mock.callCount(), 0);
  });

  test(mode + " preserves selected text between two changing counters", (t) => {
    const label = "wynik 📜";
    let tree = build("9 " + label + " 1");
    const { parent, selection, observer } = mount(t, tree);
    const node = parent.firstChild;
    for (const forward of [false, true]) {
      const start = node.data.indexOf(label);
      const end = start + label.length;
      selection.setBaseAndExtent(node, forward ? start : end, node, forward ? end : start);
      for (const value of [
        "10 " + label + " 2",
        "101 " + label + " 35",
        label,
        "[" + label + "]",
        "9 " + label + " 1",
      ]) {
        const next = build(value);
        patch(tree, next);
        assert.ok(node === parent.firstChild, "kept the text node");
        assert.equal(node.data, value);
        assert.equal(selection.toString(), label);
        const offset = value.indexOf(label);
        assert.deepEqual(
          [selection.anchorOffset, selection.focusOffset],
          forward ? [offset, offset + label.length] : [offset + label.length, offset],
        );
        assert.ok(observer.takeRecords().every((record) => record.type === "characterData"));
        tree = next;
      }
    }
  });

  test(
    mode + " reconciles externally edited text and skips a write when it already matches",
    (t) => {
      const before = build("abc");
      const { parent, observer } = mount(t, before);
      parent.firstChild.data = "other";
      const after = build("abcdef");
      patch(before, after);
      assert.equal(parent.textContent, "abcdef");
      parent.firstChild.data = "latest";
      observer.takeRecords();
      patch(after, build("latest"));
      assert.equal(observer.takeRecords().length, 0);
    },
  );
}

function counters(value, ref) {
  return dom(
    "main",
    null,
    Array.from({ length: 120 }, (_, i) =>
      dom("span", { key: i, ref: i === 60 ? ref : null }, value + " ms"),
    ),
  );
}

test("inserting after the unchanged label keeps the following suffix selected", (t) => {
  const first = dom("p", null, "9 status ms");
  const { parent, selection } = mount(t, first);
  const node = parent.firstChild;
  selection.setBaseAndExtent(node, node.length, node, node.length - 3);
  patch(first, dom("p", null, "10 status 80 ms"));
  assert.equal(node.data, "10 status 80 ms");
  assert.equal(selection.toString(), " ms");
  assert.deepEqual([selection.anchorOffset, selection.focusOffset], [15, 12]);
});

test("a list of counters spends extra writes only at the two selection endpoints", (t) => {
  const first = counters(9);
  const { parent, selection, observer } = mount(t, first);
  selection.removeAllRanges();
  const probe = t.mock.method(document, "getSelection", () => selection);
  const second = counters(10);
  patch(first, second);
  assert.equal(observer.takeRecords().length, 120);
  assert.equal(probe.mock.callCount(), 1);
  const start = parent.children[40].firstChild;
  const end = parent.children[90].firstChild;
  selection.setBaseAndExtent(end, 5, start, 2);
  patch(second, counters(234));
  assert.equal(observer.takeRecords().length, 122);
  assert.equal(probe.mock.callCount(), 2);
  assert.ok(
    selection.anchorNode === end && selection.focusNode === start,
    "kept the reversed selection",
  );
  assert.deepEqual([selection.anchorOffset, selection.focusOffset], [6, 3]);
});

test("a callback can replace a live selection during a list update", (t) => {
  const first = counters(9);
  const { parent, selection } = mount(t, first);
  const old = parent.children[5].firstChild;
  const next = parent.children[90].firstChild;
  selection.setBaseAndExtent(old, 4, old, 1);
  patch(
    first,
    counters(100, (node) => {
      if (node) selection.setBaseAndExtent(next, 4, next, 1);
    }),
    { refs: {} },
  );
  assert.ok(selection.anchorNode === next && selection.focusNode === next, "kept newer selection");
  assert.deepEqual([selection.anchorOffset, selection.focusOffset], [6, 3]);
  assert.equal(selection.toString(), " ms");
});

test("a nested list with changing refs cannot force a selection read per row", (t) => {
  const build = (value) =>
    dom(
      "main",
      null,
      Array.from({ length: 4 }, () =>
        dom(
          "section",
          null,
          Array.from({ length: 40 }, () => dom("span", { ref() {} }, value + " ms")),
        ),
      ),
    );
  const before = build(1);
  const { selection, parent } = mount(t, before);
  selection.removeAllRanges();
  const probe = t.mock.method(document, "getSelection", () => selection);
  patch(before, build(2), { refs: {} });
  assert.equal(probe.mock.callCount(), 1);
  assert.equal(parent.lastChild.lastChild.textContent, "2 ms");
});

test("small independent controls never probe the selection for counter replacements", (t) => {
  const build = (value) => dom("div", null, dom("i", null, "time"), dom("b", null, value + " ms"));
  const first = build(4);
  const { parent } = mount(t, first);
  const probe = t.mock.method(document, "getSelection");
  patch(first, build(25));
  assert.equal(probe.mock.callCount(), 0);
  assert.equal(parent.lastChild.textContent, "25 ms");
});

test("inserting a prefix in many rows probes an empty selection once", (t) => {
  const build = (prefix) =>
    dom(
      "div",
      null,
      Array.from({ length: 100 }, (_, i) => dom("span", { key: i }, prefix + "item " + i)),
    );
  const before = build("");
  const { selection, parent } = mount(t, before);
  selection.removeAllRanges();
  const probe = t.mock.method(document, "getSelection", () => selection);
  patch(before, build("new "));
  assert.equal(parent.lastChild.textContent, "new item 99");
  assert.equal(probe.mock.callCount(), 1);
});

test("a streamed update preserves a selection across two keyed rows during a slide", (t) => {
  const build = (start, tail) =>
    dom(
      "section",
      null,
      Array.from({ length: 3 }, (_, i) =>
        dom("p", { key: i + start }, "row " + (i + start) + tail),
      ),
    );
  const before = build(0, "");
  const { parent, selection } = mount(t, before);
  const first = parent.children[1].firstChild,
    last = parent.children[2].firstChild;
  selection.setBaseAndExtent(last, 4, first, 1);
  patch(before, build(1, " +"));
  assert.ok(selection.anchorNode === last && selection.focusNode === first, "retained both rows");
  assert.deepEqual([selection.anchorOffset, selection.focusOffset], [4, 1]);
});

test("textContent clears empty values and replaces mixed DOM content", (t) => {
  const before = dom("div", { textContent: "initial" });
  const { parent } = mount(t, before);
  parent.appendChild(document.createElement("br"));
  const after = dom("div", { textContent: "one" });
  patch(before, after);
  assert.equal(parent.innerHTML, "one");
  patch(after, dom("div", { textContent: "" }));
  assert.equal(parent.childNodes.length, 0);
});

test("custom elements still receive textContent assignments", (t) => {
  const writes = [];
  window.customElements.define(
    "etch-output-test",
    class extends HTMLElement {
      set textContent(value) {
        writes.push(value);
        super.textContent = value;
      }
      get textContent() {
        return super.textContent;
      }
    },
  );
  const before = dom("etch-output-test", { textContent: "one" });
  const { parent } = mount(t, before);
  patch(before, dom("etch-output-test", { textContent: "two" }));
  assert.deepEqual(writes, ["one", "two"]);
  assert.equal(parent.textContent, "two");
});

test("switching between textContent and a text child keeps one live text node", (t) => {
  const prop = (value) => dom("span", { textContent: value });
  const child = (value) => dom("span", null, value);
  let tree = prop("answer");
  const { parent, selection, observer } = mount(t, tree);
  const text = parent.firstChild;
  selection.setBaseAndExtent(text, 6, text, 0);
  for (const [next, expected] of [
    [child("answer"), "answer"],
    [prop("answer"), "answer"],
    [child("answer!"), "answer!"],
    [child("answer!!"), "answer!!"],
    [prop("the answer!!"), "the answer!!"],
    [prop("the answer"), "the answer"],
    [child("answer"), "answer"],
  ]) {
    const previous = text.data;
    patch(tree, next);
    assert.ok(parent.firstChild === text, "kept the original text node");
    assert.equal(parent.textContent, expected);
    if (next.children.length)
      assert.ok(next.children[0].domNode === text, "published the matching child");
    assert.equal(selection.toString(), "answer");
    assert.ok(selection.anchorOffset > selection.focusOffset, "preserved direction");
    assert.deepEqual(
      observer.takeRecords().map((r) => r.type),
      previous === expected ? [] : ["characterData"],
    );
    tree = next;
  }
});

test("numeric and empty labels keep the native textContent and virtual child contracts", (t) => {
  let tree = dom("span", { textContent: 0 });
  const { parent, observer } = mount(t, tree);
  const asChild = dom("span", null, 0);
  patch(tree, asChild);
  assert.ok(asChild.children[0].domNode === parent.firstChild, "published zero");
  const asString = dom("span", { textContent: "0" });
  patch(asChild, asString);
  assert.equal(observer.takeRecords().length, 0);
  const emptyProp = dom("span", { textContent: "" });
  patch(asString, emptyProp);
  assert.equal(parent.childNodes.length, 0);
  const emptyChild = dom("span", null, "");
  patch(emptyProp, emptyChild);
  assert.equal(parent.childNodes.length, 1);
  assert.ok(emptyChild.children[0].domNode === parent.firstChild, "empty child still has a node");
  patch(emptyChild, dom("span", { textContent: 0 }));
  assert.equal(parent.textContent, "0");
});

test("a plain label transition clears mixed content and never adopts markup as text", (t) => {
  const start = dom("span", { textContent: "label" });
  const { parent } = mount(t, start);
  parent.appendChild(document.createElement("br"));
  const label = dom("span", null, "next");
  patch(start, label);
  assert.equal(parent.innerHTML, "next");
  const markup = dom("span", { innerHTML: "<i>next</i>" });
  patch(label, markup);
  assert.equal(parent.firstChild.localName, "i");
  const end = dom("span", null, "<i>next</i>");
  patch(markup, end);
  assert.equal(parent.innerHTML, "&lt;i&gt;next&lt;/i&gt;");
});

test("switching between text and markup keeps the new value regardless of prop order", (t) => {
  const markup = "<b>answer</b>";
  let tree = dom("div", { innerHTML: markup });
  const { parent, observer } = mount(t, tree);
  for (const props of [
    { textContent: markup, innerHTML: null },
    { innerHTML: markup, textContent: null },
    { innerHTML: undefined, textContent: markup },
    { textContent: undefined, innerHTML: markup },
    { textContent: markup },
    { innerHTML: markup },
  ]) {
    const next = dom("div", props);
    patch(tree, next);
    assert.equal(parent.innerHTML, props.innerHTML ?? "&lt;b&gt;answer&lt;/b&gt;");
    assert.equal(observer.takeRecords().length, 1);
    tree = next;
  }
});

test("many short counters reuse an empty selection check, then honor a new selection", (t) => {
  const build = (prefix, count, ref) =>
    dom(
      "main",
      null,
      dom("header", null, prefix + "jobs"),
      Array.from({ length: 50 }, (_, i) =>
        dom("span", { key: i, ref: i === 48 ? ref : null }, count + " ms"),
      ),
    );
  const before = build("", 9, null);
  const { parent, selection, observer } = mount(t, before);
  selection.removeAllRanges();
  const probe = t.mock.method(document, "getSelection", () => selection);
  const text = parent.lastChild.firstChild;
  const next = build("active ", 10, null);
  patch(before, next);
  assert.equal(probe.mock.callCount(), 1);
  assert.equal(observer.takeRecords().length, 51);
  const select = (node) => {
    if (node) selection.setBaseAndExtent(text, 5, text, 2);
  };
  patch(next, build("all active ", 123, select), { refs: {} });
  assert.equal(text.data, "123 ms");
  assert.equal(selection.toString(), " ms");
  assert.deepEqual([selection.anchorOffset, selection.focusOffset], [6, 3]);
});
