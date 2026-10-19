# Versioned external frontend output recipe

This is a new release candidate recipe. Historical .codex-temp/**/dist-final
directories and Dockerfiles remain unchanged for rollback and comparison.
The normal production client/dist build remains unchanged.

The release owner must use a clean checkout with installed dependencies and a
fully qualified registry image reference pinned to its manifest digest
(for example registry.example/team/riverchat@sha256:<digest>). A local Docker
image ID such as sha256:<image-id> is not a valid substitute for this build
recipe: Buildx can interpret it as a repository tag and try to pull it.
From this directory:

1. Run: node recipe.cjs build <release-id> <registry/image@sha256:manifest-digest>
   This reserves D:\LIN_RD\_tmp\LibreChat\<release-id>\frontend-dist,
   runs Vite with that explicit outDir. The shared Vite build hook copies public
   assets, robots.txt, and font licences before PWA precaching; the recipe then
   writes manifest.json beside the verified external bundle.
   It refuses an existing release directory. A failed build leaves its
   reserved directory for inspection; use a new release ID after repair.
   On non-Windows hosts, set `RIVERCHAT_FRONTEND_RELEASE_ROOT` to an existing
   directory outside the checkout; the verifier uses the same setting.
2. Run: node verify.cjs D:\LIN_RD\_tmp\LibreChat\<release-id>\manifest.json
   This rehashes every output and refuses missing, extra or modified files.
3. During an approved release, use this small directory as the default Docker
   context and the verified external bundle as the named context:
   docker buildx build --build-arg BASE_IMAGE=<registry/image@sha256:manifest-digest>
     --build-context frontend_bundle=D:\LIN_RD\_tmp\LibreChat\<release-id>\frontend-dist
     -f Dockerfile -t <new-versioned-tag> .
4. During the same approved release window, obtain the exact image ID from
   docker image inspect, then run:
   node verify.cjs <manifest.json> sha256:<new-image-id>
   The verifier inspects that immutable ID and directly runs only the
   /app/voice-output-probe.cjs read-only in a short-lived --network=none
   container. It compares every path, byte count and SHA-256, then writes
   image-verified.json once. A hand-written probe JSON cannot satisfy this
   command. Do not deploy on failure.

The recipe does not build or deploy an image automatically. The LibreChat
release owner still needs to validate the base image, inspect the new context,
use the established normal release procedure, and verify active preview.
