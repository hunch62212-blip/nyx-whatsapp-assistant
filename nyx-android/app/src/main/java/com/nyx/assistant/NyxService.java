package com.nyx.assistant;

import android.Manifest;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.media.ToneGenerator;
import android.media.audiofx.AcousticEchoCanceler;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.util.Log;

import com.k2fsa.sherpa.onnx.KeywordSpotter;
import com.k2fsa.sherpa.onnx.KeywordSpotterConfig;
import com.k2fsa.sherpa.onnx.OnlineModelConfig;
import com.k2fsa.sherpa.onnx.OnlineStream;
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig;
import com.k2fsa.sherpa.onnx.SileroVadModelConfig;
import com.k2fsa.sherpa.onnx.Vad;
import com.k2fsa.sherpa.onnx.VadModelConfig;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.Locale;
import java.util.concurrent.CompletableFuture;

/**
 * Nyx's ear and mouth. Waits for "hey Nyx" on the phone itself (nothing leaves it until then), records the request,
 * sends the sound to the server, which checks that it is Boss's voice, and reads the reply aloud.
 */
public class NyxService extends Service {
    private static final String TAG = "Nyx";
    private static final String LISTEN = "listen", TYPED = "typed", CANCEL = "cancel", TEACH = "teach", WAKE = "wake";
    private static final int RATE = 16000, CHUNK = RATE / 10;       // 100 ms
    private static final int PREROLL = 16;                          // chunks kept from before the wake word was recognized
    private static final int VAD_WINDOW = 512;

    public enum State { IDLE, LISTENING, THINKING, SPEAKING }

    /** What the sheet shows. */
    public static volatile State state = State.IDLE;
    public static volatile String heard = "", reply = "", note = "";
    public static volatile Runnable onChange;
    private static volatile boolean running;

    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile Thread ear;
    private volatile boolean stop, wakeOn;
    private volatile int turn;                      // goes up when a request starts or is cancelled; late answers are dropped
    private volatile boolean captureWanted, teach;
    private volatile NyxApi.Call call;
    private TextToSpeech tts;
    private boolean ttsReady;
    private String waitingToSay;
    private PowerManager.WakeLock lock;

    // ---- how the rest of the app talks to it ----

    public static void startWakeWord(Context c) {
        if (Prefs.wakeWord(c) && Prefs.isConfigured(c)) send(c, WAKE, null);
    }
    public static void listen(Context c) { send(c, LISTEN, null); }
    public static void teach(Context c) { send(c, TEACH, null); }
    public static void ask(Context c, String text) { send(c, TYPED, text); }
    public static void cancel(Context c) { if (running) send(c, CANCEL, null); }
    public static void settingsChanged(Context c) {
        if (running) c.stopService(new Intent(c, NyxService.class));
        startWakeWord(c);
    }

