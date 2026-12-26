// readalong server: turns an EPUB + audiobook into a read-along EPUB (EPUB 3
// with Media Overlays) using Storyteller's standalone aligner, `stalign`.
//
// Zero dependencies, Node 22+. One job runs at a time; the systemd unit caps
// memory and CPU priority so the machine's other services stay safe.
// API: see README.md next to this file.

import { spawn } from "node:child_process"
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { createReadStream, createWriteStream, readFileSync } from "node:fs"
import fs from "node:fs/promises"
import http from "node:http"
import path from "node:path"
import { pipeline } from "node:stream/promises"
import { inflateRawSync } from "node:zlib"

const env = process.env
const PORT = Number(env.PORT || 4200)
const HOST = env.HOST || "127.0.0.1"
const DATA_DIR = env.DATA_DIR || "/var/lib/readalong"
const TOOLS_DIR = env.TOOLS_DIR || "/opt/readalong"
const TOKEN_FILE = env.TOKEN_FILE || "/etc/readalong/token"
const MAX_FILE_BYTES = Number(env.MAX_FILE_BYTES || 4 * 1024 ** 3)
const MIN_FREE_BYTES = Number(env.MIN_FREE_BYTES || 3 * 1024 ** 3)
const KEEP_MS = Number(env.KEEP_DAYS || 7) * 86_400_000
const STALE_UPLOAD_MS = 24 * 3_600_000
// Measured on a 1-vCPU VPS: quartznet emissions ran ~19x faster than real
// time. Used only to estimate progress (slightly conservative).
const EMIT_SPEED = Number(env.EMIT_SPEED || 20)

const JOBS_DIR = path.join(DATA_DIR, "jobs")
const BIN = path.join(TOOLS_DIR, "bin")
const STALIGN = path.join(BIN, "stalign")
const FFPROBE = path.join(BIN, "ffprobe")

// Languages with a quartznet15x5 model (the fast CTC model that fits in a
// small machine's memory). Other languages need the large `mms` model.
const LANGUAGES = new Set([
  "ar", "ca", "de", "en", "es", "fo", "fr", "hy", "is", "kk", "mt", "pl",
  "pt", "ru", "zh", "ja",
])
const AUDIO_EXT = new Set([
  ".mp3", ".m4a", ".m4b", ".aac", ".ogg", ".oga", ".opus", ".flac", ".wav",
  ".mp4", ".webm",
])

const tokenDigest = createHash("sha256")
  .update(readFileSync(TOKEN_FILE, "utf8").trim())
  .digest()

/** @type {Map<string, any>} */
const jobs = new Map()
/** @type {string[]} */
const queue = []
let running = null

// ---------------------------------------------------------------- jobs

const jobDir = (id) => path.join(JOBS_DIR, id)

function publicJob(job) {
  const { log: _log, ...rest } = job
  return rest
}

async function saveJob(job) {
  job.updatedAt = new Date().toISOString()
  const file = path.join(jobDir(job.id), "job.json")
  await fs.writeFile(`${file}.tmp`, JSON.stringify(job, null, 2))
  await fs.rename(`${file}.tmp`, file)
}

async function loadJobs() {
  await fs.mkdir(JOBS_DIR, { recursive: true })
  for (const id of await fs.readdir(JOBS_DIR)) {
    try {
      const job = JSON.parse(
        await fs.readFile(path.join(jobDir(id), "job.json"), "utf8"),
      )
      jobs.set(id, job)
      if (job.state === "running" || job.state === "queued") {
        job.state = "queued"
        job.phase = null
        job.progress = 0
        queue.push(id)
        await saveJob(job)
      }
    } catch {
      // half-created job directory: leave it for the cleaner
    }
  }
  queue.sort((a, b) => jobs.get(a).createdAt.localeCompare(jobs.get(b).createdAt))
}

async function deleteJob(id) {
  jobs.delete(id)
  const i = queue.indexOf(id)
  if (i >= 0) queue.splice(i, 1)
  await fs.rm(jobDir(id), { recursive: true, force: true })
}

