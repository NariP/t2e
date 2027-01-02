import services from "../../../src-tauri/declarations/notice-services.json" with { type: "json" };

export function noticeService(id: string) {
  return services.find((service) => service.id === id || service.aliases?.includes(id));
}
