package expo.modules.readium

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

/**
 * Fork addition: runs "Create read-along" in the background, so the app does
 * not have to stay open.
 *
 * The app creates the job on the server and writes the job spec to
 * `files/readalong-job.json`; this worker then uploads the files, starts the
 * job, waits for the server, downloads the result to
 * `cache/readalong-<id>.epub` and deletes the job on the server. It runs as a
 * foreground service (a notification with progress), survives the app being
 * closed, and resumes where it was if Android stops it: the server keeps the
 * job, a re-sent file replaces the old copy, and `files/readalong-state.json`
 * records which files are already up.
 *
 * The same state file tells the app what is happening (phase, progress,
 * error, and the result when done); the app imports the result into the
 * library the next time it is open.
 */
class ReadalongWorker(context: Context, params: WorkerParameters) :
    CoroutineWorker(context, params) {

    companion object {
        const val WORK_NAME = "readalong"
        const val SPEC_FILE = "readalong-job.json"
        const val STATE_FILE = "readalong-state.json"
        private const val CHANNEL_PROGRESS = "readalong-progress"
        private const val CHANNEL_DONE = "readalong-done"
        private const val NOTIFICATION_PROGRESS = 41001
        private const val NOTIFICATION_DONE = 41002
        private const val POLL_MS = 15_000L

        fun enqueue(context: Context) {
            val request = OneTimeWorkRequestBuilder<ReadalongWorker>()
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build()
                )
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context)
                .enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.REPLACE, request)
        }

        fun cancel(context: Context) {
            WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME)
            NotificationManagerCompatHelper.cancel(context, NOTIFICATION_PROGRESS)
        }
    }

    private class HttpException(val status: Int, message: String) : IOException(message)

    private val spec: JSONObject by lazy {
        JSONObject(File(applicationContext.filesDir, SPEC_FILE).readText())
    }
    private val server get() = spec.getString("serverUrl").trimEnd('/')
    private val token get() = spec.getString("token")
    private val jobId get() = spec.getString("jobId")
    private val title get() = spec.optString("title", "Read-along")

    private var lastNotified = 0L

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        if (!File(applicationContext.filesDir, SPEC_FILE).exists()) {
            return@withContext Result.success()
        }
        val state = readState()
        try {
            showProgress("Preparing…", null)
            var job = getJob()
            if (job.getString("state") == "uploading") {
                upload(state)
                job = post("/jobs/$jobId/start", JSONObject().put("language", spec.getString("language")))
            }
            while (job.getString("state") != "done") {
                if (job.getString("state") == "failed") {
                    throw HttpException(0, job.optString("error", "The server could not create the read-along."))
                }
                report(state, "server", serverText(job), serverProgress(job))
                delay(POLL_MS)
                job = getJob()
            }
            val result = download(state)
            try {
                request("DELETE", "/jobs/$jobId")
            } catch (_: Exception) {
                // the server deletes old jobs on its own
            }
            state.put("phase", "done").put("resultUri", "file://${result.absolutePath}")
                .put("progress", 1.0).remove("error")
            writeState(state)
            File(applicationContext.filesDir, SPEC_FILE).delete()
            deletePicked()
            notifyFinal("Read-along ready", "$title: open Storyteller to add it to your library.")
            Result.success()
        } catch (e: HttpException) {
            if (e.status == 0 || e.status in 400..499) {
                fail(state, e.message ?: "Failed")
            } else {
                Result.retry()
            }
        } catch (e: IOException) {
            // Network trouble: WorkManager retries when there is a connection.
            report(state, state.optString("phase", "upload"), "Waiting for the network…", null)
            Result.retry()
        } catch (e: Exception) {
            fail(state, e.message ?: e.toString())
        }
    }

    private fun fail(state: JSONObject, message: String): Result {
        state.put("phase", "failed").put("error", message)
        writeState(state)
        File(applicationContext.filesDir, SPEC_FILE).delete()
        deletePicked()
        try {
            request("DELETE", "/jobs/$jobId")
        } catch (_: Exception) {
        }
        notifyFinal("Read-along failed", "$title: $message")
        return Result.failure()
    }

    // ----- steps -----------------------------------------------------------

    private suspend fun upload(state: JSONObject) {
        val files = spec.getJSONArray("files")
        val uploaded = state.optJSONArray("uploaded") ?: JSONArray().also { state.put("uploaded", it) }
        val done = (0 until uploaded.length()).map { uploaded.getString(it) }.toMutableSet()
        var total = 0L
        for (i in 0 until files.length()) total += files.getJSONObject(i).getLong("size")
        var sent = 0L
        for (i in 0 until files.length()) {
            val file = files.getJSONObject(i)
            val name = file.getString("name")
            val size = file.getLong("size")
            val kind = file.getString("kind")
            if (name in done) {
                sent += size
                continue
            }
            val label = if (kind == "epub") "Sending the book" else "Sending audio ${i} of ${files.length() - 1}"
            val path = if (kind == "epub") {
                "/jobs/$jobId/epub"
            } else {
                "/jobs/$jobId/audio/" + URLEncoder.encode(name, "UTF-8").replace("+", "%20")
            }
            val base = sent
            putFile(path, File(file.getString("path"))) { bytes ->
                report(state, "upload", label, (base + bytes).toDouble() / total)
            }
            sent += size
            uploaded.put(name)
            done.add(name)
            writeState(state)
        }
    }

    private suspend fun download(state: JSONObject): File {
        val target = File(applicationContext.cacheDir, "readalong-$jobId.epub")
        val part = File(applicationContext.cacheDir, "readalong-$jobId.epub.part")
        val connection = open("GET", "/jobs/$jobId/result")
        try {
            check(connection)
            val length = connection.contentLengthLong
            var bytes = 0L
            connection.inputStream.use { input ->
                part.outputStream().use { output ->
                    val buffer = ByteArray(256 * 1024)
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        output.write(buffer, 0, n)
                        bytes += n
                        if (length > 0) {
                            report(state, "download", "Downloading the read-along", bytes.toDouble() / length)
                        }
                    }
                }
            }
            if (length > 0 && bytes != length) throw IOException("Download interrupted")
        } finally {
            connection.disconnect()
        }
        if (!part.renameTo(target)) throw IOException("Could not save the read-along")
        return target
    }

    // ----- HTTP ------------------------------------------------------------

    private fun open(method: String, path: String): HttpURLConnection {
        val connection = URL(server + path).openConnection() as HttpURLConnection
        connection.requestMethod = method
        connection.connectTimeout = 30_000
        connection.readTimeout = 120_000
        connection.setRequestProperty("Authorization", "Bearer $token")
        return connection
    }

    private fun check(connection: HttpURLConnection) {
        val status = connection.responseCode
        if (status in 200..299) return
        val body = try {
            connection.errorStream?.bufferedReader()?.readText().orEmpty()
        } catch (_: Exception) {
            ""
        }
        val message = try {
            JSONObject(body).optString("error").ifEmpty { null }
        } catch (_: Exception) {
            null
        } ?: "Server error $status"
        throw HttpException(status, if (status == 401) "The access token is wrong." else message)
    }

    private fun request(method: String, path: String, body: JSONObject? = null): JSONObject {
        val connection = open(method, path)
        try {
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(body.toString().toByteArray()) }
            }
            check(connection)
            val text = connection.inputStream.bufferedReader().readText()
            return if (text.isBlank()) JSONObject() else JSONObject(text)
        } finally {
            connection.disconnect()
        }
    }

    private fun getJob() = request("GET", "/jobs/$jobId")
    private fun post(path: String, body: JSONObject) = request("POST", path, body)

    private suspend fun putFile(path: String, file: File, onProgress: suspend (Long) -> Unit) {
        val connection = open("PUT", path)
        try {
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/octet-stream")
            connection.setFixedLengthStreamingMode(file.length())
            var bytes = 0L
            file.inputStream().use { input ->
                connection.outputStream.use { output ->
                    val buffer = ByteArray(256 * 1024)
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        output.write(buffer, 0, n)
                        bytes += n
                        onProgress(bytes)
                    }
                }
            }
            check(connection)
        } finally {
            connection.disconnect()
        }
    }

    // ----- state and notifications -------------------------------------------

    private fun readState(): JSONObject {
        val file = File(applicationContext.filesDir, STATE_FILE)
        val state = try {
            JSONObject(file.readText())
        } catch (_: Exception) {
            JSONObject()
        }
        if (state.optString("jobId") != jobId) {
            return JSONObject().put("jobId", jobId).put("title", title)
        }
        return state
    }

    private fun writeState(state: JSONObject) {
        state.put("updatedAt", System.currentTimeMillis())
        val file = File(applicationContext.filesDir, STATE_FILE)
        val tmp = File(applicationContext.filesDir, "$STATE_FILE.tmp")
        tmp.writeText(state.toString())
        tmp.renameTo(file)
    }

    private suspend fun report(state: JSONObject, phase: String, text: String, progress: Double?) {
        val now = System.currentTimeMillis()
        state.put("phase", phase).put("text", text)
        if (progress != null) state.put("progress", progress.coerceIn(0.0, 1.0)) else state.remove("progress")
        if (now - lastNotified < 1_000 && progress != null && progress < 1.0) return
        lastNotified = now
        writeState(state)
        showProgress(text, progress)
    }

    private fun serverText(job: JSONObject): String {
        val percent = (job.optDouble("progress", 0.0) * 100).toInt()
        return when (job.getString("state")) {
            "queued" -> "Waiting for the server…"
            "running" -> when (job.optString("phase")) {
                "analysing audio" -> "Listening to the audiobook · $percent%"
                "marking up text" -> "Reading the book"
                else -> "Matching sentences to the audio"
            }
            else -> "Waiting for the server…"
        }
    }

    private fun serverProgress(job: JSONObject): Double? =
        if (job.getString("state") == "running") job.optDouble("progress", 0.0) else null

    private fun deletePicked() {
        try {
            val files = spec.getJSONArray("files")
            for (i in 0 until files.length()) File(files.getJSONObject(i).getString("path")).delete()
        } catch (_: Exception) {
        }
    }

    private fun ensureChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = applicationContext.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_PROGRESS, "Read-along progress", NotificationManager.IMPORTANCE_LOW)
        )
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_DONE, "Read-along finished", NotificationManager.IMPORTANCE_DEFAULT)
        )
    }

    private fun openAppIntent(): PendingIntent? {
        val intent = applicationContext.packageManager
            .getLaunchIntentForPackage(applicationContext.packageName) ?: return null
        return PendingIntent.getActivity(
            applicationContext, 0, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun foregroundInfo(text: String, progress: Double?): ForegroundInfo {
        ensureChannels()
        val builder = NotificationCompat.Builder(applicationContext, CHANNEL_PROGRESS)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle(title)
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openAppIntent())
            .setProgress(1000, ((progress ?: 0.0) * 1000).toInt(), progress == null)
        val notification = builder.build()
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ForegroundInfo(NOTIFICATION_PROGRESS, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            ForegroundInfo(NOTIFICATION_PROGRESS, notification)
        }
    }

    /**
     * Android 12+ refuses to start a foreground service while the app is in
     * the background (a retry after the network came back, say). The work
     * still runs then, just without the ongoing notification, and resumes
     * where it was if Android stops it.
     */
    private suspend fun showProgress(text: String, progress: Double?) {
        try {
            setForeground(foregroundInfo(text, progress))
        } catch (_: Exception) {
            try {
                applicationContext.getSystemService(NotificationManager::class.java)
                    .notify(NOTIFICATION_PROGRESS, foregroundInfo(text, progress).notification)
            } catch (_: SecurityException) {
            }
        }
    }

    override suspend fun getForegroundInfo(): ForegroundInfo = foregroundInfo("Preparing…", null)

    private fun notifyFinal(heading: String, text: String) {
        NotificationManagerCompatHelper.cancel(applicationContext, NOTIFICATION_PROGRESS)
        ensureChannels()
        val notification = NotificationCompat.Builder(applicationContext, CHANNEL_DONE)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle(heading)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setAutoCancel(true)
            .setContentIntent(openAppIntent())
            .build()
        try {
            applicationContext.getSystemService(NotificationManager::class.java)
                .notify(NOTIFICATION_DONE, notification)
        } catch (_: SecurityException) {
            // notifications not allowed; the app still imports on next open
        }
    }
}

private object NotificationManagerCompatHelper {
    fun cancel(context: Context, id: Int) {
        context.getSystemService(NotificationManager::class.java)?.cancel(id)
    }
}
