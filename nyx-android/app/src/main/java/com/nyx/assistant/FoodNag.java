package com.nyx.assistant;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioManager;
import android.os.Build;
import android.speech.tts.TextToSpeech;

import org.json.JSONArray;
import org.json.JSONObject;


/**
 * Tells the server when SnapCalorie saved a meal, and nudges on the phone while one is missing.
 * The server decides what is owed and keeps nagging on its own if this stops reporting.
 */
final class FoodNag {
    private static final String APP = "com.snapcalorie.alpha002";
    private static final int ID = 2;
    private static final long NUDGE_EVERY = 10 * 60_000;
    private static long nudged;

    static void check(Context c, TextToSpeech tts) {
        if (Build.VERSION.SDK_INT < 34 || !Prefs.isConfigured(c)) return;
        new Thread(() -> {
            JSONObject report = Health.report(c);
            if (report == null) return;
            JSONObject o = NyxApi.food(Prefs.serverUrl(c), Prefs.token(c), report);
            if (o != null) show(c, tts, o);
        }, "nyx-food").start();
    }

    private static synchronized void show(Context c, TextToSpeech tts, JSONObject o) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        JSONArray owed = o.optJSONArray("owed");
        if (owed == null || owed.length() == 0) { nm.cancel(ID); nudged = 0; return; }
        if (o.optBoolean("quiet") || System.currentTimeMillis() - nudged < NUDGE_EVERY) return;
        nudged = System.currentTimeMillis();
        StringBuilder joined = new StringBuilder();
        for (int i = 0; i < owed.length(); i++) joined.append(i == 0 ? "" : " and ").append(owed.optString(i));
        String meals = joined.toString();
        String text = "Log your " + meals + " in SnapCalorie.";
        nm.createNotificationChannel(new NotificationChannel("food", "Food log", NotificationManager.IMPORTANCE_HIGH));
        Intent open = c.getPackageManager().getLaunchIntentForPackage(APP);
        Notification.Builder b = new Notification.Builder(c, "food").setSmallIcon(R.drawable.ic_nyx).setContentTitle("Nyx")
                .setContentText(text).setOngoing(true);
        if (open != null) b.setContentIntent(PendingIntent.getActivity(c, 1, open, PendingIntent.FLAG_IMMUTABLE));
        nm.cancel(ID); // so it pops up again, not just sits there
        nm.notify(ID, b.build());
        // Out loud only when the ringer is on: not on silent or vibrate, as in class.
        boolean ringer = c.getSystemService(AudioManager.class).getRingerMode() == AudioManager.RINGER_MODE_NORMAL;
        if (ringer && tts != null && NyxService.state == NyxService.State.IDLE) tts.speak("Boss, " + text, TextToSpeech.QUEUE_FLUSH, null, "food");
    }
}
