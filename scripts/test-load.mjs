function testConcurrency(wanted, busy) {
  if (Number.isInteger(wanted) && wanted > 0) return wanted;
  if (busy >= 2) return 1;
  if (busy >= 1) return 2;
  return 4;
}

export function testPacing({ load, cores, env = {} }) {
  const busy = cores > 0 ? load / cores : 0;
  const wanted = Number(env.T2E_TEST_CONCURRENCY);
  const concurrency = testConcurrency(wanted, busy);
  const scaled = Number(env.T2E_TEST_WAIT_SCALE);
  const waitScale =
    Number.isFinite(scaled) && scaled >= 1 ? scaled : Math.min(4, Math.max(1, Math.ceil(busy)));
  return { busy, concurrency, waitScale, timeout: 120000 * waitScale };
}
