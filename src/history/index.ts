import type { AnalysisSummary } from '../contracts.product'
import { isAnalysisSummary, isoDate } from '../evidence/validate'
import { keys } from '../evidence/shape'

export interface HistoryEntry {
  readonly id: string
  readonly savedAt: string
  readonly analysis: AnalysisSummary
}

interface StoredEntry extends HistoryEntry {
  readonly schema: 'sonophase.history.v2'
}

const MAX_ENTRIES = 24
const MAX_ENTRY_BYTES = 100_000
const STORE = 'analyses'
const encoder = new TextEncoder()

export interface HistoryStore {
  save(summary: AnalysisSummary): Promise<HistoryEntry>
  list(): Promise<readonly HistoryEntry[]>
  delete(id: string): Promise<void>
}

function entryFor(analysis: AnalysisSummary): HistoryEntry {
  if (!isAnalysisSummary(analysis)) throw new TypeError('INVALID_HISTORY_ANALYSIS')
  const entry = { id: crypto.randomUUID(), savedAt: new Date().toISOString(), analysis: structuredClone(analysis) }
  if (encoder.encode(JSON.stringify(entry)).length > MAX_ENTRY_BYTES) throw new RangeError('HISTORY_ENTRY_TOO_LARGE')
  return entry
}

function idValid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

/** v1 records had no wrapper schema. Valid legacy analyses keep their original version. */
export function readHistoryEntry(value: unknown): HistoryEntry | null {
  try {
    if (!keys(value, ['id', 'savedAt', 'analysis'], ['schema']) || !idValid(value.id) ||
        !isoDate(value.savedAt) || !isAnalysisSummary(value.analysis)) return null
    if (Object.hasOwn(value, 'schema') ? value.schema !== 'sonophase.history.v2' : value.analysis.version !== '0.1.0') return null
    const entry = { id: value.id, savedAt: value.savedAt, analysis: value.analysis }
    return encoder.encode(JSON.stringify(value)).length <= MAX_ENTRY_BYTES ? entry : null
  } catch { return null }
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

  private async use<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => Promise<T>): Promise<T> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = this.storage.open('sonophase-private-history', 1)
      let blocked = false
      open.onupgradeneeded = () => { open.result.createObjectStore(STORE, { keyPath: 'id' }) }
      open.onsuccess = () => { if (blocked) open.result.close(); else resolve(open.result) }
      open.onerror = () => reject(open.error)
      open.onblocked = () => { blocked = true; reject(new Error('HISTORY_BLOCKED')) }
    })
    try {
      const transaction = db.transaction(STORE, mode)
      const done = new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve()
        transaction.onabort = () => reject(transaction.error ?? new Error('HISTORY_ABORTED'))
        transaction.onerror = () => reject(transaction.error)
      })
      const [result] = await Promise.all([work(transaction.objectStore(STORE)), done])
      return result
    } finally {
      db.close()
    }
  }

  /** Read one record at a time. The top set remains bounded if a database was externally modified. */
  private scan(store: IDBObjectStore, collect: (items: HistoryEntry[]) => void): Promise<HistoryEntry[]> {
    return new Promise((resolve, reject) => {
      const entries: HistoryEntry[] = []
      const request = store.openCursor()
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) { collect(entries); resolve(entries); return }
        const entry = readHistoryEntry(cursor.value)
        if (entry) {
          entries.push(entry)
          newest(entries)
          collect(entries)
        }
        cursor.continue()
      }
    })
  }

  async save(summary: AnalysisSummary): Promise<HistoryEntry> {
    const entry = entryFor(summary)
    await this.use('readwrite', store => {
      const record: StoredEntry = { ...entry, schema: 'sonophase.history.v2' }
      store.put(record)
      return this.scan(store, entries => {
        while (entries.length > MAX_ENTRIES) store.delete(entries.pop()!.id)
      })
    })
    return entry
  }

  async list(): Promise<readonly HistoryEntry[]> {
    return this.use('readonly', store => this.scan(store, entries => { entries.length = Math.min(entries.length, MAX_ENTRIES) }))
  }

  async delete(id: string): Promise<void> {
    await this.use('readwrite', store => new Promise<void>((resolve, reject) => {
      const request = store.delete(id)
      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error)
    }))
  }
}
