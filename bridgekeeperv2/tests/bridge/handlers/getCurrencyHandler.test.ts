/**
 * getcurrency caching.
 *
 * The cache key was the constant string 'getCurrency', so the first currency
 * asked for was returned for every other one until the entry expired. That
 * is a cache returning a wrong answer, not a stale one.
 */

import { describe, it, expect, vi } from 'vitest';
import { GetCurrencyHandler } from '../../../src/bridge/handlers/GetCurrencyHandler';
import { createMockDeps } from './helpers';

const VETH = 'iCtawpxUiCc2sEupt7Z4u8SDAncGZpgSKm';
const BRIDGE = 'iSojYsotVzXz4wh2eJriASGo6UidJDDhL2';

describe('GetCurrencyHandler caching', () => {
    it('keys the cache on the requested currency', async () => {
        const deps = createMockDeps();
        const handler = new GetCurrencyHandler(deps);
        vi.spyOn(console, 'error').mockImplementation(() => {});

        // Both calls fail identically (the mock returns '0x'), but what
        // matters is which key each one consulted.
        await handler.handle([VETH]).catch(() => undefined);
        await handler.handle([BRIDGE]).catch(() => undefined);

        const keys = (
            deps.cache.api.get as unknown as { mock: { calls: string[][] } }
        ).mock.calls.map((c) => c[0]);

        expect(keys).toContain(`getCurrency:${VETH}`);
        expect(keys).toContain(`getCurrency:${BRIDGE}`);
        // The constant key that made every currency share one entry.
        expect(keys).not.toContain('getCurrency');
    });

    it('returns a cached entry only for the same currency', async () => {
        const deps = createMockDeps();
        const cached = { currencyid: VETH, name: 'vETH' };
        (
            deps.cache.api.get as unknown as {
                mockImplementation: (f: (k: string) => unknown) => void;
            }
        ).mockImplementation((key: string) => (key === `getCurrency:${VETH}` ? cached : null));

        const handler = new GetCurrencyHandler(deps);
        await expect(handler.handle([VETH])).resolves.toBe(cached);

        // A different currency must not be served the cached one.
        await expect(handler.handle([BRIDGE])).rejects.toThrow();
    });

    it('requires a currency argument', async () => {
        const handler = new GetCurrencyHandler(createMockDeps());
        await expect(handler.handle([])).rejects.toThrow(/requires/);
    });
});
