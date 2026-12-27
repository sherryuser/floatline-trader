/**
 * Where the extension's token is kept: the extension origin's own IndexedDB
 * (`chrome-extension://<id>`), read and written by the background worker alone. A content script
 * runs in the page's origin, so it cannot open this database at all, whatever the browser's
 * storage settings say, from the first moment after a restart.
 */
const DATABASE = 'floatline-extension';
const STORE = 'secrets';
const TOKEN_KEY = 'extensionToken';

function request<T>(work: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    work.onsuccess = () => {
      resolve(work.result);
    };
    work.onerror = () => {
      reject(work.error ?? new Error('IndexedDB request failed'));
    };
  });
}

function open(factory: IDBFactory): Promise<IDBDatabase> {
  const opening = factory.open(DATABASE, 1);
  opening.onupgradeneeded = () => {
    opening.result.createObjectStore(STORE);
  };
  return request(opening);
}

async function inStore<T>(
  factory: IDBFactory,
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const database = await open(factory);
  try {
    const transaction = database.transaction(STORE, mode);
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => {
        resolve();
      };
      transaction.onerror = () => {
        reject(transaction.error ?? new Error('IndexedDB transaction failed'));
      };
    });
    const result = await request(work(transaction.objectStore(STORE)));
    // A write counts only once it is committed.
    await done;
    return result;
  } finally {
    database.close();
  }
}

export interface TokenStore {
  read(): Promise<unknown>;
  write(token: string): Promise<void>;
  remove(): Promise<void>;
}

export function indexedDbTokenStore(factory: IDBFactory = indexedDB): TokenStore {
  return {
    read: () => inStore(factory, 'readonly', (store) => store.get(TOKEN_KEY)),
    write: async (token) => {
      await inStore(factory, 'readwrite', (store) => store.put(token, TOKEN_KEY));
    },
    remove: async () => {
      await inStore(factory, 'readwrite', (store) => store.delete(TOKEN_KEY));
    },
  };
}
