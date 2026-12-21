import {
  countPendingScores,
  createScoreIdempotencyKey,
  enqueueScore,
  flushScoreQueue,
  isRetryableNetworkError,
  listPendingScores,
  removePendingScore,
  resetScoreQueueForTests,
} from "./scoreOfflineQueue";

class FakeRequest {
  constructor() {
    this.result = undefined;
    this.error = null;
    this.onsuccess = null;
    this.onerror = null;
  }
  succeed(result) {
    this.result = result;
    queueMicrotask(() => this.onsuccess && this.onsuccess({ target: this }));
  }
}

class FakeIndex {
  constructor(store, field) {
    this.store = store;
    this.field = field;
  }
  getAll(value) {
    const request = new FakeRequest();
    const rows = Array.from(this.store.data.values()).filter(
      (row) => row[this.field] === value
    );
    request.succeed(rows);
    return request;
  }
}

class FakeObjectStore {
  constructor(data) {
    this.data = data;
  }
  put(record) {
    const request = new FakeRequest();
    this.data.set(record.idempotency_key, { ...record });
    request.succeed(record.idempotency_key);
    return request;
  }
  get(key) {
    const request = new FakeRequest();
    request.succeed(this.data.get(key));
    return request;
  }
  delete(key) {
    const request = new FakeRequest();
    this.data.delete(key);
    request.succeed(undefined);
    return request;
  }
  getAll() {
    const request = new FakeRequest();
    request.succeed(Array.from(this.data.values()));
    return request;
  }
  index(name) {
    return new FakeIndex(this, name);
  }
}

class FakeTransaction {
  constructor(data) {
    this.data = data;
    this.oncomplete = null;
    this.onerror = null;
    this.onabort = null;
    this.error = null;
    setTimeout(() => {
      if (this.oncomplete) this.oncomplete();
    }, 0);
  }
  abort() {
    if (this.onabort) this.onabort();
  }
  objectStore() {
    return new FakeObjectStore(this.data);
  }
}

class FakeDatabase {
  constructor(data) {
    this.data = data;
    this.objectStoreNames = { contains: (name) => name === "pending_scores" };
  }
  createObjectStore() {
    return new FakeObjectStore(this.data);
  }
  transaction() {
    return new FakeTransaction(this.data);
  }
}

function installFakeIndexedDb() {
  const databases = new Map();
  global.indexedDB = {
    open(name) {
      const request = new FakeRequest();
      request.onupgradeneeded = null;
      queueMicrotask(() => {
        if (!databases.has(name)) databases.set(name, new Map());
        const db = new FakeDatabase(databases.get(name));
        request.result = db;
        if (request.onupgradeneeded) request.onupgradeneeded({ target: request });
        if (request.onsuccess) request.onsuccess({ target: request });
      });
      return request;
    },
    deleteDatabase(name) {
      const request = new FakeRequest();
      queueMicrotask(() => {
        databases.delete(name);
        if (request.onsuccess) request.onsuccess({ target: request });
      });
      return request;
    },
  };
}

