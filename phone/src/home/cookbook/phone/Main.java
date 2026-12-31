package home.cookbook.phone;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Outline;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Base64;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewOutlineProvider;
import android.view.WindowManager;
import android.webkit.*;
import android.widget.*;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Shows the cookbook that runs inside this app. */
public class Main extends Activity {
  private static Kitchen kitchen; // outlives this screen, so an import goes on when Android rebuilds it
  private WebView web;
  private boolean starting;
  private View splash; // the book on screen while the cookbook starts
  private long left; // when this screen was last put away
  private ValueCallback<Uri[]> picking;
  private String wanted; // the page of a recipe someone sent

  @Override protected void onResume() {
    super.onResume();
    readLink();
    // Android may stop the cookbook while another app is in front.
    // A new version waits until the app was away for a while, so choosing a photo or file never interrupts anything.
    boolean renew = left > 0 && SystemClock.elapsedRealtime() - left > 5 * 60 * 1000 && kitchen != null && kitchen.outdated();
    if (web == null || kitchen == null || !kitchen.running() || renew) start(renew);
    else if (wanted != null) { web.loadUrl(address() + "/#" + wanted); wanted = null; }
  }

  @Override protected void onNewIntent(Intent intent) { super.onNewIntent(intent); setIntent(intent); }

  /** Any app or website can send a link like this, so only the exact form is used. The page asks before it copies anything. */
  private void readLink() {
    Uri link = getIntent().getData();
    if (link == null) return;
    getIntent().setData(null);
    String path = String.valueOf(link.getPath());
    if ("mycookbook".equals(link.getScheme()) && path.matches("/[a-z0-9]{1,40}/[A-Za-z0-9_-]{1,60}")) wanted = "/shared" + path;
  }


  private void start(boolean renew) {
    if (starting) return;
    starting = true;
    String page = web == null || web.getUrl() == null ? "" : String.valueOf(Uri.parse(web.getUrl()).getEncodedFragment());
    if (kitchen == null) splash();
    new Thread(() -> {
      try {
        if (renew) kitchen.stop();
        if (kitchen == null || !kitchen.running()) kitchen = new Kitchen(getApplicationContext());
        runOnUiThread(() -> { starting = false; if (!isDestroyed()) open(page); });
      } catch (Exception e) {
        Log.e("Cookbook", "Could not start", e);
        runOnUiThread(() -> { starting = false; message("The cookbook could not start.\n\n" + e.getMessage()); });
      }
    }).start();
  }

  private String address() { return "http://127.0.0.1:" + kitchen.port; }
  private boolean ours(Uri to) { return ("127.0.0.1:" + kitchen.port).equals(to.getAuthority()); }