async function cleanup() {
  const now = Date.now()
  for (const job of [...jobs.values()]) {
    const age = now - Date.parse(job.updatedAt || job.createdAt)
    if (job.state === "uploading" && age > STALE_UPLOAD_MS) await deleteJob(job.id)
    // Finished read-alongs are kept: the server is also the library the app
    // downloads them from again (DELETE removes one). Failed jobs expire.
    else if (job.state === "failed" && age > KEEP_MS) await deleteJob(job.id)
  }
  // directories without a job.json (crashed during creation)
  for (const id of await fs.readdir(JOBS_DIR).catch(() => [])) {
    if (!jobs.has(id)) await fs.rm(jobDir(id), { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------- runner

function run(cmd, args, { cwd, logFile, onLine }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      env: {
        PATH: `${BIN}:/usr/bin:/bin`,
        LD_LIBRARY_PATH: path.join(TOOLS_DIR, "lib"),
        HOME: path.join(DATA_DIR, "home"),
        TMPDIR: path.join(cwd, "tmp"),
        NO_COLOR: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    })
    let tail = ""
    const take = (chunk) => {
      const text = chunk.toString()
      logFile.write(text)
      tail = (tail + text).slice(-4000)
      if (onLine) for (const line of text.split(/\r|\n/)) if (line) onLine(line)
    }
    child.stdout.on("data", take)
    child.stderr.on("data", take)
    child.on("close", (code, signal) => resolve({ code, signal, tail }))
    child.on("error", (err) => resolve({ code: -1, signal: null, tail: String(err) }))
  })
}

async function audioSeconds(dir, files) {
  let total = 0
  for (const f of files) {
    const out = await new Promise((resolve) => {
      const p = spawn(FFPROBE, [
        "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
        path.join(dir, f),
      ])
      let s = ""
      p.stdout.on("data", (d) => (s += d))
      p.on("close", () => resolve(s))
      p.on("error", () => resolve(""))
    })
    const n = Number.parseFloat(out)
    if (Number.isFinite(n)) total += n
  }
  return total
}

function failureMessage(phase, res) {
  if (res.signal === "SIGKILL")
    return `The server ran out of memory while ${phase}. Very long chapters, or text that does not match the audio, can cause this.`
  const lines = res.tail
    .split(/\r|\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^[░█\s|%0-9./()MBs-]+$/.test(l))
  return `Failed while ${phase}: ${lines.slice(-6).join(" / ").slice(0, 1200)}`
}

async function processJob(job) {
  const dir = jobDir(job.id)
  const work = path.join(dir, "work")
  await fs.rm(work, { recursive: true, force: true })
  await fs.mkdir(path.join(work, "tmp"), { recursive: true })
  const logFile = createWriteStream(path.join(dir, "log.txt"), { flags: "a" })
  const lang = job.language
  const audioDir = path.join(dir, "audio")
  const epub = path.join(dir, "book.epub")
  const emissions = path.join(work, "emissions")
  const markedup = path.join(work, "markedup.epub")
  const output = path.join(dir, "result.epub")
  const opts = { cwd: work, logFile }

  const setPhase = async (phase, progress) => {
    job.phase = phase
    job.progress = progress
    await saveJob(job)
  }

  try {
    job.audioSeconds = Math.round(
      await audioSeconds(audioDir, job.audio.map((a) => a.name)),
    )
    if (!job.audioSeconds) throw new Error("Could not read the audio files.")

    // 1. Analyse the audio: by far the longest step (~90% of the time).
    await setPhase("analysing audio", 0)
    const expected = Math.max(30, job.audioSeconds / EMIT_SPEED)
    const started = Date.now()
    const ticker = setInterval(() => {
      const p = Math.min(0.95, (Date.now() - started) / 1000 / expected)
      job.progress = Math.round(p * 0.9 * 1000) / 1000
      saveJob(job).catch(() => {})
    }, 5000)
    let res
    try {
      res = await run(STALIGN, [
        "emit", "--model", "quartznet15x5", "--language", lang, "--device", "cpu",
        "--concurrency", "1", "--no-progress", audioDir, emissions,
      ], opts)
    } finally {
      clearInterval(ticker)
    }
    if (res.code !== 0) throw new Error(failureMessage("analysing the audio", res))

    // 2. Wrap every sentence of the EPUB in an addressable element.
    await setPhase("marking up text", 0.9)
    res = await run(STALIGN, [
      "markup", "-u", "--language", lang, "--no-progress", epub, markedup,
    ], opts)
    if (res.code !== 0) throw new Error(failureMessage("reading the EPUB", res))

    // 3. Align and write the EPUB with Media Overlays and embedded audio.
    await setPhase("aligning", 0.93)
    res = await run(STALIGN, [
      "align", "--ctc", "-u", "--language", lang, "--no-progress",
      "--audiobook", audioDir, "--epub", markedup, "--emissions", emissions,
      "--output", output,
    ], opts)
    if (res.code !== 0) throw new Error(failureMessage("aligning text and audio", res))

    const stat = await fs.stat(output)
    job.resultSize = stat.size
    job.state = "done"
    job.phase = null
    job.progress = 1
    // The inputs are no longer needed: the result embeds the audio.
    await fs.rm(audioDir, { recursive: true, force: true })
    await fs.rm(epub, { force: true })
  } catch (err) {
    job.state = "failed"
    job.error = err instanceof Error ? err.message : String(err)
  } finally {
    job.finishedAt = new Date().toISOString()
    await fs.rm(work, { recursive: true, force: true }).catch(() => {})
    logFile.end()
    await saveJob(job).catch(() => {})
  }
}

async function pump() {
  if (running) return
  const id = queue.shift()
  if (!id) return
  const job = jobs.get(id)
  if (!job) return pump()
  running = id
  job.state = "running"
  job.startedAt = new Date().toISOString()
  await saveJob(job)
  try {
    await processJob(job)
  } finally {
    running = null
    setImmediate(pump)
  }
}

// ---------------------------------------------------------------- http

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function send(res, status, body) {
  const data = JSON.stringify(body)
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(data),
    "cache-control": "no-store",
  })
  res.end(data)
}

