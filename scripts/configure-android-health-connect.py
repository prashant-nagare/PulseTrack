#!/usr/bin/env python3
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ANDROID_APP = ROOT / "src-tauri" / "gen" / "android" / "app"
GRADLE_FILE = ANDROID_APP / "build.gradle.kts"
MANIFEST_FILE = ANDROID_APP / "src" / "main" / "AndroidManifest.xml"
MAIN_ACTIVITY = (
    ANDROID_APP
    / "src"
    / "main"
    / "java"
    / "io"
    / "github"
    / "prashantnagare"
    / "pulsetrack"
    / "MainActivity.kt"
)


def patch_gradle():
    text = GRADLE_FILE.read_text(encoding="utf-8")
    text = re.sub(r"compileSdk\s*=\s*\d+", "compileSdk = 35", text)
    text = re.sub(r"targetSdk\s*=\s*\d+", "targetSdk = 35", text)
    text = re.sub(r"minSdk\s*=\s*\d+", "minSdk = 26", text)

    hc_dep = 'implementation("androidx.health.connect:connect-client:1.1.0")'
    if hc_dep not in text:
        text = re.sub(
            r"(dependencies\s*\{)",
            rf"\1\n    {hc_dep}",
            text,
            count=1,
        )
    GRADLE_FILE.write_text(text, encoding="utf-8")


def patch_manifest():
    text = MANIFEST_FILE.read_text(encoding="utf-8")

    perms = [
        '<uses-permission android:name="android.permission.health.READ_STEPS" />',
        '<uses-permission android:name="android.permission.health.READ_ACTIVE_CALORIES_BURNED" />',
        '<uses-permission android:name="android.permission.health.READ_TOTAL_CALORIES_BURNED" />',
        '<uses-permission android:name="android.permission.health.READ_EXERCISE" />',
    ]
    missing_perms = [p for p in perms if p not in text]
    if missing_perms:
        block = "\n    ".join(missing_perms)
        text = text.replace("<application", f"    {block}\n\n    <application", 1)

    query_pkg = '<package android:name="com.google.android.apps.healthdata" />'
    if query_pkg not in text:
        queries_block = (
            "    <queries>\n"
            '        <package android:name="com.google.android.apps.healthdata" />\n'
            "    </queries>\n"
        )
        text = text.replace("<application", f"{queries_block}\n    <application", 1)

    rationale_action = "androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE"
    if rationale_action not in text:
        rationale_filter = (
            "\n            <intent-filter>\n"
            f'                <action android:name="{rationale_action}" />\n'
            "            </intent-filter>"
        )
        text = re.sub(
            r"(<activity[^>]*\.MainActivity[^>]*>)",
            rf"\1{rationale_filter}",
            text,
            count=1,
        )

    alias_name = "ViewPermissionUsageActivity"
    if alias_name not in text:
        alias_block = (
            "\n        <activity-alias\n"
            '            android:name="ViewPermissionUsageActivity"\n'
            '            android:exported="true"\n'
            '            android:targetActivity=".MainActivity"\n'
            '            android:permission="android.permission.START_VIEW_PERMISSION_USAGE">\n'
            "            <intent-filter>\n"
            '                <action android:name="android.intent.action.VIEW_PERMISSION_USAGE" />\n'
            '                <category android:name="android.intent.category.HEALTH_PERMISSIONS" />\n'
            "            </intent-filter>\n"
            "        </activity-alias>\n"
        )
        text = text.replace("</application>", f"{alias_block}    </application>", 1)

    MANIFEST_FILE.write_text(text, encoding="utf-8")


