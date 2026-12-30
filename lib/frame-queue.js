const { getScheduler } = require("./scheduler-assignment");

// Both individual writes and groups belong to a host frame. The host can
// drop a callback, replay it or keep it after settlement. Detach the work
// and its promise (including a rejection reason) in every exit path.
function scheduleFrame(scheduler, write, settle) {
  function finish(action, error) {
    const complete = settle;
    write = settle = null;
    complete?.(action, error);
  }
  try {
    scheduler.updateDocument(() => {
      const run = write;
      write = null;
      run?.();
    });
    const frame = scheduler.getNextUpdatePromise();
    frame.then(
      () => finish("resolve"),
      (error) => finish("reject", error),
    );
    return frame;
  } catch (error) {
    // Nothing was returned to the caller. Release the slot and propagate
    // the scheduling error synchronously, without rejecting an orphan.
    finish(null);
    throw error;
  }
}

function scheduleWrite(mount, slot, write, nodeOption) {
  const scheduler = getScheduler();
  const record = Promise.withResolvers();
  record.nodeOption = nodeOption;
  mount[slot] = record;
  const release = () => {
    const current = mount;
    mount = null;
    if (!current || current[slot] !== record) return;
    current[slot] = null;
    return current.component;
  };
  record.frame = scheduleFrame(
    scheduler,
    () => {
      const target = release();
      if (!target) return;
      try {
        write(target, nodeOption, record);
      } catch (error) {
        // A failed component must not interrupt another component's work.
        record.reject(error);
      }
    },
    (action, error) => {
      releaseReads(record);
      release();
      if (action) record[action](error);
    },
  );
  return record.promise;
}

// Most callers await the group only. A second request for a specific
// member (including an overlapping group) needs an independent outcome.
class GroupMember {
  constructor(group, replaceNode) {
    this.group = group;
    this.nodeOption = replaceNode;
    this.waiter = null;
  }

  get promise() {
    return (this.waiter ??= Promise.withResolvers()).promise;
  }

  reject(error) {
    this.waiter?.reject(error);
    this.group?.reject(error);
  }
}

// Groups and batches share one frame, while each member owns its reads.
function scheduleEntries(request, flush) {
  const { scheduler, entries, group } = request;
  const settle = (action, error) => {
    request.closed = true;
    for (const { mount, record } of entries) {
      if (mount.pendingUpdate === record) mount.pendingUpdate = null;
      releaseReads(record);
      if (action) record.waiter?.[action](error);
    }
    // A discarded callback retained by a host should not retain its roots.
    entries.length = 0;
    if (action) group?.[action](error);
  };
  request.frame = scheduleFrame(
    scheduler,
    () => {
      request.closed = true;
      flush(entries, true);
    },
    settle,
  );
  for (const { record } of entries) record.frame = request.frame;
}

// When a child writes first, its parent may still supply new props. Both
// writes are necessary, but a layout hook should see the final DOM once.
// Explicit synchronous updates outside a scheduled frame stay independent.
function scheduleRead(mount, record) {
  const scheduler = getScheduler();
  if (record?.frame) {
    const current = mount.read;
    if (current && current.record.frame === record.frame) {
      if (current.record !== record) (current.others ??= []).push(record);
      return;
    }
  }
  const read = { record, others: null, mount, next: null };
  if (record?.frame) {
    read.next = record.reads;
    mount.read = record.reads = read;
  }
  try {
    scheduler.readDocument(() => deliverRead(read));
  } catch (error) {
    releaseRead(read);
    throw error;
  }
}

function deliverRead(read) {
  const { record, others } = read;
  const mount = releaseRead(read);
  if (!mount?.active) return;
  try {
    mount.component.readAfterUpdate();
  } catch (error) {
    if (!record) return console.error("Etch scheduled read failed", error);
    rejectRead(record, error);
    if (others) for (const other of others) rejectRead(other, error);
  }
}

// A host can drop its read queue. Release the mount's slot when the frame
// settles too, without retaining its promise or touching a newer request.
function releaseReads(record) {
  while (record.reads) {
    const read = record.reads;
    record.reads = read.next;
    read.next = null;
    releaseRead(read);
  }
}

function releaseRead(read) {
  const mount = read.mount;
  if (!mount) return;
  if (mount.read === read) mount.read = null;
  read.mount = read.record = read.others = null;
  return mount;
}

function rejectRead(record, error) {
  for (let owner = record; owner; owner = owner.parent) owner.reject(error);
}

module.exports = { scheduleWrite, scheduleRead, scheduleEntries, GroupMember };
