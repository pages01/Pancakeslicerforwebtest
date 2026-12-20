export type SliceRequest = { type: "status" } | { type: "slice"; model: ArrayBuffer; settings: Record<string, number | string | boolean> };

self.onmessage = async (event: MessageEvent<SliceRequest>) => {
  const request = event.data;
  if (request.type === "status") {
    self.postMessage({ type: "engine-status", ready: false, message: "WebAssembly slicing engine has not been ported yet." });
    return;
  }
  self.postMessage({ type: "slice-error", message: "The browser UI is ready, but the PancakeSlicer C++ engine still needs its WebAssembly port. No G-code was generated." });
};
