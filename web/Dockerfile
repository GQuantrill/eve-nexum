FROM node:20-alpine AS builder
RUN corepack enable && corepack prepare yarn@1.22.22 --activate
WORKDIR /app
COPY package.json yarn.lock .npmrc ./
RUN yarn install --frozen-lockfile --production=false
COPY . .
# Optional Google Tag Manager container ID. Unset (the default) => no analytics
# is baked into the build, so self-hosters report nothing. Our deployment passes
# it as a build arg. Must be set before `yarn build` since Vite inlines it.
ARG VITE_GTM_ID=
ENV VITE_GTM_ID=$VITE_GTM_ID

# Voice announcer: self-host the Kokoro model + ORT wasm same-origin so the CSP
# stays connect-src 'self' (no Hugging Face / jsdelivr at runtime). ANNOUNCER_DTYPE
# picks the weight precision baked in (q8 ~86 MB default; fp16 ~163 MB; fp32 ~326 MB).
# Both the flag and dtype are inlined by Vite, so they must be set before the build;
# fetch-model then downloads the matching assets into the just-built dist/.
ARG ANNOUNCER_DTYPE=q8
ENV VITE_ANNOUNCER_SELF_HOSTED=true
ENV VITE_ANNOUNCER_DTYPE=$ANNOUNCER_DTYPE
RUN yarn build && node scripts/fetch-model.mjs

FROM nginx:alpine
COPY --from=builder /app/dist /usr/share/nginx/html
# nginx:alpine's entrypoint runs envsubst over /etc/nginx/templates/*.template
# at container start, writing the result to /etc/nginx/conf.d/. Listing the
# only var we want substituted keeps nginx's own $vars (resolver, etc.) intact.
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
# Put the build's inline-script hashes into the CSP (see the template comment).
RUN sed -i "s|__CSP_SCRIPT_HASHES__|$(cat /usr/share/nginx/html/csp-script-hashes.txt)|" \
      /etc/nginx/templates/default.conf.template \
 && rm /usr/share/nginx/html/csp-script-hashes.txt
ENV NGINX_ENVSUBST_TEMPLATE_SUFFIX=.template
ENV NGINX_ENVSUBST_FILTER='^(API_PORT|NOINDEX)$'
# Defined (empty) by default: envsubst leaves an UNSET var as literal text,
# which nginx would then read as an unknown variable and refuse to start.
ENV NOINDEX=
EXPOSE 80
