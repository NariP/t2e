import { invoke } from "@tauri-apps/api/core";
import { attempt } from "../../lib/attempt";
export type MessageFile = { digest: string; name: string };
export const chunkSize = 256 * 1024;
export async function transfer(thread: string, file: File) {
  const id = await invoke<string>("media_begin", { thread, name: file.name });
  return await attempt(
    async () => {
      for (let offset = 0; offset < file.size; offset += chunkSize) {
        const chunk = await file.slice(offset, offset + chunkSize).arrayBuffer();
        await invoke("media_append", { id, offset, bytes: Array.from(new Uint8Array(chunk)) });
      }
      const item = await invoke<MessageFile>("media_finish", { id, size: file.size });
      return await invoke<MessageFile[]>("media_selection", {
        thread,
        item: { name: item.name, digest: item.digest },
        include: true,
      });
    },
    async (e) => {
      await invoke("media_abort", { id }).catch(() => {});
      throw e;
    },
  );
}