function authorized(req) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || "")
  if (!m) return false
  const digest = createHash("sha256").update(m[1].trim()).digest()
  return timingSafeEqual(digest, tokenDigest)
}

async function readJson(req) {
  let body = ""
  for await (const chunk of req) {
    body += chunk
    if (body.length > 10_000) throw new HttpError(413, "Body too large")
  }
  if (!body) return {}
  try {
    return JSON.parse(body)
  } catch {
    throw new HttpError(400, "Invalid JSON")
  }
}

function getJob(id) {
  const job = jobs.get(id)
  if (!job) throw new HttpError(404, "No such job")
  return job
}

function cleanName(raw) {
  let name = path.basename(decodeURIComponent(raw)).normalize("NFC")
  name = name.replace(/[^\p{L}\p{N} ._()+,'&-]/gu, "_").replace(/^\.+/, "")
  if (!name || name.length > 200) throw new HttpError(400, "Bad file name")
  return name
}

async function receiveFile(req, dest) {
  const declared = Number(req.headers["content-length"])
  if (Number.isFinite(declared) && declared > MAX_FILE_BYTES)
    throw new HttpError(413, "File too large")
  const { bavail, bsize } = await fs.statfs(DATA_DIR)
  if (bavail * bsize - (declared || 0) < MIN_FREE_BYTES)
    throw new HttpError(507, "Not enough disk space on the server")
  const tmp = `${dest}.part`
  let bytes = 0
  req.on("data", (chunk) => {
    bytes += chunk.length
    if (bytes > MAX_FILE_BYTES) req.destroy(new HttpError(413, "File too large"))
  })
  try {
    await pipeline(req, createWriteStream(tmp))
  } catch (err) {
    await fs.rm(tmp, { force: true })
    throw err instanceof HttpError ? err : new HttpError(400, "Upload interrupted")
  }
  if (!bytes) {
    await fs.rm(tmp, { force: true })
    throw new HttpError(400, "Empty file")
  }
  await fs.rename(tmp, dest)
  return bytes
}

function requireUploading(job) {
  if (job.state !== "uploading")
    throw new HttpError(409, `Job is ${job.state}; files can no longer change`)
}

async function handle(req, res) {
  const url = new URL(req.url, "http://x")
  const parts = url.pathname.split("/").filter(Boolean)
  const method = req.method

  if (method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true })
  if (!authorized(req)) throw new HttpError(401, "Missing or wrong token")

  if (parts[0] !== "jobs") throw new HttpError(404, "Not found")

  // /jobs
  if (parts.length === 1) {
    if (method === "GET")
      return send(res, 200, {
        jobs: [...jobs.values()]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map(publicJob),
      })
    if (method === "POST") {
      const body = await readJson(req)
      const id = randomBytes(9).toString("base64url")
      const job = {
        id,
        title: typeof body.title === "string" ? body.title.slice(0, 200) : null,
        state: "uploading",
        phase: null,
        progress: 0,
        language: null,
        epub: null,
        audio: [],
        error: null,
        createdAt: new Date().toISOString(),
      }
      await fs.mkdir(path.join(jobDir(id), "audio"), { recursive: true })
      jobs.set(id, job)
      await saveJob(job)
      return send(res, 201, publicJob(job))
    }
    throw new HttpError(405, "Method not allowed")
  }

  const job = getJob(parts[1])

  if (parts.length === 2) {
    if (method === "GET") {
      const out = publicJob(job)
      if (job.state === "queued") out.queuePosition = queue.indexOf(job.id) + 1
      return send(res, 200, out)
    }
    if (method === "DELETE") {
      if (running === job.id) throw new HttpError(409, "Job is running")
      await deleteJob(job.id)
      return send(res, 200, { deleted: true })
    }
    throw new HttpError(405, "Method not allowed")
  }

  const action = parts[2]

  if (action === "epub" && parts.length === 3 && method === "PUT") {
    requireUploading(job)
    const size = await receiveFile(req, path.join(jobDir(job.id), "book.epub"))
    job.epub = { size }
    await saveJob(job)
    return send(res, 200, publicJob(job))
  }

  if (action === "audio" && parts.length === 4 && method === "PUT") {
    requireUploading(job)
    const name = cleanName(parts[3])
    if (!AUDIO_EXT.has(path.extname(name).toLowerCase()))
      throw new HttpError(415, `Not an audio file: ${name}`)
    const size = await receiveFile(req, path.join(jobDir(job.id), "audio", name))
    job.audio = job.audio.filter((a) => a.name !== name)
    job.audio.push({ name, size })
    job.audio.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    await saveJob(job)
    return send(res, 200, publicJob(job))
  }

  if (action === "start" && parts.length === 3 && method === "POST") {
    requireUploading(job)
    const body = await readJson(req)
    const language = String(body.language || "en").toLowerCase().split(/[-_]/)[0]
    if (!LANGUAGES.has(language))
      throw new HttpError(422, `Language "${language}" is not supported on this server`)
    if (!job.epub) throw new HttpError(422, "Upload the EPUB first")
    if (!job.audio.length) throw new HttpError(422, "Upload at least one audio file")
    job.language = language
    job.state = "queued"
    queue.push(job.id)
    await saveJob(job)
    setImmediate(pump)
    return send(res, 202, { ...publicJob(job), queuePosition: queue.length })
  }

  if (action === "result" && parts.length === 3 && method === "GET") {
    if (job.state !== "done") throw new HttpError(409, `Job is ${job.state}`)
    const file = path.join(jobDir(job.id), "result.epub")
    const stat = await fs.stat(file)
    res.writeHead(200, {
      "content-type": "application/epub+zip",
      "content-length": stat.size,
      "content-disposition": `attachment; filename="readalong-${job.id}.epub"`,
    })
    await pipeline(createReadStream(file), res)
    return
  }

  if (action === "cover" && parts.length === 3 && method === "GET") {
    if (job.state !== "done") throw new HttpError(409, `Job is ${job.state}`)
    const cover = await coverOf(job)
    if (!cover) throw new HttpError(404, "No cover in this book")
    res.writeHead(200, {
      "content-type": cover.type,
      "content-length": cover.data.length,
      "cache-control": "private, max-age=86400",
    })
    res.end(cover.data)
    return
  }

  throw new HttpError(404, "Not found")
}

// ---------------------------------------------------------------- covers
//
// The app shows server read-alongs in its library with their covers. The
// cover is read out of result.epub (a ZIP) once and cached next to it. Only
// the ZIP central directory and the few entries needed are read, so this
// stays cheap even for a 600 MB book.

const COVER_TYPES = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif" }

async function readZipEntries(file) {
  const handle = await fs.open(file, "r")
  try {
    const { size } = await handle.stat()
    const tailSize = Math.min(size, 65_557)
    const tail = Buffer.alloc(tailSize)
    await handle.read(tail, 0, tailSize, size - tailSize)
    const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
    if (eocd < 0) throw new Error("not a zip file")
    const count = tail.readUInt16LE(eocd + 10)
    const dirSize = tail.readUInt32LE(eocd + 12)
    const dirOffset = tail.readUInt32LE(eocd + 16)
    const dir = Buffer.alloc(dirSize)
    await handle.read(dir, 0, dirSize, dirOffset)
    const entries = new Map()
    let p = 0
    for (let i = 0; i < count && dir.readUInt32LE(p) === 0x02014b50; i++) {
      const method = dir.readUInt16LE(p + 10)
      const compressed = dir.readUInt32LE(p + 20)
      const nameLength = dir.readUInt16LE(p + 28)
      const extraLength = dir.readUInt16LE(p + 30)
      const commentLength = dir.readUInt16LE(p + 32)
      const localOffset = dir.readUInt32LE(p + 42)
      const name = dir.toString("utf8", p + 46, p + 46 + nameLength)
      entries.set(name, { method, compressed, localOffset })
      p += 46 + nameLength + extraLength + commentLength
    }
    const read = async (name) => {
      const entry = entries.get(name)
      if (!entry) return null
      const header = Buffer.alloc(30)
      await handle.read(header, 0, 30, entry.localOffset)
      const start = entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28)
      const data = Buffer.alloc(entry.compressed)
      await handle.read(data, 0, entry.compressed, start)
      if (entry.method === 0) return data
      if (entry.method === 8) return inflateRawSync(data)
      throw new Error(`unsupported zip method ${entry.method}`)
    }
    return { entries, read, close: () => handle.close() }
  } catch (err) {
    await handle.close()
    throw err
  }
}

