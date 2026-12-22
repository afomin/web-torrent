// A tracker that answers with headers but never finishes the body: stopping the torrent aborts that
// request, and bittorrent-tracker leaves the resulting AbortError unhandled, which used to kill the server.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import createTorrent from 'create-torrent'
import parseTorrent from 'parse-torrent'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-tracker-'))
const PORT = 3600 + Math.floor(Math.random() * 90)
let server, tracker

after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise(resolve => server.once('exit', resolve))
    server.kill('SIGTERM')
    await exited
  }
  tracker?.closeAllConnections()
  tracker?.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('finishing a download survives a hanging tracker', { timeout: 60000 }, async () => {
  let announces = 0
  tracker = http.createServer((req, res) => {
    announces++
    res.writeHead(200, { 'Content-Length': '1000' })
    res.write('d8:')
  })
  await new Promise(resolve => tracker.listen(0, '127.0.0.1', resolve))

  const id = 'b'.repeat(16)
  const file = path.join(tmp, 'dl', '.incomplete', id, 'film.mkv')
  const data = crypto.randomBytes(300000)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'data', 'torrents'), { recursive: true })
  fs.writeFileSync(file, data)
  const announceList = [[`http://127.0.0.1:${tracker.address().port}/announce`]]
  const buf = await new Promise((resolve, reject) => createTorrent(file, { announceList }, (err, b) => err ? reject(err) : resolve(b)))
  fs.writeFileSync(path.join(tmp, 'data', 'torrents', `${id}.torrent`), buf)
  const { infoHash } = await parseTorrent(buf)
  fs.writeFileSync(path.join(tmp, 'data', 'torrents.json'), JSON.stringify([{
    id, infoHash, name: 'film.mkv', source: 'file', magnet: null, addedAt: 1, status: 'active',
    progress: 1, length: data.length, downloaded: data.length,
    files: [{ path: 'film.mkv', length: data.length }], selection: [0]
  }]))

  let stderr = ''
  server = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(PORT), DATA_DIR: path.join(tmp, 'data'), DOWNLOADS_DIR: path.join(tmp, 'dl'), AUTH_PASSWORD: 'tracker-test-password', TORRENT_PORT: '0' },
    stdio: ['ignore', 'ignore', 'pipe']
  })
  server.stderr.on('data', d => { stderr += d })

  const done = path.join(tmp, 'dl', 'film.mkv')
  for (let i = 0; i < 100 && server.exitCode === null && !fs.existsSync(done); i++) await new Promise(resolve => setTimeout(resolve, 200))
  await new Promise(resolve => setTimeout(resolve, 2500)) // a late abort must not crash it either
  assert.ok(announces > 0, 'the tracker was contacted')
  assert.equal(server.exitCode, null, 'server crashed:\n' + stderr)
  assert.deepEqual(fs.readFileSync(done), data)
})
