#!/usr/bin/env bash
set -euo pipefail
image=$1
sha=$2
out=$3
tmp=$(mktemp -d)
container=
cleanup() {
  if [[ -n "$container" ]]; then docker rm -fv "$container" >/dev/null; fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
container=$(docker run -d --pull never --platform linux/amd64 --network none --read-only \
  --tmpfs /data:uid=1000,gid=1000,mode=0700 --cap-drop ALL --security-opt no-new-privileges \
  -e SPARK_RELAY_HOST=127.0.0.1 "$image")
for i in {1..25}; do
  if [[ $(docker inspect --format '{{.State.Health.Status}}' "$container") == healthy ]]; then break; fi
  if [[ "$i" == 25 ]]; then echo "Relay did not start" >&2; exit 1; fi
  sleep 1
done
docker exec -i "$container" node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { get } from 'node:http'
import { readFileSync } from 'node:fs'
import { buffer } from 'node:stream/consumers'

async function read(path, status = 200) {
  const response = await new Promise((resolve, reject) => {
    get({ hostname: '127.0.0.1', port: 6667, path, signal: AbortSignal.timeout(5000) }, resolve).on('error', reject)
  })
  assert.equal(response.statusCode, status, path)
  if (status === 308) assert.equal(response.headers.location, '/download/')
  return buffer(response)
}
assert.equal(process.version, 'v24.24.0')
assert.deepEqual(JSON.parse(await read('/healthz')), { ok: true })
assert.deepEqual(JSON.parse(await read('/v1/downloads')), { installers: [] })
await read('/', 308)
await read('/v1/admin/bundle', 401)
for (const [path, name] of [['/download/', 'download.html'], ['/myadmin', 'index.html']]) {
  assert.deepEqual(await read(path), readFileSync('dist/admin/' + name))
}
JS
docker cp "$container:/app" "$tmp/app"
python3 -B scripts/relay-cd/pack.py "$tmp/app" "$sha" "$out"