  private void open(String page) {
    if (wanted != null) { page = wanted; wanted = null; }
    WebView old = web;
    web = new WebView(this);
    web.setBackgroundColor(getColor(R.color.ground));
    web.getSettings().setJavaScriptEnabled(true);
    web.addJavascriptInterface(new Look(), "Phone"); // only our own page is ever opened in here
    web.setWebChromeClient(new WebChromeClient() {
      @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> done, FileChooserParams params) {
        if (picking != null) picking.onReceiveValue(null);
        picking = done;
        boolean backup = String.join(",", params.getAcceptTypes()).contains("json"); // phones do not agree on the type of a json file
        Intent pick = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType(backup ? "*/*" : "image/*")
          .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
        try { startActivityForResult(pick, 1); } catch (ActivityNotFoundException e) { picking = null; return false; }
        return true;
      }
    });
    // The only download is the backup. The person chooses where it goes.
    web.setDownloadListener((url, agent, disposition, type, length) -> {
      if (!ours(Uri.parse(url))) return;
      Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("application/json").putExtra(Intent.EXTRA_TITLE, URLUtil.guessFileName(url, disposition, type));
      try { startActivityForResult(save, 2); } catch (ActivityNotFoundException e) { say("This phone has no app to save files with."); }
    });
    web.setWebViewClient(new WebViewClient() {
      // Links to other sites, such as "Open the original", open in the browser or their own app.
      @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
        Uri to = request.getUrl();
        if (ours(to)) return false;
        if ("http".equals(to.getScheme()) || "https".equals(to.getScheme()))
          try { startActivity(new Intent(Intent.ACTION_VIEW, to)); } catch (ActivityNotFoundException e) { }
        return true;
      }
      @Override public void onReceivedHttpAuthRequest(WebView v, HttpAuthHandler handler, String host, String realm) {
        if ("127.0.0.1".equals(host) && handler.useHttpAuthUsernamePassword()) handler.proceed("cookbook", kitchen.passcode); else handler.cancel();
      }
      @Override public void onPageCommitVisible(WebView v, String url) { if (splash != null) { ((ViewGroup) splash.getParent()).removeView(splash); splash = null; } }
      @Override public void doUpdateVisitedHistory(WebView v, String url, boolean reload) { keepScreenOn(url.endsWith("/cook")); }
      @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) { if (v == web) open(""); return true; }
    });
    // The book stays until the page is there, which starts with the same book.
    FrameLayout both = new FrameLayout(this);
    both.addView(web);
    if (splash != null) { ((ViewGroup) splash.getParent()).removeView(splash); both.addView(splash); }
    setContentView(both);
    if (old != null) old.destroy();
    web.loadUrl(address() + "/" + (page.isEmpty() || page.equals("null") ? "" : "#" + page));
  }

  /** The page asks whether the phone is dark, and says how it looks itself, so the bars of the phone match. */
  private class Look {
    @JavascriptInterface public void share(String text) { runOnUiThread(() -> startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), null))); }
    @JavascriptInterface public boolean splash() { return true; }
    @JavascriptInterface public boolean night() { return (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES; }
    @JavascriptInterface public void dark(boolean on) {
      runOnUiThread(() -> {
        int color = on ? 0xff161514 : 0xffebebeb;
        getWindow().setStatusBarColor(color);
        getWindow().setNavigationBarColor(color);
        getWindow().setBackgroundDrawable(new ColorDrawable(color));
        getWindow().getDecorView().setSystemUiVisibility(on ? 0 : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        if (web != null) web.setBackgroundColor(color);
      });
    }
  }

  @Override public void onConfigurationChanged(Configuration now) {
    super.onConfigurationChanged(now);
    if (web != null) web.evaluateJavascript("window.applyLook && applyLook()", null);
  }

  /** The open book in its circle, at the size and place where index.html draws it. */
  private void splash() {
    int size = Math.round(160 * getResources().getDisplayMetrics().density);
    ImageView book = new ImageView(this);
    book.setImageResource(R.drawable.icon);
    book.setOutlineProvider(new ViewOutlineProvider() { @Override public void getOutline(View v, Outline outline) { outline.setOval(0, 0, v.getWidth(), v.getHeight()); } });
    book.setClipToOutline(true);
    FrameLayout all = new FrameLayout(this);
    all.setBackgroundColor(getColor(R.color.ground));
    all.addView(book, new FrameLayout.LayoutParams(size, size, Gravity.CENTER));
    splash = all;
    setContentView(all);
  }

  private void message(String words) {
    splash = null;
    TextView view = new TextView(this);
    view.setText(words);
    view.setTextSize(18);
    view.setTextColor(getColor(R.color.ink));
    view.setGravity(Gravity.CENTER);
    view.setPadding(64, 64, 64, 64);
    setContentView(view);
  }

  private void say(String words) { Toast.makeText(this, words, Toast.LENGTH_LONG).show(); }

  private void keepScreenOn(boolean on) {
    if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
  }

  private void saveBackup(Uri to) {
    new Thread(() -> {
      String result = "Backup saved.";
      try {
        HttpURLConnection from = (HttpURLConnection) new URL(address() + "/api/backup").openConnection();
        from.setRequestProperty("Authorization", "Basic " + Base64.encodeToString(("cookbook:" + kitchen.passcode).getBytes("UTF-8"), Base64.NO_WRAP));
        try (InputStream in = from.getInputStream(); OutputStream out = getContentResolver().openOutputStream(to, "wt")) {
          byte[] buffer = new byte[1 << 16];
          for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
        }
      } catch (Exception e) { Log.e("Cookbook", "Backup", e); result = "The backup could not be saved. Try another place."; }
      String words = result;
      runOnUiThread(() -> say(words));
    }).start();
  }

  @Override protected void onActivityResult(int request, int result, Intent data) {
    if (request == 2) { if (result == RESULT_OK && data != null && data.getData() != null) saveBackup(data.getData()); return; }
    if (picking == null) return;
    Uri[] files = null;
    if (result == RESULT_OK && data != null) {
      ClipData many = data.getClipData();
      if (many != null) { files = new Uri[many.getItemCount()]; for (int i = 0; i < files.length; i++) files[i] = many.getItemAt(i).getUri(); }
      else if (data.getData() != null) files = new Uri[] { data.getData() };
    }
    picking.onReceiveValue(files);
    picking = null;
  }

  @Override public void onBackPressed() { if (web != null && web.canGoBack()) web.goBack(); else super.onBackPressed(); }
  @Override protected void onPause() { super.onPause(); left = SystemClock.elapsedRealtime(); CookieManager.getInstance().flush(); }
}
