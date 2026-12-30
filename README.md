# etch

Perform virtual DOM updates based on changes to a data model.

Etch is a library for writing HTML-based user interface components that provides the convenience of a virtual DOM, while at the same time striving to be minimal, interoperable, and explicit. Etch can be used anywhere, but it was specifically designed with Lumine packages and Electron applications in mind. This package is a maintained fork of the archived `atom/etch` library.

## Features

- **Virtual DOM diffing**: renders components to DOM elements and applies minimal updates when the model changes.
- **Plain-object components**: any object with `render` and `update` methods works; no superclass or factory required.
- **Batched asynchronous updates**: redundant `update` calls collapse into a single DOM write per animation frame.
- **Component composition**: nest components (Etch or not) inside other components, with lifecycle propagation to children.
- **References**: `ref` properties collect DOM nodes and child components into a `refs` object, as strings or callback functions.
- **Event binding**: `on` objects and `onClick`-style properties attach listeners bound to the component.
- **Keyed lists**: `key` properties enable minimal reordering of frequently changing lists.
- **Fragments**: `etch.Fragment` groups sibling children without adding an element to wrap them.
- **Pluggable scheduler**: DOM read/write coordination can be delegated to a host application scheduler such as `lumine.views`.
- **SVG support**: SVG tags render in the proper namespace with attribute-name translation.

## Installation

```sh
npm install @lumine-code/etch
```

## Usage

Etch components are ordinary JavaScript objects that conform to a minimal interface. Instead of inheriting from a superclass or building your component with a factory method, you access Etch's functionality by passing your component to Etch's library functions at specific points of your component's lifecycle. A typical component is structured as follows:

```js
/** @jsx etch.dom */

const etch = require("@lumine-code/etch");

class MyComponent {
  // Required: Define an ordinary constructor to initialize your component.
  constructor(props, children) {
    // perform custom initialization here...
    // then call `etch.initialize`:
    etch.initialize(this);
  }

  // Required: The `render` method returns a virtual DOM tree representing the
  // current state of the component. Etch will call `render` to build and update
  // the component's associated DOM element. Babel is instructed to call the
  // `etch.dom` helper in compiled JSX expressions by the `@jsx` pragma above.
  render() {
    return <div></div>;
  }

  // Required: Update the component with new properties and children.
  update(props, children) {
    // perform custom update logic here...
    // then call `etch.update`, which is async and returns a promise
    return etch.update(this);
  }

  // Optional: Destroy the component. Async/await syntax is pretty but optional.
  async destroy() {
    // call etch.destroy to remove the element and destroy child components
    await etch.destroy(this);
    // then perform custom teardown logic here...
  }
}
```

The component defined above could be used as follows:

```js
// build a component instance in a standard way...
let component = new MyComponent({ foo: 1, bar: 2 });

// use the component's associated DOM element however you wish...
document.body.appendChild(component.element);

// update the component as needed...
await component.update({ bar: 2 });

// destroy the component when done...
await component.destroy();
```

Note that using an Etch component does not require a reference to the Etch library. Etch is an implementation detail, and from the outside the component is just an ordinary object with a simple interface and an `.element` property. You can also take a more declarative approach by embedding Etch components directly within other Etch components, covered later in this document.

Virtual DOM trees can also be written without JSX by calling the `etch.dom` helper directly: `etch.dom('div', {className: 'foo'}, children...)`, or via the tag shorthand `etch.dom.div({className: 'foo'}, children...)`. Children given as `null` or `false` are skipped, so conditional rendering like `{condition && <div />}` works as expected.

To group siblings without wrapping them in an element, use `etch.Fragment`, which JSX writes as `<>…</>` when the compiler's fragment factory points at it. Its children are spliced into the enclosing element, so a fragment cannot be what a component renders at its root — `render` must still return a single element.

## API

### Lifecycle functions

Use Etch's three lifecycle functions to associate a component with a DOM element, update that component's DOM element when the component's state changes, and tear down the component when it is no longer needed.

#### `etch.initialize(component)`

