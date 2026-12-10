import { getCloudflareContext } from "@opennextjs/cloudflare";
import { SITE_URL } from "@/shared/lib/site-url";

/**
 * Prefijo de todas las imágenes de un usuario dentro del store.
 *
 * Vive aquí y no en el llamador porque lo comparten dos operaciones opuestas: la
 * subida escribe bajo este prefijo y el barrido de huérfanas lista por él. Si los
 * dos dejaran de coincidir, el barrido no vería nada del usuario: o, peor, vería
 * lo de otro.
 */
export function userKeyPrefix(userId: string): string {
  return `u/${userId}`;
}

/**
 * Abstracción de almacenamiento de imágenes (Writing W2, §5.3). El resto de la app
 * habla con esta interfaz, nunca con el bucket directamente. Hoy la implementa
 * Cloudflare R2; antes la implementaba Vercel Blob, y el cambio fue sólo el
 * adapter de abajo.
 */
export interface ImageStorage {
  upload(input: {
    data: ArrayBuffer | Buffer;
    contentType: string;
    /** Prefijo de ruta para aislar por usuario (p. ej. `u/<userId>`). */
    keyPrefix: string;
    /** Extensión sin punto (webp, png…). */
    ext: string;
  }): Promise<{ url: string }>;
  delete(url: string): Promise<void>;
  /**
   * ¿Esta URL la sirve este store? Distinguir lo propio de lo ajeno es lo que
   * permite descargar sin exponerse a SSRF: el contenido del usuario puede
   * apuntar a cualquier host, y el servidor solo debe traerse lo suyo.
   */
  owns(url: string): boolean;
  /** Descarga un blob propio. `null` si no existe o no responde. */
  download(url: string): Promise<{ data: ArrayBuffer; contentType: string } | null>;
  /**
   * Lista una página de blobs bajo un prefijo. `cursor` ausente en la respuesta
   * significa que no queda nada más.
   */
  list(input: { prefix: string; cursor?: string }): Promise<{
    blobs: StoredBlob[];
    cursor?: string;
  }>;
  /** Borra varios blobs de una vez. */
  deleteMany(urls: string[]): Promise<void>;
}

export interface StoredBlob {
  url: string;
  size: number;
  uploadedAt: Date;
}

/**
 * ¿La URL apunta a un store de Vercel Blob? Las imágenes subidas antes de la
 * mudanza a Cloudflare siguen guardadas en el contenido con esa URL, y sus
 * objetos se copiaron a R2 con la misma ruta, así que siguen siendo propias.
 * Se compara el sufijo **con el punto delante**: sin él, un host del estilo
 * `evilblob.vercel-storage.com` pasaría el filtro.
 */
export function isVercelBlobUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return false;
    // Los stores sirven desde `<storeId>.public.blob.vercel-storage.com`.
    return parsed.hostname.toLowerCase().endsWith(".blob.vercel-storage.com");
  } catch {
    return false;
  }
}

/** Una clave del bucket: `u/<userId>/<archivo>`, sin más niveles ni `..`. */
const KEY_PATTERN = /^u\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\.[a-z0-9]+$/;

export function isImageKey(key: string): boolean {
  return KEY_PATTERN.test(key);
}

/**
 * La clave en el bucket de una URL propia, o `null` si la URL no es del store.
 *
 * Son propias dos formas, y las dos guardan la clave como ruta:
 *  - la de ahora, `<sitio>/u/<userId>/<archivo>`, que sirve
 *    `src/app/u/[userId]/[file]/route.ts` desde R2;
 *  - la de antes, `https://<store>.public.blob.vercel-storage.com/u/...`.
 *
 * Por eso el barrido de huérfanas, que compara rutas (`toBlobKey`), reconoce
 * igual una imagen vieja y una nueva.
 */
export function imageKeyFromUrl(url: string, siteUrl: string = SITE_URL): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const own = isVercelBlobUrl(url) || isSiteUrl(parsed, siteUrl);
  if (!own) return null;
  const key = decodeURIComponent(parsed.pathname).replace(/^\//, "");
  return isImageKey(key) ? key : null;
}

function isSiteUrl(parsed: URL, siteUrl: string): boolean {
  try {
    const site = new URL(siteUrl);
    // `http` sólo vale cuando el propio sitio es `http`, que es el caso de local.
    return parsed.protocol === site.protocol && parsed.host.toLowerCase() === site.host.toLowerCase();
  } catch {
    return false;
  }
}

/** La URL pública de una clave: la ruta que la sirve desde el bucket. */
export function imageUrlForKey(key: string, siteUrl: string = SITE_URL): string {
  return `${siteUrl.replace(/\/$/, "")}/${key}`;
}

