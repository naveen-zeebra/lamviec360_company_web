/** Save CSV text as a file in the browser. Adds a UTF-8 BOM (once) so Excel shows Vietnamese correctly. */
export function downloadCsv(text, filename) {
  if (typeof window === "undefined" || text == null) return;
  const body = String(text);
  const blob = new Blob([body.startsWith("\ufeff") ? body : `\ufeff${body}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function dateStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}
