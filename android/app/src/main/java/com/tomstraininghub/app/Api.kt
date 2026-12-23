package com.tomstraininghub.app

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** The site's widget API (/api/widget/v1). */
object Api {
    class Unauthorized : IOException("widget key refused")

    private fun open(path: String, key: String): HttpURLConnection =
        (URL(BuildConfig.SITE_URL + path).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 30_000
            setRequestProperty("Authorization", "Bearer $key")
            setRequestProperty("Accept", "application/json")
        }

    private fun HttpURLConnection.body(): String {
        val code = responseCode
        if (code == 401) throw Unauthorized()
        if (code !in 200..299) throw IOException("HTTP $code")
        return inputStream.bufferedReader().use { it.readText() }
    }

    /** Today's summary as JSON, checked to parse. Kept raw: a field this app doesn't know yet is just carried. */
    fun summaryJson(key: String): String = open("/api/widget/v1", key).run {
        try { body().also { Summary.parse(it) } } finally { disconnect() }
    }

    /** One drink. The same clientId twice is counted once, so a retry is safe. */
    fun logWater(key: String, oz: Int, clientId: String, loggedAt: String) {
        open("/api/widget/v1/water", key).run {
            try {
                requestMethod = "POST"
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                outputStream.use {
                    it.write("""{"oz":$oz,"client_id":"$clientId","logged_at":"$loggedAt"}""".toByteArray())
                }
                body()
            } finally {
                disconnect()
            }
        }
    }
}
