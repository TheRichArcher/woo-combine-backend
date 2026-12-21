const DB_NAME = "woo-combine-score-queue";
const STORE_NAME = "pending_scores";
const DB_VERSION = 1;

let dbPromise = null;
let memoryStore = null;

function hasIndexedDb() {
  return typeof indexedDB !== "undefined" && indexedDB !== null;
}

function openDatabase() {
  if (!hasIndexedDb()) {
    if (!memoryStore) memoryStore = new Map();
    return Promise.resolve(null);
  }
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, {
            keyPath: "idempotency_key",
          });
          store.createIndex("event_id", "event_id", { unique: false });
          store.createIndex("created_at", "created_at", { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        dbPromise = null;
        reject(request.error || new Error("Failed to open score queue"));
      };
    });
  }
  return dbPromise;
}

function runStore(mode, executor) {
  return openDatabase().then((db) => {
    if (!db) {
      return executor({
        memory: true,
        store: memoryStore,
      });
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      const store = tx.objectStore(STORE_NAME);
      let value;
      let executorError = null;
      tx.oncomplete = () => {
        if (executorError) reject(executorError);
        else resolve(value);
      };
      tx.onerror = () =>
        reject(tx.error || new Error("Score queue transaction failed"));
      tx.onabort = () =>
        reject(tx.error || new Error("Score queue transaction aborted"));
      Promise.resolve(executor({ memory: false, store, tx }))
        .then((result) => {
          value = result;
        })
        .catch((error) => {
          executorError = error;
          try {
            tx.abort();
          } catch {
            reject(error);
          }
        });
    });
  });
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error || new Error("Score queue request failed"));
  });
}

function sortByCreatedAt(items) {
  return [...items].sort((a, b) =>
    String(a.created_at || "").localeCompare(String(b.created_at || ""))
  );
}

export function createScoreIdempotencyKey({
  eventId,
  playerId,
  drillKey,
  value,
  recordedAt,
  nonce,
} = {}) {
  const unique =
    nonce ||
    (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
  return [
    "score",
    eventId || "event",
    playerId || "player",
    drillKey || "drill",
    value === null || value === undefined ? "na" : String(value),
    recordedAt || "time",
    unique,
  ].join(":");
}

export function isRetryableNetworkError(error) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return true;
  }
  if (!error) return false;
  if (error.code === "ECONNABORTED") return true;
  const message = String(error.message || "").toLowerCase();
  if (message.includes("network error") || message.includes("timeout")) {
    return true;
  }
  if (!error.response) {
    return Boolean(
      error.isAxiosError ||
        error.code === "ERR_NETWORK" ||
        error.request
    );
  }
  const status = error.response.status;
  return status === 408 || status === 429 || status === 502 || status === 503 || status === 504;
}

export async function enqueueScore(entry) {
  if (!entry?.idempotency_key) {
    throw new Error("idempotency_key is required");
  }
  const record = {
    ...entry,
    created_at: entry.created_at || new Date().toISOString(),
    attempts: entry.attempts || 0,
    status: entry.status || "pending",
  };
  await runStore("readwrite", async ({ memory, store }) => {
    if (memory) {
      store.set(record.idempotency_key, record);
      return record;
    }
    await requestToPromise(store.put(record));
    return record;
  });
  return record;
}

export async function getPendingScore(idempotencyKey) {
  return runStore("readonly", async ({ memory, store }) => {
    if (memory) return store.get(idempotencyKey) || null;
    const result = await requestToPromise(store.get(idempotencyKey));
    return result || null;
  });
}

export async function listPendingScores(eventId) {
  const items = await runStore("readonly", async ({ memory, store }) => {
    if (memory) return Array.from(store.values());
    if (eventId) {
      const index = store.index("event_id");
      return requestToPromise(index.getAll(eventId));
    }
    return requestToPromise(store.getAll());
  });
  const filtered = eventId
    ? items.filter((item) => item.event_id === eventId)
    : items;
  return sortByCreatedAt(filtered);
}

export async function countPendingScores(eventId) {
  const items = await listPendingScores(eventId);
  return items.length;
}

export async function removePendingScore(idempotencyKey) {
  await runStore("readwrite", async ({ memory, store }) => {
    if (memory) {
      store.delete(idempotencyKey);
      return;
    }
    await requestToPromise(store.delete(idempotencyKey));
  });
}

export async function markPendingAttempt(idempotencyKey, patch = {}) {
  const current = await getPendingScore(idempotencyKey);
  if (!current) return null;
  const next = {
    ...current,
    ...patch,
    attempts: (current.attempts || 0) + 1,
  };
  await enqueueScore(next);
  return next;
}

export async function flushScoreQueue({ eventId, submitFn } = {}) {
  if (typeof submitFn !== "function") {
    throw new Error("submitFn is required");
  }
  const pending = await listPendingScores(eventId);
  const flushed = [];
  const failed = [];

  for (const item of pending) {
    try {
      const response = await submitFn(item.payload, item);
      await removePendingScore(item.idempotency_key);
      flushed.push({ item, response });
    } catch (error) {
      await markPendingAttempt(item.idempotency_key, {
        last_error: error?.message || "submit failed",
      });
      if (isRetryableNetworkError(error)) {
        failed.push({ item, error, retryable: true });
        break;
      }
      failed.push({ item, error, retryable: false });
    }
  }

  const remaining = await countPendingScores(eventId);
  return { flushed, failed, remaining };
}

export async function resetScoreQueueForTests() {
  dbPromise = null;
  memoryStore = new Map();
  if (!hasIndexedDb()) return;
  await new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () =>
      reject(request.error || new Error("Failed to reset score queue"));
    request.onblocked = () => resolve();
  });
}
