package sh.ovis.trial.connection;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.BatteryManager;
import java.util.function.Consumer;
import sh.ovis.trial.phone.Phone;
import sh.ovis.trial.phone.Phone_;

/** The one tunnel of this process, whether the page or a notification started it. */
final class Core {
    private static Phone_ phone;
    static volatile Consumer<String> page;

    static synchronized Phone_ of(Context context) {
        if (phone != null) return phone;
        Context app = context.getApplicationContext();
        phone = Phone.new_(app.getFilesDir().getPath(), state -> {
            Consumer<String> to = page;
            if (to != null) to.accept(state);
        });
        app.getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(new ConnectivityManager.NetworkCallback() {
            @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities has) {
                String name = has.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ? "wifi"
                    : has.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ? "cellular" : "other";
                if (has.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) name += "+vpn";
                phone.networkChanged(name + " " + network); // the number tells one Wi-Fi from the next
            }

            @Override public void onLost(Network network) {
                phone.networkChanged("none");
            }
        });
        return phone;
    }

    static void noteBattery(Context context, String when) {
        int percent = context.getSystemService(BatteryManager.class).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
        boolean charging = context.getSystemService(BatteryManager.class).isCharging();
        of(context).note("battery", when + " " + percent + (charging ? " charging" : ""));
    }
}
