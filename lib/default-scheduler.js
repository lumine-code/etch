// If the scheduler is not customized via `etch.setScheduler`, an instance of
// this class will be used to schedule updates to the document. The
// `updateDocument` method accepts functions to be run at some point in the
// future, then runs them on the next animation frame.
module.exports = class DefaultScheduler {
  constructor() {
    this.updateRequests = [];
    this.readRequests = [];
    this.pendingAnimationFrame = null;
    this.performUpdates = this.performUpdates.bind(this);
    this.nextUpdate = null;
  }

  // Enqueues functions that write to the DOM to be performed on the next
  // animation frame. Functions passed to this method should *never* read from
  // the DOM, because that could cause synchronous reflows.
  updateDocument(fn) {
    this.#enqueue(this.updateRequests, fn);
  }

  readDocument(fn) {
    this.#enqueue(this.readRequests, fn);
  }

  #enqueue(queue, fn) {
    // If the window has closed, a rejected request must never enter a later frame.
    this.pendingAnimationFrame ??= window.requestAnimationFrame(this.performUpdates);
    queue.push(fn);
  }

  // Complete the frame after its writes and reads have run.
  getNextUpdatePromise() {
    return (this.nextUpdate ??= Promise.withResolvers()).promise;
  }

  // Writes may enqueue more writes in this frame. Once reads begin, new
  // writes belong to the next frame and wait for it to finish.
  performUpdates() {
    let frame;
    try {
      try {
        drain(this.updateRequests);
      } finally {
        this.pendingAnimationFrame = null;
        frame = this.nextUpdate;
        this.nextUpdate = null;
      }
      // Work requested by a reader belongs to the next frame. In
      // particular its measurements must follow the writes it just queued.
      drain(this.readRequests, this.readRequests.length);
    } catch (error) {
      // A throwing request leaves its peers queued. Keep their waiter alive
      // until the remaining work has actually run.
      if (this.updateRequests.length || this.readRequests.length) {
        try {
          this.pendingAnimationFrame ??= window.requestAnimationFrame(this.performUpdates);
          frame?.resolve(this.getNextUpdatePromise());
        } catch (failure) {
          this.updateRequests.length = this.readRequests.length = 0;
          frame?.reject(failure);
        }
      } else frame?.resolve();
      throw error;
    }
    frame?.resolve();
  }
};

// Include newly appended requests without shifting the array for every call.
function drain(queue, limit = Infinity) {
  let index = 0;
  try {
    while (index < queue.length && index < limit) {
      const callback = queue[index++];
      callback();
    }
  } finally {
    if (index === queue.length) queue.length = 0;
    else queue.splice(0, index);
  }
}
