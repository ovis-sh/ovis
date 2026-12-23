package sh.ovis.trial.connection;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;

/** A question as a notification with two buttons. An answer goes out without the app being opened. */
public final class Question extends BroadcastReceiver {
    private static final int SECONDS = 20; // the system lets a tapped button work for about 30

    static void ask(Context context) {
        show(context, new Notification.Builder(context, "question").setContentTitle("테스트를 돌려도 될까요?")
            .addAction(button(context, "예")).addAction(button(context, "아니요")));
    }

    private static Notification.Action button(Context context, String choice) {
        Intent intent = new Intent(context, Question.class).setData(Uri.fromParts("answer", choice, null));
        PendingIntent tap = PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Action.Builder(null, choice, tap).build();
    }

    private static void show(Context context, Notification.Builder what) {
        NotificationManager all = context.getSystemService(NotificationManager.class);
        all.createNotificationChannel(new NotificationChannel("question", "질문", NotificationManager.IMPORTANCE_HIGH));
        all.notify(1, what.setSmallIcon(android.R.drawable.ic_dialog_info).setVisibility(Notification.VISIBILITY_PUBLIC).build());
    }

    @Override public void onReceive(Context context, Intent intent) {
        PendingResult work = goAsync();
        String choice = intent.getData().getSchemeSpecificPart();
        show(context, new Notification.Builder(context, "question").setContentTitle("“" + choice + "” 보내는 중"));
        new Thread(() -> {
            long start = System.currentTimeMillis();
            boolean confirmed = Core.of(context).answer(choice, SECONDS).isEmpty();
            String took = String.format("%.1f초", (System.currentTimeMillis() - start) / 1000.0);
            show(context, new Notification.Builder(context, "question")
                .setContentTitle(confirmed ? "PC가 “" + choice + "”를 받았어요" : "답이 아직 도착하지 않았어요")
                .setContentText(confirmed ? took : "앱을 열면 다시 보냅니다"));
            work.finish();
        }).start();
    }
}
