export const renderProfile = (env: Record<string, string | undefined> = process.env) =>
  env.T2E_PROFILE === "1" ? { "react-dom/client": "react-dom/profiling" } : {};
