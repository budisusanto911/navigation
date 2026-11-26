package id.nav.copilot

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.ArrayDeque
import java.util.Locale
import java.util.UUID

/** Priority TTS queue with Indonesian locale and AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK. */
class VoiceQueue(context: Context) {
    private data class Cue(val id: String, val text: String, val pri: Priority, val at: Long)

    private val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val q = ArrayDeque<Cue>()
    private val recent = HashMap<String, Long>()
    private var cur: Cue? = null
    private var ready = false
    @Volatile var muted = false

    private val focusReq: AudioFocusRequest? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            .build()
    } else null

    private val tts = TextToSpeech(context.applicationContext) { status ->
        if (status == TextToSpeech.SUCCESS) {
            ready = true
            next()
        }
    }.apply {
        language = Locale("id", "ID")
        setSpeechRate(1.05f)
        setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {}
            override fun onDone(utteranceId: String?) = finish(utteranceId)
            @Deprecated("Deprecated in API 21")
            override fun onError(utteranceId: String?) = finish(utteranceId)
            override fun onError(utteranceId: String?, errorCode: Int) = finish(utteranceId)
        })
    }

    @Synchronized
    fun speak(text: String, pri: Priority = Priority.HIGH) {
        if (muted || text.isBlank()) return
        val now = System.currentTimeMillis()
        if ((recent[text] ?: 0L) > now - 3000L) return
        recent[text] = now

        val cue = Cue(UUID.randomUUID().toString(), text, pri, now)
        if (pri == Priority.CRITICAL) {
            q.clear()
            cur = null
            tts.stop()
            q.addLast(cue)
        } else {
            q.addLast(cue)
            if (q.size > 3) {
                val normal = q.firstOrNull { it.pri == Priority.NORMAL }
                if (normal != null) q.remove(normal) else q.removeFirst()
            }
        }
        next()
    }

    @Synchronized
    private fun next() {
        if (!ready || cur != null || q.isEmpty()) return
        val cue = q.removeFirst()
        if (cue.pri == Priority.NORMAL && System.currentTimeMillis() - cue.at > 6000L) {
            next()
            return
        }
        cur = cue
        requestFocus()
        val params = Bundle().apply { putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, cue.id) }
        tts.speak(cue.text, TextToSpeech.QUEUE_FLUSH, params, cue.id)
    }

    @Synchronized
    private fun finish(utteranceId: String?) {
        if (cur?.id == utteranceId || utteranceId == null) {
            cur = null
            if (q.isEmpty()) abandonFocus()
            next()
        }
    }

    private fun requestFocus() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focusReq != null) {
            audio.requestAudioFocus(focusReq)
        } else {
            @Suppress("DEPRECATION")
            audio.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
        }
    }

    private fun abandonFocus() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focusReq != null) {
            audio.abandonAudioFocusRequest(focusReq)
        } else {
            @Suppress("DEPRECATION")
            audio.abandonAudioFocus(null)
        }
    }

    @Synchronized
    fun stop() {
        q.clear()
        cur = null
        tts.stop()
        abandonFocus()
    }

    fun shutdown() {
        stop()
        tts.shutdown()
    }
}
