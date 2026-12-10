import { getImageBucket, IMAGE_CACHE_CONTROL, isImageKey } from "@/features/uploads/image-storage";

/**
 * GET /u/<userId>/<archivo>: sirve una imagen o nota de voz subida, desde R2.
 *
 * La ruta es la clave del objeto en el bucket, la misma que tenía en Vercel
 * Blob. Así una URL vieja (`<store>.public.blob.vercel-storage.com/u/...`) y
 * una nueva (`<sitio>/u/...`) apuntan al mismo objeto, y pasar el contenido
 * guardado de una a otra es cambiar sólo el host.
 *
 * No pide sesión, igual que no la pedía Blob: la clave lleva un UUID que no se
 * adivina, y las imágenes se ven también en lo que se exporta y se comparte.
 * El proxy no la toca porque su matcher deja fuera toda ruta con extensión.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ userId: string; file: string }> },
) {
  const { userId, file } = await params;
  const key = `u/${userId}/${file}`;
  if (!isImageKey(key)) return new Response("Not found", { status: 404 });

  const bucket = getImageBucket();
  if (!bucket) return new Response("Storage unavailable", { status: 503 });

  const object = await bucket.get(key);
  if (!object) return new Response("Not found", { status: 404 });

  const headers = new Headers({
    "Content-Type": object.httpMetadata?.contentType ?? "application/octet-stream",
    "Cache-Control": IMAGE_CACHE_CONTROL,
    "X-Content-Type-Options": "nosniff",
  });
  if (request.method === "HEAD") return new Response(null, { headers });
  return new Response(await object.arrayBuffer(), { headers });
}
