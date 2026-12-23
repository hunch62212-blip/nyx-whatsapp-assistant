package com.nyx.assistant;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.ArrayList;

public class MainActivity extends Activity {
    private static final int BG = Color.parseColor("#1b1d21");
    private static final int SURFACE = Color.parseColor("#24272c");
    private static final int BORDER = Color.parseColor("#353941");
    private static final int TEXT = Color.parseColor("#e6e6e6");
    private static final int MUTED = Color.parseColor("#9aa0a6");
    private static final int ACCENT = Color.parseColor("#e0a43a");
    private static final int OK = Color.parseColor("#6fb384");
    private static final int ERR = Color.parseColor("#d96b63");

    private EditText urlInput;
    private EditText tokenInput;
    private CheckBox speakBox;
    private CheckBox wakeBox;
    private CheckBox sensitiveBox;
    private TextView statusView;
    private boolean asked;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE); // the token stays out of screenshots

        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(BG);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(20);
        root.setPadding(pad, dp(36), pad, dp(32));
        scroll.addView(root);

        TextView title = new TextView(this);
        title.setText("Nyx");
        title.setTextColor(TEXT);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 28);
        root.addView(title);

        TextView sub = new TextView(this);
        sub.setText("Say \"hey Nyx\", or hold the power button.");
        sub.setTextColor(MUTED);
        sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        sub.setPadding(0, dp(4), 0, dp(24));
        root.addView(sub);

        root.addView(label("Server URL"));
        urlInput = field("http://100.x.y.z:8788", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        urlInput.setText(Prefs.serverUrl(this));
        root.addView(urlInput, spaced(0, 6, 0, 16));

        root.addView(label("Token"));
        tokenInput = field("Paste bearer token", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        tokenInput.setText(Prefs.token(this));
        root.addView(tokenInput, spaced(0, 6, 0, 16));

        wakeBox = check("Listen for \"hey Nyx\"", Prefs.wakeWord(this));
        root.addView(wakeBox, spaced(0, 4, 0, 4));
        sensitiveBox = check("Hear me better (may wake by mistake more)", Prefs.sensitive(this));
        root.addView(sensitiveBox, spaced(0, 4, 0, 4));
        speakBox = check("Read replies aloud", Prefs.speakReplies(this));
        root.addView(speakBox, spaced(0, 4, 0, 20));

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        Button saveBtn = button("Save", ACCENT, Color.parseColor("#1b1d21"));
        saveBtn.setOnClickListener(v -> {
            save();
            setStatus(NyxApi.safeUrl(Prefs.serverUrl(this)) ? "Saved." : "The server address must be https or a Tailscale address (100.x.y.z).", NyxApi.safeUrl(Prefs.serverUrl(this)) ? OK : ERR);
        });
        LinearLayout.LayoutParams half = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        half.setMargins(0, 0, dp(8), 0);
        row.addView(saveBtn, half);

        Button testBtn = button("Test connection", SURFACE, TEXT);
        testBtn.setOnClickListener(v -> testConnection());
        LinearLayout.LayoutParams half2 = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        half2.setMargins(dp(8), 0, 0, 0);
        row.addView(testBtn, half2);
        root.addView(row);

        statusView = new TextView(this);
        statusView.setTextColor(MUTED);
        statusView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        statusView.setPadding(0, dp(12), 0, dp(20));
        root.addView(statusView);

        Button defaultBtn = button("Set as default assistant", SURFACE, TEXT);
        defaultBtn.setOnClickListener(v -> openDefaultAssistantSettings());
        root.addView(defaultBtn, spaced(0, 0, 0, 10));

        Button askBtn = button("Ask Nyx now", SURFACE, TEXT);
        askBtn.setOnClickListener(v -> {
            save();
            startActivity(new Intent(this, NyxAssistActivity.class));
        });
        root.addView(askBtn);

        Button teachBtn = button("Teach Nyx my voice", SURFACE, TEXT);
        teachBtn.setOnClickListener(v -> startActivity(new Intent(this, NyxAssistActivity.class).putExtra("teach", true)));
        root.addView(teachBtn, spaced(0, 10, 0, 0));

        TextView note = new TextView(this);
        note.setText("Nyx only obeys your voice. If it says \"That didn't sound like Boss\", teach it a few times on this phone. \"Hey Nyx\" needs Nyx to be the default assistant.");
        note.setTextColor(MUTED);
        note.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        note.setPadding(0, dp(20), 0, 0);
        root.addView(note);

        setContentView(scroll);
    }

    @Override
    protected void onResume() {
        super.onResume();
        ArrayList<String> need = new ArrayList<>();
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.RECORD_AUDIO);
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.POST_NOTIFICATIONS);
        if (!need.isEmpty() && !asked) { asked = true; requestPermissions(need.toArray(new String[0]), 1); }
        else NyxService.startWakeWord(this);
    }

    private void save() {
        Prefs.save(this, urlInput.getText().toString(), tokenInput.getText().toString(),
                speakBox.isChecked(), wakeBox.isChecked(), sensitiveBox.isChecked());
        NyxService.settingsChanged(this);
    }

    private CheckBox check(String text, boolean on) {
        CheckBox b = new CheckBox(this);
        b.setText(text);
        b.setTextColor(TEXT);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        b.setChecked(on);
        return b;
    }

    private void testConnection() {
        String token = tokenInput.getText().toString().trim();
        save();
        setStatus("Checking server...", MUTED);
        new Thread(() -> {
            NyxApi.Result r = new NyxApi.Call(Prefs.serverUrl(this), token).health();
            runOnUiThread(() -> setStatus(r.text, r.ok ? OK : ERR));
        }).start();
    }

    private void openDefaultAssistantSettings() {
        try {
            startActivity(new Intent(Settings.ACTION_VOICE_INPUT_SETTINGS));
        } catch (Exception e) {
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS));
            } catch (Exception ignored) {
                setStatus("Open Settings > Apps > Default apps > Digital assistant app.", MUTED);
            }
        }
    }

    private void setStatus(String msg, int color) {
        statusView.setText(msg);
        statusView.setTextColor(color);
    }

    private TextView label(String text) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextColor(MUTED);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        return tv;
    }

    private EditText field(String hint, int inputType) {
        EditText et = new EditText(this);
        et.setHint(hint);
        et.setHintTextColor(Color.parseColor("#6f7680"));
        et.setTextColor(TEXT);
        et.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        et.setSingleLine(true); // first: it would switch password dots off again
        et.setInputType(inputType);
        et.setPadding(dp(14), dp(12), dp(14), dp(12));
        et.setBackground(box(SURFACE, BORDER, dp(10)));
        return et;
    }

    private Button button(String text, int bg, int fg) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextColor(fg);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        b.setGravity(Gravity.CENTER);
        b.setPadding(dp(14), dp(12), dp(14), dp(12));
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

    private LinearLayout.LayoutParams spaced(int l, int t, int r, int b) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(dp(l), dp(t), dp(r), dp(b));
        return lp;
    }

    private int dp(int v) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }
}
