import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'

const workflow = parse(readFileSync('.github/workflows/deploy-relay.yml', 'utf8'))
const { build, deploy } = workflow.jobs

test('relay CD is manual on main, serialized, read-only and independent from client releases', () => {
  assert.deepEqual(workflow.on, { workflow_dispatch: null })
  assert.equal(workflow.name, 'Deploy Relay')
  assert.deepEqual(workflow.permissions, { contents: 'read' })
  assert.deepEqual(Object.keys(workflow.jobs), ['build', 'deploy'])
  assert.equal(workflow.concurrency['cancel-in-progress'], false)
  assert.match(workflow.concurrency.group, /relay/)
  for (const job of [build, deploy]) {
    assert.equal(job.if, "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'")
    assert.equal(job.permissions, undefined)
    assert.equal(job['runs-on'], 'ubuntu-24.04')
    for (const step of job.steps) {
      if (step.uses) assert.match(step.uses, /^actions\/[a-z-]+@[a-f0-9]{40}$/)
    }
  }
  assert.equal(build.environment, undefined)
  assert.doesNotMatch(JSON.stringify(build), /secrets\./)
  assert.doesNotMatch(JSON.stringify(workflow), /spark-release|SPARK_ANDROID_|SPARK_UPDATE_|gh release/)
})

test('only the pinned application artifact crosses into the isolated deployment job', () => {
  const [checkout, bundle, upload] = build.steps
  assert.match(checkout.uses, /^actions\/checkout@/)
  assert.equal(checkout.with.ref, '${{ github.sha }}')
  assert.equal(checkout.with['persist-credentials'], false)
  assert.match(bundle.run, /docker build --platform linux\/amd64/)
  assert.match(bundle.run, /bundle\.sh "\$image" "\$GITHUB_SHA"/)
  assert.match(upload.uses, /^actions\/upload-artifact@/)
  assert.equal(upload.with.path, '${{ runner.temp }}/relay.zip')
  assert.equal(build.outputs.artifact, '${{ steps.upload.outputs.artifact-id }}')
  assert.equal(build.outputs.digest, '${{ steps.bundle.outputs.digest }}')

  assert.equal(deploy.needs, 'build')
  assert.equal(deploy.environment, 'spark-relay')
  const [download, send] = deploy.steps
  assert.equal(deploy.steps.length, 2)
  assert.match(download.uses, /^actions\/download-artifact@/)
  assert.equal(download.with['artifact-ids'], '${{ needs.build.outputs.artifact }}')
  assert.equal(download.with['merge-multiple'], true)
  assert.doesNotMatch(JSON.stringify(download), /secrets\./)
  assert.deepEqual(send.env, {
    DIGEST: '${{ needs.build.outputs.digest }}',
    TARGET: '${{ secrets.SPARK_RELAY_SSH_TARGET }}',
    HOST_KEY: '${{ secrets.SPARK_RELAY_SSH_HOST_KEY }}',
    SSH_KEY: '${{ secrets.SPARK_RELAY_SSH_KEY }}',
  })
  assert.match(send.run, /sha256sum .*== "\$DIGEST"/)
  assert.match(send.run, /StrictHostKeyChecking=yes/)
  assert.match(send.run, /HostKeyAlias=spark-relay/)
  assert.match(send.run, /UserKnownHostsFile="\$keys\/known_hosts"/)
  assert.match(send.run, /"deploy \$GITHUB_SHA \$DIGEST" < "\$package"/)
  assert.doesNotMatch(send.run, /ssh-keyscan|\beval\b|\bset -x\b/)
})

test('SSH disconnects and receiver failures remain failures without leaking connection details or replaying the upload',
  { skip: process.platform === 'win32' && 'The deployment job uses Bash' }, t => {
    const dir = mkdtempSync(join(tmpdir(), 'spark-relay-send-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    mkdirSync(join(dir, 'delivery'))
    writeFileSync(join(dir, 'delivery', 'relay.zip'), 'fixture')
    const script = `
      ssh() {
        echo "mock upload"
        echo "connection to $TARGET lost" >&2
        if [[ $RESULT == 1 ]]; then
          echo "Relay: Upload stalled" >&2
          echo "Deployment and rollback failed; check the relay immediately" >&2
          echo "Failure on $TARGET; previous relay restored" >&2
        fi
        return "$RESULT"
      }
      ${deploy.steps[1].run}`
    for (const code of [255, 1, 0]) {
      const result = spawnSync('bash', ['-ec', script], {
        encoding: 'utf8', timeout: 5000, env: {
          PATH: process.env.PATH, RUNNER_TEMP: dir, TMPDIR: dir, TARGET: 'operator@relay.invalid',
          SSH_KEY: 'fake-identity', HOST_KEY: 'ssh-ed25519 Zml4dHVyZQ==', GITHUB_SHA: 'a'.repeat(40),
          DIGEST: createHash('sha256').update('fixture').digest('hex'), RESULT: String(code),
        },
      })
      assert.ifError(result.error)
      const log = result.stdout + result.stderr
      assert.equal(result.status, code, log)
      assert.equal(log.match(/mock upload/g)?.length, 1)
      assert.doesNotMatch(log, /operator|relay\.invalid|fake-identity|Zml4dHVyZQ/)
      if (code === 255) assert.match(log, /::error::Relay SSH .*active relay revision/)
      else if (code === 1) {
        assert.match(log, /Relay: Upload stalled/)
        assert.match(log, /Deployment and rollback failed; check the relay immediately/)
        assert.match(log, /; previous relay restored/)
      } else assert.doesNotMatch(log, /::error::/)
    }
  })

test('relay receiver validates the application and restores the previous service on failure',
  { skip: process.platform === 'win32' && 'The deployment target uses POSIX file locks' }, () => {
    const result = spawnSync('python3', ['-I', '-B', 'tests/relay-cd.py'], { encoding: 'utf8', timeout: 30_000 })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stdout + result.stderr)
  })