The component must implement `update(props, children)` and `render()`. Etch calls `render()` to get a virtual DOM tree constructed with `etch.dom` ([Babel][babel] can compile JSX expressions to `etch.dom` calls). It builds the DOM element, assigns it to `.element` and collects named references in `.refs`.

If initialization fails, Etch cancels the mount's queued work, calls `destroy()` on children that finished construction and releases published refs. It rethrows the original error. If cleanup also fails, the resulting `AggregateError` lists the original failure first and exposes it as `cause`. You can retry with `etch.initialize(component)`. Callbacks from the failed mount cannot update the new one.

This function is typically called at the end of your component's constructor:

```js
/** @jsx etch.dom */

const etch = require("@lumine-code/etch");

class MyComponent {
  constructor(properties) {
    this.properties = properties;
    etch.initialize(this);
  }

  render() {
    return <div>{this.properties.greeting} World!</div>;
  }
}

let component = new MyComponent({ greeting: "Hello" });
console.log(component.element.outerHTML); // ==> <div>Hello World!</div>
```

#### `etch.update(component[, replaceNode])`

This function takes a component that is already associated with an `.element` property and updates the component's DOM element based on the current return value of the component's `render` method. If the return value of `render` specifies that the DOM element type has changed since the last `render`, Etch will switch out the previous DOM node for the new one unless `replaceNode` is `false`.

`etch.update` is asynchronous, batching multiple DOM updates together in a single animation frame for efficiency. Even if it is called repeatedly with the same component in a given event-loop tick, it will only perform a single DOM update per component on the next animation frame. That means it is safe to call `etch.update` whenever your component's state changes, even if you're doing so redundantly. This function returns a promise that resolves when the DOM update has completed.

`etch.update` should be called whenever your component's state changes in a way that affects the results of `render`. For a basic component, you can implement an `update` method that updates your component's state and then requests a DOM update via `etch.update`. Expanding on the example from the previous section:

```js
/** @jsx etch.dom */

const etch = require("@lumine-code/etch");

class MyComponent {
  constructor(properties) {
    this.properties = properties;
    etch.initialize(this);
  }

  render() {
    return <div>{this.properties.greeting} World!</div>;
  }

  update(newProperties) {
    if (this.properties.greeting !== newProperties.greeting) {
      this.properties.greeting = newProperties.greeting;
      return etch.update(this);
    } else {
      return Promise.resolve();
    }
  }
}

// in an async function...

let component = new MyComponent({ greeting: "Hello" });
console.log(component.element.outerHTML); // ==> <div>Hello World!</div>
await component.update({ greeting: "Salutations" });
console.log(component.element.outerHTML); // ==> <div>Salutations World!</div>
```

There is also a synchronous variant, `etch.updateSync`, which performs the DOM update immediately. It doesn't skip redundant updates or batch together with other component updates, so you shouldn't really use it unless you have a clear reason.

When a parent and a child both have an update pending in the same frame, a call to `etch.update(child)` during the parent's patch can satisfy the child's pending request. If the child already rendered, it may need to render again with the new props. In either order, the scheduled `readAfterUpdate` hook runs once against the final DOM. Both callers wait for the frame and receive any error from that shared read.

#### Updating independent components together

Use `etch.updateAll(components[, replaceNode])` for a collection of independently mounted views, such as a set of status rows. Change their models first. Each view must belong to the same copy of Etch. The method takes an iterable, visits distinct components in first-seen order and returns a promise.

```js
for (const row of visibleRows) row.status = statuses.get(row.id);
await etch.updateAll(visibleRows);
```

Etch schedules one write for the new requests. It first calls each member's `render()`, then applies the prepared trees. Several rows can share a check of the document selection. Each view still owns its element, references and hooks. A write hook, ref callback or component update can change the selection, so Etch checks again after such callbacks.

An exact repeat before rendering starts shares the pending group promise, even if the order changes. A caller waiting for one member or a subset gets an independent result. For example, a failed read in another row rejects the original group while a successful row's own promise resolves.

Use individual updates when a render depends on a previous member's DOM changes. For a parent that already updates its children, updating the parent alone is usually enough. Calling `updateAll` leaves previously queued requests in their original positions and waits for them too. A failed member rejects the group promise while healthy peers continue. A component destroyed or remounted before its turn skips the obsolete work.

