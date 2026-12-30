const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert");

require("../helpers/setup");

const DefaultScheduler = require("../../lib/default-scheduler");

describe("DefaultScheduler", () => {
  let scheduler;

  beforeEach(() => {
    scheduler = new DefaultScheduler();
  });

  describe(".prototype.updateDocument(fn)", () => {
    it("performs all update requests on the next animation frame", async () => {
      let events = [];
      scheduler.updateDocument(() => events.push(1));
      scheduler.updateDocument(() => events.push(2));
      scheduler.updateDocument(() => events.push(3));

      assert.deepStrictEqual(events, []);

      await new Promise(requestAnimationFrame);

      assert.deepStrictEqual(events, [1, 2, 3]);
    });

    it("performs update requests that occur during another update in the same animation frame", async () => {
      let events = [];
      scheduler.updateDocument(() => {
        events.push(1);
        scheduler.updateDocument(() => {
          events.push(2);
          scheduler.updateDocument(() => {
            events.push(3);
          });
        });
      });

      assert.deepStrictEqual(events, []);

      await new Promise(requestAnimationFrame);

      assert.deepStrictEqual(events, [1, 2, 3]);
    });
  });

  describe(".prototype.readDocument", () => {
    it("keeps a reader's next measurements behind its newly queued writes", async (t) => {
      const events = [],
        frames = [];
      t.mock.method(window, "requestAnimationFrame", (fn) => frames.push(fn));
      let next;
      scheduler.readDocument(() => {
        events.push("first read");
        scheduler.readDocument(() => events.push("next read"));
        scheduler.updateDocument(() => events.push("next write"));
        next = scheduler.getNextUpdatePromise();
      });
      scheduler.readDocument(() => events.push("second read"));
      const current = scheduler.getNextUpdatePromise();
      frames.shift()();
      await current;
      assert.deepStrictEqual(events, ["first read", "second read"]);
      assert.strictEqual(frames.length, 1);
      frames.shift()();
      await next;
      assert.deepStrictEqual(events, ["first read", "second read", "next write", "next read"]);
      assert.strictEqual(frames.length, 0);
    });

    describe("when document updates are pending", () => {
      it("defers all requested reads until all requested updates are completed", async () => {
        let events = [];

        scheduler.updateDocument(() => events.push("update 1"));
        scheduler.readDocument(() => events.push("read 1"));
        scheduler.updateDocument(() => events.push("update 2"));
        scheduler.readDocument(() => events.push("read 2"));

        assert.deepStrictEqual(events, []);

        await new Promise(requestAnimationFrame);

        assert.deepStrictEqual(events, ["update 1", "update 2", "read 1", "read 2"]);
      });
    });

    describe("when document updates are in progress", () => {
      it("defers all requested reads until all in-progress updates are completed", async () => {
        let events = [];

        scheduler.updateDocument(() => {
          events.push("update 1");
          scheduler.readDocument(() => {
            events.push("read 1");
          });
        });
        scheduler.updateDocument(() => {
          events.push("update 2");
          scheduler.readDocument(() => {
            events.push("read 2");
          });
        });

        assert.deepStrictEqual(events, []);

        await new Promise(requestAnimationFrame);

        assert.deepStrictEqual(events, ["update 1", "update 2", "read 1", "read 2"]);
      });
    });

    describe("when no document updates are pending or in progress", () => {
      it("defers requested reads until the next animation frame for consistency", async () => {
        let events = [];

        scheduler.readDocument(() => events.push("read 1"));
        scheduler.readDocument(() => events.push("read 2"));

        assert.deepStrictEqual(events, []);

        await new Promise(requestAnimationFrame);

        assert.deepStrictEqual(events, ["read 1", "read 2"]);
      });
    });
  });
});
