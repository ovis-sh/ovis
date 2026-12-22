package sh.ovis.push;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The relay endpoint each PC was given, one slot per PC: named by the PC's own key (its VAPID public key, which the relay
 * pins the endpoint to), never by the page's address. All PCs behind the Ovis relay share one origin, and one PC can be
 * opened by several addresses (the relay, Tailscale). A slot keeps the pages that lead to its PC (`pages`, the saved PC's
 * key as the app names it, the last used first), and the endpoints it had before (`was`), as a PC pushes to the old one
 * until its page has told it the new one. The iOS twin is OvisPushCore's PcSlots. No Android in here: PushStore keeps it.
 */
final class PcSlots {
    /** The relay drops an endpoint 60 days after its last push or registration (apps/push-relay/worker.ts ENDPOINT_TTL_SECONDS). */
    static final long RENEW_AFTER_MS = 30L * 24 * 60 * 60 * 1000;
    private static final int WAS_LIMIT = 8;

    static final class Slot {
        final String vapidKey;
        final String endpoint;
        final String token;
        /** when the endpoint was registered; 0 for one from before this was kept */
        final long at;
        final List<String> pages;
        final List<String> was;

        Slot(String vapidKey, String endpoint, String token, long at, List<String> pages, List<String> was) {
            this.vapidKey = vapidKey;
            this.endpoint = endpoint;
            this.token = token;
            this.at = at;
            this.pages = Collections.unmodifiableList(new ArrayList<>(pages));
            this.was = Collections.unmodifiableList(new ArrayList<>(was));
        }

        /** Whether an alert sent to `address` came from this PC. */
        boolean had(String address) {
            return address != null && (address.equals(endpoint) || was.contains(address));
        }

        /** Whether the endpoint is old enough to be registered anew; a clock that was set back says nothing of its age. */
        private boolean ageing(long now) {
            return now - at >= RENEW_AFTER_MS || now < at;
        }

        /**
         * Whether `page` may have the endpoint renewed: it subscribed before, so it knows the endpoint its PC is to drop. A
         * page new to the PC (another of its addresses) does not, and an older PC would ring at both.
         */
        boolean renews(String page, long now) {
            return pages.contains(page) && ageing(now);
        }
    }

    private final List<Slot> slots = new ArrayList<>();

    static PcSlots read(String stored) {
        PcSlots all = new PcSlots();
        JSONObject json = object(stored);
        for (Iterator<String> keys = json.keys(); keys.hasNext(); ) {
            String key = keys.next();
            JSONObject entry = json.optJSONObject(key);
            String endpoint = entry == null ? "" : entry.optString("endpoint", "");
            if (endpoint.isEmpty()) continue;
            all.slots.add(new Slot(key, endpoint, entry.optString("token", ""), entry.optLong("at", 0), strings(entry.optJSONArray("pages")), strings(entry.optJSONArray("was"))));
        }
        return all;
    }

    /**
     * What an app from before the slots kept: one endpoint per page origin, with the key of the PC it was made for, which
     * for the relay's origin is the PC opened last. Its age is not known, so it is registered anew at the next chance.
     */
    static PcSlots migrate(String endpoints) {
        PcSlots all = new PcSlots();
        JSONObject json = object(endpoints);
        for (Iterator<String> origins = json.keys(); origins.hasNext(); ) {
            String origin = origins.next();
            JSONObject entry = json.optJSONObject(origin);
            String endpoint = entry == null ? "" : entry.optString("endpoint", "");
            String vapidKey = entry == null ? "" : entry.optString("vapidKey", "").replace("=", "");
            if (endpoint.isEmpty() || vapidKey.isEmpty()) continue;
            Slot same = all.of(vapidKey);
            List<String> pages = new ArrayList<>(), was = new ArrayList<>();
            if (same != null) {
                pages.addAll(same.pages);
                was.addAll(same.was);
                was.add(endpoint);
                all.slots.remove(same);
            }
            pages.add(origin);
            all.slots.add(new Slot(vapidKey, same == null ? endpoint : same.endpoint, same == null ? entry.optString("token", "") : same.token, 0, pages, was));
        }
        return all;
    }

    String write() throws JSONException {
        JSONObject json = new JSONObject();
        for (Slot slot : slots) {
            json.put(slot.vapidKey, new JSONObject().put("endpoint", slot.endpoint).put("token", slot.token).put("at", slot.at)
                .put("pages", new JSONArray(slot.pages)).put("was", new JSONArray(slot.was)));
        }
        return json.toString();
    }

    /** The PC with this key, or null. */
    Slot of(String vapidKey) {
        for (Slot slot : slots) if (slot.vapidKey.equals(vapidKey)) return slot;
        return null;
    }

    /** The PC `page` last subscribed for, or null. */
    Slot at(String page) {
        for (Slot slot : slots) if (slot.pages.contains(page)) return slot;
        return null;
    }

    /** The PC an alert sent to `endpoint` came from, its present address or an earlier one, or null. */
    Slot sender(String endpoint) {
        for (Slot slot : slots) if (slot.had(endpoint)) return slot;
        return null;
    }

    /** `page` subscribed for the PC with `vapidKey` and was given `endpoint`: a page leads to one PC, the last it subscribed for. */
    void save(String vapidKey, String page, String endpoint, String token, long now) {
        for (Slot slot : new ArrayList<>(slots)) if (!slot.vapidKey.equals(vapidKey)) leave(slot, page);
        Slot before = of(vapidKey);
        List<String> pages = new ArrayList<>(), was = new ArrayList<>();
        pages.add(page);
        long at = now;
        if (before != null) {
            for (String other : before.pages) if (!other.equals(page)) pages.add(other);
            if (before.endpoint.equals(endpoint)) at = before.at;
            else was.add(before.endpoint);
            for (String earlier : before.was) if (!earlier.equals(endpoint) && !was.contains(earlier) && was.size() < WAS_LIMIT) was.add(earlier);
            slots.remove(before);
        }
        slots.add(new Slot(vapidKey, endpoint, token, at, pages, was));
    }

    /** The PC `page` leads to pushes to this phone no more. */
    void remove(String page) {
        Slot slot = at(page);
        if (slot != null) slots.remove(slot);
    }

    /** Whether some PC still has an endpoint made for another token than `token`: nothing it sends arrives. */
    boolean stale(String token) {
        for (Slot slot : slots) if (!slot.token.equals(token)) return true;
        return false;
    }

    private void leave(Slot slot, String page) {
        if (!slot.pages.contains(page)) return;
        List<String> pages = new ArrayList<>(slot.pages);
        pages.remove(page);
        int place = slots.indexOf(slot);
        slots.remove(place);
        if (!pages.isEmpty()) slots.add(place, new Slot(slot.vapidKey, slot.endpoint, slot.token, slot.at, pages, slot.was));
    }

    private static JSONObject object(String stored) {
        try {
            return stored == null ? new JSONObject() : new JSONObject(stored);
        } catch (JSONException damaged) {
            return new JSONObject();
        }
    }

    private static List<String> strings(JSONArray array) {
        List<String> list = new ArrayList<>();
        for (int i = 0; array != null && i < array.length(); i++) {
            String value = array.optString(i, "");
            if (!value.isEmpty()) list.add(value);
        }
        return list;
    }
}
