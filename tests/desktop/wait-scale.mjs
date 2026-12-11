const scale = Number(process.env.T2E_TEST_WAIT_SCALE);
export const waitScale = Number.isFinite(scale) && scale >= 1 ? scale : 1;
