// A restart in the middle of "Завершение" (files being moved) must not leave the torrent stuck there.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import createTorrent from 'create-torrent'
import parseTorrent from 'parse-torrent'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-restart-'))
Object.assign(process.env, { DATA_DIR: path.join(tmp, 'data'), DOWNLOADS_DIR: path.join(tmp, 'dl'), TORRENT_PORT: '0' })
let manager

after(async () => {
  await manager?.shutdown()
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('a download interrupted while finishing completes after a restart', { timeout: 60000 }, async () => {
  const id = 'a'.repeat(16)
  const file = path.join(tmp, 'dl', '.incomplete', id, 'film.mkv')
  const data = crypto.randomBytes(300000)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'data', 'torrents'), { recursive: true })
  fs.writeFileSync(file, data)
  const buf = await new Promise((resolve, reject) => createTorrent(file, { announceList: [] }, (err, b) => err ? reject(err) : resolve(b)))
  fs.writeFileSync(path.join(tmp, 'data', 'torrents', `${id}.torrent`), buf)
  const { infoHash } = await parseTorrent(buf)
  // The state file as the periodic save leaves it when the process dies inside _finish().
  fs.writeFileSync(path.join(tmp, 'data', 'torrents.json'), JSON.stringify([{
    id, infoHash, name: 'film.mkv', source: 'file', magnet: null, addedAt: 1, status: 'active',
    progress: 1, length: data.length, downloaded: data.length,
    files: [{ path: 'film.mkv', length: data.length }], selection: [0], finishing: true
  }]))

  const { TorrentManager } = await import('../src/torrents.js')
  manager = new TorrentManager()
  for (let i = 0; i < 60 && manager.list().torrents.length; i++) await new Promise(resolve => setTimeout(resolve, 250))

  assert.equal(manager.list().torrents.length, 0, 'no longer stuck in the active list')
  assert.equal(manager.list().history[0]?.id, id)
  assert.deepEqual(fs.readFileSync(path.join(tmp, 'dl', 'film.mkv')), data)
})