/**
 * Lo que este adapter usa de un binding de R2. Declararlo aquí, en vez de traer
 * los tipos globales de Workers, deja probarlo con un objeto en memoria y no
 * mezcla los tipos del runtime de Cloudflare con los del DOM en todo el proyecto.
 */
export interface R2BucketLike {
  put(
    key: string,
    value: ArrayBuffer,
    options?: { httpMetadata?: { contentType?: string; cacheControl?: string } },
  ): Promise<unknown>;
  get(key: string): Promise<{
    arrayBuffer(): Promise<ArrayBuffer>;
    httpMetadata?: { contentType?: string };
  } | null>;
  delete(keys: string | string[]): Promise<void>;
  list(options: { prefix: string; cursor?: string; limit?: number }): Promise<{
    objects: Array<{ key: string; size: number; uploaded: Date }>;
    truncated: boolean;
    cursor?: string;
  }>;
}

/** Un año e inmutable: la clave lleva un UUID y nunca se reescribe. */
export const IMAGE_CACHE_CONTROL = "public, max-age=31536000, immutable";

export class R2ImageStorage implements ImageStorage {
  constructor(
    private bucket: R2BucketLike,
    private siteUrl: string = SITE_URL,
  ) {}

  async upload(input: {
    data: ArrayBuffer | Buffer;
    contentType: string;
    keyPrefix: string;
    ext: string;
  }): Promise<{ url: string }> {
    const key = `${input.keyPrefix}/${crypto.randomUUID()}.${input.ext}`;
    const data =
      input.data instanceof ArrayBuffer
        ? input.data
        : (input.data.buffer.slice(
            input.data.byteOffset,
            input.data.byteOffset + input.data.byteLength,
          ) as ArrayBuffer);
    await this.bucket.put(key, data, {
      httpMetadata: { contentType: input.contentType, cacheControl: IMAGE_CACHE_CONTROL },
    });
    return { url: imageUrlForKey(key, this.siteUrl) };
  }

  async delete(url: string): Promise<void> {
    const key = imageKeyFromUrl(url, this.siteUrl);
    if (key) await this.bucket.delete(key);
  }

  owns(url: string): boolean {
    return imageKeyFromUrl(url, this.siteUrl) !== null;
  }

  async list(input: { prefix: string; cursor?: string }): Promise<{
    blobs: StoredBlob[];
    cursor?: string;
  }> {
    // Con la barra al final: `u/abc` a secas también encontraría `u/abcd/...`.
    const prefix = input.prefix.endsWith("/") ? input.prefix : `${input.prefix}/`;
    const page = await this.bucket.list({ prefix, cursor: input.cursor, limit: 1000 });
    return {
      blobs: page.objects.map((o) => ({
        url: imageUrlForKey(o.key, this.siteUrl),
        size: o.size,
        uploadedAt: new Date(o.uploaded),
      })),
      cursor: page.truncated ? page.cursor : undefined,
    };
  }

  async deleteMany(urls: string[]): Promise<void> {
    const keys = urls
      .map((url) => imageKeyFromUrl(url, this.siteUrl))
      .filter((key): key is string => key !== null);
    if (keys.length === 0) return;
    await this.bucket.delete(keys);
  }

  /** Lee del bucket por clave: nunca sale a la red, así que no hay SSRF posible. */
  async download(url: string): Promise<{ data: ArrayBuffer; contentType: string } | null> {
    const key = imageKeyFromUrl(url, this.siteUrl);
    if (!key) return null;
    const object = await this.bucket.get(key);
    if (!object) return null;
    return {
      data: await object.arrayBuffer(),
      contentType: object.httpMetadata?.contentType ?? "application/octet-stream",
    };
  }
}

/**
 * El bucket de imágenes del Worker (`KINO_IMAGES` en `wrangler.jsonc`), o `null`
 * fuera de Cloudflare. En `pnpm dev` lo simula `initOpenNextCloudflareForDev`
 * desde `next.config.ts`.
 */
export function getImageBucket(): R2BucketLike | null {
  try {
    const env = getCloudflareContext().env as unknown as { KINO_IMAGES?: R2BucketLike };
    return env.KINO_IMAGES ?? null;
  } catch {
    return null;
  }
}

/**
 * Devuelve el storage activo, o `null` si no hay bucket. Los llamadores degradan
 * con gracia: sin storage, la subida responde 503 y la UI recae en imágenes por URL.
 */
export function getImageStorage(): ImageStorage | null {
  const bucket = getImageBucket();
  return bucket ? new R2ImageStorage(bucket) : null;
}
