#!/usr/bin/env bash
# Prepares check environments for virtual machines: every image of VECTOR_SANDBOX_IMAGE and VECTOR_CHECK_ENVIRONMENTS (from the environment
# or .env), or the images given as arguments, becomes a read-only disk in a directory or Docker volume. This needs Docker and the
# sandbox image. The sandbox service itself needs neither Docker nor this script afterwards.
#
#   scripts/sandbox-images.sh [--to DIRECTORY_OR_VOLUME] [--with SANDBOX_IMAGE] [IMAGE@sha256:…]...
set -euo pipefail

to=vector-sandbox-images
with=vector-sandbox:local
images=()
while [ $# -gt 0 ]; do
  case "$1" in
    --to) to="$2"; shift 2 ;;
    --with) with="$2"; shift 2 ;;
    *) images+=("$1"); shift ;;
  esac
done

setting() {
  if [ -n "${!1:-}" ]; then printf '%s' "${!1}"
  elif [ -f .env ]; then sed -n "s/^$1=//p" .env | tail -n 1 | sed "s/[[:space:]]*#.*//; s/[\"' ]//g"; fi
}
if [ ${#images[@]} -eq 0 ]; then
  while IFS= read -r image; do if [ -n "$image" ]; then images+=("$image"); fi; done \
    < <({ setting VECTOR_SANDBOX_IMAGE; echo; setting VECTOR_CHECK_ENVIRONMENTS | tr ',' '\n' | sed 's/^[^=]*=//'; echo; } | sort -u)
fi
[ ${#images[@]} -gt 0 ] || { echo "Name images pinned by digest, or set VECTOR_SANDBOX_IMAGE and VECTOR_CHECK_ENVIRONMENTS." >&2; exit 2; }
for image in "${images[@]}"; do
  [[ "$image" =~ ^[a-z0-9][a-z0-9._/-]*@sha256:[a-f0-9]{64}$ ]] || { echo "Not an image pinned by digest: $image" >&2; exit 2; }
done

container=
trap '[ -z "$container" ] || docker rm -f "$container" >/dev/null' EXIT
for image in "${images[@]}"; do
  environment=$(docker image inspect --format '{{json .Config.Env}}' "$image") || { echo "Pull it first: docker pull $image" >&2; exit 1; }
  container=$(docker create --network none --entrypoint true "$image")
  # Root only inside this container, so that files keep the owners they have in the image.
  docker export "$container" | docker run -i --rm --network none --user 0:0 --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER --cap-add FSETID \
    --cap-add SETFCAP --cap-add MKNOD -v "$to:/images" "$with" node worker/sandbox-image.ts "$image" "$environment"
  docker rm -f "$container" >/dev/null
  container=
done