describe("scoreOfflineQueue", () => {
  beforeEach(async () => {
    installFakeIndexedDb();
    await resetScoreQueueForTests();
  });

  test("creates a unique idempotency key that stays stable when reused", () => {
    const first = createScoreIdempotencyKey({
      eventId: "event-1",
      playerId: "p1",
      drillKey: "40yd",
      value: 5.2,
      recordedAt: "2026-12-21T00:00:00.000Z",
      nonce: "abc",
    });
    const second = createScoreIdempotencyKey({
      eventId: "event-1",
      playerId: "p1",
      drillKey: "40yd",
      value: 5.2,
      recordedAt: "2026-12-21T00:00:00.000Z",
      nonce: "abc",
    });
    const third = createScoreIdempotencyKey({
      eventId: "event-1",
      playerId: "p1",
      drillKey: "40yd",
      value: 5.2,
      recordedAt: "2026-12-21T00:00:00.000Z",
    });
    expect(first).toBe(second);
    expect(first).toContain("score:event-1:p1:40yd:5.2");
    expect(third).not.toBe(first);
  });

  test("persists pending scores and reports the exact count after reload", async () => {
    await enqueueScore({
      idempotency_key: "score:event-1:p1:40yd:5.2:t1:n1",
      event_id: "event-1",
      payload: { player_id: "p1", value: 5.2 },
      created_at: "2026-12-21T00:00:01.000Z",
    });
    await enqueueScore({
      idempotency_key: "score:event-1:p2:40yd:5.4:t2:n2",
      event_id: "event-1",
      payload: { player_id: "p2", value: 5.4 },
      created_at: "2026-12-21T00:00:02.000Z",
    });
    await enqueueScore({
      idempotency_key: "score:event-2:p9:40yd:5.1:t3:n3",
      event_id: "event-2",
      payload: { player_id: "p9", value: 5.1 },
      created_at: "2026-12-21T00:00:03.000Z",
    });

    expect(await countPendingScores("event-1")).toBe(2);
    const listed = await listPendingScores("event-1");
    expect(listed.map((item) => item.payload.player_id)).toEqual(["p1", "p2"]);
  });

  test("flush removes successful items and keeps retryable failures queued", async () => {
    await enqueueScore({
      idempotency_key: "k1",
      event_id: "event-1",
      payload: { player_id: "p1" },
      created_at: "2026-12-21T00:00:01.000Z",
    });
    await enqueueScore({
      idempotency_key: "k2",
      event_id: "event-1",
      payload: { player_id: "p2" },
      created_at: "2026-12-21T00:00:02.000Z",
    });

    const submitFn = jest
      .fn()
      .mockResolvedValueOnce({ data: { id: "r1" } })
      .mockRejectedValueOnce({ message: "Network Error" });

    const result = await flushScoreQueue({ eventId: "event-1", submitFn });
    expect(result.flushed).toHaveLength(1);
    expect(result.remaining).toBe(1);
    expect(await countPendingScores("event-1")).toBe(1);
    expect(submitFn.mock.calls[0][0]).toEqual({ player_id: "p1" });
  });

  test("forced retry reuses the same idempotency key", async () => {
    const key = "score:event-1:p1:40yd:5.2:t1:n1";
    await enqueueScore({
      idempotency_key: key,
      event_id: "event-1",
      payload: { player_id: "p1", idempotency_key: key },
      created_at: "2026-12-21T00:00:01.000Z",
    });

    const submitFn = jest
      .fn()
      .mockRejectedValueOnce({ message: "Network Error" })
      .mockResolvedValueOnce({ data: { id: "r1", idempotent_replay: true } });

    await flushScoreQueue({ eventId: "event-1", submitFn });
    expect(await countPendingScores("event-1")).toBe(1);

    const second = await flushScoreQueue({ eventId: "event-1", submitFn });
    expect(second.remaining).toBe(0);
    expect(submitFn.mock.calls[0][0].idempotency_key).toBe(key);
    expect(submitFn.mock.calls[1][0].idempotency_key).toBe(key);
  });

  test("removePendingScore drops a queued item", async () => {
    await enqueueScore({
      idempotency_key: "k1",
      event_id: "event-1",
      payload: { player_id: "p1" },
    });
    await removePendingScore("k1");
    expect(await countPendingScores("event-1")).toBe(0);
  });

  test("classifies network failures as retryable", () => {
    expect(isRetryableNetworkError({ message: "Network Error", isAxiosError: true })).toBe(true);
    expect(isRetryableNetworkError({ code: "ECONNABORTED" })).toBe(true);
    expect(isRetryableNetworkError({ response: { status: 503 } })).toBe(true);
    expect(isRetryableNetworkError({ response: { status: 400 } })).toBe(false);
    expect(isRetryableNetworkError(new Error("queue write failed"))).toBe(false);
  });
});
