package home.cookbook;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.WindowManager;
import android.webkit.*;
import android.widget.*;

/** Shows the cookbook that runs on the Mac. The first start asks where the Mac is. */
public class Main extends Activity {
  private SharedPreferences saved;
  private WebView web;
  private ValueCallback<Uri[]> picking;
  private boolean failed;

  @Override protected void onCreate(Bundle state) {
    super.onCreate(state);
    saved = getSharedPreferences("cookbook", MODE_PRIVATE);
    if (address().isEmpty()) askAddress(""); else open();
  }

  private String address() { return saved.getString("address", ""); }

  private void open() {
    failed = false;
    closeWeb();
    web = new WebView(this);
    web.setBackgroundColor(getColor(R.color.ground));
    web.getSettings().setJavaScriptEnabled(true);
    web.setWebChromeClient(new WebChromeClient() {
      @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> done, FileChooserParams params) {
        if (picking != null) picking.onReceiveValue(null);
        picking = done;
        Intent pick = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("image/*")
          .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
        try { startActivityForResult(pick, 1); } catch (ActivityNotFoundException e) { picking = null; return false; }
        return true;
      }
    });
    web.setWebViewClient(new WebViewClient() {
      // Links to other sites, such as "Open the original", open in the browser or their own app.
      @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
        Uri to = request.getUrl();
        if (to.getAuthority() != null && to.getAuthority().equals(Uri.parse(address()).getAuthority())) return false;
        if ("http".equals(to.getScheme()) || "https".equals(to.getScheme()))
          try { startActivity(new Intent(Intent.ACTION_VIEW, to)); } catch (ActivityNotFoundException e) { }
        return true;
      }
      @Override public void onReceivedHttpAuthRequest(WebView v, HttpAuthHandler handler, String host, String realm) {
        String passcode = saved.getString("passcode", "");
        // False means that the Mac has just refused this passcode.
        if (host.equals(Uri.parse(address()).getHost()) && !passcode.isEmpty() && handler.useHttpAuthUsernamePassword()) handler.proceed("cookbook", passcode);
        else { handler.cancel(); fail(passcode.isEmpty() ? "Fill in the passcode from the Mac." : "That passcode is not right."); }
      }
      @Override public void onReceivedError(WebView v, WebResourceRequest request, WebResourceError error) {
        if (request.isForMainFrame()) fail("Cannot reach the cookbook. Is the Mac on, is the app running, and is this phone on the same Wi-Fi?");
      }
      // The website cannot keep the screen on over plain http, so the app does it in cooking mode.
      @Override public void doUpdateVisitedHistory(WebView v, String url, boolean reload) { keepScreenOn(url.endsWith("/cook")); }
      @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) { if (v == web) open(); return true; }
    });
    setContentView(web);
    web.loadUrl(address() + "/");
  }

  private void keepScreenOn(boolean on) {
    if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
  }

  private void closeWeb() { if (web != null) { WebView old = web; web = null; old.post(old::destroy); } }

  private void fail(String why) {
    if (failed) return;
    failed = true;
    web.post(() -> { closeWeb(); askAddress(why); });
  }

  private void askAddress(String problem) {
    keepScreenOn(false);
    int gap = Math.round(24 * getResources().getDisplayMetrics().density);
    LinearLayout page = new LinearLayout(this);
    page.setOrientation(LinearLayout.VERTICAL);
    page.setGravity(Gravity.CENTER_VERTICAL);
    page.setPadding(gap, gap, gap, gap);
    text(page, "Your Cookbook", 30);
    if (!problem.isEmpty()) text(page, problem, 16).setTextColor(0xffb3261e);
    text(page, "Address of the Mac, shown in its Terminal after “On your Wi-Fi”", 16);
    EditText address = field(page, address(), "192.168.1.20:4321", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
    text(page, "Passcode", 16);
    EditText passcode = field(page, saved.getString("passcode", ""), "", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
    Button go = new Button(this);
    go.setText("Connect");
    go.setAllCaps(false);
    page.addView(go);
    go.setOnClickListener(v -> {
      String to = address.getText().toString().trim();
      if (!to.matches("(?i)https?://.*")) to = "http://" + to;
      Uri uri = Uri.parse(to);
      if (uri.getHost() == null || uri.getHost().isEmpty()) { address.setError("Fill in the address"); return; }
      to = uri.getScheme().toLowerCase() + "://" + uri.getHost() + ":" + (uri.getPort() > 0 ? uri.getPort() : 4321);
      saved.edit().putString("address", to).putString("passcode", passcode.getText().toString().trim()).apply();
      open();
    });
    ScrollView scroll = new ScrollView(this);
    scroll.setFillViewport(true);
    scroll.addView(page);
    setContentView(scroll);
  }

  private TextView text(LinearLayout page, String words, int size) {
    TextView view = new TextView(this);
    view.setText(words);
    view.setTextSize(size);
    view.setTextColor(0xff191919);
    view.setPadding(0, size, 0, size);
    page.addView(view);
    return view;
  }

  private EditText field(LinearLayout page, String value, String hint, int type) {
    EditText field = new EditText(this);
    field.setInputType(type);
    field.setText(value);
    field.setHint(hint);
    page.addView(field);
    return field;
  }

  @Override protected void onActivityResult(int request, int result, Intent data) {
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
  @Override protected void onPause() { super.onPause(); CookieManager.getInstance().flush(); }
}
