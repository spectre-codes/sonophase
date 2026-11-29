import type { AnalysisSummary } from '../contracts.product'
import { isAnalysisSummary } from '../evidence'

export interface HistoryEntry {
  readonly id: string
  readonly savedAt: string
  readonly analysis: AnalysisSummary
}

const MAX_ENTRIES = 24
const MAX_ENTRY_BYTES = 100_000
const STORE = 'analyses'

export interface HistoryStore {
  save(summary: AnalysisSummary): Promise<HistoryEntry>
  list(): Promise<readonly HistoryEntry[]>
  delete(id: string): Promise<void>
}

function entryFor(analysis: AnalysisSummary): HistoryEntry {
  if (!isAnalysisSummary(analysis)) throw new TypeError('INVALID_HISTORY_ANALYSIS')
  const entry = { id: crypto.randomUUID(), savedAt: new Date().toISOString(), analysis: structuredClone(analysis) }
  if (new TextEncoder().encode(JSON.stringify(entry)).length > MAX_ENTRY_BYTES) throw new RangeError('HISTORY_ENTRY_TOO_LARGE')
  return entry
}

function newest(entries: HistoryEntry[]): HistoryEntry[] {
  return entries.sort((a, b) => b.savedAt.localeCompare(a.savedAt) || b.id.localeCompare(a.id))
}

export class MemoryHistory implements HistoryStore {
  private readonly entries = new Map<string, HistoryEntry>()

  async save(summary: AnalysisSummary): Promise<HistoryEntry> {
    const entry = entryFor(summary)
    this.entries.set(entry.id, entry)
    const overflow = newest([...this.entries.values()]).slice(MAX_ENTRIES)
    for (const old of overflow) this.entries.delete(old.id)
    return structuredClone(entry)
  }

  async list(): Promise<readonly HistoryEntry[]> {
    return structuredClone(newest([...this.entries.values()]))
  }

  async delete(id: string): Promise<void> { this.entries.delete(id) }
}

export class IndexedDbHistory implements HistoryStore {
  constructor(private readonly storage: IDBFactory = indexedDB) {}

  private async use<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>, after?: (store: IDBObjectStore, result: T) => void): Promise<T> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = this.storage.open('sonophase-private-history', 1)
      open.onupgradeneeded = () => { open.result.createObjectStore(STORE, { keyPath: 'id' }) }
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
      open.onblocked = () => reject(new Error('HISTORY_BLOCKED'))
    })
    try {
      return await new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(STORE, mode)
        const store = transaction.objectStore(STORE)
        const request = work(store)
        if (after) request.onsuccess = () => after(store, request.result)
        transaction.oncomplete = () => resolve(request.result)
        transaction.onabort = () => reject(transaction.error ?? new Error('HISTORY_ABORTED'))
        transaction.onerror = () => reject(transaction.error)
      })
    } finally {
      db.close()
    }
  }

  async save(summary: AnalysisSummary): Promise<HistoryEntry> {
    const entry = entryFor(summary)
    await this.use<HistoryEntry[]>('readwrite', store => store.getAll(), (store, entries) => {
      store.put(entry)
      for (const old of newest([...entries, entry]).slice(MAX_ENTRIES)) store.delete(old.id)
    })
    return entry
  }

  async list(): Promise<readonly HistoryEntry[]> {
    return newest((await this.use<HistoryEntry[]>('readonly', store => store.getAll()))
      .filter(entry => typeof entry.id === 'string' && typeof entry.savedAt === 'string' && isAnalysisSummary(entry.analysis)))
  }

  async delete(id: string): Promise<void> {
    await this.use('readwrite', store => store.delete(id))
  }
}