`etch.updateAllSync(components[, replaceNode])` performs the two passes immediately and keeps separately scheduled updates intact. It reports synchronous failures after processing the group, with an `AggregateError` for multiple failures. Both methods accept `false` as the second argument to protect the root, just like individual updates.

#### Batching existing update methods

When each row already updates its own model and calls `etch.update(this)`, wrap those calls in `etch.batch(callback)`. This uses the same two passes as `updateAll` and keeps each call's promise and root replacement option.

```js
await etch.batch(() => Promise.all(visibleRows.map((row) => row.update(statuses.get(row.id)))));
```

The callback runs immediately and its return value is the result of `batch`. Return the promises you need to wait for. Nested batches share the same scope. Only synchronous calls before the first `await` in the callback join that scope. A thrown exception leaves earlier requests scheduled.

Use this for independent views using the same Etch instance. The first new request reserves a scheduler write for the batch. Keep unrelated scheduler writes outside the callback, since later members can otherwise run ahead of those writes. Explicit synchronous updates still run immediately.

#### Updating text

Etch edits existing text nodes so a selection can follow a label as a counter changes width. When two values around a label change together, Etch looks for a unique sample in the middle of the changed text and edits the two sides separately. A short or repeated sample can be ambiguous. For a label that must always stay selectable, keep it in its own text node.

When a focused text input or textarea receives a new `value`, Etch preserves the caret or selection in an unchanged prefix or suffix. Changes overlapping the selected text keep the browser's native behavior.

An input with an explicit `checked` or `indeterminate` property follows the rendered value on each patch, even after a user click. Omit these properties when the browser should manage them independently.

#### Replacing a view

Etch builds a fresh replacement before retiring the old tree. For a list change it prepares the incoming siblings together, including when a viewport moves by a block of rows. If construction fails, Etch disposes the temporary components and keeps the outgoing rows mounted. A focused input in those rows keeps its selection. Constructors can therefore run while the old components still exist. Outer refs are published after the old refs are released.

This also works when a replacement includes cached virtual nodes. Etch prepares separate mount state for the branches still in use, so a failed constructor leaves their original elements, instances and listener bindings available for a retry. If a later sibling fails after an earlier update reached the DOM, Etch keeps the completed bindings for the next update. Application callbacks may already have run and their side effects remain.

After a successful patch Etch releases the DOM, component and listener references in superseded descriptions, including when a new description takes over an existing row. Keep virtual descriptions in your cache and use the component's current refs to access live elements. Reentering the window creates a new mount. A row that stays in the window keeps the existing mount.

##### Update hooks

If you need to perform imperative DOM interactions in addition to the declarative updates provided by Etch, you can integrate your imperative code via update hooks on the component. To ensure good performance, it's important that you segregate DOM reads and writes in the appropriate hook.

- `writeAfterUpdate`: if you need to _write_ to any part of the document as a result of updating your component, you should perform these writes in an optional `writeAfterUpdate` method defined on your component. Be warned: if you read from the DOM inside this method, it could potentially lead to layout thrashing by interleaving your reads with DOM writes associated with other components.

- `readAfterUpdate`: if you need to _read_ any part of the document as a result of updating your component, you should perform these reads in an optional `readAfterUpdate` method defined on your component. You should avoid writing to the DOM in these methods, because writes could interleave with reads performed in `readAfterUpdate` hooks defined on other components. If you need to update the DOM as a result of your reads, store state on your component and request an additional update via `etch.update`.

These hooks exist to support DOM reads and writes in response to Etch updating your component's element. If you want your hook to run code based on changes to the component's _logical_ state, you can make those calls directly or via other mechanisms. For example, if you simply want to call an external API when a property on your component changes, you should move that logic into the `update` method.

#### `etch.destroy(component[, removeNode])`

When you no longer need a component, pass it to `etch.destroy`. This function will call `destroy` on any child components (child components are covered later in this document), and will additionally remove the component's DOM element from the document unless `removeNode` is `false`. `etch.destroy` is also asynchronous so that it can combine the removal of DOM elements with other DOM updates, and it returns a promise that resolves when the component destruction process has completed.

