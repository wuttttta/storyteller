# readalong (fork addition)

Turns an EPUB plus its audiobook into a **read-along EPUB** (EPUB 3 with Media Overlays): the
Storyteller app plays it with each sentence highlighted as it is read. Upstream Storyteller does this
with its full server; this fork does it with a small service around Storyteller's standalone aligner,
[`stalign`](../libraries/align/README.md), and a **Create read-along** screen in the app (⋮ menu on
the home screen).

- `server/server.mjs`: zero-dependency Node 22 service, one job at a time.
- `server/deploy/`: systemd unit (memory/CPU caps) and `install.sh`.
- App side: `applications/mobile/readalong/client.ts` and `applications/mobile/app/(root)/readalong.tsx`.

## Server layout (vgym)

| what | where |
|---|---|
| tools | `/opt/readalong/bin/{stalign,ffmpeg,ffprobe}`, `/opt/readalong/lib/libatomic.so.1` (from the Debian `libatomic1` .deb, not installed system-wide) |
| code | `/opt/readalong/server/server.mjs` |
| data | `/var/lib/readalong/jobs/<id>/` (inputs deleted after success; finished read-alongs kept as the library the app downloads from, until deleted from the app; failed jobs expire after 7 days), model cache in `/var/lib/readalong/home` |
| token | `/etc/readalong/token` (paste it into the app once) |
| service | `readalong.service`, user `readalong`, `127.0.0.1:4200`, MemoryMax 1100M, no swap, OOMPolicy=continue, lowest CPU/IO priority |

Install or update: copy `server/` to the machine and run `deploy/install.sh` from it as root.

stalign `linux-x64` builds: GitLab package registry of storyteller-platform/storyteller, package
`stalign` (0.2.18 sha256 `37ac6d5d…94b6`). ffmpeg: johnvansickle.com static build.

## Measured on vgym (1 vCPU, 2 GB)

24 min of English audio: 68 s end to end, 559 MB peak. Text far longer than the audio (a whole book
against two chapters) needed more than 1.6 GB and was killed by the cap: the job fails, nothing else
is affected.

## API (Bearer token on everything except `/health`)

| | |
|---|---|
| `POST /jobs` `{title}` | create a job → `{id, state: "uploading"}` |
| `PUT /jobs/:id/epub` | raw EPUB body |
| `PUT /jobs/:id/audio/:name` | raw audio body (mp3, m4a, m4b, aac, ogg, opus, flac, wav, mp4, webm); files are used in natural name order |
| `POST /jobs/:id/start` `{language}` | queue it; languages with a fast model: ar ca de en es fo fr hy is kk mt pl pt ru zh ja |
| `GET /jobs/:id` | `{state: uploading/queued/running/done/failed, phase, progress 0..1, error, queuePosition}` |
| `GET /jobs/:id/result` | the read-along EPUB |
| `DELETE /jobs/:id` | remove (not while running) |
| `GET /jobs` | all jobs |
