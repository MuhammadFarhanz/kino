#!/usr/bin/env node
// Idempotently configures the generated Tauri Android project (`src-tauri/gen/android`)
// for self-hosted Jellyfin/Emby/Plex/M3U media streaming and cinema playback:
// - Allows cleartext HTTP (LAN servers like http://192.168.1.10:8096) and user CAs
// - Preserves WebView state across orientation/screen-size/fold changes during video playback
// - Patches MainActivity.kt with a native `window.KinoAndroid` JS bridge for true Android
//   immersive fullscreen, sensor-landscape/portrait rotation, keep-screen-on, brightness &
//   media volume gestures, hardware volume keys, and autoplay without forced user gesture.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const KINO_PACKAGE = 'dev.freebuff.kino';

export const NETWORK_SECURITY_CONFIG_XML = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="true">
    <trust-anchors>
      <certificates src="system" />
      <certificates src="user" />
    </trust-anchors>
  </base-config>
</network-security-config>
`;

const REQUIRED_CONFIG_CHANGES =
  'orientation|keyboardHidden|keyboard|screenSize|smallestScreenSize|locale|layoutDirection|fontScale|screenLayout|density|uiMode';

export function buildMainActivityKotlin(packageName = KINO_PACKAGE) {
  return `package ${packageName}

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageInstaller
import android.content.res.Configuration
import android.graphics.Color
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.io.File

class MainActivity : TauriActivity() {
  @Volatile
  private var immersiveActive: Boolean = false
  @Volatile
  private var pendingApkPath: String? = null
  private var kinoWebView: WebView? = null

  @Suppress("DEPRECATION")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    // Route hardware volume keys to media volume instead of ringer.
    volumeControlStream = AudioManager.STREAM_MUSIC

