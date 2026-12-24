const LEGACY_STORAGE_HOST = "s3.firstvds.ru";
const STORAGE_HOST = "firsts3.ru";

export function resolveStorageUri(uri?: string | null): string {
  if (!uri) return "";
  return uri.replaceAll(LEGACY_STORAGE_HOST, STORAGE_HOST);
}

export function downloadAttachedFile(uri: string, filename?: string) {
  const href = resolveStorageUri(uri);
  if (!href || typeof document === "undefined") return;

  const a = document.createElement("a");
  a.href = href;
  a.download = filename || "recu-afrue.pdf";
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  document.body.appendChild(a);
  a.click();
  a.remove();
}
