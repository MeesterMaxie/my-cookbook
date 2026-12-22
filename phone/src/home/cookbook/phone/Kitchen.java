package home.cookbook.phone;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadataRetriever;
import android.util.Log;
import java.io.*;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.json.JSONObject;

/** Runs the cookbook itself (server.js) on this phone, and takes the stills from videos for it. */
class Kitchen {
  final String passcode = UUID.randomUUID().toString(); // keeps other apps on this phone out
  final int port;
  private final Process node;
  private final File pointer; // names the newest update, see phone.js
  private final long started = System.currentTimeMillis();
  private final Writer in;
  private final ExecutorService work = Executors.newFixedThreadPool(2);

  /** Takes a few seconds the first time. Returns once the cookbook can be opened. */
  Kitchen(Context app) throws Exception {
    File code = new File(app.getFilesDir(), "app"), data = new File(app.getFilesDir(), "data"), bin = new File(app.getApplicationInfo().nativeLibraryDir), temp = new File(app.getCacheDir(), "work");
    unpack(app, code);
    pointer = new File(code, "updates/current");
    delete(temp); // whatever an interrupted import left behind
    temp.mkdirs();
    try (ServerSocket free = new ServerSocket(0)) { port = free.getLocalPort(); }
    ProcessBuilder start = new ProcessBuilder(bin + "/libnode.so", code + "/phone.js").directory(code).redirectErrorStream(true);
    Map<String, String> env = start.environment();
    env.put("PHONE", "1");
    env.put("PORT", "" + port);
    env.put("PASSCODE", passcode);
    env.put("DATA_DIR", data.getPath());
    env.put("TMPDIR", temp.getPath());
    env.put("HOME", temp.getPath());
    env.put("LD_LIBRARY_PATH", code + "/lib");
    env.put("PYTHON", bin + "/libpython.so");
    env.put("PYTHONHOME", code + "/py");
    env.put("SSL_CERT_FILE", code + "/py/lib/python3.14/site-packages/certifi/cacert.pem");
    node = start.start();
    in = new OutputStreamWriter(node.getOutputStream(), StandardCharsets.UTF_8);
    BufferedReader out = new BufferedReader(new InputStreamReader(node.getInputStream(), StandardCharsets.UTF_8));
    StringBuilder said = new StringBuilder();
    for (String line; !"@ready".equals(line = out.readLine()); ) {
      if (line == null) throw new IOException(said.toString());
      said.append(line).append('\n');
    }
    new Thread(() -> listen(out)).start();
  }

  boolean running() { return node.isAlive(); }

  /** True if a newer version came in after this one started. */
  boolean outdated() { return pointer.lastModified() > started; }

  void stop() throws InterruptedException { node.destroy(); node.waitFor(); }

  private void listen(BufferedReader out) {
    try {
      for (String line; (line = out.readLine()) != null; )
        if (line.startsWith("@job ")) { JSONObject job = new JSONObject(line.substring(5)); work.execute(() -> answer(job)); }
        else Log.i("Cookbook", line);
    } catch (Exception e) { Log.e("Cookbook", "The cookbook stopped", e); }
    work.shutdown();
  }

  private void answer(JSONObject job) {
    try {
      JSONObject reply = new JSONObject().put("id", job.getInt("id"));
      try {
        File file = new File(job.getString("file")), dir = new File(job.getString("dir"));
        if ("cover".equals(job.getString("do"))) save(cut(BitmapFactory.decodeFile(file.getPath()), job.optJSONObject("box")), 720, new File(dir, "cover.jpg"));
        else stills(file, dir, job.getInt("count"));
      } catch (Exception | OutOfMemoryError e) { reply.put("error", String.valueOf(e)); }
      synchronized (in) { in.write(reply + "\n"); in.flush(); }
    } catch (Exception e) { Log.e("Cookbook", "Could not answer", e); }
  }

  private static void stills(File video, File dir, int count) throws Exception {
    MediaMetadataRetriever film = new MediaMetadataRetriever();
    try {
      film.setDataSource(video.getPath());
      long length = Long.parseLong(film.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
      int saved = 0;
      for (int i = 0; i < count; i++) {
        Bitmap still = film.getScaledFrameAtTime((long) (length * 1000.0 * (i + .5) / count), MediaMetadataRetriever.OPTION_CLOSEST, 720, 1280);
        if (still == null) continue; // the last moment of some videos has no picture
        String number = String.format("%02d.jpg", ++saved);
        save(still, 720, new File(dir, "large" + number));
        save(still, 512, new File(dir, "small" + number));
        still.recycle();
      }
      if (saved == 0) throw new IOException("This phone cannot show that video");
    } finally { film.release(); }
  }

  private static Bitmap cut(Bitmap picture, JSONObject box) throws Exception {
    if (picture == null || box == null) return picture;
    int w = picture.getWidth(), h = picture.getHeight(), size = Math.min(Math.min(w, h), (int) (box.getDouble("size") * w));
    return Bitmap.createBitmap(picture, Math.min(w - size, (int) (box.getDouble("x") * w)), Math.min(h - size, (int) (box.getDouble("y") * h)), size, size);
  }

  private static void save(Bitmap picture, int width, File to) throws IOException {
    if (picture == null) throw new IOException("Not a picture");
    Bitmap small = picture.getWidth() <= width ? picture : Bitmap.createScaledBitmap(picture, width, Math.round(picture.getHeight() * (float) width / picture.getWidth()), true);
    try (OutputStream file = new FileOutputStream(to)) { small.compress(Bitmap.CompressFormat.JPEG, 85, file); }
  }

  /** The code is packed in the app. Recipes are kept apart from it, so an update never touches them. */
  private static void unpack(Context app, File code) throws Exception {
    String version = "" + app.getPackageManager().getPackageInfo(app.getPackageName(), 0).lastUpdateTime;
    File stamp = new File(code, "version");
    if (stamp.exists() && version.equals(new String(Files.readAllBytes(stamp.toPath()), StandardCharsets.UTF_8))) return;
    delete(code);
    byte[] buffer = new byte[1 << 16];
    try (ZipInputStream zip = new ZipInputStream(new BufferedInputStream(app.getAssets().open("cookbook.zip"), 1 << 16))) {
      for (ZipEntry entry; (entry = zip.getNextEntry()) != null; ) {
        File to = new File(code, entry.getName());
        if (entry.isDirectory()) { to.mkdirs(); continue; }
        to.getParentFile().mkdirs();
        try (OutputStream file = new FileOutputStream(to)) { for (int n; (n = zip.read(buffer)) > 0; ) file.write(buffer, 0, n); }
      }
    }
    Files.write(stamp.toPath(), version.getBytes(StandardCharsets.UTF_8)); // last, so a half unpacked app starts over
  }

  private static void delete(File file) {
    File[] inside = file.listFiles();
    if (inside != null) for (File f : inside) delete(f);
    file.delete();
  }
}
