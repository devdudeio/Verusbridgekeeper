/**
 * CacheManager — generic typed cache with TTL support.
 * Replaces react-native-cache from the original project.
 */

import { ICacheConfig, ICacheEntry } from './types';

const DEFAULT_TTL_MS = 60_000; // 60 seconds

/**
 * Entries allowed in one store before the oldest are evicted.
 *
 * Expiry alone does not bound this cache: entries are only dropped when the
 * same key is read again, and the live keys include JSON.stringify(params)
 * and `proofroot-<height>`, which are unique per call. Nothing was ever
 * re-read, so nothing ever expired and the map grew for the process's
 * lifetime.
 */
const DEFAULT_MAX_ENTRIES_PER_STORE = 1_000;

/** How often expired entries are swept out. */
const DEFAULT_PRUNE_INTERVAL_MS = 60_000;

export class CacheManager {
    private stores: Map<string, Map<string, ICacheEntry<unknown>>> = new Map();
    private config: ICacheConfig;
    private maxEntries: number;
    private pruneTimer: ReturnType<typeof setInterval> | null = null;

    constructor(config: ICacheConfig = {}) {
        this.config = config;
        this.maxEntries = config.maxEntriesPerStore ?? DEFAULT_MAX_ENTRIES_PER_STORE;
    }

    /**
     * Start sweeping expired entries. prune() existed but had no caller, so
     * expiry depended entirely on a key being read a second time.
     */
    startPruning(intervalMs: number = DEFAULT_PRUNE_INTERVAL_MS): void {
        this.stopPruning();
        this.pruneTimer = setInterval(() => this.prune(), intervalMs);
        // A cache sweep should not keep the process alive on its own.
        this.pruneTimer.unref?.();
    }

    /** Stop the periodic sweep. */
    stopPruning(): void {
        if (this.pruneTimer) {
            clearInterval(this.pruneTimer);
            this.pruneTimer = null;
        }
    }

    /** Get a value from a named store */
    get<T>(store: string, key: string): T | null {
        const storeMap = this.stores.get(store);
        if (!storeMap) return null;

        const entry = storeMap.get(key);
        if (!entry) return null;

        // Check expiration
        if (Date.now() > entry.expiresAt) {
            storeMap.delete(key);
            return null;
        }

        return entry.value as T;
    }

    /** Set a value in a named store with TTL */
    set<T>(store: string, key: string, value: T, ttlMs?: number): void {
        let storeMap = this.stores.get(store);
        if (!storeMap) {
            storeMap = new Map();
            this.stores.set(store, storeMap);
        }

        // Re-inserting moves the key to the end of the Map's iteration order,
        // so the eviction below drops the least recently written.
        storeMap.delete(key);
        storeMap.set(key, {
            value,
            expiresAt: Date.now() + (ttlMs ?? DEFAULT_TTL_MS),
        });

        if (storeMap.size > this.maxEntries) {
            const excess = storeMap.size - this.maxEntries;
            let dropped = 0;
            for (const oldest of storeMap.keys()) {
                storeMap.delete(oldest);
                if (++dropped >= excess) break;
            }
        }
    }

    /** Delete a specific key from a store */
    delete(store: string, key: string): boolean {
        const storeMap = this.stores.get(store);
        if (!storeMap) return false;
        return storeMap.delete(key);
    }

    /** Clear a specific store */
    clearStore(store: string): void {
        this.stores.delete(store);
    }

    /** Clear all caches */
    clear(): void {
        this.stores.clear();
    }

    /** Remove all expired entries from all stores */
    prune(): void {
        const now = Date.now();
        for (const [storeName, storeMap] of this.stores) {
            for (const [key, entry] of storeMap) {
                if (now > entry.expiresAt) {
                    storeMap.delete(key);
                }
            }
            if (storeMap.size === 0) {
                this.stores.delete(storeName);
            }
        }
    }

    /** Get the number of entries across all stores */
    get size(): number {
        let total = 0;
        for (const storeMap of this.stores.values()) {
            total += storeMap.size;
        }
        return total;
    }

    // --- Convenience accessors for typed sub-caches ---

    /** API response cache */
    readonly api = {
        get: <T>(key: string): T | null => this.get<T>('api', key),
        set: <T>(key: string, value: T, ttlMs?: number): void =>
            this.set('api', key, value, ttlMs ?? this.config.apiTtlMs),
        clear: (): void => this.clearStore('api'),
    };

    /**
     * Drop cached RPC answers, keeping submission guards.
     *
     * This is what a new notarization should invalidate: responses that are
     * now stale. Wiping the idempotency markers at the same moment — which a
     * blanket clear() does — removes the duplicate-submission protection
     * exactly when a resubmission is most likely.
     */
    clearResponseCaches(): void {
        this.clearStore('api');
        this.clearStore('block');
        this.clearStore('import');
    }

    /**
     * Duplicate-submission guards (last notarization txid, last import hash).
     *
     * These live in their own store because they are not cached answers: they
     * exist to stop the keeper submitting the same transaction twice. They
     * were kept in the `api` store, which BridgeService wipes wholesale on
     * every notarization event — precisely the moment a resubmission is most
     * likely — and which expires on a 60 s TTL.
     */
    readonly submissions = {
        get: <T>(key: string): T | null => this.get<T>('submissions', key),
        set: <T>(key: string, value: T): void =>
            // No TTL: an idempotency marker that expires is not one.
            this.set('submissions', key, value, Number.MAX_SAFE_INTEGER),
        clear: (): void => this.clearStore('submissions'),
    };

    /** Block data cache */
    readonly block = {
        get: <T>(key: string): T | null => this.get<T>('block', key),
        set: <T>(key: string, value: T, ttlMs?: number): void =>
            this.set('block', key, value, ttlMs ?? this.config.blockTtlMs),
        clear: (): void => this.clearStore('block'),
    };

    /** Import data cache */
    readonly import = {
        get: <T>(key: string): T | null => this.get<T>('import', key),
        set: <T>(key: string, value: T, ttlMs?: number): void =>
            this.set('import', key, value, ttlMs ?? this.config.importTtlMs),
        clear: (): void => this.clearStore('import'),
    };
}