`etch.destroy` is typically called in an async `destroy` method on the component:

```js
class MyComponent {
  // other methods omitted for brevity...

  async destroy() {
    await etch.destroy(this);

    // perform component teardown... here we just log for example purposes
    let greeting = this.properties.greeting;
    console.log(`Destroyed component with greeting ${greeting}`);
  }
}

// in an async function...

let component = new MyComponent({ greeting: "Hello" });
document.body.appendChild(component.element);
assert(component.element.parentElement);
await component.destroy();
assert(!component.element.parentElement);
```

There is also a synchronous variant, `etch.destroySync`, which removes the element and destroys child components immediately.

If a child or ref callback throws during teardown, Etch still attempts the remaining cleanup and removes the retiring root unless `removeNode` is false. It reports a single failure directly or multiple failures as an `AggregateError`. A new mount created by a cleanup callback keeps its own element, tree and refs.

Teardown detaches event handlers registered through Etch, including when `removeNode` is false. Handlers registered separately by the host remain its responsibility.

### Component composition

#### Nesting Etch components within other Etch components

Components can be nested within other components by referencing a child component's constructor in the parent component's `render` method, as follows:

```js
/** @jsx etch.dom */

const etch = require("@lumine-code/etch");

class ChildComponent {
  constructor() {
    etch.initialize(this);
  }

  render() {
    return <h2>I am a child</h2>;
  }
}

class ParentComponent {
  constructor() {
    etch.initialize(this);
  }

  render() {
    return (
      <div>
        <h1>I am a parent</h1>
        <ChildComponent />
      </div>
    );
  }
}
```

A constructor function can always take the place of a tag name in any Etch JSX expression. If the JSX expression has properties or children, these will be passed to the constructor function as the first and second argument, respectively.

```js
/** @jsx etch.dom */

const etch = require("@lumine-code/etch");

class ChildComponent {
  constructor(properties, children) {
    this.properties = properties;
    this.children = children;
    etch.initialize(this);
  }

  render() {
    return (
      <div>
        <h2>I am a {this.properties.adjective} child</h2>
        <h2>And these are *my* children:</h2>
        {this.children}
      </div>
    );
  }
}

class ParentComponent {
  constructor() {
    etch.initialize(this);
  }

  render() {
    return (
      <div>
        <h1>I am a parent</h1>
        <ChildComponent adjective="good">
          <div>Grandchild 1</div>
          <div>Grandchild 2</div>
        </ChildComponent>
      </div>
    );
  }
}
```

If the properties or children change during an update of the parent component, Etch calls `update` on the child component with the new values. Finally, if an update causes the child component to no longer appear in the DOM or the parent component itself is destroyed, Etch will call `destroy` on the child component if it is implemented.

#### Nesting non-Etch components within Etch components

Nothing about the component composition rules requires that the child component be implemented with Etch. So long as your constructor builds an object with an `.element` property and an `update` method, it can be nested within an Etch virtual DOM tree. Your component can also implement `destroy` if you want to perform teardown logic when it is removed from the parent component.

This feature makes it easy to mix components written in different versions of Etch or wrap components written in other technologies for integration into an Etch component. You can even just use raw DOM APIs for simple or performance-critical components and use them straightforwardly within Etch.

### Keys

Give each sibling a stable, unique `key` when its position can change. For example, use the item's ID as the key in a scrolling list. A row index that changes as you scroll can associate a focused input with a different item.

Etch reuses children with matching tags and keys. When a list slides by one row, only the departing and arriving rows need structural DOM changes. Matching runs in linear time when retained rows stay in order. If two adjacent blocks of cached rows trade places, Etch verifies their identities in one linear pass and moves the shorter block. It also checks for small block rotations of freshly rendered keyed rows. For other reorders, Etch finds the longest increasing subsequence of old positions in O(n log n) time and leaves those rows in place. In Electron, it uses atomic moves for the remaining rows to preserve focus.