    // Keep the app within system bar / cutout safe bounds while browsing, and
    // go true edge-to-edge only when immersive video playback is active.
    WindowCompat.setDecorFitsSystemWindows(window, false)
    window.decorView.setBackgroundColor(Color.BLACK)
    window.statusBarColor = Color.BLACK
    window.navigationBarColor = Color.BLACK
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      window.isNavigationBarContrastEnforced = false
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      val lp = window.attributes
      lp.layoutInDisplayCutoutMode =
        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
      window.attributes = lp
    }
    val controller = WindowInsetsControllerCompat(window, window.decorView)
    controller.isAppearanceLightStatusBars = false
    controller.isAppearanceLightNavigationBars = false

    val contentView = findViewById<View>(android.R.id.content)
    contentView.setBackgroundColor(Color.BLACK)
    ViewCompat.setOnApplyWindowInsetsListener(contentView) { view, windowInsets ->
      if (immersiveActive) {
        view.setPadding(0, 0, 0, 0)
      } else {
        val bars = windowInsets.getInsets(
          WindowInsetsCompat.Type.systemBars() or
            WindowInsetsCompat.Type.displayCutout() or
            WindowInsetsCompat.Type.ime()
        )
        view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      }
      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(contentView)

    val backCallback = object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val wv = kinoWebView
        if (wv == null) {
          isEnabled = false
          onBackPressedDispatcher.onBackPressed()
          isEnabled = true
          return
        }
        wv.evaluateJavascript("window.__kinoHandleBack ? window.__kinoHandleBack() : false") { result ->
          if (result != "true") {
            isEnabled = false
            onBackPressedDispatcher.onBackPressed()
            isEnabled = true
          }
        }
      }
    }
    onBackPressedDispatcher.addCallback(this, backCallback)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    kinoWebView = webView
    webView.settings.mediaPlaybackRequiresUserGesture = false
    webView.addJavascriptInterface(KinoAndroidBridge(), "KinoAndroid")
    findViewById<View>(android.R.id.content)?.let { ViewCompat.requestApplyInsets(it) }
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus && immersiveActive) {
      applyImmersive(true)
    }
  }

  override fun onResume() {
    super.onResume()
    val pending = pendingApkPath
    if (pending != null && canInstallPackages()) {
      pendingApkPath = null
      installApkInternal(pending)
    }
  }

  private fun canInstallPackages(): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.O || packageManager.canRequestPackageInstalls()

  private fun installApkInternal(path: String) {
    Thread {
      try {
        val apk = File(path)
        if (!apk.isFile) throw IllegalStateException("Update file is missing")
        val installer = packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setSize(apk.length())
        val sessionId = installer.createSession(params)
        val session = installer.openSession(sessionId)
        try {
          val out = session.openWrite("kino-update.apk", 0, apk.length())
          try {
            apk.inputStream().use { input -> input.copyTo(out) }
            session.fsync(out)
          } finally {
            out.close()
          }
          val intent = Intent(this, InstallResultReceiver::class.java)
          intent.setPackage(packageName)
          var flags = PendingIntent.FLAG_UPDATE_CURRENT
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            flags = flags or PendingIntent.FLAG_MUTABLE
          }
          val pendingIntent = PendingIntent.getBroadcast(this, sessionId, intent, flags)
          session.commit(pendingIntent.intentSender)
        } finally {
          runCatching { session.close() }
        }
      } catch (e: Exception) {
        runOnUiThread {
          Toast.makeText(
            this,
            "Could not install update: " + (e.message ?: "unknown error"),
            Toast.LENGTH_LONG
          ).show()
        }
      }
    }.start()
  }

  private fun applyImmersive(enabled: Boolean) {
    immersiveActive = enabled
    val controller = WindowInsetsControllerCompat(window, window.decorView)
    controller.systemBarsBehavior =
      WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    if (enabled) {
      controller.hide(WindowInsetsCompat.Type.systemBars())
    } else {
      controller.show(WindowInsetsCompat.Type.systemBars())
    }
    findViewById<View>(android.R.id.content)?.let { content ->
      if (enabled) {
        content.setPadding(0, 0, 0, 0)
      }
      ViewCompat.requestApplyInsets(content)
    }
  }

  private fun applyOrientation(mode: String) {
    requestedOrientation = when (mode.lowercase()) {
      "landscape" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
      "portrait" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
      else -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    }
  }

  private fun applyKeepScreenOn(enabled: Boolean) {
    if (enabled) {
      window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    } else {
      window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
  }

  private inner class KinoAndroidBridge {
    @JavascriptInterface
    fun setImmersive(enabled: Boolean) {
      runOnUiThread { applyImmersive(enabled) }
    }

    @JavascriptInterface
    fun isImmersive(): Boolean = immersiveActive

    @JavascriptInterface
    fun setOrientation(mode: String) {
      runOnUiThread { applyOrientation(mode) }
    }

    @JavascriptInterface
    fun getOrientation(): String {
      return if (resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE) {
        "landscape"
      } else {
        "portrait"
      }
    }

    @JavascriptInterface
    fun setPlayerFullscreen(immersive: Boolean, orientation: String) {
      runOnUiThread {
        applyImmersive(immersive)
        applyKeepScreenOn(immersive)
        applyOrientation(orientation)
      }
    }

    @JavascriptInterface
    fun setKeepScreenOn(enabled: Boolean) {
      runOnUiThread { applyKeepScreenOn(enabled) }
    }

    @JavascriptInterface
    fun getVolume(): Float {
      val audio = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return 1f
      val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
      if (max <= 0) return 1f
      val cur = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
      return (cur.toFloat() / max.toFloat()).coerceIn(0f, 1f)
    }

    @JavascriptInterface
    fun setVolume(level: Float) {
      runOnUiThread {
        val audio = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return@runOnUiThread
        val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
        if (max <= 0) return@runOnUiThread
        val clamped = level.coerceIn(0f, 1f)
        val target = Math.round(clamped * max).coerceIn(0, max)
        audio.setStreamVolume(AudioManager.STREAM_MUSIC, target, 0)
      }
    }

    @JavascriptInterface
    fun getBrightness(): Float {
      val current = window.attributes.screenBrightness
      return if (current >= 0f) current.coerceIn(0.01f, 1f) else 0.5f
    }

    @JavascriptInterface
    fun setBrightness(level: Float) {
      runOnUiThread {
        val lp = window.attributes
        lp.screenBrightness = if (level < 0f) {
          WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
        } else {
          level.coerceIn(0.02f, 1f)
        }
        window.attributes = lp
      }
    }

    @JavascriptInterface
    fun isTablet(): Boolean {
      return resources.configuration.smallestScreenWidthDp >= 600
    }

    @JavascriptInterface
    fun installApk(path: String): String {
      val apk = File(path)
      if (!apk.isFile) return "missing"
      if (!canInstallPackages()) {
        pendingApkPath = path
        runOnUiThread {
          Toast.makeText(this@MainActivity, "Allow installs from Kino to update", Toast.LENGTH_LONG).show()
          val intent = Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:" + packageName)
          )
          startActivity(intent)
        }
        return "permission"
      }
      installApkInternal(path)
      return "started"
    }
  }
}
`;
}

export function buildInstallResultReceiverKotlin(packageName = KINO_PACKAGE) {
  return `package ${packageName}

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.widget.Toast

class InstallResultReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
    if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
      val confirm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
      } else {
        @Suppress("DEPRECATION")
        intent.getParcelableExtra(Intent.EXTRA_INTENT) as? Intent
      }
      if (confirm != null) {
        confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(confirm)
      }
      return
    }
    if (status != PackageInstaller.STATUS_SUCCESS) {
      val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "Install failed"
      Toast.makeText(context, "Kino update failed: " + message, Toast.LENGTH_LONG).show()
    }
  }
}
`;
}

export function patchMainActivity(kotlinSource) {
  const src = String(kotlinSource ?? '');
  const pkgMatch = src.match(/^\s*package\s+([A-Za-z0-9_.]+)/m);
  const pkg = pkgMatch ? pkgMatch[1] : KINO_PACKAGE;
  return buildMainActivityKotlin(pkg);
}

export function patchAndroidManifest(xml) {
  let out = String(xml ?? '');

  // Ensure network and in-app update permissions.
  for (const perm of [
    'android.permission.INTERNET',
    'android.permission.ACCESS_NETWORK_STATE',
    'android.permission.REQUEST_INSTALL_PACKAGES'
  ]) {
    if (!out.includes(perm)) {
      out = out.replace(
        /(<manifest\b[^>]*>)/,
        `$1\n    <uses-permission android:name="${perm}" />`
      );
    }
  }

  // Ensure cleartext traffic & networkSecurityConfig on <application ...>.
  out = out.replace(/<application\b([^>]*)>/, (match, attrs) => {
    let updated = attrs;
    if (/android:usesCleartextTraffic=/.test(updated)) {
      updated = updated.replace(
        /android:usesCleartextTraffic="[^"]*"/,
        'android:usesCleartextTraffic="true"'
      );
    } else {
      updated += '\n        android:usesCleartextTraffic="true"';
    }
    if (/android:networkSecurityConfig=/.test(updated)) {
      updated = updated.replace(
        /android:networkSecurityConfig="[^"]*"/,
        'android:networkSecurityConfig="@xml/network_security_config"'
      );
    } else {
      updated += '\n        android:networkSecurityConfig="@xml/network_security_config"';
    }
    return `<application${updated}>`;
  });

  // Ensure <activity ...> preserves WebView on rotation / screen / tablet fold changes
  // and supports split-screen & tablet multi-window resizing cleanly.
  out = out.replace(/<activity\b([^>]*)>/, (match, attrs) => {
    let updated = attrs;
    if (/android:configChanges=/.test(updated)) {
      updated = updated.replace(
        /android:configChanges="[^"]*"/,
        `android:configChanges="${REQUIRED_CONFIG_CHANGES}"`
      );
    } else {
      updated += `\n            android:configChanges="${REQUIRED_CONFIG_CHANGES}"`;
    }
    if (/android:resizeableActivity=/.test(updated)) {
      updated = updated.replace(
        /android:resizeableActivity="[^"]*"/,
        'android:resizeableActivity="true"'
      );
    } else {
      updated += '\n            android:resizeableActivity="true"';
    }
    return `<activity${updated}>`;
  });

  // Receiver used by PackageInstaller to launch the system install confirmation
  // and report install failures.
  if (!out.includes('android:name=".InstallResultReceiver"')) {
    out = out.replace(
      /<\/application>/,
      `        <receiver
            android:name=".InstallResultReceiver"
            android:exported="false" />
    </application>`
    );
  }

  return out;
}

function findMainActivityPath(mainDir) {
  const javaRoot = path.join(mainDir, 'java');
  if (!fs.existsSync(javaRoot)) return null;
  const preferred = path.join(javaRoot, ...KINO_PACKAGE.split('.'), 'MainActivity.kt');
  if (fs.existsSync(preferred)) return preferred;

  const stack = [javaRoot];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name === 'MainActivity.kt') return full;
    }
  }
  return null;
}

function copyDirRecursive(srcDir, dstDir) {
  let count = 0;
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(dstPath, { recursive: true });
      count += copyDirRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.mkdirSync(path.dirname(dstPath), { recursive: true });
      fs.copyFileSync(srcPath, dstPath);
      count += 1;
    }
  }
  return count;
}

export function configureAndroidProject(androidRoot, { iconsDir } = {}) {
  const mainDir = path.join(androidRoot, 'app', 'src', 'main');
  const manifestPath = path.join(mainDir, 'AndroidManifest.xml');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      `Android project not initialized at ${androidRoot}. Run "npm run android:init" first.`
    );
  }

  const resDir = path.join(mainDir, 'res');
  const xmlDir = path.join(resDir, 'xml');
  fs.mkdirSync(xmlDir, { recursive: true });
  const netSecPath = path.join(xmlDir, 'network_security_config.xml');
  fs.writeFileSync(netSecPath, NETWORK_SECURITY_CONFIG_XML, 'utf8');

  // Sync Kino's generated Android launcher icons over Tauri's default template icons.
  const resolvedIconsDir = iconsDir ?? path.resolve(androidRoot, '..', '..', 'icons', 'android');
  let iconsCopied = 0;
  if (fs.existsSync(resolvedIconsDir)) {
    iconsCopied = copyDirRecursive(resolvedIconsDir, resDir);
    const adaptiveXml = path.join(resDir, 'mipmap-anydpi-v26', 'ic_launcher.xml');
    if (fs.existsSync(adaptiveXml)) {
      fs.copyFileSync(adaptiveXml, path.join(resDir, 'mipmap-anydpi-v26', 'ic_launcher_round.xml'));
    }
    for (const stale of [
      path.join(resDir, 'drawable', 'ic_launcher_background.xml'),
      path.join(resDir, 'drawable-v24', 'ic_launcher_foreground.xml')
    ]) {
      if (fs.existsSync(stale)) fs.rmSync(stale, { force: true });
    }
  }

  const manifestBefore = fs.readFileSync(manifestPath, 'utf8');
  const manifestAfter = patchAndroidManifest(manifestBefore);
  if (manifestAfter !== manifestBefore) {
    fs.writeFileSync(manifestPath, manifestAfter, 'utf8');
  }

  const mainActivityPath = findMainActivityPath(mainDir);
  let receiverPath = null;
  if (mainActivityPath) {
    const before = fs.readFileSync(mainActivityPath, 'utf8');
    const after = patchMainActivity(before);
    if (after !== before) {
      fs.writeFileSync(mainActivityPath, after, 'utf8');
    }
    const pkgMatch = after.match(/^\s*package\s+([A-Za-z0-9_.]+)/m);
    const pkg = pkgMatch ? pkgMatch[1] : KINO_PACKAGE;
    receiverPath = path.join(path.dirname(mainActivityPath), 'InstallResultReceiver.kt');
    fs.writeFileSync(receiverPath, buildInstallResultReceiverKotlin(pkg), 'utf8');
  }

  return { manifestPath, netSecPath, mainActivityPath, receiverPath, iconsCopied };
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const androidRoot = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(repoRoot, 'src-tauri', 'gen', 'android');
  const res = configureAndroidProject(androidRoot);
  const lines = [
    'Configured Android project:',
    `  - ${res.manifestPath}`,
    `  - ${res.netSecPath}`,
    ...(res.iconsCopied ? [`  - synced ${res.iconsCopied} Android icon files`] : []),
    ...(res.mainActivityPath ? [`  - ${res.mainActivityPath}`] : []),
    ...(res.receiverPath ? [`  - ${res.receiverPath}`] : [])
  ];
  console.log(lines.join('\n'));
}
