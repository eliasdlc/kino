import * as Sentry from "@sentry/nextjs/cloudflare";
import handler from "./.open-next/worker.js";
import { sentryWorkerOptions } from "./src/shared/observability/sentry-options";

// Este fichero lo compila wrangler (esbuild), no `tsc`: importa el Worker que
// genera `opennextjs-cloudflare build`, que no existe antes del build. Por eso
// está fuera de `tsconfig.json`.

// Las clases de Durable Object que exporta el Worker de OpenNext. Kino no usa
// la cola de revalidación ni el caché de etiquetas, pero una clase que el
// bundle exporta tiene que seguir exportada por la entrada.
export { DOQueueHandler, DOShardedTagCache, BucketCachePurge } from "./.open-next/worker.js";

/**
 * La entrada del Worker. En Cloudflare el servidor de Next no inicia Sentry por
 * `instrumentation.ts`: el cliente lo crea `withSentry` aquí, con las variables
 * del Worker, porque `process.env` no trae el DSN cuando este módulo se evalúa.
 */
export default Sentry.withSentry(
  (env: Record<string, unknown>) =>
    sentryWorkerOptions({
      dsn: typeof env.NEXT_PUBLIC_SENTRY_DSN === "string" ? env.NEXT_PUBLIC_SENTRY_DSN : "",
      environment: typeof env.SENTRY_ENVIRONMENT === "string" ? env.SENTRY_ENVIRONMENT : undefined,
      // El commit, que es la release que también lleva el navegador; la pone
      // `pnpm cf:deploy` con `--var`. Sin ella, el id de la versión del Worker.
      release:
        typeof env.SENTRY_RELEASE === "string" && env.SENTRY_RELEASE
          ? env.SENTRY_RELEASE
          : (env.CF_VERSION_METADATA as { id?: string } | undefined)?.id,
    }),
  handler,
);
