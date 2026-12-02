// Shared redaction logic: used by the web page and by the Node test.
export const URL_RE = /(https?:\/\/|www\.)\S+/i;

function lines(page) {
  const st = page.toStructuredText("preserve-whitespace");
  const j = JSON.parse(st.asJSON());
  st.destroy?.();
  const out = [];
  for (const b of j.blocks || []) for (const l of b.lines || []) {
    const t = (l.text || "").trim();
    if (t) out.push({ text: t, x0: l.bbox.x, y0: l.bbox.y, x1: l.bbox.x + l.bbox.w, y1: l.bbox.y + l.bbox.h });
  }
  return out;
}

// opts: { labels: ["Username:"], urls: true, metadata: true, black: false }
export function redactPdf(mupdf, bytes, opts) {
  const labels = (opts.labels || []).map(s => s.trim().toLowerCase()).filter(Boolean);
  const doc = mupdf.Document.openDocument(bytes, "application/pdf").asPDF();
  if (!doc) throw new Error("This file is not a readable PDF.");
  const found = [];
  const n = doc.countPages();
  for (let i = 0; i < n; i++) {
    const page = doc.loadPage(i);
    const ls = lines(page);
    const hits = new Set();
    for (const l of ls) {
      const low = l.text.toLowerCase();
      if (labels.some(lb => low === lb || low.startsWith(lb + " ") || low === lb.replace(/:$/, ""))) {
        const mid = (l.y0 + l.y1) / 2;
        const row = ls.filter(o => o.y0 <= mid && mid <= o.y1);
        row.forEach(o => hits.add(o));
        found.push({ page: i + 1, kind: "line", text: row.map(o => o.text).join(" ") });
      } else if (opts.urls && URL_RE.test(l.text)) {
        hits.add(l);
        found.push({ page: i + 1, kind: "link", text: l.text });
      }
    }
    for (const h of hits) {
      const a = page.createAnnotation("Redact");
      a.setRect([h.x0 - 0.5, h.y0 - 0.5, h.x1 + 0.5, h.y1 + 0.5]);
    }
    if (opts.urls) for (const lk of page.getLinks()) {
      if (/^(https?:|www\.)/i.test(lk.getURI() || "")) page.deleteLink(lk);
    }
    if (hits.size) page.applyRedactions(!!opts.black, 0, 0, 0); // remove text only; keep images & table lines
  }
  if (opts.metadata) {
    for (const k of ["info:Title", "info:Author", "info:Subject", "info:Keywords", "info:Creator", "info:Producer"]) {
      try { doc.setMetaData(k, ""); } catch {}
    }
  }
  const out = doc.saveToBuffer("garbage=4,compress,clean").asUint8Array().slice();

  // Verify: re-open and make sure nothing that should be gone is still there
  const chk = mupdf.Document.openDocument(out, "application/pdf");
  let text = "";
  for (let i = 0; i < chk.countPages(); i++) {
    for (const l of lines(chk.loadPage(i))) text += l.text.toLowerCase() + "\n";
  }
  const leftovers = [];
  if (opts.urls && URL_RE.test(text)) leftovers.push("website link");
  for (const lb of labels) if (text.split("\n").some(t => t === lb || t.startsWith(lb + " "))) leftovers.push(lb);
  for (const f of found) if (f.kind === "link" && text.includes(f.text.toLowerCase())) leftovers.push(f.text);

  return { bytes: out, pages: n, found, verified: leftovers.length === 0, leftovers, doc: chk };
}
