package online.waitapp.chabuka;

import android.os.Bundle;
import android.view.View;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import com.getcapacitor.BridgeActivity;

/**
 * Keeps the WebView clear of the status bar, the navigation bar and any display cutout.
 *
 * Apps targeting API 36 are forced edge-to-edge on Android 15 and 16, so without this the site draws underneath both
 * system bars (the same problem the WaitApp app had, fixed the same way). The insets are applied as native padding on
 * the content view, not handed to CSS, because Android WebView does not reliably surface them as
 * env(safe-area-inset-*). Returning CONSUMED keeps them from also reaching the page, so nothing is padded twice.
 */
public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Local plugin: save files straight to Downloads/Chabuka (see DownloadsPlugin).
        registerPlugin(DownloadsPlugin.class);
        // Local plugin: Gaffer's voice, which the WebView does not have (see SpeechPlugin).
        registerPlugin(SpeechPlugin.class);
        super.onCreate(savedInstanceState);

        View content = findViewById(android.R.id.content);
        if (content == null) return;

        // The theme's window background is the splash drawable; paint the bar strips Chabuka's own colour instead.
        content.setBackgroundColor(getResources().getColor(R.color.chabuka_background, getTheme()));

        ViewCompat.setOnApplyWindowInsetsListener(content, (view, windowInsets) -> {
            Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
    }
}
