import { describe, it, expect } from "vitest";
import { imageKeyFromUrl, isVercelBlobUrl, R2ImageStorage, type R2BucketLike } from "./image-storage";

describe("isVercelBlobUrl", () => {
  it("acepta una URL real del store", () => {
    expect(
      isVercelBlobUrl("https://abc123.public.blob.vercel-storage.com/u/user-1/foto.webp"),
    ).toBe(true);
  });

  it("rechaza hosts ajenos", () => {
    expect(isVercelBlobUrl("https://ajena.example/foto.png")).toBe(false);
    expect(isVercelBlobUrl("https://vercel-storage.com/foto.png")).toBe(false);
  });

  it("rechaza el host que solo termina parecido", () => {
    // Sin el punto del sufijo, este dominio de un atacante pasaría el filtro.
    expect(isVercelBlobUrl("https://evilblob.vercel-storage.com/x.png")).toBe(false);
  });

  it("rechaza el sufijo puesto en la ruta o en la query", () => {
    expect(isVercelBlobUrl("https://evil.example/.blob.vercel-storage.com/x.png")).toBe(false);
    expect(isVercelBlobUrl("https://evil.example/?x=.blob.vercel-storage.com")).toBe(false);
  });

  it("rechaza esquemas que no son https", () => {
    expect(isVercelBlobUrl("http://abc.public.blob.vercel-storage.com/x.png")).toBe(false);
    expect(isVercelBlobUrl("file:///etc/passwd")).toBe(false);
    expect(isVercelBlobUrl("data:image/png;base64,AAAA")).toBe(false);
  });

  it("rechaza objetivos internos típicos de SSRF", () => {
    expect(isVercelBlobUrl("http://169.254.169.254/latest/meta-data/")).toBe(false);
    expect(isVercelBlobUrl("http://localhost:3000/api/admin")).toBe(false);
  });

  it("rechaza lo que no es una URL", () => {
    expect(isVercelBlobUrl("")).toBe(false);
    expect(isVercelBlobUrl("/relativa/foto.png")).toBe(false);
    expect(isVercelBlobUrl("no es una url")).toBe(false);
  });

  it("no distingue mayúsculas en el host", () => {
    expect(isVercelBlobUrl("https://ABC.public.BLOB.VERCEL-STORAGE.COM/x.png")).toBe(true);
  });
});

describe("imageKeyFromUrl", () => {
  const SITE = "https://www.usekino.dev";
  const KEY = "u/pd71atywffxcvjddjz3rtzfzzn8ds9bd/46155451-f197-48eb-9139-82b0d7e2c443.webp";

  it("reconoce la URL nueva, servida por el propio sitio", () => {
    expect(imageKeyFromUrl(`${SITE}/${KEY}`, SITE)).toBe(KEY);
  });

  it("reconoce la URL vieja de Vercel Blob con la misma clave", () => {
    // Las imágenes subidas antes de la mudanza se copiaron a R2 con su ruta.
    expect(imageKeyFromUrl(`https://dkujga0zeeil6ptj.public.blob.vercel-storage.com/${KEY}`, SITE)).toBe(KEY);
  });

  it("rechaza otro host aunque la ruta tenga forma de clave", () => {
    expect(imageKeyFromUrl(`https://ajena.example/${KEY}`, SITE)).toBeNull();
    expect(imageKeyFromUrl(`http://www.usekino.dev/${KEY}`, SITE)).toBeNull();
  });

  it("rechaza rutas que no son una clave de imagen", () => {
    // `..` literal lo resuelve `URL`; codificado llega tal cual y se rechaza.
    expect(imageKeyFromUrl(`${SITE}/u/a/%2E%2E/c.webp`, SITE)).toBeNull();
    expect(imageKeyFromUrl(`${SITE}/u/a/b/c.webp`, SITE)).toBeNull();
    expect(imageKeyFromUrl(`${SITE}/api/uploads`, SITE)).toBeNull();
    expect(imageKeyFromUrl("no es una url", SITE)).toBeNull();
  });
});

describe("R2ImageStorage", () => {
  const SITE = "https://www.usekino.dev";

  function memoryBucket() {
    const objects = new Map<string, { data: ArrayBuffer; contentType?: string; uploaded: Date }>();
    const bucket: R2BucketLike = {
      async put(key, value, options) {
        objects.set(key, { data: value, contentType: options?.httpMetadata?.contentType, uploaded: new Date() });
      },
      async get(key) {
        const o = objects.get(key);
        return o ? { arrayBuffer: async () => o.data, httpMetadata: { contentType: o.contentType } } : null;
      },
      async delete(keys) {
        for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k);
      },
      async list({ prefix }) {
        const found = [...objects.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .map(([key, o]) => ({ key, size: o.data.byteLength, uploaded: o.uploaded }));
        return { objects: found, truncated: false };
      },
    };
    return { bucket, objects };
  }

  it("sube bajo el prefijo del usuario y devuelve la URL del sitio", async () => {
    const { bucket, objects } = memoryBucket();
    const storage = new R2ImageStorage(bucket, SITE);
    const { url } = await storage.upload({
      data: new ArrayBuffer(3),
      contentType: "image/webp",
      keyPrefix: "u/user1",
      ext: "webp",
    });
    expect(url).toMatch(/^https:\/\/www\.usekino\.dev\/u\/user1\/[0-9a-f-]+\.webp$/);
    expect(storage.owns(url)).toBe(true);
    expect([...objects.keys()]).toHaveLength(1);
    expect((await storage.download(url))?.contentType).toBe("image/webp");
  });

  it("descarga una imagen vieja de Blob desde R2 sin salir a la red", async () => {
    const { bucket } = memoryBucket();
    await bucket.put("u/user1/vieja.jpg", new ArrayBuffer(5), { httpMetadata: { contentType: "image/jpeg" } });
    const storage = new R2ImageStorage(bucket, SITE);
    const got = await storage.download("https://abc.public.blob.vercel-storage.com/u/user1/vieja.jpg");
    expect(got?.data.byteLength).toBe(5);
  });

  it("lista sólo al usuario pedido, no a uno cuyo id empieza igual", async () => {
    const { bucket } = memoryBucket();
    await bucket.put("u/abc/a.webp", new ArrayBuffer(1));
    await bucket.put("u/abcd/b.webp", new ArrayBuffer(1));
    const storage = new R2ImageStorage(bucket, SITE);
    const page = await storage.list({ prefix: "u/abc" });
    expect(page.blobs.map((b) => b.url)).toEqual([`${SITE}/u/abc/a.webp`]);
    expect(page.cursor).toBeUndefined();
  });

  it("borra por URL vieja o nueva e ignora las ajenas", async () => {
    const { bucket, objects } = memoryBucket();
    await bucket.put("u/user1/a.webp", new ArrayBuffer(1));
    await bucket.put("u/user1/b.webp", new ArrayBuffer(1));
    const storage = new R2ImageStorage(bucket, SITE);
    await storage.deleteMany([
      `${SITE}/u/user1/a.webp`,
      "https://abc.public.blob.vercel-storage.com/u/user1/b.webp",
      "https://ajena.example/u/user1/c.webp",
    ]);
    expect(objects.size).toBe(0);
  });
});
