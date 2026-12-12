export function isMacDesktopOverlay({
  tauri,
  remote,
  pet,
  platform,
}: {
  tauri: boolean;
  remote: boolean;
  pet: boolean;
  platform: string;
}): boolean {
  return tauri && !remote && !pet && /mac/i.test(platform);
}

export function applyWindowChrome(doc: Pick<Document, "documentElement">, enabled: boolean): void {
  const { dataset } = doc.documentElement;
  if (enabled) dataset.windowChrome = "macos-overlay";
  else Reflect.deleteProperty(dataset, "windowChrome");
}
