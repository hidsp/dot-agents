// Test modules opt into explicit fixtures with vi.stubGlobal("fetch", ...).
globalThis.fetch = async () => {
  throw new Error("Network requests are disabled in tests. Supply a fetch fixture.");
};
