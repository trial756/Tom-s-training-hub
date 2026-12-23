package com.tomstraininghub.app

import android.app.Activity
import android.os.Bundle
import android.widget.Toast
import com.tomstraininghub.app.widget.Widgets

/**
 * Opened by the site's Connect widget page with a new widget key. The link
 * names this app's package, so no other app is handed the key.
 */
class PairActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val key = intent.getStringExtra("key")
        if (key != null && KEY.matches(key)) {
            SecretStore.save(this, key)
            Widgets.refreshNow(this)
            Toast.makeText(this, "Widget connected", Toast.LENGTH_SHORT).show()
        } else {
            Toast.makeText(this, "That link didn't have a widget key", Toast.LENGTH_SHORT).show()
        }
        finish()
    }

    private companion object {
        val KEY = Regex("^tthw_[A-Za-z0-9_-]{43}$")
    }
}
