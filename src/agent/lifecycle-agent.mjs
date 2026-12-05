import { Agent } from './agent.mjs';
import { settle } from './discover.mjs';

const isNavigationContextError = (e) => /execution context was destroyed|target page, context or browser has been closed|frame was detached|navigation/i.test(String(e?.message || e));

// Turn redirect/context races into an explicit, bounded observation.
// It does not retry actions, weaken policy, or invent a successful outcome.
export class LifecycleSafeAgent extends Agent {
  async restore(baseKey, openedNew) {
    try {
      return await super.restore(baseKey, openedNew);
    } catch (e) {
      if (!isNavigationContextError(e)) throw e;
      await this.page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
      await settle(this.page, 300, 1500, true).catch(() => {});
      const current = await this.stateKey().catch(() => null);
      return {
        how: 'navigation-context-recovered',
        ok: !!current && current.hash === baseKey.hash,
        lifecycle_error: String(e.message || e).slice(0, 300),
        current_url: this.page.url(),
      };
    }
  }

  async explore(options = {}) {
    try {
      return await super.explore(options);
    } catch (e) {
      if (!isNavigationContextError(e)) throw e;
      await this.page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
      await settle(this.page, 300, 1500, true).catch(() => {});
      return {
        results: [],
        base: await this.stateKey().catch(() => ({ hash: null, url: this.page.url(), keys: [] })),
        noise: null,
        ms: 0,
        lifecycle: { recovered: true, error: String(e.stack || e).slice(0, 600), url: this.page.url() },
      };
    }
  }
}
