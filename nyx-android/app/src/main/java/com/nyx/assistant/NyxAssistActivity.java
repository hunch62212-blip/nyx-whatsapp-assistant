package com.nyx.assistant;

import android.Manifest;
import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

public class NyxAssistActivity extends Activity {
    private static final int REQ_MIC = 101;
    private static final int SURFACE = Color.parseColor("#24272c");
    private static final int INPUT_BG = Color.parseColor("#1b1d21");
    private static final int BORDER = Color.parseColor("#353941");
    private static final int TEXT = Color.parseColor("#e6e6e6");
    private static final int MUTED = Color.parseColor("#9aa0a6");
    private static final int ACCENT = Color.parseColor("#e0a43a");

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable close = this::finish;
    private View inputRow;

    private TextView stateView;
    private TextView transcriptView;
    private TextView replyView;
    private Button primaryBtn;
    private EditText inputBox;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        buildUi();
        NyxService.onChange = this::refresh;
        begin(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        begin(intent);
    }

    private void begin(Intent intent) {
        handler.removeCallbacks(close);
        // Typed requests skip the voice check, so there is no keyboard on the lock screen.
        inputRow.setVisibility(getSystemService(KeyguardManager.class).isKeyguardLocked() ? View.GONE : View.VISIBLE);
        if (!Prefs.isConfigured(this)) {
            replyView.setText("Nyx isn't set up yet. Open settings and add the server and token.");
        } else if (intent.getBooleanExtra("woke", false)) {
            refresh();
        } else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
        } else if (intent.getBooleanExtra("teach", false)) {
            NyxService.teach(this);
        } else {
            NyxService.listen(this);
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) begin(getIntent());
        else replyView.setText("Nyx needs the microphone to hear you. You can still type.");
    }

    private void refresh() {
        handler.removeCallbacks(close);
        NyxService.State st = NyxService.state;
        boolean busy = st != NyxService.State.IDLE;
        setState(st == NyxService.State.LISTENING ? "Listening" : st == NyxService.State.THINKING ? "Thinking"
                : st == NyxService.State.SPEAKING ? "Speaking" : "Ready", busy ? ACCENT : MUTED);
        primaryBtn.setText(busy ? "Stop" : "Speak");
        transcriptView.setText(NyxService.heard);
        transcriptView.setVisibility(NyxService.heard.isEmpty() ? View.GONE : View.VISIBLE);
        String body = !NyxService.note.isEmpty() ? NyxService.note : NyxService.reply;
        replyView.setText(body);
        replyView.setVisibility(body.isEmpty() ? View.GONE : View.VISIBLE);
        if (!busy && !inputBox.hasFocus()) handler.postDelayed(close, Prefs.speakReplies(this) ? 8_000 : 30_000);
    }

    private void buildUi() {
        FrameLayout scrim = new FrameLayout(this);
        scrim.setBackgroundColor(Color.TRANSPARENT);
        scrim.setOnClickListener(v -> finish());

        LinearLayout sheet = new LinearLayout(this);
        sheet.setOrientation(LinearLayout.VERTICAL);
        sheet.setClickable(true);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(SURFACE);
        bg.setCornerRadii(new float[]{dp(20), dp(20), dp(20), dp(20), 0, 0, 0, 0});
        bg.setStroke(dp(1), BORDER);
        sheet.setBackground(bg);
        sheet.setPadding(dp(20), dp(18), dp(20), dp(24));

        FrameLayout.LayoutParams sheetLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM);
        scrim.addView(sheet, sheetLp);

        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);

        TextView brand = new TextView(this);
        brand.setText("Nyx");
        brand.setTextColor(ACCENT);
        brand.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        header.addView(brand, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        stateView = new TextView(this);
        stateView.setText("Listening...");
        stateView.setTextColor(MUTED);
        stateView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        header.addView(stateView);
        sheet.addView(header);

        transcriptView = new TextView(this);
        transcriptView.setTextColor(MUTED);
        transcriptView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        transcriptView.setPadding(0, dp(12), 0, dp(4));
        transcriptView.setVisibility(View.GONE);
        sheet.addView(transcriptView);

        replyView = new TextView(this);
        replyView.setTextColor(TEXT);
        replyView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        replyView.setLineSpacing(dp(3), 1.0f);
        replyView.setPadding(0, dp(10), 0, dp(16));
                sheet.addView(replyView);

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);

        primaryBtn = makeButton("Speak", ACCENT, Color.parseColor("#1b1d21"));
        primaryBtn.setOnClickListener(v -> onPrimaryClick());
        LinearLayout.LayoutParams pLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        pLp.setMargins(0, 0, dp(8), 0);
        actions.addView(primaryBtn, pLp);

        Button settingsBtn = makeButton("Settings", INPUT_BG, TEXT);
        settingsBtn.setOnClickListener(v -> {
            startActivity(new Intent(this, MainActivity.class));
            finish();
        });
        actions.addView(settingsBtn, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        sheet.addView(actions);

        LinearLayout typeRow = new LinearLayout(this);
        typeRow.setOrientation(LinearLayout.HORIZONTAL);
        typeRow.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams irLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        irLp.setMargins(0, dp(12), 0, 0);

        inputBox = new EditText(this);
        inputBox.setHint("Type to Nyx");
        inputBox.setHintTextColor(Color.parseColor("#6f7680"));
        inputBox.setTextColor(TEXT);
        inputBox.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        inputBox.setSingleLine(true);
        inputBox.setImeOptions(EditorInfo.IME_ACTION_SEND);
        inputBox.setPadding(dp(12), dp(10), dp(12), dp(10));
        inputBox.setBackground(box(INPUT_BG, BORDER, dp(10)));
        inputBox.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_SEND) {
                submitTyped();
                return true;
            }
            return false;
        });
        LinearLayout.LayoutParams ibLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        ibLp.setMargins(0, 0, dp(8), 0);
        typeRow.addView(inputBox, ibLp);

        Button sendBtn = makeButton("Send", INPUT_BG, TEXT);
        sendBtn.setOnClickListener(v -> submitTyped());
        typeRow.addView(sendBtn, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        sheet.addView(typeRow, irLp);
        inputRow = typeRow;
        setContentView(scrim);
    }

    private void onPrimaryClick() {
        if (NyxService.state == NyxService.State.IDLE) NyxService.listen(this); else NyxService.cancel(this);
    }

    private void submitTyped() {
        String text = inputBox.getText().toString().trim();
        if (text.isEmpty()) return;
        inputBox.setText("");
        NyxService.ask(this, text);
    }

    private void setState(String msg, int color) {
        stateView.setText(msg);
        stateView.setTextColor(color);
    }

    private Button makeButton(String text, int bg, int fg) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextColor(fg);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        b.setPadding(dp(16), dp(10), dp(16), dp(10));
        b.setBackground(box(bg, bg == ACCENT ? ACCENT : BORDER, dp(10)));
        return b;
    }

    private GradientDrawable box(int fill, int stroke, int radiusPx) {
        GradientDrawable gd = new GradientDrawable();
        gd.setColor(fill);
        gd.setCornerRadius(radiusPx);
        gd.setStroke(dp(1), stroke);
        return gd;
    }

    private int dp(int v) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacks(close);
        NyxService.onChange = null;
        if (isFinishing()) NyxService.cancel(this);
        super.onDestroy();
    }
}
