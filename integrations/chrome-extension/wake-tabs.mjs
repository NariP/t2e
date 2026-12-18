const KEEP_MS = 60_000;
const marker = /^data:text\/html,[^#]*#t2e-wake-([a-f\d]{32})$/;

function numberOf(address) {
  return typeof address === "string" ? marker.exec(address)?.[1] : undefined;
}

export function wakeNumberOf(tab) {
  const addresses = [tab?.url, tab?.pendingUrl].filter(Boolean);
  const numbers = new Set(addresses.map(numberOf));
  if (addresses.length === 0 || numbers.size !== 1) return undefined;
  return [...numbers][0];
}

export function createWakeTabs(api, now = Date.now) {
  const expected = new Map();
  let queue = Promise.resolve();
  const waiting = () => {
    for (const [number, until] of expected) if (until <= now()) expected.delete(number);
    return expected.size > 0;
  };
  async function sweep() {
    if (!waiting()) return;
    const tabs = await api.tabs.query({});
    for (const tab of tabs) {
      const number = wakeNumberOf(tab);
      if (!number || !expected.has(number)) continue;
      const sharesWindow = tabs.some(
        (other) => other.id !== tab.id && other.windowId === tab.windowId,
      );
      if (!sharesWindow) continue;
      const fresh = await api.tabs.get(tab.id).catch(() => null);
      if (!fresh || wakeNumberOf(fresh) !== number || fresh.windowId !== tab.windowId) continue;
      await api.tabs.remove(tab.id).catch(() => {});
      expected.delete(number);
    }
  }
  const run = () => {
    queue = queue.then(sweep).catch(() => {});
    return queue;
  };
  return {
    expect(numbers) {
      if (!Array.isArray(numbers)) return queue;
      for (const number of numbers)
        if (typeof number === "string" && /^[a-f\d]{32}$/.test(number))
          expected.set(number, now() + KEEP_MS);
      return run();
    },
    changed() {
      return expected.size > 0 ? run() : queue;
    },
  };
}
