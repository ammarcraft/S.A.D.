const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
} = require('@expo/config-plugins');

function ensurePermission(manifest, permissionName) {
  if (!Array.isArray(manifest['uses-permission'])) {
    manifest['uses-permission'] = [];
  }
  const exists = manifest['uses-permission'].some(
    (item) => item?.$?.['android:name'] === permissionName
  );
  if (!exists) {
    manifest['uses-permission'].push({
      $: { 'android:name': permissionName },
    });
  }
}

function buildKotlinFiles(pkg) {
  const busKt = `package ${pkg}

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.util.concurrent.ConcurrentLinkedQueue

object SadCommsBus {
  @Volatile
  var reactContext: ReactApplicationContext? = null

  private val pendingQueue = ConcurrentLinkedQueue<Pair<String, Map<String, Any?>>>()

  private fun toWritableMap(data: Map<String, Any?>): WritableMap {
    val map = Arguments.createMap()
    for ((k, v) in data) {
      when (v) {
        null -> map.putNull(k)
        is Boolean -> map.putBoolean(k, v)
        is Int -> map.putInt(k, v)
        is Long -> map.putDouble(k, v.toDouble())
        is Double -> map.putDouble(k, v)
        is Float -> map.putDouble(k, v.toDouble())
        else -> map.putString(k, v.toString())
      }
    }
    return map
  }

  fun emitOrQueue(eventName: String, data: Map<String, Any?>) {
    val ctx = reactContext
    if (ctx != null && ctx.hasActiveReactInstance()) {
      try {
        ctx
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit(eventName, toWritableMap(data))
        return
      } catch (_e: Exception) {
        // Fallback to queue if catalyst bridge is transitioning
      }
    }
    pendingQueue.add(Pair(eventName, data))
    while (pendingQueue.size > 150) {
      pendingQueue.poll()
    }
  }

  fun flush(ctx: ReactApplicationContext) {
    if (!ctx.hasActiveReactInstance()) return
    val emitter = try {
      ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
    } catch (_e: Exception) {
      return
    }
    while (true) {
      val item = pendingQueue.poll() ?: break
      try {
        emitter.emit(item.first, toWritableMap(item.second))
      } catch (_e: Exception) {
        pendingQueue.add(item)
        break
      }
    }
  }
}
`;

  const notiServiceKt = `package ${pkg}

import android.app.Notification
import android.app.Person
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.ConcurrentHashMap

class SadNotificationListenerService : NotificationListenerService() {
  companion object {
    private val TARGET_PACKAGES = setOf(
      "com.whatsapp",
      "com.whatsapp.w4b",
      "com.google.android.gm",
      "com.google.android.apps.messaging",
      "com.google.android.as",
      "com.google.android.dialer",
      "com.android.dialer",
      "com.android.incallui",
      "com.android.phone",
      "com.truecaller"
    )
    private val postedTimestamps = ConcurrentHashMap<String, Long>()
  }

  private fun drawableToBitmap(drawable: Drawable?): Bitmap? {
    if (drawable == null) return null
    if (drawable is BitmapDrawable && drawable.bitmap != null) {
      return drawable.bitmap
    }
    val w = if (drawable.intrinsicWidth > 0) drawable.intrinsicWidth else 64
    val h = if (drawable.intrinsicHeight > 0) drawable.intrinsicHeight else 64
    val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bmp)
    drawable.setBounds(0, 0, canvas.width, canvas.height)
    drawable.draw(canvas)
    return bmp
  }

  private fun bitmapTo64Base64(src: Bitmap?): String {
    if (src == null || src.isRecycled) return ""
    return try {
      val size = minOf(src.width, src.height)
      val xOff = maxOf(0, (src.width - size) / 2)
      val yOff = maxOf(0, (src.height - size) / 2)
      val cropped = if (src.width != src.height) Bitmap.createBitmap(src, xOff, yOff, size, size) else src
      val scaled = Bitmap.createScaledBitmap(cropped, 64, 64, true)
      val out = ByteArrayOutputStream()
      scaled.compress(Bitmap.CompressFormat.JPEG, 78, out)
      if (scaled !== cropped && !scaled.isRecycled) scaled.recycle()
      if (cropped !== src && !cropped.isRecycled) cropped.recycle()
      val bytes = out.toByteArray()
      if (bytes.isEmpty()) "" else "data:image/jpeg;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
    } catch (_e: Exception) {
      ""
    }
  }

  private fun extractAvatarBase64(extras: Bundle, noti: Notification): String {
    try {
      var candidateBmp: Bitmap? = null
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        val rawMsgs = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          extras.getParcelableArray(Notification.EXTRA_MESSAGES, Bundle::class.java)
        } else {
          @Suppress("DEPRECATION")
          extras.getParcelableArray(Notification.EXTRA_MESSAGES)
        }
        if (rawMsgs != null) {
          for (i in rawMsgs.indices.reversed()) {
            val b = rawMsgs[i] as? Bundle ?: continue
            val person = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
              b.getParcelable("sender_person", Person::class.java)
            } else {
              @Suppress("DEPRECATION")
              b.getParcelable("sender_person")
            }
            val icon = person?.icon
            if (icon != null) {
              candidateBmp = drawableToBitmap(icon.loadDrawable(applicationContext))
              if (candidateBmp != null) break
            }
          }
        }
        if (candidateBmp == null) {
          val mainPerson = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            extras.getParcelable(Notification.EXTRA_MESSAGING_PERSON, Person::class.java)
          } else {
            @Suppress("DEPRECATION")
            extras.getParcelable(Notification.EXTRA_MESSAGING_PERSON)
          }
          val pIcon = mainPerson?.icon
          if (pIcon != null) {
            candidateBmp = drawableToBitmap(pIcon.loadDrawable(applicationContext))
          }
        }
      }
      if (candidateBmp == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        val largeIcon = noti.getLargeIcon()
        if (largeIcon != null) {
          candidateBmp = drawableToBitmap(largeIcon.loadDrawable(applicationContext))
        }
      }
      if (candidateBmp == null) {
        @Suppress("DEPRECATION")
        val legacyObj = extras.getParcelable<android.os.Parcelable>(Notification.EXTRA_LARGE_ICON)
          ?: extras.getParcelable<android.os.Parcelable>(Notification.EXTRA_LARGE_ICON_BIG)
        if (legacyObj is Bitmap) {
          candidateBmp = legacyObj
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && legacyObj is Icon) {
          candidateBmp = drawableToBitmap(legacyObj.loadDrawable(applicationContext))
        }
      }
      return bitmapTo64Base64(candidateBmp)
    } catch (_e: Exception) {
      return ""
    }
  }

  private fun extractMessagingStyleJson(extras: Bundle, fallbackTs: Long): String {
    val rawArr = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      extras.getParcelableArray(Notification.EXTRA_MESSAGES, Bundle::class.java)
    } else {
      @Suppress("DEPRECATION")
      extras.getParcelableArray(Notification.EXTRA_MESSAGES)
    } ?: return ""

    val out = JSONArray()
    for (item in rawArr) {
      val b = item as? Bundle ?: continue
      val msgText = b.getCharSequence("text")?.toString()?.trim() ?: ""
      if (msgText.isEmpty()) continue
      var senderName = b.getCharSequence("sender")?.toString()?.trim() ?: ""
      if (senderName.isEmpty() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        val person = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          b.getParcelable("sender_person", Person::class.java)
        } else {
          @Suppress("DEPRECATION")
          b.getParcelable("sender_person")
        }
        senderName = person?.name?.toString()?.trim() ?: ""
      }
      val rawTime = b.getLong("time", 0L)
      val msgTs = if (rawTime > 0L) rawTime else fallbackTs
      val obj = JSONObject()
      obj.put("sender", senderName)
      obj.put("text", msgText)
      obj.put("timestamp", msgTs)
      out.put(obj)
    }
    return if (out.length() > 0) out.toString() else ""
  }

  private fun extractFields(sbn: StatusBarNotification?): Map<String, Any?>? {
    if (sbn == null) return null
    val pkg = sbn.packageName ?: return null
    if (!TARGET_PACKAGES.contains(pkg)) return null

    val noti = sbn.notification ?: return null
    val extras = noti.extras ?: return null

    val sourceTs = when {
      noti.\`when\` > 0L -> noti.\`when\`
      sbn.postTime > 0L -> sbn.postTime
      else -> System.currentTimeMillis()
    }

    val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim() ?: ""
    val subText = extras.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString()?.trim() ?: ""
    val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim() ?: ""
    val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim() ?: ""
    val summaryText = extras.getCharSequence(Notification.EXTRA_SUMMARY_TEXT)?.toString()?.trim() ?: ""
    val convTitle = extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)?.toString()?.trim() ?: ""

    val linesArr = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)
    val textLinesStr = linesArr
      ?.mapNotNull { it?.toString()?.trim() }
      ?.filter { it.isNotEmpty() }
      ?.joinToString("\\n")
      ?: ""

    val messagingStyleJson = extractMessagingStyleJson(extras, sourceTs)
    val avatarBase64 = if (pkg == "com.whatsapp" || pkg == "com.whatsapp.w4b" || pkg == "com.google.android.apps.messaging" || pkg == "com.google.android.gm") {
      extractAvatarBase64(extras, noti)
    } else ""

    val body = when {
      bigText.isNotEmpty() -> bigText
      text.isNotEmpty() -> text
      textLinesStr.isNotEmpty() -> textLinesStr
      else -> ""
    }

    val isGroupSummary = (noti.flags and Notification.FLAG_GROUP_SUMMARY) != 0
    if (isGroupSummary && messagingStyleJson.isEmpty() && textLinesStr.isEmpty() && body.isEmpty()) {
      return null
    }

    val category = noti.category ?: ""
    val isGroupConv = extras.getBoolean("android.isGroupConversation", false)
    return mapOf(
      "packageName" to pkg,
      "category" to category,
      "sender" to title,
      "emailOrSubText" to subText,
      "subText" to subText,
      "title" to title,
      "text" to text,
      "summaryText" to summaryText,
      "body" to body,
      "bigText" to bigText,
      "textLines" to textLinesStr,
      "conversationTitle" to convTitle,
      "messagingStyleJson" to messagingStyleJson,
      "avatarBase64" to avatarBase64,
      "when" to noti.\`when\`,
      "postTime" to sbn.postTime,
      "sourceTimestamp" to sourceTs,
      "isGroupSummary" to isGroupSummary,
      "isGroupConversation" to isGroupConv,
      "key" to sbn.key,
      "timestamp" to sourceTs
    )
  }

  override fun onNotificationPosted(sbn: StatusBarNotification?) {
    val data = extractFields(sbn) ?: return
    val key = sbn?.key ?: return
    val body = (data["body"] as? String) ?: ""

    if (
      body.contains("this message was deleted", ignoreCase = true) ||
      body.contains("message was deleted", ignoreCase = true) ||
      body.contains("deleted this message", ignoreCase = true)
    ) {
      val removedData = data.toMutableMap()
      removedData["antiDelete"] = true
      SadCommsBus.emitOrQueue("SAD_NATIVE_NOTI_REMOVED", removedData)
      return
    }

    postedTimestamps[key] = System.currentTimeMillis()
    SadCommsBus.emitOrQueue("SAD_NATIVE_NOTI", data)
  }

  override fun onNotificationRemoved(sbn: StatusBarNotification?) {
    val data = extractFields(sbn) ?: return
    val key = sbn?.key ?: return
    val postedAt = postedTimestamps.remove(key) ?: 0L
    val elapsed = if (postedAt > 0L) System.currentTimeMillis() - postedAt else 0L
    val antiDelete = elapsed in 1..5000

    val removedData = data.toMutableMap()
    removedData["antiDelete"] = antiDelete
    removedData["elapsedMs"] = elapsed
    SadCommsBus.emitOrQueue("SAD_NATIVE_NOTI_REMOVED", removedData)
  }
}
`;

  const callReceiverKt = `package ${pkg}

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.ContactsContract
import android.telephony.TelephonyManager

class SadCallReceiver : BroadcastReceiver() {
  companion object {
    private var lastState: Int = TelephonyManager.CALL_STATE_IDLE
    private var offhookStartMs: Long = 0L
    private var isIncoming: Boolean = false
    private var activeNumber: String = ""
    private var activeContactName: String = ""
  }

  private fun lookupContactName(context: Context, phoneNumber: String): String {
    if (phoneNumber.isBlank()) return ""
    return try {
      val uri = Uri.withAppendedPath(
        ContactsContract.PhoneLookup.CONTENT_FILTER_URI,
        Uri.encode(phoneNumber)
      )
      val projection = arrayOf(ContactsContract.PhoneLookup.DISPLAY_NAME)
      context.contentResolver.query(uri, projection, null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
          cursor.getString(0) ?: ""
        } else {
          ""
        }
      } ?: ""
    } catch (_se: SecurityException) {
      ""
    } catch (_e: Exception) {
      ""
    }
  }

  override fun onReceive(context: Context, intent: Intent?) {
    if (intent == null) return
    val action = intent.action ?: return

    if (action == Intent.ACTION_NEW_OUTGOING_CALL) {
      @Suppress("DEPRECATION")
      val dialed = intent.getStringExtra(Intent.EXTRA_PHONE_NUMBER)?.trim() ?: ""
      if (dialed.isNotEmpty()) {
        activeNumber = dialed
        isIncoming = false
        activeContactName = lookupContactName(context, dialed)
      }
      return
    }

    if (action != TelephonyManager.ACTION_PHONE_STATE_CHANGED) return

    val stateStr = intent.getStringExtra(TelephonyManager.EXTRA_STATE) ?: return
    @Suppress("DEPRECATION")
    val incomingNum = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER)?.trim() ?: ""

    var numUpdated = false
    if (incomingNum.isNotEmpty() && incomingNum != activeNumber) {
      activeNumber = incomingNum
      numUpdated = true
      val resolved = lookupContactName(context, incomingNum)
      activeContactName = resolved
    }

    val state = when (stateStr) {
      TelephonyManager.EXTRA_STATE_RINGING -> TelephonyManager.CALL_STATE_RINGING
      TelephonyManager.EXTRA_STATE_OFFHOOK -> TelephonyManager.CALL_STATE_OFFHOOK
      else -> TelephonyManager.CALL_STATE_IDLE
    }

    if (state == lastState && !numUpdated) return

    val isUnsaved = activeContactName.isEmpty()

    when (state) {
      TelephonyManager.CALL_STATE_RINGING -> {
        isIncoming = true
        if (lastState != TelephonyManager.CALL_STATE_RINGING) {
          offhookStartMs = 0L
        }
        val savedName = if (activeContactName.isNotEmpty()) activeContactName else activeNumber.ifEmpty { "Private Number" }
        SadCommsBus.emitOrQueue(
          "SAD_NATIVE_CALL",
          mapOf(
            "status" to "RINGING",
            "callType" to "INCOMING",
            "callSource" to "SIM_CALL",
            "callMedia" to "VOICE",
            "savedName" to savedName,
            "number" to activeNumber,
            "isUnsaved" to isUnsaved,
            "registeredName" to "",
            "durationSec" to 0
          )
        )
      }

      TelephonyManager.CALL_STATE_OFFHOOK -> {
        if (lastState != TelephonyManager.CALL_STATE_RINGING && lastState != TelephonyManager.CALL_STATE_OFFHOOK) {
          isIncoming = false
          offhookStartMs = System.currentTimeMillis()
        } else if (offhookStartMs == 0L) {
          offhookStartMs = System.currentTimeMillis()
        }
        val savedName = if (activeContactName.isNotEmpty()) activeContactName else activeNumber.ifEmpty { "Private Number" }
        SadCommsBus.emitOrQueue(
          "SAD_NATIVE_CALL",
          mapOf(
            "status" to "OFFHOOK",
            "callType" to if (isIncoming) "INCOMING" else "OUTGOING",
            "callSource" to "SIM_CALL",
            "callMedia" to "VOICE",
            "savedName" to savedName,
            "number" to activeNumber,
            "isUnsaved" to isUnsaved,
            "registeredName" to "",
            "durationSec" to 0
          )
        )
      }

      TelephonyManager.CALL_STATE_IDLE -> {
        val durationSec = if (offhookStartMs > 0L) {
          ((System.currentTimeMillis() - offhookStartMs + 500L) / 1000L).toInt().coerceAtLeast(1)
        } else {
          0
        }
        val callType = when {
          lastState == TelephonyManager.CALL_STATE_RINGING -> "MISSED"
          isIncoming -> "INCOMING"
          else -> "OUTGOING"
        }
        val savedName = if (activeContactName.isNotEmpty()) activeContactName else activeNumber.ifEmpty { "Private Number" }
        SadCommsBus.emitOrQueue(
          "SAD_NATIVE_CALL",
          mapOf(
            "status" to "ENDED",
            "callType" to callType,
            "callSource" to "SIM_CALL",
            "callMedia" to "VOICE",
            "savedName" to savedName,
            "number" to activeNumber,
            "isUnsaved" to isUnsaved,
            "registeredName" to "",
            "durationSec" to durationSec
          )
        )
        offhookStartMs = 0L
        isIncoming = false
        activeNumber = ""
        activeContactName = ""
      }
    }

    lastState = state
  }
}
`;

  const moduleKt = `package ${pkg}

import android.content.Intent
import android.provider.Settings
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class SadCommsModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
  init {
    SadCommsBus.reactContext = reactContext
  }

  override fun initialize() {
    super.initialize()
    SadCommsBus.reactContext = reactApplicationContext
  }

  override fun getName(): String = "SadCommsModule"

  @ReactMethod
  fun isNotificationAccessEnabled(promise: Promise) {
    try {
      val enabled = Settings.Secure.getString(
        reactApplicationContext.contentResolver,
        "enabled_notification_listeners"
      ) ?: ""
      val pkgName = reactApplicationContext.packageName
      promise.resolve(enabled.contains(pkgName))
    } catch (_e: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun openNotificationAccessSettings() {
    try {
      val intent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        addFlags(Intent.FLAG_ACTIVITY_NO_HISTORY)
      }
      reactApplicationContext.startActivity(intent)
    } catch (_e: Exception) {}
  }

  @ReactMethod
  fun flushPendingEvents() {
    SadCommsBus.reactContext = reactApplicationContext
    SadCommsBus.flush(reactApplicationContext)
  }

  @ReactMethod
  fun addListener(eventName: String) {
    // Required by React Native NativeEventEmitter
  }

  @ReactMethod
  fun removeListeners(count: Int) {
    // Required by React Native NativeEventEmitter
  }
}
`;

  const packageKt = `package ${pkg}

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class SadCommsPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
    return listOf(SadCommsModule(reactContext))
  }

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
    return emptyList()
  }
}
`;

  return {
    'SadCommsBus.kt': busKt,
    'SadNotificationListenerService.kt': notiServiceKt,
    'SadCallReceiver.kt': callReceiverKt,
    'SadCommsModule.kt': moduleKt,
    'SadCommsPackage.kt': packageKt,
  };
}

