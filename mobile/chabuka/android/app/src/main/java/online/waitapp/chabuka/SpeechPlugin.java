package online.waitapp.chabuka;

import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

/**
 * Gaffer's voice. An Android WebView has no speechSynthesis (Chrome does), so spoken replies use the phone's own
 * text-to-speech instead. The site calls it through registerPlugin('ChabukaSpeech'): speak resolves when the words
 * have been said or were cut off by cancel, and rejects when the phone has no usable voice.
 *
 * Everything runs on the main thread, so the lists below need no locking.
 */
@CapacitorPlugin(name = "ChabukaSpeech")
public class SpeechPlugin extends Plugin {

    private enum Voice { OFF, STARTING, READY, FAILED }

    private TextToSpeech tts;
    private Voice voice = Voice.OFF;
    /** Asked for while the voice was still starting. */
    private final List<PluginCall> waiting = new ArrayList<>();
    /** Being said now, by utterance id. */
    private final Map<String, PluginCall> saying = new HashMap<>();

    @PluginMethod
    public void speak(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            if (voice == Voice.READY) {
                say(call);
                return;
            }
            waiting.add(call);
            if (voice != Voice.STARTING) start();
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            stopAll();
            call.resolve();
        });
    }

    private void start() {
        voice = Voice.STARTING;
        tts = new TextToSpeech(getContext(), status -> getBridge().executeOnMainThread(() -> started(status)));
    }

    private void started(int status) {
        boolean ok = status == TextToSpeech.SUCCESS && tts != null && speaksEnglish();
        voice = ok ? Voice.READY : Voice.FAILED;
        List<PluginCall> asked = new ArrayList<>(waiting);
        waiting.clear();
        if (!ok) {
            if (tts != null) tts.shutdown();
            tts = null;
            for (PluginCall call : asked) call.reject("This phone has no voice set up.", "NO_VOICE");
            return;
        }
        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override
            public void onStart(String id) {}

            @Override
            public void onDone(String id) {
                said(id);
            }

            @Override
            public void onError(String id) {
                said(id);
            }

            @Override
            public void onStop(String id, boolean interrupted) {
                said(id);
            }
        });
        for (PluginCall call : asked) say(call);
    }

    /** The phone's own English if it is set to one, otherwise British, then American. */
    private boolean speaksEnglish() {
        Locale phone = Locale.getDefault();
        Locale[] tries = "en".equals(phone.getLanguage())
                ? new Locale[] { phone, Locale.UK, Locale.US }
                : new Locale[] { Locale.UK, Locale.US };
        for (Locale locale : tries) {
            if (tts.setLanguage(locale) >= TextToSpeech.LANG_AVAILABLE) return true;
        }
        return false;
    }

    private void say(PluginCall call) {
        String text = call.getString("text", "");
        if (text == null || text.trim().isEmpty()) {
            call.resolve();
            return;
        }
        int limit = TextToSpeech.getMaxSpeechInputLength() - 1;
        if (text.length() > limit) text = text.substring(0, limit);
        tts.setSpeechRate(call.getFloat("rate", 1f));
        tts.setPitch(call.getFloat("pitch", 1f));
        String id = UUID.randomUUID().toString();
        saying.put(id, call);
        if (tts.speak(text, TextToSpeech.QUEUE_ADD, null, id) != TextToSpeech.SUCCESS) {
            saying.remove(id);
            call.reject("The phone's voice stopped working.", "NO_VOICE");
        }
    }

    private void said(String id) {
        getBridge().executeOnMainThread(() -> {
            PluginCall call = saying.remove(id);
            if (call != null) call.resolve();
        });
    }

    private void stopAll() {
        List<PluginCall> cut = new ArrayList<>(saying.values());
        cut.addAll(waiting);
        saying.clear();
        waiting.clear();
        if (tts != null && voice == Voice.READY) tts.stop();
        for (PluginCall call : cut) call.resolve();
    }

    /** Leaving the app cuts Gaffer off mid-sentence rather than leaving a voice talking from a pocket. */
    @Override
    protected void handleOnPause() {
        stopAll();
        super.handleOnPause();
    }

    @Override
    protected void handleOnDestroy() {
        stopAll();
        if (tts != null) tts.shutdown();
        tts = null;
        voice = Voice.OFF;
        super.handleOnDestroy();
    }
}
