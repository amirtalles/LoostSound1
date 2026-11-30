package com.lostsound.app;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.List;

public class MainActivity extends Activity {

    private WebView webView;
    private TextView debugBanner;
    private ValueCallback<Uri[]> filePathCallback;
    private static final int FILE_CHOOSER_REQUEST_CODE = 1001;
    private static final String APP_URL = "https://lostsound.ir/";
    private static final String MEDIA_CHANNEL_ID = "lostsound_media_channel";
    private static final int MEDIA_NOTIF_ID = 7788;

    private void showDebugError(String msg) {
        runOnUiThread(() -> {
            if (debugBanner != null) {
                debugBanner.setVisibility(View.VISIBLE);
                String current = debugBanner.getText().toString();
                if (!current.contains(msg)) {
                    debugBanner.setText(current.isEmpty() ? msg : current + "\n" + msg);
                }
            }
        });
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        createMediaNotificationChannel();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.POST_NOTIFICATIONS}, 2002);
            }
        }

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF0D0D0D);

        webView = new WebView(this);
        webView.setBackgroundColor(0xFF0D0D0D);

        debugBanner = new TextView(this);
        debugBanner.setBackgroundColor(Color.parseColor("#CC8B0000"));
        debugBanner.setTextColor(Color.WHITE);
        debugBanner.setTextSize(11f);
        debugBanner.setPadding(24, 48, 24, 24);
        debugBanner.setVisibility(View.GONE);
        debugBanner.setOnClickListener(v -> debugBanner.setVisibility(View.GONE));

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        settings.setUserAgentString("Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36");
        settings.setSupportMultipleWindows(false);

        webView.clearCache(true);

        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);

        webView.addJavascriptInterface(new NativeShareBridge(), "LostSoundNative");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (request == null || request.getUrl() == null) return false;
                Uri uri = request.getUrl();
                String url = uri.toString().toLowerCase();
                String host = uri.getHost() != null ? uri.getHost().toLowerCase() : "";

                if (host.contains("lostsound") ||
                    host.contains("github.io") ||
                    host.contains("google.") ||
                    host.contains("googleusercontent.com") ||
                    host.contains("gstatic.com") ||
                    host.contains("googleapis.com") ||
                    host.contains("supabase.co") ||
                    url.contains("oauth") ||
                    url.contains("auth")) {
                    return false;
                }

                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    view.getContext().startActivity(intent);
                    return true;
                } catch (Exception e) {
                    return false;
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request != null && error != null) {
                    String errUrl = request.getUrl() != null ? request.getUrl().toString() : "unknown";
                    showDebugError("NET_ERR [" + error.getErrorCode() + "]: " + error.getDescription() + " -> " + errUrl);
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                super.onReceivedHttpError(view, request, errorResponse);
                if (request != null && errorResponse != null) {
                    String errUrl = request.getUrl() != null ? request.getUrl().toString() : "unknown";
                    showDebugError("HTTP_ERR [" + errorResponse.getStatusCode() + "] -> " + errUrl);
                }
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                showDebugError("SSL_ERR: " + (error != null ? error.toString() : "unknown"));
                super.onReceivedSslError(view, handler, error);
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage consoleMessage) {
                if (consoleMessage != null && consoleMessage.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                    showDebugError("JS_ERR (Line " + consoleMessage.lineNumber() + "): " + consoleMessage.message());
                }
                return super.onConsoleMessage(consoleMessage);
            }

            @Override
            public boolean onShowFileChooser(
                    WebView webView,
                    ValueCallback<Uri[]> filePathCallback,
                    FileChooserParams fileChooserParams) {

                if (MainActivity.this.filePathCallback != null) {
                    MainActivity.this.filePathCallback.onReceiveValue(null);
                }
                MainActivity.this.filePathCallback = filePathCallback;

                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");

                String[] acceptTypes = fileChooserParams.getAcceptTypes();
                if (acceptTypes != null && acceptTypes.length > 0 && acceptTypes[0] != null && !acceptTypes[0].isEmpty()) {
                    intent.setType(acceptTypes[0]);
                    if (acceptTypes.length > 1) {
                        intent.putExtra(Intent.EXTRA_MIME_TYPES, acceptTypes);
                    }
                }

                try {
                    startActivityForResult(
                            Intent.createChooser(intent, "Select File"),
                            FILE_CHOOSER_REQUEST_CODE
                    );
                } catch (Exception e) {
                    MainActivity.this.filePathCallback = null;
                    return false;
                }
                return true;
            }
        });

        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
        ));
        root.addView(debugBanner, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP
        ));

        setContentView(root);
        webView.loadUrl(APP_URL);
    }

    private void createMediaNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    MEDIA_CHANNEL_ID,
                    "LostSound Now Playing",
                    NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Displays current playing music with cover art");
            channel.setShowBadge(false);
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) nm.createNotificationChannel(channel);
        }
    }

    public class NativeShareBridge {
        @JavascriptInterface
        public void updateMediaNotification(String title, String artist, String coverUrl, boolean isPlaying) {
            new Thread(() -> {
                Bitmap largeIcon = null;
                HttpURLConnection conn = null;
                try {
                    if (coverUrl != null && !coverUrl.isEmpty()) {
                        URL url = new URL(coverUrl);
                        conn = (HttpURLConnection) url.openConnection();
                        conn.setDoInput(true);
                        conn.setConnectTimeout(4000);
                        conn.setReadTimeout(4000);
                        conn.connect();
                        InputStream input = conn.getInputStream();
                        largeIcon = BitmapFactory.decodeStream(input);
                    }
                } catch (Exception ignored) {
                } finally {
                    if (conn != null) conn.disconnect();
                }

                final Bitmap finalArt = largeIcon;
                runOnUiThread(() -> {
                    try {
                        Intent openIntent = new Intent(MainActivity.this, MainActivity.class);
                        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                        PendingIntent pendingIntent = PendingIntent.getActivity(
                                MainActivity.this, 0, openIntent,
                                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                        );

                        NotificationCompat.Builder builder = new NotificationCompat.Builder(MainActivity.this, MEDIA_CHANNEL_ID)
                                .setSmallIcon(R.drawable.ic_stat_lostsound)
                                .setContentTitle(title != null ? title : "LostSound")
                                .setContentText(artist != null ? artist : "Streaming")
                                .setSubText(isPlaying ? "Playing" : "Paused")
                                .setContentIntent(pendingIntent)
                                .setOngoing(isPlaying)
                                .setOnlyAlertOnce(true)
                                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                                .setStyle(new androidx.media.app.NotificationCompat.MediaStyle());

                        if (finalArt != null) {
                            builder.setLargeIcon(finalArt);
                        }

                        NotificationManagerCompat.from(MainActivity.this).notify(MEDIA_NOTIF_ID, builder.build());
                    } catch (Exception ignored) {}
                });
            }).start();
        }

        @JavascriptInterface
        public void cancelMediaNotification() {
            runOnUiThread(() -> {
                try {
                    NotificationManagerCompat.from(MainActivity.this).cancel(MEDIA_NOTIF_ID);
                } catch (Exception ignored) {}
            });
        }

        @JavascriptInterface
        public void shareMedia(String base64Data, String mimeType, String fileName, String targetApp, String shareText) {
            runOnUiThread(() -> {
                try {
                    String cleanBase64 = base64Data;
                    if (cleanBase64.contains(",")) {
                        cleanBase64 = cleanBase64.substring(cleanBase64.indexOf(",") + 1);
                    }
                    byte[] bytes = Base64.decode(cleanBase64, Base64.DEFAULT);

                    File dir = new File(getCacheDir(), "stories");
                    if (!dir.exists()) dir.mkdirs();

                    File outFile = new File(dir, fileName);
                    FileOutputStream fos = new FileOutputStream(outFile);
                    fos.write(bytes);
                    fos.flush();
                    fos.close();

                    Uri contentUri = FileProvider.getUriForFile(
                            MainActivity.this,
                            getPackageName() + ".fileprovider",
                            outFile
                    );

                    if ("instagram_story".equals(targetApp)) {
                        Intent igIntent = new Intent(Intent.ACTION_SEND);
                        igIntent.setType(mimeType);
                        igIntent.setPackage("com.instagram.android");
                        igIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
                        igIntent.setClipData(ClipData.newRawUri("story_media", contentUri));
                        igIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        if (getPackageManager().resolveActivity(igIntent, 0) != null) {
                            grantUriPermission("com.instagram.android", contentUri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            startActivity(igIntent);
                            return;
                        }
                    }

                    Intent sendIntent = new Intent(Intent.ACTION_SEND);
                    sendIntent.setType(mimeType);
                    sendIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
                    sendIntent.setClipData(ClipData.newRawUri("", contentUri));
                    if (shareText != null && !shareText.isEmpty()) {
                        sendIntent.putExtra(Intent.EXTRA_TEXT, shareText);
                    }
                    sendIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

                    if ("whatsapp".equals(targetApp)) {
                        sendIntent.setPackage("com.whatsapp");
                        if (getPackageManager().resolveActivity(sendIntent, 0) != null) {
                            grantUriPermission("com.whatsapp", contentUri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            startActivity(sendIntent);
                            return;
                        }
                        sendIntent.setPackage(null);
                    }

                    Intent chooser = Intent.createChooser(sendIntent, "Share via Lost Sound");
                    List<ResolveInfo> resInfoList = getPackageManager().queryIntentActivities(chooser, PackageManager.MATCH_DEFAULT_ONLY);
                    for (ResolveInfo resolveInfo : resInfoList) {
                        String packageName = resolveInfo.activityInfo.packageName;
                        grantUriPermission(packageName, contentUri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    }
                    startActivity(chooser);

                } catch (Exception e) {
                    e.printStackTrace();
                }
            });
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQUEST_CODE) {
            if (filePathCallback == null) return;
            Uri[] results = null;
            if (resultCode == Activity.RESULT_OK && data != null) {
                String dataString = data.getDataString();
                if (dataString != null) {
                    results = new Uri[]{Uri.parse(dataString)};
                } else if (data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    results = new Uri[count];
                    for (int i = 0; i < count; i++) {
                        results[i] = data.getClipData().getItemAt(i).getUri();
                    }
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