function attr(tag, name) {
  return new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1] ?? null
}

async function extractCover(epub) {
  const zip = await readZipEntries(epub)
  try {
    const container = (await zip.read("META-INF/container.xml"))?.toString("utf8") ?? ""
    const opfPath = attr(/<rootfile\b[^>]*>/i.exec(container)?.[0] ?? "", "full-path")
    if (!opfPath) return null
    const opf = (await zip.read(opfPath))?.toString("utf8") ?? ""
    const items = [...opf.matchAll(/<item\b[^>]*>/gi)].map((m) => m[0])
    // EPUB 3: properties="cover-image"; EPUB 2: <meta name="cover" content="id">
    let href = attr(items.find((t) => /properties\s*=\s*["'][^"']*cover-image/i.test(t)) ?? "", "href")
    if (!href) {
      const meta = [...opf.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]).find((t) => attr(t, "name") === "cover")
      const id = meta && attr(meta, "content")
      if (id) href = attr(items.find((t) => attr(t, "id") === id) ?? "", "href")
    }
    if (!href) return null
    const name = path.posix.normalize(path.posix.join(path.posix.dirname(opfPath), decodeURIComponent(href)))
    const type = COVER_TYPES[path.posix.extname(name).toLowerCase()]
    const data = type && (await zip.read(name))
    return data ? { type, ext: path.posix.extname(name).toLowerCase(), data } : null
  } finally {
    await zip.close()
  }
}

async function coverOf(job) {
  const dir = jobDir(job.id)
  for (const ext of Object.keys(COVER_TYPES)) {
    try {
      return { type: COVER_TYPES[ext], data: await fs.readFile(path.join(dir, `cover${ext}`)) }
    } catch {
      // not cached with this extension
    }
  }
  if (job.noCover) return null
  let cover
  try {
    cover = await extractCover(path.join(dir, "result.epub"))
  } catch (err) {
    // not remembered: a fixed server should be able to try again
    console.error(`cover of ${job.id}: ${err.message}`)
    return null
  }
  if (!cover) {
    job.noCover = true
    await saveJob(job)
    return null
  }
  await fs.writeFile(path.join(dir, `cover${cover.ext}`), cover.data)
  return cover
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    const status = err instanceof HttpError ? err.status : 500
    if (status === 500) console.error(err)
    if (res.headersSent) return res.destroy()
    send(res, status, { error: err.message || "Internal error" })
    if (status !== 500 && req.readable) req.resume()
  })
})
server.requestTimeout = 0 // large uploads over slow mobile links
server.headersTimeout = 60_000

await fs.mkdir(path.join(DATA_DIR, "home"), { recursive: true })
await loadJobs()
await cleanup()
setInterval(() => cleanup().catch(console.error), 3_600_000).unref()
server.listen(PORT, HOST, () => {
  console.log(`readalong listening on ${HOST}:${PORT}, ${jobs.size} jobs`)
  pump()
})