If you reuse the exact same virtual node objects, Etch also recognizes them when they change position among unkeyed siblings. Use each object in only one position at a time. When your render creates fresh objects, keep using stable keys to identify the items.

Keys are local to a parent. Moving a cached description to another parent can create a new DOM element or component instance. Etch releases the old callback ref before publishing the new target. For a focused control that needs to keep its DOM identity, reorder it within the same parent.

### References

Etch interprets any `ref` property on a virtual DOM element as an instruction to wire a reference to the underlying DOM element or child component. String references are collected in a `refs` object that Etch assigns on your component; function references are called with the DOM element or component instance (and with `null` when the node is removed).

```js
class ParentComponent {
  constructor() {
    etch.initialize(this);
  }

  render() {
    return (
      <div>
        <span ref="greetingSpan">Hello</span>
        <ChildComponent ref="childComponent" />
      </div>
    );
  }
}

let component = new ParentComponent();
component.refs.greetingSpan; // This is a span DOM node
component.refs.childComponent; // This is a ChildComponent instance
```

Note that `ref` properties on normal HTML elements create references to raw DOM nodes, while `ref` properties on child components create references to the constructed component object, which makes its DOM node available via its `element` property.

### Handling events

Etch supports listening to arbitrary events on DOM nodes via the special `on` property, which can be used to assign a hash of `eventName: listenerFunction` pairs:

```js
class ComponentWithEvents {
  constructor() {
    etch.initialize(this);
  }

  render() {
    return <div on={{ click: this.didClick, focus: this.didFocus }} />;
  }

  didClick(event) {
    console.log(event); // ==> MouseEvent {...}
    console.log(this); // ==> ComponentWithEvents {...}
  }

  didFocus(event) {
    console.log(event); // ==> FocusEvent {...}
    console.log(this); // ==> ComponentWithEvents {...}
  }
}
```

As you can see, the listener function's `this` value is automatically bound to the parent component. You should rely on this auto-binding facility rather than using arrow functions or `Function.bind` to avoid complexity and extraneous closure allocations. Common events can also be attached via camel-cased properties such as `onClick` or `onMouseDown`, which are translated to the equivalent `on` entries.

### Assigning DOM attributes

With the exception of SVG elements, Etch assigns _properties_ on DOM nodes rather than HTML attributes. If you want to bypass this behavior and assign attributes instead, use the special `attributes` property with a nested object. For example, `a` and `b` below will yield the equivalent DOM node.

```js
const a = <div className="foo" />;
const b = <div attributes={{ class: "foo" }} />;
```

This can be useful for custom attributes that don't map to DOM node properties. The `dataset` and `style` properties may likewise be assigned nested objects, which are diffed key by key.

A style object can include CSS custom properties such as `{ "--row-height": "24px" }`. Dropping that object clears the properties it supplied and keeps unrelated inline styles installed by the host. A style string owns the whole inline declaration.

Inside an `svg` element, native descendants inherit the SVG namespace. This includes names shared with HTML such as `a` and `title`. Use `foreignObject` to embed HTML. The `textContent` property updates visible text in both namespaces.

### Organizing component state

To keep the API surface area minimal, Etch is deliberately focused only on updating the DOM, leaving management of component state to component authors.

#### Controlled components

If your component's HTML is based solely on properties passed in from the outside, you just need to implement a simple `update` method.

```js
class ControlledComponent {
  constructor(props) {
    this.props = props;
    etch.initialize(this);
  }

  render() {
    // read from this.props here
  }

  update(props) {
    // you could avoid redundant updates by comparing this.props with props...
    this.props = props;
    return etch.update(this);
  }
}
```

Compared to React, control is inverted. Instead of implementing `shouldComponentUpdate` to control whether or not the framework updates your element, you always explicitly call `etch.update` when an update is needed.

#### Stateful components

If your `render` method's output is based on state managed within the component itself, call `etch.update` whenever this state is updated. You could store all state in a sub-object called `state` like React does, or you could just use instance variables.

