#!/usr/bin/env bash
# Starts a disposable S3-compatible server (Garage) on 127.0.0.1:3900 and prints the variables the storage tests need.
#   eval "$(tests/support/s3-server.sh)"      docker rm -f vector-test-s3 removes it
set -euo pipefail
name=vector-test-s3
docker rm -f "$name" >/dev/null 2>&1 || true
config=$(mktemp -d)
cat > "$config/garage.toml" <<TOML
metadata_dir = "/tmp/meta"
data_dir = "/tmp/data"
db_engine = "sqlite"
replication_factor = 1
rpc_bind_addr = "127.0.0.1:3901"
rpc_secret = "$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
[s3_api]
s3_region = "garage"
api_bind_addr = "0.0.0.0:3900"
root_domain = ".s3.localhost"
TOML
chmod -R a+rX "$config"
docker run -d --name "$name" --memory=256m -p 127.0.0.1:3900:3900 --tmpfs /tmp:size=512m -v "$config/garage.toml:/etc/garage.toml:ro" dxflrs/garage:v1.0.1 >/dev/null
garage() { docker exec "$name" /garage "$@" 2>/dev/null; }
for _ in $(seq 30); do garage status >/dev/null && break; sleep 0.5; done
node=$(garage node id -q | cut -d@ -f1)
garage layout assign -z local -c 1G "$node" >/dev/null
garage layout apply --version 1 >/dev/null
sleep 1
garage bucket create vector-test >/dev/null
key=$(garage key create vector-test)
id=$(sed -n 's/^Key ID: *//p' <<<"$key"); secret=$(sed -n 's/^Secret key: *//p' <<<"$key")
garage bucket allow --read --write vector-test --key "$id" >/dev/null
echo "export VECTOR_S3_TEST_ENDPOINT=http://127.0.0.1:3900 VECTOR_S3_TEST_BUCKET=vector-test VECTOR_S3_TEST_REGION=garage VECTOR_S3_TEST_ACCESS_KEY_ID=$id VECTOR_S3_TEST_SECRET_ACCESS_KEY=$secret"