    private static void send(Context c, String action, String text) {
        if (c.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return;
        try {
            c.startForegroundService(new Intent(c, NyxService.class).setAction(action).putExtra("text", text));
        } catch (RuntimeException e) { Log.w(TAG, "cannot start: " + e.getMessage()); }
    }

    // While the ear is on, the food log is looked at every 3 minutes.
    private final Runnable food = new Runnable() {
        @Override public void run() {
            FoodNag.check(NyxService.this, tts);
            main.postDelayed(this, 180_000);
        }
    };

    // ---- service ----

    @Override public IBinder onBind(Intent i) { return null; }

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        tts = new TextToSpeech(this, status -> main.post(() -> {
            if (status != TextToSpeech.SUCCESS || tts == null) return;
            tts.setLanguage(Locale.US);
            ttsReady = true;
            if (waitingToSay != null) speak(waitingToSay, turn);
        }));
        main.postDelayed(food, 5000);
        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override public void onStart(String id) {}
            @Override public void onDone(String id) { main.post(() -> spoken(id)); }
            @Override public void onError(String id) { main.post(() -> spoken(id)); }
        });
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int id) {
        try {
            startForeground(1, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
        } catch (RuntimeException e) { // Android may refuse the microphone in the background unless Nyx is the default assistant
            Log.w(TAG, "no microphone in the background: " + e.getMessage());
            stopSelf();
            return START_NOT_STICKY;
        }
        wakeOn = Prefs.wakeWord(this) && Prefs.isConfigured(this);
        String action = intent == null || intent.getAction() == null ? WAKE : intent.getAction();
        switch (action) {
            case LISTEN: hush(); teach = false; captureWanted = true; show(State.LISTENING, "", "", ""); break;
            case TEACH: hush(); teach = true; captureWanted = true; show(State.LISTENING, "", "", "Say a sentence or two so Nyx learns your voice."); break;
            case TYPED:
                hush();
                // Typed requests skip the voice check, so they are only taken on an unlocked phone.
                if (getSystemService(KeyguardManager.class).isKeyguardLocked()) finishTurn("Unlock the phone to type.");
                else request(intent.getStringExtra("text"), null);
                break;
            case CANCEL: hush(); finishTurn(""); break;
            default: break;
        }
        if (wakeOn || captureWanted) startEar();
        return wakeOn ? START_STICKY : START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        main.removeCallbacks(food);
        hush();
        stop = true;
        running = false;
        if (tts != null) { tts.shutdown(); tts = null; }
        show(State.IDLE, heard, reply, "");
        super.onDestroy();
    }

    private Notification notification() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel("ear", "Listening", NotificationManager.IMPORTANCE_LOW));
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, "ear").setSmallIcon(R.drawable.ic_nyx).setContentTitle("Nyx")
                .setContentText(Prefs.wakeWord(this) ? "Waiting for \"hey Nyx\"" : "Listening").setContentIntent(open).setOngoing(true).build();
    }

    private void show(State s, String h, String r, String n) {
        state = s; heard = h; reply = r; note = n;
        main.post(() -> { Runnable f = onChange; if (f != null) f.run(); });
    }

    // ---- the ear: one thread that owns the microphone ----

    private synchronized void startEar() {
        if (ear != null) return;
        stop = false;
        ear = new Thread(() -> {
            try { hearLoop(); } catch (Throwable t) {
                Log.e(TAG, "ear stopped", t);
                show(State.IDLE, "", "", "Microphone problem: " + t.getMessage());
            } finally {
                ear = null;
                if (lock != null && lock.isHeld()) lock.release();
                if (!stop) main.post(this::stopSelf);
            }
        }, "nyx-ear");
        ear.start();
    }

    private KeywordSpotter spotter() {
        OnlineTransducerModelConfig t = new OnlineTransducerModelConfig();
        t.setEncoder("kws-encoder.onnx"); t.setDecoder("kws-decoder.onnx"); t.setJoiner("kws-joiner.onnx");
        OnlineModelConfig m = new OnlineModelConfig();
        m.setTransducer(t); m.setTokens("kws-tokens.txt"); m.setNumThreads(1);
        KeywordSpotterConfig k = new KeywordSpotterConfig();
        k.setModelConfig(m); k.setKeywordsFile("kws-keywords.txt");
        k.setKeywordsScore(2f);
        k.setKeywordsThreshold(Prefs.sensitive(this) ? 0.08f : 0.15f);
        return new KeywordSpotter(getAssets(), k);
    }

    private Vad vad() {
        SileroVadModelConfig s = new SileroVadModelConfig();
        s.setModel("silero_vad.onnx"); s.setThreshold(0.5f); s.setMinSilenceDuration(0.25f); s.setMinSpeechDuration(0.1f);
        s.setWindowSize(VAD_WINDOW); s.setMaxSpeechDuration(30f);
        VadModelConfig v = new VadModelConfig();
        v.setSileroVadModelConfig(s); v.setSampleRate(RATE); v.setNumThreads(1);
        return new Vad(getAssets(), v);
    }

    private interface Mic { void read(short[] chunk) throws IOException; void close(); default void cancelEcho(boolean on) {} }

    private Mic openMic() throws IOException {
        // Testing over USB only: a recording in the app's private folder is played to Nyx in place of the microphone.
        File fake = new File(getFilesDir(), "mic.pcm");
        if (fake.exists()) {
            InputStream in = new FileInputStream(fake);
            return new Mic() {
                @Override public void read(short[] c) throws IOException {
                    byte[] b = new byte[c.length * 2];
                    int n = in.readNBytes(b, 0, b.length);
                    for (int i = 0; i < c.length; i++) c[i] = i * 2 + 1 < n ? (short) ((b[i * 2] & 255) | b[i * 2 + 1] << 8) : 0;
                    SystemClock.sleep(100);
                }
                @Override public void close() { try { in.close(); } catch (IOException ignored) {} }
            };
        }
        int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        AudioRecord rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT, Math.max(min, RATE * 2 * 2));
        if (rec.getState() != AudioRecord.STATE_INITIALIZED) { rec.release(); throw new IOException("microphone is busy"); }
        rec.startRecording();
        return new Mic() {
            private AcousticEchoCanceler aec;
            // Lets Nyx hear "hey Nyx" over its own voice. Off otherwise: it keeps the phone's audio chip driver busy.
            @Override public void cancelEcho(boolean on) {
                if (on == (aec != null) || !AcousticEchoCanceler.isAvailable()) return;
                if (on) { aec = AcousticEchoCanceler.create(rec.getAudioSessionId()); if (aec != null) aec.setEnabled(true); }
                else { aec.release(); aec = null; }
            }
            @Override public void read(short[] c) throws IOException {
                for (int got = 0; got < c.length; ) {
                    int n = rec.read(c, got, c.length - got);
                    if (n <= 0) throw new IOException("microphone stopped (" + n + ")");
                    got += n;
                }
            }
            @Override public void close() { cancelEcho(false); rec.release(); }
        };
    }

    private void hearLoop() throws IOException {
        lock = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "nyx:ear");
        lock.acquire();
        KeywordSpotter kws = wakeOn ? spotter() : null;
        OnlineStream stream = kws == null ? null : kws.createStream("");
        Vad vad = vad();
        Mic mic = openMic();
        Log.i(TAG, "listening" + (kws == null ? "" : " for hey Nyx"));
        ArrayDeque<short[]> recent = new ArrayDeque<>();
        ArrayDeque<Float> levels = new ArrayDeque<>(); // the last 5 s
        float floor = 0.01f;
        int loud = 0;
        try {
            while (!stop) {
                if (captureWanted) {
                    captureWanted = false;
                    capture(mic, vad, null, null);
                    recent.clear();
                    if (kws != null) kws.reset(stream);
                }
                if (kws == null) { if (captureWanted) continue; return; }
                mic.cancelEcho(state == State.SPEAKING);
                short[] c = new short[CHUNK];
                mic.read(c);
                recent.add(c);
                if (recent.size() > PREROLL) recent.poll();

                // In a quiet room the model rests, which saves most of the battery.
                float level = rms(c);
                levels.add(level);
                if (levels.size() > 50) levels.poll();
                floor = level < floor ? floor * 0.7f + level * 0.3f : Math.min(floor * 1.01f + 0.00001f, 0.05f);
                boolean wasQuiet = loud == 0;
                if (level > Math.max(floor * 1.6f, 0.0012f)) loud = 15; else if (loud > 0) loud--;
                if (loud == 0) continue;
                if (wasQuiet) { // bring it up to date with the half second before
                    kws.reset(stream);
                    int skip = recent.size() - 6, i = 0;
                    for (short[] r : recent) if (i++ >= skip && r != c) stream.acceptWaveform(floats(r), RATE);
                }
                stream.acceptWaveform(floats(c), RATE);
                boolean woke = false;
                while (kws.isReady(stream)) {
                    kws.decode(stream);
                    if (!kws.getResult(stream).getKeyword().isEmpty()) { woke = true; kws.reset(stream); }
                }
                if (!woke) continue;
                boolean active = state != State.IDLE;
                float clear = clarity(levels);
                hush();
                teach = false;
                CompletableFuture<Boolean> won = claim(clear, active);
                capture(mic, vad, recent, won);
                recent.clear();
                kws.reset(stream);
                loud = 0;
            }
        } finally {
            mic.close();
            vad.release();
            if (stream != null) stream.release();
            if (kws != null) kws.release();
        }
    }

    /** How far his voice stood above the room, in dB. The Mac measures it the same way (clarity() in NyxVoice.swift). */
    static float clarity(ArrayDeque<Float> levels) {
        Float[] all = levels.toArray(new Float[0]);
        if (all.length == 0) return 0;
        Float[] voice = Arrays.copyOfRange(all, Math.max(0, all.length - 16), all.length);
        Arrays.sort(all);
        Arrays.sort(voice);
        float noise = Math.max(all[all.length / 10], 0.0003f), loud = Math.max(voice[voice.length * 9 / 10], 0.0003f);
        return (float) (20 * Math.log10(loud / noise));
    }

    /** Ask the server whether this phone should answer, or another device that heard him better. */
    private CompletableFuture<Boolean> claim(float clear, boolean active) {
        int mine = turn;
        CompletableFuture<Boolean> won = new CompletableFuture<>();
        new Thread(() -> {
            boolean win = NyxApi.claim(Prefs.serverUrl(this), Prefs.token(this), clear, active);
            Log.i(TAG, "woke, clarity " + Math.round(clear) + " dB, " + (win ? "answering" : "another device answers"));
            won.complete(win);
            main.post(() -> {
                if (mine != turn) return;
                if (win) { beep(ToneGenerator.TONE_PROP_BEEP); openSheet(); }
                else { turn++; finishTurn(""); }
            });
        }, "nyx-claim").start();
        return won;
    }

    /** Record until he stops talking, then send it. */
    private void capture(Mic mic, Vad vad, ArrayDeque<short[]> before, CompletableFuture<Boolean> won) throws IOException {
        int mine = turn;
        show(State.LISTENING, "", "", teach ? note : "");
        if (won == null) beep(ToneGenerator.TONE_PROP_BEEP); // after "hey Nyx" it beeps only once it knows it is the one to answer
        ByteArrayOutputStream pcm = new ByteArrayOutputStream();
        if (before != null) for (short[] c : before) write(pcm, c);
        vad.reset(); vad.clear();
        float[] window = new float[VAD_WINDOW];
        int filled = 0, chunks = 0, talking = 0, silence = 0;
        int giveUp = 70, longest = teach ? 120 : 250; // 7 s to start talking, 25 s in all
        while (!stop && mine == turn && chunks < longest) {
            short[] c = new short[CHUNK];
            mic.read(c);
            write(pcm, c);
            chunks++;
            for (short s : c) {
                window[filled++] = s / 32768f;
                if (filled == VAD_WINDOW) { vad.acceptWaveform(window.clone()); filled = 0; }
            }
            while (!vad.empty()) vad.pop();
            if (chunks <= 4) continue; // the end of "Nyx" and the beep
            if (vad.isSpeechDetected()) { talking++; silence = 0; } else silence++;
            if (talking < 2 && chunks >= giveUp) {
                if (won != null && !won.join() || mine != turn) return;
                finishTurn("I didn't hear anything."); return; }
            if (talking >= 2 && silence >= (teach ? 20 : 14)) break;
        }
        if (won != null && !won.join()) return;
        if (stop || mine != turn) return;
        beep(ToneGenerator.TONE_PROP_ACK);
        request(null, NyxApi.wav(pcm.toByteArray(), RATE));
    }

    private static void write(ByteArrayOutputStream out, short[] c) {
        for (short s : c) { out.write(s); out.write(s >> 8); }
    }
    private static float[] floats(short[] c) {
        float[] f = new float[c.length];
        for (int i = 0; i < c.length; i++) f[i] = c[i] / 32768f;
        return f;
    }
    private static float rms(short[] c) {
        double sum = 0;
        for (short s : c) sum += (double) s * s;
        return (float) (Math.sqrt(sum / c.length) / 32768);
    }
    private static void beep(int tone) {
        try {
            ToneGenerator t = new ToneGenerator(AudioManager.STREAM_MUSIC, 50);
            t.startTone(tone, 120);
            new Handler(Looper.getMainLooper()).postDelayed(t::release, 300);
        } catch (RuntimeException ignored) {}
    }

    private void openSheet() {
        try {
            startActivity(new Intent(this, NyxAssistActivity.class).putExtra("woke", true)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_USER_ACTION));
        } catch (RuntimeException e) { Log.w(TAG, "sheet not shown: " + e.getMessage()); } // the voice part still works
    }

    // ---- asking and answering ----

    private void request(String text, byte[] wav) {
        int mine = turn;
        boolean teaching = teach && wav != null;
        show(State.THINKING, text == null ? "" : text, "", "");
        NyxApi.Call c = new NyxApi.Call(Prefs.serverUrl(this), Prefs.token(this));
        call = c;
        new Thread(() -> {
            NyxApi.Result r = teaching ? c.teach(wav) : c.ask(text, wav);
            main.post(() -> {
                if (mine != turn) return;
                call = null;
                teach = false;
                if (teaching || !r.ok) { finishTurn(r.text); return; }
                heard = r.heard;
                if (r.text.isEmpty()) { finishTurn(r.heard.isEmpty() ? "I didn't catch that." : ""); return; }
                show(State.SPEAKING, r.heard, r.text, "");
                if (Prefs.speakReplies(this)) speak(r.text, mine); else spoken("nyx-" + mine);
            });
        }, "nyx-ask").start();
    }

    private void speak(String text, int mine) {
        if (!ttsReady) { waitingToSay = text; return; }
        waitingToSay = null;
        String plain = text.replaceAll("https?://\\S+", "a link").replaceAll("[*_`#>~|{}]", "").trim();
        if (tts.speak(plain.substring(0, Math.min(plain.length(), 1500)), TextToSpeech.QUEUE_FLUSH, null, "nyx-" + mine) != TextToSpeech.SUCCESS) {
            spoken("nyx-" + mine);
        }
    }

    private void spoken(String id) {
        if (state != State.SPEAKING || !id.equals("nyx-" + turn)) return;
        // After a question the next words are the answer, no "hey Nyx" needed.
        boolean question = Prefs.speakReplies(this) && reply.replaceAll("[\"“][^\"”]*[\"”]", "").contains("?");
        if (question) { turn++; captureWanted = true; show(State.LISTENING, heard, reply, ""); startEar(); }
        else finishTurn("");
    }

    private void finishTurn(String why) {
        teach = false;
        show(State.IDLE, heard, reply, why);
        main.post(() -> { if (!wakeOn && state == State.IDLE && !captureWanted) stopSelf(); });
    }

    /** Drop whatever is going on: recording, waiting for an answer, or talking. */
    private void hush() {
        turn++;
        captureWanted = false;
        waitingToSay = null;
        NyxApi.Call c = call;
        call = null;
        if (c != null) c.abort();
        if (tts != null) tts.stop();
    }
}
