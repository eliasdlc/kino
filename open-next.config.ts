import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import staticAssetsIncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache";

// Kino no usa ISR ni `revalidate`: lo único prerenderizado son las páginas
// estáticas del build (la landing, `/para/*`), y esas se leen de los assets
// del propio Worker. Un caché en R2 o KV no tendría nada que guardar.
export default defineCloudflareConfig({
  incrementalCache: staticAssetsIncrementalCache,
  enableCacheInterception: true,
});
