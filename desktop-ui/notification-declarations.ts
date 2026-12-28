import { notificationDeclarations } from "../src-tauri/declarations/services/index.ts";

export const notifications = Object.values(notificationDeclarations);
export const notificationIds = Object.keys(
  notificationDeclarations,
) as (keyof typeof notificationDeclarations)[];
export { notificationDeclarations };
