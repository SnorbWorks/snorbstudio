// Sketch pictures kept in the browser's own database, not localStorage
// (pictures are too big for it): the open part's pictures, by key.

const DB = 'snorbcad', STORE = 'images', ONE = 'current';

function open(): Promise<IDBDatabase> {
  return new Promise((ok, err) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => err(r.error);
  });
}

/** Keep these pictures as the open part's (replacing the last set). */
export async function putImages(images: Record<string, string>): Promise<void> {
  try {
    const db = await open();
    await new Promise<void>((ok, err) => {
      const t = db.transaction(STORE, 'readwrite');
      t.objectStore(STORE).put(images, ONE);
      t.oncomplete = () => ok();
      t.onerror = () => err(t.error);
    });
    db.close();
  } catch { /* private mode: they stay in memory and in saved files */ }
}

/** The open part's pictures from last time. */
export async function getImages(): Promise<Record<string, string>> {
  try {
    const db = await open();
    const v = await new Promise<any>((ok, err) => {
      const r = db.transaction(STORE).objectStore(STORE).get(ONE);
      r.onsuccess = () => ok(r.result);
      r.onerror = () => err(r.error);
    });
    db.close();
    return v && typeof v === 'object' ? v : {};
  } catch { return {}; }
}

/** A picture file made small enough to keep (longest side ≤ 2000 px) as a data URL, with its size in px. */
export async function readPicture(file: File): Promise<{ url: string; w: number; h: number }> {
  const src = await new Promise<string>((ok, err) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => err(r.error); r.readAsDataURL(file); });
  const img = await new Promise<HTMLImageElement>((ok, err) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => err(new Error('That file isn’t a picture this browser can read.')); i.src = src; });
  const w0 = img.naturalWidth, h0 = img.naturalHeight;
  const k = Math.min(1, 2000 / Math.max(w0, h0));
  if (k === 1 && file.size < 700_000) return { url: src, w: w0, h: h0 };
  const c = document.createElement('canvas');
  c.width = Math.round(w0 * k); c.height = Math.round(h0 * k);
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);   // see-through parts: white, as on paper
  g.drawImage(img, 0, 0, c.width, c.height);
  return { url: c.toDataURL('image/jpeg', 0.85), w: c.width, h: c.height };
}

/** A short-lived address for a data URL, so the sheet doesn't carry the whole picture in every redraw. */
const blobs = new Map<string, string>();
export function pictureUrl(key: string, data: string | undefined): string {
  if (!data) return '';
  const have = blobs.get(key);
  if (have) return have;
  const [head, b64] = data.split(',', 2);
  const type = /data:([^;]+)/.exec(head)?.[1] || 'image/png';
  const bin = atob(b64 || '');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  blobs.set(key, url);
  return url;
}
