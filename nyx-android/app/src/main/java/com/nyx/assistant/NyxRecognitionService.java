package com.nyx.assistant;

import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.ResolveInfo;
import android.os.Bundle;
import android.os.RemoteException;
import android.speech.RecognitionListener;
import android.speech.RecognitionService;
import android.speech.SpeechRecognizer;

/**
 * Android makes the default assistant the phone's default speech recognizer too. Nyx does its own listening
 * elsewhere, so other apps' dictation is passed on to the recognizer that was already on the phone.
 */
public class NyxRecognitionService extends RecognitionService {
    private SpeechRecognizer real;

    @Override
    protected void onStartListening(Intent intent, Callback cb) {
        close();
        ComponentName other = null;
        for (ResolveInfo r : getPackageManager().queryIntentServices(new Intent(SERVICE_INTERFACE), 0)) {
            if (r.serviceInfo.packageName.equals(getPackageName())) continue;
            if (other == null || r.serviceInfo.packageName.startsWith("com.google.android")) {
                other = new ComponentName(r.serviceInfo.packageName, r.serviceInfo.name);
            }
        }
        if (other == null) {
            send(() -> cb.error(SpeechRecognizer.ERROR_CLIENT));
            return;
        }
        real = SpeechRecognizer.createSpeechRecognizer(this, other);
        real.setRecognitionListener(new RecognitionListener() {
            @Override public void onReadyForSpeech(Bundle b) { send(() -> cb.readyForSpeech(b)); }
            @Override public void onBeginningOfSpeech() { send(cb::beginningOfSpeech); }
            @Override public void onRmsChanged(float v) { send(() -> cb.rmsChanged(v)); }
            @Override public void onBufferReceived(byte[] b) { send(() -> cb.bufferReceived(b)); }
            @Override public void onEndOfSpeech() { send(cb::endOfSpeech); }
            @Override public void onError(int e) { send(() -> cb.error(e)); }
            @Override public void onResults(Bundle b) { send(() -> cb.results(b)); }
            @Override public void onPartialResults(Bundle b) { send(() -> cb.partialResults(b)); }
            @Override public void onEvent(int type, Bundle b) {}
        });
        real.startListening(intent);
    }

    @Override protected void onStopListening(Callback cb) { if (real != null) real.stopListening(); }
    @Override protected void onCancel(Callback cb) { close(); }

    @Override
    public void onDestroy() {
        close();
        super.onDestroy();
    }

    private void close() {
        if (real != null) real.destroy();
        real = null;
    }

    private interface Call { void run() throws RemoteException; }

    private static void send(Call c) {
        try { c.run(); } catch (RemoteException ignored) {}
    }
}
