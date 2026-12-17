import { remoteCall, remoteWorkspace } from "@/lib/workspace";
import { invoke } from "@tauri-apps/api/core";
import type { Asset } from "./WorkspaceMedia";

export async function readMediaChunk(asset: Asset, thread: string, index: number) {
  const command = asset.source ? "output_chunk" : "media_chunk";
  const args = asset.source
    ? { ...asset.source, index }
    : { thread: asset.thread ?? thread, digest: asset.digest, index };
  if (remoteWorkspace) {
    const chunk = await remoteCall<string>(command, args);
    return Uint8Array.from(atob(chunk), (c) => c.charCodeAt(0)).buffer;
  }
  const result = await invoke<ArrayBuffer | number[]>(command, args);
  return Array.isArray(result) ? Uint8Array.from(result).buffer : result;
}