```js
class StatefulComponent {
  constructor() {
    this.counter = 0;
    etch.initialize(this);
  }

  render() {
    return (
      <div>
        <span>{this.counter}</span>
        <button onClick={() => this.incrementCounter()}>Increment Counter</button>
      </div>
    );
  }

  incrementCounter() {
    this.counter++;
    // since we updated state we use in render, call etch.update
    return etch.update(this);
  }
}
```

### Customizing the scheduler

Etch exports a `setScheduler` method that allows you to override the scheduler it uses to coordinate DOM writes. When using Etch inside a larger application, it may be important to coordinate Etch's DOM interactions with other libraries to avoid synchronous reflows.

The default scheduler finishes pending writes before starting reads. Writes and reads requested from a read callback run in the next frame, with writes first.

For example, when using Etch in Lumine, you should set the scheduler as follows:

```js
etch.setScheduler(lumine.views);
```

Read comments in the [scheduler assignment][scheduler-assignment] and [default scheduler][default-scheduler] source code for more information on implementing your own scheduler.

[babel]: https://babeljs.io/
[scheduler-assignment]: https://github.com/lumine-code/etch/blob/master/lib/scheduler-assignment.js
[default-scheduler]: https://github.com/lumine-code/etch/blob/master/lib/default-scheduler.js

## Contributing

### Measuring renderer performance

Run `node bench/patch-bench.js` for the jsdom microbenchmark. To measure layout in Chromium, run the renderer benchmark with an existing Electron executable. From the Lumine workspace root in PowerShell, choose a new output directory for each run.

```powershell
Remove-Item Env:CI -ErrorAction SilentlyContinue
& .\lumine\node_modules\electron\dist\electron.exe .\etch\bench\electron-bench.js --out .dev\etch-renderer-01 | Out-Host
```

The benchmark runs a local fixture in an isolated hidden window and writes `results.json` in the output directory. Supply `--baseline <lib-directory>` to alternate two builds in baseline, candidate, candidate, baseline order. Use `--library <lib-directory>` to select an installed candidate. Both directories must contain trusted Etch code.

Most cases use 120 rows. The cached list cases move a 2000-row window by one row or by 24 rows. The cache tour moves through 20 pages of 120 rows and counts cached references to detached elements after the return trip. This count measures retained references, not bytes of memory. The stable group case schedules 1000 independent views whose render methods return cached trees, isolating scheduling costs. The streaming case appends text to a long report.

Compare `prefix scheduled` with `prefix batch scheduled` for the same individual requests inside a batch. The `field rotation` case moves a focused input between the ends of a 2000-row list. It checks focus and selection after every move and reports how many samples departed from the initial scroll offset in `scrollChanges`.

The `block rotation` case moves 24 cached rows across a list of 2000 while keeping a reversed selection in the moving block. The `sparse updates` case changes two distant labels with a selection between them. Both report `movedRows` from a separate update with a mutation observer.

Timings cover a synchronous update or a manually drained scheduler through a layout read. The report includes median, p95 and worst times in milliseconds, total layout and style recalculation counts, and selection checks. Attribute mutations and counter text writes are counted in a separate update. Compare `counter` with `counter selected` to see the cost of keeping a reversed selection over the units in one row. Compare `prefix scheduled` with `prefix grouped scheduled` for the same workload. These measurements exclude compositor presentation and real input latency.

### Measuring memory retention

Pass `--retention` with a separate output directory to run the memory checks. The renderer holds ten revisions of a keyed list or deliberately keeps scheduler callbacks alive after teardown. The driver requests garbage collection in a separate renderer task before and after replaying the queue. Each case tracks 120 components and their original elements with weak references. `liveViews` and `liveNodes` count surviving targets. `cachedHandles` counts old row descriptions that still point to a DOM node. These are object counts, independent of the timing samples. Pending promises still follow the host's frame boundary.

The failed initialization case keeps the virtual trees in a cache after a child constructor throws. The failed write and read cases attach the offending view to the error and keep the host callbacks after the caller has handled the rejection.

The retained buttons case keeps removed DOM buttons alive while dropping their former owners. A handler left on a button can keep its view and the view's root alive.

Got ideas to make this package better, found a bug, or want to help add new features? Just drop your thoughts on GitHub. Any feedback is welcome!
