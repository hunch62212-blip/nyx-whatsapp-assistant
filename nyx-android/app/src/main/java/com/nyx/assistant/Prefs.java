package com.nyx.assistant;

import android.content.Context;
import android.content.SharedPreferences;

public final class Prefs {
    private static final String NAME = "nyx_prefs";
    private static final String KEY_URL = "server_url";
    private static final String KEY_TOKEN = "token";
    private static final String KEY_SPEAK = "speak_replies";
    private static final String KEY_WAKE = "wake_word";
    private static final String KEY_SENSITIVE = "sensitive";

    private Prefs() {}

    private static SharedPreferences sp(Context ctx) {
        return ctx.getSharedPreferences(NAME, Context.MODE_PRIVATE);
    }

    public static String serverUrl(Context ctx) {
        return sp(ctx).getString(KEY_URL, "").trim();
    }

    public static String token(Context ctx) {
        return sp(ctx).getString(KEY_TOKEN, "").trim();
    }

    public static boolean speakReplies(Context ctx) {
        return sp(ctx).getBoolean(KEY_SPEAK, true);
    }

    public static boolean wakeWord(Context ctx) {
        return sp(ctx).getBoolean(KEY_WAKE, true);
    }

    public static boolean sensitive(Context ctx) {
        return sp(ctx).getBoolean(KEY_SENSITIVE, false);
    }

    public static boolean isConfigured(Context ctx) {
        return !serverUrl(ctx).isEmpty() && !token(ctx).isEmpty();
    }

    public static void save(Context ctx, String url, String token, boolean speak, boolean wake, boolean sensitive) {
        String cleanUrl = url == null ? "" : url.trim();
        while (cleanUrl.endsWith("/")) {
            cleanUrl = cleanUrl.substring(0, cleanUrl.length() - 1);
        }
        sp(ctx).edit()
                .putString(KEY_URL, cleanUrl)
                .putString(KEY_TOKEN, token == null ? "" : token.trim())
                .putBoolean(KEY_SPEAK, speak)
                .putBoolean(KEY_WAKE, wake)
                .putBoolean(KEY_SENSITIVE, sensitive)
                .apply();
    }
}
