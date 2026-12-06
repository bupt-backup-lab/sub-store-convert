export class TtlCache {
  constructor(maxEntries = 500) {
    this.maxEntries = maxEntries
    this.store = new Map()
    this.inflight = new Map()
  }

  get(key) {
    const entry = this.store.get(key)
    if (!entry) return undefined
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key)
      return undefined
    }
    return entry.value
  }

  set(key, value, ttlMs) {
    if (!ttlMs || ttlMs <= 0) return value
    if (this.store.has(key)) {
      this.store.delete(key)
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey)
      }
    }
    this.store.set(key, {
      value,
      expiresAt: Date.now() + ttlMs,
    })
    return value
  }

  async getOrLoad(key, ttlMs, loader) {
    const cached = this.get(key)
    if (cached !== undefined) {
      return cached
    }
    if (this.inflight.has(key)) {
      return this.inflight.get(key)
    }
    const promise = (async () => {
      try {
        const value = await loader()
        this.set(key, value, ttlMs)
        return value
      } finally {
        this.inflight.delete(key)
      }
    })()
    this.inflight.set(key, promise)
    return promise
  }

  clear() {
    this.store.clear()
    this.inflight.clear()
  }
}