module.exports = function withSadCommsListener(config) {
  const pkg = config?.android?.package || 'com.ammarapp01.sadapp';

  // 1. Register permissions, NotificationListenerService, and PhoneState BroadcastReceiver in AndroidManifest.xml
  config = withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;

    ensurePermission(manifest, 'android.permission.READ_CALL_LOG');
    ensurePermission(manifest, 'android.permission.READ_PHONE_STATE');
    ensurePermission(manifest, 'android.permission.PROCESS_OUTGOING_CALLS');
    ensurePermission(manifest, 'android.permission.READ_CONTACTS');
    ensurePermission(manifest, 'android.permission.RECEIVE_BOOT_COMPLETED');

    const application = manifest.application?.[0];
    if (application) {
      if (!Array.isArray(application.service)) application.service = [];
      if (!Array.isArray(application.receiver)) application.receiver = [];

      const notiSvcName = '.SadNotificationListenerService';
      if (!application.service.some((s) => s?.$?.['android:name'] === notiSvcName)) {
        application.service.push({
          $: {
            'android:name': notiSvcName,
            'android:label': 'S.A.D. Notification Bridge',
            'android:permission': 'android.permission.BIND_NOTIFICATION_LISTENER_SERVICE',
            'android:exported': 'true',
          },
          'intent-filter': [
            {
              action: [
                {
                  $: {
                    'android:name': 'android.service.notification.NotificationListenerService',
                  },
                },
              ],
            },
          ],
        });
      }

      const callRecvName = '.SadCallReceiver';
      if (!application.receiver.some((r) => r?.$?.['android:name'] === callRecvName)) {
        application.receiver.push({
          $: {
            'android:name': callRecvName,
            'android:enabled': 'true',
            'android:exported': 'true',
          },
          'intent-filter': [
            {
              action: [
                { $: { 'android:name': 'android.intent.action.PHONE_STATE' } },
                { $: { 'android:name': 'android.intent.action.NEW_OUTGOING_CALL' } },
                { $: { 'android:name': 'android.intent.action.BOOT_COMPLETED' } },
              ],
            },
          ],
        });
      }
    }

    return modConfig;
  });

  // 2. Register SadCommsPackage() inside MainApplication.kt
  config = withMainApplication(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    if (!contents.includes('SadCommsPackage()')) {
      const target = '// add(MyReactNativePackage())';
      if (contents.includes(target)) {
        contents = contents.replace(target, `${target}\n          add(SadCommsPackage())`);
      } else {
        contents = contents.replace(
          'PackageList(this).packages.apply {',
          'PackageList(this).packages.apply {\n          add(SadCommsPackage())'
        );
      }
    }
    modConfig.modResults.contents = contents;
    return modConfig;
  });

  // 3. Write Kotlin files into android/app/src/main/java/<packagePath>/
  config = withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const androidRoot = modConfig.modRequest.platformProjectRoot;
      const pkgDir = path.join(androidRoot, 'app', 'src', 'main', 'java', ...pkg.split('.'));
      fs.mkdirSync(pkgDir, { recursive: true });
      const files = buildKotlinFiles(pkg);
      for (const [filename, source] of Object.entries(files)) {
        fs.writeFileSync(path.join(pkgDir, filename), source, 'utf8');
      }
      return modConfig;
    },
  ]);

  return config;
};
