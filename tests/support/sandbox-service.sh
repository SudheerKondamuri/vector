#!/bin/sh
# Starts the sandbox service with virtual machines for tests and prints the variables that select it:
#   eval "$(tests/support/sandbox-service.sh)"
# Needs /dev/kvm and Docker. Images: VECTOR_SANDBOX_TEST_IMAGE and VECTOR_CHECK_TEST_ENVIRONMENTS. Files stay in VECTOR_SANDBOX_TEST_DIR.
set -eu
dir="${VECTOR_SANDBOX_TEST_DIR:?set VECTOR_SANDBOX_TEST_DIR to a directory for the socket and the converted images}"
mkdir -p "$dir/images" "$dir/run"
docker build -q -f Dockerfile.sandbox -t vector-sandbox:local . >&2
set -- "$VECTOR_SANDBOX_TEST_IMAGE" $(printf %s "${VECTOR_CHECK_TEST_ENVIRONMENTS:-}" | tr ',' '\n' | sed 's/^[^=]*=//')
missing=""
for image in "$@"; do [ -f "$dir/images/${image##*:}.json" ] || missing="$missing $image"; done
[ -z "$missing" ] || node scripts/sandbox-images.mjs --to "$dir/images" $missing >&2
docker rm -f vector-test-sandbox >/dev/null 2>&1 || true
docker run -d --name vector-test-sandbox --network none --read-only --cap-drop ALL --security-opt no-new-privileges --device /dev/kvm \
  --user "$(id -u):$(stat -c %g /dev/kvm)" -v "$dir/images:/images:ro" -v "$dir/run:/run/vector" \
  -e VECTOR_SANDBOX_SOCKET=/run/vector/sandbox.sock -e VECTOR_SANDBOX_BOUNDARY=microvm vector-sandbox:local >&2
for _ in $(seq 60); do docker logs vector-test-sandbox 2>&1 | grep -q '"service":"sandbox"' && break; sleep 1; done
docker logs vector-test-sandbox >&2
echo "export VECTOR_SANDBOX_TEST_SOCKET=$dir/run/sandbox.sock"