MAIN_ACTIVITY_KT = """package io.github.prashantnagare.pulsetrack

import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.result.ActivityResultLauncher
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.ActiveCaloriesBurnedRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

class MainActivity : TauriActivity() {
    private val hcPermissions = setOf(
        HealthPermission.getReadPermission(StepsRecord::class),
        HealthPermission.getReadPermission(ActiveCaloriesBurnedRecord::class),
        HealthPermission.getReadPermission(ExerciseSessionRecord::class),
    )

    private lateinit var permissionLauncher: ActivityResultLauncher<Set<String>>
    private var attachedWebView: WebView? = null
    private val ioScope = CoroutineScope(Dispatchers.IO + SupervisorJob())

    override fun onCreate(savedInstanceState: Bundle?) {
        permissionLauncher = registerForActivityResult(
            PermissionController.createRequestPermissionResultContract()
        ) { granted ->
            val ok = granted.containsAll(hcPermissions)
            val payload = JSONObject().apply {
                put("granted", ok)
                put("count", granted.size)
            }
            emitJs("__onHealthConnectPermission", payload)
        }
        super.onCreate(savedInstanceState)
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        attachedWebView = webView
        webView.addJavascriptInterface(HealthConnectBridge(), "PulseHealthConnect")
    }

    private fun emitJs(handlerName: String, payload: JSONObject) {
        val wv = attachedWebView ?: return
        val quoted = JSONObject.quote(payload.toString())
        wv.post {
            wv.evaluateJavascript("window.$handlerName && window.$handlerName($quoted);", null)
        }
    }

    inner class HealthConnectBridge {
        @JavascriptInterface
        fun getStatus(): String {
            return when (HealthConnectClient.getSdkStatus(this@MainActivity)) {
                HealthConnectClient.SDK_AVAILABLE -> "available"
                HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> "provider_update_required"
                else -> "unavailable"
            }
        }

        @JavascriptInterface
        fun requestPermissions() {
            val status = getStatus()
            if (status != "available") {
                emitJs("__onHealthConnectPermission", JSONObject().apply {
                    put("granted", false)
                    put("error", "Health Connect status: $status")
                })
                return
            }
            runOnUiThread {
                permissionLauncher.launch(hcPermissions)
            }
        }

        @JavascriptInterface
        fun syncRecentDays(days: Int) {
            ioScope.launch {
                try {
                    val status = getStatus()
                    if (status != "available") {
                        emitJs("__onHealthConnectSync", JSONObject().apply {
                            put("ok", false)
                            put("error", "Health Connect status: $status")
                        })
                        return@launch
                    }

                    val client = HealthConnectClient.getOrCreate(this@MainActivity)
                    val granted = client.permissionController.getGrantedPermissions()
                    if (!granted.containsAll(hcPermissions)) {
                        emitJs("__onHealthConnectSync", JSONObject().apply {
                            put("ok", false)
                            put("needsPermission", true)
                            put("error", "Health Connect permissions not granted")
                        })
                        return@launch
                    }

                    val safeDays = days.coerceIn(1, 30)
                    val zone = ZoneId.systemDefault()
                    val end = Instant.now()
                    val startDate = LocalDate.now(zone).minusDays((safeDays - 1).toLong())
                    val start = startDate.atStartOfDay(zone).toInstant()
                    val range = TimeRangeFilter.between(start, end)

                    val dailySteps = mutableMapOf<String, Long>()
                    val dailyCalories = mutableMapOf<String, Double>()

                    val stepsResp = client.readRecords(ReadRecordsRequest(StepsRecord::class, range))
                    for (rec in stepsResp.records) {
                        val day = rec.startTime.atZone(zone).toLocalDate().toString()
                        dailySteps[day] = (dailySteps[day] ?: 0L) + rec.count
                    }

                    val calResp = client.readRecords(ReadRecordsRequest(ActiveCaloriesBurnedRecord::class, range))
                    for (rec in calResp.records) {
                        val day = rec.startTime.atZone(zone).toLocalDate().toString()
                        dailyCalories[day] = (dailyCalories[day] ?: 0.0) + rec.energy.inKilocalories
                    }

                    val exResp = client.readRecords(ReadRecordsRequest(ExerciseSessionRecord::class, range))
                    val sessionsArr = JSONArray()
                    for (rec in exResp.records) {
                        val day = rec.startTime.atZone(zone).toLocalDate().toString()
                        val mins = Duration.between(rec.startTime, rec.endTime).toMinutes().coerceAtLeast(1)
                        val title = rec.title?.takeIf { it.isNotBlank() } ?: mapExerciseName(rec.exerciseType)
                        sessionsArr.put(JSONObject().apply {
                            put("id", rec.metadata.id)
                            put("date", day)
                            put("timestamp", rec.startTime.toString())
                            put("name", title)
                            put("durationMin", mins)
                        })
                    }

                    val allDays = (dailySteps.keys + dailyCalories.keys).toSortedSet()
                    val daysArr = JSONArray()
                    for (d in allDays) {
                        daysArr.put(JSONObject().apply {
                            put("date", d)
                            put("steps", dailySteps[d] ?: 0L)
                            put("caloriesBurned", (dailyCalories[d] ?: 0.0).roundToInt())
                        })
                    }

                    emitJs("__onHealthConnectSync", JSONObject().apply {
                        put("ok", true)
                        put("daily", daysArr)
                        put("sessions", sessionsArr)
                    })
                } catch (e: Exception) {
                    emitJs("__onHealthConnectSync", JSONObject().apply {
                        put("ok", false)
                        put("error", e.message ?: "Health Connect sync failed")
                    })
                }
            }
        }
    }

    private fun mapExerciseName(type: Int): String {
        return when (type) {
            ExerciseSessionRecord.EXERCISE_TYPE_WALKING -> "Walking"
            ExerciseSessionRecord.EXERCISE_TYPE_RUNNING -> "Running"
            ExerciseSessionRecord.EXERCISE_TYPE_RUNNING_TREADMILL -> "Treadmill Run"
            ExerciseSessionRecord.EXERCISE_TYPE_BIKING -> "Cycling"
            ExerciseSessionRecord.EXERCISE_TYPE_BIKING_STATIONARY -> "Stationary Bike"
            ExerciseSessionRecord.EXERCISE_TYPE_WEIGHTLIFTING -> "Strength Training"
            ExerciseSessionRecord.EXERCISE_TYPE_CALISTHENICS -> "Calisthenics"
            ExerciseSessionRecord.EXERCISE_TYPE_HIGH_INTENSITY_INTERVAL_TRAINING -> "HIIT"
            ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_POOL,
            ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_OPEN_WATER -> "Swimming"
            ExerciseSessionRecord.EXERCISE_TYPE_YOGA -> "Yoga"
            ExerciseSessionRecord.EXERCISE_TYPE_HIKING -> "Hiking"
            ExerciseSessionRecord.EXERCISE_TYPE_ELLIPTICAL -> "Elliptical"
            ExerciseSessionRecord.EXERCISE_TYPE_ROWING_MACHINE -> "Rowing"
            else -> "Workout"
        }
    }
}
"""


def write_main_activity():
    MAIN_ACTIVITY.parent.mkdir(parents=True, exist_ok=True)
    MAIN_ACTIVITY.write_text(MAIN_ACTIVITY_KT, encoding="utf-8")


if __name__ == "__main__":
    if not ANDROID_APP.exists():
        raise SystemExit("Run `cargo tauri android init` before configuring Health Connect.")
    patch_gradle()
    patch_manifest()
    write_main_activity()
    print("Configured Android Health Connect SDK 1.1.0 and MainActivity bridge.")
