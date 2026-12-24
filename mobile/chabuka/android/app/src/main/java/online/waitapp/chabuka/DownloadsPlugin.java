package online.waitapp.chabuka;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

/**
 * Saves a file straight into the phone's Downloads folder (Downloads/Chabuka), the way other apps do, so a calendar
 * file, route, CSV or poster lands where people expect it instead of only in a share sheet.
 *
 * Android 10+ (API 29) writes through MediaStore.Downloads and needs no permission. Android 7-9 writes to the public
 * Downloads folder and asks for the old storage permission once (declared with maxSdkVersion 28 in the manifest).
 *
 * The site calls it through registerPlugin('ChabukaDownloads'): save -> { uri, name }, then open or share that uri.
 */
@CapacitorPlugin(
    name = "ChabukaDownloads",
    permissions = { @Permission(strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }, alias = "storage") }
)
public class DownloadsPlugin extends Plugin {

    private static final String FOLDER = "Chabuka";

    @PluginMethod
    public void save(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "storageGranted");
            return;
        }
        doSave(call);
    }

    @PermissionCallback
    private void storageGranted(PluginCall call) {
        if (getPermissionState("storage") == PermissionState.GRANTED) doSave(call);
        else call.reject("Allow storage so Chabuka can save to Downloads.", "PERMISSION_DENIED");
    }

    private void doSave(PluginCall call) {
        String name = safeName(call.getString("filename", "chabuka-file"));
        String mime = call.getString("mimeType", "application/octet-stream");
        String data = call.getString("data");
        if (data == null) {
            call.reject("Nothing to save.");
            return;
        }
        byte[] bytes;
        try {
            bytes = Base64.decode(data, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            call.reject("The file could not be read.");
            return;
        }

        try {
            Uri uri;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = getContext().getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER);
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) throw new IllegalStateException("No Downloads folder");
                try (OutputStream out = resolver.openOutputStream(uri)) {
                    if (out == null) throw new IllegalStateException("Could not open the file");
                    out.write(bytes);
                }
                values.clear();
                values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                resolver.update(uri, values, null, null);
                // MediaStore may have renamed it ("route (1).gpx") if the name was taken: report the real name.
                String saved = name;
                try (android.database.Cursor c = resolver.query(uri, new String[] { MediaStore.MediaColumns.DISPLAY_NAME }, null, null, null)) {
                    if (c != null && c.moveToFirst()) saved = c.getString(0);
                }
                JSObject ret = new JSObject();
                ret.put("uri", uri.toString());
                ret.put("name", saved);
                call.resolve(ret);
                return;
            }

            File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), FOLDER);
            if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("Could not make the Downloads folder");
            File file = uniqueFile(dir, name);
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(bytes);
            }
            MediaScannerConnection.scanFile(getContext(), new String[] { file.getAbsolutePath() }, new String[] { mime }, null);
            uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            JSObject ret = new JSObject();
            ret.put("uri", uri.toString());
            ret.put("name", file.getName());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not save to Downloads.", e);
        }
    }

    @PluginMethod
    public void open(PluginCall call) {
        Intent intent = viewOrSend(call, Intent.ACTION_VIEW);
        if (intent == null) return;
        try {
            getActivity().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("No app on this phone opens this kind of file. It is in Downloads/Chabuka.", "NO_APP");
        }
    }

    @PluginMethod
    public void share(PluginCall call) {
        Intent send = viewOrSend(call, Intent.ACTION_SEND);
        if (send == null) return;
        try {
            getActivity().startActivity(Intent.createChooser(send, null));
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("Nothing on this phone can share this file.", "NO_APP");
        }
    }

    private Intent viewOrSend(PluginCall call, String action) {
        String uriText = call.getString("uri");
        if (uriText == null) {
            call.reject("No file given.");
            return null;
        }
        Uri uri = Uri.parse(uriText);
        String mime = call.getString("mimeType", "*/*");
        Intent intent = new Intent(action);
        if (Intent.ACTION_SEND.equals(action)) {
            intent.setType(mime);
            intent.putExtra(Intent.EXTRA_STREAM, uri);
        } else {
            intent.setDataAndType(uri, mime);
        }
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        return intent;
    }

    private static String safeName(String name) {
        String cleaned = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", " ").trim();
        return cleaned.isEmpty() ? "chabuka-file" : cleaned;
    }

    private static File uniqueFile(File dir, String name) {
        File file = new File(dir, name);
        if (!file.exists()) return file;
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 1; i < 1000; i++) {
            File next = new File(dir, base + " (" + i + ")" + ext);
            if (!next.exists()) return next;
        }
        return new File(dir, base + " " + System.currentTimeMillis() + ext);
    }
}
