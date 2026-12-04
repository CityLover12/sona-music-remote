package com.sona.remote;

import android.app.Activity;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.PorterDuff;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * SONA · Atelier Edition Android Shell
 *
 * Edge-to-edge frosted WebView wrapper with:
 * - Bespoke obsidian & champagne-gold brand splash and setup UI
 * - One-tap LAN /24 auto-discovery for port 8780 (zero manual IP typing!)
 * - Status-bar & navigation-bar inset forwarding (?st=<dp>&sb=<dp>)
 * - Native settings bridge (sona://settings)
 */
public class MainActivity extends Activity {
    private static final String PREFS = "sona_remote";
    private static final String KEY_SERVER = "server";
    private static final int DEFAULT_PORT = 8780;
    private static final String UA_SUFFIX = " SonaApp/2.0";

    private static final int COLOR_BG = Color.rgb(7, 8, 12);
    private static final int COLOR_GOLD = Color.rgb(232, 184, 120);
    private static final int COLOR_GOLD_INK = Color.rgb(17, 13, 8);
    private static final int COLOR_TEXT = Color.rgb(245, 245, 247);
    private static final int COLOR_MUTED = Color.rgb(154, 156, 168);
    private static final int COLOR_SURFACE = Color.rgb(22, 24, 32);
    private static final int COLOR_RIM = Color.rgb(48, 52, 66);

    private static final int MATCH = ViewGroup.LayoutParams.MATCH_PARENT;
    private static final int WRAP = ViewGroup.LayoutParams.WRAP_CONTENT;

    private FrameLayout root;
    private WebView webView;
    private ImageView splashView;
    private View setupView;
    private LinearLayout loadingView;
    private LinearLayout errorView;
    private TextView errorText;
    private EditText addressInput;
    private Button scanBtn;
    private TextView scanStatus;
    private String lastUrl = "";
    private volatile boolean scanning = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        // True edge-to-edge: fluid cover mesh paints behind both status bar & gesture nav bar
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);

        root = new FrameLayout(this);
        root.setBackgroundColor(COLOR_BG);
        setContentView(root);

        createWebView();
        String server = prefs().getString(KEY_SERVER, "");
        if (server == null || server.isEmpty()) {
            showSetup();
        } else {
            loadServer(server);
        }
        showSplash();
    }

    private void showSplash() {
        splashView = new ImageView(this);
        splashView.setScaleType(ImageView.ScaleType.CENTER_CROP);
        splashView.setBackgroundColor(COLOR_BG);
        splashView.setImageResource(R.drawable.splash_screen);
        root.addView(splashView, match());
        final ImageView view = splashView;
        view.postDelayed(new Runnable() {
            @Override
            public void run() {
                view.animate().alpha(0f).setDuration(340).withEndAction(new Runnable() {
                    @Override
                    public void run() {
                        if (root != null && view.getParent() == root) {
                            root.removeView(view);
                        }
                        if (splashView == view) {
                            splashView = null;
                        }
                    }
                }).start();
            }
        }, 850);
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, MODE_PRIVATE);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private FrameLayout.LayoutParams match() {
        return new FrameLayout.LayoutParams(MATCH, MATCH);
    }

    private GradientDrawable rounded(int color, int radiusDp, int strokeColor) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(dp(radiusDp));
        if (strokeColor != 0) {
            d.setStroke(Math.max(1, dp(1)), strokeColor);
        }
        return d;
    }

    private TextView label(String text, int sizeSp, int color) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(sizeSp);
        view.setTextColor(color);
        return view;
    }

    private void createWebView() {
        webView = new WebView(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUserAgentString(settings.getUserAgentString() + UA_SUFFIX);
        webView.setBackgroundColor(COLOR_BG);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                if (url.startsWith("sona://") || url.startsWith("shengkong://")) {
                    showSetup();
                    return true;
                }
                return false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                hideLoading();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    showError(error == null ? "无法连接电脑服务" : String.valueOf(error.getDescription()));
                }
            }
        });
        root.addView(webView, match());
    }

    private String normalize(String raw) {
        String value = raw == null ? "" : raw.trim();
        if (value.isEmpty()) return "";
        value = value.replaceFirst("(?i)^https?://", "");
        int slash = value.indexOf('/');
        if (slash > 0) value = value.substring(0, slash);
        while (value.endsWith("/")) value = value.substring(0, value.length() - 1);
        if (!value.contains(":")) value = value + ":" + DEFAULT_PORT;
        return value;
    }

    private void submitAddress() {
        String server = normalize(addressInput.getText().toString());
        if (server.isEmpty()) {
            Toast.makeText(this, "请输入电脑地址或点击自动扫描", Toast.LENGTH_SHORT).show();
            return;
        }
        prefs().edit().putString(KEY_SERVER, server).apply();
        loadServer(server);
    }

    private void loadServer(String server) {
        lastUrl = "http://" + server + "/?st=" + insetDp("status_bar_height", 26)
                + "&sb=" + insetDp("navigation_bar_height", 14);
        hideSetup();
        hideError();
        showLoading();
        webView.loadUrl(lastUrl);
    }

    private int insetDp(String dimenName, int fallbackDp) {
        int resId = getResources().getIdentifier(dimenName, "dimen", "android");
        int px = resId > 0 ? getResources().getDimensionPixelSize(resId) : 0;
        float density = getResources().getDisplayMetrics().density;
        if (density <= 0) return fallbackDp;
        return px > 0 ? Math.min(Math.round(px / density), 64) : fallbackDp;
    }

    private void showSetup() {
        hideLoading();
        hideError();
        if (setupView == null) {
            setupView = buildSetup();
        }
        if (setupView.getParent() == null) {
            root.addView(setupView, match());
        }
        setupView.setVisibility(View.VISIBLE);
        webView.setVisibility(View.INVISIBLE);
        String saved = prefs().getString(KEY_SERVER, "");
        if (addressInput != null) {
            addressInput.setText(saved);
            addressInput.setSelection(addressInput.getText().length());
        }
    }

    private void hideSetup() {
        if (setupView != null) setupView.setVisibility(View.GONE);
        webView.setVisibility(View.VISIBLE);
    }

    private View buildSetup() {
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(COLOR_BG);
        scroll.setFillViewport(true);

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        int topPad = dp(insetDp("status_bar_height", 28) + 34);
        col.setPadding(dp(26), topPad, dp(26), dp(34));
        scroll.addView(col, new FrameLayout.LayoutParams(MATCH, WRAP));

        TextView brand = label("S O N A", 14, COLOR_GOLD);
        brand.setTypeface(Typeface.SERIF, Typeface.BOLD);
        brand.setLetterSpacing(0.18f);
        col.addView(brand);

        TextView title = label("连接你的电脑", 30, COLOR_TEXT);
        title.setTypeface(null, Typeface.BOLD);
        LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(MATCH, WRAP);
        tp.topMargin = dp(10);
        col.addView(title, tp);

        TextView desc = label(
                "确保电脑已运行桌面「局域网音乐遥控」且手机与电脑连接同一个 Wi-Fi。可一键自动发现电脑，或手动填入局域网 IP（默认端口 8780）。",
                13, COLOR_MUTED);
        desc.setLineSpacing(dp(4), 1f);
        LinearLayout.LayoutParams dpParams = new LinearLayout.LayoutParams(MATCH, WRAP);
        dpParams.topMargin = dp(12);
        col.addView(desc, dpParams);

        // One-tap Auto Discovery Button
        scanBtn = new Button(this);
        scanBtn.setText("一键自动发现局域网电脑");
        scanBtn.setAllCaps(false);
        scanBtn.setTextSize(15);
        scanBtn.setTextColor(COLOR_GOLD_INK);
        scanBtn.setTypeface(null, Typeface.BOLD);
        scanBtn.setBackground(rounded(COLOR_GOLD, 26, 0));
        LinearLayout.LayoutParams sp = new LinearLayout.LayoutParams(MATCH, dp(52));
        sp.topMargin = dp(24);
        col.addView(scanBtn, sp);
        scanBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startLanScan();
            }
        });

        scanStatus = label("", 12, COLOR_GOLD);
        scanStatus.setGravity(Gravity.CENTER_HORIZONTAL);
        LinearLayout.LayoutParams ssp = new LinearLayout.LayoutParams(MATCH, WRAP);
        ssp.topMargin = dp(10);
        col.addView(scanStatus, ssp);

        TextView fieldLabel = label("或手动输入电脑地址", 12, COLOR_MUTED);
        LinearLayout.LayoutParams flp = new LinearLayout.LayoutParams(MATCH, WRAP);
        flp.topMargin = dp(22);
        col.addView(fieldLabel, flp);

        addressInput = new EditText(this);
        addressInput.setHint("192.168.1.100:8780");
        addressInput.setHintTextColor(Color.rgb(98, 102, 118));
        addressInput.setTextColor(COLOR_TEXT);
        addressInput.setTextSize(16);
        addressInput.setSingleLine(true);
        addressInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        addressInput.setBackground(rounded(COLOR_SURFACE, 16, COLOR_RIM));
        addressInput.setPadding(dp(16), dp(14), dp(16), dp(14));
        LinearLayout.LayoutParams ip = new LinearLayout.LayoutParams(MATCH, WRAP);
        ip.topMargin = dp(8);
        col.addView(addressInput, ip);

        Button connect = new Button(this);
        connect.setText("直接连接");
        connect.setAllCaps(false);
        connect.setTextSize(15);
        connect.setTextColor(COLOR_TEXT);
        connect.setTypeface(null, Typeface.BOLD);
        connect.setBackground(rounded(COLOR_SURFACE, 26, COLOR_RIM));
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(MATCH, dp(50));
        cp.topMargin = dp(14);
        col.addView(connect, cp);
        connect.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                submitAddress();
            }
        });

        TextView hint = label("更换 Wi-Fi 或电脑 IP 变化时，可在 App 内「设置 → 修改电脑连接地址」重新扫描。连接地址仅保存在本机。", 11, Color.rgb(118, 120, 134));
        hint.setLineSpacing(dp(3), 1f);
        LinearLayout.LayoutParams hp = new LinearLayout.LayoutParams(MATCH, WRAP);
        hp.topMargin = dp(20);
        col.addView(hint, hp);

        return scroll;
    }

    /** Fast parallel /24 LAN scan for SONA on port 8780 (~1.2s). */
    private void startLanScan() {
        if (scanning) return;
        scanning = true;
        scanBtn.setEnabled(false);
        scanBtn.setText("正在扫描局域网…");
        scanStatus.setText("正在搜索同 Wi-Fi 下运行 SONA 的电脑…");

        new Thread(new Runnable() {
            @Override
            public void run() {
                final String found = discoverSonaOnLan();
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        scanning = false;
                        scanBtn.setEnabled(true);
                        scanBtn.setText("一键自动发现局域网电脑");
                        if (found != null) {
                            scanStatus.setText("已发现电脑：" + found);
                            addressInput.setText(found);
                            prefs().edit().putString(KEY_SERVER, found).apply();
                            loadServer(found);
                        } else {
                            scanStatus.setText("未自动扫描到电脑，请确认电脑已启动 SONA 并放行防火墙 8780 端口，或手动输入 IP。");
                        }
                    }
                });
            }
        }, "SonaLanScan").start();
    }

    private String discoverSonaOnLan() {
        List<String> prefixes = new ArrayList<>();
        try {
            for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!nif.isUp() || nif.isLoopback()) continue;
                for (InetAddress addr : Collections.list(nif.getInetAddresses())) {
                    if (addr instanceof Inet4Address && addr.isSiteLocalAddress()) {
                        String host = addr.getHostAddress();
                        if (host != null && !host.startsWith("127.")) {
                            int dot = host.lastIndexOf('.');
                            if (dot > 0) {
                                String prefix = host.substring(0, dot + 1);
                                if (!prefixes.contains(prefix)) prefixes.add(prefix);
                            }
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }
        if (prefixes.isEmpty()) return null;

        final AtomicReference<String> match = new AtomicReference<>(null);
        ExecutorService pool = Executors.newFixedThreadPool(36);
        try {
            for (final String prefix : prefixes) {
                for (int i = 1; i <= 254; i++) {
                    final String candidate = prefix + i + ":" + DEFAULT_PORT;
                    pool.submit(new Runnable() {
                        @Override
                        public void run() {
                            if (match.get() != null) return;
                            if (probeSona(candidate)) {
                                match.compareAndSet(null, candidate);
                            }
                        }
                    });
                }
            }
            pool.shutdown();
            pool.awaitTermination(3800, TimeUnit.MILLISECONDS);
        } catch (Exception ignored) {
        } finally {
            pool.shutdownNow();
        }
        return match.get();
    }

    private boolean probeSona(String hostPort) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL("http://" + hostPort + "/api/info");
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(260);
            conn.setReadTimeout(360);
            conn.setRequestMethod("GET");
            if (conn.getResponseCode() != 200) return false;
            BufferedReader reader = new BufferedReader(new InputStreamReader(conn.getInputStream()));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null && sb.length() < 512) {
                sb.append(line);
            }
            reader.close();
            String body = sb.toString();
            return body.contains("SONA") || body.contains("PulseRemote");
        } catch (Exception e) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void showLoading() {
        if (loadingView == null) {
            loadingView = new LinearLayout(this);
            loadingView.setOrientation(LinearLayout.VERTICAL);
            loadingView.setGravity(Gravity.CENTER);
            loadingView.setBackgroundColor(COLOR_BG);

            ProgressBar bar = new ProgressBar(this);
            bar.setIndeterminate(true);
            if (bar.getIndeterminateDrawable() != null) {
                bar.getIndeterminateDrawable().setColorFilter(COLOR_GOLD, PorterDuff.Mode.SRC_IN);
            }
            loadingView.addView(bar, new LinearLayout.LayoutParams(dp(36), dp(36)));

            TextView text = label("正在连接 SONA 电脑端…", 13, COLOR_MUTED);
            LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(WRAP, WRAP);
            tp.topMargin = dp(14);
            tp.gravity = Gravity.CENTER_HORIZONTAL;
            loadingView.addView(text, tp);
        }
        if (loadingView.getParent() == null) root.addView(loadingView, match());
        loadingView.setVisibility(View.VISIBLE);
    }

    private void hideLoading() {
        if (loadingView != null) loadingView.setVisibility(View.GONE);
    }

    private void showError(String message) {
        hideLoading();
        if (errorView == null) {
            errorView = new LinearLayout(this);
            errorView.setOrientation(LinearLayout.VERTICAL);
            errorView.setGravity(Gravity.CENTER);
            errorView.setBackgroundColor(COLOR_BG);
            errorView.setPadding(dp(28), dp(28), dp(28), dp(28));

            TextView title = label("连不上电脑服务", 22, COLOR_TEXT);
            title.setTypeface(null, Typeface.BOLD);
            errorView.addView(title);

            errorText = label("", 12, COLOR_MUTED);
            errorText.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(MATCH, WRAP);
            tp.topMargin = dp(10);
            errorView.addView(errorText, tp);

            Button retry = new Button(this);
            retry.setText("重新连接");
            retry.setAllCaps(false);
            retry.setTextColor(COLOR_GOLD_INK);
            retry.setTypeface(null, Typeface.BOLD);
            retry.setBackground(rounded(COLOR_GOLD, 24, 0));
            LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(dp(180), dp(48));
            rp.topMargin = dp(24);
            rp.gravity = Gravity.CENTER_HORIZONTAL;
            errorView.addView(retry, rp);
            retry.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    hideError();
                    showLoading();
                    webView.loadUrl(lastUrl);
                }
            });

            Button change = new Button(this);
            change.setText("重新扫描 / 改地址");
            change.setAllCaps(false);
            change.setTextColor(COLOR_TEXT);
            change.setBackground(rounded(COLOR_SURFACE, 24, COLOR_RIM));
            LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(dp(180), dp(48));
            cp.topMargin = dp(10);
            cp.gravity = Gravity.CENTER_HORIZONTAL;
            errorView.addView(change, cp);
            change.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    showSetup();
                }
            });
        }
        if (errorText != null) {
            errorText.setText(message + "\n请确认电脑已启动「局域网音乐遥控」，且手机与电脑处于同一 Wi-Fi（若开代理请将局域网设为直连）。");
        }
        if (errorView.getParent() == null) root.addView(errorView, match());
        errorView.setVisibility(View.VISIBLE);
    }

    private void hideError() {
        if (errorView != null) errorView.setVisibility(View.GONE);
    }

    @Override
    public void onBackPressed() {
        if (setupView != null && setupView.getVisibility() == View.VISIBLE) {
            super.onBackPressed();
            return;
        }
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
    }

    @Override
    protected void onPause() {
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            root.removeView(webView);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
