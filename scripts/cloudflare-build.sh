#!/usr/bin/env bash
# El build del Worker de Cloudflare (`pnpm cf:build`). OpenNext corre `pnpm build`
# (que es `next build --webpack`) y empaqueta el resultado en `.open-next/`.
#
# Si el entorno trae CONVEX_DEPLOY_KEY, las funciones y el schema de Convex salen
# en el mismo build que el código: `convex deploy` publica primero y deja
# NEXT_PUBLIC_CONVEX_URL puesta para el build de Next, así que un deploy de
# código nunca corre contra funciones viejas. Sin la clave se construye sólo
# Next contra el deployment al que apunte NEXT_PUBLIC_CONVEX_URL.
#
# Las NEXT_PUBLIC_ se hornean en el bundle del navegador en este paso: tienen
# que estar en el entorno aquí, no sólo como variables del Worker.
set -euo pipefail

# La release y el entorno de Sentry del navegador. El servidor recibe los
# mismos valores como variables del Worker (`pnpm cf:deploy`).
export NEXT_PUBLIC_SENTRY_RELEASE="${NEXT_PUBLIC_SENTRY_RELEASE:-$(git rev-parse HEAD 2>/dev/null || echo unknown)}"
export NEXT_PUBLIC_SENTRY_ENVIRONMENT="${NEXT_PUBLIC_SENTRY_ENVIRONMENT:-production}"

if [ -n "${CONVEX_DEPLOY_KEY:-}" ]; then
  exec npx convex deploy --cmd 'pnpm exec opennextjs-cloudflare build' --cmd-url-env-var-name NEXT_PUBLIC_CONVEX_URL
fi
exec pnpm exec opennextjs-cloudflare build
