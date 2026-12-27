// This file implements getter and setter functions for a scheduler to be used
// by this library when updating the DOM. The scheduler's job is to ensure that
// DOM interaction is performed efficiently. When using `etch` in the editor,
// you should tell `etch` to use the editor's scheduler by calling
// `setScheduler(lumine.views)`.
//
// Schedulers should support the following interface:
// * `updateDocument(fn)` This method is asynchronous. It enqueues functions to
// be executed later.
// * `getNextUpdatePromise()` This function should return a promise that
// resolves after the frame's writes and reads finish. If an error postpones
// some work, keep the promise pending until that work runs. Etch treats any
// writes skipped when the promise settles as cancelled, so hosts may also
// clear the queue and settle the promise during teardown.
//
// Schedulers could support the following optional methods, which are supported
// by the editor's scheduler.
//
// * `readDocument` This method can be invoked by clients other than `etch` when
// it is necessary to read from the DOM. Functions enqueued via this method
// should not be run until all document update functions have been executed.
// Batching updates and reads in this way will prevent forced synchronous
// reflows.
// * `pollDocument` This method is similar to `readDocument`, but it runs the
// associated functions repeatedly. Again, they should be scheduled in such a
// way so as to avoid synchronous reflows.

const DefaultScheduler = require("./default-scheduler");

let scheduler = null;

module.exports.setScheduler = function setScheduler(customScheduler) {
  scheduler = customScheduler;
};

module.exports.getScheduler = function getScheduler() {
  if (!scheduler) {
    scheduler = new DefaultScheduler();
  }
  return scheduler;
};
