import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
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

test('relay receiver validates the application and restores the previous service on failure',
  { skip: process.platform === 'win32' && 'The deployment target uses POSIX file locks' }, () => {
    const result = spawnSync('python3', ['-I', '-B', 'tests/relay-cd.py'], { encoding: 'utf8', timeout: 30_000 })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stdout + result.stderr)
  })
