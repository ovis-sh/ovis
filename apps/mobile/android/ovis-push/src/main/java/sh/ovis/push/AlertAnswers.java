package sh.ovis.push;

import android.app.KeyguardManager;
import android.app.Notification;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.service.notification.StatusBarNotification;
import androidx.core.app.NotificationCompat;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Buttons that answer a PC's question from its alert, as in a browser (apps/web/public/sw.js answerButtons), where the app
 * has a way to that PC that needs no page (PcWay). The PC takes an answer only while it still asks just that. A phone that
 * is locked is unlocked first: an answer may allow a command.
 */
public final class AlertAnswers extends BroadcastReceiver {
    private static final String SERVER = "sh.ovis.push.server_id", TAG = "sh.ovis.push.tag", ANSWER = "sh.ovis.push.answer", PROMPT = "sh.ovis.push.prompt_id";
    private static final int MOST = 2;
    /** Android ends the app that a press keeps busy for ten seconds: so long it waits for the phone to be unlocked, and for the PC. */
    private static final int UNLOCKS_MS = 2_000, SECONDS = 6;
    private static final Pattern RELAY_PC = Pattern.compile("/s/([0-9a-f]{32})/");
    /** The alerts that were answered here: of two presses the first one counts. */
    private static final Set<String> answered = Collections.synchronizedSet(new HashSet<>());
    /** Null until it was looked for. */
    static volatile PcWay way;

    private static final PcWay NONE = new PcWay() {
        @Override
        public boolean has(String serverId) {
            return false;
        }

        @Override
        public int send(String serverId, String path, String body, int seconds) {
            return 0;
        }
    };

    private static synchronized PcWay way(Context context) {
        if (way != null) return way;
        try {
            return way = (PcWay) Class.forName(PcWay.NAME).getConstructor(Context.class).newInstance(context.getApplicationContext());
        } catch (ReflectiveOperationException | LinkageError none) {
            return way = NONE;
        }
    }

    /** The relay ID of the PC that these pages lead to, or null. What an alert itself says of that is only its word. */
    static String serverOf(List<String> pages) {
        for (String page : pages) {
            Matcher named = RELAY_PC.matcher(page);
            if (named.find()) return named.group(1);
        }
        return null;
    }

    /** Puts the buttons on the alert that is shown under `tag`. */
    static void offer(Context context, JSONObject alert, String tag, NotificationCompat.Builder shown) {
        String pane = ShownAlerts.field(alert, "pane_id"), prompt = ShownAlerts.field(alert, "prompt_id"), machine = ShownAlerts.field(alert, "machine_id");
        JSONArray answers = alert == null ? null : alert.optJSONArray("actions");
        if (pane == null || prompt == null || answers == null || (machine != null && !machine.equals("local"))) return;
        String server = serverOf(PushStore.pagesOf(context, ShownAlerts.field(alert, "endpoint")));
        if (server == null || !way(context).has(server)) return;
        for (int i = 0; i < Math.min(answers.length(), MOST); i++) {
            JSONObject answer = answers.optJSONObject(i);
            String label = ShownAlerts.field(answer, "label");
            int option = answer == null ? -1 : answer.optInt("option_index", -1);
            if (label == null || option < 0) continue;
            String body;
            try {
                body = new JSONObject().put("pane_id", pane).put("prompt_id", prompt).put("option_index", option).toString();
            } catch (JSONException never) {
                return;
            }
            // Android tells PendingIntents apart by their data, never by their extras (OvisMessagingService.show): with the
            // prompt in it, a press that waits for the phone's PIN stays about the question that was pressed
            Intent press = new Intent(context, AlertAnswers.class).setData(Uri.fromParts("ovis-answer", tag, i + " " + prompt))
                .putExtra(SERVER, server).putExtra(TAG, tag).putExtra(PROMPT, prompt).putExtra(ANSWER, body);
            shown.addAction(new NotificationCompat.Action.Builder(0, label, PendingIntent.getBroadcast(context, 0, press, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
                .setAuthenticationRequired(true).setAllowGeneratedReplies(false).build());
        }
        Bundle about = new Bundle();
        about.putString(PROMPT, prompt);
        shown.addExtras(about);
    }

    /** Android asks for the PIN by itself from 12 on, and says for a moment after it that the phone is still locked. */
    private static boolean unlocked(Context context) {
        KeyguardManager lock = context.getSystemService(KeyguardManager.class);
        if (Build.VERSION.SDK_INT < 31) return !lock.isKeyguardLocked();
        for (long end = SystemClock.uptimeMillis() + UNLOCKS_MS; lock.isDeviceLocked(); SystemClock.sleep(50)) {
            if (SystemClock.uptimeMillis() > end) return false;
        }
        return true;
    }

    @Override
    public void onReceive(Context context, Intent press) {
        PendingResult held = goAsync();
        new Thread(() -> {
            try {
                answer(context, press);
            } finally {
                held.finish();
            }
        }, "ovis-answer").start();
    }

    private static void answer(Context context, Intent press) {
        boolean unlocked = unlocked(context);
        String tag = press.getStringExtra(TAG), prompt = press.getStringExtra(PROMPT);
        StatusBarNotification up = ShownAlerts.under(context, tag);
        // another question may have come meanwhile, which nobody has pressed
        if (up == null || prompt == null || !prompt.equals(up.getNotification().extras.getString(PROMPT))) return;
        Notification alert = up.getNotification();
        if (!unlocked) {
            ShownAlerts.hint(context, tag, alert, R.string.ovis_push_answer_locked);
            return;
        }
        if (!answered.add(ShownAlerts.idOf(alert))) return;
        ShownAlerts.say(context, tag, alert, R.string.ovis_push_answer_sending, true);
        int status = way(context).send(press.getStringExtra(SERVER), "/api/pane/prompt/answer", press.getStringExtra(ANSWER), SECONDS);
        if (status / 100 == 2) ShownAlerts.close(context, tag, alert);
        else ShownAlerts.sayLast(context, tag, alert, status == 409 ? R.string.ovis_push_answer_gone : status == 0 ? R.string.ovis_push_answer_unsent : R.string.ovis_push_answer_unsure);
    }
}
